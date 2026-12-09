import { describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// The space, user and attachment commands generated from the contract: each
// reads its project, prints Photon's response unchanged with --json, and
// prints the text a person or a platform chose, such as a user's handle and
// name, as data.

const BASE_URL = 'https://api.spaces-users.test'
const timestamp = '2026-01-01T00:00:00.000Z'
const projectId = 'pho_prj_00000000000000000000000001'
const spaceId = 'pho_spc_00000000000000000000000001'
const userId = 'pho_usr_00000000000000000000000001'
const otherUserId = 'pho_usr_00000000000000000000000002'
const attachmentId = 'pho_att_00000000000000000000000001'
const PROJECT = `/v1/projects/${projectId}`
const ESCAPE = '\u001b'

const space = {
  avatar: null,
  background: null,
  createdAt: timestamp,
  details: {},
  id: spaceId,
  kind: 'direct',
  metadata: {},
  name: null,
  participantIds: [userId, otherUserId],
  platform: 'whatsapp',
  projectId,
  reads: [],
  updatedAt: timestamp
}

const user = {
  createdAt: timestamp,
  details: {
    resourceId: 'pho_res_00000000000000000000000001',
    type: 'dedicated'
  },
  handle: '+14155550123',
  id: userId,
  kind: 'agent',
  metadata: {},
  platform: 'whatsapp',
  projectId,
  updatedAt: timestamp
}

const attachment = {
  contentType: 'image/png',
  createdAt: timestamp,
  filename: 'receipt.png',
  id: attachmentId,
  projectId,
  sizeBytes: 2048,
  updatedAt: timestamp
}

const COMMANDS = [
  {
    argv: ['project', 'space', 'list'],
    body: { items: [space] },
    route: `GET ${PROJECT}/spaces`
  },
  {
    argv: ['project', 'space', 'view', spaceId],
    body: space,
    route: `GET ${PROJECT}/spaces/${spaceId}`
  },
  {
    argv: ['project', 'space', 'count'],
    body: { count: 1 },
    route: `GET ${PROJECT}/spaces/count`
  },
  {
    argv: [
      'project',
      'space',
      'create',
      '--participant-ids',
      JSON.stringify([userId, otherUserId]),
      '--platform',
      'whatsapp',
      '--yes'
    ],
    body: space,
    route: `POST ${PROJECT}/spaces`
  },
  {
    argv: ['project', 'user', 'list'],
    body: { items: [user] },
    route: `GET ${PROJECT}/users`
  },
  {
    argv: ['project', 'user', 'view', userId],
    body: user,
    route: `GET ${PROJECT}/users/${userId}`
  },
  {
    argv: ['project', 'user', 'count'],
    body: { count: 1 },
    route: `GET ${PROJECT}/users/count`
  },
  {
    argv: [
      'project',
      'user',
      'create',
      '--handle',
      '+14155550123',
      '--platform',
      'whatsapp',
      '--yes'
    ],
    body: user,
    route: `POST ${PROJECT}/users`
  },
  {
    argv: ['project', 'attachment', 'list'],
    body: { items: [attachment] },
    route: `GET ${PROJECT}/attachments`
  },
  {
    argv: ['project', 'attachment', 'view', attachmentId],
    body: attachment,
    route: `GET ${PROJECT}/attachments/${attachmentId}`
  }
] as const

// Runs the CLI against a fake API that answers each route with its body.
const run = async (
  args: readonly string[],
  answers: Readonly<Record<string, object>>
) => {
  const authenticated = await createAuthenticatedConfig('user_ada', BASE_URL)
  const requests: string[] = []
  const stdout = collector()
  const stderr = collector()
  const exitCodes: number[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init)
    const route = `${request.method} ${new URL(request.url).pathname}`
    requests.push(route)
    const body = answers[route]
    return Promise.resolve(
      body === undefined
        ? Response.json({ code: 'NOT_FOUND' }, { status: 404 })
        : Response.json(body)
    )
  }
  await runCli([...args, '--project', projectId], {
    baseUrl: BASE_URL,
    configDirectory: authenticated.configDirectory,
    deviceScope: unusedDeviceScope(),
    env: {},
    fetch,
    now: () => TEST_NOW,
    platform: 'linux',
    setExitCode: (exitCode) => exitCodes.push(exitCode),
    stderr,
    stdout
  })
  return { exitCodes, requests, stdout: stdout.value() }
}

