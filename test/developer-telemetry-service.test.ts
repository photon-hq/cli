import {
  ApiError,
  ResponseValidationError,
  TransportError
} from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type {
  GetDeveloperTraceOutput,
  ListDeveloperOtelLogsOutput,
  ListDeveloperTracesOutput,
  QueryDeveloperOtelOutput
} from '#sdk-operations'
import { AuthenticatedRequest } from '../src/auth/authenticated-request.ts'
import {
  type TelemetryScope,
  TelemetryService
} from '../src/project/telemetry-service.ts'
import type { Declared } from './golden/support.ts'

const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const traceId = '0123456789abcdef0123456789abcdef'
const from = '2026-08-24T01:02:03.004Z'
const to = '2026-08-24T02:03:04.005Z'

const telemetryScope = (
  overrides: Partial<TelemetryScope> = {}
): TelemetryScope => ({
  getDeveloperTrace: vi.fn(() =>
    Promise.resolve({
      resourceSpans: []
    } satisfies Declared<GetDeveloperTraceOutput>)
  ),
  listDeveloperOtelLogs: vi.fn(() =>
    Promise.resolve({
      logs: []
    } satisfies Declared<ListDeveloperOtelLogsOutput>)
  ),
  listDeveloperTraces: vi.fn(() =>
    Promise.resolve({
      traces: []
    } satisfies Declared<ListDeveloperTracesOutput>)
  ),
  queryDeveloperOtel: vi.fn(() =>
    Promise.resolve({
      columns: [],
      rows: [],
      statistics: { bytesRead: 0, elapsedSeconds: 0, rowsRead: 0 }
    } satisfies Declared<QueryDeveloperOtelOutput>)
  ),
  ...overrides
})

const traceSummaries = (
  start: number,
  count: number
): NonNullable<ListDeveloperTracesOutput>['traces'] =>
  Array.from({ length: count }, (_unused, index) => {
    const id = (start + index).toString(16).padStart(32, '0')
    return {
      id,
      rootSpan: {
        attributes: [],
        endTimeUnixNano: '2',
        events: [],
        kind: 2,
        links: [],
        name: 'GET /v1/calls',
        spanId: '0123456789abcdef',
        startTimeUnixNano: '1',
        status: { code: 1 },
        traceId: id
      }
    }
  })

const createRequest = (signal?: AbortSignal): AuthenticatedRequest =>
  new AuthenticatedRequest({
    ...(signal === undefined ? {} : { signal }),
    tokenManager: {
      getAccessToken: vi.fn(() => Promise.resolve('access-token')),
      refreshAfterUnauthorized: vi.fn(() => Promise.resolve('rotated-token'))
    }
  })

