import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { ApiError } from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type {
  CreateTenDlcCampaignOutput,
  GetAccountOutput,
  GetTenDlcBrandOutput,
  GetTenDlcCampaignFeesOutput,
  GetTenDlcCampaignOutput,
  ListTenDlcCampaignsOutput,
  ListTenDlcCampaignUseCasesOutput,
  ResubmitTenDlcCampaignOutput,
  UpdateTenDlcCampaignOutput
} from '#sdk-operations'
import type { AccountScope } from '../src/account/service.ts'
import type { PollClock } from '../src/auth/device-flow.ts'
import type { ReadableInput } from '../src/core/input.ts'
import { CliOutput } from '../src/core/output.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import type { OrganizationScope } from '../src/organization/service.ts'
import {
  selectTenDlcCampaign,
  tenDlcCampaignDetails,
  tenDlcCampaignTable
} from '../src/organization/ten-dlc-campaign-presenter.ts'
import type { TenDlcScope } from '../src/organization/ten-dlc-service.ts'
import type { Declared } from './golden/support.ts'
import { printed } from './help-support.ts'
import {
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  ONLY_ORGANIZATION_LINE,
  singleOrganizationList,
  TEST_NOW,
  terminalInvoker,
  unusedDeviceScope
} from './project-test-support.ts'
import { US_COUNTRY } from './ten-dlc-test-support.ts'

const timestamp = '2026-08-09T08:00:00.000Z'
const brandId = 'pho_brd_01h455vb4pex5vsknk084sn02q'
const campaignId = 'pho_cmp_01h455vb4pex5vsknk084sn02q'
const OPERATION_ID_PATTERN = /^op_/u
const SHA256_PATTERN = /^[a-f0-9]{64}$/u

const campaignInput = {
  description:
    'SENTINEL-DESCRIPTION Example Company sends requested account alerts to its customers.',
  embeddedLinkSample: 'https://example.com/account',
  embeddedLinks: true,
  embeddedPhoneNumbers: false,
  messageFlow:
    'SENTINEL-FLOW Customers opt in on the Example Company account page. Messages identify the company and explain HELP and STOP.',
  name: 'Account alerts',
  privacyPolicyUrl: 'https://example.com/privacy',
  sampleMessages: [
    'SENTINEL-SAMPLE-ONE Example Company: Your requested alert is ready. Reply HELP for help or STOP to opt out.',
    'SENTINEL-SAMPLE-TWO Example Company: Review the requested alert at https://example.com/account. Reply STOP to opt out.'
  ],
  subscriberHelp: true,
  subscriberOptIn: true,
  subscriberOptOut: true,
  termsAndConditionsAccepted: true,
  termsAndConditionsUrl: 'https://example.com/terms',
  useCases: ['ACCOUNT_NOTIFICATION']
} as const

const correctionInput = {
  appealReason:
    'SENTINEL-APPEAL The replacement samples identify Example Company and provide clear opt-out instructions.'
}

const FUTURE_FIELD = { futureField: 'must-not-leak' }

const accountFixture = {
  accountId: 'account_123',
  createdAt: timestamp,
  deletedAt: null,
  email: 'ada@example.test',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phoneNumber: null,
  phoneVerifiedAt: null,
  pictureUrl: 'https://images.example.test/ada.png',
  updatedAt: timestamp
} satisfies Declared<GetAccountOutput>

const brandOutput = (profileType: 'organization' | 'sole_proprietor') =>
  ({
    capabilities: { canResubmit: false, editableFields: [] },
    createdAt: timestamp,
    failureReasons: [],
    feedback: [],
    id: brandId,
    profile:
      profileType === 'organization'
        ? {
            address: {
              city: 'San Francisco',
              ...US_COUNTRY,
              postalCode: '94105',
              state: 'CA',
              street: '1 Market Street'
            },
            companyName: 'Example Company, Inc.',
            displayName: 'Example Company',
            einLast4: '6789',
            email: 'registration@example.com',
            entityType: 'private_profit',
            firstName: 'Ada',
            lastName: 'Lovelace',
            phoneLast4: '0123',
            supportEmail: 'support@example.com',
            type: 'organization',
            vertical: 'technology',
            website: 'https://example.com'
          }
        : {
            address: {
              city: 'Oakland',
              ...US_COUNTRY,
              postalCode: '94612',
              state: 'CA',
              street: '1 Broadway'
            },
            displayName: 'Ada Consulting',
            email: 'ada@example.com',
            firstName: 'Ada',
            lastName: 'Lovelace',
            phoneLast4: '0123',
            supportEmail: 'support@ada.example',
            type: 'sole_proprietor',
            vertical: 'professional'
          },
    status: 'registered',
    updatedAt: timestamp
  }) satisfies Declared<GetTenDlcBrandOutput>

