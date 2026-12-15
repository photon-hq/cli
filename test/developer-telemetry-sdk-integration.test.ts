import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import type {
  GetDeveloperTraceOutput,
  ListDeveloperOtelLogsOutput,
  ListDeveloperTracesOutput,
  QueryDeveloperOtelOutput
} from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

interface CapturedRequest {
  body: string
  headers: IncomingHttpHeaders
  method: string
  pathname: string
  searchParams: URLSearchParams
}

const servers: ReturnType<typeof createServer>[] = []
const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const traceId = '0123456789abcdef0123456789abcdef'
const spanId = '0123456789abcdef'
const from = '2026-08-24T01:02:03.004Z'
const to = '2026-08-24T02:03:04.005Z'
const offsetTo = '2026-08-24T10:03:04.005+08:00'
const startNano = String(BigInt(Date.parse(from)) * 1_000_000n)

const logResponse = {
  logs: [
    {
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
    }
  ]
} satisfies Declared<ListDeveloperOtelLogsOutput>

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

const traceListResponse = {
  traces: [{ rootSpan, traceId }]
} satisfies Declared<ListDeveloperTracesOutput>
const traceResponse = {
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
const sqlResponse = {
  columns: [{ name: 'trace_id', type: 'String' }],
  rows: [[traceId]],
  statistics: { bytesRead: 128, elapsedSeconds: 0.01, rowsRead: 1 }
} satisfies Declared<QueryDeveloperOtelOutput>

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

const writeJson = (response: ServerResponse, body: unknown): void => {
  response.writeHead(200, {
    'content-type': 'application/json',
    'x-request-id': 'request_telemetry_integration'
  })
  response.end(JSON.stringify(body))
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
    )
  )
})

