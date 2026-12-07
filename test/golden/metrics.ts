import {
  type GetMessageMetricsBackfillOutput,
  GetMessageMetricsBackfillOutputSchema,
  type GetMessageMetricsSqlSchemaOutput,
  GetMessageMetricsSqlSchemaOutputSchema,
  type QueryMessageMetricsOutput,
  QueryMessageMetricsOutputSchema
} from '@photon-ai/api-public'
import {
  type Declared,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const METRICS = `/v1/projects/${PROJECT_ID}/metrics`
const SQL =
  'SELECT platform, count() AS messages FROM message_events WHERE platform = {platform:String} GROUP BY platform'

const schema = {
  capabilities: {
    arrayJoin: false,
    ctes: true,
    joins: false,
    parameters: true,
    selectWithoutFrom: false,
    subqueries: true,
    unions: false
  },
  dialect: 'clickhouse',
  limits: {
    maximumParameters: 32,
    maximumParameterValueBytes: 4096,
    maximumSqlBytes: 16_384,
    maximumTotalParameterBytes: 32_768
  },
  projectScoped: true,
  tables: [
    withNewField({
      columns: [
        withNewField({
          description: 'The platform the message was sent or received on.',
          name: 'platform',
          type: 'LowCardinality(String)'
        })
      ],
      currentState: 'One row per message event.',
      description: "The project's message events.",
      name: 'message_events'
    })
  ],
  version: '2026-07-01'
} satisfies Declared<GetMessageMetricsSqlSchemaOutput>

const backfill = {
  failedWrites: 0,
  lastVerifiedAt: '2026-07-31T18:00:00.000Z',
  processedWrites: 1200,
  state: 'completed',
  version: '2026-07-01'
} satisfies Declared<GetMessageMetricsBackfillOutput>

const result = {
  columns: [
    { name: 'platform', type: 'LowCardinality(String)' },
    { name: 'messages', type: 'UInt64' }
  ],
  rows: [['imessage', '42']],
  statistics: { bytesRead: 2048, elapsedSeconds: 0.004, rowsRead: 42 }
} satisfies Declared<QueryMessageMetricsOutput>

export const METRICS_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: PROJECT,
    command: 'project metrics schema',
    route: {
      body: withNewField(schema),
      method: 'GET',
      path: `${METRICS}/query`
    },
    schema: GetMessageMetricsSqlSchemaOutputSchema,
    shows: 'message_events'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project metrics backfill view',
    route: {
      body: withNewField(backfill),
      method: 'GET',
      path: `${METRICS}/backfill`
    },
    schema: GetMessageMetricsBackfillOutputSchema,
    shows: 'completed'
  }),
  printsResponse({
    args: ['--sql', SQL, '--param', 'platform=imessage', ...PROJECT],
    command: 'project metrics query',
    route: {
      body: withNewField(result),
      method: 'POST',
      path: `${METRICS}/query`,
      requestBody: { parameters: { platform: 'imessage' }, sql: SQL }
    },
    schema: QueryMessageMetricsOutputSchema,
    shows: 'imessage'
  })
]
