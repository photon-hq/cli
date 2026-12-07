import {
  AssignSmsLineCampaignOutputSchema,
  CountFilteredVerificationCodesOutputSchema,
  CountResourceFilteredVerificationCodesOutputSchema,
  CreateWhatsappSharedLineAssignmentOutputSchema,
  DisconnectWhatsappBusinessAccountOutputSchema,
  GetOperationOutputSchema,
  GetProjectWhatsappPlatformOutputSchema,
  GetSmsLineCampaignAssignmentOutputSchema,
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
  UnassignSmsLineCampaignOutputSchema
} from '@photon-ai/api-public'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

// The platforms commands generated from the contract: WhatsApp lines and
// shared-line assignments, releasing a dedicated iMessage line, an SMS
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
