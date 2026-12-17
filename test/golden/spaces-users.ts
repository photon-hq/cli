import { z } from 'zod'
import {
  CountSpacesOutputSchema,
  CountUsersOutputSchema,
  CreateOrGetSpaceOutputSchema,
  CreateOrGetUserOutputSchema,
  type GetAttachmentOutput,
  GetAttachmentOutputSchema,
  type GetSpaceOutput,
  GetSpaceOutputSchema,
  GetSpaceParticipantOutputSchema,
  GetUserLocationOutputSchema,
  GetUserNotificationStatusOutputSchema,
  type GetUserOutput,
  GetUserOutputSchema,
  ListAttachmentsOutputSchema,
  ListSpaceLocationsOutputSchema,
  ListSpacesOutputSchema,
  ListUsersOutputSchema
} from '#sdk-operations'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const USER_ID = 'pho_usr_00000000000000000000000001'
const OTHER_USER_ID = 'pho_usr_00000000000000000000000002'
const ATTACHMENT_ID = 'pho_att_00000000000000000000000001'
const HANDLE = '+14155550123'
const createdAt = '2026-07-31T18:00:00.000Z'
const READ = `${PROJECT_PATH}/spaces/${SPACE_ID}/read`
const OTHER_USER_PATH = `${PROJECT_PATH}/users/${OTHER_USER_ID}`
const ADDRESS = '1 Market St, San Francisco, CA 94105'
const locatedAt = '2026-07-31T17:58:00.000Z'
const PARTICIPANTS = `${PROJECT_PATH}/spaces/${SPACE_ID}/participants`

// markSpaceRead, updateSpace and the participant writes answer an empty 202
// or 204, which --json prints as {}.
const NoContentSchema = z.strictObject({})

const space = {
  avatar: null,
  background: null,
  createdAt,
  details: {},
  id: SPACE_ID,
  kind: 'direct',
  metadata: {},
  name: null,
  participantIds: [USER_ID, OTHER_USER_ID],
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  reads: [],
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
  // A fire-and-forget 202: the events that report the outcome are all there
  // is to show.
  {
    args: [SPACE_ID, '--actor-id', USER_ID, '--yes', ...PROJECT],
    command: 'project space mark-read',
    document: {},
    routes: [
      { method: 'POST', path: `${READ}?actorId=${USER_ID}`, status: 202 }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A space.reads.updated or space.read.failed event reports the outcome.',
    showsNoApiText: true
  },
  // A 204: the Space was already read, so nothing goes on.
  {
    args: [SPACE_ID, '--yes', ...PROJECT],
    command: 'project space mark-read',
    document: {},
    routes: [{ method: 'POST', path: READ, status: 204 }],
    schema: NoContentSchema,
    shows: 'Mark a Space as read',
    showsNoApiText: true
  },
  {
    args: [SPACE_ID, '--name', 'Order 1042', '--yes', ...PROJECT],
    command: 'project space edit',
    document: {},
    routes: [
      {
        method: 'PATCH',
        path: `${PROJECT_PATH}/spaces/${SPACE_ID}`,
        requestBody: { name: 'Order 1042' },
        status: 202
      }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A space.updated or space.update.failed event reports the outcome.',
    showsNoApiText: true
  },
  printsResponse({
    args: [SPACE_ID, USER_ID, ...PROJECT],
    command: 'project space participant view',
    route: {
      body: withNewField(user),
      method: 'GET',
      path: `${PARTICIPANTS}/${USER_ID}`
    },
    schema: GetSpaceParticipantOutputSchema,
    shows: 'Ada Lovelace'
  }),
  {
    args: [
      SPACE_ID,
      '--user-id',
      OTHER_USER_ID,
      '--actor-id',
      USER_ID,
      '--yes',
      ...PROJECT
    ],
    command: 'project space participant add',
    document: {},
    routes: [
      {
        method: 'POST',
        path: `${PARTICIPANTS}?actorId=${USER_ID}`,
        requestBody: { userId: OTHER_USER_ID },
        status: 202
      }
    ],
    schema: NoContentSchema,
    shows:
      'Photon accepted the request and finishes it in the background. A space.updated or space.participants.add.failed event reports the outcome.',
    showsNoApiText: true
  },
  // A 204: the User was already gone, so nothing goes on.
  {
    args: [SPACE_ID, OTHER_USER_ID, '--yes', ...PROJECT],
    command: 'project space participant remove',
    document: {},
    routes: [
      {
        method: 'DELETE',
        path: `${PARTICIPANTS}/${OTHER_USER_ID}`,
        status: 204
      }
    ],
    schema: NoContentSchema,
    shows: 'Remove a Space participant',
    showsNoApiText: true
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
  // The live queries ask the platform through the agent line USER_ID what
  // the person OTHER_USER_ID shares with it.
  printsResponse({
    args: [SPACE_ID, '--actor-id', USER_ID, ...PROJECT],
    command: 'project space location list',
    route: {
      body: withNewField({
        items: [
          withNewField({
            address: ADDRESS,
            coordinates: withNewField({
              accuracyMeters: 12,
              latitude: 37.7936,
              longitude: -122.3949
            }),
            locatedAt,
            userId: OTHER_USER_ID
          })
        ]
      }),
      method: 'GET',
      path: `${PROJECT_PATH}/spaces/${SPACE_ID}/locations?actorId=${USER_ID}`
    },
    schema: ListSpaceLocationsOutputSchema,
    shows: ADDRESS
  }),
  printsResponse({
    args: [OTHER_USER_ID, '--actor-id', USER_ID, ...PROJECT],
    command: 'project user location view',
    route: {
      body: withNewField({
        address: ADDRESS,
        coordinates: withNewField({
          accuracyMeters: 12,
          latitude: 37.7936,
          longitude: -122.3949
        }),
        locatedAt
      }),
      method: 'GET',
      path: `${OTHER_USER_PATH}/location?actorId=${USER_ID}`
    },
    schema: GetUserLocationOutputSchema,
    shows: ADDRESS
  }),
  printsResponse({
    args: [OTHER_USER_ID, '--actor-id', USER_ID, ...PROJECT],
    command: 'project user notification-status view',
    route: {
      body: withNewField({ silenced: true }),
      method: 'GET',
      path: `${OTHER_USER_PATH}/notification-status?actorId=${USER_ID}`
    },
    schema: GetUserNotificationStatusOutputSchema,
    shows: 'true'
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
