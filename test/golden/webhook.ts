import {
  type CreateWebhookDestinationOutput,
  CreateWebhookDestinationOutputSchema,
  type DeleteWebhookDestinationOutput,
  DeleteWebhookDestinationOutputSchema,
  type GetEventTypeSchemaOutput,
  GetEventTypeSchemaOutputSchema,
  type GetWebhookDestinationOutput,
  GetWebhookDestinationOutputSchema,
  type GetWebhookEventSchemaOutput,
  GetWebhookEventSchemaOutputSchema,
  type ListEventTypesOutput,
  ListEventTypesOutputSchema,
  type ListWebhookApiVersionsOutput,
  ListWebhookApiVersionsOutputSchema,
  type ListWebhookDestinationsOutput,
  ListWebhookDestinationsOutputSchema,
  type ListWebhookEgressAddressesOutput,
  ListWebhookEgressAddressesOutputSchema,
  type ListWebhookEventTypesOutput,
  ListWebhookEventTypesOutputSchema,
  type PingWebhookDestinationOutput,
  PingWebhookDestinationOutputSchema,
  type RetryWebhookDeliveryOutput,
  RetryWebhookDeliveryOutputSchema,
  type RotateWebhookSigningSecretOutput,
  RotateWebhookSigningSecretOutputSchema,
  type UpdateWebhookDestinationOutput,
  UpdateWebhookDestinationOutputSchema
} from '#sdk-operations'
import { catalogMetadata, retiredStatus } from '../webhook-catalog.ts'
import {
  type Declared,
  type GoldenCase,
  printsResponse,
  webhookStatus,
  withNewField
} from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const DESTINATION_ID = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const PROJECT = ['--project', PROJECT_ID]
const WEBHOOKS = `/v1/projects/${PROJECT_ID}/webhooks`
const DESTINATION = `${WEBHOOKS}/destinations/${DESTINATION_ID}`
const SIGNING_SECRET = `whsec_${Buffer.alloc(32, 7).toString('base64')}`
const ROTATED_SIGNING_SECRET = `whsec_${Buffer.alloc(32, 9).toString('base64')}`

const EVENT_ID = 'evt_01h455vb4pex5vsknk084sn02q'

const eventSchema = {
  $id: 'https://schemas.example.test/webhooks/2026-07-01/message.received.json',
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  required: ['type', 'data'],
  title: 'message.received',
  type: 'object'
} satisfies Declared<GetWebhookEventSchemaOutput>

const egressAddresses = {
  ipAddresses: ['203.0.113.10', '203.0.113.11']
} satisfies Declared<ListWebhookEgressAddressesOutput>

const ping = {
  eventId: 'pho_evt_01h455vb4pex5vsknk084sn02q',
  outcome: 'answered',
  statusCode: 204
} satisfies Declared<PingWebhookDestinationOutput>

const retry = {
  destinationId: DESTINATION_ID,
  eventId: EVENT_ID
} satisfies Declared<RetryWebhookDeliveryOutput>

const destination = {
  apiVersion: '2026-07-01',
  createdAt: '2026-07-31T18:00:00.000Z',
  deletedAt: null,
  description: 'Production messages',
  enabledEvents: ['message.created'],
  id: DESTINATION_ID,
  name: 'Production hook',
  projectId: PROJECT_ID,
  status: 'enabled',
  updatedAt: '2026-07-31T18:00:00.000Z',
  url: 'https://hooks.example.test/deliver'
} satisfies Declared<GetWebhookDestinationOutput>

const listed = {
  destinations: [
    withNewField(destination),
    {
      ...destination,
      description: null,
      enabledEvents: ['*'],
      id: 'pho_whd_01h455vb4pex5vsknk084sn02r',
      name: 'Staging hook',
      url: 'https://hooks.example.test/staging',
      ...webhookStatus('disabled')
    }
  ],
  nextPageToken: 'page-2'
} satisfies Declared<ListWebhookDestinationsOutput>

const created = {
  ...withNewField(destination),
  signingSecret: SIGNING_SECRET
} satisfies Declared<CreateWebhookDestinationOutput>

const updated = {
  ...destination,
  updatedAt: '2026-08-01T18:00:00.000Z',
  ...webhookStatus('disabled')
} satisfies Declared<UpdateWebhookDestinationOutput>

