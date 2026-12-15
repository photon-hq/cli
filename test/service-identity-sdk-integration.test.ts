import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import type {
  CreateServiceIdentityM2MClientOutput,
  GetServiceIdentityOutput
} from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// The two Service Identity commands that print a secret once, through the
// real SDK against a local server: the request each sends, the response it
// prints, and the --debug trace, which never holds the secret.

interface CapturedRequest {
  body: unknown
  headers: IncomingHttpHeaders
  method: string
  pathname: string
}

interface Answer {
  body: object
  status: number
}

interface Invocation {
  exitCodes: number[]
  stderr: string
  stdout: string
}

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const SERVICE_IDENTITY_ID = 'pho_si_01h455vb4pex5vsknk084sn02q'
const CREDENTIAL_ID = 'pho_scred_01h455vb4pex5vsknk084sn02q'
const CLIENT_ID = 'client_01h455vb4pex5vsknk084sn02q'
const CLIENT_SECRET = 'service-identity-m2m-client-secret-value'
const SERVICE_IDENTITY = `/v1/organizations/${ORGANIZATION_ID}/service-identities/${SERVICE_IDENTITY_ID}`
const M2M_CLIENTS = `${SERVICE_IDENTITY}/credentials/m2m-clients`
const ROTATE_SECRET = `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}/rotate-secret`
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const timestamp = '2026-07-31T18:00:00.000Z'
const SAVE_WARNING_PATTERN =
  /^Warning: Save this M2M client secret now\. It cannot be retrieved again\.\n/u

const serviceIdentity = {
  appInstallationManaged: false,
  createdAt: timestamp,
  createdByAccountId: 'pho_acc_00000000000000000000000002',
  name: 'Deploy bot',
  organizationId: ORGANIZATION_ID,
  permissions: ['organization:read'],
  serviceIdentityId: SERVICE_IDENTITY_ID,
  status: 'active',
  updatedAt: timestamp,
  updatedByAccountId: 'pho_acc_00000000000000000000000002',
  version: '4'
} satisfies Declared<NonNullable<GetServiceIdentityOutput>>

const m2mClient = (secret: string | null) =>
  ({
    clientId: CLIENT_ID,
    createdAt: timestamp,
    expiresAt: null,
    id: CREDENTIAL_ID,
    kind: 'm2m_client',
    label: 'Billing worker',
    previousSecret: null,
    secret,
    secretHint: 'value',
    serviceIdentityId: SERVICE_IDENTITY_ID,
    updatedAt: timestamp
  }) as Declared<NonNullable<CreateServiceIdentityM2MClientOutput>>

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

const readBody = async (
  request: AsyncIterable<Buffer | string>
): Promise<unknown> => {
  let text = ''
  for await (const chunk of request) {
    text += chunk.toString()
  }
  return text.length === 0 ? undefined : (JSON.parse(text) as unknown)
}

// Serves the identity, and answers each write to its path with the next of
// its answers.
const serve = async (
  writes: Readonly<Record<string, readonly Answer[]>>
): Promise<{
  captured: CapturedRequest[]
  invoke: (args: string[]) => Promise<Invocation>
}> => {
  const captured: CapturedRequest[] = []
  const answered = new Map<string, number>()
  let origin = ''
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? '/', origin)
    const method = request.method ?? 'GET'
    const body = await readBody(request)
    captured.push({ body, headers: request.headers, method, pathname })
    const answers = writes[pathname]
    let answer: Answer | undefined
    if (method === 'GET' && pathname === SERVICE_IDENTITY) {
      answer = { body: serviceIdentity, status: 200 }
    } else if (method === 'POST' && answers !== undefined) {
      const index = answered.get(pathname) ?? 0
      answered.set(pathname, index + 1)
      answer = answers[index]
    }
    if (answer === undefined) {
      response.writeHead(404, { 'content-type': 'application/problem+json' })
      response.end(JSON.stringify({ code: 'NOT_FOUND', status: 404 }))
      return
    }
    response.writeHead(answer.status, {
      'content-type':
        answer.status >= 400 ? 'application/problem+json' : 'application/json',
      'x-request-id': `request_${captured.length.toString()}`
    })
    response.end(JSON.stringify(answer.body))
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  const invoke = async (args: string[]): Promise<Invocation> => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli([...args, '--org', ORGANIZATION_ID, '--json'], {
      baseUrl: origin,
      configDirectory: authenticated.configDirectory,
      cwd: authenticated.configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdout
    })
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { captured, invoke }
}

const writesTo = (captured: readonly CapturedRequest[], path: string) =>
  captured.filter(
    ({ method, pathname }) => method === 'POST' && pathname === path
  )

// The --debug trace JSON mode writes on stderr's last line, after the
// warning to save the secret.
const debugExchanges = (stderr: string) =>
  (
    JSON.parse(stderr.trimEnd().split('\n').at(-1) ?? '') as {
      debug: {
        http: {
          exchanges: {
            request: { method: string; url: string }
            response?: { body: unknown; status: number }
          }[]
        }
      }
    }
  ).debug.http.exchanges

