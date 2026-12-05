import {
  CountMessagesOutputSchema,
  type GetMessageOutput,
  GetMessageOutputSchema,
  ListMessagesOutputSchema
} from '@photon-ai/api-public'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const AGENT_ID = 'pho_usr_00000000000000000000000001'
const PERSON_ID = 'pho_usr_00000000000000000000000002'
const RECEIVED_ID = 'pho_msg_00000000000000000000000001'
const READ_ID = 'pho_msg_00000000000000000000000002'
const SENT_ID = 'pho_msg_00000000000000000000000003'
const createdAt = '2026-07-31T18:00:00.000Z'
const acceptedAt = '2026-07-31T18:00:01.000Z'
const deliveredAt = '2026-07-31T18:00:02.000Z'

const agent = {
  details: {
    resourceId: 'pho_res_00000000000000000000000001',
    type: 'dedicated'
  },
  handle: '+14155550100',
  id: AGENT_ID,
  kind: 'agent',
  metadata: {},
  platform: 'imessage',
  projectId: PROJECT_ID
} as const

const person = {
  details: {},
  handle: '+14155550123',
  id: PERSON_ID,
  kind: 'user',
  metadata: {},
  platform: 'imessage',
  projectId: PROJECT_ID
} as const

const space = {
  details: {},
  id: SPACE_ID,
  kind: 'direct' as const,
  metadata: {},
  participantIds: [AGENT_ID, PERSON_ID],
  platform: 'imessage' as const,
  projectId: PROJECT_ID
}

const received = {
  content: { format: 'plain', text: 'Is my order on its way?', type: 'text' },
  createdAt,
  id: RECEIVED_ID,
  metadata: {},
  platform: 'imessage',
  projectId: PROJECT_ID,
  sentBy: person,
  space,
  status: 'received',
  timestamps: { receivedAt: createdAt },
  updatedAt: createdAt
} as const satisfies GetMessageOutput

const read = {
  content: { type: 'message.read' },
  createdAt,
  id: READ_ID,
  metadata: {},
  parentMessageId: RECEIVED_ID,
  platform: 'imessage',
  projectId: PROJECT_ID,
  sentBy: agent,
  space,
  status: 'dispatched',
  timestamps: { dispatchedAt: createdAt },
  updatedAt: createdAt
} as const satisfies GetMessageOutput

const readAccepted = withNewField({
  ...read,
  acceptance: {
    code: 'delivery_confirmation_not_applicable',
    message: 'A read receipt has no delivery confirmation.'
  },
  status: 'accepted',
  timestamps: { acceptedAt, dispatchedAt: createdAt },
  updatedAt: acceptedAt
} as const satisfies GetMessageOutput)

const TEXT = { format: 'plain', text: 'It ships today.', type: 'text' } as const

const sent = {
  content: TEXT,
  createdAt,
  id: SENT_ID,
  metadata: {},
  platform: 'imessage',
  projectId: PROJECT_ID,
  sentBy: agent,
  space,
  status: 'dispatched',
  timestamps: { dispatchedAt: createdAt },
  updatedAt: createdAt
} as const satisfies GetMessageOutput

const delivered = withNewField({
  ...sent,
  status: 'delivered',
  timestamps: { deliveredAt, dispatchedAt: createdAt },
  updatedAt: deliveredAt
} as const satisfies GetMessageOutput)

export const MESSAGE_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: PROJECT,
    command: 'project message list',
    route: {
      body: withNewField({ items: [withNewField(received)] }),
      method: 'GET',
      path: `${PROJECT_PATH}/messages?pageSize=30`
    },
    schema: ListMessagesOutputSchema,
    shows: RECEIVED_ID
  }),
  printsResponse({
    args: [RECEIVED_ID, ...PROJECT],
    command: 'project message view',
    route: {
      body: withNewField(received),
      method: 'GET',
      path: `${PROJECT_PATH}/messages/${RECEIVED_ID}`
    },
    schema: GetMessageOutputSchema,
    shows: 'Is my order on its way?'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project message count',
    route: {
      body: withNewField({
        count: 3,
        groups: [
          { count: 2, status: 'received' },
          { count: 1, status: 'delivered' }
        ]
      }),
      method: 'GET',
      path: `${PROJECT_PATH}/messages/count`
    },
    schema: CountMessagesOutputSchema,
    shows: 'delivered'
  }),
  // The 202 is the read receipt Photon dispatched; the CLI follows it until
  // the provider accepts it.
  {
    args: [RECEIVED_ID, '--yes', ...PROJECT],
    command: 'project message mark-read',
    document: readAccepted,
    routes: [
      {
        body: read,
        headers: { location: `${PROJECT_PATH}/messages/${READ_ID}` },
        method: 'POST',
        path: `${PROJECT_PATH}/messages/${RECEIVED_ID}/read`,
        status: 202,
        unshown: true
      },
      {
        body: readAccepted,
        method: 'GET',
        path: `${PROJECT_PATH}/messages/${READ_ID}`
      }
    ],
    schema: GetMessageOutputSchema,
    shows: 'A read receipt has no delivery confirmation.'
  },
  {
    args: [
      '--content',
      JSON.stringify(TEXT),
      '--sender-id',
      AGENT_ID,
      '--space-id',
      SPACE_ID,
      '--yes',
      ...PROJECT
    ],
    command: 'project message create',
    document: delivered,
    routes: [
      {
        body: sent,
        headers: { location: `${PROJECT_PATH}/messages/${SENT_ID}` },
        method: 'POST',
        path: `${PROJECT_PATH}/messages`,
        requestBody: { content: TEXT, senderId: AGENT_ID, spaceId: SPACE_ID },
        status: 202,
        unshown: true
      },
      {
        body: delivered,
        method: 'GET',
        path: `${PROJECT_PATH}/messages/${SENT_ID}`
      }
    ],
    schema: GetMessageOutputSchema,
    shows: 'It ships today.'
  }
]