const deleted = {
  ...destination,
  deletedAt: '2026-08-01T18:00:00.000Z',
  updatedAt: '2026-08-01T18:00:00.000Z'
} satisfies Declared<DeleteWebhookDestinationOutput>

const rotated = {
  previousSecretExpiresAt: '2026-08-01T19:00:00.000Z',
  signingSecret: ROTATED_SIGNING_SECRET
} satisfies Declared<RotateWebhookSigningSecretOutput>

const latestApiVersion = {
  apiVersion: '2026-07-01',
  retirement: null,
  selectable: true,
  status: 'latest',
  successor: null
} satisfies Declared<
  NonNullable<ListWebhookApiVersionsOutput>['apiVersions'][number]
>

const retiredApiVersion = {
  apiVersion: '2026-01-01',
  retirement: {
    migrationGuide: 'https://photon.codes/docs/webhooks/2026-07-01',
    reason: 'Replaced by 2026-07-01.'
  },
  selectable: false,
  status: retiredStatus,
  successor: '2026-07-01'
} satisfies Declared<
  NonNullable<ListWebhookApiVersionsOutput>['apiVersions'][number]
>

const apiVersions = {
  ...catalogMetadata,
  apiVersions: [withNewField(latestApiVersion), retiredApiVersion]
} satisfies Declared<ListWebhookApiVersionsOutput>

const eventType = {
  audience: 'agent',
  description: 'A message was created.',
  schemaProfile: 'reader',
  schemaUrl: `${WEBHOOKS}/event-types/message.created/schema?apiVersion=2026-07-01`,
  type: 'message.created'
} satisfies Declared<NonNullable<ListWebhookEventTypesOutput>['events'][number]>

const eventCatalog = {
  ...catalogMetadata,
  apiVersion: '2026-07-01',
  events: [withNewField(eventType)],
  retirement: null,
  selectable: true,
  status: 'latest',
  successor: null
} satisfies Declared<ListWebhookEventTypesOutput>

const publicEventTypes = {
  apiVersion: '2026-07-01',
  eventTypes: [
    withNewField({
      audience: 'agent',
      description: 'A message was received.',
      schemaUrl:
        'https://api.example.test/v1/event-types/message.received/schema?apiVersion=2026-07-01',
      type: 'message.received'
    })
  ]
} satisfies Declared<ListEventTypesOutput>

const publicEventSchema = {
  ...eventSchema,
  $id: 'https://schemas.example.test/events/2026-07-01/message.received.json'
} satisfies Declared<GetEventTypeSchemaOutput>

