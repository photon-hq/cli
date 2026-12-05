import {
  CountSpacesOutputSchema,
  CountUsersOutputSchema,
  CreateOrGetSpaceOutputSchema,
  CreateOrGetUserOutputSchema,
  type GetAttachmentOutput,
  GetAttachmentOutputSchema,
  type GetMessageOutput,
  GetMessageOutputSchema,
  type GetSpaceOutput,
  GetSpaceOutputSchema,
  type GetUserOutput,
  GetUserOutputSchema,
  ListAttachmentsOutputSchema,
  ListSpacesOutputSchema,
  ListUsersOutputSchema
} from '@photon-ai/api-public'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const USER_ID = 'pho_usr_00000000000000000000000001'
const OTHER_USER_ID = 'pho_usr_00000000000000000000000002'
const ATTACHMENT_ID = 'pho_att_00000000000000000000000001'
const MESSAGE_ID = 'pho_msg_00000000000000000000000001'
const HANDLE = '+14155550123'
const createdAt = '2026-07-31T18:00:00.000Z'
const acceptedAt = '2026-07-31T18:00:01.000Z'

const space = {
  createdAt,
  details: {},
  id: SPACE_ID,
  kind: 'direct',
  metadata: {},
  participantIds: [USER_ID, OTHER_USER_ID],
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  updatedAt: createdAt
} as const satisfies GetSpaceOutput

const user = {
  createdAt,
  details: {
    resourceId: 'pho_res_00000000000000000000000001',
    type: 'dedicated'
  },
  handle: HANDLE,
  id: USER_ID,
  kind: 'agent',
  metadata: { displayName: 'Ada Lovelace' },
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  updatedAt: createdAt
} as const satisfies GetUserOutput

const attachment = {
  contentType: 'image/png',
  createdAt,
  filename: 'receipt.png',
  id: ATTACHMENT_ID,
  projectId: PROJECT_ID,
  sizeBytes: 2048,
  updatedAt: createdAt
} as const satisfies GetAttachmentOutput

const typing = {
  content: { type: 'space.typing.update', typing: true },
  createdAt,
  id: MESSAGE_ID,
  metadata: {},
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  sentBy: {
    details: {
      resourceId: 'pho_res_00000000000000000000000001',
      type: 'dedicated'
    },
    handle: HANDLE,
    id: USER_ID,
    kind: 'agent',
    metadata: {},
    platform: 'whatsapp',
    projectId: PROJECT_ID
  },
  space: {
    details: {},
    id: SPACE_ID,
    kind: 'direct',
    metadata: {},
    participantIds: [USER_ID, OTHER_USER_ID],
    platform: 'whatsapp',
    projectId: PROJECT_ID
  },
  status: 'dispatched',
  timestamps: { dispatchedAt: createdAt },
  updatedAt: createdAt
} satisfies GetMessageOutput

const typingAccepted = withNewField({
  ...typing,
  acceptance: {
    code: 'delivery_confirmation_not_applicable',
    message: 'Typing has no delivery confirmation.'
  },
  status: 'accepted',
  timestamps: { acceptedAt, dispatchedAt: createdAt },
  updatedAt: acceptedAt
} as const satisfies GetMessageOutput)

const PROFILE_MESSAGE_ID = 'pho_msg_00000000000000000000000002'

const profileShare = {
  ...typing,
  content: { type: 'space.profile.share' },
  id: PROFILE_MESSAGE_ID
} satisfies GetMessageOutput

const profileShared = withNewField({
  ...profileShare,
  acceptance: {
    code: 'delivery_confirmation_not_applicable',
    message: 'A profile share has no delivery confirmation.'
  },
  status: 'accepted',
  timestamps: { acceptedAt, dispatchedAt: createdAt },
  updatedAt: acceptedAt
} as const satisfies GetMessageOutput)

