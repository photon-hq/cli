import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import type {
  CreateOrGetSpaceOutput,
  CreateOrGetUserOutput,
  GetMessageOutput
} from '#sdk-operations'
import { createOrGetUser } from '../src/commands/generated/create-or-get-user.gen.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { MESSAGE_PLATFORMS } from '../src/project/message.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// project message send finds or creates the recipient's User and the Space,
// then sends the Message, against a Photon API on localhost.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const SENDER_ID = 'pho_usr_00000000000000000000000001'
const RECIPIENT_ID = 'pho_usr_00000000000000000000000002'
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const MESSAGE_ID = 'pho_msg_00000000000000000000000001'
const HANDLE = '+14155550123'
const PROJECT = `/v1/projects/${PROJECT_ID}`
const MESSAGE_PATH = `${PROJECT}/messages/${MESSAGE_ID}`
const createdAt = '2026-07-31T18:00:00.000Z'
const deliveredAt = '2026-07-31T18:00:02.000Z'
const ESCAPE = '\u001b'
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/u

const SMS_COST =
  'SMS costs $0.01, $0.008 or $0.007 per part, and MMS $0.02, $0.02 or $0.018 per message, on the Free, Pro and Business plans (US/Canada), plus SMS and MMS carrier fees at cost.'
const NO_USAGE_FEE =
  'Photon does not charge per-message usage fees for iMessage, WhatsApp, or Telegram sends.'
const EMAIL_COST =
  'Email costs $0.001, $0.0009 or $0.0008 on the Free, Pro and Business plans.'

const recipient = {
  createdAt,
  details: {},
  handle: HANDLE,
  id: RECIPIENT_ID,
  kind: 'contact',
  metadata: {},
  platform: 'sms',
  projectId: PROJECT_ID,
  updatedAt: createdAt
} satisfies CreateOrGetUserOutput

const space = {
  avatar: null,
  background: null,
  createdAt,
  details: {},
  id: SPACE_ID,
  kind: 'direct',
  metadata: {},
  name: null,
  participantIds: [SENDER_ID, RECIPIENT_ID],
  platform: 'sms',
  projectId: PROJECT_ID,
  reads: [],
  updatedAt: createdAt
} satisfies CreateOrGetSpaceOutput

const dispatched = {
  content: { format: 'plain', text: 'Hello', type: 'text' },
  createdAt,
  deletedAt: null,
  id: MESSAGE_ID,
  metadata: {},
  platform: 'sms',
  projectId: PROJECT_ID,
  sentBy: {
    details: {},
    handle: '+14155550100',
    id: SENDER_ID,
    kind: 'agent',
    metadata: {},
    platform: 'sms',
    projectId: PROJECT_ID
  },
  space: {
    details: {},
    id: SPACE_ID,
    kind: 'direct',
    metadata: {},
    participantIds: [SENDER_ID, RECIPIENT_ID],
    platform: 'sms',
    projectId: PROJECT_ID
  },
  status: 'dispatched',
  timestamps: { dispatchedAt: createdAt },
  updatedAt: createdAt
} satisfies GetMessageOutput

const delivered = {
  ...dispatched,
  status: 'delivered',
  timestamps: { deliveredAt, dispatchedAt: createdAt },
  updatedAt: deliveredAt
} satisfies GetMessageOutput

const failed = {
  ...dispatched,
  failure: {
    code: 'RECIPIENT_UNREACHABLE',
    detail: 'The recipient could not be reached.',
    status: 422,
    title: 'Recipient Unreachable',
    type: 'https://photon.codes/docs/problems/recipient-unreachable'
  },
  status: 'failed',
  timestamps: { dispatchedAt: createdAt, failedAt: deliveredAt },
  updatedAt: deliveredAt
} satisfies GetMessageOutput

interface Answer {
  body?: object
  headers?: Record<string, string>
  status: number
}

interface CapturedRequest {
  body: unknown
  headers: IncomingHttpHeaders
  method: string
  path: string
}

const ok = (body: object, status = 200): Answer => ({ body, status })

const accepted = (body: object): Answer => ({
  body,
  headers: { location: MESSAGE_PATH },
  status: 202
})

