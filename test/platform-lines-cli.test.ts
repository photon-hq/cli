import { mkdtemp, rm } from 'node:fs/promises'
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
  GetOperationOutput,
  GetResourceOutput,
  GetWhatsappSharedLineAssignmentOutput
} from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// The generated commands that buy and release lines, against a Photon API
// on localhost: whatsapp purchase says what a line costs and follows the
// operation Photon accepts, and the releases name the line they release.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const LINE_ID = 'pho_res_01h455vb4pex5vsknk084sn02q'
const OPERATION_ID = 'pho_opr_01h455vb4pex5vsknk084sn02q'
const ASSIGNMENT_ID = 'pho_asg_01h455vb4pex5vsknk084sn02q'
const PHONE_NUMBER = '+14155550100'
const PLATFORMS = `/v1/projects/${PROJECT_ID}/platforms`
const OPERATION = `GET ${PLATFORMS}/operations/${OPERATION_ID}`
const LOOKUP = `GET ${PLATFORMS}/resources/${LINE_ID}`
const createdAt = '2026-07-31T18:00:00.000Z'
const endedAt = '2026-07-31T18:05:00.000Z'
const LINE_COST =
  'A dedicated WhatsApp line costs $250 / line / month, on the Business plan.'

const operation = (
  state: GetOperationOutput['operation']['state'],
  type: GetOperationOutput['operation']['type']
): GetOperationOutput['operation'] => ({
  cancellable: state === 'running',
  createdAt,
  ...(state === 'running' ? {} : { endedAt }),
  operationId: OPERATION_ID,
  projectId: PROJECT_ID,
  ...(state === 'running' ? {} : { resourceId: LINE_ID }),
  resourceType: 'cosmos_line',
  startedAt: createdAt,
  state,
  type,
  updatedAt: state === 'running' ? createdAt : endedAt
})

const line = {
  abilities: ['imessage', 'whatsapp', 'pstn_voice'],
  createdAt,
  detail: { phoneNumber: PHONE_NUMBER },
  id: LINE_ID,
  projectId: PROJECT_ID,
  state: 'active',
  type: 'cosmos_line',
  updatedAt: createdAt
} satisfies GetResourceOutput

const assignment = {
  assignedPhoneNumber: PHONE_NUMBER,
  createdAt,
  handle: '+14155550123',
  id: ASSIGNMENT_ID,
  optIn: { state: 'pending' },
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  releasedAt: endedAt,
  updatedAt: endedAt
} satisfies GetWhatsappSharedLineAssignmentOutput

interface Answer {
  body: object
  headers?: Record<string, string>
  status: number
}

interface CapturedRequest {
  body: unknown
  headers: IncomingHttpHeaders
  method: string
  path: string
}

const ok = (body: object): Answer => ({ body, status: 200 })
// Photon's 202 names the operation to follow in its Location.
const accepted = (body: object): Answer => ({
  body,
  headers: { location: `${PLATFORMS}/operations/${OPERATION_ID}` },
  status: 202
})

const answer = (response: ServerResponse, reply: Answer): void => {
  response.writeHead(reply.status, {
    'content-type': 'application/json',
    'x-request-id': 'request_platform_lines',
    ...reply.headers
  })
  response.end(JSON.stringify(reply.body))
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
  const folder = await mkdtemp(join(tmpdir(), 'photon-platform-lines-'))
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
  return { requests, run }
}

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const routes = (requests: readonly CapturedRequest[]) =>
  requests.map(({ method, path }) => `${method} ${path}`)

const PURCHASE = ['project', 'platform', 'whatsapp', 'purchase']
const PURCHASE_ROUTE = `POST ${PLATFORMS}/whatsapp/dedicated`

