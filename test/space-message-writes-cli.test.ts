import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, test } from 'vitest'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'

// The commands for the base-bffs operations public SDK 0.12.0 added, each
// generated from the contract: project space participant add, remove and
// view, project space edit and project message delete. They run through the
// registry, runCli and the SDK against a local API. Each write asks first,
// because its risk marks say open-world; Photon finishes it in the
// background, so a 202 names the events that report the outcome; and a 422
// OPERATION_UNAVAILABLE, Photon's answer on a platform that can't do it,
// reaches the caller as Photon sent it.

const projectId = 'pho_prj_00000000000000000000000001'
const spaceId = 'pho_spc_00000000000000000000000001'
const agentId = 'pho_usr_00000000000000000000000001'
const personId = 'pho_usr_00000000000000000000000002'
const messageId = 'pho_msg_00000000000000000000000001'
const PROJECT = `/v1/projects/${projectId}`

interface Answer {
  readonly body?: unknown
  readonly status?: number
}

interface Received {
  readonly body: unknown
  readonly route: string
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

const fakeApi = async (routes: Readonly<Record<string, Answer>>) => {
  const received: Received[] = []
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const route = `${request.method ?? 'GET'} ${url.pathname}${url.search}`
    received.push({ body: await readBody(request), route })
    const answer = routes[route] ?? {
      body: { code: 'NOT_FOUND', status: 404, title: 'Not Found' },
      status: 404
    }
    const status = answer.status ?? 200
    response.writeHead(status, {
      'content-type':
        status < 400 ? 'application/json' : 'application/problem+json'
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
  const run = async (
    args: readonly string[],
    options: { readonly answer?: boolean } = {}
  ) => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    const questions: string[] = []
    await runCli([...args, '--project', projectId], {
      baseUrl: origin,
      ...(options.answer === undefined
        ? {}
        : {
            confirm: async (question: string) => {
              questions.push(question)
              return await Promise.resolve(options.answer ?? false)
            }
          }),
      configDirectory,
      env: {},
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdin: Object.assign(Readable.from(['']), {
        isTTY: false
      }) as unknown as ReadableInput,
      stdout
    })
    return {
      exitCodes,
      questions,
      stderr: stderr.value(),
      stdout: stdout.value()
    }
  }
  return { received, run }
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

// Photon's problems for these operations, in the shape the API sends.
const unavailable = (detail: string) => ({
  code: 'OPERATION_UNAVAILABLE',
  detail,
  requestId: 'pho_req_00000000000000000000000001',
  status: 422,
  title: 'Operation Unavailable',
  type: 'https://photon.codes/docs/problems/operation-unavailable'
})

const NAME_HELP =
  /--name <name> +Replacement display name for the Space, or null to clear the name\. To send null, use --clear-name, since --name null sends the text "null"\.\n/u
const CLEAR_NAME_HELP = /--clear-name +Send null for --name\n/u

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const PARTICIPANTS = `${PROJECT}/spaces/${spaceId}/participants`

const WRITES = [
  {
    args: [
      'project',
      'space',
      'participant',
      'add',
      spaceId,
      '--user-id',
      personId,
      '--actor-id',
      agentId
    ],
    body: { userId: personId },
    command: 'project space participant add',
    events: 'A space.updated or space.participants.add.failed event',
    question: `Add a Space participant ${spaceId} in project ${projectId}?`,
    route: `POST ${PARTICIPANTS}?actorId=${agentId}`,
    unavailable: 'This platform does not support adding space participants.'
  },
  {
    args: ['project', 'space', 'participant', 'remove', spaceId, personId],
    body: undefined,
    command: 'project space participant remove',
    events: 'A space.updated or space.participants.remove.failed event',
    question: `Remove a Space participant ${spaceId} ${personId} in project ${projectId}?`,
    route: `DELETE ${PARTICIPANTS}/${personId}`,
    unavailable: 'This platform does not support removing space participants.'
  },
  {
    args: ['project', 'space', 'edit', spaceId, '--name', 'Order 1042'],
    body: { name: 'Order 1042' },
    command: 'project space edit',
    events: 'A space.updated or space.update.failed event',
    question: `Update a Space ${spaceId} in project ${projectId}?`,
    route: `PATCH ${PROJECT}/spaces/${spaceId}`,
    unavailable: 'This platform does not support updating spaces.'
  },
  {
    args: ['project', 'message', 'delete', messageId],
    body: undefined,
    command: 'project message delete',
    events: 'A message.deleted or message.delete.failed event',
    question: `Delete a Message ${messageId} in project ${projectId}?`,
    route: `DELETE ${PROJECT}/messages/${messageId}`,
    unavailable: 'This platform does not support deleting messages.'
  }
] as const

describe('the space participant, space edit and message delete writes', () => {
  test.each(WRITES)(
    '$command asks first, naming what it does and the IDs in its path, and sends nothing when the person says no',
    async ({ args, question }) => {
      const api = await fakeApi({})

      const result = await api.run(args, { answer: false })

      expect(result.questions).toEqual([question])
      expect(result.stderr).toContain('Cancelled.')
      expect(result.exitCodes).toEqual([1])
      expect(api.received).toEqual([])
    }
  )

  test.each(WRITES)(
    '$command fails with CONFIRMATION_REQUIRED naming --yes where it cannot ask, and sends nothing',
    async ({ args, command, question }) => {
      const api = await fakeApi({})

      const json = await api.run([...args, '--json'])
      expect(json.exitCodes).toEqual([2])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        message: `This would ${question.charAt(0).toLowerCase()}${question.slice(1, -1)}. Confirm it with --yes.`,
        next: [
          {
            description: 'Run it again with --yes',
            run: expect.stringMatching(
              new RegExp(`^${CLI_NAME} ${command} .*--yes$`, 'u')
            )
          }
        ]
      })

      const text = await api.run(args)
      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(
        "Detail: Photon can't ask because standard input is not a terminal."
      )
      expect(text.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} ${command} `
      )
      expect(api.received).toEqual([])
    }
  )

  test.each(WRITES)(
    '$command sends its request with --yes and names the events that report the 202, printing {} with --json',
    async ({ args, body, events, route }) => {
      const api = await fakeApi({ [route]: { status: 202 } })

      const text = await api.run([...args, '--yes'])
      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe(
        `Photon accepted the request and finishes it in the background. ${events} reports the outcome.\n`
      )

      const json = await api.run([...args, '--yes', '--json'])
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual({})
      expect(api.received).toEqual([
        { body, route },
        { body, route }
      ])
    }
  )

  test.each(WRITES)(
    "$command passes Photon's 422 OPERATION_UNAVAILABLE through, with its detail, exit 1",
    async ({ args, route, unavailable: detail }) => {
      const problem = unavailable(detail)
      const api = await fakeApi({ [route]: { body: problem, status: 422 } })

      const json = await api.run([...args, '--yes', '--json'])
      expect(json.exitCodes).toEqual([1])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'OPERATION_UNAVAILABLE',
        docsUrl: problem.type,
        message: detail,
        problem,
        retryable: false
      })

      const text = await api.run([...args, '--yes'])
      expect(text.exitCodes).toEqual([1])
      expect(text.stdout).toBe('')
      expect(text.stderr).toContain(
        `Error: ${detail} (OPERATION_UNAVAILABLE)\n`
      )
      expect(api.received.map(({ route: sent }) => sent)).toEqual([
        route,
        route
      ])
    }
  )

  test.each(WRITES.filter(({ command }) => command !== 'project space edit'))(
    '$command exits 0 on a 204, where there was nothing left to do',
    async ({ args, route }) => {
      const api = await fakeApi({ [route]: { status: 204 } })

      const json = await api.run([...args, '--yes', '--json'])
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual({})
      expect(api.received.map(({ route: sent }) => sent)).toEqual([route])
    }
  )
})

describe('project space edit', () => {
  const EDIT = ['project', 'space', 'edit', spaceId, '--yes', '--json']
  const ROUTE = `PATCH ${PROJECT}/spaces/${spaceId}`

  test('takes --avatar and --background as JSON, where null clears them', async () => {
    const api = await fakeApi({ [ROUTE]: { status: 202 } })
    const avatar = { attachmentId: 'pho_att_00000000000000000000000001' }
    const background = {
      attachmentId: 'pho_att_00000000000000000000000002',
      type: 'image'
    }

    const set = await api.run([
      ...EDIT,
      '--avatar',
      JSON.stringify(avatar),
      '--background',
      JSON.stringify(background)
    ])
    const cleared = await api.run([
      ...EDIT,
      '--avatar',
      'null',
      '--background',
      'null'
    ])

    expect(set.exitCodes).toEqual([])
    expect(cleared.exitCodes).toEqual([])
    expect(api.received).toEqual([
      { body: { avatar, background }, route: ROUTE },
      { body: { avatar: null, background: null }, route: ROUTE }
    ])
  })

  test('sends null for the name with --clear-name, as its help shows, and any --name value as the string it is', async () => {
    const api = await fakeApi({ [ROUTE]: { status: 202 } })

    const cleared = await api.run([...EDIT, '--clear-name'])
    const named = await api.run([...EDIT, '--name', 'null'])

    expect(cleared.exitCodes).toEqual([])
    expect(named.exitCodes).toEqual([])
    expect(api.received).toEqual([
      { body: { name: null }, route: ROUTE },
      { body: { name: 'null' }, route: ROUTE }
    ])
  })

  test.each([
    ['an empty --name', '', '--name cannot be empty.'],
    [
      'a --name longer than the contract allows',
      'x'.repeat(513),
      '--name cannot exceed 512 characters.'
    ]
  ])(
    'fails on %s with a usage error naming it before it sends anything',
    async (_case, name, detail) => {
      const api = await fakeApi({ [ROUTE]: { status: 202 } })

      const result = await api.run([...EDIT, `--name=${name}`])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail
      })
      expect(api.received).toEqual([])
    }
  )

  test('says how to send null in the help of --name and --clear-name', async () => {
    const api = await fakeApi({})

    const help = await api.run(['project', 'space', 'edit', '--help'])

    expect(help.stdout).toMatch(NAME_HELP)
    expect(help.stdout).toMatch(CLEAR_NAME_HELP)
    expect(help.stdout).toContain(
      `# --clear-name sends null, which clears the name:\n  $ ${CLI_NAME} project space edit <space-id> --clear-name\n`
    )
  })

  test('takes --clear-name with the other body flags, but not with --name or --input, and sends nothing then', async () => {
    const api = await fakeApi({ [ROUTE]: { status: 202 } })
    const directory = await mkdtemp(join(tmpdir(), 'photon-space-edit-'))
    directories.push(directory)
    const file = join(directory, 'body.json')
    await writeFile(file, '{"background": null}')

    const both = await api.run([
      ...EDIT,
      '--name',
      'Order 1042',
      '--clear-name'
    ])
    const withInput = await api.run([...EDIT, '--clear-name', '--input', file])
    expect(both.exitCodes).toEqual([2])
    expect(errorOf(both.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      issues: [{ message: "'--name' conflicts with '--clear-name'" }]
    })
    expect(withInput.exitCodes).toEqual([2])
    expect(errorOf(withInput.stdout)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail:
        "--input gives the whole request body, so it can't be used with --clear-name."
    })
    expect(api.received).toEqual([])

    const withOthers = await api.run([
      ...EDIT,
      '--clear-name',
      '--background',
      'null'
    ])
    expect(withOthers.exitCodes).toEqual([])
    expect(api.received).toEqual([
      { body: { background: null, name: null }, route: ROUTE }
    ])
  })

