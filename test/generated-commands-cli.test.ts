import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { SDK_API_VERSION } from '#sdk-version'
import { commandMetadata } from '../scripts/export-docs.ts'
import { generatedArgs } from '../src/commands/generated-command.ts'
import { productionTestOf, runs } from '../src/commands/production-test.ts'
import { photonCommands } from '../src/commands/registry.ts'
import { rerunCommand } from '../src/core/presenter.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import { getSpace } from './generated/get-space.gen.ts'
import { listSpaces } from './generated/list-spaces.gen.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'

// The commands generated from the pinned contract for listSpaces and getSpace
// (test/generated/, written by test/command-generator.test.ts) stand in for
// the committed generated commands, so these tests run them the way the CLI
// runs every generated command: through the registry, runCli and the SDK,
// against a local API.
vi.mock(
  '../src/commands/generated/index.gen.ts',
  async () => await import('./generated/index.gen.ts')
)

const timestamp = '2026-07-31T18:00:00.000Z'
const projectId = 'pho_prj_00000000000000000000000001'
const organizationId = 'pho_org_00000000000000000000000001'
const credit = { balanceCents: 1250, currency: 'USD' }
const servers: ReturnType<typeof createServer>[] = []
const SPACES = /\s+/u

// A line of text output with its runs of spaces as one space each.
const words = (line: string) => line.trim().split(SPACES).join(' ')

const spaceId = (index: number) =>
  `pho_spc_01h455vb4pex5vsknk084s${index.toString().padStart(4, '0')}`

// A WhatsApp Space, as the contract's example shows one.
const space = (index: number) => ({
  avatar: null,
  background: null,
  createdAt: timestamp,
  details: {},
  id: spaceId(index),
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
})

const writeJson = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, {
    'content-type':
      status < 400 ? 'application/json' : 'application/problem+json'
  })
  response.end(JSON.stringify(body))
}

const notFound = {
  code: 'NOT_FOUND',
  detail: 'No Space has that ID in this project.',
  status: 404,
  title: 'Not Found',
  type: 'https://docs.photon.codes/errors/not-found'
}

const retired = {
  code: 'RETIRED_API_VERSION',
  detail: 'Photon-Version 2026-07-01 was retired on 2026-11-01.',
  reason: 'API_VERSION_RETIRED',
  remediation: {
    action:
      'Update the CLI to a version that sends a supported Photon-Version.',
    documentation: 'https://docs.photon.codes/api/versions'
  },
  status: 410,
  supportedVersions: ['2030-02-01', '2030-03-01'],
  title: 'Retired API Version',
  type: 'https://docs.photon.codes/errors/retired-api-version'
}

interface FakeApi {
  readonly requests: URL[]
  readonly run: (
    args: string[]
  ) => Promise<{ exitCodes: number[]; stderr: string; stdout: string }>
}