describe('generated telemetry SDK integration', () => {
  test('uses all four published facade wire shapes and redacts SQL debug bodies', async () => {
    const captured: CapturedRequest[] = []
    let origin = ''
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', origin)
      const capturedRequest: CapturedRequest = {
        body: await readBody(request),
        headers: request.headers,
        method: request.method ?? 'GET',
        pathname: url.pathname,
        searchParams: new URLSearchParams(url.searchParams)
      }
      captured.push(capturedRequest)

      if (url.pathname === `/v1/projects/${projectId}/developer/otel/logs`) {
        writeJson(response, logResponse)
        return
      }
      if (url.pathname === `/v1/projects/${projectId}/developer/otel/traces`) {
        writeJson(response, traceListResponse)
        return
      }
      if (
        url.pathname ===
        `/v1/projects/${projectId}/developer/otel/traces/${traceId}`
      ) {
        writeJson(response, traceResponse)
        return
      }
      if (url.pathname === `/v1/projects/${projectId}/developer/otel/query`) {
        writeJson(response, sqlResponse)
        return
      }
      response.writeHead(404, { 'content-type': 'application/problem+json' })
      response.end(JSON.stringify({ code: 'NOT_FOUND' }))
    })
    servers.push(server)
    expectPinnedApiRequests(server)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address() as AddressInfo
    origin = `http://127.0.0.1:${address.port.toString()}`
    const authenticated = await createAuthenticatedConfig('user_ada', origin)
    const sqlQuery = {
      parameters: { endpoint: 'SENTINEL-SQL-PARAMETER' },
      sql: 'SELECT SENTINEL-SQL-TEXT FROM otel_traces'
    }

    const invoke = async (
      args: string[]
    ): Promise<{ exitCodes: number[]; stderr: string; stdout: string }> => {
      const exitCodes: number[] = []
      const stderr = collector()
      const stdout = collector()
      await runCli([...args, '--project', projectId, '--json'], {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      return {
        exitCodes,
        stderr: stderr.value(),
        stdout: stdout.value()
      }
    }

    const logResult = await invoke([
      'project',
      'telemetry',
      'log',
      'list',
      '--from',
      from,
      '--to',
      offsetTo,
      '--severity-text',
      'INFO',
      '--minimum-severity-number',
      '9',
      '--body-contains',
      'completed',
      '--trace-id',
      traceId,
      '--span-id',
      spanId,
      '--limit',
      '10',
      '--page-token',
      'page_logs_2'
    ])
    const traceListResult = await invoke([
      'project',
      'telemetry',
      'trace',
      'list',
      '--from',
      from,
      '--to',
      to,
      '--request-id',
      'request_calls_123',
      '--route',
      '/v1/calls',
      '--http-method',
      'get',
      '--http-status-code',
      '502',
      '--http-status-class',
      '5xx',
      '--status',
      'Error',
      '--type',
      'delivery',
      '--minimum-duration-ms',
      '250',
      '--limit',
      '11',
      '--page-token',
      'page_traces_2'
    ])
    const traceResult = await invoke([
      'project',
      'telemetry',
      'trace',
      'view',
      traceId
    ])
    const sqlResult = await invoke([
      'project',
      'telemetry',
      'query',
      '--sql',
      sqlQuery.sql,
      '--param',
      `endpoint=${sqlQuery.parameters.endpoint}`,
      '--debug'
    ])

    expect(logResult.stderr).toBe('')
    expect(traceListResult.stderr).toBe('')
    expect({
      log: logResult.exitCodes,
      sql: sqlResult.exitCodes,
      trace: traceResult.exitCodes,
      traceList: traceListResult.exitCodes
    }).toEqual({ log: [], sql: [], trace: [], traceList: [] })
    expect(JSON.parse(logResult.stdout)).toEqual(logResponse)
    expect(JSON.parse(traceListResult.stdout)).toEqual(traceListResponse)
    expect(JSON.parse(traceResult.stdout)).toEqual(traceResponse)
    expect(JSON.parse(sqlResult.stdout)).toEqual(sqlResponse)

    expect(captured).toHaveLength(4)
    const [logRequest, traceListRequest, traceRequest, sqlRequest] = captured
    if (
      logRequest === undefined ||
      traceListRequest === undefined ||
      traceRequest === undefined ||
      sqlRequest === undefined
    ) {
      throw new Error('Expected all four telemetry HTTP requests.')
    }
    expect(
      captured.map(({ method, pathname }) => ({ method, pathname }))
    ).toEqual([
      {
        method: 'GET',
        pathname: `/v1/projects/${projectId}/developer/otel/logs`
      },
      {
        method: 'GET',
        pathname: `/v1/projects/${projectId}/developer/otel/traces`
      },
      {
        method: 'GET',
        pathname: `/v1/projects/${projectId}/developer/otel/traces/${traceId}`
      },
      {
        method: 'POST',
        pathname: `/v1/projects/${projectId}/developer/otel/query`
      }
    ])
    for (const request of captured) {
      expect(request.headers.authorization).toBe('Bearer project-access-token')
    }

    expect(Object.fromEntries(logRequest.searchParams)).toEqual({
      bodyContains: 'completed',
      from,
      minimumSeverityNumber: '9',
      pageSize: '10',
      pageToken: 'page_logs_2',
      severityText: 'INFO',
      spanId,
      to,
      traceId
    })
    expect(Object.fromEntries(traceListRequest.searchParams)).toEqual({
      from,
      httpMethod: 'GET',
      httpStatusClass: '5xx',
      httpStatusCode: '502',
      minimumDurationMs: '250',
      pageSize: '11',
      pageToken: 'page_traces_2',
      requestId: 'request_calls_123',
      route: '/v1/calls',
      status: 'Error',
      to,
      type: 'delivery'
    })
    expect(traceRequest.searchParams.size).toBe(0)
    expect(JSON.parse(sqlRequest.body)).toEqual(sqlQuery)

    const sqlDebug = JSON.parse(sqlResult.stderr)
    expect(sqlDebug).toMatchObject({
      debug: {
        http: {
          exchanges: [
            {
              request: { body: { kind: 'json', value: '[REDACTED]' } },
              response: { body: { kind: 'json', value: '[REDACTED]' } }
            }
          ]
        }
      }
    })
    expect(sqlResult.stderr).not.toContain(sqlQuery.sql)
    expect(sqlResult.stderr).not.toContain(sqlQuery.parameters.endpoint)
    expect(sqlResult.stderr).not.toContain(traceId)
  })
})