describe('Telemetry service', () => {
  test('refreshes a stored sign-in after a 401 and sends the request again', async () => {
    const refreshAfterUnauthorized = vi.fn(() =>
      Promise.resolve('rotated-token')
    )
    const getDeveloperTrace = vi
      .fn<TelemetryScope['getDeveloperTrace']>()
      .mockRejectedValueOnce(
        new ApiError('unauthorized', {
          body: { status: 401, title: 'Unauthorized' },
          headers: new Headers(),
          status: 401
        })
      )
      .mockResolvedValueOnce({
        resourceSpans: []
      } satisfies Declared<GetDeveloperTraceOutput>)
    const service = new TelemetryService({
      request: new AuthenticatedRequest({
        tokenManager: {
          getAccessToken: vi.fn(() => Promise.resolve('access-token')),
          refreshAfterUnauthorized
        }
      }),
      scope: telemetryScope({ getDeveloperTrace })
    })

    await expect(service.getTrace(projectId, traceId)).resolves.toEqual({
      resourceSpans: []
    })
    expect(refreshAfterUnauthorized).toHaveBeenCalledTimes(1)
    expect(getDeveloperTrace).toHaveBeenCalledTimes(2)
  })

  test('maps all five calls to generated SDK shapes and forwards abort options', async () => {
    const scope = telemetryScope()
    const controller = new AbortController()
    const options = {
      request: createRequest(controller.signal),
      scope,
      signal: controller.signal
    }
    const service = new TelemetryService(options)
    const logFilters = {
      bodyContains: 'failed',
      from,
      minimumSeverityNumber: 9,
      severityText: 'WARN',
      spanId: '0123456789abcdef',
      to,
      traceId
    }
    const traceFilters = {
      from,
      httpMethod: 'GET',
      httpStatusClass: '5xx' as const,
      httpStatusCode: 502,
      minimumDurationMs: 250,
      requestId: 'request_calls_123',
      route: '/v1/calls',
      status: 'Error' as const,
      to,
      type: 'delivery' as const
    }
    const sqlQuery = {
      parameters: { status: '500' },
      sql: 'SELECT * FROM otel_traces WHERE status = {status:String}'
    }

    await service.listLogs(projectId, logFilters, { limit: 30 })
    await service.listTraces(projectId, traceFilters, {
      limit: 10,
      pageToken: 'page_traces_2'
    })
    await service.getTrace(projectId, traceId)
    await service.query(projectId, sqlQuery)

    const requestOptions = { signal: controller.signal }
    expect(scope.listDeveloperOtelLogs).toHaveBeenCalledWith(
      { path: { projectId }, query: { ...logFilters, pageSize: 30 } },
      requestOptions
    )
    expect(scope.listDeveloperTraces).toHaveBeenCalledWith(
      {
        path: { projectId },
        query: { ...traceFilters, pageSize: 10, pageToken: 'page_traces_2' }
      },
      requestOptions
    )
    expect(scope.getDeveloperTrace).toHaveBeenCalledWith(
      { path: { projectId, traceId } },
      requestOptions
    )
    expect(scope.queryDeveloperOtel).toHaveBeenCalledWith(
      { body: sqlQuery, path: { projectId } },
      requestOptions
    )
  })

  test('follows nextPageToken in pages of up to 100 until the limit is met', async () => {
    const pages = [
      { nextPageToken: 'page_2', traces: traceSummaries(0, 100) },
      { nextPageToken: 'page_3', traces: traceSummaries(100, 50) }
    ]
    const listDeveloperTraces = vi.fn(() =>
      Promise.resolve(pages.shift() ?? { traces: [] })
    )
    const service = new TelemetryService({
      request: createRequest(),
      scope: telemetryScope({ listDeveloperTraces })
    })

    const result = await service.listTraces(
      projectId,
      { from, to },
      { limit: 150 }
    )

    expect(result.traces.map((trace) => trace.id)).toEqual(
      traceSummaries(0, 150).map((trace) => trace.id)
    )
    expect(result.nextPageToken).toBe('page_3')
    expect(listDeveloperTraces.mock.calls).toEqual([
      [{ path: { projectId }, query: { from, pageSize: 100, to } }, undefined],
      [
        {
          path: { projectId },
          query: { from, pageSize: 50, pageToken: 'page_2', to }
        },
        undefined
      ]
    ])
  })

  test('ends on the last page without a nextPageToken', async () => {
    const pages = [{ logs: [], nextPageToken: 'page_2' }, { logs: [] }]
    const listDeveloperOtelLogs = vi.fn(() =>
      Promise.resolve(pages.shift() ?? { logs: [] })
    )
    const service = new TelemetryService({
      request: createRequest(),
      scope: telemetryScope({ listDeveloperOtelLogs })
    })

    const result = await service.listLogs(
      projectId,
      { from, to },
      { limit: 30 }
    )

    expect(result).toEqual({ logs: [] })
    expect(listDeveloperOtelLogs).toHaveBeenCalledTimes(2)
  })

  test.each([
    {
      message: 'Photon returned a repeated telemetry pagination token.',
      pages: [
        { nextPageToken: 'page_2', traces: [] },
        { nextPageToken: 'page_2', traces: [] }
      ]
    },
    {
      message: 'Photon returned more telemetry records than requested.',
      pages: [{ traces: traceSummaries(0, 2) }]
    }
  ])(
    'refuses a page that breaks paging: $message',
    async ({ message, pages }) => {
      const listDeveloperTraces = vi.fn(() =>
        Promise.resolve(pages.shift() ?? { traces: [] })
      )
      const service = new TelemetryService({
        request: createRequest(),
        scope: telemetryScope({ listDeveloperTraces })
      })

      await expect(
        service.listTraces(projectId, { from, to }, { limit: 1 })
      ).rejects.toMatchObject({ code: 'TELEMETRY_PROTOCOL_ERROR', message })
    }
  )

  test('preserves Developer Trace not-found problem metadata', async () => {
    const error = new ApiError('trace not found', {
      body: {
        code: 'DEVELOPER_TRACE_NOT_FOUND',
        detail: 'No trace matched the selected project.'
      },
      headers: new Headers(),
      operationId: 'getDeveloperTrace',
      requestId: 'request_trace_missing',
      status: 404
    })
    const service = new TelemetryService({
      request: createRequest(),
      scope: telemetryScope({
        getDeveloperTrace: vi.fn(() => Promise.reject(error))
      })
    })

    await expect(service.getTrace(projectId, traceId)).rejects.toMatchObject({
      code: 'DEVELOPER_TRACE_NOT_FOUND',
      httpStatus: 404,
      message: 'No trace matched the selected project.',
      next: [],
      requestId: 'request_trace_missing'
    })
  })

  test('preserves SQL problem codes without exposing sensitive query details', async () => {
    const error = new ApiError('SQL rejected', {
      body: {
        code: 'FORBIDDEN_SQL',
        detail: 'Private SQL: SELECT secret FROM credentials'
      },
      headers: new Headers(),
      operationId: 'queryDeveloperOtel',
      requestId: 'request_sql_rejected',
      status: 400
    })
    const service = new TelemetryService({
      request: createRequest(),
      scope: telemetryScope({
        queryDeveloperOtel: vi.fn(() => Promise.reject(error))
      })
    })
    const caught = await service
      .query(projectId, { sql: 'SELECT secret FROM credentials' })
      .catch((failure: unknown) => failure)

    expect(caught).toMatchObject({
      code: 'FORBIDDEN_SQL',
      debugSafe: false,
      httpStatus: 400,
      requestId: 'request_sql_rejected'
    })
    expect((caught as { detail?: string }).detail).toBeUndefined()
    expect(String(caught)).not.toContain('SELECT secret')
  })

  test.each([
    {
      error: new ResponseValidationError('listDeveloperOtelLogs', [], {
        status: 200
      }),
      expectedCode: 'API_PROTOCOL_ERROR',
      retryable: false,
      transportCode: undefined
    },
    {
      error: new TransportError('connection interrupted', {
        operationId: 'listDeveloperOtelLogs'
      }),
      expectedCode: 'API_CONNECTION_ERROR',
      retryable: true,
      transportCode: 'TransportError'
    }
  ])(
    'normalizes SDK failures as $expectedCode',
    async ({ error, expectedCode, retryable, transportCode }) => {
      const service = new TelemetryService({
        request: createRequest(),
        scope: telemetryScope({
          listDeveloperOtelLogs: vi.fn(() => Promise.reject(error))
        })
      })

      await expect(
        service.listLogs(projectId, { from, to }, { limit: 30 })
      ).rejects.toMatchObject({
        code: expectedCode,
        retryable,
        ...(transportCode === undefined ? {} : { transportCode })
      })
    }
  )

  test('lets the shared abort path produce COMMAND_INTERRUPTED semantics', async () => {
    const controller = new AbortController()
    controller.abort()
    const service = new TelemetryService({
      request: createRequest(controller.signal),
      scope: telemetryScope({
        listDeveloperOtelLogs: vi.fn(() =>
          Promise.reject(new TransportError('interrupted'))
        )
      }),
      signal: controller.signal
    })

    await expect(
      service.listLogs(projectId, { from, to }, { limit: 30 })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })
})