describe('project platform whatsapp purchase', () => {
  test('says what a line costs, and buys nothing without a terminal or --yes', async () => {
    const api = await startApi([])

    const result = await api.run(PURCHASE)

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(LINE_COST),
      message: `This would provision dedicated WhatsApp line in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(api.requests).toEqual([])
  })

  test('asks at a terminal, naming the cost, and buys nothing when the person says no', async () => {
    const api = await startApi([])

    const declined = await api.run(PURCHASE, { answer: false, json: false })

    expect(declined.questions).toEqual([
      `Provision dedicated WhatsApp line in project ${PROJECT_ID}? ${LINE_COST}`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(api.requests).toEqual([])
  })

  test('with --yes sends its key and follows the operation Photon accepted until it ends', async () => {
    const running = operation('running', 'resource.provision')
    const succeeded = {
      operation: operation('succeeded', 'resource.provision'),
      resource: line
    } satisfies GetOperationOutput
    const api = await startApi([
      accepted(running),
      ok({ operation: running }),
      ok(succeeded)
    ])

    const result = await api.run([
      ...PURCHASE,
      '--idempotency-key',
      'whatsapp-line-1',
      '--yes'
    ])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(succeeded)
    expect(routes(api.requests)).toEqual([PURCHASE_ROUTE, OPERATION, OPERATION])
    expect(api.requests[0]?.headers['idempotency-key']).toBe('whatsapp-line-1')
  })

  test('with --no-wait prints the operation Photon accepted and reads nothing more', async () => {
    const running = operation('running', 'resource.provision')
    const api = await startApi([accepted(running)])

    const result = await api.run([...PURCHASE, '--yes', '--no-wait'])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(running)
    expect(routes(api.requests)).toEqual([PURCHASE_ROUTE])
  })

  test('a replay says what a line costs, and buys nothing without a terminal or --yes', async () => {
    const api = await startApi([
      {
        body: {
          code: 'UPSTREAM_UNAVAILABLE',
          detail: 'Platforms is unavailable.',
          status: 503,
          title: 'Service Unavailable',
          type: 'https://docs.photon.codes/errors/upstream-unavailable'
        },
        headers: { 'retry-after': '3600' },
        status: 503
      }
    ])
    const failed = await api.run([...PURCHASE, '--yes'])
    expect(failed.exitCodes).toEqual([1])
    const listed = await api.run(['operation', 'list'])
    const [record] = (
      JSON.parse(listed.stdout) as { operations: Record<string, unknown>[] }
    ).operations
    expect(record).toMatchObject({ kind: 'generated', replayable: true })

    const replayed = await api.run([
      'operation',
      'replay',
      String(record?.operationId)
    ])

    expect(replayed.exitCodes).toEqual([2])
    expect(errorOf(replayed.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(LINE_COST)
    })
    expect(routes(api.requests)).toEqual([PURCHASE_ROUTE])
  })
})

describe.each([
  ['imessage', 'iMessage'],
  ['whatsapp', 'WhatsApp']
])('project platform %s release', (platform, name) => {
  const release = ['project', 'platform', platform, 'release', LINE_ID]
  const RELEASE_ROUTE = `DELETE ${PLATFORMS}/${platform}/dedicated/${LINE_ID}`

  test('looks the line up and names its phone number, and releases nothing without a terminal or --yes', async () => {
    const api = await startApi([ok(line)])

    const result = await api.run(release)

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would release dedicated ${name} line ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test('asks at a terminal, naming the phone number, and releases nothing when the person says no', async () => {
    const api = await startApi([ok(line)])

    const declined = await api.run(release, { answer: false, json: false })

    expect(declined.questions).toEqual([
      `Release dedicated ${name} line ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}?`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test('with --yes releases the line without looking it up', async () => {
    const released = operation('succeeded', 'resource.release')
    const api = await startApi([ok(released)])

    const result = await api.run([...release, '--yes'])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(released)
    expect(routes(api.requests)).toEqual([RELEASE_ROUTE])
  })

  test('with --yes follows the operation Photon accepted until it ends', async () => {
    const ended = {
      operation: operation('succeeded', 'resource.release')
    } satisfies GetOperationOutput
    const api = await startApi([
      accepted(operation('running', 'resource.release')),
      ok(ended)
    ])

    const result = await api.run([...release, '--yes'])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(ended)
    expect(routes(api.requests)).toEqual([RELEASE_ROUTE, OPERATION])
  })

  test('with --no-wait prints the operation Photon accepted and reads nothing more', async () => {
    const running = operation('running', 'resource.release')
    const api = await startApi([accepted(running)])

    const result = await api.run([...release, '--yes', '--no-wait'])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(running)
    expect(routes(api.requests)).toEqual([RELEASE_ROUTE])
  })

  test('fails with the lookup error when Photon has no such line, and releases nothing', async () => {
    const api = await startApi([
      {
        body: {
          code: 'RESOURCE_NOT_FOUND',
          detail: 'resource not found',
          status: 404,
          title: 'Resource Not Found',
          type: 'https://photon.codes/docs/problems/resource-not-found'
        },
        headers: { 'content-type': 'application/problem+json' },
        status: 404
      }
    ])

    const result = await api.run(release)

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({ code: 'RESOURCE_NOT_FOUND' })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })
})

describe('project platform imessage release, on a line that quotes a removal fee', () => {
  const RELEASE = ['project', 'platform', 'imessage', 'release', LINE_ID]
  const RELEASE_ROUTE = `DELETE ${PLATFORMS}/imessage/dedicated/${LINE_ID}`
  const REMOVAL_FEE =
    'Releasing this line costs a one-off $100 removal fee because it violated the Terms of Service.'
  const feeLine = {
    ...line,
    detail: {
      phoneNumber: PHONE_NUMBER,
      removalFee: {
        amountCents: 10_000,
        currency: 'USD',
        reason: 'tos_violation'
      }
    }
  } satisfies GetResourceOutput

  test('names the fee, and releases nothing without a terminal or --yes', async () => {
    const api = await startApi([ok(feeLine)])

    const result = await api.run(RELEASE)

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(REMOVAL_FEE),
      message: `This would release dedicated iMessage line ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test('asks at a terminal, naming the fee, and releases nothing when the person says no', async () => {
    const api = await startApi([ok(feeLine)])

    const declined = await api.run(RELEASE, { answer: false, json: false })

    expect(declined.questions).toEqual([
      `Release dedicated iMessage line ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}? ${REMOVAL_FEE}`
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test('whatsapp release names no fee, because only removing iMessage charges it', async () => {
    const api = await startApi([ok(feeLine)])

    const declined = await api.run(
      ['project', 'platform', 'whatsapp', 'release', LINE_ID],
      { answer: false, json: false }
    )

    expect(declined.questions).toEqual([
      `Release dedicated WhatsApp line ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}?`
    ])
  })

  test("stops before asking when it can't read the line for its fee, and says what to do", async () => {
    const api = await startApi([
      {
        body: {
          code: 'FORBIDDEN',
          detail: 'Credential lacks platforms:read on this project.',
          status: 403,
          title: 'Forbidden',
          type: 'https://photon.codes/docs/problems/forbidden'
        },
        headers: { 'content-type': 'application/problem+json' },
        status: 403
      }
    ])

    const result = await api.run(RELEASE)

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'FORBIDDEN',
      message: `Photon couldn't check dedicated iMessage line ${LINE_ID} for a removal fee, and changed nothing.`,
      next: [
        {
          description:
            'Use a credential with platforms:read and run the command again',
          run: `${CLI_NAME} ${RELEASE.join(' ')} --json --project ${PROJECT_ID}`
        },
        {
          description:
            'Run it again with --yes only after a person has approved any removal fee',
          person: true,
          run: `${CLI_NAME} ${RELEASE.join(' ')} --json --project ${PROJECT_ID} --yes`
        }
      ]
    })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test('a replay names the fee, and releases nothing without a terminal or --yes', async () => {
    const api = await startApi([
      {
        body: {
          code: 'UPSTREAM_UNAVAILABLE',
          detail: 'Platforms is unavailable.',
          status: 503,
          title: 'Service Unavailable',
          type: 'https://docs.photon.codes/errors/upstream-unavailable'
        },
        headers: { 'retry-after': '3600' },
        status: 503
      },
      ok(feeLine)
    ])
    const failed = await api.run([...RELEASE, '--yes'])
    expect(failed.exitCodes).toEqual([1])
    const listed = await api.run(['operation', 'list'])
    const [record] = (
      JSON.parse(listed.stdout) as { operations: Record<string, unknown>[] }
    ).operations
    expect(record).toMatchObject({ kind: 'generated', replayable: true })

    const replayed = await api.run([
      'operation',
      'replay',
      String(record?.operationId)
    ])

    expect(replayed.exitCodes).toEqual([2])
    expect(errorOf(replayed.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(REMOVAL_FEE),
      message: `This would replay project platform imessage release for line ${PHONE_NUMBER} (${LINE_ID}). Confirm it with --yes.`
    })
    expect(routes(api.requests)).toEqual([RELEASE_ROUTE, LOOKUP])
  })

  const unavailable: Answer = {
    body: {
      code: 'UPSTREAM_UNAVAILABLE',
      detail: 'Platforms is unavailable.',
      status: 503,
      title: 'Service Unavailable',
      type: 'https://docs.photon.codes/errors/upstream-unavailable'
    },
    headers: { 'retry-after': '3600' },
    status: 503
  }

  const failedOperation = async (
    api: Awaited<ReturnType<typeof startApi>>,
    args: string[]
  ) => {
    const failed = await api.run([...args, '--yes'])
    const listed = await api.run(['operation', 'list'])
    const [record] = (
      JSON.parse(listed.stdout) as { operations: Record<string, unknown>[] }
    ).operations
    return { exitCodes: failed.exitCodes, record }
  }

  test('names the fee for a line without a phone number, naming the line by its ID', async () => {
    const api = await startApi([
      ok({ ...feeLine, detail: { removalFee: feeLine.detail.removalFee } })
    ])

    const result = await api.run(RELEASE)

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: expect.stringContaining(REMOVAL_FEE),
      message: expect.stringContaining(LINE_ID)
    })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })

  test("a replay stops before asking when it can't read the line for its fee, and says how to run the replay again", async () => {
    const api = await startApi([
      unavailable,
      {
        body: {
          code: 'FORBIDDEN',
          detail: 'Credential lacks platforms:read on this project.',
          status: 403,
          title: 'Forbidden',
          type: 'https://photon.codes/docs/problems/forbidden'
        },
        headers: { 'content-type': 'application/problem+json' },
        status: 403
      }
    ])
    const failed = await failedOperation(api, RELEASE)
    expect(failed.exitCodes).toEqual([1])
    expect(failed.record).toMatchObject({ kind: 'generated', replayable: true })
    const operationId = String(failed.record?.operationId)

    const replayed = await api.run(['operation', 'replay', operationId])

    expect(replayed.exitCodes).toEqual([1])
    expect(errorOf(replayed.stdout)).toMatchObject({
      code: 'FORBIDDEN',
      message: `Photon couldn't check dedicated iMessage line ${LINE_ID} for a removal fee, and changed nothing.`,
      next: [
        {
          description:
            'Use a credential with platforms:read and run the command again',
          run: `${CLI_NAME} operation replay ${operationId} --json --project ${PROJECT_ID}`
        },
        {
          description:
            'Run it again with --yes only after a person has approved any removal fee',
          person: true,
          run: `${CLI_NAME} operation replay ${operationId} --json --project ${PROJECT_ID} --yes`
        }
      ]
    })
    expect(routes(api.requests)).toEqual([RELEASE_ROUTE, LOOKUP])
  })

  test('a whatsapp release replay names the line, and no fee', async () => {
    const api = await startApi([unavailable, ok(feeLine)])
    const failed = await failedOperation(api, [
      'project',
      'platform',
      'whatsapp',
      'release',
      LINE_ID
    ])
    expect(failed.exitCodes).toEqual([1])
    expect(failed.record).toMatchObject({ kind: 'generated', replayable: true })
    const operationId = String(failed.record?.operationId)

    const replayed = await api.run(['operation', 'replay', operationId])

    expect(replayed.exitCodes).toEqual([2])
    const error = errorOf(replayed.stdout)
    expect(error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would replay project platform whatsapp release for line ${PHONE_NUMBER} (${LINE_ID}). Confirm it with --yes.`
    })
    expect(error.detail).not.toContain(REMOVAL_FEE)
    expect(routes(api.requests)).toEqual([
      `DELETE ${PLATFORMS}/whatsapp/dedicated/${LINE_ID}`,
      LOOKUP
    ])
  })
})

describe('project platform imessage release, for a line without a phone number', () => {
  test('names the line by its resource ID', async () => {
    const api = await startApi([ok({ ...line, detail: {} })])

    const result = await api.run([
      'project',
      'platform',
      'imessage',
      'release',
      LINE_ID
    ])

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would release dedicated iMessage line ${LINE_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
    })
  })
})

describe('project platform sms line campaign clear', () => {
  test('looks the number up and names it, and clears nothing without a terminal or --yes', async () => {
    const api = await startApi([ok(line)])

    const result = await api.run([
      'project',
      'platform',
      'sms',
      'line',
      'campaign',
      'clear',
      LINE_ID,
      '--expected-version',
      '1'
    ])

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would unassign SMS line campaign ${PHONE_NUMBER} (${LINE_ID}) in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(routes(api.requests)).toEqual([LOOKUP])
  })
})

describe('project platform whatsapp assignment release', () => {
  const release = [
    'project',
    'platform',
    'whatsapp',
    'assignment',
    'release',
    ASSIGNMENT_ID
  ]

  test('names the assignment, and releases nothing without a terminal or --yes', async () => {
    const api = await startApi([])

    const result = await api.run(release)

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would release WhatsApp shared line assignment ${ASSIGNMENT_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
    })
    expect(api.requests).toEqual([])
  })

  test('with --yes releases it', async () => {
    const api = await startApi([ok(assignment)])

    const result = await api.run([...release, '--yes'])

    expect(result.exitCodes, result.stdout).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(assignment)
    expect(routes(api.requests)).toEqual([
      `DELETE ${PLATFORMS}/whatsapp/assignments/${ASSIGNMENT_ID}`
    ])
  })
})
