import { writeFile } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type {
  CreateTenDlcCampaignOutput,
  GetTenDlcBrandOtpOutput,
  GetTenDlcBrandOutput,
  GetTenDlcCampaignOutput,
  ListTenDlcBrandsOutput,
  ListTenDlcCampaignsOutput,
  ListTenDlcCampaignUseCasesOutput
} from '@photon-ai/api'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

interface CapturedRequest {
  body: unknown
  headers: IncomingHttpHeaders
  method: string
  pathname: string
  search: string
}

const servers: ReturnType<typeof createServer>[] = []
const timestamp = '2026-08-09T08:00:00.000Z'
const brandId = 'pho_brd_01h455vb4pex5vsknk084sn02q'
const campaignId = 'pho_cmp_01h455vb4pex5vsknk084sn02q'

const profileInput = {
  address: {
    city: 'San Francisco',
    postalCode: '94105',
    state: 'ca',
    street: '1 Market Street'
  },
  companyName: 'Photon Labs, Inc.',
  displayName: 'Photon',
  ein: '123456789',
  email: 'registration@example.com',
  entityType: 'private_profit',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phone: '+14155550123',
  supportEmail: 'support@example.com',
  type: 'organization',
  vertical: 'technology',
  website: 'https://example.com'
}

const redactedBrand = () =>
  ({
    capabilities: { canResubmit: false, editableFields: [] },
    createdAt: timestamp,
    failureReasons: [],
    feedback: [],
    id: brandId,
    profile: {
      address: {
        city: 'San Francisco',
        postalCode: '94105',
        state: 'CA',
        street: '1 Market Street'
      },
      companyName: 'Photon Labs, Inc.',
      displayName: 'Photon',
      einLast4: '6789',
      email: 'registration@example.com',
      entityType: 'private_profit',
      firstName: 'Ada',
      lastName: 'Lovelace',
      phoneLast4: '0123',
      supportEmail: 'support@example.com',
      type: 'organization',
      vertical: 'technology',
      website: 'https://example.com/'
    },
    status: 'registration_pending',
    updatedAt: timestamp
  }) satisfies Declared<GetTenDlcBrandOutput>

const otpStatus = (
  status: Declared<NonNullable<GetTenDlcBrandOtpOutput>>['status']
) =>
  ({
    attemptsRemaining: 3,
    brandId,
    expiresAt: '2026-08-09T08:10:00.000Z',
    phoneLast4: '0123',
    retryAfterSeconds: 30,
    status
  }) satisfies Declared<GetTenDlcBrandOtpOutput>

const campaignInput = {
  description:
    'Example Company sends requested account alerts to registered customers.',
  embeddedLinkSample: 'https://example.com/account',
  embeddedLinks: true,
  embeddedPhoneNumbers: false,
  messageFlow:
    'Customers opt in on the account page. Messages identify Example Company and explain HELP and STOP.',
  name: 'Account alerts',
  privacyPolicyUrl: 'https://example.com/privacy',
  sampleMessages: [
    'Example Company: Your requested alert is ready. Reply STOP to opt out.',
    'Example Company: Review your alert. Reply HELP for help or STOP to opt out.'
  ] as const,
  subscriberHelp: true,
  subscriberOptIn: true,
  subscriberOptOut: true,
  termsAndConditionsAccepted: true,
  termsAndConditionsUrl: 'https://example.com/terms',
  useCases: ['ACCOUNT_NOTIFICATION', 'MARKETING']
}

const correctionInput = {
  appealReason:
    'The representative samples now identify Example Company and explain STOP.'
}

