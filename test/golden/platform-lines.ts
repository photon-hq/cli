import { z } from 'zod'
import {
  AssignSmsLineCampaignOutputSchema,
  type CommitWhatsappLineProfilePictureOutput,
  CommitWhatsappLineProfilePictureOutputSchema,
  CountFilteredVerificationCodesOutputSchema,
  CountResourceFilteredVerificationCodesOutputSchema,
  type CreateWhatsappLineProfilePictureUploadOutput,
  CreateWhatsappSharedLineAssignmentOutputSchema,
  DisconnectWhatsappBusinessAccountOutputSchema,
  GetOperationOutputSchema,
  GetProjectWhatsappPlatformOutputSchema,
  GetSmsLineCampaignAssignmentOutputSchema,
  type GetWhatsappLineProfileOutput,
  GetWhatsappLineProfileOutputSchema,
  type GetWhatsappLineProfilePictureOutput,
  GetWhatsappLineProfilePictureOutputSchema,
  GetWhatsappSharedLineAssignmentOutputSchema,
  ListFilteredVerificationCodesOutputSchema,
  ListNumberAreaCodesOutputSchema,
  ListNumberCountriesOutputSchema,
  ListResourceFilteredVerificationCodesOutputSchema,
  ListWhatsappAccountPhoneNumbersOutputSchema,
  ListWhatsappSharedLineAssignmentsOutputSchema,
  ReleaseImessageDedicatedLineOutputSchema,
  ReleaseWhatsappDedicatedLineOutputSchema,
  ReleaseWhatsappSharedLineAssignmentOutputSchema,
  type SetWhatsappLineProfileOutput,
  SetWhatsappLineProfileOutputSchema,
  UnassignSmsLineCampaignOutputSchema
} from '#sdk-operations'
import {
  CWD,
  type Declared,
  type GoldenCase,
  printsResponse,
  STORAGE_ORIGIN,
  withNewField
} from './support.ts'

// The platforms commands generated from the contract: WhatsApp lines and
// shared-line assignments and a dedicated line's profile and picture, whose
// picture set is hand-written, releasing a dedicated iMessage line, an SMS
// number's campaign, the numbers to purchase, the verification codes Photon
// kept from dedicated lines, and the connected WhatsApp Business account.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const PLATFORMS = `/v1/projects/${PROJECT_ID}/platforms`
const LINE_ID = 'pho_res_01h455vb4pex5vsknk084sn02q'
const SMS_NUMBER_ID = 'pho_res_01h455vb4pex5vsknk084sn02r'
const OPERATION_ID = 'pho_opr_01h455vb4pex5vsknk084sn02q'
const ASSIGNMENT_ID = 'pho_asg_01h455vb4pex5vsknk084sn02q'
const CAMPAIGN_ID = 'pho_cmp_01h455vb4pex5vsknk084sn02q'
const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const UPLOAD_ID = 'pho_upl_01h455vb4pex5vsknk084sn02q'
const LINE_NUMBER = '+14155550100'
const USER_NUMBER = '+14155550123'
const createdAt = '2026-07-31T18:00:00.000Z'
const endedAt = '2026-07-31T18:05:00.000Z'

const operation = (type: string, resourceId: string) =>
  withNewField({
    cancellable: false,
    createdAt,
    endedAt,
    operationId: OPERATION_ID,
    projectId: PROJECT_ID,
    resourceId,
    resourceType: 'cosmos_line',
    startedAt: createdAt,
    state: 'succeeded',
    type,
    updatedAt: endedAt
  })

const line = withNewField({
  abilities: ['whatsapp', 'pstn_voice'],
  createdAt,
  detail: { phoneNumber: LINE_NUMBER },
  id: LINE_ID,
  projectId: PROJECT_ID,
  state: 'active',
  type: 'cosmos_line',
  updatedAt: endedAt
})

const LINE_PROFILE = `${PLATFORMS}/whatsapp/lines/${LINE_ID}/profile`
const PICTURE_URL = 'https://images.example.test/lines/acme-support.png'

const customProfile = withNewField({
  mode: 'custom',
  name: 'Acme Support',
  resolvedProfile: { name: 'Acme Support', pictureUrl: PICTURE_URL }
} satisfies Declared<GetWhatsappLineProfileOutput>)

const setProfile = withNewField({
  mode: 'custom',
  name: 'Acme Support',
  resolvedProfile: { name: 'Acme Support', pictureUrl: null }
} satisfies Declared<SetWhatsappLineProfileOutput>)

const picture = withNewField({
  url: PICTURE_URL
} satisfies Declared<GetWhatsappLineProfilePictureOutput>)

const committedPicture = withNewField({
  url: PICTURE_URL
} satisfies Declared<CommitWhatsappLineProfilePictureOutput>)

