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
import { AuthRepository } from '../src/auth/storage/repository.ts'
import { BUILD_CONFIG } from '../src/build-config.ts'
import { IGNORED_IDEMPOTENCY_KEY_WARNING } from '../src/commands/args.ts'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { OperationRepository } from '../src/operation/repository.ts'
import {
  type GeneratedIntent,
  requestFingerprint
} from '../src/operation/types.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import { webhookStatus } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'

// The writes generated from the pinned contract (test/generated/, written by
// test/command-generator.test.ts) run through the registry, runCli and the
// SDK against a local API: previewOrganizationBillingChange for a nested body,
// a discriminator and --input, connectTelegramBot for a 202 whose Location's
// response holds the operation, sendMessage for a 202 whose Location is the
// Message it dispatched, deleteWebhookDestination for a path ID in the
// question, resendOrganizationInvitation for a path ID without a pattern in
// the question, and updateServiceIdentity for one beside --input. More
// commands, made here, give a body array the most items a contract allows
// and a body ID field its pattern, answer a fire-and-forget 202, put a path
// flag in the question, and run a plan change for Idempotency-Key, the
// journal, a 202 whose Location is the billing operation and a project's
// path that names its organization, which none of those has. The made-here
// space create stands in for the fixture's.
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
    scope: { field: 'projectId', kind: 'project' },
    write: {
      async: { events: ['space.created', 'space.create.failed'] },
      body: 'required',
      confirm: false,
      idempotencyKey: 'Idempotency-Key',
      journal: 'keyed'
    }
  })
  const resendByFlag = command({
    arguments: [],
    call: async (api, input, options) =>
      await api.raw.organizations.resendOrganizationInvitation(
        input as Parameters<
          typeof api.raw.organizations.resendOrganizationInvitation
        >[0],
        options
      ),
    columns: [],
    command: ['org', 'invitation', 'resend-by-flag'],
    description: 'Resend an organization invitation',
    operationId: 'resendOrganizationInvitation',
    options: [
      {
        description: "The invitation's ID",
        field: 'invitationId',
        in: 'path',
        name: 'invitation-id',
        required: true,
        type: 'string'
      }
    ],
    scope: { field: 'organizationId', kind: 'organization' },
    write: {
      confirm: true,
      idempotencyKey: 'Idempotency-Key',
      journal: 'keyed'
    }
  })
  // No public operation's path names a project and its organization since
  // billing moved under the project, and the generator can't follow a plan
  // change's 202 (two GETs return a billing operation). This one keeps those
  // tests: a plan change whose path also takes the project's organization.
  const changePlan = command({
    arguments: [],
    call: async (api, input, options) =>
      await api.raw.projects.billing.changeProjectSubscriptionPlan(
        input as Parameters<
          typeof api.raw.projects.billing.changeProjectSubscriptionPlan
        >[0],
        options
      ),
    columns: [],
    command: ['org', 'billing', 'project', 'purchase'],
    description: 'Change plan',
    operationId: 'changeProjectSubscriptionPlan',
    options: [
      {
        description: "The subscription's ID",
        field: 'subscriptionId',
        in: 'path',
        name: 'subscription-id',
        required: true,
        type: 'string'
      },
      {
        description: 'The plan to change to',
        field: 'planId',
        in: 'body',
        name: 'plan-id',
        required: true,
        type: 'string'
      },
      {
        description: 'A promotion code',
        field: 'promotionCode',
        in: 'body',
        name: 'promotion-code',
        type: 'string'
      }
    ],
    poll: async (api, input, options) =>
      await api.raw.projects.billing.getProjectBillingOperation(
        input as Parameters<
          typeof api.raw.projects.billing.getProjectBillingOperation
        >[0],
        options
      ),
    scope: {
      field: 'projectId',
      kind: 'project',
      organization: 'organizationId'
    },
    write: {
      accepted: {
        field: 'status',
        path: '/v1/projects/{projectId}/billing/operations/{operationId}',
        pending: ['pending', 'requires_action']
      },
      body: 'required',
      confirm: true,
      idempotencyKey: 'Idempotency-Key',
      journal: 'keyed'
    }
  })
  // A DELETE whose contract dropped its Idempotency-Key, under a group the
  // fixture has.
  const disconnect = command({
    arguments: [],
    call: async (api, input, options) =>
      await api.raw.projects.platforms.disconnectWhatsappBusinessAccount(
        input as Parameters<
          typeof api.raw.projects.platforms.disconnectWhatsappBusinessAccount
        >[0],
        options
      ),
    columns: [],
    command: ['project', 'platform', 'telegram', 'bot', 'disconnect'],
    description: 'Disconnect the WhatsApp Business account',
    operationId: 'disconnectWhatsappBusinessAccount',
    options: [],
    poll: async (api, input, options) =>
      await api.raw.projects.platforms.getOperation(
        input as Parameters<typeof api.raw.projects.platforms.getOperation>[0],
        options
      ),
    scope: { field: 'projectId', kind: 'project' },
    write: {
      accepted: {
        field: 'state',
        holder: 'operation',
        path: '/v1/projects/{projectId}/platforms/operations/{operationId}',
        pending: ['pending', 'running']
      },
      confirm: true,
      deletes: true,
      ignoredIdempotencyKey: true,
      journal: 'natural'
    }
  })
  // The contract marks deleteWebhookDestination idempotent. Without its
  // marks, it's a write that can't be replayed, with a command to check it.
  const unreplayable = fixture.generatedCommands
    .filter((entry) => entry.generated.operationId !== 'createOrGetSpace')
    .map((entry) =>
      entry.generated.operationId === 'deleteWebhookDestination'
        ? command({
            ...entry.generated,
            write: {
              confirm: true,
              journal: 'none',
              view: {
                arguments: ['destinationId'],
                command: ['project', 'webhook', 'destination', 'view']
              }
            }
          })
        : entry
    )
  return {
    ...fixture,
    generatedCommands: [
      ...unreplayable,
      changePlan,
      createSpace,
      resendByFlag,
      disconnect
    ]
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
const subscriptionId = 'sub_pho_prj_00000000000000000000000001_messaging'
const invitationId = 'pho_oinv_01h455vb4pex5vsknk084sn02q'
const serviceIdentityId = 'pho_sid_01h455vb4pex5vsknk084sn02q'
const ORG = `/v1/organizations/${organizationId}`
const PROJECT = `/v1/projects/${projectId}`
const PREVIEW = `POST ${ORG}/billing/preview`
const READ_PROJECT = `GET ${PROJECT}`
const PURCHASE = `POST ${PROJECT}/billing/subscriptions/${subscriptionId}/change-plan`
const EDIT_IDENTITY = `PATCH ${ORG}/service-identities/${serviceIdentityId}`
const BILLING_OPERATION = `GET ${PROJECT}/billing/operations/${billingOperationId}`
const TELEGRAM = `POST ${PROJECT}/platforms/telegram/bots`
const PLATFORM_OPERATION = `GET ${PROJECT}/platforms/operations/${platformOperationId}`
const DESTINATION = `DELETE ${PROJECT}/webhooks/destinations/${destinationId}`
const SPACES = `POST ${PROJECT}/spaces`
const spaceId = 'pho_spc_00000000000000000000000001'
const messageId = 'pho_msg_00000000000000000000000001'
const SEND = `POST ${PROJECT}/messages`
const MESSAGE = `GET ${PROJECT}/messages/${messageId}`
const SEND_TYPING = [
  'project',
  'message',
  'create',
  '--space-id',
  spaceId,
  '--sender-id',
  'pho_usr_00000000000000000000000001',
  '--content',
  '{"type":"typing","active":true}',
  '--project',
  projectId,
  '--yes',
  '--json'
]
const dispatchedAt = '2026-01-01T00:00:00.000Z'
const typingMessage = {
  content: { active: true, type: 'typing' },
  createdAt: dispatchedAt,
  deletedAt: null,
  id: messageId,
  metadata: {},
  platform: 'whatsapp',
  projectId,
  sentBy: {
    details: {
      resourceId: 'pho_res_00000000000000000000000001',
      type: 'dedicated'
    },
    handle: '+14155550123',
    id: 'pho_usr_00000000000000000000000001',
    kind: 'agent',
    metadata: {},
    platform: 'whatsapp',
    projectId
  },
  space: {
    details: {},
    id: spaceId,
    kind: 'direct',
    metadata: {},
    participantIds: [
      'pho_usr_00000000000000000000000001',
      'pho_usr_00000000000000000000000002'
    ],
    platform: 'whatsapp',
    projectId
  },
  status: 'dispatched',
  timestamps: { dispatchedAt },
  updatedAt: dispatchedAt
}
const acceptedTyping = {
  ...typingMessage,
  acceptance: {
    code: 'delivery_confirmation_not_applicable',
    message: 'Typing has no delivery confirmation.'
  },
  status: 'accepted',
  timestamps: { acceptedAt: '2026-01-01T00:00:01.000Z', dispatchedAt }
}

// The plan change's path names the project's organization, which the CLI
// reads from the project.
const projectRead = {
  [READ_PROJECT]: [
    {
      body: {
        agentProfile: {
          avatarUrl: 'https://images.example.test/avatar.png',
          firstName: 'Acme',
          lastName: null
        },
        billingInitialization: 'completed',
        createdAt: timestamp,
        deletedAt: null,
        managedBy: null,
        name: 'Acme Support',
        organizationId,
        projectId,
        slug: 'acme-support',
        updatedAt: timestamp
      }
    }
  ]
}
const serviceIdentity = {
  appInstallationManaged: false,
  createdAt: timestamp,
  createdByAccountId: 'user_ada',
  name: 'Deploy bot',
  organizationId,
  permissions: ['projects:read'],
  serviceIdentityId,
  status: 'active',
  updatedAt: timestamp,
  updatedByAccountId: 'user_ada',
  version: '4'
}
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
  completedAt: status === 'pending' ? null : timestamp,
  createdAt: timestamp,
  error: null,
  id: billingOperationId,
  metadata: { subject: { projectId, type: 'project' } },
  nextAction: null,
  response:
    status === 'pending'
      ? null
      : {
          category: 'messaging',
          effectiveAt: periodEnd,
          planId: 'messaging_business',
          type: 'subscription.change_plan'
        },
  status,
  type: 'subscription.change_plan',
  updatedAt: timestamp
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
  enabledEvents: ['message.created'],
  id: destinationId,
  name: 'Production hook',
  projectId,
  ...webhookStatus('disabled'),
  updatedAt: timestamp,
  url: 'https://hooks.example.test/deliver'
}
const space = {
  avatar: null,
  background: null,
  createdAt: timestamp,
  details: {},
  id: 'pho_spc_01h455vb4pex5vsknk084s0001',
  kind: 'direct',
  metadata: {},
  name: null,
  participantIds: [
    'pho_usr_00000000000000000000000001',
    'pho_usr_00000000000000000000000002'
  ],
  platform: 'whatsapp',
  projectId,
  reads: [],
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
  return { configDirectory, origin, received, run }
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
  '--subscription-id',
  subscriptionId,
  '--project',
  projectId
]
const RESEND_INVITATION = [
  'org',
  'invitation',
  'resend',
  invitationId,
  '--org',
  organizationId
]
const RESEND_BY_FLAG = [
  'org',
  'invitation',
  'resend-by-flag',
  '--invitation-id',
  invitationId,
  '--org',
  organizationId
]
const EDIT_SERVICE_IDENTITY = [
  'org',
  'service-identity',
  'edit',
  serviceIdentityId,
  '--org',
  organizationId
]
const PLAN_FLAGS = ['--plan-id', 'messaging_business']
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

    const result = await api.run(RESEND_BY_FLAG, { answer: false })
    expect(result.questions).toEqual([
      `Resend an organization invitation for invitation ID ${invitationId} in organization ${organizationId}?`
    ])
    expect(api.received).toEqual([])
  })

  test('names a path ID without a pattern, with the organization', async () => {
    const api = await fakeApi({})

    const result = await api.run(RESEND_INVITATION, { answer: false })
    expect(result.questions).toEqual([
      `Resend an organization invitation ${invitationId} in organization ${organizationId}?`
    ])
    expect(api.received).toEqual([])
  })

  test("asks in the project, and reads the project's organization only once it goes ahead", async () => {
    const api = await fakeApi({
      ...projectRead,
      [PURCHASE]: [{ body: billingOperation('pending'), status: 202 }]
    })

    const declined = await api.run(
      [...PURCHASE_PLAN, ...PLAN_FLAGS, '--no-wait'],
      { answer: false }
    )
    expect(declined.questions).toEqual([
      `Change plan for subscription ID ${subscriptionId} in project ${projectId}?`
    ])
    expect(api.received).toEqual([])

    const confirmed = await api.run([
      ...PURCHASE_PLAN,
      ...PLAN_FLAGS,
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(confirmed.exitCodes).toEqual([])
    expect(api.received.map(({ route }) => route)).toEqual([
      READ_PROJECT,
      PURCHASE
    ])
  })
})