const campaignResponse = () =>
  ({
    brandId,
    capabilities: {
      canResubmit: true,
      editableFields: ['name', 'sampleMessages']
    },
    createdAt: timestamp,
    currentStep: null,
    description: campaignInput.description,
    embeddedLinkSample: campaignInput.embeddedLinkSample,
    embeddedLinks: true,
    embeddedPhoneNumbers: false,
    etag: 'campaign-v1',
    failureReasons: [],
    hasUnsubmittedChanges: false,
    helpKeywords: ['HELP'],
    helpMessage: 'Contact Example Company for support.',
    id: campaignId,
    messageFlow: campaignInput.messageFlow,
    name: campaignInput.name,
    optInKeywords: ['START'],
    optInMessage: 'Example Company: You are subscribed.',
    optOutKeywords: ['STOP'],
    optOutMessage: 'Example Company: You are unsubscribed.',
    privacyPolicyUrl: campaignInput.privacyPolicyUrl,
    readyAt: timestamp,
    reviewRevision: null,
    revision: 1,
    sampleMessages: [...campaignInput.sampleMessages],
    status: 'ready',
    statusMessage: 'Ready',
    submittedAt: timestamp,
    submittedRevision: 1,
    subscriberHelp: true,
    subscriberOptIn: true,
    subscriberOptOut: true,
    termsAndConditionsAccepted: true,
    termsAndConditionsUrl: campaignInput.termsAndConditionsUrl,
    updatedAt: timestamp,
    useCases: campaignInput.useCases
  }) satisfies Declared<GetTenDlcCampaignOutput>

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const serialized = Buffer.concat(chunks).toString('utf8')
  return serialized.length === 0 ? undefined : JSON.parse(serialized)
}

const writeJson = (
  response: ServerResponse,
  body: unknown,
  status: number,
  headers: Record<string, string> = {}
): void => {
  response.writeHead(status, {
    'content-type': 'application/json',
    'x-request-id': 'request_10dlc_integration',
    ...headers
  })
  response.end(body === undefined ? undefined : JSON.stringify(body))
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
    )
  )
})