const pictureUpload = withNewField({
  expiresAt: endedAt,
  formFields: { key: `pictures/${UPLOAD_ID}`, policy: 'golden-policy' },
  uploadId: UPLOAD_ID,
  uploadUrl: `${STORAGE_ORIGIN}/picture-uploads`
} satisfies Declared<CreateWhatsappLineProfilePictureUploadOutput>)

// The first bytes of a PNG file, which are what the CLI checks before it
// uploads one.
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])

const NoContentSchema = z.strictObject({})

const assignment = withNewField({
  assignedPhoneNumber: LINE_NUMBER,
  createdAt,
  email: 'ada@example.com',
  firstName: 'Ada',
  handle: USER_NUMBER,
  id: ASSIGNMENT_ID,
  lastName: 'Lovelace',
  optIn: { state: 'pending' },
  platform: 'whatsapp',
  projectId: PROJECT_ID,
  updatedAt: createdAt
})

const released = withNewField({ ...assignment, releasedAt: endedAt })

const provisioned = withNewField({
  operation: operation('resource.provision', LINE_ID),
  resource: line
})

const filteredCode = withNewField({
  handle: USER_NUMBER,
  platform: 'whatsapp',
  receivedAt: createdAt,
  resourceId: LINE_ID
})

const filteredCount = withNewField({
  count: 2,
  receivedAfter: '2026-07-01T00:00:00.000Z',
  receivedBefore: '2026-07-31T18:00:00.000Z'
})