  test('records the null --clear-name sends, and replays it as null', async () => {
    const routes: Record<string, Answer> = {
      [ROUTE]: {
        body: {
          code: 'UPSTREAM_UNAVAILABLE',
          detail: 'Try again later.',
          status: 503,
          title: 'Service Unavailable'
        },
        status: 503
      }
    }
    const api = await fakeApi(routes)

    const failed = await api.run([...EDIT, '--clear-name'])
    expect(failed.exitCodes).toEqual([1])
    const listed = await api.run(['operation', 'list', '--json'])
    const [record] = (
      JSON.parse(listed.stdout) as { operations: Record<string, unknown>[] }
    ).operations
    expect(record).toMatchObject({
      command: 'project space edit',
      kind: 'generated',
      replayable: true
    })

    const sentBefore = api.received.length
    routes[ROUTE] = { status: 202 }
    const replayed = await api.run([
      'operation',
      'replay',
      String(record?.operationId),
      '--yes',
      '--json'
    ])
    expect(replayed.exitCodes).toEqual([])
    expect(api.received.slice(sentBefore)).toEqual([
      { body: { name: null }, route: ROUTE }
    ])
    expect(api.received[0]).toEqual({ body: { name: null }, route: ROUTE })
  })

  test('still clears the name with null from --input', async () => {
    const api = await fakeApi({ [ROUTE]: { status: 202 } })
    const directory = await mkdtemp(join(tmpdir(), 'photon-space-edit-'))
    directories.push(directory)
    const file = join(directory, 'clear-name.json')
    await writeFile(file, '{"name": null}')

    const result = await api.run([...EDIT, '--input', file])

    expect(result.exitCodes).toEqual([])
    expect(api.received).toEqual([{ body: { name: null }, route: ROUTE }])
  })
})

