import { z } from 'zod'
import {
  type CreateDeveloperOtelExportDestinationOutput,
  CreateDeveloperOtelExportDestinationOutputSchema,
  type GetDeveloperOtelExportDestinationOutput,
  GetDeveloperOtelExportDestinationOutputSchema,
  type GetDeveloperOtelQuerySchemaOutput,
  GetDeveloperOtelQuerySchemaOutputSchema,
  type GetDeveloperTraceOutput,
  GetDeveloperTraceOutputSchema,
  type ListDeveloperOtelExportDestinationsOutput,
  ListDeveloperOtelExportDestinationsOutputSchema,
  type ListDeveloperOtelLogsOutput,
  ListDeveloperOtelLogsOutputSchema,
  type ListDeveloperTracesOutput,
  ListDeveloperTracesOutputSchema,
  type QueryDeveloperOtelOutput,
  QueryDeveloperOtelOutputSchema,
  type TestDeveloperOtelExportDestinationOutput,
  TestDeveloperOtelExportDestinationOutputSchema,
  type UpdateDeveloperOtelExportDestinationOutput,
  UpdateDeveloperOtelExportDestinationOutputSchema
} from '#sdk-operations'
import {
  CWD,
  type Declared,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

// What the project telemetry commands print: the API's response.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const OTEL = `/v1/projects/${PROJECT_ID}/developer/otel`
const TRACE_ID = '0123456789abcdef0123456789abcdef'
const SPAN_ID = '0123456789abcdef'
const FROM = '2026-08-24T01:02:03.004Z'
const TO = '2026-08-24T02:03:04.005Z'
const RANGE = ['--from', FROM, '--to', TO]
const RANGE_QUERY = `from=${encodeURIComponent(FROM)}&to=${encodeURIComponent(TO)}`
const SQL =
  'SELECT name, count() AS spans FROM otel_traces WHERE route = {route:String} GROUP BY name'

const span = withNewField({
  attributes: [],
  endTimeUnixNano: '1787533323016345678',
  events: [],
  kind: 2,
  links: [],
  name: 'GET /v1/calls',
  spanId: SPAN_ID,
  startTimeUnixNano: '1787533323004000000',
  status: { code: 1 },
  traceId: TRACE_ID
})

const trace = withNewField({
  resourceSpans: [
    withNewField({
      resource: {
        attributes: [
          { key: 'service.name', value: { stringValue: 'calls-api' } }
        ]
      },
      scopeSpans: [
        {
          scope: { attributes: [], name: 'router' },
          spans: [span]
        }
      ]
    })
  ]
}) satisfies Declared<GetDeveloperTraceOutput>

const schema = withNewField({
  capabilities: {
    arrayJoin: false,
    ctes: true,
    joins: true,
    parameters: true,
    subqueries: true,
    unions: false
  },
  limits: {
    maximumParameters: 32,
    maximumParameterValueBytes: 4096,
    maximumSqlBytes: 65_536,
    maximumTotalParameterBytes: 65_536
  },
  projectScoped: true,
  tables: [
    withNewField({
      columns: [
        withNewField({
          description: 'When the span started.',
          name: 'start_time',
          type: 'DateTime64(9)'
        })
      ],
      description: "Spans of the project's requests and deliveries.",
      name: 'otel_traces'
    })
  ]
}) satisfies Declared<GetDeveloperOtelQuerySchemaOutput>

const logs = {
  logs: [
    withNewField({
      attributes: [],
      body: 'request completed',
      eventName: '',
      resource: { attributes: [] },
      scope: { attributes: [], name: 'logger' },
      serviceName: 'calls-api',
      severityNumber: 9,
      severityText: 'INFO',
      spanId: SPAN_ID,
      timestamp: FROM,
      traceFlags: 1,
      traceId: TRACE_ID
    })
  ],
  nextPageToken: 'logs-page-2'
} satisfies Declared<ListDeveloperOtelLogsOutput>

const traces = {
  nextPageToken: 'traces-page-2',
  traces: [withNewField({ rootSpan: span, traceId: TRACE_ID })]
} satisfies Declared<ListDeveloperTracesOutput>

const queried = {
  columns: [
    { name: 'name', type: 'String' },
    { name: 'spans', type: 'UInt64' }
  ],
  rows: [['GET /v1/calls', '42']],
  statistics: { bytesRead: 2048, elapsedSeconds: 0.004, rowsRead: 42 }
} satisfies Declared<QueryDeveloperOtelOutput>

const NoContentSchema = z.strictObject({})

// A trace export destination. Its headers are write-only: Photon answers
// with their names, and the commands read their values from a file.
const DESTINATION_ID = 'pho_oed_00000000000000000000000001'
const DESTINATION = `${OTEL}/export-destinations/${DESTINATION_ID}`
const ETAG = '"pIwnRYfTl2K7sYk7v9Gb1ehGnLgkQJecmHKBXSQ4Rps"'
const EDITED_ETAG = '"dEajyUDnMj2Lsm9KiVilZjGhvCl9rGNib5JNelrnH4I"'
const ENDPOINT = 'https://otlp.example.com'
const HEADERS = { 'x-api-key': 'export-header-secret-0000' }

const destination = withNewField({
  contentMode: 'metadata_only',
  createdAt: FROM,
  enabled: true,
  endpoint: ENDPOINT,
  etag: ETAG,
  headerNames: ['x-api-key'],
  health: {
    disabledAt: null,
    disabledReason: null,
    failedBatches: 0,
    failingSince: null,
    lastStatus: 200,
    lastSuccessAt: TO,
    status: 'active'
  },
  id: DESTINATION_ID,
  name: 'collector',
  projectId: PROJECT_ID,
  updatedAt: TO
}) satisfies Declared<GetDeveloperOtelExportDestinationOutput>

const created = {
  ...destination
} satisfies Declared<CreateDeveloperOtelExportDestinationOutput>

const edited = {
  ...destination,
  etag: EDITED_ETAG,
  name: 'collector-eu'
} satisfies Declared<UpdateDeveloperOtelExportDestinationOutput>

const destinations = withNewField({
  destinations: [destination]
}) satisfies Declared<ListDeveloperOtelExportDestinationsOutput>

const tested = withNewField({
  durationMs: 91,
  failure: null,
  statusCode: 200,
  success: true
}) satisfies Declared<TestDeveloperOtelExportDestinationOutput>

export const DEVELOPER_TELEMETRY_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: [...RANGE, '--limit', '1', ...PROJECT],
    command: 'project telemetry log list',
    route: {
      body: withNewField(logs),
      method: 'GET',
      path: `${OTEL}/logs?${RANGE_QUERY}&pageSize=1`
    },
    schema: ListDeveloperOtelLogsOutputSchema,
    shows: 'request completed'
  }),
  printsResponse({
    args: [...RANGE, '--limit', '1', ...PROJECT],
    command: 'project telemetry trace list',
    route: {
      body: withNewField(traces),
      method: 'GET',
      path: `${OTEL}/traces?${RANGE_QUERY}&pageSize=1`
    },
    schema: ListDeveloperTracesOutputSchema,
    shows: 'GET /v1/calls'
  }),
  printsResponse({
    args: ['--sql', SQL, '--param', 'route=/v1/calls', ...PROJECT],
    command: 'project telemetry query',
    route: {
      body: withNewField(queried),
      method: 'POST',
      path: `${OTEL}/query`,
      requestBody: { parameters: { route: '/v1/calls' }, sql: SQL }
    },
    schema: QueryDeveloperOtelOutputSchema,
    shows: 'GET /v1/calls'
  }),
  printsResponse({
    args: [TRACE_ID, ...PROJECT],
    command: 'project telemetry trace view',
    route: {
      body: trace,
      method: 'GET',
      path: `${OTEL}/traces/${TRACE_ID}`
    },
    schema: GetDeveloperTraceOutputSchema,
    shows: 'GET /v1/calls'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project telemetry schema',
    route: { body: schema, method: 'GET', path: `${OTEL}/query` },
    schema: GetDeveloperOtelQuerySchemaOutputSchema,
    shows: 'otel_traces'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project telemetry export-destination list',
    route: {
      body: destinations,
      method: 'GET',
      path: `${OTEL}/export-destinations`
    },
    schema: ListDeveloperOtelExportDestinationsOutputSchema,
    shows: 'collector'
  }),
  printsResponse({
    args: [DESTINATION_ID, ...PROJECT],
    command: 'project telemetry export-destination view',
    route: { body: destination, method: 'GET', path: DESTINATION },
    schema: GetDeveloperOtelExportDestinationOutputSchema,
    shows: 'x-api-key'
  }),
  // The header values come from a file and go only in the request body.
  printsResponse({
    args: [
      '--name',
      'collector',
      '--endpoint',
      ENDPOINT,
      '--headers-file',
      `${CWD}/headers.json`,
      ...PROJECT
    ],
    command: 'project telemetry export-destination create',
    files: { 'headers.json': JSON.stringify(HEADERS) },
    route: {
      body: created,
      method: 'POST',
      path: `${OTEL}/export-destinations`,
      requestBody: { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' },
      status: 201
    },
    schema: CreateDeveloperOtelExportDestinationOutputSchema,
    shows: 'collector'
  }),
  // It reads the destination just before it writes, and sends the entity
  // tag it read in If-Match.
  {
    args: [
      DESTINATION_ID,
      '--name',
      'collector-eu',
      '--headers-file',
      '-',
      '--yes',
      ...PROJECT
    ],
    command: 'project telemetry export-destination edit',
    document: edited,
    routes: [
      { body: destination, method: 'GET', path: DESTINATION, unshown: true },
      {
        body: edited,
        method: 'PATCH',
        path: DESTINATION,
        requestBody: { headers: HEADERS, name: 'collector-eu' },
        requestHeaders: { 'if-match': ETAG }
      }
    ],
    schema: UpdateDeveloperOtelExportDestinationOutputSchema,
    shows: 'collector-eu',
    stdin: JSON.stringify(HEADERS)
  },
  printsResponse({
    args: [DESTINATION_ID, '--yes', ...PROJECT],
    command: 'project telemetry export-destination test',
    route: { body: tested, method: 'POST', path: `${DESTINATION}/test` },
    schema: TestDeveloperOtelExportDestinationOutputSchema,
    shows: 'true'
  }),
  {
    args: [DESTINATION_ID, '--yes', ...PROJECT],
    command: 'project telemetry export-destination delete',
    document: {},
    routes: [{ method: 'DELETE', path: DESTINATION, status: 204 }],
    schema: NoContentSchema,
    shows: 'Delete trace export destination',
    showsNoApiText: true
  }
]