export const SPACE_USER_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: PROJECT,
    command: 'project space list',
    route: {
      body: withNewField({ items: [withNewField(space)] }),
      method: 'GET',
      path: `${PROJECT_PATH}/spaces?pageSize=30`
    },
    schema: ListSpacesOutputSchema,
    shows: SPACE_ID
  }),
  printsResponse({
    args: [SPACE_ID, ...PROJECT],
    command: 'project space view',
    route: {
      body: withNewField(space),
      method: 'GET',
      path: `${PROJECT_PATH}/spaces/${SPACE_ID}`
    },
    schema: GetSpaceOutputSchema,
    shows: OTHER_USER_ID
  }),
  printsResponse({
    args: PROJECT,
    command: 'project space count',
    route: {
      body: withNewField({ count: 42 }),
      method: 'GET',
      path: `${PROJECT_PATH}/spaces/count`
    },
    schema: CountSpacesOutputSchema,
    shows: '42'
  }),
  printsResponse({
    args: [
      '--participant-ids',
      JSON.stringify([USER_ID, OTHER_USER_ID]),
      '--platform',
      'whatsapp',
      '--yes',
      ...PROJECT
    ],
    command: 'project space create',
    route: {
      body: withNewField(space),
      method: 'POST',
      path: `${PROJECT_PATH}/spaces`,
      requestBody: {
        participantIds: [USER_ID, OTHER_USER_ID],
        platform: 'whatsapp'
      }
    },
    schema: CreateOrGetSpaceOutputSchema,
    shows: SPACE_ID
  }),
  // The 202 is the typing Message Photon dispatched; the CLI follows the
  // Message its Location names until the provider accepts it.
  {
    args: ['--sender-id', USER_ID, '--typing', SPACE_ID, '--yes', ...PROJECT],
    command: 'project space typing',
    document: typingAccepted,
    routes: [
      {
        body: typing,
        headers: { location: `${PROJECT_PATH}/messages/${MESSAGE_ID}` },
        method: 'POST',
        path: `${PROJECT_PATH}/spaces/${SPACE_ID}/typing`,
        requestBody: { senderId: USER_ID, typing: true },
        status: 202,
        unshown: true
      },
      {
        body: typingAccepted,
        method: 'GET',
        path: `${PROJECT_PATH}/messages/${MESSAGE_ID}`
      }
    ],
    schema: GetMessageOutputSchema,
    shows: 'Typing has no delivery confirmation.'
  },
  // Like typing, the share is a Message the CLI follows until it's accepted.
  {
    args: ['--sender-id', USER_ID, SPACE_ID, '--yes', ...PROJECT],
    command: 'project space profile share',
    document: profileShared,
    routes: [
      {
        body: profileShare,
        headers: {
          location: `${PROJECT_PATH}/messages/${PROFILE_MESSAGE_ID}`
        },
        method: 'POST',
        path: `${PROJECT_PATH}/spaces/${SPACE_ID}/profile/share`,
        requestBody: { senderId: USER_ID },
        status: 202,
        unshown: true
      },
      {
        body: profileShared,
        method: 'GET',
        path: `${PROJECT_PATH}/messages/${PROFILE_MESSAGE_ID}`
      }
    ],
    schema: GetMessageOutputSchema,
    shows: 'A profile share has no delivery confirmation.'
  },
  printsResponse({
    args: PROJECT,
    command: 'project user list',
    route: {
      body: withNewField({ items: [withNewField(user)] }),
      method: 'GET',
      path: `${PROJECT_PATH}/users?pageSize=30`
    },
    schema: ListUsersOutputSchema,
    shows: HANDLE
  }),
  printsResponse({
    args: [USER_ID, ...PROJECT],
    command: 'project user view',
    route: {
      body: withNewField(user),
      method: 'GET',
      path: `${PROJECT_PATH}/users/${USER_ID}`
    },
    schema: GetUserOutputSchema,
    shows: 'Ada Lovelace'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project user count',
    route: {
      body: withNewField({ count: 42 }),
      method: 'GET',
      path: `${PROJECT_PATH}/users/count`
    },
    schema: CountUsersOutputSchema,
    shows: '42'
  }),
  printsResponse({
    args: ['--handle', HANDLE, '--platform', 'whatsapp', '--yes', ...PROJECT],
    command: 'project user create',
    route: {
      body: withNewField(user),
      method: 'POST',
      path: `${PROJECT_PATH}/users`,
      requestBody: { handle: HANDLE, platform: 'whatsapp' }
    },
    schema: CreateOrGetUserOutputSchema,
    shows: USER_ID
  }),
  printsResponse({
    args: PROJECT,
    command: 'project attachment list',
    route: {
      body: withNewField({ items: [withNewField(attachment)] }),
      method: 'GET',
      path: `${PROJECT_PATH}/attachments?pageSize=30`
    },
    schema: ListAttachmentsOutputSchema,
    shows: 'receipt.png'
  }),
  printsResponse({
    args: [ATTACHMENT_ID, ...PROJECT],
    command: 'project attachment view',
    route: {
      body: withNewField(attachment),
      method: 'GET',
      path: `${PROJECT_PATH}/attachments/${ATTACHMENT_ID}`
    },
    schema: GetAttachmentOutputSchema,
    shows: 'receipt.png'
  })
]
