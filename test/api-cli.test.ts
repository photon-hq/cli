import { deepStrictEqual } from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { SDK_API_VERSION } from '#sdk-version'
import type { ReadableInput } from '../src/core/input.ts'
import { photonUserAgent } from '../src/core/user-agent.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { captureApiVersions } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'
import { stagingTarget } from './target-support.ts'

// `photon api` runs through runCli against a local API. The commands generated
// from the pinned contract (test/generated/) stand in for the committed ones,
// so an API error can be compared with a generated command's. The routes are
// the committed table, with one write marked not to confirm, as the generator
// marks an operation whose risk marks say it is safe (the generator's own
// tests check that rule).
vi.mock(
  '../src/commands/generated/index.gen.ts',
  async () => await import('./generated/index.gen.ts')
)
vi.mock('../src/commands/generated/routes.gen.ts', async (importOriginal) => {
  const { apiRoutes } =
    await importOriginal<
      typeof import('../src/commands/generated/routes.gen.ts')
    >()
  return {
    apiRoutes: apiRoutes.map((route) =>
      route.operationId === 'markSpaceRead'
        ? { ...route, confirm: false }
        : route
    )
  }
})

const GENERATED_KEY = /^[0-9a-f-]{36}$/u
const organizationId = 'pho_org_00000000000000000000000001'
const projectId = 'pho_prj_00000000000000000000000001'
const spaceId = 'pho_spc_01h455vb4pex5vsknk084s0001'
const destinationId = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const ORGANIZATIONS = '/v1/organizations'
const SPACES = `/v1/projects/${projectId}/spaces`
const SPACE = `${SPACES}/${spaceId}`
const READ = `${SPACE}/read`
const DESTINATION = `/v1/projects/${projectId}/webhooks/destinations/${destinationId}`
const UNMATCHED = `/v1/projects/${projectId}/gadgets`
// A sign-in refresh goes here.
const DEVICE_TOKEN = '/v1/auth/device/token'

// A body with spacing, an escape and a trailing newline the CLI must keep.
const ORGANIZATIONS_BODY = `{ "data": [{"name": "Ada\\u0027s org", "organizationId": "${organizationId}"}],\n  "nextCursor": null }\n`
const space = {
  createdAt: '2026-07-31T18:00:00.000Z',
  details: {},
  id: spaceId,
  kind: 'direct',
  metadata: {},
  participantIds: [
    'pho_usr_00000000000000000000000001',
    'pho_usr_00000000000000000000000002'
  ],
  platform: 'whatsapp',
  projectId,
  updatedAt: '2026-07-31T18:00:00.000Z'
}
const unavailable = {
  code: 'UPSTREAM_UNAVAILABLE',
  detail: 'Spaces are unavailable.',
  status: 503,
  title: 'Service Unavailable',
  type: 'https://docs.photon.codes/errors/upstream-unavailable'
}

interface Answer {
  /** Sent as written when a string or bytes, as JSON otherwise. */
  readonly body?: unknown
  /** Closes the connection partway through the body. */
  readonly cut?: boolean
  readonly headers?: Readonly<Record<string, string>>
  readonly status?: number
}

interface Received {
  readonly body: unknown
  readonly headers: IncomingHttpHeaders
  readonly route: string
  readonly search: string
}

interface RunOptions {
  readonly answer?: boolean
  readonly stdin?: string
}

const servers: ReturnType<typeof createServer>[] = []
const directories: string[] = []

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text === '' ? undefined : (JSON.parse(text) as unknown)
}

const stdinOf = (text: string): ReadableInput =>
  Object.assign(Readable.from([text]), {
    isTTY: false
  }) as unknown as ReadableInput

const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'photon-api-'))
  directories.push(directory)
  return directory
}

