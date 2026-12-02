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
import { afterEach, describe, expect, test, vi } from 'vitest'
import { BUILD_CONFIG } from '../src/build-config.ts'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'

// The writes generated from the pinned contract (test/generated/, written by
// test/command-generator.test.ts) run through the registry, runCli and the
// SDK against a local API: previewOrganizationChange for a nested body and
// --input, changePlan for Idempotency-Key, the journal and a 202 whose
// Location is the billing operation, connectTelegramBot for a 202 whose
// Location's response holds the operation, and deleteWebhookDestination for
// a path ID in the question. One more command, made here, gives a body array
// the most items a contract allows and a body ID field its pattern, which
// none of those has.
vi.mock('../src/commands/generated/index.gen.ts', async () => {
  const fixture = await import('./generated/index.gen.ts')
  const { generatedCommand: command } = await import(
    '../src/commands/generated-command.ts'
  )
  const createSpace = command({
    arguments: [],
    call: async (api, input, options) =>
      await api.raw.projects.createOrGetSpace(
        input as Parameters<typeof api.raw.projects.createOrGetSpace>[0],
        options
      ),
    columns: [],
    command: ['project', 'space', 'create'],
    description: 'Create or get a Space',
    operationId: 'createOrGetSpace',
    options: [
      {
        description: 'The Users in the Space',
        field: 'participantIds',
        in: 'body',
        maxItems: 2,
        name: 'participant-ids',
        required: true,
        type: 'json'
      },
      {
        description: 'Fields of your own',
        field: 'metadata',
        in: 'body',
        name: 'metadata',
        type: 'json'
      },
      {
        choices: ['imessage', 'sms', 'whatsapp'],
        description: 'The platform',
        field: 'platform',
        in: 'body',
        name: 'platform',
        required: true,
        type: 'enum'
      },
      {
        description: 'A Space to copy settings from',
        field: 'templateSpaceId',
        in: 'body',
        name: 'template-space-id',
        pattern: '^pho_spc_[0-7][0-9a-hjkmnp-tv-z]{25}$',
        type: 'string'
      }
    ],
    scope: { field: 'id', kind: 'project' },
    write: {
      body: 'required',
      confirm: false,
      idempotencyKey: 'Idempotency-Key',
      journal: 'keyed'
    }
  })
  return {
    ...fixture,
    generatedCommands: [...fixture.generatedCommands, createSpace]
  }
})

const GENERATED_KEY = /^[0-9a-f-]{36}$/u
const timestamp = '2026-07-31T18:00:00.000Z'
const periodEnd = '2026-08-31T00:00:00.000Z'
const organizationId = 'pho_org_00000000000000000000000001'
const projectId = 'pho_prj_00000000000000000000000001'
const destinationId = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const platformOperationId = 'pho_opr_01h455vb4pex5vsknk084sn02q'
const billingOperationId = 'bop_01h455vb4pex5vsknk084sn02q'
const ORG = `/v1/organizations/${organizationId}`
const PROJECT = `/v1/projects/${projectId}`
const PREVIEW = `POST ${ORG}/billing/preview`
const PURCHASE = `POST ${ORG}/billing/projects/${projectId}/purchase`
const BILLING_OPERATION = `GET ${PROJECT}/billing/operations/${billingOperationId}`
const TELEGRAM = `POST ${PROJECT}/platforms/telegram/bots`
const PLATFORM_OPERATION = `GET ${PROJECT}/platforms/operations/${platformOperationId}`
const DESTINATION = `DELETE ${PROJECT}/webhooks/destinations/${destinationId}`
const SPACES = `POST ${PROJECT}/spaces`

