import {
  type GetEventQuerySchemaOutput,
  GetEventQuerySchemaOutputSchema,
  type QueryEventsOutput,
  QueryEventsOutputSchema
} from '@photon-ai/api-public'
import {
  type Declared,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const EVENTS = `/v1/projects/${PROJECT_ID}/events`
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
  ]
} satisfies Declared<GetEventQuerySchemaOutput>

const result = {
  columns: [
    { name: 'platform', type: 'LowCardinality(String)' },
    { name: 'messages', type: 'UInt64' }
  ],
  rows: [['imessage', '42']],
  statistics: { bytesRead: 2048, elapsedSeconds: 0.004, rowsRead: 42 }
} satisfies Declared<QueryEventsOutput>

const schemaGolden = (command: string): GoldenCase =>
  printsResponse({
    args: PROJECT,
    command,
    route: {
      body: withNewField(schema),
      method: 'GET',
      path: `${EVENTS}/query`
    },
    schema: GetEventQuerySchemaOutputSchema,
    shows: 'message_events'
  })

const queryGolden = (command: string): GoldenCase =>
  printsResponse({
    args: ['--sql', SQL, '--param', 'platform=imessage', ...PROJECT],
    command,
    route: {
      body: withNewField(result),
      method: 'POST',
      path: `${EVENTS}/query`,
      requestBody: { parameters: { platform: 'imessage' }, sql: SQL }
    },
    schema: QueryEventsOutputSchema,
    shows: 'imessage'
  })

export const EVENTS_GOLDENS: readonly GoldenCase[] = [
  schemaGolden('project events schema'),
  queryGolden('project events query')
]