describe('the space, user and attachment commands', () => {
  test.each(COMMANDS)(
    '$argv prints the response unchanged with --json',
    async ({ argv, body, route }) => {
      const result = await run([...argv, '--json'], { [route]: body })

      expect(result.exitCodes).toEqual([])
      expect(result.requests).toEqual([route])
      expect(JSON.parse(result.stdout)).toEqual(body)
    }
  )
})

// The SDK keeps a member of a platform added after it was generated as
// { platform: 'UNKNOWN', raw }. The CLI prints the member as Photon sent it.
describe('a user on a platform this version of the SDK does not know', () => {
  const newer = {
    ...user,
    handle: 'ada@example.test',
    platform: 'carrier_pigeon'
  }

  test.each([
    {
      argv: ['project', 'user', 'list'],
      body: { items: [newer, user] },
      route: `GET ${PROJECT}/users`
    },
    {
      argv: ['project', 'user', 'view', userId],
      body: newer,
      route: `GET ${PROJECT}/users/${userId}`
    }
  ])('$argv prints it as Photon sent it', async ({ argv, body, route }) => {
    const json = await run([...argv, '--json'], { [route]: body })
    const text = await run([...argv, '--no-color'], { [route]: body })

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(body)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain('carrier_pigeon')
    expect(text.stdout).not.toContain('UNKNOWN')
  })

  test('metadata shaped like the wrapper prints unchanged', async () => {
    const route = `GET ${PROJECT}/users/${userId}`
    const body = { ...user, metadata: { platform: 'UNKNOWN', raw: 'kept' } }

    const result = await run(['project', 'user', 'view', userId, '--json'], {
      [route]: body
    })

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(body)
  })
})

describe("a user's handle and name in text output", () => {
  const handle = `Ada${ESCAPE}[31m Lovelace${ESCAPE}[0m`
  const displayName = `${ESCAPE}]8;;https://example.test\u0007Ada${ESCAPE}]8;;\u0007`
  const named = { ...user, handle, metadata: { displayName } }

  test.each([
    {
      argv: ['project', 'user', 'list'],
      body: { items: [named] },
      route: `GET ${PROJECT}/users`
    },
    {
      argv: ['project', 'user', 'view', userId],
      body: named,
      route: `GET ${PROJECT}/users/${userId}`
    }
  ])(
    '$argv writes control characters out instead of sending them to the terminal',
    async ({ argv, body, route }) => {
      const result = await run([...argv, '--no-color'], { [route]: body })

      expect(result.exitCodes).toEqual([])
      expect(result.stdout).not.toContain(ESCAPE)
      expect(result.stdout).not.toContain('\u0007')
      expect(result.stdout).toContain('Lovelace')
    }
  )
})

describe('the message and space commands Photon removed', () => {
  const messageId = 'pho_msg_00000000000000000000000001'

  test.each([
    {
      argv: ['project', 'message', 'mark-read', messageId, '--yes'],
      command: `project message mark-read ${messageId}`,
      detail: `Photon's Messages API no longer marks one Message read. Mark its Space read instead: ${CLI_NAME} project space mark-read <space-id>`
    },
    {
      argv: [
        'project',
        'space',
        'typing',
        spaceId,
        '--sender-id',
        userId,
        '--typing'
      ],
      command: `project space typing ${spaceId}`,
      detail: `Photon's Spaces API no longer sets typing. Send it as a Message instead: ${CLI_NAME} project message create --space-id <space-id> --sender-id <agent-user-id> --content '{"type":"typing","active":true}'`
    },
    {
      argv: [
        'project',
        'space',
        'profile',
        'share',
        spaceId,
        '--sender-id',
        userId
      ],
      command: `project space profile share ${spaceId}`,
      detail: `Photon's Spaces API no longer shares a line's profile. Send it as a Message instead: ${CLI_NAME} project message create --space-id <space-id> --sender-id <agent-user-id> --content '{"type":"profile"}'`
    }
  ])(
    '$command says it was removed and how to do the same, with no request',
    async ({ argv, command, detail }) => {
      const result = await run([...argv, '--json'], {})

      expect(result.exitCodes).toEqual([2])
      expect(JSON.parse(result.stdout)).toEqual({
        error: {
          code: 'COMMAND_REMOVED',
          detail,
          docsUrl: 'https://photon.codes/docs/cli/output#errors',
          message: `"${CLI_NAME} ${command}" was removed.`,
          retryable: false
        }
      })
      expect(result.requests).toEqual([])
    }
  )
})
