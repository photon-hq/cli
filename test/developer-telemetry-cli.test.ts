import { ApiError, TransportError } from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type {
  GetDeveloperTraceOutput,
  ListDeveloperOtelLogsOutput,
  ListDeveloperTracesOutput,
  QueryDeveloperOtelOutput
} from '#sdk-operations'
import { API_ORIGIN } from '../src/auth/constants.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { ProjectFolderRepository } from '../src/project/folder-repository.ts'
import type { TelemetryScope } from '../src/project/telemetry-service.ts'
import type { Declared } from './golden/support.ts'
import { printed } from './help-support.ts'
import {
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  terminalInvoker,
  unusedDeviceScope
} from './project-test-support.ts'

const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const traceId = '0123456789abcdef0123456789abcdef'
const spanId = '0123456789abcdef'
const from = '2026-08-24T01:02:03.004Z'
const to = '2026-08-24T02:03:04.005Z'
const offsetTo = '2026-08-24T10:03:04.005+08:00'
const startNano = String(BigInt(Date.parse(from)) * 1_000_000n)
const SQL =
  'SELECT trace_id, status_message FROM otel_traces WHERE route = {route:String}'
const SQL_COMMAND = /^\s+sql\b/mu
const QUERY_HEADER = /trace_id\s+status_message\n/u
const QUERY_ROW = /0123456789abcdef0123456789abcdef\s+—\n/u

const log = {
  attributes: [],
  body: 'request completed',
  eventName: '',
  resource: { attributes: [] },
  scope: { attributes: [], name: 'logger' },
  serviceName: 'calls-api',
  severityNumber: 9,
  severityText: 'INFO',
  spanId,
  timestamp: from,
  traceFlags: 1,
  traceId
} satisfies Declared<NonNullable<ListDeveloperOtelLogsOutput>['logs'][number]>

const rootSpan = {
  attributes: [],
  endTimeUnixNano: String(BigInt(startNano) + 5_000_000n),
  events: [],
  kind: 2,
  links: [],
  name: 'GET /v1/calls',
  spanId,
  startTimeUnixNano: startNano,
  status: { code: 1 },
  traceId
} satisfies Declared<
  NonNullable<GetDeveloperTraceOutput>['resourceSpans'][number]['scopeSpans'][number]['spans'][number]
>

const trace = {
  resourceSpans: [
    {
      resource: {
        attributes: [
          { key: 'service.name', value: { stringValue: 'calls-api' } }
        ]
      },
      scopeSpans: [
        {
          scope: { attributes: [], name: 'router' },
          spans: [rootSpan]
        }
      ]
    }
  ]
} satisfies Declared<GetDeveloperTraceOutput>

const queryResult = {
  columns: [
    { name: 'trace_id', type: 'String' },
    { name: 'status_message', type: 'Nullable(String)' }
  ],
  rows: [[traceId, null]],
  statistics: { bytesRead: 128, elapsedSeconds: 0.01, rowsRead: 1 }
} satisfies Declared<QueryDeveloperOtelOutput>

const query = (...args: string[]) => [
  'project',
  'telemetry',
  'query',
  '--sql',
  SQL,
  ...args,
  '--project',
  projectId
]