export const PLATFORM_LINE_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: PROJECT,
    command: 'project platform whatsapp view',
    route: {
      body: withNewField({
        dedicatedLineAvailableNow: false,
        maxUserAssignments: 25,
        mode: 'shared'
      }),
      method: 'GET',
      path: `${PLATFORMS}/whatsapp`
    },
    schema: GetProjectWhatsappPlatformOutputSchema,
    shows: 'shared'
  }),
  // The 202 is the operation Photon accepted; the CLI follows it until the
  // line is ready.
  {
    args: ['--yes', ...PROJECT],
    command: 'project platform whatsapp purchase',
    document: provisioned,
    routes: [
      {
        body: {
          cancellable: true,
          createdAt,
          operationId: OPERATION_ID,
          projectId: PROJECT_ID,
          resourceType: 'cosmos_line',
          startedAt: createdAt,
          state: 'running',
          type: 'resource.provision',
          updatedAt: createdAt
        },
        headers: { location: `${PLATFORMS}/operations/${OPERATION_ID}` },
        method: 'POST',
        path: `${PLATFORMS}/whatsapp/dedicated`,
        requestBody: {},
        status: 202,
        unshown: true
      },
      {
        body: provisioned,
        method: 'GET',
        path: `${PLATFORMS}/operations/${OPERATION_ID}`
      }
    ],
    schema: GetOperationOutputSchema,
    shows: OPERATION_ID
  },
  printsResponse({
    args: [LINE_ID, '--yes', ...PROJECT],
    command: 'project platform whatsapp release',
    route: {
      body: operation('resource.release', LINE_ID),
      method: 'DELETE',
      path: `${PLATFORMS}/whatsapp/dedicated/${LINE_ID}`
    },
    schema: ReleaseWhatsappDedicatedLineOutputSchema,
    shows: OPERATION_ID
  }),
  printsResponse({
    args: [LINE_ID, ...PROJECT],
    command: 'project platform whatsapp line profile view',
    route: { body: customProfile, method: 'GET', path: LINE_PROFILE },
    schema: GetWhatsappLineProfileOutputSchema,
    shows: 'Acme Support'
  }),
  // --name alone gives custom mode, the one shape a name is in. With --yes
  // it doesn't look the line up to name it in a question.
  printsResponse({
    args: [LINE_ID, '--name', 'Acme Support', '--yes', ...PROJECT],
    command: 'project platform whatsapp line profile set',
    route: {
      body: setProfile,
      method: 'PUT',
      path: LINE_PROFILE,
      requestBody: { mode: 'custom', name: 'Acme Support' }
    },
    schema: SetWhatsappLineProfileOutputSchema,
    shows: 'Acme Support'
  }),
  printsResponse({
    args: [LINE_ID, ...PROJECT],
    command: 'project platform whatsapp line profile picture view',
    route: {
      body: picture,
      method: 'GET',
      path: `${LINE_PROFILE}/profile-picture`
    },
    schema: GetWhatsappLineProfilePictureOutputSchema,
    shows: PICTURE_URL
  }),
  {
    args: [LINE_ID, '--yes', ...PROJECT],
    command: 'project platform whatsapp line profile picture remove',
    document: {},
    routes: [
      { method: 'DELETE', path: `${LINE_PROFILE}/profile-picture`, status: 204 }
    ],
    schema: NoContentSchema,
    shows: 'Remove WhatsApp line profile picture',
    showsNoApiText: true
  },
  // Creates the upload, sends the file to its URL with every form field, and
  // commits it.
  {
    args: [LINE_ID, `${CWD}/picture.png`, '--yes', ...PROJECT],
    command: 'project platform whatsapp line profile picture set',
    document: committedPicture,
    files: { 'picture.png': PNG },
    routes: [
      {
        body: pictureUpload,
        method: 'POST',
        path: `${LINE_PROFILE}/profile-picture/uploads`,
        requestBody: { contentType: 'image/png' },
        status: 201
      },
      {
        method: 'POST',
        path: '/picture-uploads',
        requestBody: { ...pictureUpload.formFields, file: 'picture.png' },
        status: 204
      },
      {
        body: committedPicture,
        method: 'PUT',
        path: `${LINE_PROFILE}/profile-picture`,
        requestBody: { uploadId: UPLOAD_ID }
      }
    ],
    schema: CommitWhatsappLineProfilePictureOutputSchema,
    shows: PICTURE_URL
  },
  printsResponse({
    args: [LINE_ID, '--yes', ...PROJECT],
    command: 'project platform imessage release',
    route: {
      body: operation('resource.release', LINE_ID),
      method: 'DELETE',
      path: `${PLATFORMS}/imessage/dedicated/${LINE_ID}`
    },
    schema: ReleaseImessageDedicatedLineOutputSchema,
    shows: OPERATION_ID
  }),
  printsResponse({
    args: PROJECT,
    command: 'project platform whatsapp assignment list',
    route: {
      body: withNewField({ assignments: [assignment] }),
      method: 'GET',
      path: `${PLATFORMS}/whatsapp/assignments?pageSize=30`
    },
    schema: ListWhatsappSharedLineAssignmentsOutputSchema,
    shows: USER_NUMBER
  }),
  printsResponse({
    args: [
      '--handle',
      USER_NUMBER,
      '--email',
      'ada@example.com',
      '--first-name',
      'Ada',
      '--last-name',
      'Lovelace',
      '--yes',
      ...PROJECT
    ],
    command: 'project platform whatsapp assignment create',
    route: {
      body: assignment,
      method: 'POST',
      path: `${PLATFORMS}/whatsapp/assignments`,
      requestBody: {
        email: 'ada@example.com',
        firstName: 'Ada',
        handle: USER_NUMBER,
        lastName: 'Lovelace'
      },
      status: 201
    },
    schema: CreateWhatsappSharedLineAssignmentOutputSchema,
    shows: LINE_NUMBER
  }),
  printsResponse({
    args: [ASSIGNMENT_ID, ...PROJECT],
    command: 'project platform whatsapp assignment view',
    route: {
      body: assignment,
      method: 'GET',
      path: `${PLATFORMS}/whatsapp/assignments/${ASSIGNMENT_ID}`
    },
    schema: GetWhatsappSharedLineAssignmentOutputSchema,
    shows: LINE_NUMBER
  }),
  printsResponse({
    args: [ASSIGNMENT_ID, '--yes', ...PROJECT],
    command: 'project platform whatsapp assignment release',
    route: {
      body: released,
      method: 'DELETE',
      path: `${PLATFORMS}/whatsapp/assignments/${ASSIGNMENT_ID}`
    },
    schema: ReleaseWhatsappSharedLineAssignmentOutputSchema,
    shows: endedAt
  }),
  printsResponse({
    args: [SMS_NUMBER_ID, ...PROJECT],
    command: 'project platform sms line campaign view',
    route: {
      body: withNewField({
        campaign: { id: CAMPAIGN_ID, organizationId: ORGANIZATION_ID },
        eligibility: 'eligible',
        reasonCode: null,
        resourceId: SMS_NUMBER_ID,
        version: 3
      }),
      method: 'GET',
      path: `${PLATFORMS}/sms/lines/${SMS_NUMBER_ID}/campaign`
    },
    schema: GetSmsLineCampaignAssignmentOutputSchema,
    shows: CAMPAIGN_ID
  }),
  printsResponse({
    args: [
      SMS_NUMBER_ID,
      '--campaign-id',
      CAMPAIGN_ID,
      '--expected-version',
      '3',
      '--yes',
      ...PROJECT
    ],
    command: 'project platform sms line campaign set',
    route: {
      body: operation('sms.campaign.assign', SMS_NUMBER_ID),
      method: 'PUT',
      path: `${PLATFORMS}/sms/lines/${SMS_NUMBER_ID}/campaign`,
      requestBody: { campaignId: CAMPAIGN_ID, expectedVersion: 3 }
    },
    schema: AssignSmsLineCampaignOutputSchema,
    shows: OPERATION_ID
  }),
  printsResponse({
    args: [SMS_NUMBER_ID, '--expected-version', '4', '--yes', ...PROJECT],
    command: 'project platform sms line campaign clear',
    route: {
      body: operation('sms.campaign.unassign', SMS_NUMBER_ID),
      method: 'DELETE',
      path: `${PLATFORMS}/sms/lines/${SMS_NUMBER_ID}/campaign?expectedVersion=4`
    },
    schema: UnassignSmsLineCampaignOutputSchema,
    shows: OPERATION_ID
  }),
  printsResponse({
    args: PROJECT,
    command: 'project platform sms number country list',
    route: {
      body: withNewField({
        countries: [
          withNewField({
            callingCode: '+1',
            countryCode: 'US',
            displayName: 'United States'
          })
        ]
      }),
      method: 'GET',
      path: `${PLATFORMS}/sms/numbers/countries`
    },
    schema: ListNumberCountriesOutputSchema,
    shows: 'United States'
  }),
  printsResponse({
    args: ['--country-code', 'US', ...PROJECT],
    command: 'project platform sms number area-code list',
    route: {
      body: withNewField({ areaCodes: ['415', '628'], countryCode: 'US' }),
      method: 'GET',
      path: `${PLATFORMS}/sms/numbers/area-codes?countryCode=US`
    },
    schema: ListNumberAreaCodesOutputSchema,
    shows: '628'
  }),
  // The filters are flags, and --limit and --page-token page the list.
  printsResponse({
    args: [
      '--platform',
      'whatsapp',
      '--received-after',
      '2026-07-01T00:00:00.000Z',
      '--limit',
      '1',
      '--page-token',
      'page-2',
      ...PROJECT
    ],
    command: 'project platform filtered-otp list',
    route: {
      body: withNewField({
        filteredVerificationCodes: [filteredCode],
        nextPageToken: 'page-3'
      }),
      method: 'GET',
      path: `${PLATFORMS}/filtered-otp?platform=whatsapp&receivedAfter=2026-07-01T00%3A00%3A00.000Z&pageSize=1&pageToken=page-2`
    },
    schema: ListFilteredVerificationCodesOutputSchema,
    shows: USER_NUMBER
  }),
  printsResponse({
    args: [
      '--platform',
      'whatsapp',
      '--received-after',
      '2026-07-01T00:00:00.000Z',
      ...PROJECT
    ],
    command: 'project platform filtered-otp count',
    route: {
      body: filteredCount,
      method: 'GET',
      path: `${PLATFORMS}/filtered-otp/count?platform=whatsapp&receivedAfter=2026-07-01T00%3A00%3A00.000Z`
    },
    schema: CountFilteredVerificationCodesOutputSchema,
    shows: '2'
  }),
  printsResponse({
    args: [LINE_ID, ...PROJECT],
    command: 'project platform resource filtered-otp list',
    route: {
      body: withNewField({ filteredVerificationCodes: [filteredCode] }),
      method: 'GET',
      path: `${PLATFORMS}/resources/${LINE_ID}/filtered-otp?pageSize=30`
    },
    schema: ListResourceFilteredVerificationCodesOutputSchema,
    shows: USER_NUMBER
  }),
  printsResponse({
    args: [LINE_ID, ...PROJECT],
    command: 'project platform resource filtered-otp count',
    route: {
      body: filteredCount,
      method: 'GET',
      path: `${PLATFORMS}/resources/${LINE_ID}/filtered-otp/count`
    },
    schema: CountResourceFilteredVerificationCodesOutputSchema,
    shows: '2'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project platform whatsapp-business account phone-number list',
    route: {
      body: withNewField({
        phoneNumbers: [
          withNewField({
            displayName: 'Acme Support',
            ownership: 'photon',
            phoneNumber: LINE_NUMBER,
            phoneNumberId: '106540352242922'
          })
        ],
        wabaId: '102290129340398'
      }),
      method: 'GET',
      path: `${PLATFORMS}/whatsapp-business/account/phone-numbers?pageSize=30`
    },
    schema: ListWhatsappAccountPhoneNumbersOutputSchema,
    shows: 'Acme Support'
  }),
  printsResponse({
    args: ['--yes', ...PROJECT],
    command: 'project platform whatsapp-business account disconnect',
    route: {
      body: operation('whatsapp.account.disconnect', LINE_ID),
      method: 'DELETE',
      path: `${PLATFORMS}/whatsapp-business/account`
    },
    schema: DisconnectWhatsappBusinessAccountOutputSchema,
    shows: OPERATION_ID
  })
]