describe('generated org 10DLC SDK integration', () => {
  test('uses all brand and campaign routes with exact auth, pagination, bodies, and idempotency', async () => {
    const captured: CapturedRequest[] = []
    const serverErrors: string[] = []
    let campaignCreateAttempts = 0
    let origin = ''
    const server = createServer(async (request, response) => {
      try {
        const url = new URL(request.url ?? '/', origin)
        const method = request.method ?? 'GET'
        captured.push({
          body: await readBody(request),
          headers: request.headers,
          method,
          pathname: url.pathname,
          search: url.search
        })

        const collectionPath =
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands'
        const itemPath = `${collectionPath}/${brandId}`
        const otpPath = `${itemPath}/otp`
        const campaignCreatePath = `${itemPath}/campaigns`
        const campaignCollectionPath =
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns'
        const campaignItemPath = `${campaignCollectionPath}/${campaignId}`
        const campaignCorrectionPath = `${campaignItemPath}/resubmit`
        const campaignUseCasePath =
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaign-use-cases'
        if (url.pathname === collectionPath && method === 'GET') {
          writeJson(
            response,
            {
              items: [
                {
                  createdAt: timestamp,
                  id: brandId,
                  profile: {
                    displayName: 'Photon',
                    entityType: 'private_profit',
                    type: 'organization'
                  },
                  status: 'registration_pending',
                  updatedAt: timestamp
                }
              ],
              nextPageToken: 'next-page'
            } satisfies Declared<ListTenDlcBrandsOutput>,
            200
          )
          return
        }
        if (url.pathname === collectionPath && method === 'POST') {
          writeJson(response, redactedBrand(), 202)
          return
        }
        if (url.pathname === itemPath && method === 'GET') {
          writeJson(response, redactedBrand(), 200)
          return
        }
        if (url.pathname === itemPath && method === 'PATCH') {
          writeJson(response, redactedBrand(), 202)
          return
        }
        if (url.pathname === otpPath && method === 'GET') {
          writeJson(response, otpStatus('pending'), 200)
          return
        }
        if (url.pathname === otpPath && method === 'POST') {
          writeJson(response, otpStatus('sent'), 202)
          return
        }
        if (url.pathname === otpPath && method === 'PUT') {
          writeJson(response, otpStatus('verified'), 200)
          return
        }
        if (url.pathname === campaignCreatePath && method === 'POST') {
          campaignCreateAttempts += 1
          if (campaignCreateAttempts === 1) {
            writeJson(
              response,
              {
                retryAfterSeconds: 2,
                status: 'pending'
              } satisfies Declared<CreateTenDlcCampaignOutput>,
              202
            )
            return
          }
          writeJson(response, campaignResponse(), 202, {
            location: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns/${campaignId}`
          })
          return
        }
        if (url.pathname === campaignCollectionPath && method === 'GET') {
          writeJson(
            response,
            {
              items: [campaignResponse()],
              nextPageToken: 'campaign-next'
            } satisfies Declared<ListTenDlcCampaignsOutput>,
            200
          )
          return
        }
        if (url.pathname === campaignItemPath && method === 'GET') {
          writeJson(response, campaignResponse(), 200)
          return
        }
        if (url.pathname === campaignItemPath && method === 'PATCH') {
          writeJson(response, campaignResponse(), 202)
          return
        }
        if (url.pathname === campaignCorrectionPath && method === 'POST') {
          writeJson(response, campaignResponse(), 202)
          return
        }
        if (url.pathname === campaignUseCasePath && method === 'GET') {
          writeJson(
            response,
            {
              items: [
                {
                  code: 'ACCOUNT_NOTIFICATION',
                  description: 'Messages about a customer account.',
                  displayName: 'Account Notification'
                }
              ],
              maximumUseCases: 5,
              minimumUseCases: 1
            } satisfies Declared<ListTenDlcCampaignUseCasesOutput>,
            200
          )
          return
        }
        writeJson(response, { code: 'NOT_FOUND' }, 404)
      } catch (error) {
        serverErrors.push(
          error instanceof Error ? error.message : String(error)
        )
        writeJson(response, { code: 'INTERNAL_SERVER_ERROR' }, 500)
      }
    })
    servers.push(server)
    expectPinnedApiRequests(server)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address() as AddressInfo
    origin = `http://127.0.0.1:${address.port.toString()}`
    const authenticated = await createAuthenticatedConfig('user_ada', origin)
    const profilePath = join(authenticated.configDirectory, 'profile.json')
    const patchPath = join(authenticated.configDirectory, 'patch.json')
    const campaignPath = join(authenticated.configDirectory, 'campaign.json')
    const correctionPath = join(
      authenticated.configDirectory,
      'correction.json'
    )
    await writeFile(profilePath, JSON.stringify(profileInput), { mode: 0o600 })
    await writeFile(
      patchPath,
      JSON.stringify({ displayName: 'Photon SDK', type: 'organization' }),
      { mode: 0o600 }
    )
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    await writeFile(correctionPath, JSON.stringify(correctionInput), {
      mode: 0o600
    })
    let pollingNow = 0
    const invoke = async (args: string[]): Promise<Record<string, unknown>> => {
      const stderr = collector()
      const stdout = collector()
      const exitCodes: number[] = []
      await runCli(
        [...args, '--org', 'pho_org_00000000000000000000000001', '--json'],
        {
          baseUrl: origin,
          clock: {
            now: () => pollingNow,
            sleep: (durationMilliseconds) => {
              pollingNow += durationMilliseconds
              return Promise.resolve()
            },
            wallNow: () => TEST_NOW + pollingNow
          },
          configDirectory: authenticated.configDirectory,
          deviceScope: unusedDeviceScope(),
          now: () => TEST_NOW,
          platform: 'linux',
          setExitCode: (exitCode) => exitCodes.push(exitCode),
          stderr,
          stdout
        }
      )
      expect(
        exitCodes,
        `${stderr.value()}\n${serverErrors.join('\n')}`
      ).toEqual([])
      expect(stderr.value()).toBe('')
      return JSON.parse(stdout.value()) as Record<string, unknown>
    }

    await invoke([
      'org',
      '10dlc',
      'brand',
      'list',
      '--limit',
      '2',
      '--page-token',
      'cursor-1',
      '--status',
      'draft'
    ])
    await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--profile-file',
      profilePath,
      '--yes',
      '--idempotency-key',
      'sdk-create'
    ])
    await invoke(['org', '10dlc', 'brand', 'view', brandId])
    await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      patchPath,
      '--yes',
      '--idempotency-key',
      'sdk-edit'
    ])
    await invoke(['org', '10dlc', 'brand', 'otp', 'view', brandId])
    await invoke([
      'org',
      '10dlc',
      'brand',
      'otp',
      'send',
      brandId,
      '--yes',
      '--idempotency-key',
      'sdk-otp-send'
    ])
    await invoke([
      'org',
      '10dlc',
      'brand',
      'otp',
      'verify',
      brandId,
      '--code',
      'AB1234',
      '--idempotency-key',
      'sdk-otp-verify',
      '--yes'
    ])
    await invoke([
      'org',
      '10dlc',
      'campaign',
      'list',
      '--brand-id',
      brandId,
      '--limit',
      '5',
      '--page-token',
      'campaign-cursor',
      '--status',
      'awaiting_brand_qualification',
      '--use-case',
      'MARKETING',
      '--use-case',
      'ACCOUNT_NOTIFICATION'
    ])
    await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'sdk-campaign-create'
    ])
    await invoke(['org', '10dlc', 'campaign', 'view', campaignId])
    await invoke([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--yes',
      '--etag',
      'campaign-v1',
      '--name',
      'Priority account alerts',
      '--sample-message',
      campaignInput.sampleMessages[0],
      '--sample-message',
      campaignInput.sampleMessages[1],
      '--idempotency-key',
      'sdk-campaign-edit'
    ])
    await invoke([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--resubmit-file',
      correctionPath,
      '--yes',
      '--idempotency-key',
      'sdk-campaign-correct'
    ])
    await invoke(['org', '10dlc', 'campaign', 'use-case', 'list'])

    expect(captured).toHaveLength(14)
    expect(
      captured.map(({ body, headers, method, pathname, search }) => ({
        authorization: headers.authorization,
        body,
        idempotencyKey: headers['idempotency-key'],
        ifMatch: headers['if-match'],
        method,
        pathname,
        search
      }))
    ).toEqual([
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname:
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands',
        search: '?pageSize=2&pageToken=cursor-1&status=draft'
      },
      {
        authorization: 'Bearer project-access-token',
        body: {
          profile: {
            ...profileInput,
            address: { ...profileInput.address, state: 'CA' },
            ein: '12-3456789',
            website: 'https://example.com/'
          }
        },
        idempotencyKey: 'sdk-create',
        ifMatch: undefined,
        method: 'POST',
        pathname:
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands',
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: {
          profile: { displayName: 'Photon SDK', type: 'organization' }
        },
        idempotencyKey: 'sdk-edit',
        ifMatch: undefined,
        method: 'PATCH',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}/otp`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: 'sdk-otp-send',
        ifMatch: undefined,
        method: 'POST',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}/otp`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: { otpPin: 'AB1234' },
        idempotencyKey: 'sdk-otp-verify',
        ifMatch: undefined,
        method: 'PUT',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}/otp`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname:
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns',
        search: `?pageSize=5&brandId=${brandId}&pageToken=campaign-cursor&status=awaiting_brand_qualification&useCases=ACCOUNT_NOTIFICATION%2CMARKETING`
      },
      {
        authorization: 'Bearer project-access-token',
        body: campaignInput,
        idempotencyKey: 'sdk-campaign-create',
        ifMatch: undefined,
        method: 'POST',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}/campaigns`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: campaignInput,
        idempotencyKey: 'sdk-campaign-create',
        ifMatch: undefined,
        method: 'POST',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/brands/${brandId}/campaigns`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns/${campaignId}`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: {
          name: 'Priority account alerts',
          sampleMessages: campaignInput.sampleMessages
        },
        idempotencyKey: 'sdk-campaign-edit',
        ifMatch: '"campaign-v1"',
        method: 'PATCH',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns/${campaignId}`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: correctionInput,
        idempotencyKey: 'sdk-campaign-correct',
        ifMatch: '"campaign-v1"',
        method: 'POST',
        pathname: `/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaigns/${campaignId}/resubmit`,
        search: ''
      },
      {
        authorization: 'Bearer project-access-token',
        body: undefined,
        idempotencyKey: undefined,
        ifMatch: undefined,
        method: 'GET',
        pathname:
          '/v1/organizations/pho_org_00000000000000000000000001/10dlc/campaign-use-cases',
        search: ''
      }
    ])
  })
})