const campaign = (
  status: Declared<NonNullable<GetTenDlcCampaignOutput>>['status'] = 'ready'
) =>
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
    failureReasons:
      status === 'action_required'
        ? [{ message: 'Representative samples need updates.' }]
        : [],
    ...FUTURE_FIELD,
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
    reviewRevision: null,
    revision: 1,
    statusMessage: 'Current campaign status',
    submittedRevision: 1,
    termsAndConditionsUrl: campaignInput.termsAndConditionsUrl,
    ...(status === 'ready' ? { readyAt: timestamp } : {}),
    sampleMessages: [...campaignInput.sampleMessages],
    status,
    ...(status === 'action_required'
      ? {
          statusReason: {
            code: 'sample_issue',
            message: 'Representative samples need updates.'
          }
        }
      : {}),
    submittedAt: timestamp,
    subscriberHelp: true,
    subscriberOptIn: true,
    subscriberOptOut: true,
    termsAndConditionsAccepted: true,
    updatedAt: timestamp,
    useCases: [...campaignInput.useCases]
  }) satisfies Declared<NonNullable<GetTenDlcCampaignOutput>>

const pendingCampaign = {
  retryAfterSeconds: 2,
  status: 'pending'
} satisfies Declared<CreateTenDlcCampaignOutput>

type AccountMethod<Name extends keyof TenDlcScope> = NonNullable<
  TenDlcScope[Name]
>

const campaignFees = {
  campaignMonthly: { amountCentsDecimal: '1500', currency: 'USD' },
  campaignRegistration: { amountCentsDecimal: '2000', currency: 'USD' }
} satisfies Declared<GetTenDlcCampaignFeesOutput>

const campaignMocks = (
  brandProfileType: 'organization' | 'sole_proprietor' = 'organization'
) => {
  const getTenDlcCampaignFees = vi.fn<AccountMethod<'getTenDlcCampaignFees'>>(
    () => Promise.resolve(campaignFees)
  )
  const listTenDlcCampaigns = vi.fn<AccountMethod<'listTenDlcCampaigns'>>(() =>
    Promise.resolve({
      items: [campaign()],
      nextPageToken: 'next-campaign'
    } satisfies Declared<ListTenDlcCampaignsOutput>)
  )
  const getTenDlcCampaign = vi.fn<AccountMethod<'getTenDlcCampaign'>>(() =>
    Promise.resolve(
      campaign('action_required') satisfies Declared<GetTenDlcCampaignOutput>
    )
  )
  const getTenDlcBrand = vi.fn<AccountMethod<'getTenDlcBrand'>>(() =>
    Promise.resolve(brandOutput(brandProfileType))
  )
  const createTenDlcCampaign = vi.fn<AccountMethod<'createTenDlcCampaign'>>(
    () =>
      Promise.resolve(campaign() satisfies Declared<CreateTenDlcCampaignOutput>)
  )
  const resubmitTenDlcCampaign = vi.fn<AccountMethod<'resubmitTenDlcCampaign'>>(
    () =>
      Promise.resolve(
        campaign('submitted') satisfies Declared<ResubmitTenDlcCampaignOutput>
      )
  )
  const updateTenDlcCampaign = vi.fn<AccountMethod<'updateTenDlcCampaign'>>(
    () =>
      Promise.resolve(campaign() satisfies Declared<UpdateTenDlcCampaignOutput>)
  )
  const listTenDlcCampaignUseCases = vi.fn<
    AccountMethod<'listTenDlcCampaignUseCases'>
  >(() =>
    Promise.resolve({
      items: [
        {
          code: 'ACCOUNT_NOTIFICATION',
          description: 'Messages about a customer account.',
          displayName: 'Account Notification'
        },
        {
          code: 'MARKETING',
          description: 'Promotional messages about products or services.',
          displayName: 'Marketing'
        }
      ],
      maximumUseCases: 5,
      minimumUseCases: 1
    } satisfies Declared<ListTenDlcCampaignUseCasesOutput>)
  )
  const scope = {
    commitProfilePicture: vi.fn(),
    createProfilePictureUpload: vi.fn(),
    createTenDlcCampaign,
    get: vi.fn(() => Promise.resolve(accountFixture)),
    getTenDlcBrand,
    getTenDlcCampaign,
    getTenDlcCampaignFees,
    listOrganizations: vi.fn(singleOrganizationList),
    listTenDlcCampaigns,
    listTenDlcCampaignUseCases,
    resetProfilePicture: vi.fn(),
    resubmitTenDlcCampaign,
    update: vi.fn(),
    updateTenDlcCampaign
  } as unknown as AccountScope & OrganizationScope
  return {
    scope,
    spies: {
      createTenDlcCampaign,
      getTenDlcBrand,
      getTenDlcCampaign,
      getTenDlcCampaignFees,
      listTenDlcCampaigns,
      listTenDlcCampaignUseCases,
      resubmitTenDlcCampaign,
      updateTenDlcCampaign
    }
  }
}

const pipedInput = (value: string): ReadableInput => {
  const input = Readable.from([value]) as ReadableInput
  input.isTTY = false
  return input
}

const interactiveInput = (values: string[]): ReadableInput => {
  const input = Readable.from(
    values.map((value) => `${value}\n`)
  ) as ReadableInput
  input.isTTY = true
  return input
}

const campaignApiError = (status: number, code: string): ApiError =>
  new ApiError('campaign request failed', {
    body: { code, detail: 'The campaign request was rejected.' },
    headers: new Headers(),
    operationId: 'campaignOperation',
    status
  })