const fixedCharge = { fixedChargeCode: 'imessage_dedicated_line', increment: 1 }
const preview = {
  balanceAfterCents: null,
  change: {
    effectiveAt: periodEnd,
    minimumCommitment: null,
    timing: 'period_end',
    type: 'plan_change',
    unsoldFixedCharges: [],
    unusedTimeCredit: null
  },
  dueLater: { currency: 'USD', lines: [], totalCents: 0 },
  dueNow: {
    creditsCents: 0,
    currency: 'USD',
    discountCents: 0,
    feesCents: 0,
    lines: [],
    taxesCents: 0,
    totalCents: 0
  },
  nextCharge: null,
  nextInvoiceAt: null,
  timeZone: 'UTC',
  upcomingInvoices: []
}
const billingOperation = (status: 'pending' | 'succeeded') => ({
  failure: null,
  kind: 'change_plan',
  operationId: billingOperationId,
  paymentAction: null,
  resolvedAt: status === 'pending' ? null : timestamp,
  result:
    status === 'pending'
      ? null
      : { effectiveAt: periodEnd, type: 'version', version: 'version_1' },
  status,
  submittedAt: timestamp
})
const platformOperation = (state: string) => ({
  cancellable: false,
  createdAt: timestamp,
  operationId: platformOperationId,
  projectId,
  resourceType: 'telegram_bot',
  state,
  type: 'resource.provision',
  updatedAt: timestamp
})
const tombstone = {
  apiVersion: '2026-07-01',
  createdAt: timestamp,
  deletedAt: timestamp,
  description: null,
  destinationId,
  enabledEvents: ['message.created'],
  name: 'Production hook',
  projectId,
  status: 'disabled',
  updatedAt: timestamp,
  url: 'https://hooks.example.test/deliver'
}
const space = {
  createdAt: timestamp,
  details: {},
  id: 'pho_spc_01h455vb4pex5vsknk084s0001',
  kind: 'direct',
  metadata: {},
  participantIds: [
    'pho_usr_00000000000000000000000001',
    'pho_usr_00000000000000000000000002'
  ],
  platform: 'whatsapp',
  projectId,
  updatedAt: timestamp
}
const unavailable = {
  code: 'UPSTREAM_UNAVAILABLE',
  detail: 'Billing is unavailable.',
  status: 503,
  title: 'Service Unavailable',
  type: 'https://docs.photon.codes/errors/upstream-unavailable'
}

interface Answer {
  readonly body?: unknown
  /** Closes the connection without an answer. */
  readonly drop?: true
  readonly headers?: Readonly<Record<string, string>>
  readonly status?: number
}

interface Received {
  readonly body: unknown
  readonly headers: IncomingHttpHeaders
  readonly route: string
}

interface RunOptions {
  /** Answers each question, and records it. */
  readonly answer?: boolean
  /** No saved credential. */
  readonly signedOut?: boolean
  readonly stdin?: string
  /** Standard input, output and error are terminals. */
  readonly terminal?: boolean
}

interface Run {
  readonly exitCodes: number[]
  readonly questions: string[]
  readonly sleeps: number[]
  readonly stderr: string
  readonly stdout: string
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

const stdinOf = (text: string, isTTY: boolean): ReadableInput =>
  Object.assign(Readable.from([text]), { isTTY }) as unknown as ReadableInput

const temporaryDirectory = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'photon-generated-write-'))
  directories.push(directory)
  return directory
}