// A failure Photon says a retry can get past, so the journal keeps the send
// to replay.
const unavailable: Answer = {
  body: {
    code: 'INTERNAL_SERVER_ERROR',
    detail: 'Photon answered INTERNAL_SERVER_ERROR.',
    status: 500,
    title: 'INTERNAL_SERVER_ERROR'
  },
  headers: { 'content-type': 'application/problem+json', 'retry-after': '1' },
  status: 500
}

const SENT = [ok(recipient, 201), ok(space, 201), accepted(dispatched)]

const answer = (response: ServerResponse, reply: Answer): void => {
  response.writeHead(reply.status, {
    'content-type': 'application/json',
    'x-request-id': 'request_message_send',
    ...reply.headers
  })
  response.end(
    reply.body === undefined ? undefined : JSON.stringify(reply.body)
  )
}

const servers: ReturnType<typeof createServer>[] = []
const folders: string[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
  await Promise.all(
    folders
      .splice(0)
      .map(async (folder) => await rm(folder, { force: true, recursive: true }))
  )
})

interface RunOptions {
  /** How a person at a terminal answers the confirmation. */
  answer?: boolean
  json?: boolean
}

// A Photon API on localhost that gives each request the next answer, and a
// signed-in CLI in a temporary folder that calls it.
const startApi = async (answers: readonly Answer[]) => {
  const queue = [...answers]
  const requests: CapturedRequest[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk))
    }
    const body = Buffer.concat(chunks).toString('utf8')
    requests.push({
      body: body.length === 0 ? undefined : JSON.parse(body),
      headers: request.headers,
      method: request.method ?? 'GET',
      path: request.url ?? '/'
    })
    answer(
      response,
      queue.shift() ?? {
        body: { code: 'UNEXPECTED_REQUEST', status: 500 },
        status: 500
      }
    )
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
  const folder = await mkdtemp(join(tmpdir(), 'photon-message-send-'))
  folders.push(folder)
  const run = async (args: string[], options: RunOptions = {}) => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    const questions: string[] = []
    await runCli(
      [
        ...args,
        '--project',
        PROJECT_ID,
        ...(options.json === false ? ['--no-color'] : ['--json'])
      ],
      {
        baseUrl: origin,
        clock: instantPollClock(),
        configDirectory,
        ...(options.answer === undefined
          ? {}
          : {
              confirm: async (question: string) => {
                questions.push(question)
                return await Promise.resolve(options.answer ?? false)
              }
            }),
        cwd: folder,
        deviceScope: unusedDeviceScope(),
        env: {},
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
    return {
      exitCodes,
      questions,
      stderr: stderr.value(),
      stdout: stdout.value()
    }
  }
  return { folder, requests, run }
}

const send = (...args: string[]) => [
  'project',
  'message',
  'send',
  '--to',
  HANDLE,
  '--sender-id',
  SENDER_ID,
  ...args
]

const smsText = (...args: string[]) =>
  send('--platform', 'sms', '--text', 'Hello', ...args)

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const routes = (requests: readonly CapturedRequest[]) =>
  requests.map(({ method, path }) => `${method} ${path}`)

const spaceKeyOf = (idempotencyKey: string): string =>
  createHash('sha256')
    .update(`createOrGetSpace\0${idempotencyKey}`)
    .digest('hex')

