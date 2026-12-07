import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { retryNotice } from '../src/core/retry-notice.ts'
import { runCli } from '../src/main.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// When the SDK waits to retry a request, a person at the terminal sees why
// and for how long, on stderr, even with stdout piped. --json, CI and
// redirected stderr stay as they were.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const API_KEYS_PATH = `/v1/projects/${PROJECT_ID}/api-keys`
const NOTICE =
  'Photon answered HTTP 503. Retrying in 1 second (attempt 2 of 3).'

interface Invocation {
  exitCodes: number[]
  stderr: string
  stdout: string
}

const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
    )
  )
})

// Answers the API key list with a 503 that asks for a one-second wait, then
// with an empty list.
const serveOneBusyAnswer = async (): Promise<{
  invoke: (
    args: string[],
    options: {
      env?: NodeJS.ProcessEnv
      stderrTerminal: boolean
      stdoutTerminal?: boolean
    }
  ) => Promise<Invocation>
  requests: () => number
}> => {
  let requests = 0
  let origin = ''
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', origin)
    request.resume()
    if (request.method !== 'GET' || pathname !== API_KEYS_PATH) {
      response.writeHead(404, { 'content-type': 'application/problem+json' })
      response.end(JSON.stringify({ code: 'NOT_FOUND', status: 404 }))
      return
    }
    requests += 1
    if (requests % 2 === 1) {
      response.writeHead(503, {
        'content-type': 'application/problem+json',
        'retry-after': '1'
      })
      response.end(
        JSON.stringify({
          code: 'SERVICE_UNAVAILABLE',
          status: 503,
          title: 'Service Unavailable'
        })
      )
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ apiKeys: [] }))
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  const invoke = async (
    args: string[],
    {
      env = { TERM: 'xterm-256color' },
      stderrTerminal,
      stdoutTerminal = stderrTerminal
    }: {
      env?: NodeJS.ProcessEnv
      stderrTerminal: boolean
      stdoutTerminal?: boolean
    }
  ): Promise<Invocation> => {
    const stdout = collector(stdoutTerminal)
    const stderr = collector(stderrTerminal)
    const exitCodes: number[] = []
    await runCli(
      ['project', 'api-key', 'list', '--project', PROJECT_ID, ...args],
      {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        cwd: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        env,
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { invoke, requests: () => requests }
}

describe('a retry the SDK waits for', () => {
  test('says why and how long on a terminal', async () => {
    const { invoke, requests } = await serveOneBusyAnswer()

    const listed = await invoke(['--no-color'], { stderrTerminal: true })

    expect(requests()).toBe(2)
    expect(listed.exitCodes).toEqual([])
    expect(listed.stderr.split('\n')).toContain(NOTICE)
  })

  test('says it on stderr when stdout is piped', async () => {
    const { invoke, requests } = await serveOneBusyAnswer()

    const piped = await invoke(['--no-color'], {
      stderrTerminal: true,
      stdoutTerminal: false
    })

    expect(requests()).toBe(2)
    expect(piped.exitCodes).toEqual([])
    expect(piped.stderr.split('\n')).toContain(NOTICE)
    expect(piped.stdout).not.toContain('Retrying')
  })

  test('leaves --json, CI and TERM=dumb output unchanged', async () => {
    const { invoke, requests } = await serveOneBusyAnswer()

    const json = await invoke(['--json'], { stderrTerminal: true })
    const ci = await invoke(['--no-color'], {
      env: { CI: 'true', TERM: 'xterm-256color' },
      stderrTerminal: true
    })
    const dumb = await invoke(['--no-color'], {
      env: { TERM: 'dumb' },
      stderrTerminal: true
    })

    expect(requests()).toBe(6)
    expect(JSON.parse(json.stdout)).toEqual({ apiKeys: [] })
    for (const run of [json, ci, dumb]) {
      expect(run.exitCodes).toEqual([])
      expect(run.stderr).not.toContain('Retrying')
    }
  })

  test('leaves redirected stderr unchanged', async () => {
    const { invoke, requests } = await serveOneBusyAnswer()

    const redirected = await invoke(['--no-color'], {
      stderrTerminal: false,
      stdoutTerminal: true
    })
    const piped = await invoke(['--no-color'], { stderrTerminal: false })

    expect(requests()).toBe(4)
    for (const run of [redirected, piped]) {
      expect(run.exitCodes).toEqual([])
      expect(run.stderr).not.toContain('Retrying')
    }
  })

  test.each([
    [
      { attempt: 2, delayMs: 60_000, maxAttempts: 3, status: 429 },
      'Photon answered HTTP 429. Retrying in 60 seconds (attempt 2 of 3).'
    ],
    [
      { attempt: 2, delayMs: 2000, maxAttempts: 3, status: 409 },
      'Photon is still processing an earlier attempt. Retrying in 2 seconds (attempt 2 of 3).'
    ],
    [
      { attempt: 3, delayMs: 250, error: new Error('reset'), maxAttempts: 3 },
      "Photon couldn't be reached. Retrying in 1 second (attempt 3 of 3)."
    ]
  ])('words the notice for %o', (retry, notice) => {
    expect(
      retryNotice(
        'status' in retry
          ? { ...retry, response: new Response(null, { status: retry.status }) }
          : retry
      )
    ).toBe(notice)
  })
})