// A local API that answers each route with its answers in turn, the last one
// from then on, and records every request.
const fakeApi = async (routes: Readonly<Record<string, readonly Answer[]>>) => {
  const received: Received[] = []
  const served = new Map<string, number>()
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const route = `${request.method ?? 'GET'} ${url.pathname}`
    received.push({
      body: await readBody(request),
      headers: request.headers,
      route,
      search: url.search
    })
    const answers = routes[route]
    const count = served.get(route) ?? 0
    served.set(route, count + 1)
    const answer = answers?.[Math.min(count, answers.length - 1)] ?? {
      body: { code: 'NOT_FOUND', status: 404, title: 'Not Found' },
      status: 404
    }
    const status = answer.status ?? 200
    if (answer.cut === true) {
      response.writeHead(status, {
        'content-length': '64',
        'content-type': 'application/json'
      })
      response.write('{"organizations":')
      setTimeout(() => response.socket?.destroy(), 50)
      return
    }
    response.writeHead(status, {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
      ...answer.headers
    })
    if (answer.body === undefined) {
      response.end()
      return
    }
    if (answer.body instanceof Uint8Array || typeof answer.body === 'string') {
      response.end(answer.body)
      return
    }
    response.end(JSON.stringify(answer.body))
  })
  servers.push(server)
  const versions = captureApiVersions(server)
  onTestFinished(() => {
    for (const { method, url, versions: sent } of versions) {
      deepStrictEqual(sent, [SDK_API_VERSION], `${method ?? '?'} ${url ?? '?'}`)
    }
  })
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    origin
  )
  const cwd = await temporaryDirectory()
  const run = async (args: string[], options: RunOptions = {}) => {
    const stderr = collector()
    const chunks: Buffer[] = []
    const stdout = {
      isTTY: false,
      write: (chunk: string | Uint8Array, callback?: () => void) => {
        chunks.push(Buffer.from(chunk))
        callback?.()
      }
    }
    const exitCodes: number[] = []
    const questions: string[] = []
    await runCli(args, {
      baseUrl: origin,
      clock: {
        now: () => 0,
        sleep: async () => {
          await Promise.resolve()
        },
        wallNow: () => TEST_NOW
      },
      ...(options.answer === undefined
        ? {}
        : {
            confirm: async (question: string) => {
              questions.push(question)
              return await Promise.resolve(options.answer ?? false)
            }
          }),
      configDirectory,
      cwd,
      env: {},
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdin: stdinOf(options.stdin ?? ''),
      stdout
    })
    return {
      exitCodes,
      questions,
      stderr: stderr.value(),
      stdout: Buffer.concat(chunks).toString('utf8'),
      stdoutBytes: Buffer.concat(chunks)
    }
  }
  return { cwd, origin, received, run }
}

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
  await Promise.all(
    directories
      .splice(0)
      .map(
        async (directory) =>
          await rm(directory, { force: true, recursive: true })
      )
  )
})