const campaignClock = (
  advance: (requestedMilliseconds: number) => number = (duration) => duration
): PollClock & { sleeps: number[] } => {
  let currentMilliseconds = 0
  const sleeps: number[] = []
  return {
    now: () => currentMilliseconds,
    sleep: (durationMilliseconds) => {
      sleeps.push(durationMilliseconds)
      currentMilliseconds += advance(durationMilliseconds)
      return Promise.resolve()
    },
    sleeps,
    wallNow: () => TEST_NOW + currentMilliseconds
  }
}

const interruptedCampaignClock = (): PollClock => ({
  now: () => 0,
  sleep: () =>
    Promise.reject(new DOMException('Command interrupted.', 'AbortError')),
  wallNow: () => TEST_NOW
})

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('org 10DLC campaign CLI', () => {
  test('registers the complete campaign and use-case help tree', async () => {
    const lines: string[] = []
    lines.push(await printed(['org', '10dlc', '--help']))
    lines.push(await printed(['org', '10dlc', 'campaign', '--help']))
    lines.push(await printed(['org', '10dlc', 'campaign', 'list', '--help']))
    lines.push(await printed(['org', '10dlc', 'campaign', 'create', '--help']))
    lines.push(await printed(['org', '10dlc', 'campaign', 'edit', '--help']))
    lines.push(
      await printed(['org', '10dlc', 'campaign', 'resubmit', '--help'])
    )
    lines.push(
      await printed(['org', '10dlc', 'campaign', 'use-case', '--help'])
    )

    const help = lines.join('\n')
    for (const value of [
      'campaign',
      'resubmit',
      'create',
      'edit',
      'list',
      'use-case',
      'view',
      '--brand-id',
      '--campaign-file',
      '--resubmit-file',
      '--idempotency-key',
      '--name',
      '--sample-message'
    ]) {
      expect(help).toContain(value)
    }
    expect(help).not.toContain('delete')
    expect(
      await printed(['org', '10dlc', 'campaign', 'resubmit', '--help'])
    ).toContain('--etag')
  })

  test('ends a campaign list that has more pages with the next page command on stderr', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope } = campaignMocks()
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli(
      [
        'org',
        '10dlc',
        'campaign',
        'list',
        '--brand-id',
        brandId,
        '--limit',
        '10'
      ],
      {
        accountScope: scope,
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        organizationScope: scope,
        platform: 'linux',
        projectScope: asProjectScope({}),
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )

    expect(exitCodes).toEqual([])
    expect(stdout.value()).toContain(campaignInput.name)
    expect(stdout.value()).not.toContain('More results')
    expect(stderr.value()).toBe(
      `More results: ${CLI_NAME} org 10dlc campaign list --brand-id ${brandId} --limit 10 --org pho_org_00000000000000000000000001 --page-token next-campaign\n`
    )
  })

  test('lists, views, and discovers use cases with stable projections', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope
      }
    )

    const listed = await invoke([
      'org',
      '10dlc',
      'campaign',
      'list',
      '--brand-id',
      brandId,
      '--limit',
      '10',
      '--page-token',
      'cursor-1',
      '--status',
      'awaiting_brand_verification',
      '--use-case',
      'MARKETING',
      '--use-case',
      'ACCOUNT_NOTIFICATION'
    ])
    expect(JSON.parse(listed.stdout)).toMatchObject({
      campaigns: [
        { brandId, campaignId, name: campaignInput.name, status: 'ready' }
      ],
      nextPageToken: 'next-campaign'
    })
    expect(listed.stdout).not.toContain('must-not-leak')
    expect(spies.listTenDlcCampaigns).toHaveBeenCalledWith(
      {
        path: {
          organizationId: 'pho_org_00000000000000000000000001'
        },
        query: {
          brandId,
          pageSize: 10,
          pageToken: 'cursor-1',
          status: 'awaiting_brand_verification',
          useCases: 'ACCOUNT_NOTIFICATION,MARKETING'
        }
      },
      undefined
    )

    const viewed = await invoke([
      'org',
      '10dlc',
      'campaign',
      'view',
      campaignId
    ])
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      campaign: {
        campaignId,
        status: 'action_required',
        statusReason: {
          code: 'sample_issue',
          message: 'Representative samples need updates.'
        }
      }
    })

    const catalog = await invoke([
      'org',
      '10dlc',
      'campaign',
      'use-case',
      'list'
    ])
    expect(JSON.parse(catalog.stdout)).toEqual({
      maximumUseCases: 5,
      minimumUseCases: 1,
      useCases: [
        {
          code: 'ACCOUNT_NOTIFICATION',
          description: 'Messages about a customer account.',
          displayName: 'Account Notification'
        },
        {
          code: 'MARKETING',
          description: 'Promotional messages about products or services.',
          displayName: 'Marketing'
        }
      ]
    })
    expect(spies.getTenDlcCampaign).toHaveBeenCalledOnce()
    expect(spies.listTenDlcCampaignUseCases).toHaveBeenCalledOnce()
  })

  test('creates from a file and corrects from --resubmit-file -', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const campaignPath = join(authenticated.configDirectory, 'campaign.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope
      }
    )

    const created = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-create'
    ])
    expect(JSON.parse(created.stdout)).toMatchObject({
      campaign: { campaignId, status: 'ready' }
    })
    expect(spies.createTenDlcCampaign).toHaveBeenCalledWith(
      {
        body: campaignInput,
        headers: { idempotencyKey: 'campaign-create' },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )

    const invokeCorrection = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: pipedInput(JSON.stringify(correctionInput))
      }
    )
    const corrected = await invokeCorrection([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--resubmit-file',
      '-',
      '--yes',
      '--idempotency-key',
      'campaign-correct'
    ])
    expect(JSON.parse(corrected.stdout)).toMatchObject({
      campaign: { campaignId, status: 'submitted' }
    })
    expect(spies.resubmitTenDlcCampaign).toHaveBeenCalledWith(
      {
        body: correctionInput,
        headers: {
          'If-Match': '"campaign-v1"',
          idempotencyKey: 'campaign-correct'
        },
        path: {
          campaignId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('edits the caller-owned name or complete representative-message set', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.updateTenDlcCampaign
      .mockResolvedValueOnce({
        ...campaign(),
        name: 'Critical account alerts'
      } satisfies Declared<UpdateTenDlcCampaignOutput>)
      .mockResolvedValueOnce(
        campaign() satisfies Declared<UpdateTenDlcCampaignOutput>
      )
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const renamed = await invoke([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--yes',
      '--etag',
      'campaign-v1',
      '--name',
      '  Critical account alerts  ',
      '--idempotency-key',
      'campaign-rename'
    ])
    expect(JSON.parse(renamed.stdout)).toMatchObject({
      campaign: { campaignId, name: 'Critical account alerts' }
    })
    expect(spies.updateTenDlcCampaign).toHaveBeenNthCalledWith(
      1,
      {
        body: { name: 'Critical account alerts' },
        headers: {
          'If-Match': '"campaign-v1"',
          idempotencyKey: 'campaign-rename'
        },
        path: {
          campaignId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )

    const replacementSamples = [
      'Example Company: Your critical account alert is ready. Reply STOP to opt out.',
      'Example Company: Review your critical alert. Reply HELP for help or STOP to opt out.'
    ] as const
    const updatedSamples = await invoke([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--yes',
      '--etag',
      'campaign-v1',
      '--sample-message',
      replacementSamples[0],
      '--sample-message',
      replacementSamples[1],
      '--idempotency-key',
      'campaign-samples'
    ])
    expect(JSON.parse(updatedSamples.stdout)).toMatchObject({
      campaign: { campaignId }
    })
    expect(spies.updateTenDlcCampaign).toHaveBeenNthCalledWith(
      2,
      {
        body: { sampleMessages: replacementSamples },
        headers: {
          'If-Match': '"campaign-v1"',
          idempotencyKey: 'campaign-samples'
        },
        path: {
          campaignId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('sends an --update-file Merge Patch as the body with --etag in If-Match', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: pipedInput(
          JSON.stringify({
            embeddedLinkSample: null,
            name: ' Merged account alerts '
          })
        )
      }
    )

    const edited = await invoke([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--yes',
      '--etag',
      'cmp:01h455vb:2',
      '--update-file',
      '-',
      '--idempotency-key',
      'campaign-merge-patch'
    ])
    expect(edited.exitCodes).toEqual([])
    expect(spies.updateTenDlcCampaign).toHaveBeenCalledWith(
      {
        body: { embeddedLinkSample: null, name: 'Merged account alerts' },
        headers: {
          'If-Match': '"cmp:01h455vb:2"',
          idempotencyKey: 'campaign-merge-patch'
        },
        path: {
          campaignId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test.each([
    { args: ['edit', campaignId, '--name', 'Unversioned alerts'] },
    {
      args: ['edit', campaignId, '--etag', '"campaign-v1"', '--name', 'Quoted']
    },
    {
      args: ['edit', campaignId, '--etag', 'campaign-v1', '--update-file'],
      maskedFile: true
    },
    { args: ['resubmit', campaignId, '--yes'] }
  ])(
    'refuses campaign $args.0 $args.2 without a usable etag or Merge Patch before any request',
    async ({ args, maskedFile }) => {
      const authenticated = await createAuthenticatedConfig()
      const { scope, spies } = campaignMocks()
      const patchPath = join(authenticated.configDirectory, 'masked.json')
      await writeFile(
        patchPath,
        JSON.stringify({
          etag: 'campaign-v1',
          name: 'Masked alerts',
          updateMask: ['name']
        }),
        { mode: 0o600 }
      )
      const invoke = cliInvoker(
        authenticated.configDirectory,
        asProjectScope({}),
        { accountScope: scope, organizationScope: scope }
      )

      const result = await invoke([
        'org',
        '10dlc',
        'campaign',
        ...args,
        ...(maskedFile === true ? [patchPath] : [])
      ])
      expect(result.exitCodes).toEqual([2])
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code: 'ARGUMENT_VALIDATION' }
      })
      expect(spies.updateTenDlcCampaign).not.toHaveBeenCalled()
      expect(spies.resubmitTenDlcCampaign).not.toHaveBeenCalled()
    }
  )

  test('resubmits with only the etag when there is no appeal reason', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const resubmitted = await invoke([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--yes',
      '--idempotency-key',
      'campaign-resubmit-bare'
    ])
    expect(JSON.parse(resubmitted.stdout)).toMatchObject({
      campaign: { campaignId, status: 'submitted' }
    })
    expect(spies.resubmitTenDlcCampaign).toHaveBeenCalledWith(
      {
        body: {},
        headers: {
          'If-Match': '"campaign-v1"',
          idempotencyKey: 'campaign-resubmit-bare'
        },
        path: {
          campaignId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test('replays a campaign edit from its normalized stored input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.updateTenDlcCampaign
      .mockRejectedValueOnce(campaignApiError(503, 'SERVICE_UNAVAILABLE'))
      .mockResolvedValueOnce({
        ...campaign(),
        name: 'Replay-safe alerts'
      } satisfies Declared<UpdateTenDlcCampaignOutput>)
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const failed = await invoke([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--yes',
      '--etag',
      'campaign-v1',
      '--name',
      '  Replay-safe alerts  ',
      '--idempotency-key',
      'campaign-edit-replay'
    ])
    expect(failed.stderr).toBe(ONLY_ORGANIZATION_LINE)
    const failure = JSON.parse(failed.stdout) as {
      error: { operationId: string }
    }
    expect(failure).toMatchObject({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        operationId: expect.stringMatching(OPERATION_ID_PATTERN),
        replayable: true
      }
    })
    expect(
      JSON.parse(
        (await invoke(['operation', 'view', failure.error.operationId])).stdout
      )
    ).toMatchObject({
      operation: {
        input: {
          campaignId,
          inputDigest: expect.stringMatching(SHA256_PATTERN)
        },
        kind: 'ten-dlc-campaign.update'
      }
    })

    const replayed = await invoke([
      'operation',
      'replay',
      failure.error.operationId,
      '--yes'
    ])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      operation: {
        kind: 'ten-dlc-campaign.update',
        operationId: failure.error.operationId,
        status: 'resolved'
      },
      result: {
        campaign: { campaignId, name: 'Replay-safe alerts' }
      }
    })
    expect(spies.updateTenDlcCampaign).toHaveBeenCalledTimes(2)
    expect(spies.updateTenDlcCampaign.mock.calls[0]?.[0]).toMatchObject({
      body: { name: 'Replay-safe alerts' },
      headers: { 'If-Match': '"campaign-v1"' }
    })
    expect(spies.updateTenDlcCampaign.mock.calls[1]?.[0]).toEqual(
      spies.updateTenDlcCampaign.mock.calls[0]?.[0]
    )
  })

  test('confirms before reading campaign input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['no'])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      join(authenticated.configDirectory, 'does-not-exist.json')
    ])
    expect(result.stderr).toContain('Cancelled.')
    expect(result.exitCodes).toEqual([1])
    expect(spies.createTenDlcCampaign).not.toHaveBeenCalled()
  })

  test('asks before an edit and needs --yes without a terminal', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const edit = [
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--name',
      'Renamed alerts'
    ]

    const declined = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['no'])
      }
    )(edit)
    expect(declined.stderr).toContain(`Update 10DLC campaign ${campaignId}?`)
    expect(declined.stderr).not.toContain('registry')
    expect(declined.stderr).toContain('Cancelled.')
    expect(declined.exitCodes).toEqual([1])

    const samplesDeclined = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['no'])
      }
    )([
      'org',
      '10dlc',
      'campaign',
      'edit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--sample-message',
      'Your Photon code is 123456.',
      '--sample-message',
      'Your Photon order shipped.'
    ])
    expect(samplesDeclined.stderr).toContain(
      `Update 10DLC campaign ${campaignId}? The new sample messages go to the registry.`
    )
    expect(samplesDeclined.exitCodes).toEqual([1])

    const unattended = await cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )(edit)
    expect(unattended.exitCodes).toEqual([2])
    expect(JSON.parse(unattended.stdout)).toMatchObject({
      error: { code: 'CONFIRMATION_REQUIRED' }
    })
    expect(spies.updateTenDlcCampaign).not.toHaveBeenCalled()
  })

  test('polls campaign creation with the identical body and idempotency key until it is created', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(
        campaign() satisfies Declared<CreateTenDlcCampaignOutput>
      )
    const campaignPath = join(authenticated.configDirectory, 'polling.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const clock = campaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, clock, organizationScope: scope }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-client-polling'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      campaign: { campaignId, status: 'ready' }
    })
    expect(clock.sleeps).toEqual([2000, 2000])
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(3)
    const requests = spies.createTenDlcCampaign.mock.calls.map(
      ([request]) => request
    )
    expect(requests[0]).toEqual({
      body: campaignInput,
      headers: { idempotencyKey: 'campaign-client-polling' },
      path: {
        brandId,
        organizationId: 'pho_org_00000000000000000000000001'
      }
    })
    expect(requests[1]).toEqual(requests[0])
    expect(requests[2]).toEqual(requests[0])
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('takes a campaign whose own status is pending as created, since only a pending answer carries a retry delay', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign.mockResolvedValueOnce(
      campaign('pending') satisfies Declared<CreateTenDlcCampaignOutput>
    )
    const campaignPath = join(authenticated.configDirectory, 'pending.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const clock = campaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, clock, organizationScope: scope }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-pending-status'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      campaign: { campaignId, status: 'pending' }
    })
    expect(clock.sleeps).toEqual([])
    expect(spies.createTenDlcCampaign).toHaveBeenCalledOnce()
  })

  test('retains normalized input after interruption and replays without external input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(
        campaign() satisfies Declared<CreateTenDlcCampaignOutput>
      )
    const campaignPath = join(authenticated.configDirectory, 'original.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const clock = interruptedCampaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        clock,
        organizationScope: scope
      }
    )

    const created = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-interrupted'
    ])
    expect(created.stderr).toBe(ONLY_ORGANIZATION_LINE)
    const interrupted = JSON.parse(created.stdout) as {
      error: { operationId: string }
    }
    expect(interrupted).toMatchObject({
      error: {
        code: 'COMMAND_INTERRUPTED',
        idempotencyKey: 'campaign-interrupted',
        operationId: expect.stringMatching(OPERATION_ID_PATTERN),
        replayable: true
      }
    })

    const viewed = await invoke([
      'operation',
      'view',
      interrupted.error.operationId
    ])
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      operation: {
        input: {
          brandId,
          inputDigest: expect.stringMatching(SHA256_PATTERN)
        },
        kind: 'ten-dlc-campaign.create',
        status: 'outcome-unknown'
      }
    })
    expect(viewed.stdout).not.toContain('SENTINEL-DESCRIPTION')
    const [scopeName] = await readdir(
      join(authenticated.configDirectory, 'operations')
    )
    if (scopeName === undefined) {
      throw new Error('Expected an operation scope directory.')
    }
    const serializedRecord = await readFile(
      join(
        authenticated.configDirectory,
        'operations',
        scopeName,
        `${interrupted.error.operationId}.json`
      ),
      'utf8'
    )
    const record = JSON.parse(serializedRecord) as {
      intent: { input: unknown }
    }
    expect(record.intent.input).toEqual(campaignInput)
    expect(serializedRecord).not.toContain(campaignPath)
    const replayClock = campaignClock()
    const replay = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, clock: replayClock, organizationScope: scope }
    )
    const resolved = await replay([
      'operation',
      'replay',
      interrupted.error.operationId,
      '--yes'
    ])
    expect(JSON.parse(resolved.stdout)).toMatchObject({
      operation: {
        kind: 'ten-dlc-campaign.create',
        operationId: interrupted.error.operationId,
        status: 'resolved'
      },
      result: { campaign: { campaignId, status: 'ready' } }
    })
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(3)
    expect(replayClock.sleeps).toEqual([2000])
    expect(JSON.parse((await replay(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('collects campaign registration through the guided wizard', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          'yes',
          'Account alerts',
          'Example Company sends requested account alerts to registered customers.',
          'Customers opt in on the account page. Messages identify Example Company and explain HELP and STOP.',
          'https://example.com/privacy',
          'https://example.com/terms',
          'ACCOUNT_NOTIFICATION,MARKETING,CUSTOMER_CARE',
          'Example Company: Your requested alert is ready. Reply STOP to opt out.',
          'Example Company: Review your alert. Reply HELP for help or STOP to opt out.',
          'Example Company: We are following up on your request. Reply STOP to opt out.',
          'no',
          'yes',
          'https://example.com/account',
          'no',
          'yes',
          'yes',
          'yes',
          'yes'
        ])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--idempotency-key',
      'campaign-wizard'
    ])
    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('Consent and message flow')
    expect(result.stderr).toContain('Representative message 1 (')
    expect(result.stderr).toContain('Representative message 2 (')
    expect(result.stderr).toContain('Representative message 3 (')
    expect(result.stderr).not.toContain('Number of representative messages')
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.createTenDlcCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          name: 'Account alerts',
          sampleMessages: [
            'Example Company: Your requested alert is ready. Reply STOP to opt out.',
            'Example Company: Review your alert. Reply HELP for help or STOP to opt out.',
            'Example Company: We are following up on your request. Reply STOP to opt out.'
          ],
          useCases: ['ACCOUNT_NOTIFICATION', 'CUSTOMER_CARE', 'MARKETING']
        })
      }),
      undefined
    )
  })

  test('collects multiple use cases without profile-specific preselection', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks('sole_proprietor')
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          'yes',
          'Product inquiries',
          'Ada Consulting follows up with customers who request product information.',
          'Customers request contact on the website. Messages identify Ada Consulting and explain HELP and STOP.',
          'https://example.com/privacy',
          'https://example.com/terms',
          'MARKETING,CUSTOMER_CARE',
          'Ada Consulting: Thanks for your request. What time works best to talk? Reply STOP to opt out.',
          'Ada Consulting: We can answer your questions or schedule a demo. Reply HELP for help or STOP to opt out.',
          'no',
          'no',
          'no',
          'yes',
          'yes',
          'yes',
          'yes'
        ])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--idempotency-key',
      'sole-proprietor-wizard'
    ])
    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('Campaign use cases (comma-separated)')
    expect(result.stderr).not.toContain('SOLE_PROPRIETOR')
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.createTenDlcCampaign).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          name: 'Product inquiries',
          useCases: ['CUSTOMER_CARE', 'MARKETING']
        })
      }),
      undefined
    )
  })

  test('marks a definitive campaign validation rejection as terminal', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockRejectedValueOnce(
        campaignApiError(422, 'CAMPAIGN_VALIDATION_FAILED')
      )
    const campaignPath = join(authenticated.configDirectory, 'rejected.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const clock = campaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        clock,
        organizationScope: scope
      }
    )

    const rejected = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-rejected'
    ])
    expect(rejected.stderr).toBe(ONLY_ORGANIZATION_LINE)
    const rejection = JSON.parse(rejected.stdout)
    expect(rejection).toMatchObject({
      error: {
        code: 'CAMPAIGN_VALIDATION_FAILED'
      }
    })
    expect(rejection.error).not.toHaveProperty('operationId')
    expect(rejection.error).not.toHaveProperty('idempotencyKey')
    expect(clock.sleeps).toEqual([2000])
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(2)
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('stops polling after a failed charge and requires a fresh registration key', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockRejectedValueOnce(
        campaignApiError(402, 'CAMPAIGN_REGISTRATION_PAYMENT_FAILED')
      )
    const campaignPath = join(authenticated.configDirectory, 'payment.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const clock = campaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, clock, organizationScope: scope }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'campaign-payment-failed'
    ])
    expect(result.stderr).toBe(ONLY_ORGANIZATION_LINE)
    const failure = JSON.parse(result.stdout)
    expect(failure).toMatchObject({
      error: { code: 'CAMPAIGN_REGISTRATION_PAYMENT_FAILED' }
    })
    expect(failure.error).not.toHaveProperty('operationId')
    expect(failure.error).not.toHaveProperty('idempotencyKey')
    expect(clock.sleeps).toEqual([2000])
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(2)
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('polls a pending correction with the same normalized input and key', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.resubmitTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(
        campaign('submitted') satisfies Declared<ResubmitTenDlcCampaignOutput>
      )
    const correctionPath = join(
      authenticated.configDirectory,
      'pending-correction.json'
    )
    await writeFile(correctionPath, JSON.stringify(correctionInput), {
      mode: 0o600
    })
    const clock = campaignClock()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        clock,
        organizationScope: scope
      }
    )

    const corrected = await invoke([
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
      'correction-pending'
    ])
    expect(JSON.parse(corrected.stdout)).toMatchObject({
      campaign: { campaignId, status: 'submitted' }
    })
    expect(clock.sleeps).toEqual([2000])
    const requests = spies.resubmitTenDlcCampaign.mock.calls.map(
      ([request]) => request
    )
    expect(requests).toHaveLength(2)
    expect(requests[0]?.headers['If-Match']).toBe('"campaign-v1"')
    expect(requests[1]).toEqual(requests[0])
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('does not recollect campaign details during interactive replay', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.createTenDlcCampaign
      .mockResolvedValueOnce(pendingCampaign)
      .mockResolvedValueOnce(
        campaign() satisfies Declared<CreateTenDlcCampaignOutput>
      )
    const campaignPath = join(
      authenticated.configDirectory,
      'wizard-replay.json'
    )
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        clock: interruptedCampaignClock(),
        organizationScope: scope
      }
    )
    const interrupted = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes',
      '--idempotency-key',
      'wizard-replay'
    ])
    expect(interrupted.stderr).toBe(ONLY_ORGANIZATION_LINE)
    const submitted = JSON.parse(interrupted.stdout) as {
      error: { operationId: string }
    }

    const replay = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        clock: campaignClock(),
        organizationScope: scope,
        stdin: interactiveInput(['yes'])
      }
    )
    const recovered = await replay([
      'operation',
      'replay',
      submitted.error.operationId
    ])
    expect(recovered.exitCodes).toEqual([])
    expect(recovered.stderr).not.toContain('Campaign description')
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(2)
  })
})