describe("a generated write's Idempotency-Key and journal record", () => {
  test('sends the key, records the write under the generated kind, and replays it with the same key', async () => {
    const api = await fakeApi({
      ...projectRead,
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
    expect(api.received.map(({ route }) => route)).toEqual([
      READ_PROJECT,
      PURCHASE
    ])
    expect(api.received[1]?.headers['idempotency-key']).toBe('plan-change-1')
    expect(api.received[1]?.body).toEqual({ planId: 'messaging_business' })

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
          apiOperation: 'changeProjectSubscriptionPlan',
          bodyFields: ['planId'],
          path: { organizationId, projectId, subscriptionId }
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
      READ_PROJECT,
      PURCHASE,
      PURCHASE,
      BILLING_OPERATION
    ])
    expect(api.received[2]?.headers['idempotency-key']).toBe('plan-change-1')
    expect(api.received[2]?.body).toEqual(api.received[1]?.body)
  })

  test('replays a write an earlier CLI recorded with the project in the path field id', async () => {
    const api = await fakeApi({ [SPACES]: [{ body: space, status: 201 }] })
    const repository = new OperationRepository({
      apiOrigin: api.origin,
      authRepository: new AuthRepository({
        configDirectory: api.configDirectory,
        platform: 'linux'
      }),
      now: () => TEST_NOW
    })
    const intent: GeneratedIntent = {
      apiOperation: 'createOrGetSpace',
      command: 'project space create',
      kind: 'generated',
      projectId,
      replayPolicy: 'keyed',
      request: {
        body: { participantIds: space.participantIds, platform: 'whatsapp' },
        path: { id: projectId }
      }
    }
    const recordedAt = new Date(TEST_NOW).toISOString()
    const operationId = 'op_00000000-0000-4000-8000-000000000001'
    await repository.create({
      ...(await repository.identity()),
      attemptCount: 1,
      createdAt: recordedAt,
      expiresAt: new Date(TEST_NOW + 86_400_000).toISOString(),
      idempotencyKey: 'space-create-1',
      intent,
      operationId,
      replayable: true,
      replayPolicy: 'keyed',
      requestFingerprint: requestFingerprint(intent),
      status: 'outcome-unknown',
      updatedAt: recordedAt
    })

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes',
      '--json'
    ])
    expect(replayed.exitCodes).toEqual([])
    expect(api.received.map(({ route }) => route)).toEqual([SPACES])
    expect(api.received[0]?.headers['idempotency-key']).toBe('space-create-1')
    expect(api.received[0]?.body).toEqual(intent.request.body)
  })

  test('makes a key when none is given', async () => {
    const api = await fakeApi({
      ...projectRead,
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
    expect(api.received[1]?.headers['idempotency-key']).toMatch(GENERATED_KEY)
  })
})