describe('photon api, a read', () => {
  test('prints the response body unchanged and exits 0, with the stored sign-in, Photon-Version and the CLI User-Agent', async () => {
    const api = await fakeApi({
      [`GET ${ORGANIZATIONS}`]: [{ body: ORGANIZATIONS_BODY }]
    })

    const result = await api.run(['api', ORGANIZATIONS])
    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toBe(ORGANIZATIONS_BODY)
    expect(result.stderr).toBe('')
    expect(api.received).toHaveLength(1)
    const headers = api.received.at(0)?.headers
    expect(headers?.authorization).toBe('Bearer project-access-token')
    expect(headers?.['photon-version']).toBe(SDK_API_VERSION)
    expect(headers?.['user-agent']).toBe(photonUserAgent({}))
    expect(headers?.['idempotency-key']).toBeUndefined()

    const json = await api.run(['api', ORGANIZATIONS, '--json'])
    expect(json.exitCodes).toEqual([])
    expect(json.stdout).toBe(ORGANIZATIONS_BODY)
  })

  test('refreshes the sign-in when Photon answers 401, and sends the request again', async () => {
    const api = await fakeApi({
      [`GET ${ORGANIZATIONS}`]: [
        {
          body: { code: 'UNAUTHENTICATED', status: 401, title: 'Unauthorized' },
          status: 401
        },
        { body: ORGANIZATIONS_BODY }
      ],
      [`POST ${DEVICE_TOKEN}`]: [
        {
          body: {
            access_token: 'rotated-access',
            expires_in: 300,
            refresh_token: 'rotated-refresh',
            user: {
              email: 'user_ada@example.test',
              first_name: 'Ada',
              id: 'user_ada',
              last_name: 'Lovelace'
            }
          }
        }
      ]
    })

    const result = await api.run(['api', ORGANIZATIONS])
    expect(result.exitCodes, result.stderr).toEqual([])
    expect(result.stdout).toBe(ORGANIZATIONS_BODY)
    expect(
      api.received.map(({ headers, route }) => [route, headers.authorization])
    ).toEqual([
      [`GET ${ORGANIZATIONS}`, 'Bearer project-access-token'],
      [`POST ${DEVICE_TOKEN}`, undefined],
      [`GET ${ORGANIZATIONS}`, 'Bearer rotated-access']
    ])
  })

  test('never asks, even though the contract gives no operation risk marks', async () => {
    const api = await fakeApi({
      [`GET ${UNMATCHED}`]: [{ body: { gadgets: [] } }],
      [`HEAD ${SPACES}`]: [{ status: 200 }]
    })

    const get = await api.run(['api', UNMATCHED], { answer: false })
    expect(get.questions).toEqual([])
    expect(get.exitCodes).toEqual([])
    expect(get.stdout).toBe('{"gadgets":[]}')

    const head = await api.run(['api', '--method', 'head', SPACES])
    expect(head.exitCodes).toEqual([])
    expect(head.stdout).toBe('')
    expect(api.received.map(({ route }) => route)).toEqual([
      `GET ${UNMATCHED}`,
      `HEAD ${SPACES}`
    ])
  })

  test('refuses --input and --idempotency-key, which only a write takes', async () => {
    const api = await fakeApi({})

    const input = await api.run([
      'api',
      ORGANIZATIONS,
      '-X',
      'GET',
      '--input',
      '-',
      '--json'
    ])
    expect(errorOf(input.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: "A GET request has no body, so it can't take --input."
    })
    const key = await api.run([
      'api',
      ORGANIZATIONS,
      '--idempotency-key',
      'k-1',
      '--json'
    ])
    expect(key.exitCodes).toEqual([2])
    expect(errorOf(key.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: 'A GET request changes nothing, so it takes no --idempotency-key.'
    })
    expect(api.received).toEqual([])
  })

  test('sends --field and --raw-field as the query string, after the query the path has', async () => {
    const api = await fakeApi({ [`GET ${SPACES}`]: [{ body: { data: [] } }] })

    const result = await api.run([
      'api',
      '-X',
      'GET',
      `${SPACES}?platform=whatsapp`,
      '-F',
      'limit=2',
      '-f',
      'cursor=a b'
    ])
    expect(result.exitCodes).toEqual([])
    expect(api.received[0]?.search).toBe(
      '?platform=whatsapp&cursor=a+b&limit=2'
    )
    expect(api.received[0]?.body).toBeUndefined()
  })

  test('prints the status line and the headers first with --include', async () => {
    const api = await fakeApi({
      [`GET ${SPACE}`]: [{ body: space, headers: { 'x-request-id': 'req_1' } }]
    })

    const result = await api.run(['api', SPACE, '--include'])
    expect(result.exitCodes).toEqual([])
    const [head = '', body] = result.stdout.split('\n\n')
    const [status, ...headers] = head.split('\n')
    expect(status).toBe('HTTP/1.1 200 OK')
    expect(headers).toContain('content-type: application/json')
    expect(headers).toContain('x-request-id: req_1')
    expect(JSON.parse(body ?? '')).toEqual(space)
  })
})

