import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { API_TOKEN_VARIABLE } from '../src/auth/constants.ts'
import { runCli } from '../src/main.ts'
import { photonKey } from './key-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// The public event type catalog: Photon serves it to anyone, so its two
// commands run signed out, in no organization or project, and send no
// sign-in even when there is one.

const BASE_URL = 'https://api.event-types.test'
const PROJECT_KEY = photonKey('sk', '01h455vb4pex5vsknk084sn02q_event-types')

const catalog = {
  apiVersion: '2026-07-01',
  eventTypes: [
    {
      audience: 'agent',
      description: 'A message was received.',
      futureField: 'from-a-newer-api',
      type: 'message.received'
    },
    {
      audience: 'infrastructure',
      description: 'Sending paused on a platform.',
      type: 'platform.sending.paused'
    }
  ]
}

const schema = {
  $id: 'https://schemas.example.test/events/2026-07-01/message.received.json',
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'message.received',
  type: 'object'
}

interface Exchange {
  readonly authorization: string | null
  readonly route: string
}

const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true }))
  )
})

const emptyConfig = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'photon-event-types-'))
  directories.push(directory)
  return directory
}

// Runs the CLI against a fake API that answers each route with its response.
const run = async (
  args: readonly string[],
  answers: Readonly<Record<string, () => Response>>,
  {
    configDirectory,
    env = {}
  }: { configDirectory: string; env?: Record<string, string> }
) => {
  const exchanges: Exchange[] = []
  const stdout = collector()
  const stderr = collector()
  const exitCodes: number[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    const route = `${request.method} ${url.pathname}${url.search}`
    exchanges.push({
      authorization: request.headers.get('authorization'),
      route
    })
    const answer = answers[route]
    return Promise.resolve(
      answer === undefined
        ? Response.json({ code: 'NOT_FOUND' }, { status: 404 })
        : answer()
    )
  }
  await runCli([...args], {
    baseUrl: BASE_URL,
    configDirectory,
    deviceScope: unusedDeviceScope(),
    env,
    fetch,
    now: () => TEST_NOW,
    platform: 'linux',
    setExitCode: (exitCode) => exitCodes.push(exitCode),
    stderr,
    stdout
  })
  return {
    exchanges,
    exitCodes,
    stderr: stderr.value(),
    stdout: stdout.value()
  }
}

const TABLE_HEADER = /TYPE\s+AUDIENCE\s+DESCRIPTION/u
const RECEIVED_ROW = /message\.received\s+agent\s+A message was received\./u
const PAUSED_ROW = /platform\.sending\.paused\s+infrastructure/u
const SIGN_IN_WORDS = /sign|login|log in/iu

const LIST = 'GET /v1/event-types'
const SCHEMA = 'GET /v1/event-types/message.received/schema'
const CATALOG_ANSWERS = {
  [LIST]: () => Response.json(catalog),
  [SCHEMA]: () =>
    new Response(JSON.stringify(schema), {
      headers: { 'content-type': 'application/schema+json' }
    })
}

describe('event-type list and schema', () => {
  test('run signed out, with no project, and print the responses unchanged with --json', async () => {
    const configDirectory = await emptyConfig()

    const listed = await run(
      ['event-type', 'list', '--json'],
      CATALOG_ANSWERS,
      {
        configDirectory
      }
    )
    const described = await run(
      ['event-type', 'schema', '--event-type', 'message.received', '--json'],
      CATALOG_ANSWERS,
      { configDirectory }
    )

    expect(listed.exitCodes).toEqual([])
    expect(JSON.parse(listed.stdout)).toEqual(catalog)
    expect(described.exitCodes).toEqual([])
    expect(JSON.parse(described.stdout)).toEqual(schema)
    expect([...listed.exchanges, ...described.exchanges]).toEqual([
      { authorization: null, route: LIST },
      { authorization: null, route: SCHEMA }
    ])
    expect(listed.stderr + described.stderr).toBe('')
    expect(await readdir(configDirectory)).toEqual([])
  })

  test('send no sign-in when there is one, stored or in the environment', async () => {
    const signedIn = await createAuthenticatedConfig('user_ada', BASE_URL)

    const stored = await run(
      ['event-type', 'list', '--api-version', '2026-07-01', '--json'],
      { [`${LIST}?apiVersion=2026-07-01`]: CATALOG_ANSWERS[LIST] },
      { configDirectory: signedIn.configDirectory }
    )
    const environment = await run(
      ['event-type', 'schema', '--event-type', 'message.received', '--json'],
      CATALOG_ANSWERS,
      {
        configDirectory: await emptyConfig(),
        env: { [API_TOKEN_VARIABLE]: PROJECT_KEY }
      }
    )

    expect(stored.exitCodes).toEqual([])
    expect(environment.exitCodes).toEqual([])
    expect([...stored.exchanges, ...environment.exchanges]).toEqual([
      { authorization: null, route: `${LIST}?apiVersion=2026-07-01` },
      { authorization: null, route: SCHEMA }
    ])
    expect(environment.stdout + environment.stderr).not.toContain(PROJECT_KEY)
  })

  test('list shows each type, audience and description in text', async () => {
    const result = await run(
      ['event-type', 'list', '--no-color'],
      CATALOG_ANSWERS,
      {
        configDirectory: await emptyConfig()
      }
    )

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toMatch(TABLE_HEADER)
    expect(result.stdout).toMatch(RECEIVED_ROW)
    expect(result.stdout).toMatch(PAUSED_ROW)
  })

  test("signed out, Photon's refusal says what it refused and nothing about signing in", async () => {
    const result = await run(
      ['event-type', 'schema', '--event-type', 'message.nope', '--json'],
      {
        'GET /v1/event-types/message.nope/schema': () =>
          Response.json(
            {
              code: 'EVENT_TYPE_NOT_FOUND',
              detail: 'eventType is not available in the selected API version',
              status: 404,
              title: 'Event Type Not Found',
              type: 'https://photon.codes/docs/problems/event-type-not-found'
            },
            {
              headers: { 'content-type': 'application/problem+json' },
              status: 404
            }
          )
      },
      { configDirectory: await emptyConfig() }
    )

    expect(result.exitCodes).toEqual([1])
    const { error } = JSON.parse(result.stdout) as {
      error: Record<string, unknown>
    }
    expect(error).toMatchObject({ code: 'EVENT_TYPE_NOT_FOUND' })
    expect(JSON.stringify(error)).not.toMatch(SIGN_IN_WORDS)
  })
})
