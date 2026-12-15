import { describe, expect, test, vi } from 'vitest'
import type { QueryEventsOutput } from '#sdk-operations'
import { CLI_NAME } from '../src/meta.ts'
import type { ProjectScope } from '../src/project/service.ts'
import {
  type Declared,
  type FakeRoute,
  startFakeApi
} from './golden/support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const SQL =
  'SELECT platform, count() AS messages FROM message_events WHERE platform = {platform:String} GROUP BY platform'

const HEADER = /platform\s+messages\n/u
const ROW = /imessage\s+42\n/u
const EVENTS_LINE = /^\s+events\s+Query the project's/mu
const METRICS_LINE = /^\s+metrics\s/mu

const result = {
  columns: [
    { name: 'platform', type: 'LowCardinality(String)' },
    { name: 'messages', type: 'UInt64' }
  ],
  rows: [['imessage', '42']],
  statistics: { bytesRead: 2048, elapsedSeconds: 0.004, rowsRead: 42 }
} satisfies Declared<QueryEventsOutput>

const project = () => {
  const queryEvents = vi.fn<ProjectScope['queryEvents']>(() =>
    Promise.resolve(result)
  )
  return { queryEvents, scope: asProjectScope({ queryEvents }) }
}

const query = (...args: string[]) => [
  'project',
  'events',
  'query',
  '--sql',
  SQL,
  ...args,
  '--project',
  PROJECT_ID
]

describe('project events query', () => {
  test('runs off a terminal without --yes, since it only reads, and sends each --param', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const json = await cliInvoker(
      configDirectory,
      mocks.scope
    )(query('--param', 'platform=imessage', '--param', 'note=a=b'))

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(result)
    expect(mocks.queryEvents).toHaveBeenCalledWith(
      {
        body: { parameters: { note: 'a=b', platform: 'imessage' }, sql: SQL },
        path: { projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('sends no parameters when it gets no --param', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    await cliInvoker(configDirectory, mocks.scope)(query())

    expect(mocks.queryEvents).toHaveBeenCalledWith(
      { body: { sql: SQL }, path: { projectId: PROJECT_ID } },
      undefined
    )
  })

  test('prints the rows as a table, with what the query read', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const text = await terminalInvoker(
      configDirectory,
      mocks.scope
    )(query('--param', 'platform=imessage'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toMatch(HEADER)
    expect(text.stdout).toMatch(ROW)
    expect(text.stdout).toContain('Read 42 rows (2048 bytes) in 0.004 seconds.')
  })

  test.each([
    ['without =', 'platform', 'platform'],
    ['with a name that starts with a digit', '1platform=imessage', '1platform'],
    ['with an empty name', '=imessage', '=imessage']
  ])(
    'rejects a --param %s before it calls Photon',
    async (_case, param, shown) => {
      const { configDirectory } = await createAuthenticatedConfig()
      const mocks = project()

      const json = await cliInvoker(
        configDirectory,
        mocks.scope
      )(query('--param', param))

      expect(json.exitCodes).toEqual([2])
      expect(JSON.parse(json.stdout)).toMatchObject({
        error: {
          code: 'ARGUMENT_VALIDATION',
          detail: expect.stringContaining(`: ${shown}`)
        }
      })
      expect(mocks.queryEvents).not.toHaveBeenCalled()
    }
  )

  test('sends a parameter named like an Object property as its own field', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const json = await cliInvoker(
      configDirectory,
      mocks.scope
    )(query('--param', 'constructor=a', '--param', '__proto__=b'))

    expect(json.exitCodes).toEqual([])
    const [[request]] = mocks.queryEvents.mock.calls as unknown as [
      [{ body: { parameters: Record<string, string> } }]
    ]
    expect(JSON.stringify(request.body.parameters)).toBe(
      '{"constructor":"a","__proto__":"b"}'
    )
  })

  test('rejects a parameter given twice', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const json = await cliInvoker(
      configDirectory,
      mocks.scope
    )(query('--param', 'platform=imessage', '--param', 'platform=sms'))

    expect(json.exitCodes).toEqual([2])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: '--param gives platform twice.'
      }
    })
    expect(mocks.queryEvents).not.toHaveBeenCalled()
  })
})

const runAgainst = async (routes: FakeRoute[], args: readonly string[]) => {
  const api = await startFakeApi(routes)
  try {
    return { ...(await api.run(args)), requests: api.requests }
  } finally {
    await api.close()
  }
}

describe('project metrics, the old name of project events', () => {
  test('query points to project events query and sends nothing', async () => {
    const run = await runAgainst(
      [],
      [
        'project',
        'metrics',
        'query',
        '--sql',
        SQL,
        '--param',
        'platform=imessage',
        '--project',
        PROJECT_ID,
        '--json'
      ]
    )

    expect(run.exitCodes).toEqual([2])
    expect(JSON.parse(run.stdout)).toEqual({
      error: {
        code: 'COMMAND_MOVED',
        docsUrl: 'https://photon.codes/docs/cli/output#errors',
        message: `"${CLI_NAME} project metrics" moved to "${CLI_NAME} project events".`,
        next: [
          {
            description: 'Use the new command',
            run: `${CLI_NAME} project events query --project ${PROJECT_ID} --json`
          }
        ],
        retryable: false
      }
    })
    expect(run.requests).toEqual([])
  })

  test('schema points to project events schema in text', async () => {
    const run = await runAgainst(
      [],
      ['project', 'metrics', 'schema', '--project', PROJECT_ID]
    )

    expect(run.exitCodes).toEqual([2])
    expect(run.stderr).toContain(
      `Error: "${CLI_NAME} project metrics" moved to "${CLI_NAME} project events". (COMMAND_MOVED)\n`
    )
    expect(run.stderr).toContain(
      `Next: Use the new command: ${CLI_NAME} project events schema --project ${PROJECT_ID}\n`
    )
    expect(run.requests).toEqual([])
  })

  test('is left out of help, which lists project events', async () => {
    const help = await runAgainst([], ['project', '--help'])

    expect(help.stdout).toMatch(EVENTS_LINE)
    expect(help.stdout).not.toMatch(METRICS_LINE)
  })

  test('backfill view says it was removed, with no replacement', async () => {
    const run = await runAgainst(
      [],
      [
        'project',
        'metrics',
        'backfill',
        'view',
        '--project',
        PROJECT_ID,
        '--json'
      ]
    )

    expect(run.exitCodes).toEqual([2])
    expect(JSON.parse(run.stdout)).toEqual({
      error: {
        code: 'COMMAND_REMOVED',
        detail:
          'The Events API has no backfill status, so this command has no replacement.',
        docsUrl: 'https://photon.codes/docs/cli/output#errors',
        message: `"${CLI_NAME} project metrics backfill view" was removed.`,
        retryable: false
      }
    })
    expect(run.requests).toEqual([])
  })
})
