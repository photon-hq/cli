import {
  type CreateOrGetSpaceOutput,
  type CreateOrGetUserOutput,
  type GetMessageOutput,
  GetMessageOutputSchema
} from '@photon-ai/api-public'
import { type GoldenCase, withNewField } from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const SENDER_ID = 'pho_usr_00000000000000000000000001'
const RECIPIENT_ID = 'pho_usr_00000000000000000000000002'
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const MESSAGE_ID = 'pho_msg_00000000000000000000000001'
const HANDLE = '+14155550123'
const TEXT = 'Hello from Photon.'
const createdAt = '2026-07-31T18:00:00.000Z'
const deliveredAt = '2026-07-31T18:00:02.000Z'

const recipient = {
  createdAt,
  details: {},
  handle: HANDLE,
  id: RECIPIENT_ID,
  kind: 'contact',
  metadata: {},
  platform: 'sms',
  projectId: PROJECT_ID,
  updatedAt: createdAt
} satisfies CreateOrGetUserOutput

const space = {
  avatar: null,
  background: null,
  createdAt,
  details: {},
  id: SPACE_ID,
  kind: 'direct',
  metadata: {},
  name: null,
  participantIds: [SENDER_ID, RECIPIENT_ID],
  platform: 'sms',
  projectId: PROJECT_ID,
  reads: [],
  updatedAt: createdAt
} satisfies CreateOrGetSpaceOutput

const dispatched = {
  content: { format: 'plain', text: TEXT, type: 'text' },
  createdAt,
  deletedAt: null,
  id: MESSAGE_ID,
  metadata: {},
  platform: 'sms',
  projectId: PROJECT_ID,
  sentBy: {
    details: {},
    handle: '+14155550100',
    id: SENDER_ID,
    kind: 'agent',
    metadata: {},
    platform: 'sms',
    projectId: PROJECT_ID
  },
  space: {
    details: {},
    id: SPACE_ID,
    kind: 'direct',
    metadata: {},
    participantIds: [SENDER_ID, RECIPIENT_ID],
    platform: 'sms',
    projectId: PROJECT_ID
  },
  status: 'dispatched',
  timestamps: { dispatchedAt: createdAt },
  updatedAt: createdAt
} satisfies GetMessageOutput

const delivered = withNewField({
  ...dispatched,
  status: 'delivered',
  timestamps: { deliveredAt, dispatchedAt: createdAt },
  updatedAt: deliveredAt
} as const satisfies GetMessageOutput)

export const MESSAGE_SEND_GOLDENS: readonly GoldenCase[] = [
  // Send finds or creates the recipient's User and the Space, sends the
  // Message there, and follows the Message the 202's Location names until
  // Photon has sent it.
  {
    args: [
      '--to',
      HANDLE,
      '--platform',
      'sms',
      '--sender-id',
      SENDER_ID,
      '--text',
      TEXT,
      '--yes',
      '--project',
      PROJECT_ID
    ],
    command: 'project message send',
    document: delivered,
    routes: [
      {
        body: recipient,
        method: 'POST',
        path: `${PROJECT_PATH}/users`,
        requestBody: { handle: HANDLE, platform: 'sms' },
        status: 201,
        unshown: true
      },
      {
        body: space,
        method: 'POST',
        path: `${PROJECT_PATH}/spaces`,
        requestBody: {
          participantIds: [SENDER_ID, RECIPIENT_ID],
          platform: 'sms'
        },
        status: 201,
        unshown: true
      },
      {
        body: dispatched,
        headers: { location: `${PROJECT_PATH}/messages/${MESSAGE_ID}` },
        method: 'POST',
        path: `${PROJECT_PATH}/messages`,
        requestBody: {
          content: { format: 'plain', text: TEXT, type: 'text' },
          senderId: SENDER_ID,
          spaceId: SPACE_ID
        },
        status: 202,
        unshown: true
      },
      {
        body: delivered,
        method: 'GET',
        path: `${PROJECT_PATH}/messages/${MESSAGE_ID}`
      }
    ],
    schema: GetMessageOutputSchema,
    shows: TEXT
  }
]
