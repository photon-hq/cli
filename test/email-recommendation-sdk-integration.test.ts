import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// `project platform email recommendation list` against a local API, through
// the real SDK. The contract is moving the next-page token from
// `domainPage` to the top level, so the command reads either shape, and a
// page with neither, without failing, and prints each one as served.

interface CapturedRequest {
  headers: IncomingHttpHeaders
  search: string
}

interface Invocation {
  exitCodes: number[]
  stderr: string
  stdout: string
}

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const DOMAIN_ID = 'pho_res_01h455vb4pex5vsknk084sn02r'
const RECOMMENDATIONS_PATH = `/v1/projects/${PROJECT_ID}/platforms/email/recommendations`
const readAt = '2026-07-31T18:00:00.000Z'
// The token in the command the CLI prints for the next page.
const NEXT_PAGE = /^More results: .* --page-token domains-2$/mu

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

const observation = {
  observationStatus: 'current',
  observedAt: readAt,
  resourceId: DOMAIN_ID
}

// What every page holds, whichever shape it pages its domains in.
const page = {
  coverage: {
    deliveryAdvice: 'unavailable',
    reputation: 'unavailable',
    sendingPolicies: 'available',
    sendingSetup: { observationStatus: 'current', observedAt: readAt }
  },
  readAt,
  recommendations: [
    {
      action: { code: 'review_domain_dns', resourceId: DOMAIN_ID },
      category: 'domain_health',
      code: 'domain_dns_records',
      description: 'A DNS record the domain needs is missing.',
      observationStatus: 'current',
      observedAt: readAt,
      scope: { resourceId: DOMAIN_ID, type: 'domain' },
      severity: 'warning',
      status: 'active',
      title: 'Fix the DNS records'
    }
  ]
}

// Serves each body in turn to the recommendation list, and runs the CLI
// against it.
const serve = async (
  ...bodies: unknown[]
): Promise<{
  captured: CapturedRequest[]
  invoke: (args: string[], json?: boolean) => Promise<Invocation>
}> => {
  const captured: CapturedRequest[] = []
  let origin = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    if (request.method !== 'GET' || url.pathname !== RECOMMENDATIONS_PATH) {
      response.writeHead(404, { 'content-type': 'application/problem+json' })
      response.end(JSON.stringify({ code: 'NOT_FOUND', status: 404 }))
      return
    }
    captured.push({ headers: request.headers, search: url.search })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(bodies[captured.length - 1]))
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  const invoke = async (args: string[], json = true): Promise<Invocation> => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli(
      [
        'project',
        'platform',
        'email',
        'recommendation',
        'list',
        ...args,
        '--project',
        PROJECT_ID,
        ...(json ? ['--json'] : ['--no-color'])
      ],
      {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        cwd: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { captured, invoke }
}

describe('email recommendation list as a tolerant reader', () => {
  test('reads the next-page token from the top level', async () => {
    const first = {
      ...page,
      domainObservations: [observation],
      futureField: { kept: true },
      nextPageToken: 'domains-2'
    }
    const last = { ...page, domainObservations: [observation] }
    const { captured, invoke } = await serve(first, first, last)

    const listed = await invoke(['--limit', '1'], false)
    expect(listed.exitCodes).toEqual([])
    expect(listed.stdout).toContain('Fix the DNS records')
    expect(listed.stderr).toMatch(NEXT_PAGE)

    const json = await invoke(['--limit', '1'])
    expect(json.exitCodes).toEqual([])
    expect(json.stderr).toBe('')
    expect(JSON.parse(json.stdout)).toEqual(first)

    // An absent token ends the list.
    const ended = await invoke(['--limit', '1', '--page-token', 'domains-2'])
    expect(ended.exitCodes).toEqual([])
    expect(ended.stderr).toBe('')
    expect(JSON.parse(ended.stdout)).toEqual(last)

    expect(captured.map(({ search }) => search)).toEqual([
      '?pageSize=1',
      '?pageSize=1',
      '?pageSize=1&pageToken=domains-2'
    ])
    expect(captured[0]?.headers.authorization).toBe(
      'Bearer project-access-token'
    )
  })

  test('reads the next-page token from domainPage while hasMore is true', async () => {
    const first = {
      ...page,
      domainPage: {
        hasMore: true,
        nextPageToken: 'domains-2',
        observations: [observation]
      }
    }
    const last = {
      ...page,
      domainPage: { hasMore: false, observations: [observation] }
    }
    const { invoke } = await serve(first, first, last)

    const listed = await invoke(['--limit', '1'], false)
    expect(listed.exitCodes).toEqual([])
    expect(listed.stdout).toContain('Fix the DNS records')
    expect(listed.stderr).toMatch(NEXT_PAGE)

    const json = await invoke(['--limit', '1'])
    expect(json.exitCodes).toEqual([])
    expect(json.stderr).toBe('')
    expect(JSON.parse(json.stdout)).toEqual(first)

    const ended = await invoke(['--limit', '1', '--page-token', 'domains-2'])
    expect(ended.exitCodes).toEqual([])
    expect(ended.stderr).toBe('')
    expect(JSON.parse(ended.stdout)).toEqual(last)
  })

  test('reads a page with neither shape as the last page', async () => {
    const { invoke } = await serve(page, page)

    const listed = await invoke(['--limit', '1'], false)
    expect(listed.exitCodes).toEqual([])
    expect(listed.stdout).toContain('Fix the DNS records')
    expect(listed.stderr).toBe('')

    const json = await invoke(['--limit', '1'])
    expect(json.exitCodes).toEqual([])
    expect(json.stderr).toBe('')
    expect(JSON.parse(json.stdout)).toEqual(page)
  })

  test('prefers the top level when a page has both shapes', async () => {
    const both = {
      ...page,
      domainPage: { hasMore: false, observations: [observation] },
      nextPageToken: 'domains-2'
    }
    const ended = {
      ...page,
      domainObservations: [observation],
      domainPage: {
        hasMore: true,
        nextPageToken: 'domains-3',
        observations: [observation]
      }
    }
    const { invoke } = await serve(both, ended)

    const continued = await invoke(['--limit', '1'], false)
    expect(continued.exitCodes).toEqual([])
    expect(continued.stderr).toMatch(NEXT_PAGE)

    const last = await invoke(
      ['--limit', '1', '--page-token', 'domains-2'],
      false
    )
    expect(last.exitCodes).toEqual([])
    expect(last.stderr).toBe('')
  })

  test.each([
    [
      'recommendations that are missing',
      { ...page, recommendations: undefined }
    ],
    [
      'a recommendation without its scope',
      {
        ...page,
        recommendations: [{ ...page.recommendations[0], scope: undefined }]
      }
    ],
    ['a body that is not an object', 'recommendations'],
    ['a null body', null]
  ])('reports %s as a protocol error', async (_name, body) => {
    const { invoke } = await serve(body)

    const failed = await invoke(['--limit', '1'])
    expect(failed.exitCodes).toEqual([1])
    expect(failed.stderr).toBe('')
    expect(JSON.parse(failed.stdout)).toMatchObject({
      error: {
        code: 'API_PROTOCOL_ERROR',
        message:
          "Photon's response didn't match what this version of the CLI expects."
      }
    })
  })
})