export const WEBHOOK_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: [...PROJECT, '--limit', '2'],
    command: 'project webhook list',
    route: {
      body: withNewField(listed),
      method: 'GET',
      path: `${WEBHOOKS}/destinations?pageSize=2`
    },
    schema: ListWebhookDestinationsOutputSchema,
    shows: 'Staging hook'
  }),
  printsResponse({
    args: [DESTINATION_ID, ...PROJECT],
    command: 'project webhook view',
    route: {
      body: withNewField(destination),
      method: 'GET',
      path: DESTINATION
    },
    schema: GetWebhookDestinationOutputSchema,
    shows: destination.url
  }),
  printsResponse({
    args: [
      ...PROJECT,
      '--name',
      destination.name,
      '--url',
      destination.url,
      '--api-version',
      destination.apiVersion,
      '--description',
      destination.description,
      '--event',
      'message.created',
      '--idempotency-key',
      'golden-webhook-create',
      '--yes'
    ],
    checkedSecret: 'signingSecret',
    command: 'project webhook create',
    route: {
      body: withNewField(created),
      method: 'POST',
      path: `${WEBHOOKS}/destinations`,
      requestBody: {
        apiVersion: destination.apiVersion,
        description: destination.description,
        enabledEvents: ['message.created'],
        name: destination.name,
        status: 'enabled',
        url: destination.url
      },
      status: 201
    },
    schema: CreateWebhookDestinationOutputSchema,
    shows: SIGNING_SECRET
  }),
  printsResponse({
    args: [DESTINATION_ID, ...PROJECT, '--status', 'disabled', '--yes'],
    command: 'project webhook edit',
    route: {
      body: withNewField(updated),
      method: 'PATCH',
      path: DESTINATION,
      requestBody: { status: 'disabled' }
    },
    schema: UpdateWebhookDestinationOutputSchema,
    shows: 'Updated webhook destination'
  }),
  printsResponse({
    args: [DESTINATION_ID, ...PROJECT, '--yes'],
    command: 'project webhook delete',
    route: { body: withNewField(deleted), method: 'DELETE', path: DESTINATION },
    schema: DeleteWebhookDestinationOutputSchema,
    shows: `Deleted webhook destination ${DESTINATION_ID}.`
  }),
  printsResponse({
    args: [
      DESTINATION_ID,
      ...PROJECT,
      '--overlap-seconds',
      '3600',
      '--idempotency-key',
      'golden-webhook-rotate',
      '--yes'
    ],
    checkedSecret: 'signingSecret',
    command: 'project webhook rotate-secret',
    route: {
      body: withNewField(rotated),
      method: 'POST',
      path: `${DESTINATION}/secret-rotations`,
      requestBody: { overlapSeconds: 3600 }
    },
    schema: RotateWebhookSigningSecretOutputSchema,
    shows: ROTATED_SIGNING_SECRET
  }),
  printsResponse({
    args: PROJECT,
    command: 'project webhook api-version list',
    route: {
      body: withNewField(apiVersions),
      method: 'GET',
      path: `${WEBHOOKS}/api-versions`
    },
    schema: ListWebhookApiVersionsOutputSchema,
    shows: retiredApiVersion.apiVersion
  }),
  printsResponse({
    args: [...PROJECT, '--api-version', '2026-07-01'],
    command: 'project webhook event-type list',
    route: {
      body: withNewField(eventCatalog),
      method: 'GET',
      path: `${WEBHOOKS}/event-types?apiVersion=2026-07-01`
    },
    schema: ListWebhookEventTypesOutputSchema,
    shows: eventType.description
  }),
  printsResponse({
    args: [
      ...PROJECT,
      '--event-type',
      'message.received',
      '--api-version',
      '2026-07-01'
    ],
    command: 'project webhook event-type schema',
    route: {
      body: withNewField(eventSchema),
      method: 'GET',
      path: `${WEBHOOKS}/event-types/message.received/schema?apiVersion=2026-07-01`
    },
    schema: GetWebhookEventSchemaOutputSchema,
    shows: 'message.received'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project webhook egress-address list',
    route: {
      body: withNewField(egressAddresses),
      method: 'GET',
      path: `${WEBHOOKS}/egress-addresses`
    },
    schema: ListWebhookEgressAddressesOutputSchema,
    shows: 'IP addresses'
  }),
  printsResponse({
    args: [DESTINATION_ID, ...PROJECT, '--yes'],
    command: 'project webhook ping',
    route: {
      body: withNewField(ping),
      method: 'POST',
      path: `${DESTINATION}/pings`
    },
    schema: PingWebhookDestinationOutputSchema,
    shows: ping.eventId
  }),
  printsResponse({
    args: [DESTINATION_ID, '--event-id', EVENT_ID, ...PROJECT, '--yes'],
    command: 'project webhook retry',
    route: {
      body: withNewField(retry),
      method: 'POST',
      path: `${DESTINATION}/retries`,
      requestBody: { eventId: EVENT_ID },
      status: 202
    },
    schema: RetryWebhookDeliveryOutputSchema,
    shows: `Photon is retrying the delivery of event ${EVENT_ID} to webhook destination ${DESTINATION_ID}.`,
    showsNoApiText: true
  }),
  printsResponse({
    args: ['--api-version', '2026-07-01'],
    command: 'event-type list',
    route: {
      body: withNewField(publicEventTypes),
      method: 'GET',
      path: '/v1/event-types?apiVersion=2026-07-01'
    },
    schema: ListEventTypesOutputSchema,
    shows: 'message.received'
  }),
  printsResponse({
    args: ['--event-type', 'message.received', '--api-version', '2026-07-01'],
    command: 'event-type schema',
    route: {
      body: withNewField(publicEventSchema),
      method: 'GET',
      path: '/v1/event-types/message.received/schema?apiVersion=2026-07-01'
    },
    schema: GetEventTypeSchemaOutputSchema,
    shows: 'message.received'
  })
]