describe('a generated write whose contract dropped its Idempotency-Key', () => {
  const DISCONNECT = ['project', 'platform', 'telegram', 'bot', 'disconnect']
  const DISCONNECT_ROUTE = `DELETE ${PROJECT}/platforms/whatsapp-business/account`
  const accepted = {
    body: platformOperation('pending'),
    headers: {
      location: `${PROJECT}/platforms/operations/${platformOperationId}`
    },
    status: 202
  }

  test('still takes --idempotency-key, says on stderr that it is ignored, and sends no key', async () => {
    const api = await fakeApi({ [DISCONNECT_ROUTE]: [accepted, accepted] })

    const given = await api.run([
      ...DISCONNECT,
      '--project',
      projectId,
      '--idempotency-key',
      'disconnect-1',
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(given.exitCodes).toEqual([])
    expect(given.stderr).toBe(`Warning: ${IGNORED_IDEMPOTENCY_KEY_WARNING}\n`)
    expect(JSON.parse(given.stdout)).toEqual(platformOperation('pending'))

    const omitted = await api.run([
      ...DISCONNECT,
      '--project',
      projectId,
      '--no-wait',
      '--yes',
      '--json'
    ])
    expect(omitted.exitCodes).toEqual([])
    expect(omitted.stderr).toBe('')
    expect(
      api.received.map(({ headers }) => headers['idempotency-key'])
    ).toEqual([undefined, undefined])
  })

  test('hides --idempotency-key from --help', async () => {
    const api = await fakeApi({})

    const result = await api.run([...DISCONNECT, '--help'])
    expect(result.exitCodes).toEqual([])
    expect(result.stdout).not.toContain('--idempotency-key')
    expect(result.stdout).toContain('--yes')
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

// A 404 to a generated DELETE's replay means an earlier attempt deleted it.
// One from the work a 202's Location names says nothing about the DELETE,
// and a generated update's 404 stays as it was.
describe('a 404 in the operation journal of a generated write', () => {
  const DISCONNECT = [
    'project',
    'platform',
    'telegram',
    'bot',
    'disconnect',
    '--project',
    projectId,
    '--yes',
    '--json'
  ]
  const DISCONNECT_ROUTE = `DELETE ${PROJECT}/platforms/whatsapp-business/account`
  const accepted = {
    body: platformOperation('pending'),
    headers: {
      location: `${PROJECT}/platforms/operations/${platformOperationId}`,
      'retry-after': '0'
    },
    status: 202
  }
  const notConnected = {
    body: {
      code: 'WHATSAPP_WABA_NOT_CONNECTED',
      status: 404,
      title: 'WhatsApp Business Account Not Connected'
    },
    status: 404
  }
  const lost = {
    body: unavailable,
    headers: { 'retry-after': '3600' },
    status: 503
  }
  const replay = (operationId: unknown) => [
    'operation',
    'replay',
    String(operationId),
    '--yes',
    '--json'
  ]
  const POLLS = Array.from({ length: 6 }, () => PLATFORM_OPERATION)

  test("a DELETE whose Location answers 404 stays replayable, and its replay is done when the DELETE's own answer is 404", async () => {
    const api = await fakeApi({ [DISCONNECT_ROUTE]: [accepted, notConnected] })

    const failed = await api.run(DISCONNECT)
    expect(failed.exitCodes).toEqual([1])
    const error = errorOf(failed.stdout)
    expect(error).toMatchObject({ code: 'NOT_FOUND', replayable: true })

    const replayed = await api.run(replay(error.operationId))
    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toEqual({
      operation: {
        kind: 'generated',
        operationId: error.operationId,
        status: 'resolved'
      },
      result: {}
    })
    expect(api.received.map(({ route }) => route)).toEqual([
      DISCONNECT_ROUTE,
      ...POLLS,
      DISCONNECT_ROUTE
    ])
  })

  test('a replayed DELETE that Photon accepts again and whose Location answers 404 fails, and stays replayable', async () => {
    const api = await fakeApi({ [DISCONNECT_ROUTE]: [lost, accepted] })

    const failed = await api.run(DISCONNECT)
    const { operationId } = errorOf(failed.stdout)

    const replayed = await api.run(replay(operationId))
    expect(replayed.exitCodes).toEqual([1])
    expect(errorOf(replayed.stdout)).toMatchObject({
      code: 'NOT_FOUND',
      operationId,
      replayable: true
    })
    expect(api.received.map(({ route }) => route)).toEqual([
      DISCONNECT_ROUTE,
      DISCONNECT_ROUTE,
      ...POLLS
    ])
  })

  test('a generated update that Photon answers with 404 is replayable, and its replay fails on 404, as before', async () => {
    const api = await fakeApi({ [EDIT_IDENTITY]: [notConnected] })

    const failed = await api.run([
      ...EDIT_SERVICE_IDENTITY,
      '--expected-version',
      '4',
      '--name',
      'Deploy bot',
      '--json'
    ])
    expect(failed.exitCodes).toEqual([1])
    const error = errorOf(failed.stdout)
    expect(error).toMatchObject({
      next: [
        {
          description: 'Replay the operation',
          run: `${CLI_NAME} operation replay ${String(error.operationId)}`
        }
      ],
      replayable: true
    })

    const replayed = await api.run(replay(error.operationId))
    expect(replayed.exitCodes).toEqual([1])
    expect(errorOf(replayed.stdout)).toMatchObject({
      operationId: error.operationId,
      replayable: true
    })
    expect(api.received.map(({ route }) => route)).toEqual([
      EDIT_IDENTITY,
      EDIT_IDENTITY
    ])
  })
})

describe('a generated write that Photon accepts with a 202', () => {
  test('follows its Location through the poller, waiting what each Retry-After says, and prints the result', async () => {
    const api = await fakeApi({
      ...projectRead,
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
      READ_PROJECT,
      PURCHASE,
      BILLING_OPERATION,
      BILLING_OPERATION,
      BILLING_OPERATION
    ])
  })

  test('prints the operation Photon accepted with --no-wait', async () => {
    const api = await fakeApi({
      ...projectRead,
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
    expect(api.received.map(({ route }) => route)).toEqual([
      READ_PROJECT,
      PURCHASE
    ])
  })

  test('records the work its Location names as the remote operation, so a wait that fails still names it', async () => {
    const api = await fakeApi({
      ...projectRead,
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

  test('follows a dispatched Message through the Message its Location names, past the 404 a new Message answers at first', async () => {
    const dispatched = {
      body: typingMessage,
      headers: { location: `${PROJECT}/messages/${messageId}` },
      status: 202
    }
    const notFound = {
      body: {
        code: 'MESSAGE_NOT_FOUND',
        status: 404,
        title: 'Message Not Found',
        type: 'https://photon.codes/docs/problems/message-not-found'
      },
      status: 404
    }
    const api = await fakeApi({
      [MESSAGE]: [notFound, { body: typingMessage }, { body: acceptedTyping }],
      [SEND]: [dispatched]
    })

    const result = await api.run(SEND_TYPING)
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(acceptedTyping)
    expect(api.received.map(({ route }) => route)).toEqual([
      SEND,
      MESSAGE,
      MESSAGE,
      MESSAGE
    ])
    expect(api.received[0]?.body).toEqual({
      content: { active: true, type: 'typing' },
      senderId: 'pho_usr_00000000000000000000000001',
      spaceId
    })

    const failing = await fakeApi({
      [MESSAGE]: [
        {
          body: {
            ...typingMessage,
            failure: {
              code: 'RECIPIENT_UNREACHABLE',
              detail: 'The recipient could not be reached.',
              status: 422,
              title: 'Recipient Unreachable',
              type: 'https://photon.codes/docs/problems/recipient-unreachable'
            },
            status: 'failed',
            timestamps: { dispatchedAt, failedAt: '2026-01-01T00:00:01.000Z' }
          }
        }
      ],
      [SEND]: [dispatched]
    })
    const failed = await failing.run(SEND_TYPING)
    expect(failed.exitCodes).toEqual([1])
    expect(errorOf(failed.stdout)).toMatchObject({
      code: 'RECIPIENT_UNREACHABLE',
      detail: 'The recipient could not be reached.',
      message: 'Photon could not complete the work it accepted.'
    })
  })

  test('stops following after five 404s, so a Location that never answers fails', async () => {
    const api = await fakeApi({
      [SEND]: [
        {
          body: typingMessage,
          headers: { location: `${PROJECT}/messages/${messageId}` },
          status: 202
        }
      ]
    })

    const result = await api.run(SEND_TYPING)
    expect(result.exitCodes).toEqual([1])
    expect(api.received.map(({ route }) => route)).toEqual([
      SEND,
      ...Array.from({ length: 6 }, () => MESSAGE)
    ])
  })

  test('says which events report a fire-and-forget 202, which has nothing to wait for', async () => {
    const createSpace = [
      'project',
      'space',
      'create',
      '--participant-ids',
      JSON.stringify(space.participantIds),
      '--platform',
      'whatsapp',
      '--project',
      projectId
    ]
    const api = await fakeApi({ [SPACES]: [{ status: 202 }, { status: 202 }] })

    const text = await api.run(createSpace)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toBe(
      'Photon accepted the request and finishes it in the background. A space.created or space.create.failed event reports the outcome.\n'
    )
    const json = await api.run([...createSpace, '--json'])
    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual({})
    expect(api.received.map(({ route }) => route)).toEqual([SPACES, SPACES])

    const noWait = await api.run([...createSpace, '--no-wait', '--json'])
    expect(noWait.exitCodes).toEqual([2])
    expect(errorOf(noWait.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION'
    })
    expect(api.received).toHaveLength(2)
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
      'Simulated immediate quantity change on a fixed charge. Actual fixed-charge units are purchased or released through their owning product APIs. Takes JSON: inline, @path for a file, or @- for standard input. Required unless --input gives the whole body.'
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
      { fixedCharge, type: 'fixed_charge' },
      { fixedCharge, type: 'fixed_charge' },
      { fixedCharge, type: 'fixed_charge' }
    ])
  })

  test('fills in the discriminator from the one shape the flags fit, takes it as a flag, and checks it in --input', async () => {
    const api = await fakeApi({ [PREVIEW]: [{ body: preview }] })
    const text = JSON.stringify(fixedCharge)

    const named = await api.run([
      ...PREVIEW_CHANGE,
      '--type',
      'fixed_charge',
      '--fixed-charge',
      text,
      '--json'
    ])
    expect(named.exitCodes).toEqual([])
    expect(api.received.map(({ body }) => body)).toEqual([
      { fixedCharge, type: 'fixed_charge' }
    ])

    const wrong = await api.run([
      ...PREVIEW_CHANGE,
      '--type',
      'plan_change',
      '--fixed-charge',
      text,
      '--json'
    ])
    expect(wrong.exitCodes).toEqual([2])

    const file = await jsonFile(
      'untyped.json',
      `${JSON.stringify({ fixedCharge })}\n`
    )
    const untyped = await api.run([
      ...PREVIEW_CHANGE,
      '--input',
      file,
      '--no-color'
    ])
    expect(untyped.exitCodes).toEqual([2])
    expect(untyped.stderr).toContain(
      'The --input body must have the fields of one of its shapes: fixedCharge and type fixed_charge (optionally promotionCode).'
    )
    expect(api.received).toHaveLength(1)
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
    const nullForAString = await api.run([
      ...PREVIEW_CHANGE,
      '--input',
      await jsonFile(
        'null.json',
        `{"fixedCharge":${JSON.stringify(fixedCharge)},"promotionCode":null}`
      ),
      '--yes',
      '--json'
    ])
    expect(nullForAString.exitCodes).toEqual([2])
    expect(errorOf(nullForAString.stdout).detail).toBe(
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
  const body = { fixedCharge, promotionCode: 'SPRING', type: 'fixed_charge' }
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

  test("takes the path ID beside it, and fails with a body field's flag, naming both", async () => {
    const api = await fakeApi({ [EDIT_IDENTITY]: [{ body: serviceIdentity }] })
    const file = await jsonFile(
      'identity.json',
      '{"expectedVersion":"3","name":"Deploy bot"}'
    )

    const both = await api.run([
      ...EDIT_SERVICE_IDENTITY,
      '--input',
      file,
      '--name',
      'Deploy bot',
      '--json'
    ])
    expect(both.exitCodes).toEqual([2])
    expect(errorOf(both.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        "--input gives the whole request body, so it can't be used with --name."
    })
    expect(api.received).toEqual([])

    const pathBeside = await api.run([
      ...EDIT_SERVICE_IDENTITY,
      '--input',
      file,
      '--json'
    ])
    expect(pathBeside.exitCodes).toEqual([])
    expect(api.received.map(({ body: sent, route }) => [route, sent])).toEqual([
      [EDIT_IDENTITY, { expectedVersion: '3', name: 'Deploy bot' }]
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
      ...projectRead,
      [PURCHASE]: [{ body: billingOperation('pending'), status: 202 }]
    })
    const plan = { planId: 'messaging_business' }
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
      `This would change plan for subscription ID ${subscriptionId} in project ${projectId}. Confirm it with --yes.`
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
    expect(api.received.map(({ body: sent, route }) => [route, sent])).toEqual([
      [READ_PROJECT, undefined],
      [PURCHASE, plan]
    ])
  })
})