// A local API with `total` Spaces, paged by pageToken and pageSize. An
// `answer` makes every request fail with that problem instead.
const fakeApi = async (
  total: number,
  answer?: { body: unknown; status: number }
): Promise<FakeApi> => {
  const requests: URL[] = []
  let origin = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    requests.push(url)
    if (answer !== undefined) {
      writeJson(response, answer.body, answer.status)
      return
    }
    if (url.pathname === `/v1/organizations/${organizationId}/billing/credit`) {
      writeJson(response, credit)
      return
    }
    if (url.pathname === `/v1/projects/${projectId}/spaces/${spaceId(99)}`) {
      writeJson(response, [space(99)])
      return
    }
    const spaces = `/v1/projects/${projectId}/spaces`
    if (url.pathname === spaces) {
      const size = Number(url.searchParams.get('pageSize') ?? '20')
      const start = Number(url.searchParams.get('pageToken') ?? '0')
      const end = Math.min(start + size, total)
      writeJson(response, {
        items: Array.from({ length: end - start }, (_, offset) =>
          space(start + offset)
        ),
        ...(end < total ? { nextPageToken: end.toString() } : {})
      })
      return
    }
    const index = Array.from({ length: total }, (_, item) => item).find(
      (item) => url.pathname === `${spaces}/${spaceId(item)}`
    )
    if (index !== undefined) {
      writeJson(response, space(index))
      return
    }
    writeJson(response, notFound, 404)
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  return {
    requests,
    run: async (args) => {
      const stderr = collector()
      const stdout = collector()
      const exitCodes: number[] = []
      await runCli(args, {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
    }
  }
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
})

const LIST = ['project', 'space', 'list', '--project', projectId]
const VIEW = ['project', 'space', 'view', '--project', projectId]

describe('a generated list', () => {
  test('prints the API response unchanged with --json, and pages with --limit and --page-token', async () => {
    const api = await fakeApi(5)

    const first = await api.run([...LIST, '--limit', '2', '--json'])
    expect(first).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify({ items: [space(0), space(1)], nextPageToken: '2' })}\n`
    })
    const rest = await api.run([...LIST, '--page-token', '2', '--json'])
    expect(JSON.parse(rest.stdout)).toEqual({ items: [2, 3, 4].map(space) })
    expect(
      api.requests.map((url) => [
        url.pathname,
        url.searchParams.get('pageSize'),
        url.searchParams.get('pageToken')
      ])
    ).toEqual([
      [`/v1/projects/${projectId}/spaces`, '2', null],
      [`/v1/projects/${projectId}/spaces`, '30', '2']
    ])
  })

  test('passes a flag to its query parameter', async () => {
    const api = await fakeApi(1)

    const result = await api.run([
      ...LIST,
      '--platform',
      'sms',
      '--order-by',
      'updated_at',
      '--json'
    ])
    expect(result.exitCodes).toEqual([])
    expect(
      Object.fromEntries(api.requests[0]?.searchParams ?? new URLSearchParams())
    ).toEqual({ orderBy: 'updated_at', pageSize: '30', platform: 'sms' })
  })

  test('rejects a filter ID in another format before any request', async () => {
    const api = await fakeApi(1)

    const result = await api.run([
      ...LIST,
      '--participant-id',
      spaceId(0),
      '--json'
    ])
    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(api.requests).toEqual([])
  })

  test('prints a table in text, and says how to get the rest', async () => {
    const api = await fakeApi(45)

    const result = await api.run(LIST)
    expect(result.exitCodes).toEqual([])
    const lines = result.stdout.trim().split('\n')
    expect(lines).toHaveLength(31)
    expect(words(lines[0] ?? '')).toBe(
      'CREATED AT ID KIND PLATFORM PROJECT ID UPDATED AT'
    )
    expect(lines[1]).toContain(spaceId(0))
    expect(result.stderr).toContain(
      `More results: ${CLI_NAME} project space list --project ${projectId} --page-token 30\n`
    )
  })
})

describe('a generated view', () => {
  test('takes the ID as a positional argument and prints the API response unchanged with --json', async () => {
    const api = await fakeApi(3)

    const result = await api.run([...VIEW, spaceId(2), '--json'])
    expect(result).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify(space(2))}\n`
    })
    expect(api.requests.map((url) => url.pathname)).toEqual([
      `/v1/projects/${projectId}/spaces/${spaceId(2)}`
    ])
  })

  test('prints the response as labeled fields in text', async () => {
    const api = await fakeApi(3)

    const result = await api.run([...VIEW, spaceId(2)])
    expect(result.exitCodes).toEqual([])
    expect(result.stdout.split('\n').map(words)).toEqual([
      'Get a Space',
      'Avatar —',
      'Background —',
      `Created at ${timestamp}`,
      'Details {}',
      `ID ${spaceId(2)}`,
      'Kind direct',
      'Metadata {}',
      'Name —',
      'Participant IDs pho_usr_00000000000000000000000001, pho_usr_00000000000000000000000002',
      'Platform whatsapp',
      `Project ID ${projectId}`,
      'Reads —',
      `Updated at ${timestamp}`,
      ''
    ])
  })

  test('fails as a protocol error when the response is not what the contract says', async () => {
    const api = await fakeApi(1)

    const result = await api.run([...VIEW, spaceId(99), '--json'])
    expect(result.exitCodes).toEqual([1])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'API_PROTOCOL_ERROR' }
    })
  })

  test('rejects an ID in another format before any request', async () => {
    const api = await fakeApi(1)

    const result = await api.run([
      ...VIEW,
      'pho_usr_01h455vb4pex5vsknk084s0001',
      '--json'
    ])
    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(api.requests).toEqual([])
  })

  test('maps a 404 through the error mapper, with its JSON and exit code', async () => {
    const api = await fakeApi(1)
    const args = [...VIEW, spaceId(7)]

    const json = await api.run([...args, '--json'])
    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: { code: 'NOT_FOUND', message: notFound.detail }
    })
    const text = await api.run(args)
    expect(text.exitCodes).toEqual([1])
    expect(text.stderr).toContain(notFound.detail)
  })

  test("maps a 410 RETIRED_API_VERSION with the API's reason and remediation", async () => {
    const api = await fakeApi(1, { body: retired, status: 410 })
    const args = [...VIEW, spaceId(0)]
    const message = `${retired.detail} Requested API version: ${SDK_API_VERSION} (default). Supported versions: 2030-02-01, 2030-03-01.`
    const upgrade = 'Upgrade the CLI to use a supported API version.'

    const json = await api.run([...args, '--json'])
    expect(json.exitCodes).toEqual([1])
    expect(JSON.parse(json.stdout)).toEqual({
      error: {
        code: 'RETIRED_API_VERSION',
        docsUrl: retired.type,
        message,
        next: [
          { description: upgrade },
          {
            description: retired.remediation.action,
            url: retired.remediation.documentation
          }
        ],
        problem: retired,
        retryable: false
      }
    })
    const text = await api.run(args)
    expect(text.exitCodes).toEqual([1])
    expect(text.stderr).toBe(
      [
        `Error: ${message} (RETIRED_API_VERSION)`,
        'Next:',
        `  1. ${upgrade}`,
        `  2. Update the CLI to a version that sends a supported Photon-Version: ${retired.remediation.documentation}`,
        `Docs: ${retired.type}`,
        ''
      ].join('\n')
    )
  })
})

