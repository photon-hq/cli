import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const REQUEST_ID = 'pho_req_00000000000000000000000001'
const PROBLEM_TYPE = 'https://photon.codes/docs/problems/project-initializing'
const REMEDIATION =
  'Read the project until its billingInitialization is completed or unknown, then send the request again.'

// What Photon answers a project's requests with while the project's billing
// is set up.
const projectInitializing = {
  code: 'PROJECT_INITIALIZING',
  detail: "the project's billing is still being set up",
  remediation: { action: REMEDIATION },
  requestId: REQUEST_ID,
  status: 409,
  title: 'Project Initializing',
  type: PROBLEM_TYPE
}

const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
})

const startApi = async () => {
  const requests: string[] = []
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    requests.push(`${request.method ?? ''} ${pathname}`)
    response.writeHead(409, {
      'content-type': 'application/problem+json',
      'retry-after': '5',
      'x-request-id': REQUEST_ID
    })
    response.end(JSON.stringify(projectInitializing))
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    origin
  )
  const run = async (args: string[]) => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli(args, {
      baseUrl: origin,
      configDirectory,
      cwd: configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (code) => exitCodes.push(code),
      stderr,
      stdout
    })
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { requests, run }
}

const VIEW = [
  'project',
  'platform',
  'imessage',
  'view',
  '--project',
  PROJECT_ID
]

describe('a request Photon answers with 409 PROJECT_INITIALIZING', () => {
  test('prints a retryable error with the Retry-After and the remediation', async () => {
    const api = await startApi()

    const result = await api.run([...VIEW, '--json'])

    expect(result.exitCodes).toEqual([1])
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({
      error: {
        code: 'PROJECT_INITIALIZING',
        docsUrl: PROBLEM_TYPE,
        message: "the project's billing is still being set up",
        next: [{ description: REMEDIATION }],
        problem: projectInitializing,
        requestId: REQUEST_ID,
        retryAfterSeconds: 5,
        retryable: true
      }
    })
    expect(api.requests).toEqual([
      `GET /v1/projects/${PROJECT_ID}/platforms/imessage`
    ])
  })

  test('says so in text output', async () => {
    const api = await startApi()

    const result = await api.run([...VIEW, '--no-color'])

    expect(result.exitCodes).toEqual([1])
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe(
      [
        "Error: the project's billing is still being set up (PROJECT_INITIALIZING)",
        `Next: ${REMEDIATION}`,
        `Request ID: ${REQUEST_ID}`,
        'Retry after: 5 seconds',
        `Docs: ${PROBLEM_TYPE}`,
        ''
      ].join('\n')
    )
  })
})
