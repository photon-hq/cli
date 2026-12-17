import { z } from 'zod'
import {
  CountMessagesOutputSchema,
  type GetMessageOutput,
  GetMessageOutputSchema,
  ListMessagesOutputSchema
} from '#sdk-operations'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const AGENT_ID = 'pho_usr_00000000000000000000000001'
const PERSON_ID = 'pho_usr_00000000000000000000000002'
const RECEIVED_ID = 'pho_msg_00000000000000000000000001'
const SENT_ID = 'pho_msg_00000000000000000000000003'
const createdAt = '2026-07-31T18:00:00.000Z'
const deliveredAt = '2026-07-31T18:00:02.000Z'

// deleteMessage, updateMessage and notifyMessage answer an empty 202, and
// deleteMessage also a 204, which --json prints as {}.
const NoContentSchema = z.strictObject({})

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
  deletedAt: null,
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

const TEXT = { format: 'plain', text: 'It ships today.', type: 'text' } as const
const EDITED = {
  format: 'plain',
  text: 'It ships tomorrow.',
  type: 'text'
} as const

const sent = {
  content: TEXT,
  createdAt,
  deletedAt: null,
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
  },
  // Fire-and-forget 202s: the events that report the outcome are all there
  // is to show.
  {
    args: [SENT_ID, '--content', JSON.stringify(EDITED), '--yes', ...PROJECT],
    command: 'project message edit',
    document: {},
    routes: [
      {
        method: 'PATCH',
        path: `${PROJECT_PATH}/messages/${SENT_ID}`,
        requestBody: { content: EDITED },
        status: 202
      }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A message.updated or message.update.failed event reports the outcome.',
    showsNoApiText: true
  },
  {
    args: [SENT_ID, '--yes', ...PROJECT],
    command: 'project message notify',
    document: {},
    routes: [
      {
        method: 'POST',
        path: `${PROJECT_PATH}/messages/${SENT_ID}/notify`,
        status: 202
      }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A message.notified or message.notify.failed event reports the outcome.',
    showsNoApiText: true
  },
  {
    args: [SENT_ID, '--yes', ...PROJECT],
    command: 'project message delete',
    document: {},
    routes: [
      {
        method: 'DELETE',
        path: `${PROJECT_PATH}/messages/${SENT_ID}`,
        status: 202
      }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A message.deleted or message.delete.failed event reports the outcome.',
    showsNoApiText: true
  }
]