describe('10DLC campaign text output', () => {
  test('writes controls out and prints each sample line on its own line', () => {
    const output = new CliOutput({ color: false, json: false })
    const view = selectTenDlcCampaign({
      ...campaign(),
      name: 'Account\u001b[1m alerts',
      sampleMessages: ['First line\r\nSecond line', 'One\rTwo\nThree']
    } satisfies Declared<NonNullable<GetTenDlcCampaignOutput>>)

    expect(tenDlcCampaignTable(output, [view]).join('\n')).toContain(
      'Account^[[1m alerts'
    )
    expect(tenDlcCampaignDetails(output, view)).toEqual(
      expect.arrayContaining([
        '1. First line',
        '   Second line',
        '2. One^MTwo',
        '   Three'
      ])
    )
  })
})

const ORGANIZATION_PATH = {
  path: { organizationId: 'pho_org_00000000000000000000000001' }
}
const CREATE_FEES =
  'Registering it charges a non-refundable 20.00 USD registration fee, and the campaign then costs 15.00 USD a month from carrier approval. Amounts exclude tax.'
const RESUBMIT_FEES =
  'Resubmitting it charges the non-refundable 20.00 USD registration fee again, and the campaign then costs 15.00 USD a month from carrier approval. Amounts exclude tax.'