describe('project message send', () => {
  test('finds or creates the User, then the Space, then sends the Message with its key, and follows it until Photon sends it', async () => {
    const api = await startApi([...SENT, ok(delivered)])

    const result = await api.run(
      smsText('--idempotency-key', 'message-send-1', '--yes')
    )

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(delivered)
    expect(routes(api.requests)).toEqual([
      `POST ${PROJECT}/users`,
      `POST ${PROJECT}/spaces`,
      `POST ${PROJECT}/messages`,
      `GET ${MESSAGE_PATH}`
    ])
    const [user, conversation, message] = api.requests
    expect(user?.body).toEqual({ handle: HANDLE, platform: 'sms' })
    expect(user?.headers['idempotency-key']).toBeUndefined()
    expect(conversation?.body).toEqual({
      participantIds: [SENDER_ID, RECIPIENT_ID],
      platform: 'sms'
    })
    expect(conversation?.headers['idempotency-key']).toBe(
      spaceKeyOf('message-send-1')
    )
    expect(message?.body).toEqual({
      content: { format: 'plain', text: 'Hello', type: 'text' },
      senderId: SENDER_ID,
      spaceId: SPACE_ID
    })
    expect(message?.headers['idempotency-key']).toBe('message-send-1')
  })

  test('sends a key of its own when none is given, and a Space key derived from it', async () => {
    const api = await startApi([...SENT, ok(delivered)])

    const result = await api.run(smsText('--yes'))

    expect(result.exitCodes).toEqual([])
    const key = String(api.requests[2]?.headers['idempotency-key'])
    expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN)
    expect(api.requests[1]?.headers['idempotency-key']).toBe(spaceKeyOf(key))
  })

  test("sends --content as given, and --email as sendMessage's email", async () => {
    const api = await startApi([...SENT, ok(delivered)])
    const content = { format: 'plain', text: 'Hello from a file', type: 'text' }
    await writeFile(join(api.folder, 'message.json'), JSON.stringify(content))

    const result = await api.run([
      'project',
      'message',
      'send',
      '--to',
      'ada@example.com',
      '--platform',
      'email',
      '--sender-id',
      SENDER_ID,
      '--content',
      `@${join(api.folder, 'message.json')}`,
      '--email',
      '{"subject":"Hello"}',
      '--yes'
    ])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(api.requests[0]?.body).toEqual({
      handle: 'ada@example.com',
      platform: 'email'
    })
    expect(api.requests[1]?.body).toEqual({
      participantIds: [SENDER_ID, RECIPIENT_ID],
      platform: 'email'
    })
    expect(api.requests[2]?.body).toEqual({
      content,
      email: { subject: 'Hello' },
      senderId: SENDER_ID,
      spaceId: SPACE_ID
    })
  })

  test("sends --imessage as sendMessage's imessage, inline or from a file", async () => {
    const api = await startApi([...SENT, ok(delivered), ...SENT, ok(delivered)])
    const app = {
      app: { bundleId: 'com.example.app', name: 'Example', teamId: 'TEAM123' }
    }
    await writeFile(join(api.folder, 'imessage.json'), JSON.stringify(app))

    const inline = await api.run(
      send(
        '--platform',
        'imessage',
        '--text',
        'Hello',
        '--imessage',
        '{"sendEffect":"confetti"}',
        '--yes'
      )
    )
    const fromFile = await api.run(
      send(
        '--platform',
        'imessage',
        '--text',
        'Hello',
        '--imessage',
        `@${join(api.folder, 'imessage.json')}`,
        '--yes'
      )
    )

    expect(inline.exitCodes, inline.stdout).toEqual([])
    expect(fromFile.exitCodes, fromFile.stdout).toEqual([])
    expect(api.requests[2]?.body).toEqual({
      content: { format: 'plain', text: 'Hello', type: 'text' },
      imessage: { sendEffect: 'confetti' },
      senderId: SENDER_ID,
      spaceId: SPACE_ID
    })
    expect(api.requests[6]?.body).toMatchObject({ imessage: app })
  })

  test.each([
    { detail: "--imessage isn't valid JSON.", value: '{"sendEffect":' },
    { detail: '--imessage must be a JSON object.', value: '"confetti"' }
  ])(
    'refuses --imessage $value, naming the flag, before any request',
    async ({ detail, value }) => {
      const api = await startApi([])

      const result = await api.run(
        send(
          '--platform',
          'imessage',
          '--text',
          'Hello',
          '--imessage',
          value,
          '--yes'
        )
      )

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: expect.stringContaining(detail)
      })
      expect(api.requests).toEqual([])
    }
  )

  test('refuses --imessage before it asks', async () => {
    const api = await startApi([])

    const result = await api.run(
      send('--platform', 'imessage', '--text', 'Hello', '--imessage', '[]'),
      { answer: true, json: false }
    )

    expect(result.exitCodes).toEqual([2])
    expect(result.questions).toEqual([])
    expect(result.stderr).toContain('--imessage must be a JSON object.')
    expect(api.requests).toEqual([])
  })

  test('sends --imessage on any platform as given, and exits 1 with the INVALID_REQUEST Photon answers', async () => {
    const invalidRequest: Answer = {
      body: {
        code: 'INVALID_REQUEST',
        detail: 'imessage options apply only to iMessage Spaces.',
        status: 400,
        title: 'Invalid Request'
      },
      headers: { 'content-type': 'application/problem+json' },
      status: 400
    }
    const api = await startApi([
      ok(recipient, 201),
      ok(space, 201),
      invalidRequest
    ])

    const result = await api.run(
      smsText('--imessage', '{"sendEffect":"confetti"}', '--yes')
    )

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({ code: 'INVALID_REQUEST' })
    expect(api.requests[2]?.body).toMatchObject({
      imessage: { sendEffect: 'confetti' }
    })
  })

  test.each(['to', 'cc', 'bcc'])(
    'refuses --email that adds recipients in %s, before any request',
    async (field) => {
      const api = await startApi([])

      const result = await api.run(
        send(
          '--platform',
          'email',
          '--text',
          'Hello',
          '--email',
          JSON.stringify({ [field]: [{ address: 'grace@example.com' }] }),
          '--yes'
        )
      )

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: expect.stringContaining(
          `--email can't add recipients (${field})`
        )
      })
      expect(api.requests).toEqual([])
    }
  )

  test.each([
    {
      platform: 'sms',
      question: `Send an SMS to ${HANDLE} in project ${PROJECT_ID}? ${SMS_COST}`
    },
    {
      platform: 'imessage',
      question: `Send an iMessage to ${HANDLE} in project ${PROJECT_ID}? ${NO_USAGE_FEE}`
    },
    {
      platform: 'email',
      question: `Send an email to ${HANDLE} in project ${PROJECT_ID}? ${EMAIL_COST}`
    },
    {
      platform: 'whatsapp_business',
      question: `Send a WhatsApp Business message to ${HANDLE} in project ${PROJECT_ID}?`
    }
  ])(
    'asks once before any request, naming the channel, the recipient and the cost on $platform, and sends nothing when the person says no',
    async ({ platform, question }) => {
      const api = await startApi([])

      const declined = await api.run(
        send('--platform', platform, '--text', 'Hello'),
        { answer: false, json: false }
      )

      expect(declined.questions).toEqual([question])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([])
    }
  )

  test('asks once for all three calls, then makes them', async () => {
    const api = await startApi([...SENT, ok(delivered)])

    const result = await api.run(smsText(), { answer: true, json: false })

    expect(result.questions).toHaveLength(1)
    expect(result.exitCodes).toEqual([])
    expect(routes(api.requests)).toHaveLength(4)
  })

  test('fails with CONFIRMATION_REQUIRED and sends nothing without a terminal or --yes', async () => {
    const api = await startApi([])

    const result = await api.run(smsText())

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(SMS_COST),
      message: `This would send an SMS to ${HANDLE} in project ${PROJECT_ID}. Confirm it with --yes.`,
      next: [expect.objectContaining({ run: expect.stringContaining('--yes') })]
    })
    expect(api.requests).toEqual([])
  })

  test.each([
    {
      args: ['--text', 'Hello', '--content', '{"type":"text"}'],
      message: 'not both'
    },
    { args: [], message: '--text or --content' }
  ])(
    'takes exactly one of --text and --content ($args)',
    async ({ args, message }) => {
      const api = await startApi([])

      const result = await api.run(send('--platform', 'sms', ...args, '--yes'))

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION'
      })
      expect(JSON.stringify(errorOf(result.stdout))).toContain(message)
      expect(api.requests).toEqual([])
    }
  )

  test.each([
    { args: ['--content', '"Hello"'], flag: '--content' },
    {
      args: ['--text', 'Hello', '--email', '["ada@example.com"]'],
      flag: '--email'
    },
    { args: ['--text', ''], flag: '--text' }
  ])(
    'refuses $flag that the contract would refuse, before any request',
    async ({ args, flag }) => {
      const api = await startApi([])

      const result = await api.run(send('--platform', 'sms', ...args, '--yes'))

      expect(result.exitCodes).toEqual([2])
      expect(JSON.stringify(errorOf(result.stdout))).toContain(flag)
      expect(api.requests).toEqual([])
    }
  )

  test.each([
    {
      args: ['--sender-id', 'pho_spc_00000000000000000000000001'],
      flag: '--sender-id'
    },
    { args: ['--to', ''], flag: '--to' },
    { args: ['--to', 'a'.repeat(513)], flag: '--to' }
  ])('checks $flag before any request', async ({ args, flag }) => {
    const api = await startApi([])

    const result = await api.run([...smsText('--yes'), ...args])

    expect(result.exitCodes).toEqual([2])
    expect(JSON.stringify(errorOf(result.stdout))).toContain(flag)
    expect(api.requests).toEqual([])
  })

  test("takes the contract's platforms", () => {
    expect([...MESSAGE_PLATFORMS]).toEqual(
      createOrGetUser.generated.options.find(
        ({ field }) => field === 'platform'
      )?.choices
    )
  })

  test("refuses telegram, where Photon can't start a conversation, before any request", async () => {
    const api = await startApi([])

    const result = await api.run(
      send('--platform', 'telegram', '--text', 'Hello', '--yes')
    )

    expect(result.exitCodes).toEqual([2])
    expect(JSON.stringify(errorOf(result.stdout))).toContain('--platform')
    expect(api.requests).toEqual([])
    const help = await api.run(['project', 'message', 'send', '--help'], {
      json: false
    })
    expect(help.stdout.replaceAll(/\s+/gu, ' ')).toContain(
      `Not telegram: Photon can't start a Telegram conversation, so reply in the user's space with ${CLI_NAME} project message create`
    )
  })

  test('exits 1 with the failure code of a Message that failed', async () => {
    const api = await startApi([...SENT, ok(failed)])

    const result = await api.run(smsText('--yes'))

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'RECIPIENT_UNREACHABLE',
      detail: 'The recipient could not be reached.'
    })
  })

  test('prints the Message Photon accepted with --no-wait', async () => {
    const api = await startApi(SENT)

    const json = await api.run(smsText('--yes', '--no-wait'))

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(dispatched)
    expect(routes(api.requests)).toEqual([
      `POST ${PROJECT}/users`,
      `POST ${PROJECT}/spaces`,
      `POST ${PROJECT}/messages`
    ])
  })

  test("prints the Message's fields in text, saying whether it was sent or queued", async () => {
    const api = await startApi([...SENT, ok(delivered), ...SENT])

    const sent = await api.run(smsText('--yes'), { json: false })
    const queued = await api.run(smsText('--yes', '--no-wait'), {
      json: false
    })

    expect(sent.exitCodes, sent.stderr).toEqual([])
    expect(sent.stdout).toContain(`Sent an SMS to ${HANDLE}.`)
    expect(sent.stdout).toContain(MESSAGE_ID)
    expect(sent.stdout).toContain('delivered')
    expect(queued.stdout).toContain(`Queued an SMS to ${HANDLE}.`)
    expect(queued.stdout).toContain('dispatched')
  })

  test("writes out the control characters in a Message's text, and --json keeps them", async () => {
    const planted = {
      ...delivered,
      content: {
        format: 'plain',
        text: `Hello ${ESCAPE}[31mred${ESCAPE}]0;title\u0007 \u202e`,
        type: 'text'
      }
    }
    const api = await startApi([...SENT, ok(planted), ...SENT, ok(planted)])

    const text = await api.run(smsText('--yes'), { json: false })
    const json = await api.run(smsText('--yes'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain('red')
    expect(text.stdout).not.toContain(ESCAPE)
    expect(text.stdout.replaceAll('\n', '')).not.toMatch(CONTROL_OR_FORMAT)
    expect(text.stderr.replaceAll('\n', '')).not.toMatch(CONTROL_OR_FORMAT)
    expect(JSON.parse(json.stdout)).toEqual(planted)
  })

  test('records the send, and a replay finds the same User and Space and sends the same Message with the same key', async () => {
    const api = await startApi([
      ok(recipient, 201),
      ok(space, 201),
      unavailable,
      ok(recipient),
      ok(space),
      accepted(dispatched),
      ok(delivered)
    ])

    const failedSend = await api.run(
      smsText('--idempotency-key', 'message-send-2', '--yes')
    )
    expect(failedSend.exitCodes).toEqual([1])
    const { operationId } = errorOf(failedSend.stdout) as {
      operationId: string
    }
    const viewed = (
      JSON.parse(
        (await api.run(['operation', 'view', operationId])).stdout
      ) as {
        operation: object
      }
    ).operation
    expect(viewed).toMatchObject({
      command: 'project message send',
      idempotencyKey: 'message-send-2',
      input: {
        contentType: 'text',
        platform: 'sms',
        projectId: PROJECT_ID,
        senderId: SENDER_ID,
        to: HANDLE
      },
      kind: 'message.send',
      replayable: true
    })

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes'
    ])

    expect(replayed.exitCodes, replayed.stdout).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({ result: delivered })
    const first = api.requests.slice(0, 3)
    const again = api.requests.slice(3, 6)
    expect(routes(again)).toEqual(routes(first))
    for (const [index, request] of again.entries()) {
      expect(request.body).toEqual(first[index]?.body)
      expect(request.headers['idempotency-key']).toBe(
        first[index]?.headers['idempotency-key']
      )
    }
    expect(again[2]?.headers['idempotency-key']).toBe('message-send-2')
    expect(routes(api.requests).at(-1)).toBe(`GET ${MESSAGE_PATH}`)
  })

  test('sends --parent-message-id as parentMessageId, records it, and a replay sends it again', async () => {
    const parentMessageId = 'pho_msg_00000000000000000000000002'
    const api = await startApi([
      ok(recipient, 201),
      ok(space, 201),
      unavailable,
      ok(recipient),
      ok(space),
      accepted(dispatched),
      ok(delivered)
    ])

    const failedSend = await api.run(
      smsText(
        '--parent-message-id',
        parentMessageId,
        '--idempotency-key',
        'message-send-parent',
        '--yes'
      )
    )
    expect(failedSend.exitCodes).toEqual([1])
    expect(api.requests[2]?.body).toEqual({
      content: { format: 'plain', text: 'Hello', type: 'text' },
      parentMessageId,
      senderId: SENDER_ID,
      spaceId: SPACE_ID
    })
    const { operationId } = errorOf(failedSend.stdout) as {
      operationId: string
    }
    const viewed = await api.run(['operation', 'view', operationId])
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      operation: { input: { parentMessageId } }
    })

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes'
    ])
    expect(replayed.exitCodes, replayed.stdout).toEqual([])
    expect(api.requests[5]?.body).toEqual(api.requests[2]?.body)
    expect(api.requests[5]?.headers['idempotency-key']).toBe(
      'message-send-parent'
    )
  })

  test('records --imessage, and a replay sends it again', async () => {
    const api = await startApi([
      ok(recipient, 201),
      ok(space, 201),
      unavailable,
      ok(recipient),
      ok(space),
      accepted(dispatched),
      ok(delivered)
    ])

    const failedSend = await api.run(
      smsText(
        '--imessage',
        '{"sendEffect":"confetti"}',
        '--idempotency-key',
        'message-send-imessage',
        '--yes'
      )
    )
    expect(failedSend.exitCodes).toEqual([1])
    const { operationId } = errorOf(failedSend.stdout) as {
      operationId: string
    }

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes'
    ])
    expect(replayed.exitCodes, replayed.stdout).toEqual([])
    expect(api.requests[5]?.body).toEqual(api.requests[2]?.body)
    expect(api.requests[5]?.body).toMatchObject({
      imessage: { sendEffect: 'confetti' }
    })
    expect(api.requests[5]?.headers['idempotency-key']).toBe(
      'message-send-imessage'
    )
  })

  test('refuses a --parent-message-id that is not a Message ID, naming the flag, before any request', async () => {
    const api = await startApi([])

    const result = await api.run(
      smsText(
        '--parent-message-id',
        'pho_usr_00000000000000000000000001',
        '--yes'
      )
    )

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: expect.stringContaining('--parent-message-id')
    })
    expect(api.requests).toEqual([])
  })

  test('asks before a replay as send does, naming the channel, the recipient and the cost', async () => {
    const api = await startApi([
      ok(recipient, 201),
      ok(space, 201),
      unavailable
    ])
    const failedSend = await api.run(smsText('--yes'))
    const { operationId } = errorOf(failedSend.stdout) as {
      operationId: string
    }

    const declined = await api.run(['operation', 'replay', operationId], {
      answer: false,
      json: false
    })

    expect(declined.questions).toEqual([
      `Replay project message send, which sends an SMS to ${HANDLE}? ${SMS_COST}`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(api.requests).toHaveLength(3)
  })

  test('says what each channel costs in its help', async () => {
    const api = await startApi([])

    const help = await api.run(['project', 'message', 'send', '--help'], {
      json: false
    })

    expect(help.stdout).toContain(
      [
        '  # What a send costs, after any included allowance:',
        `  # ${SMS_COST}`,
        `  # ${EMAIL_COST}`,
        `  # ${NO_USAGE_FEE}`
      ].join('\n')
    )
    expect(help.stdout).toContain(
      `$ ${CLI_NAME} project message send --to +14155550123 --platform sms --sender-id <agent-user-id> --text "Hello"`
    )
    expect(help.stdout).not.toContain('whatsapp_business costs')
  })
})