describe('the scope of a generated command', () => {
  test('fills the organization from --org', async () => {
    const api = await fakeApi(0)

    const result = await api.run([
      'org',
      'billing',
      'credit',
      'view',
      '--org',
      organizationId,
      '--json'
    ])
    expect(result).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify(credit)}\n`
    })
    expect(api.requests.map((url) => url.pathname)).toEqual([
      `/v1/organizations/${organizationId}/billing/credit`
    ])
  })

  test('names --project when no project is given or linked', async () => {
    const api = await fakeApi(1)

    const result = await api.run(['project', 'space', 'list', '--json'])
    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'PROJECT_NOT_SELECTED',
        message: `No project is selected. Pass --project <project-id>, set PHOTON_PROJECT_ID, or run ${CLI_NAME} link --project <project-id> to save one for this folder.`
      }
    })
    expect(api.requests).toEqual([])
  })
})

describe('generated commands in help, completion, the docs reference and the production test', () => {
  test('are run by the production test', () => {
    expect(productionTestOf(listSpaces)).toEqual(runs)
    expect(productionTestOf(getSpace)).toEqual(runs)
  })

  test('are labeled beta in their group help', async () => {
    const api = await fakeApi(0)

    const result = await api.run(['project', 'space', '--help'])
    expect(result.stdout.split('\n').map(words)).toEqual(
      expect.arrayContaining([
        'list List Spaces (beta)',
        'view Get a Space (beta)'
      ])
    )
  })

  test('complete after their group', async () => {
    const api = await fakeApi(0)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)

    const result = await api.run(['complete', '--', 'project', 'space', ''])
    const printed = log.mock.calls.flat().join('\n')
    log.mockRestore()
    expect(result.exitCodes).toEqual([])
    expect(printed).toBe(
      'create\tCreate or get a Space (beta)\nlist\tList Spaces (beta)\nview\tGet a Space (beta)\n:4'
    )
  })

  test('are in the docs reference with their flags and arguments', async () => {
    const commands = await commandMetadata(photonCommands)
    const reference = (name: string) => {
      const command = commands.find(
        ({ path }) => path.join(' ') === `${CLI_NAME} ${name}`
      )
      return {
        ...command,
        options: command?.options.filter((option) => !option.global)
      }
    }
    expect(reference('project space view')).toMatchObject({
      beta: true,
      description: 'Get a Space (beta)',
      options: [
        {
          description: 'ID of a Space in this Project.',
          name: 'space-id',
          required: true,
          type: 'positional'
        }
      ]
    })
    expect(
      reference('project space list').options?.map(({ name }) => name)
    ).toEqual(
      expect.arrayContaining([
        'limit',
        'order-by',
        'page-token',
        'participant-id',
        'platform'
      ])
    )
  })
})

describe('a generated integer flag', () => {
  test('takes whole numbers only', () => {
    const { depth } = generatedArgs({
      ...listSpaces.generated,
      options: [
        {
          description: 'How deep',
          field: 'depth',
          in: 'query',
          name: 'depth',
          type: 'integer'
        }
      ]
    })
    const errorOf = (value: string): unknown => {
      try {
        // biome-ignore lint/suspicious/noUnnecessaryConditions: Biome ignores noUncheckedIndexedAccess (biomejs/biome#11277); TypeScript types this as possibly undefined.
        depth?.parse?.(value)
      } catch (error) {
        return error
      }
    }
    // biome-ignore lint/suspicious/noUnnecessaryConditions: Biome ignores noUncheckedIndexedAccess (biomejs/biome#11277); TypeScript types this as possibly undefined.
    expect(depth?.parse?.('3')).toBe(3)
    for (const value of ['1.5', '', 'three']) {
      expect(errorOf(value)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: '--depth must be an integer.',
        exitCode: 2
      })
    }
  })
})

describe('the next-page command', () => {
  test('keeps the --no- form of a negatable boolean without a default', () => {
    expect(
      rerunCommand(
        {
          args: {
            archived: { negatable: true, type: 'boolean' },
            json: { type: 'boolean' }
          },
          commandPath: ['project', 'space', 'list'],
          explicit: { archived: true, json: true },
          values: { archived: false, json: false }
        },
        { append: ['--page-token', 'T'], without: [] }
      )
    ).toBe(`${CLI_NAME} project space list --no-archived --page-token T`)
  })
})