describe('org 10DLC campaign fees in questions', () => {
  test('campaign create names the fees in its question, and registers nothing when the answer is no', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()

    const declined = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['no'])
      }
    )([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      join(authenticated.configDirectory, 'does-not-exist.json')
    ])

    expect(declined.stderr).toContain(
      `Register a 10DLC campaign for ${brandId}? The selected use cases are immutable after submission. ${CREATE_FEES}`
    )
    expect(declined.stderr).toContain('Cancelled.')
    expect(declined.exitCodes).toEqual([1])
    expect(spies.getTenDlcCampaignFees).toHaveBeenCalledWith(
      ORGANIZATION_PATH,
      undefined
    )
    expect(spies.createTenDlcCampaign).not.toHaveBeenCalled()
  })

  test.each([
    {
      args: ['create', brandId, '--campaign-file', 'campaign.json'],
      fees: CREATE_FEES
    },
    {
      args: ['resubmit', campaignId, '--etag', 'campaign-v1'],
      fees: RESUBMIT_FEES
    }
  ])(
    'campaign $args.0 without a terminal or --yes names --yes and the fees, and charges nothing',
    async ({ args, fees }) => {
      const authenticated = await createAuthenticatedConfig()
      const { scope, spies } = campaignMocks()

      const refused = await cliInvoker(
        authenticated.configDirectory,
        asProjectScope({}),
        { accountScope: scope, organizationScope: scope }
      )(['org', '10dlc', 'campaign', ...args])

      expect(refused.exitCodes).toEqual([2])
      const { error } = JSON.parse(refused.stdout) as {
        error: { code: string; detail: string; message: string }
      }
      expect(error.code).toBe('CONFIRMATION_REQUIRED')
      expect(error.message).toContain('Confirm it with --yes.')
      expect(error.detail).toContain(fees)
      expect(spies.createTenDlcCampaign).not.toHaveBeenCalled()
      expect(spies.resubmitTenDlcCampaign).not.toHaveBeenCalled()
    }
  )

  test('a currency with a control character reaches the terminal escaped, in the refusal', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.getTenDlcCampaignFees.mockResolvedValue({
      ...campaignFees,
      campaignRegistration: {
        amountCentsDecimal: '2000',
        currency: 'U\u001b[2JSD'
      }
    })

    const refused = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1'
    ])

    expect(refused.exitCodes).toEqual([2])
    expect(refused.stderr).toContain('20.00 U^[[2JSD')
    expect(refused.stderr).not.toContain('\u001b')
    expect(spies.resubmitTenDlcCampaign).not.toHaveBeenCalled()
  })

  test('without --yes, a fees read that fails stops the command before it registers anything', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    spies.getTenDlcCampaignFees.mockRejectedValue(
      campaignApiError(503, 'SERVICE_UNAVAILABLE')
    )

    const failed = await cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      'campaign.json'
    ])

    expect(failed.exitCodes).not.toEqual([])
    expect(JSON.parse(failed.stdout)).toMatchObject({
      error: { code: 'SERVICE_UNAVAILABLE' }
    })
    expect(spies.createTenDlcCampaign).not.toHaveBeenCalled()
  })

  test('campaign resubmit names the registration fee in its question, and resubmits nothing when the answer is no', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()

    const declined = await terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['no'])
      }
    )([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1'
    ])

    expect(declined.stderr).toContain(
      `Resubmit 10DLC campaign ${campaignId}? ${RESUBMIT_FEES}`
    )
    expect(declined.exitCodes).toEqual([1])
    expect(spies.resubmitTenDlcCampaign).not.toHaveBeenCalled()
  })

  test('with --yes, campaign create and resubmit send without reading the fees', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = campaignMocks()
    const campaignPath = join(authenticated.configDirectory, 'campaign.json')
    await writeFile(campaignPath, JSON.stringify(campaignInput), {
      mode: 0o600
    })
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const created = await invoke([
      'org',
      '10dlc',
      'campaign',
      'create',
      brandId,
      '--campaign-file',
      campaignPath,
      '--yes'
    ])
    const resubmitted = await invoke([
      'org',
      '10dlc',
      'campaign',
      'resubmit',
      campaignId,
      '--etag',
      'campaign-v1',
      '--yes'
    ])

    expect(created.exitCodes).toEqual([])
    expect(resubmitted.exitCodes).toEqual([])
    expect(spies.createTenDlcCampaign).toHaveBeenCalledTimes(1)
    expect(spies.resubmitTenDlcCampaign).toHaveBeenCalledTimes(1)
    expect(spies.getTenDlcCampaignFees).not.toHaveBeenCalled()
  })
})