describe('project message create', () => {
  const create = (...args: string[]) => [
    'project',
    'message',
    'create',
    '--content',
    JSON.stringify({ format: 'plain', text: 'Hello', type: 'text' }),
    '--sender-id',
    SENDER_ID,
    '--space-id',
    SPACE_ID,
    ...args
  ]

  test("looks the Space up and names its channel and a send's cost, and sends nothing without a terminal or --yes", async () => {
    const api = await startApi([ok(space)])

    const result = await api.run(create())

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(SMS_COST),
      message: `This would send an SMS in space ${SPACE_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(routes(api.requests)).toEqual([`GET ${PROJECT}/spaces/${SPACE_ID}`])
  })

  test("asks once, naming an iMessage Space's channel, and sends nothing when the person says no", async () => {
    const api = await startApi([ok({ ...space, platform: 'imessage' })])

    const declined = await api.run(create(), { answer: false, json: false })

    expect(declined.questions).toEqual([
      `Send an iMessage in space ${SPACE_ID} in project ${PROJECT_ID}? ${NO_USAGE_FEE}`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(routes(api.requests)).toEqual([`GET ${PROJECT}/spaces/${SPACE_ID}`])
  })

  test('asks before a replay as the first run did, naming the Space, its channel and the cost', async () => {
    const api = await startApi([unavailable, ok(space)])
    const failedCreate = await api.run(create('--yes'))
    const { operationId } = errorOf(failedCreate.stdout) as {
      operationId: string
    }

    const declined = await api.run(['operation', 'replay', operationId], {
      answer: false,
      json: false
    })

    expect(declined.questions).toEqual([
      `Replay project message create, which sends an SMS in space ${SPACE_ID}? ${SMS_COST}`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(routes(api.requests)).toEqual([
      `POST ${PROJECT}/messages`,
      `GET ${PROJECT}/spaces/${SPACE_ID}`
    ])
  })

  test("sends --imessage as sendMessage's imessage", async () => {
    const api = await startApi([accepted(dispatched), ok(delivered)])

    const result = await api.run(
      create('--imessage', '{"sendEffect":"confetti"}', '--yes')
    )

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(api.requests[0]?.body).toEqual({
      content: { format: 'plain', text: 'Hello', type: 'text' },
      imessage: { sendEffect: 'confetti' },
      senderId: SENDER_ID,
      spaceId: SPACE_ID
    })
  })

  test("refuses --imessage that isn't JSON, naming the flag, before any request", async () => {
    const api = await startApi([])

    const result = await api.run(
      create('--imessage', '{"sendEffect":', '--yes')
    )

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: expect.stringContaining('--imessage')
    })
    expect(api.requests).toEqual([])
  })

  test('sends with --yes without looking the Space up', async () => {
    const api = await startApi([accepted(dispatched), ok(delivered)])

    const result = await api.run(create('--yes'))

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(routes(api.requests)).toEqual([
      `POST ${PROJECT}/messages`,
      `GET ${MESSAGE_PATH}`
    ])
  })
})