describe('photon api, a body that is not text', () => {
  test('prints bytes that are not UTF-8, and a byte order mark, as Photon sent them', async () => {
    const content = `${SPACE}/attachments/content`
    const image = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xfe])
    const marked = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('{}')
    ])
    const api = await fakeApi({
      [`GET ${content}`]: [
        { body: image, headers: { 'content-type': 'image/png' } }
      ],
      [`GET ${SPACE}`]: [{ body: marked }]
    })

    const binary = await api.run(['api', content])
    expect(binary.exitCodes).toEqual([])
    expect(binary.stdoutBytes.equals(Buffer.from(image))).toBe(true)
    const bom = await api.run(['api', SPACE])
    expect(bom.stdoutBytes.equals(marked)).toBe(true)
  })
})

describe('photon api, a write that confirms', () => {
  const DELETE = ['api', '-X', 'DELETE', DESTINATION]

  test('asks first, naming the method, the path and the operation, and sends nothing when the person says no', async () => {
    const api = await fakeApi({ [`DELETE ${DESTINATION}`]: [{ status: 204 }] })

    const declined = await api.run(DELETE, { answer: false })
    expect(declined.questions).toEqual([
      `Send DELETE ${DESTINATION} (deleteWebhookDestination)?`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toContain('Cancelled.')
    expect(api.received).toEqual([])

    const accepted = await api.run(DELETE, { answer: true })
    expect(accepted.exitCodes).toEqual([])
    expect(accepted.stdout).toBe('')
    expect(api.received.map(({ route }) => route)).toEqual([
      `DELETE ${DESTINATION}`
    ])
  })

  test('fails with CONFIRMATION_REQUIRED naming --yes where it cannot ask, and goes ahead with --yes', async () => {
    const api = await fakeApi({ [`DELETE ${DESTINATION}`]: [{ status: 204 }] })

    const refused = await api.run([...DELETE, '--json'])
    expect(refused.exitCodes).toEqual([2])
    expect(errorOf(refused.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would send DELETE ${DESTINATION} (deleteWebhookDestination). Confirm it with --yes.`,
      next: [
        expect.objectContaining({
          run: expect.stringContaining('--yes')
        })
      ]
    })
    expect(api.received).toEqual([])

    const confirmed = await api.run([...DELETE, '--yes', '--json'])
    expect(confirmed.exitCodes).toEqual([])
    expect(api.received.map(({ route }) => route)).toEqual([
      `DELETE ${DESTINATION}`
    ])
  })

  test('confirms a write to a path that matches no operation, and says why', async () => {
    const api = await fakeApi({})

    const asked = await api.run(['api', '-X', 'POST', UNMATCHED], {
      answer: false
    })
    expect(asked.questions).toEqual([
      `Send POST ${UNMATCHED}? It matches no operation in the API contract this version of the CLI has, so it counts as destructive.`
    ])

    const refused = await api.run(['api', '-X', 'POST', UNMATCHED, '--json'])
    expect(refused.exitCodes).toEqual([2])
    expect(errorOf(refused.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would send POST ${UNMATCHED}. Confirm it with --yes.`
    })
    expect(api.received).toEqual([])
  })

  test("doesn't ask for a write whose operation the generator marks safe", async () => {
    const api = await fakeApi({ [`POST ${READ}`]: [{ status: 204 }] })

    const result = await api.run(['api', '-X', 'POST', READ], {
      answer: false
    })
    expect(result.questions).toEqual([])
    expect(result.exitCodes).toEqual([])
    expect(api.received.map(({ route }) => route)).toEqual([`POST ${READ}`])
  })
})

describe("photon api, a write's Idempotency-Key and journal record", () => {
  const CREATE = [
    'api',
    SPACES,
    '-F',
    'platform=whatsapp',
    '-F',
    'participantIds[]=pho_usr_00000000000000000000000001',
    '-F',
    'participantIds[]=pho_usr_00000000000000000000000002',
    '--yes'
  ]

  test('sends the given key, records one api entry that operation view shows, and replays it with the same key', async () => {
    const api = await fakeApi({
      [`POST ${SPACES}`]: [
        {
          body: unavailable,
          headers: { 'retry-after': '3600' },
          status: 503
        },
        { body: space, status: 201 }
      ]
    })

    const failed = await api.run([
      ...CREATE,
      '--idempotency-key',
      'space-1',
      '--json'
    ])
    expect(failed.exitCodes).toEqual([1])
    expect(errorOf(failed.stdout)).toMatchObject({
      code: 'UPSTREAM_UNAVAILABLE'
    })
    expect(api.received).toHaveLength(1)
    expect(api.received[0]?.headers['idempotency-key']).toBe('space-1')
    expect(api.received[0]?.headers['content-type']).toBe('application/json')
    expect(api.received[0]?.body).toEqual({
      participantIds: space.participantIds,
      platform: 'whatsapp'
    })

    const listed = await api.run(['operation', 'list', '--json'])
    const { operations } = JSON.parse(listed.stdout) as {
      operations: Record<string, unknown>[]
    }
    expect(operations).toHaveLength(1)
    expect(operations[0]).toMatchObject({
      command: `api POST ${SPACES}`,
      kind: 'api',
      replayable: true
    })
    const operationId = String(operations[0]?.operationId)

    const shown = await api.run(['operation', 'view', operationId, '--json'])
    expect(JSON.parse(shown.stdout)).toMatchObject({
      operation: {
        command: `api POST ${SPACES}`,
        idempotencyKey: 'space-1',
        input: {
          apiOperation: 'createOrGetSpace',
          bodyFields: ['participantIds', 'platform'],
          method: 'POST',
          path: SPACES
        },
        kind: 'api',
        status: 'failed'
      }
    })

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes',
      '--json'
    ])
    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({ result: space })
    expect(api.received.map(({ route }) => route)).toEqual([
      `POST ${SPACES}`,
      `POST ${SPACES}`
    ])
    expect(api.received[1]?.headers['idempotency-key']).toBe('space-1')
    expect(api.received[1]?.body).toEqual(api.received[0]?.body)
  })

  test('makes a key for a POST when none is given, to a keyed operation and to a path that matches no operation', async () => {
    const api = await fakeApi({
      [`POST ${SPACES}`]: [{ body: space, status: 201 }],
      [`POST ${UNMATCHED}`]: [
        { body: unavailable, headers: { 'retry-after': '3600' }, status: 503 }
      ]
    })

    const keyed = await api.run(CREATE)
    expect(keyed.exitCodes).toEqual([])
    expect(JSON.parse(keyed.stdout)).toEqual(space)
    const unmatched = await api.run([
      'api',
      '-X',
      'POST',
      UNMATCHED,
      '--yes',
      '--json'
    ])
    expect(unmatched.exitCodes).toEqual([1])

    const [first, second] = api.received.map(
      ({ headers }) => headers['idempotency-key']
    )
    expect(first).toMatch(GENERATED_KEY)
    expect(second).toMatch(GENERATED_KEY)
    expect(second).not.toBe(first)
    const listed = await api.run(['operation', 'list', '--json'])
    const { operations } = JSON.parse(listed.stdout) as {
      operations: Record<string, unknown>[]
    }
    expect(operations).toEqual([
      expect.objectContaining({
        command: `api POST ${UNMATCHED}`,
        kind: 'api',
        replayable: false,
        status: 'failed'
      })
    ])
  })

  test('sends no key with a DELETE unless one is given', async () => {
    const api = await fakeApi({ [`DELETE ${DESTINATION}`]: [{ status: 204 }] })

    await api.run(['api', '-X', 'DELETE', DESTINATION, '--yes'])
    await api.run([
      'api',
      '-X',
      'DELETE',
      DESTINATION,
      '--idempotency-key',
      'delete-1',
      '--yes'
    ])
    expect(api.received[0]?.headers['idempotency-key']).toBeUndefined()
    expect(api.received[1]?.headers['idempotency-key']).toBe('delete-1')
  })

  test('sends the body from --input as written, with fields beside it in the query string', async () => {
    const api = await fakeApi({ [`POST ${SPACES}`]: [{ body: space }] })
    const body = { participantIds: space.participantIds, platform: 'sms' }

    const fromStdin = await api.run(
      ['api', SPACES, '--input', '-', '-F', 'dryRun=true', '--yes'],
      { stdin: JSON.stringify(body) }
    )
    expect(fromStdin.exitCodes).toEqual([])
    const file = join(api.cwd, 'space.json')
    await writeFile(file, JSON.stringify(body))
    const fromFile = await api.run(['api', SPACES, '--input', file, '--yes'])
    expect(fromFile.exitCodes).toEqual([])

    expect(api.received.map(({ body: sent }) => sent)).toEqual([body, body])
    expect(api.received.map(({ search }) => search)).toEqual([
      '?dryRun=true',
      ''
    ])
  })

  test('nests key[name] and key[] fields, and types -F values but not -f ones, as gh api does', async () => {
    const api = await fakeApi({ [`POST ${UNMATCHED}`]: [{ body: {} }] })

    const result = await api.run([
      'api',
      UNMATCHED,
      '-F',
      'metadata[count]=3',
      '-F',
      'metadata[on]=true',
      '-F',
      'metadata[none]=null',
      '-f',
      'metadata[code]=007',
      '-F',
      'items[][name]=a',
      '-F',
      'items[][size]=1',
      '-F',
      'items[][name]=b',
      '-F',
      'tags[]',
      '--yes'
    ])
    expect(result.exitCodes).toEqual([])
    expect(api.received[0]?.body).toEqual({
      items: [{ name: 'a', size: 1 }, { name: 'b' }],
      metadata: { code: '007', count: 3, none: null, on: true },
      tags: []
    })
  })
})

