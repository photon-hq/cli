import type { QueryMessageMetricsOutput } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type { ProjectScope } from '../src/project/service.ts'
import type { Declared } from './golden/support.ts'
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

const result = {
  columns: [
    { name: 'platform', type: 'LowCardinality(String)' },
    { name: 'messages', type: 'UInt64' }
  ],
  rows: [['imessage', '42']],
  statistics: { bytesRead: 2048, elapsedSeconds: 0.004, rowsRead: 42 }
} satisfies Declared<QueryMessageMetricsOutput>

const project = () => {
  const queryMessageMetrics = vi.fn<ProjectScope['queryMessageMetrics']>(() =>
    Promise.resolve(result)
  )
  return { queryMessageMetrics, scope: asProjectScope({ queryMessageMetrics }) }
}

const query = (...args: string[]) => [
  'project',
  'metrics',
  'query',
  '--sql',
  SQL,
  ...args,
  '--project',
  PROJECT_ID
]

describe('project metrics query', () => {
  test('runs off a terminal without --yes, since it only reads, and sends each --param', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const json = await cliInvoker(
      configDirectory,
      mocks.scope
    )(query('--param', 'platform=imessage', '--param', 'note=a=b'))

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(result)
    expect(mocks.queryMessageMetrics).toHaveBeenCalledWith(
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

    expect(mocks.queryMessageMetrics).toHaveBeenCalledWith(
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
      expect(mocks.queryMessageMetrics).not.toHaveBeenCalled()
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
    const [[request]] = mocks.queryMessageMetrics.mock.calls as unknown as [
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
    expect(mocks.queryMessageMetrics).not.toHaveBeenCalled()
  })
})