// A local API that answers each route with its answers in turn, the last
// one from then on, and records every request.
const fakeApi = async (routes: Readonly<Record<string, readonly Answer[]>>) => {
  const received: Received[] = []
  const served = new Map<string, number>()
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const route = `${request.method ?? 'GET'} ${url.pathname}`
    received.push({
      body: await readBody(request),
      headers: request.headers,
      route
    })
    const answers = routes[route]
    const count = served.get(route) ?? 0
    served.set(route, count + 1)
    const answer = answers?.[Math.min(count, answers.length - 1)] ?? {
      body: { code: 'NOT_FOUND', status: 404, title: 'Not Found' },
      status: 404
    }
    if (answer.drop === true) {
      request.socket.destroy()
      return
    }
    const status = answer.status ?? 200
    response.writeHead(status, {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json',
      ...answer.headers
    })
    response.end(answer.body === undefined ? '' : JSON.stringify(answer.body))
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    origin
  )
  const signedOut = await temporaryDirectory()
  const run = async (
    args: string[],
    options: RunOptions = {}
  ): Promise<Run> => {
    const terminal = options.terminal ?? false
    const stderr = collector(terminal)
    const stdout = collector(terminal)
    const exitCodes: number[] = []
    const questions: string[] = []
    const sleeps: number[] = []
    await runCli(args, {
      baseUrl: origin,
      clock: {
        now: () => 0,
        sleep: async (durationMs) => {
          sleeps.push(durationMs)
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
      configDirectory: options.signedOut === true ? signedOut : configDirectory,
      cwd: signedOut,
      env: {},
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdin: stdinOf(options.stdin ?? '', terminal),
      stdout
    })
    return {
      exitCodes,
      questions,
      sleeps,
      stderr: stderr.value(),
      stdout: stdout.value()
    }
  }
  return { received, run }
}

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const jsonFile = async (name: string, text: string): Promise<string> => {
  const path = join(await temporaryDirectory(), name)
  await writeFile(path, text)
  return path
}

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

const DELETE_DESTINATION = [
  'project',
  'webhook',
  'destination',
  'delete',
  destinationId,
  '--project',
  projectId
]
const PREVIEW_CHANGE = ['org', 'billing', 'preview', '--org', organizationId]
const PURCHASE_PLAN = [
  'org',
  'billing',
  'project',
  'purchase',
  '--org',
  organizationId,
  '--project-id',
  projectId
]
const PLAN_FLAGS = ['--category', 'platforms', '--plan-code', 'business']
const CONNECT_BOT = [
  'project',
  'platform',
  'telegram',
  'bot',
  'create',
  '--project',
  projectId
]

describe('a generated write that confirms', () => {
  test('asks first, naming what it does and the IDs it acts on, then sends it', async () => {
    const api = await fakeApi({ [DESTINATION]: [{ body: tombstone }] })

    const result = await api.run([...DELETE_DESTINATION, '--json'], {
      answer: true
    })
    expect(result.questions).toEqual([
      `Delete webhook destination ${destinationId} in project ${projectId}?`
    ])
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(tombstone)
    expect(api.received.map(({ route }) => route)).toEqual([DESTINATION])
  })

  test('sends nothing when the person says no', async () => {
    const api = await fakeApi({ [DESTINATION]: [{ body: tombstone }] })

    const result = await api.run(DELETE_DESTINATION, { answer: false })
    expect(result.exitCodes).toEqual([1])
    expect(result.stderr).toContain('Cancelled.')
    expect(api.received).toEqual([])
  })

  test('fails with CONFIRMATION_REQUIRED naming --yes where it cannot ask, and goes ahead with --yes', async () => {
    const api = await fakeApi({ [DESTINATION]: [{ body: tombstone }] })

    const refused = await api.run([...DELETE_DESTINATION, '--json'])
    expect(refused.exitCodes).toEqual([2])
    expect(errorOf(refused.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would delete webhook destination ${destinationId} in project ${projectId}. Confirm it with --yes.`,
      next: [
        expect.objectContaining({
          run: expect.stringContaining('--yes')
        })
      ]
    })
    expect(api.received).toEqual([])

    const confirmed = await api.run([...DELETE_DESTINATION, '--yes', '--json'])
    expect(confirmed.exitCodes).toEqual([])
    expect(api.received.map(({ route }) => route)).toEqual([DESTINATION])
  })

  test('says which IDs a path flag gives, with the organization', async () => {
    const api = await fakeApi({})

    const result = await api.run(
      [...PURCHASE_PLAN, ...PLAN_FLAGS, '--no-wait'],
      { answer: false }
    )
    expect(result.questions).toEqual([
      `Change plan for project ID ${projectId} in organization ${organizationId}?`
    ])
    expect(api.received).toEqual([])
  })
})

describe("a generated write's Idempotency-Key and journal record", () => {
  test('sends the key, records the write under the generated kind, and replays it with the same key', async () => {
    const api = await fakeApi({
      [BILLING_OPERATION]: [{ body: billingOperation('succeeded') }],
      [PURCHASE]: [
        {
          body: unavailable,
          headers: { 'retry-after': '3600' },
          status: 503
        },
        {
          body: billingOperation('pending'),
          headers: {
            location: `${PROJECT}/billing/operations/${billingOperationId}`,
            'retry-after': '0'
          },
          status: 202
        }
      ]
    })

    const failed = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--idempotency-key',
      'plan-change-1',
      '--yes',
      '--json'
    ])
    expect(failed.exitCodes).toEqual([1])
    expect(api.received).toHaveLength(1)
    expect(api.received[0]?.headers['idempotency-key']).toBe('plan-change-1')
    expect(api.received[0]?.body).toEqual({
      category: 'platforms',
      planCode: 'business'
    })

    const listed = await api.run(['operation', 'list', '--json'])
    const [record] = (
      JSON.parse(listed.stdout) as { operations: Record<string, unknown>[] }
    ).operations
    expect(record).toMatchObject({
      command: 'org billing project purchase',
      kind: 'generated',
      replayable: true
    })
    const operationId = String(record?.operationId)

    const shown = await api.run(['operation', 'view', operationId, '--json'])
    expect(JSON.parse(shown.stdout)).toMatchObject({
      operation: {
        command: 'org billing project purchase',
        idempotencyKey: 'plan-change-1',
        input: {
          apiOperation: 'changePlan',
          bodyFields: ['category', 'planCode'],
          path: { organizationId, projectId }
        },
        kind: 'generated',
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
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      result: billingOperation('succeeded')
    })
    expect(api.received.map(({ route }) => route)).toEqual([
      PURCHASE,
      PURCHASE,
      BILLING_OPERATION
    ])
    expect(api.received[1]?.headers['idempotency-key']).toBe('plan-change-1')
    expect(api.received[1]?.body).toEqual(api.received[0]?.body)
  })

  test('makes a key when none is given', async () => {
    const api = await fakeApi({
      [PURCHASE]: [{ body: billingOperation('pending'), status: 202 }]
    })

    const result = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([])
    expect(api.received[0]?.headers['idempotency-key']).toMatch(GENERATED_KEY)
  })
})

describe('a generated write that loses its connection', () => {
  test('says to check with the command that shows what it changes, since it cannot be replayed', async () => {
    const api = await fakeApi({ [DESTINATION]: [{ drop: true }] })

    const failed = await api.run([...DELETE_DESTINATION, '--yes', '--json'])
    expect(failed.exitCodes).toEqual([1])
    const error = errorOf(failed.stdout)
    const check = {
      description:
        'Check whether the change took effect before you run the command again',
      run: `${CLI_NAME} project webhook destination view ${destinationId} --project ${projectId}`
    }
    expect(error).toMatchObject({
      code: 'API_CONNECTION_ERROR',
      next: [check],
      replayable: false
    })

    const shown = await api.run([
      'operation',
      'view',
      String(error.operationId),
      '--json'
    ])
    expect(JSON.parse(shown.stdout)).toMatchObject({
      operation: {
        failure: { remediation: [`${check.description}: ${check.run}`] },
        status: 'outcome-unknown'
      }
    })
  })
})

describe('a generated write that Photon accepts with a 202', () => {
  test('follows its Location through the poller, waiting what each Retry-After says, and prints the result', async () => {
    const api = await fakeApi({
      [BILLING_OPERATION]: [
        {
          body: billingOperation('pending'),
          headers: { 'retry-after': 'Wed, 21 Oct 2015 07:28:00 GMT' }
        },
        { body: billingOperation('pending'), headers: { 'retry-after': '1' } },
        { body: billingOperation('succeeded') }
      ],
      [PURCHASE]: [
        {
          body: billingOperation('pending'),
          headers: {
            location: `${BUILD_CONFIG.apiOrigin}${PROJECT}/billing/operations/${billingOperationId}`,
            'retry-after': '3'
          },
          status: 202
        }
      ]
    })

    const result = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(billingOperation('succeeded'))
    expect(result.sleeps).toEqual([3000, 0, 1000])
    expect(api.received.map(({ route }) => route)).toEqual([
      PURCHASE,
      BILLING_OPERATION,
      BILLING_OPERATION,
      BILLING_OPERATION
    ])
  })

  test('prints the operation Photon accepted with --no-wait', async () => {
    const api = await fakeApi({
      [PURCHASE]: [
        {
          body: billingOperation('pending'),
          headers: {
            location: `${PROJECT}/billing/operations/${billingOperationId}`
          },
          status: 202
        }
      ]
    })

    const result = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(billingOperation('pending'))
    expect(api.received.map(({ route }) => route)).toEqual([PURCHASE])
  })

  test('records the work its Location names as the remote operation, so a wait that fails still names it', async () => {
    const api = await fakeApi({
      [BILLING_OPERATION]: [
        {
          body: unavailable,
          headers: { 'retry-after': '3600' },
          status: 503
        }
      ],
      [PURCHASE]: [
        {
          body: billingOperation('pending'),
          headers: {
            location: `${PROJECT}/billing/operations/${billingOperationId}`,
            'retry-after': '0'
          },
          status: 202
        }
      ]
    })

    const result = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([1])
    const listed = await api.run(['operation', 'list', '--json'])
    const operationId = String(
      (JSON.parse(listed.stdout) as { operations: { operationId: string }[] })
        .operations[0]?.operationId
    )
    const shown = await api.run(['operation', 'view', operationId, '--json'])
    expect(JSON.parse(shown.stdout)).toMatchObject({
      operation: {
        command: 'org billing project purchase',
        remoteOperationId: billingOperationId
      }
    })
  })

  test('reads the work from the field of the response that holds it, and fails when it fails or is cancelled', async () => {
    const accepted = {
      body: platformOperation('pending'),
      headers: {
        location: `${PROJECT}/platforms/operations/${platformOperationId}`,
        'retry-after': '2'
      },
      status: 202
    }
    const done = await fakeApi({
      [PLATFORM_OPERATION]: [
        { body: { operation: platformOperation('running') } },
        { body: { operation: platformOperation('succeeded') } }
      ],
      [TELEGRAM]: [accepted]
    })

    const result = await done.run([...CONNECT_BOT, '--yes', '--json'])
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual({
      operation: platformOperation('succeeded')
    })
    expect(result.sleeps).toEqual([2000, 2000])
    expect(done.received[0]?.body).toEqual({})

    const cancelled = await fakeApi({
      [PLATFORM_OPERATION]: [
        { body: { operation: platformOperation('cancelled') } }
      ],
      [TELEGRAM]: [accepted]
    })
    const stopped = await cancelled.run([...CONNECT_BOT, '--yes', '--json'])
    expect(stopped.exitCodes).toEqual([1])
    expect(errorOf(stopped.stdout)).toMatchObject({
      code: 'API_OPERATION_CANCELLED',
      message: 'The work Photon accepted was cancelled.'
    })

    const rejected = {
      code: 'TELEGRAM_CONFIGURATION_FAILED',
      detail: 'Telegram did not accept the webhook for the bot.',
      remediation: { action: 'Start a new Telegram bot setup.' },
      status: 502,
      title: 'Telegram Configuration Failed',
      type: 'https://photon.codes/docs/problems/telegram-configuration-failed'
    }
    const failing = await fakeApi({
      [PLATFORM_OPERATION]: [
        {
          body: {
            operation: { ...platformOperation('failed'), error: rejected }
          }
        }
      ],
      [TELEGRAM]: [accepted]
    })
    const failed = await failing.run([...CONNECT_BOT, '--yes', '--json'])
    expect(failed.exitCodes).toEqual([1])
    expect(errorOf(failed.stdout)).toMatchObject({
      code: rejected.code,
      detail: rejected.detail,
      message: 'Photon could not complete the work it accepted.'
    })
  })

  test("fails when its Location doesn't name the operation it is followed through", async () => {
    const api = await fakeApi({
      [TELEGRAM]: [
        {
          body: platformOperation('pending'),
          headers: { location: `${PROJECT}/spaces` },
          status: 202
        }
      ]
    })

    const result = await api.run([...CONNECT_BOT, '--yes', '--json'])
    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'API_PROTOCOL_ERROR',
      detail:
        "Photon accepted the request, but its 202 response's Location doesn't name /v1/projects/{projectId}/platforms/operations/{operationId}."
    })
    expect(api.received.map(({ route }) => route)).toEqual([TELEGRAM])
  })

  // The generator follows a 202 only when its schema requires the state, so
  // the SDK's response check fails a response without it.
  test('fails when the work has no state, rather than reading it as done', async () => {
    const stateless = Object.fromEntries(
      Object.entries(platformOperation('pending')).filter(
        ([key]) => key !== 'state'
      )
    )
    const headers = {
      location: `${PROJECT}/platforms/operations/${platformOperationId}`
    }
    const unsaid = await fakeApi({
      [TELEGRAM]: [{ body: stateless, headers, status: 202 }]
    })
    const first = await unsaid.run([...CONNECT_BOT, '--yes', '--json'])
    expect(first.exitCodes).toEqual([1])
    expect(errorOf(first.stdout).code).toBe('API_PROTOCOL_ERROR')
    expect(unsaid.received.map(({ route }) => route)).toEqual([TELEGRAM])

    const lost = await fakeApi({
      [PLATFORM_OPERATION]: [{ body: { operation: stateless } }],
      [TELEGRAM]: [{ body: platformOperation('pending'), headers, status: 202 }]
    })
    const later = await lost.run([...CONNECT_BOT, '--yes', '--json'])
    expect(later.exitCodes).toEqual([1])
    expect(errorOf(later.stdout).code).toBe('API_PROTOCOL_ERROR')
    expect(lost.received.map(({ route }) => route)).toEqual([
      TELEGRAM,
      PLATFORM_OPERATION
    ])
  })
})

describe("a generated write's body", () => {
  test('says in --help how a JSON flag takes its value, and that a body field is required unless --input gives the body', async () => {
    const api = await fakeApi({})

    const result = await api.run([...PREVIEW_CHANGE, '--help'])
    expect(result.stdout).toContain(
      'A quantity change made now, as a purchase or release makes it. Takes JSON: inline, @path for a file, or @- for standard input. Required unless --input gives the whole body.'
    )
    expect(result.stdout).toContain(
      'Read the whole request body as JSON from a file, or - for standard input'
    )
    expect(api.received).toEqual([])
  })

  test('takes a nested field as JSON: inline, from @path, and from @-', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })
    const text = JSON.stringify(fixedCharge)
    const file = await jsonFile('fixed-charge.json', text)

    for (const [value, stdin] of [
      [text, undefined],
      [`@${file}`, undefined],
      ['@-', text]
    ] as const) {
      // biome-ignore lint/performance/noAwaitInLoops: each form runs in turn.
      const result = await api.run(
        [...PREVIEW_CHANGE, '--fixed-charge', value, '--yes', '--json'],
        stdin === undefined ? {} : { stdin }
      )
      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(preview)
    }
    expect(api.received.map(({ body }) => body)).toEqual([
      { fixedCharge },
      { fixedCharge },
      { fixedCharge }
    ])
  })

  test('fails on invalid JSON before any request, naming the flag', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })

    const result = await api.run([
      ...PREVIEW_CHANGE,
      '--fixed-charge',
      '{"fixedChargeCode":',
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        "--fixed-charge isn't valid JSON. Give it inline, as @path for a file, or as @- for standard input."
    })
    expect(api.received).toEqual([])
  })

  test('checks required fields and the most items of an array before any request', async () => {
    const api = await fakeApi({
      [PREVIEW]: [{ body: preview }],
      [SPACES]: [{ body: space, status: 201 }]
    })
    const participants = JSON.stringify(space.participantIds)

    const missing = await api.run([...PREVIEW_CHANGE, '--yes', '--json'])
    expect(missing.exitCodes).toEqual([2])
    expect(errorOf(missing.stdout).detail).toBe(
      '--fixed-charge is required, or give the whole body with --input.'
    )
    const body = await jsonFile('body.json', '{"promotionCode":"SPRING"}')
    const missingInInput = await api.run([
      ...PREVIEW_CHANGE,
      '--input',
      body,
      '--yes',
      '--json'
    ])
    expect(errorOf(missingInInput.stdout).detail).toBe(
      'The --input body has no fixedCharge, which is required.'
    )
    const space3 = JSON.stringify([
      ...space.participantIds,
      'pho_usr_00000000000000000000000003'
    ])
    const tooMany = await api.run([
      'project',
      'space',
      'create',
      '--project',
      projectId,
      '--participant-ids',
      space3,
      '--platform',
      'whatsapp',
      '--json'
    ])
    expect(tooMany.exitCodes).toEqual([2])
    expect(errorOf(tooMany.stdout).detail).toBe(
      '--participant-ids takes at most 2 items.'
    )
    const tooManyInInput = await api.run([
      'project',
      'space',
      'create',
      '--project',
      projectId,
      '--input',
      await jsonFile(
        'space.json',
        `{"participantIds":${space3},"platform":"whatsapp"}`
      ),
      '--json'
    ])
    expect(errorOf(tooManyInInput.stdout).detail).toBe(
      "The --input body's participantIds takes at most 2 items."
    )
    expect(api.received).toEqual([])

    const created = await api.run([
      'project',
      'space',
      'create',
      '--project',
      projectId,
      '--participant-ids',
      participants,
      '--platform',
      'whatsapp',
      '--json'
    ])
    expect(created.exitCodes).toEqual([])
    expect(api.received[0]?.body).toEqual({
      participantIds: space.participantIds,
      platform: 'whatsapp'
    })
  })

  test("checks each --input field's type, choices and pattern as its flag does, before any request", async () => {
    const api = await fakeApi({
      [PREVIEW]: [{ body: preview }],
      [SPACES]: [{ body: space, status: 201 }]
    })
    const spaceInput = async (name: string, fields: Record<string, string>) =>
      await api.run([
        'project',
        'space',
        'create',
        '--project',
        projectId,
        '--input',
        await jsonFile(
          name,
          JSON.stringify({
            participantIds: space.participantIds,
            platform: 'whatsapp',
            ...fields
          })
        ),
        '--json'
      ])

    const wrongType = await api.run([
      ...PREVIEW_CHANGE,
      '--input',
      await jsonFile(
        'number.json',
        `{"fixedCharge":${JSON.stringify(fixedCharge)},"promotionCode":5}`
      ),
      '--yes',
      '--json'
    ])
    expect(wrongType.exitCodes).toEqual([2])
    expect(errorOf(wrongType.stdout).detail).toBe(
      "The --input body's promotionCode must be a string."
    )
    const outsideChoices = await spaceInput('telegram.json', {
      platform: 'telegram'
    })
    expect(outsideChoices.exitCodes).toEqual([2])
    expect(errorOf(outsideChoices.stdout).detail).toBe(
      "The --input body's platform must be one of imessage, sms, whatsapp."
    )
    const notAnId = await spaceInput('template.json', {
      templateSpaceId: 'space-1'
    })
    expect(notAnId.exitCodes).toEqual([2])
    expect(errorOf(notAnId.stdout).detail).toBe(
      "The --input body's templateSpaceId must be a canonical pho_spc_ identifier."
    )
    expect(api.received).toEqual([])
  })

  test('reads a malformed @path before sign-in and the question: exit 2, no prompt, no request', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })
    const file = await jsonFile('fixed-charge.json', '{"fixedChargeCode": 1,')

    const result = await api.run(
      [...PREVIEW_CHANGE, '--fixed-charge', `@${file}`, '--no-color'],
      { signedOut: true, terminal: true }
    )
    expect(result.exitCodes).toEqual([2])
    expect(result.stderr).toContain(
      "--fixed-charge isn't valid JSON. Give it inline, as @path for a file, or as @- for standard input."
    )
    expect(result.stderr).not.toContain('[y/N]')
    expect(result.stderr).not.toContain(
      'Preview an organization billing change'
    )

    // An agent run signed out with no --org: the body fails before the
    // organization is looked for, which would fail too.
    const agent = await api.run(
      ['org', 'billing', 'preview', '--fixed-charge', `@${file}`, '--json'],
      { signedOut: true }
    )
    expect(agent.exitCodes).toEqual([2])
    expect(errorOf(agent.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        "--fixed-charge isn't valid JSON. Give it inline, as @path for a file, or as @- for standard input."
    })
    expect(agent.stderr).not.toContain('preview an organization billing change')
    const missing = await api.run(['org', 'billing', 'preview', '--json'], {
      signedOut: true
    })
    expect(missing.exitCodes).toEqual([2])
    expect(errorOf(missing.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: '--fixed-charge is required, or give the whole body with --input.'
    })
    expect(api.received).toEqual([])
  })

  test('lets only one flag read standard input', async () => {
    const api = await fakeApi({ [SPACES]: [{ body: space, status: 201 }] })

    const result = await api.run(
      [
        'project',
        'space',
        'create',
        '--project',
        projectId,
        '--participant-ids',
        '@-',
        '--metadata',
        '@-',
        '--platform',
        'whatsapp',
        '--json'
      ],
      { stdin: '[]' }
    )
    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: "--participant-ids and --metadata can't both read standard input."
    })
    expect(api.received).toEqual([])
  })
})

describe('--input', () => {
  const body = { fixedCharge, promotionCode: 'SPRING' }
  const text = `${JSON.stringify(body, null, 2)}\n`

  test('sends the whole body from a file, and from standard input, as written', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })
    const file = await jsonFile('body.json', text)

    const fromFile = await api.run([
      ...PREVIEW_CHANGE,
      '--input',
      file,
      '--yes',
      '--json'
    ])
    expect(fromFile.exitCodes).toEqual([])
    const fromStdin = await api.run(
      [...PREVIEW_CHANGE, '--input', '-', '--yes', '--json'],
      { stdin: text }
    )
    expect(fromStdin.exitCodes).toEqual([])
    expect(api.received.map(({ body: sent }) => sent)).toEqual([body, body])
  })

  test("takes path flags beside it, and fails with a body field's flag, naming both", async () => {
    const api = await fakeApi({
      [PURCHASE]: [{ body: billingOperation('pending'), status: 202 }]
    })
    const file = await jsonFile(
      'plan.json',
      '{"category":"platforms","planCode":"business"}'
    )

    const both = await api.run([
      ...PURCHASE_PLAN,
      '--input',
      file,
      '--plan-code',
      'business',
      '--yes',
      '--json'
    ])
    expect(both.exitCodes).toEqual([2])
    expect(errorOf(both.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        "--input gives the whole request body, so it can't be used with --plan-code."
    })
    expect(api.received).toEqual([])

    const pathBeside = await api.run([
      ...PURCHASE_PLAN,
      '--input',
      file,
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(pathBeside.exitCodes).toEqual([])
    expect(api.received.map(({ body: sent, route }) => [route, sent])).toEqual([
      [PURCHASE, { category: 'platforms', planCode: 'business' }]
    ])
  })

  test('reads a malformed file before sign-in and the question: exit 2, no prompt, no request', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })
    const file = await jsonFile('body.json', '{"fixedCharge": ')

    const result = await api.run(
      [...PREVIEW_CHANGE, '--input', file, '--no-color'],
      { signedOut: true, terminal: true }
    )
    expect(result.exitCodes).toEqual([2])
    expect(result.stderr).toContain("--input isn't valid JSON.")
    expect(result.stderr).not.toContain('[y/N]')
    expect(api.received).toEqual([])
  })

  test('checks the body, then fails with CONFIRMATION_REQUIRED naming --yes under --no-input, and goes ahead with --yes', async () => {
    const api = await fakeApi({
      [PURCHASE]: [{ body: billingOperation('pending'), status: 202 }]
    })
    const plan = { category: 'platforms', planCode: 'business' }
    const file = await jsonFile('plan.json', `${JSON.stringify(plan)}\n`)

    const refused = await api.run([
      ...PURCHASE_PLAN,
      '--input',
      file,
      '--no-wait',
      '--no-input'
    ])
    expect(refused.exitCodes).toEqual([2])
    expect(refused.stderr).toContain(
      `This would change plan for project ID ${projectId} in organization ${organizationId}. Confirm it with --yes.`
    )
    expect(api.received).toEqual([])

    const confirmed = await api.run([
      ...PURCHASE_PLAN,
      '--input',
      file,
      '--no-wait',
      '--no-input',
      '--yes',
      '--json'
    ])
    expect(confirmed.exitCodes).toEqual([])
    expect(api.received.map(({ body: sent }) => sent)).toEqual([plan])
  })
})