describe('org service-identity credential m2m-client create through the SDK', () => {
  test('sends the label, the identity version it read and a UUID Idempotency-Key, prints the 201 unchanged, and --debug redacts the secret', async () => {
    const { captured, invoke } = await serve({
      [M2M_CLIENTS]: [{ body: m2mClient(CLIENT_SECRET), status: 201 }]
    })

    const created = await invoke([
      'org',
      'service-identity',
      'credential',
      'm2m-client',
      'create',
      SERVICE_IDENTITY_ID,
      '--label',
      'Billing worker',
      '--debug'
    ])

    expect(created.exitCodes).toEqual([])
    expect(JSON.parse(created.stdout)).toEqual(m2mClient(CLIENT_SECRET))
    const [write, ...more] = writesTo(captured, M2M_CLIENTS)
    expect(more).toEqual([])
    expect(write?.body).toEqual({
      expectedIdentityVersion: '4',
      label: 'Billing worker'
    })
    expect(write?.headers['idempotency-key']).toMatch(UUID_V4_PATTERN)
    expect(write?.headers['content-type']).toContain('application/json')
    expect(created.stderr).not.toContain(CLIENT_SECRET)
    expect(created.stderr).toMatch(SAVE_WARNING_PATTERN)
    expect(debugExchanges(created.stderr)).toMatchObject([
      { request: { method: 'GET' }, response: { status: 200 } },
      {
        request: { method: 'POST' },
        response: {
          body: { kind: 'json', value: { secret: '[REDACTED]' } },
          status: 201
        }
      }
    ])
  })

  test('prints the client without its secret when a retry is answered 200 with secret null', async () => {
    const { invoke } = await serve({
      [M2M_CLIENTS]: [{ body: m2mClient(null), status: 200 }]
    })

    const created = await invoke([
      'org',
      'service-identity',
      'credential',
      'm2m-client',
      'create',
      SERVICE_IDENTITY_ID,
      '--label',
      'Billing worker',
      '--idempotency-key',
      '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'
    ])

    expect(created.exitCodes).toEqual([])
    expect(JSON.parse(created.stdout)).toEqual(m2mClient(null))
  })
})

describe('org service-identity credential secret rotate through the SDK', () => {
  const rotate = [
    'org',
    'service-identity',
    'credential',
    'secret',
    'rotate',
    SERVICE_IDENTITY_ID,
    CREDENTIAL_ID,
    '--yes'
  ]

  test('sends expirePreviousSecretIn and a UUID Idempotency-Key, prints the new secret, and --debug redacts it', async () => {
    const { captured, invoke } = await serve({
      [ROTATE_SECRET]: [
        { body: { secret: CLIENT_SECRET }, status: 200 },
        { body: { secret: CLIENT_SECRET }, status: 200 }
      ]
    })

    const rotated = await invoke([...rotate, '--debug'])
    const emergency = await invoke([...rotate, '--emergency'])

    expect(rotated.exitCodes).toEqual([])
    expect(JSON.parse(rotated.stdout)).toEqual({ secret: CLIENT_SECRET })
    expect(emergency.exitCodes).toEqual([])
    const [first, second, ...more] = writesTo(captured, ROTATE_SECRET)
    expect(more).toEqual([])
    expect(first?.body).toEqual({ expirePreviousSecretIn: 3600 })
    expect(second?.body).toEqual({ expirePreviousSecretIn: 0 })
    expect(first?.headers['idempotency-key']).toMatch(UUID_V4_PATTERN)
    expect(second?.headers['idempotency-key']).toMatch(UUID_V4_PATTERN)
    expect(second?.headers['idempotency-key']).not.toBe(
      first?.headers['idempotency-key']
    )
    expect(rotated.stderr).not.toContain(CLIENT_SECRET)
    expect(rotated.stderr).toMatch(SAVE_WARNING_PATTERN)
    expect(debugExchanges(rotated.stderr)).toMatchObject([
      {
        request: { method: 'POST' },
        response: {
          body: { kind: 'json', value: { secret: '[REDACTED]' } },
          status: 200
        }
      }
    ])
  })

  test("fails with SERVICE_IDENTITY_SECRET_NOT_DELIVERED when the SDK's retry is answered without the secret", async () => {
    const { captured, invoke } = await serve({
      [ROTATE_SECRET]: [
        {
          body: {
            code: 'SERVICE_UNAVAILABLE',
            status: 503,
            title: 'Service Unavailable'
          },
          status: 503
        },
        { body: { secret: null }, status: 200 }
      ]
    })

    const failed = await invoke(rotate)

    const [first, retry, ...more] = writesTo(captured, ROTATE_SECRET).map(
      ({ headers }) => headers['idempotency-key']
    )
    expect(first).toMatch(UUID_V4_PATTERN)
    expect(retry).toBe(first)
    expect(more).toEqual([])
    expect(failed.exitCodes).toEqual([1])
    expect(failed.stdout).not.toContain('null')
    expect(JSON.parse(failed.stdout)).toMatchObject({
      error: {
        code: 'SERVICE_IDENTITY_SECRET_NOT_DELIVERED',
        message: 'Photon did not return the M2M client secret.',
        next: [
          {
            description: 'Rotate it again',
            run: `${CLI_NAME} org service-identity credential secret rotate ${SERVICE_IDENTITY_ID} ${CREDENTIAL_ID}`
          }
        ],
        retryable: false
      }
    })
  })
})