describe('photon api, where the sign-in goes', () => {
  test.each([
    [
      'https://evil.example/v1/organizations',
      `${CLI_NAME} api takes a path, not a URL`
    ],
    [
      '//evil.example/v1/organizations',
      'A path that starts with // names a host'
    ],
    ['evil.example/v1/organizations', 'The path must start with /v1/'],
    ['/v1/../evil', 'The path must start with /v1/ and stay under it'],
    ['/organizations', 'The path must start with /v1/']
  ])('refuses %s before any request', async (path, message) => {
    const api = await fakeApi({})

    const result = await api.run(['api', path, '--json'])
    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: expect.stringContaining(message)
    })
    expect(api.received).toEqual([])
  })

  test('refuses an Authorization or Idempotency-Key header, which it sets itself', async () => {
    const api = await fakeApi({})

    const authorization = await api.run([
      'api',
      ORGANIZATIONS,
      '-H',
      'Authorization: Bearer stolen',
      '--json'
    ])
    expect(authorization.exitCodes).toEqual([2])
    expect(errorOf(authorization.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: expect.stringContaining("--header can't set Authorization.")
    })
    const key = await api.run([
      'api',
      ORGANIZATIONS,
      '-H',
      'Idempotency-Key: k',
      '--json'
    ])
    expect(errorOf(key.stdout)).toMatchObject({
      detail: expect.stringContaining('--idempotency-key')
    })
    expect(api.received).toEqual([])
  })

  test('refuses a header value HTTP cannot carry, naming --header', async () => {
    const api = await fakeApi({})

    const result = await api.run([
      'api',
      ORGANIZATIONS,
      '-H',
      'X-Note: 5 €',
      '--json'
    ])
    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        'The --header value of X-Note can hold only printable ASCII and Latin-1 characters, with no line break.'
    })
    expect(api.received).toEqual([])
  })

  test('follows no redirect, so the sign-in never leaves the API origin', async () => {
    const elsewhere: string[] = []
    const other = createServer((request, response) => {
      elsewhere.push(`${request.method ?? 'GET'} ${request.url ?? '/'}`)
      response.end('{}')
    })
    servers.push(other)
    await new Promise<void>((resolve) => {
      other.listen(0, '127.0.0.1', resolve)
    })
    const location = `http://127.0.0.1:${(other.address() as AddressInfo).port.toString()}${ORGANIZATIONS}`
    const api = await fakeApi({
      [`GET ${ORGANIZATIONS}`]: [{ headers: { location }, status: 302 }]
    })

    const result = await api.run(['api', ORGANIZATIONS, '--json'])
    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({ code: 'API_ERROR' })
    expect(api.received).toHaveLength(1)
    expect(elsewhere).toEqual([])
  })

  test('gives a connection error when the connection closes partway through the body', async () => {
    const api = await fakeApi({ [`GET ${ORGANIZATIONS}`]: [{ cut: true }] })

    const result = await api.run(['api', ORGANIZATIONS, '--json'])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'API_CONNECTION_ERROR'
    })
    expect(result.exitCodes).toEqual([1])
  })

  test('sends the headers --header gives', async () => {
    const api = await fakeApi({ [`GET ${ORGANIZATIONS}`]: [{ body: '{}' }] })

    await api.run(['api', ORGANIZATIONS, '-H', 'Accept: application/json'])
    expect(api.received[0]?.headers.accept).toBe('application/json')
  })

  test('production builds refuse /v1/internal/ paths, escaped or not', async ({
    skip
  }) => {
    skip(stagingTarget, 'staging builds send them')
    const api = await fakeApi({})

    for (const path of [
      '/v1/internal/callbacks/key',
      '/v1/%69nternal/callbacks/key',
      '/v1/internal%2Fcallbacks',
      '/v1//internal/callbacks/key',
      '/v1/INTERNAL'
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: each run is checked on its own.
      const result = await api.run(['api', path, '--json'])
      expect(result.exitCodes, path).toEqual([2])
      expect(errorOf(result.stdout), path).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: "Paths under /v1/internal/ aren't part of Photon's public API."
      })
    }
    expect(api.received).toEqual([])
  })
})