const telemetryScope = (
  overrides: Partial<TelemetryScope> = {}
): TelemetryScope => ({
  getDeveloperTrace: vi.fn(() => Promise.resolve(trace)),
  listDeveloperOtelLogs: vi.fn(() =>
    Promise.resolve({
      logs: [log]
    } satisfies Declared<ListDeveloperOtelLogsOutput>)
  ),
  listDeveloperTraces: vi.fn(() =>
    Promise.resolve({
      traces: [{ rootSpan, traceId }]
    } satisfies Declared<ListDeveloperTracesOutput>)
  ),
  queryDeveloperOtel: vi.fn(() => Promise.resolve(queryResult)),
  ...overrides
})

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('project telemetry CLI', () => {
  test('discovers every command, with SQL in --sql and --param', async () => {
    const telemetryHelp = await printed(['project', 'telemetry', '--help'])
    expect(telemetryHelp).toContain('log')
    expect(telemetryHelp).toContain('query')
    expect(telemetryHelp).toContain('trace')
    expect(telemetryHelp).not.toMatch(SQL_COMMAND)

    const traceHelp = await printed(['project', 'telemetry', 'trace', '--help'])
    expect(traceHelp).toContain('list')
    expect(traceHelp).toContain('view')

    const traceListHelp = await printed([
      'project',
      'telemetry',
      'trace',
      'list',
      '--help'
    ])
    expect(traceListHelp).toContain('--type')
    expect(traceListHelp).toContain('request')
    expect(traceListHelp).toContain('delivery')
    expect(traceListHelp).not.toContain('--error-code')

    const queryHelp = await printed(['project', 'telemetry', 'query', '--help'])
    expect(queryHelp).toContain('--sql')
    expect(queryHelp).toContain('--param')
    expect(queryHelp).toContain('otel_traces')
    expect(queryHelp).not.toContain('--query-file')
  })

  test('points the old project telemetry sql to project telemetry query', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { env: {}, telemetryScope: scope }
    )

    const run = await invoke([
      'project',
      'telemetry',
      'sql',
      '--query-file',
      'query.sql',
      '--project',
      projectId
    ])

    expect(run.exitCodes).toEqual([2])
    expect(JSON.parse(run.stdout)).toMatchObject({
      error: {
        code: 'COMMAND_MOVED',
        detail:
          "--query-file's request body is flags now: pass its sql with --sql and each of its parameters with --param name=value.",
        message: `"${CLI_NAME} project telemetry sql" moved to "${CLI_NAME} project telemetry query".`,
        next: [
          {
            description: 'Use the new command',
            run: `${CLI_NAME} project telemetry query --project ${projectId} --json`
          }
        ]
      }
    })
    expect(scope.queryDeveloperOtel).not.toHaveBeenCalled()
    await authenticated.remove()
  })

  test('normalizes timestamps before querying the saved active project', async () => {
    const authenticated = await createAuthenticatedConfig()
    // cliInvoker runs in the config directory, so its folder file selects the
    // project.
    await new ProjectFolderRepository({
      apiOrigin: API_ORIGIN,
      cwd: authenticated.configDirectory
    }).save({ organizationId: 'pho_org_00000000000000000000000001', projectId })
    const scope = telemetryScope()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { env: {}, telemetryScope: scope }
    )

    const result = await invoke([
      'project',
      'telemetry',
      'log',
      'list',
      '--from',
      from,
      '--to',
      offsetTo
    ])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual({ logs: [log] })
    expect(scope.listDeveloperOtelLogs).toHaveBeenCalledWith(
      {
        path: { projectId },
        query: { from, pageSize: 30, to }
      },
      undefined
    )
  })

  test('rejects a missing project or invalid list input before telemetry calls', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { env: {}, telemetryScope: scope }
    )

    const missingProject = await invoke([
      'project',
      'telemetry',
      'log',
      'list',
      '--from',
      from,
      '--to',
      to
    ])
    expect(missingProject.exitCodes).toEqual([2])
    expect(JSON.parse(missingProject.stdout)).toMatchObject({
      error: { code: 'PROJECT_NOT_SELECTED' }
    })

    const invalidInput = await invoke([
      'project',
      'telemetry',
      'log',
      'list',
      '--from',
      from,
      '--to',
      to,
      '--trace-id',
      traceId.toUpperCase(),
      '--project',
      projectId
    ])
    expect(invalidInput.exitCodes).toEqual([2])
    expect(JSON.parse(invalidInput.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })

    const invalidTraceType = await invoke([
      'project',
      'telemetry',
      'trace',
      'list',
      '--from',
      from,
      '--to',
      to,
      '--type',
      'other',
      '--project',
      projectId
    ])
    expect(invalidTraceType.exitCodes).toEqual([2])
    expect(JSON.parse(invalidTraceType.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(scope.listDeveloperOtelLogs).not.toHaveBeenCalled()
    expect(scope.listDeveloperTraces).not.toHaveBeenCalled()
  })

  test('continues a trace list from --page-token and ends with the next page command', async () => {
    const authenticated = await createAuthenticatedConfig()
    const listDeveloperTraces = vi.fn(() =>
      Promise.resolve({
        nextPageToken: 'page_3',
        traces: [{ rootSpan, traceId }]
      } satisfies Declared<ListDeveloperTracesOutput>)
    )
    const scope = telemetryScope({ listDeveloperTraces })
    const list = async (output: string[]) => {
      const stdout = collector()
      const stderr = collector()
      const exitCodes: number[] = []
      await runCli(
        [
          'project',
          'telemetry',
          'trace',
          'list',
          '--from',
          from,
          '--to',
          to,
          '--limit',
          '1',
          '--page-token',
          'page_2',
          '--project',
          projectId,
          ...output
        ],
        {
          configDirectory: authenticated.configDirectory,
          deviceScope: unusedDeviceScope(),
          now: () => TEST_NOW,
          platform: 'linux',
          projectScope: asProjectScope({}),
          setExitCode: (exitCode) => exitCodes.push(exitCode),
          stderr,
          stdout,
          telemetryScope: scope
        }
      )
      return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
    }

    const text = await list([])
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain(traceId)
    expect(text.stdout).not.toContain('More results')
    expect(text.stderr).toBe(
      `More results: ${CLI_NAME} project telemetry trace list --from ${from} --to ${to} --limit 1 --project ${projectId} --page-token page_3\n`
    )
    expect(listDeveloperTraces).toHaveBeenCalledWith(
      {
        path: { projectId },
        query: { from, pageSize: 1, pageToken: 'page_2', to }
      },
      undefined
    )

    const json = await list(['--json'])
    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual({
      nextPageToken: 'page_3',
      traces: [{ rootSpan, traceId }]
    })
  })

  test('reports a page token the API refuses without a next page command', async () => {
    const authenticated = await createAuthenticatedConfig()
    const invalidPageToken = new ApiError('invalid page token', {
      body: {
        code: 'INVALID_PAGE_TOKEN',
        detail: 'The page token is invalid or belongs to a different query.'
      },
      headers: new Headers(),
      operationId: 'listDeveloperTraces',
      requestId: 'request_invalid_page_token',
      status: 400
    })
    const scope = telemetryScope({
      listDeveloperTraces: vi.fn(() => Promise.reject(invalidPageToken))
    })
    const stderr = collector()
    const stdout = collector()
    const exitCodes: number[] = []

    await runCli(
      [
        'project',
        'telemetry',
        'trace',
        'list',
        '--from',
        from,
        '--to',
        to,
        '--page-token',
        'page_from_another_query',
        '--project',
        projectId,
        '--json'
      ],
      {
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        projectScope: asProjectScope({}),
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout,
        telemetryScope: scope
      }
    )

    expect(exitCodes).toEqual([1])
    expect(JSON.parse(stdout.value())).toMatchObject({
      error: {
        code: 'INVALID_PAGE_TOKEN',
        problem: { status: 400 },
        requestId: 'request_invalid_page_token'
      }
    })
    expect(stderr.value()).toBe('')
    expect(scope.listDeveloperTraces).toHaveBeenCalledWith(
      {
        path: { projectId },
        query: { from, pageSize: 30, pageToken: 'page_from_another_query', to }
      },
      undefined
    )
  })

  test('rejects --offset and a --limit above 1000 before telemetry calls', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { env: {}, telemetryScope: scope }
    )
    const logList = [
      'project',
      'telemetry',
      'log',
      'list',
      '--from',
      from,
      '--to',
      to,
      '--project',
      projectId
    ]

    const offset = await invoke([...logList, '--offset', '20'])
    expect(offset.exitCodes).toEqual([2])
    expect(JSON.parse(offset.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })

    const limit = await invoke([...logList, '--limit', '1001'])
    expect(limit.exitCodes).toEqual([2])
    expect(JSON.parse(limit.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: 'Limit cannot exceed 1000.'
      }
    })
    expect(scope.listDeveloperOtelLogs).not.toHaveBeenCalled()
  })

  test('sends --sql and each --param, and prints the API response with --json', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { telemetryScope: scope }
    )

    const result = await invoke(
      query('--param', 'route=/v1/calls', '--param', 'note=a=b')
    )

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(queryResult)
    expect(scope.queryDeveloperOtel).toHaveBeenCalledWith(
      {
        body: { parameters: { note: 'a=b', route: '/v1/calls' }, sql: SQL },
        path: { projectId }
      },
      undefined
    )
  })

  test('sends no parameters when it gets no --param', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()

    await cliInvoker(authenticated.configDirectory, asProjectScope({}), {
      telemetryScope: scope
    })(query())

    expect(scope.queryDeveloperOtel).toHaveBeenCalledWith(
      { body: { sql: SQL }, path: { projectId } },
      undefined
    )
  })

  test('prints the rows as a table, NULL as a dash, with what the query read', async () => {
    const authenticated = await createAuthenticatedConfig()

    const text = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { telemetryScope: telemetryScope() }
    )(query('--param', 'route=/v1/calls'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toMatch(QUERY_HEADER)
    expect(text.stdout).toMatch(QUERY_ROW)
    expect(text.stdout).toContain('Read 1 rows (128 bytes) in 0.01 seconds.')
  })

  test.each([
    ['without =', 'route', 'route'],
    ['with a name that starts with a digit', '1route=/v1/calls', '1route'],
    ['with an empty name', '=/v1/calls', '=/v1/calls']
  ])(
    'rejects a --param %s before it calls Photon',
    async (_case, param, shown) => {
      const authenticated = await createAuthenticatedConfig()
      const scope = telemetryScope()

      const json = await cliInvoker(
        authenticated.configDirectory,
        asProjectScope({}),
        { telemetryScope: scope }
      )(query('--param', param))

      expect(json.exitCodes).toEqual([2])
      expect(JSON.parse(json.stdout)).toMatchObject({
        error: {
          code: 'ARGUMENT_VALIDATION',
          detail: expect.stringContaining(`: ${shown}`)
        }
      })
      expect(scope.queryDeveloperOtel).not.toHaveBeenCalled()
    }
  )

  test('rejects a parameter given twice', async () => {
    const authenticated = await createAuthenticatedConfig()
    const scope = telemetryScope()

    const json = await cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { telemetryScope: scope }
    )(query('--param', 'route=/v1/calls', '--param', 'route=/v1/spaces'))

    expect(json.exitCodes).toEqual([2])
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: '--param gives route twice.'
      }
    })
    expect(scope.queryDeveloperOtel).not.toHaveBeenCalled()
  })

  test('renders human logs and complete trace details', async () => {
    const authenticated = await createAuthenticatedConfig()
    const stdout = collector()
    const stderr = collector()
    const options = {
      configDirectory: authenticated.configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux' as const,
      projectScope: asProjectScope({}),
      stderr,
      stdout,
      telemetryScope: telemetryScope()
    }

    await runCli(
      [
        'project',
        'telemetry',
        'log',
        'list',
        '--from',
        from,
        '--to',
        to,
        '--project',
        projectId,
        '--no-color'
      ],
      options
    )
    expect(stdout.value()).toContain('SEVERITY')
    expect(stdout.value()).toContain('request completed')

    await runCli(
      [
        'project',
        'telemetry',
        'trace',
        'view',
        traceId,
        '--project',
        projectId,
        '--no-color'
      ],
      options
    )
    expect(stdout.value()).toContain('Telemetry trace')
    expect(stdout.value()).toContain('GET /v1/calls')
    expect(stderr.value()).toBe('')
  })

  test('preserves API problems and interrupted exit behavior', async () => {
    const authenticated = await createAuthenticatedConfig()
    const notFound = new ApiError('trace not found', {
      body: { code: 'DEVELOPER_TRACE_NOT_FOUND' },
      headers: new Headers(),
      operationId: 'getDeveloperTrace',
      requestId: 'request_trace_missing',
      status: 404
    })
    const failedInvoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        telemetryScope: telemetryScope({
          getDeveloperTrace: vi.fn(() => Promise.reject(notFound))
        })
      }
    )
    const failed = await failedInvoke([
      'project',
      'telemetry',
      'trace',
      'view',
      traceId,
      '--project',
      projectId
    ])
    expect(failed.exitCodes).toEqual([1])
    expect(JSON.parse(failed.stdout)).toMatchObject({
      error: {
        code: 'DEVELOPER_TRACE_NOT_FOUND',
        requestId: 'request_trace_missing'
      }
    })

    const controller = new AbortController()
    controller.abort()
    const interruptedInvoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        signal: controller.signal,
        telemetryScope: telemetryScope({
          getDeveloperTrace: vi.fn(() =>
            Promise.reject(new TransportError('interrupted'))
          )
        })
      }
    )
    const interrupted = await interruptedInvoke([
      'project',
      'telemetry',
      'trace',
      'view',
      traceId,
      '--project',
      projectId
    ])
    expect(interrupted.exitCodes).toEqual([130])
    expect(JSON.parse(interrupted.stdout)).toMatchObject({
      error: { code: 'COMMAND_INTERRUPTED' }
    })
  })
})
