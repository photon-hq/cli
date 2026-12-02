import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { photonUserAgent } from '../src/core/user-agent.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

interface FakeAnswer {
  body: string
  contentType?: string
  // The server takes the request and never answers.
  silent?: true
  status?: number
}

const REQUEST_ID = 'request_scope_catalog'
const servers: Server[] = []

const stringForm = { scopes: ['account:read', 'project:read'] }

// Written as JSON, so its keys keep the order Photon sends them in. It has
// fields this CLI doesn't know on the document and on a scope.
const objectForm =
  '{"scopes":[{"name":"account:read","description":"View account profile."},{"name":"project:read","description":"View non-sensitive project settings.","addedByNewerApi":"not read by this CLI"}],"addedByNewerApi":"not read by this CLI"}'

const listen = async (
  answer: FakeAnswer
): Promise<{ baseUrl: string; headers: IncomingHttpHeaders[] }> => {
  const headers: IncomingHttpHeaders[] = []
  const server = createServer((request, response) => {
    headers.push(request.headers)
    if (request.url !== '/v1/auth/oauth/scopes' || request.method !== 'GET') {
      response.writeHead(404).end()
      return
    }
    if (answer.silent) {
      return
    }
    response.writeHead(answer.status ?? 200, {
      'content-type': answer.contentType ?? 'application/json',
      'x-request-id': REQUEST_ID
    })
    response.end(answer.body)
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return { baseUrl: `http://127.0.0.1:${port.toString()}`, headers }
}

const scopeList = async (
  baseUrl: string,
  json: boolean,
  timeoutMs?: number
) => {
  const authenticated = await createAuthenticatedConfig(
    'user_ada',
    new URL(baseUrl).origin
  )
  const stdout = collector(!json)
  const stderr = collector(!json)
  const exitCodes: number[] = []
  await runCli(
    ['account', 'oauth', 'scope', 'list', json ? '--json' : '--no-color'],
    {
      baseUrl,
      configDirectory: authenticated.configDirectory,
      cwd: authenticated.configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdout,
      ...(timeoutMs === undefined ? {} : { timeoutMs })
    }
  )
  return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        })
    )
  )
})

describe('OAuth scope list over HTTP', () => {
  test('prints the string form as Photon sent it and lists each scope', async () => {
    const body = JSON.stringify(stringForm)
    const { baseUrl, headers } = await listen({ body })

    const json = await scopeList(baseUrl, true)
    const text = await scopeList(baseUrl, false)

    expect(json.exitCodes).toEqual([])
    expect(json.stdout).toBe(`${body}\n`)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toBe('SCOPE\naccount:read\nproject:read\n')
    expect(headers[0]).toMatchObject({
      accept: 'application/json, application/problem+json'
    })
    expect(headers[0]?.authorization).toBeUndefined()
  })

  test('sends PHOTON_API_VERSION in place of the SDK date, with the CLI User-Agent', async () => {
    const requests: {
      userAgent: string[] | undefined
      versions: string[] | undefined
    }[] = []
    const server = createServer((request, response) => {
      requests.push({
        userAgent: request.headersDistinct['user-agent'],
        versions: request.headersDistinct['photon-version']
      })
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(stringForm))
    })
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    const baseUrl = `http://127.0.0.1:${port.toString()}`
    const { configDirectory } = await createAuthenticatedConfig(
      'user_ada',
      baseUrl
    )
    const exitCodes: number[] = []

    await runCli(['account', 'oauth', 'scope', 'list', '--json'], {
      baseUrl,
      configDirectory,
      deviceScope: unusedDeviceScope(),
      env: { PHOTON_API_VERSION: '2026-10-28' },
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr: collector(false),
      stdout: collector(false)
    })

    expect(exitCodes).toEqual([])
    expect(requests).toEqual([
      { userAgent: [photonUserAgent({})], versions: ['2026-10-28'] }
    ])
  })

  test('prints the object form as Photon sent it and ignores fields it does not know', async () => {
    const body = objectForm
    const { baseUrl } = await listen({ body })

    const json = await scopeList(baseUrl, true)
    const text = await scopeList(baseUrl, false)

    expect(json.exitCodes).toEqual([])
    expect(json.stdout).toBe(`${body}\n`)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toBe(
      [
        'SCOPE         DESCRIPTION',
        'account:read  View account profile.',
        'project:read  View non-sensitive project settings.',
        ''
      ].join('\n')
    )
  })

  test('reports a scope it cannot read as a protocol error', async () => {
    const { baseUrl } = await listen({
      body: JSON.stringify({ scopes: [{ description: 'No name.' }] })
    })

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toEqual({
      error: {
        code: 'API_PROTOCOL_ERROR',
        docsUrl: expect.any(String),
        message:
          "Photon's response didn't match what this version of the CLI expects.",
        requestId: REQUEST_ID,
        retryable: false
      }
    })
  })

  test('reports a response that is not JSON as a protocol error', async () => {
    const { baseUrl } = await listen({ body: '{"scopes":[' })

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: { code: 'API_PROTOCOL_ERROR', requestId: REQUEST_ID }
    })
  })

  test('gives up on an API that does not answer within the time limit', async () => {
    const { baseUrl } = await listen({ body: '', silent: true })

    const json = await scopeList(baseUrl, true, 300)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'API_CONNECTION_ERROR',
        message: `${new URL(baseUrl).host} didn't answer within 0.3 seconds.`,
        retryable: true
      }
    })
  })

  test('reports an API it cannot reach as a connection error', async () => {
    const { baseUrl } = await listen({ body: '' })
    await new Promise<void>((resolve) => servers.pop()?.close(() => resolve()))

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'API_CONNECTION_ERROR',
        message: `${new URL(baseUrl).host} could not be reached.`,
        retryable: true
      }
    })
  })

  test('keeps the problem Photon answers with', async () => {
    const { baseUrl } = await listen({
      body: JSON.stringify({
        code: 'UPSTREAM_UNAVAILABLE',
        detail: 'The OAuth scope catalogue is unavailable.',
        status: 503,
        title: 'Upstream unavailable',
        type: 'https://photon.codes/problems/upstream-unavailable'
      }),
      contentType: 'application/problem+json',
      status: 503
    })

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'UPSTREAM_UNAVAILABLE',
        message: 'The OAuth scope catalogue is unavailable.',
        requestId: REQUEST_ID,
        retryable: false
      }
    })
  })

  test('asks for a new sign-in when Photon answers 401', async () => {
    const { baseUrl } = await listen({
      body: JSON.stringify({
        code: 'UNAUTHENTICATED',
        detail: 'Sign in to continue.',
        status: 401,
        title: 'Unauthorized',
        type: 'https://photon.codes/problems/unauthenticated'
      }),
      contentType: 'application/problem+json',
      status: 401
    })

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([4])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'UNAUTHENTICATED',
        message: 'Sign in to continue.',
        next: [
          {
            description: 'Sign in again',
            person: true,
            run: `${CLI_NAME} login`
          }
        ],
        requestId: REQUEST_ID,
        retryable: false
      }
    })
  })

  test('reports an error page that is not a problem by its HTTP status', async () => {
    const { baseUrl } = await listen({
      body: '<html><body>Bad gateway</body></html>',
      contentType: 'text/html',
      status: 502
    })

    const json = await scopeList(baseUrl, true)

    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'API_ERROR',
        message: "Photon's API answered HTTP 502.",
        problem: { status: 502 },
        requestId: REQUEST_ID,
        retryable: true
      }
    })
  })
})