describe('photon api, an API error', () => {
  test.each([
    [
      404,
      {
        code: 'NOT_FOUND',
        detail: 'Space not found.',
        status: 404,
        title: 'Not Found',
        type: 'https://docs.photon.codes/errors/not-found'
      },
      {}
    ],
    [
      429,
      {
        code: 'RATE_LIMITED',
        detail: 'Too many requests.',
        status: 429,
        title: 'Too Many Requests',
        type: 'https://docs.photon.codes/errors/rate-limited'
      },
      { 'retry-after': '3600', 'x-request-id': 'req_429' }
    ]
  ])(
    'gives a %i the --json error and exit code a generated command gives',
    async (status, body, headers) => {
      const api = await fakeApi({
        [`GET ${SPACE}`]: [{ body, headers, status }]
      })

      const generated = await api.run([
        'project',
        'space',
        'view',
        spaceId,
        '--project',
        projectId,
        '--json'
      ])
      const raw = await api.run(['api', SPACE, '--json'])
      expect(generated.exitCodes).not.toEqual([])
      expect(raw.exitCodes).toEqual(generated.exitCodes)
      expect(errorOf(raw.stdout)).toEqual(errorOf(generated.stdout))
      expect(errorOf(raw.stdout)).toMatchObject({
        code: body.code,
        message: body.detail
      })
    }
  )
})