describe('project space participant view', () => {
  const user = {
    createdAt: '2026-07-31T18:00:00.000Z',
    details: {},
    handle: '+14155550123',
    id: personId,
    kind: 'user',
    metadata: {},
    platform: 'imessage',
    projectId,
    updatedAt: '2026-07-31T18:00:00.000Z'
  }
  const VIEW = ['project', 'space', 'participant', 'view', spaceId, personId]
  const ROUTE = `GET ${PARTICIPANTS}/${personId}`

  test('reads without asking and prints the User as Photon sent it', async () => {
    const api = await fakeApi({ [ROUTE]: { body: user } })

    const json = await api.run([...VIEW, '--json'])
    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(user)

    const text = await api.run(VIEW)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain('+14155550123')
    expect(api.received.map(({ route }) => route)).toEqual([ROUTE, ROUTE])
  })

  test("passes Photon's PARTICIPANT_NOT_FOUND through for a User outside the Space", async () => {
    const problem = {
      code: 'PARTICIPANT_NOT_FOUND',
      detail: 'The User is not a participant of this Space.',
      requestId: 'pho_req_00000000000000000000000002',
      status: 404,
      title: 'Participant Not Found',
      type: 'https://photon.codes/docs/problems/participant-not-found'
    }
    const api = await fakeApi({ [ROUTE]: { body: problem, status: 404 } })

    const json = await api.run([...VIEW, '--json'])

    expect(json.exitCodes).toEqual([1])
    expect(errorOf(json.stdout)).toMatchObject({
      code: 'PARTICIPANT_NOT_FOUND',
      message: problem.detail,
      problem
    })
  })
})
