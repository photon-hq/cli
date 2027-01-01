import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { ApiError, TransportError } from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type {
  GetAccountOutput,
  GetTenDlcBrandOtpOutput,
  ListTenDlcBrandsOutput,
  UpdateTenDlcBrandOutput
} from '#sdk-operations'
import type { AccountScope } from '../src/account/service.ts'
import { API_ORIGIN } from '../src/auth/constants.ts'
import { AuthRepository } from '../src/auth/storage/repository.ts'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { OperationRepository } from '../src/operation/repository.ts'
import {
  type OperationIntent,
  operationDefinition,
  requestFingerprint
} from '../src/operation/types.ts'
import type { OrganizationScope } from '../src/organization/service.ts'
import type { TenDlcScope } from '../src/organization/ten-dlc-service.ts'
import type { Declared } from './golden/support.ts'
import { printed } from './help-support.ts'
import {
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  singleOrganizationList,
  TEST_NOW,
  terminalInvoker,
  unusedDeviceScope
} from './project-test-support.ts'
import { US_COUNTRY } from './ten-dlc-test-support.ts'

const timestamp = '2026-08-09T08:00:00.000Z'
const brandId = 'pho_brd_01h455vb4pex5vsknk084sn02q'
const CREATE_CONFIRMATION =
  'Register this 10DLC brand now? Registration starts immediately.'
const EDIT_CONFIRMATION_PATTERN =
  /current profile remains active.*Photon accepts.*automatic verification or OTP/iu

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

const organizationInput = {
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

const brandResponse = (
  overrides: Partial<Declared<UpdateTenDlcBrandOutput>> = {}
) =>
  ({
    capabilities: { canResubmit: false, editableFields: [] },
    createdAt: timestamp,
    failureReasons: [],
    feedback: [],
    ...FUTURE_FIELD,
    id: brandId,
    profile: {
      address: {
        city: 'San Francisco',
        ...US_COUNTRY,
        ...FUTURE_FIELD,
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
    status: 'registration_pending_future_status',
    updatedAt: timestamp,
    ...overrides
  }) satisfies Declared<UpdateTenDlcBrandOutput>

const soleProprietorBrandResponse = (
  overrides: Partial<Declared<UpdateTenDlcBrandOutput>> = {}
) =>
  ({
    capabilities: { canResubmit: false, editableFields: [] },
    createdAt: timestamp,
    failureReasons: [],
    feedback: [],
    id: brandId,
    profile: {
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
    status: 'registration_pending_future_status',
    updatedAt: timestamp,
    ...overrides
  }) satisfies Declared<UpdateTenDlcBrandOutput>

const otpResponse = (
  status: Declared<NonNullable<GetTenDlcBrandOtpOutput>>['status'] = 'pending'
) =>
  ({
    attemptsRemaining: 3,
    brandId,
    expiresAt: '2026-08-09T08:10:00.000Z',
    ...FUTURE_FIELD,
    phoneLast4: '0123',
    retryAfterSeconds: 30,
    status
  }) satisfies Declared<GetTenDlcBrandOtpOutput>

type AccountMethod<Name extends keyof TenDlcScope> = NonNullable<
  TenDlcScope[Name]
>
type OtpMethod<
  Name extends
    | 'getTenDlcBrandOtp'
    | 'triggerTenDlcBrandOtp'
    | 'verifyTenDlcBrandOtp'
> = OrganizationScope[Name]

const tenDlcMocks = () => {
  const listTenDlcBrands = vi.fn<AccountMethod<'listTenDlcBrands'>>(() =>
    Promise.resolve({
      items: [
        {
          createdAt: timestamp,
          ...FUTURE_FIELD,
          id: brandId,
          profile: {
            displayName: 'Photon',
            entityType: 'private_profit',
            ...FUTURE_FIELD,
            type: 'organization'
          },
          status: 'future_status',
          updatedAt: timestamp
        }
      ],
      nextPageToken: 'next-page'
    } satisfies Declared<ListTenDlcBrandsOutput>)
  )
  const createTenDlcBrand = vi.fn<AccountMethod<'createTenDlcBrand'>>(() =>
    Promise.resolve(brandResponse())
  )
  const getTenDlcBrand = vi.fn<AccountMethod<'getTenDlcBrand'>>(() =>
    Promise.resolve(brandResponse())
  )
  const updateTenDlcBrand = vi.fn<AccountMethod<'updateTenDlcBrand'>>(() =>
    Promise.resolve(
      brandResponse({ status: 'correction_pending_future_status' })
    )
  )
  const getTenDlcBrandOtp = vi.fn<OtpMethod<'getTenDlcBrandOtp'>>(() =>
    Promise.resolve(otpResponse())
  )
  const triggerTenDlcBrandOtp = vi.fn<OtpMethod<'triggerTenDlcBrandOtp'>>(() =>
    Promise.resolve(otpResponse('sent'))
  )
  const verifyTenDlcBrandOtp = vi.fn<OtpMethod<'verifyTenDlcBrandOtp'>>(() =>
    Promise.resolve(otpResponse('verified'))
  )
  const scope = {
    commitProfilePicture: vi.fn(),
    createProfilePictureUpload: vi.fn(),
    createTenDlcBrand,
    get: vi.fn(() => Promise.resolve(accountFixture)),
    getTenDlcBrand,
    getTenDlcBrandOtp,
    listOrganizations: vi.fn(singleOrganizationList),
    listTenDlcBrands,
    resetProfilePicture: vi.fn(),
    triggerTenDlcBrandOtp,
    update: vi.fn(),
    updateTenDlcBrand,
    verifyTenDlcBrandOtp
  } as unknown as AccountScope & OrganizationScope
  return {
    scope,
    spies: {
      createTenDlcBrand,
      getTenDlcBrand,
      getTenDlcBrandOtp,
      listTenDlcBrands,
      triggerTenDlcBrandOtp,
      updateTenDlcBrand,
      verifyTenDlcBrandOtp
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
  input.isRaw = false
  input.isTTY = true
  input.setRawMode = (mode) => {
    input.isRaw = mode
  }
  return input
}

const apiError = (
  status: number,
  code: string,
  headers = new Headers()
): ApiError =>
  new ApiError('sensitive service detail', {
    body: { code, detail: 'SENTINEL-SENSITIVE-SERVICE-DETAIL' },
    headers,
    operationId: 'tenDlcOperation',
    status
  })

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('org 10DLC CLI', () => {
  test('registers the complete brand and OTP command tree', async () => {
    const lines: string[] = []
    lines.push(await printed(['org', '10dlc', 'brand', '--help']))
    lines.push(await printed(['org', '10dlc', 'brand', 'otp', '--help']))
    lines.push(await printed(['org', '10dlc', 'brand', 'create', '--help']))
    lines.push(await printed(['org', '10dlc', 'brand', 'edit', '--help']))
    lines.push(
      await printed(['org', '10dlc', 'brand', 'otp', 'verify', '--help'])
    )

    const help = lines.join('\n')
    for (const command of [
      'create',
      'delete',
      'edit',
      'list',
      'view',
      'send',
      'verify'
    ]) {
      expect(help).toContain(command)
    }
    expect(help).toContain('otp')
    expect(help).toContain('--code')
    expect(help).toContain('--yes')
    expect(help).toContain('--replace')
    expect(help).not.toContain('--brand-version')
    expect(help).not.toContain('--pin-file')
    expect(help).not.toContain('reverify')
    expect(help).not.toContain('brand submit')
  })

  test('lists and views stable projections while preserving opaque statuses', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const listed = await invoke([
      'org',
      '10dlc',
      'brand',
      'list',
      '--limit',
      '10',
      '--page-token',
      'cursor-1',
      '--status',
      'future_status'
    ])
    expect(JSON.parse(listed.stdout)).toEqual({
      brands: [
        {
          brandId,
          createdAt: timestamp,
          displayName: 'Photon',
          entityType: 'private_profit',
          status: 'future_status',
          type: 'organization',
          updatedAt: timestamp
        }
      ],
      nextPageToken: 'next-page'
    })
    expect(listed.stdout).not.toContain('must-not-leak')
    expect(spies.listTenDlcBrands).toHaveBeenCalledWith(
      {
        path: {
          organizationId: 'pho_org_00000000000000000000000001'
        },
        query: {
          pageSize: 10,
          pageToken: 'cursor-1',
          status: 'future_status'
        }
      },
      undefined
    )

    const viewed = await invoke(['org', '10dlc', 'brand', 'view', brandId])
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      brand: {
        brandId,
        profile: { einLast4: '6789', phoneLast4: '0123' },
        status: 'registration_pending_future_status'
      }
    })
    expect(viewed.stdout).not.toContain('must-not-leak')
  })

  test('renders human output for every brand command', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope } = tenDlcMocks()
    const profilePath = join(
      authenticated.configDirectory,
      'human-profile.json'
    )
    const patchPath = join(authenticated.configDirectory, 'human-patch.json')
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    await writeFile(
      patchPath,
      JSON.stringify({ displayName: 'Human Output', type: 'organization' }),
      { mode: 0o600 }
    )
    const invoke = async (
      args: string[],
      expectedStderr = ''
    ): Promise<string> => {
      const stderr = collector()
      const stdout = collector()
      const exitCodes: number[] = []
      await runCli(args, {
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
      })
      expect(exitCodes, stderr.value()).toEqual([])
      expect(stderr.value()).toBe(expectedStderr)
      return stdout.value()
    }

    expect(
      await invoke(
        ['org', '10dlc', 'brand', 'list'],
        `More results: ${CLI_NAME} org 10dlc brand list --org pho_org_00000000000000000000000001 --page-token next-page\n`
      )
    ).toContain('DISPLAY NAME')
    expect(await invoke(['org', '10dlc', 'brand', 'view', brandId])).toContain(
      '10DLC brand'
    )
    expect(
      await invoke([
        'org',
        '10dlc',
        'brand',
        'create',
        '--profile-file',
        profilePath,
        '--yes'
      ])
    ).toContain('Started 10DLC brand registration.')
    expect(
      await invoke([
        'org',
        '10dlc',
        'brand',
        'edit',
        brandId,
        '--profile-file',
        patchPath,
        '--yes'
      ])
    ).toContain('Started the 10DLC brand correction.')
  })

  test('prints no TCR brand ID line for brand view, create and edit', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope } = tenDlcMocks()
    const profilePath = join(authenticated.configDirectory, 'profile.json')
    const patchPath = join(authenticated.configDirectory, 'patch.json')
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    await writeFile(
      patchPath,
      JSON.stringify({ displayName: 'Human Output', type: 'organization' }),
      { mode: 0o600 }
    )
    const invoke = async (args: string[]): Promise<string> => {
      const stderr = collector()
      const stdout = collector()
      const exitCodes: number[] = []
      await runCli(args, {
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
      })
      expect(exitCodes, stderr.value()).toEqual([])
      return stdout.value()
    }

    const viewed = await invoke(['org', '10dlc', 'brand', 'view', brandId])
    const created = await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--profile-file',
      profilePath,
      '--yes'
    ])
    const edited = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      patchPath,
      '--yes'
    ])
    const details = (status: string): string =>
      [
        '10DLC brand',
        `Brand ID         ${brandId}`,
        `Status           ${status}`,
        'Profile type     organization',
        'Display name     Photon',
        'Company name     Photon Labs, Inc.',
        'Entity type      private profit',
        'EIN last four    6789',
        'Website          https://example.com/',
        'Contact          Ada Lovelace',
        'Email            registration@example.com',
        'Phone last four  0123',
        'Support email    support@example.com',
        'Vertical         technology',
        'Address          1 Market Street, San Francisco, CA 94105, US',
        `Created          ${timestamp}`,
        `Updated          ${timestamp}`,
        'Submitted        —',
        'Registered       —',
        ''
      ].join('\n')

    expect(viewed).toBe(details('registration pending future status'))
    expect(created).toBe(
      `Started 10DLC brand registration.\n${details('registration pending future status')}`
    )
    expect(edited).toBe(
      `Started the 10DLC brand correction.\n${details('correction pending future status')}`
    )
  })

  test('creates and patches profiles from private files without journaling them', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const profilePath = join(authenticated.configDirectory, 'profile.json')
    const patchPath = join(authenticated.configDirectory, 'profile-patch.json')
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    await writeFile(
      patchPath,
      JSON.stringify({
        displayName: 'Photon Messages',
        ein: '98-7654321',
        type: 'organization'
      }),
      { mode: 0o600 }
    )
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const created = await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--profile-file',
      profilePath,
      '--yes',
      '--idempotency-key',
      'brand-create-1'
    ])
    expect(JSON.parse(created.stdout)).toMatchObject({ brand: { brandId } })
    expect(spies.createTenDlcBrand).toHaveBeenCalledWith(
      {
        body: {
          profile: {
            ...organizationInput,
            address: { ...organizationInput.address, state: 'CA' },
            ein: '12-3456789',
            website: 'https://example.com/'
          }
        },
        headers: { idempotencyKey: 'brand-create-1' },
        path: {
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )

    const edited = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      patchPath,
      '--yes',
      '--idempotency-key',
      'brand-edit-1'
    ])
    expect(JSON.parse(edited.stdout)).toMatchObject({
      brand: { brandId, status: 'correction_pending_future_status' }
    })
    expect(spies.updateTenDlcBrand).toHaveBeenCalledWith(
      {
        body: {
          profile: {
            displayName: 'Photon Messages',
            ein: '98-7654321',
            type: 'organization'
          }
        },
        headers: { idempotencyKey: 'brand-edit-1' },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()

    const operations = await invoke(['operation', 'list'])
    expect(JSON.parse(operations.stdout)).toEqual({ operations: [] })
    expect(await readFile(profilePath, 'utf8')).toContain('123456789')
  })

  test('returns the redacted brand for complete replacement corrections', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    spies.updateTenDlcBrand.mockResolvedValueOnce(
      brandResponse({ status: 'correction_pending_future_status' })
    )
    const profilePath = join(authenticated.configDirectory, 'replacement.json')
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      profilePath,
      '--replace',
      '--yes'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      brand: { brandId, status: 'correction_pending_future_status' }
    })
    expect(result.stdout).not.toContain('must-not-leak')
    const replacement = spies.updateTenDlcBrand.mock.calls[0]?.[0].body
    expect(Object.keys(replacement ?? {})).toEqual(['profile'])
    expect(Object.keys(replacement?.profile ?? {}).sort()).toEqual(
      Object.keys(organizationInput).sort()
    )
  })

  test('accepts a profile through --profile-file -', async () => {
    const authenticated = await createAuthenticatedConfig()
    const createMocks = tenDlcMocks()
    const createInvoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: createMocks.scope,
        organizationScope: createMocks.scope,
        stdin: pipedInput(JSON.stringify(organizationInput))
      }
    )

    expect(
      JSON.parse(
        (
          await createInvoke([
            'org',
            '10dlc',
            'brand',
            'create',
            '--yes',
            '--profile-file',
            '-',
            '--idempotency-key',
            'stdin-create'
          ])
        ).stdout
      )
    ).toMatchObject({ brand: { brandId } })
  })

  test('collects a partial brand correction through guided terminal input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          'yes',
          'Photon Guided',
          '',
          '',
          '',
          '',
          '',
          '',
          '   ',
          'guided-support@example.com',
          '',
          '',
          '2 Market Street',
          '',
          '',
          ''
        ])
      }
    )

    const result = await invoke(['org', '10dlc', 'brand', 'edit', brandId])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('Editing the existing organization profile')
    expect(result.stderr).toContain(
      'Press Enter to keep a field unchanged. Whitespace-only answers'
    )
    expect(result.stderr).toContain(
      'Display name [current: Photon; Enter to keep]:'
    )
    expect(result.stderr).not.toContain('Fields to update')
    expect(spies.getTenDlcBrand).toHaveBeenCalledWith(
      {
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(spies.updateTenDlcBrand).toHaveBeenCalledWith(
      {
        body: {
          profile: {
            address: {
              city: 'San Francisco',
              postalCode: '94105',
              state: 'CA',
              street: '2 Market Street'
            },
            displayName: 'Photon Guided',
            supportEmail: 'guided-support@example.com',
            type: 'organization'
          }
        },
        headers: { idempotencyKey: expect.any(String) },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test('limits the guided edit fields for a sole-proprietor profile', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    spies.getTenDlcBrand.mockResolvedValueOnce(soleProprietorBrandResponse())
    spies.updateTenDlcBrand.mockResolvedValueOnce(
      soleProprietorBrandResponse({
        status: 'correction_pending_future_status'
      })
    )
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          'Ada Messaging',
          '',
          '',
          '',
          '',
          '+14155550999',
          '',
          '',
          '',
          '',
          '',
          ''
        ])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--yes',
      '--idempotency-key',
      'sole-edit-guided'
    ])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('existing sole proprietor profile')
    expect(result.stderr).not.toContain('Legal company name')
    expect(result.stderr).not.toContain('Entity type')
    expect(result.stderr).toContain('SMS-capable US phone')
    expect(result.stderr).toContain('current: ending in 0123; Enter to keep')
    expect(spies.updateTenDlcBrand).toHaveBeenCalledWith(
      {
        body: {
          profile: {
            displayName: 'Ada Messaging',
            phone: '+14155550999',
            type: 'sole_proprietor'
          }
        },
        headers: { idempotencyKey: 'sole-edit-guided' },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test('does not submit a guided edit when every field is blank', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    spies.getTenDlcBrand.mockResolvedValueOnce(soleProprietorBrandResponse())
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '   '
        ])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--yes'
    ])

    expect(result.stderr).toContain('Cancelled.')
    expect(result.exitCodes).toEqual([1])
    expect(spies.getTenDlcBrand).toHaveBeenCalledWith(
      {
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(spies.updateTenDlcBrand).not.toHaveBeenCalled()
  })

  test('gives actionable guidance for interactive complete replacement', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--replace',
      '--yes'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: expect.stringContaining('--profile-file')
      }
    })
    expect(result.exitCodes).toEqual([2])
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.updateTenDlcBrand).not.toHaveBeenCalled()
  })

  test('accepts an OTP code through a hidden terminal prompt', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput(['AB1234'])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'otp',
      'verify',
      brandId,
      '--idempotency-key',
      'interactive-otp',
      '--yes'
    ])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('OTP verification code:')
    expect(result.stderr).not.toContain('AB1234')
    expect(spies.verifyTenDlcBrandOtp).toHaveBeenCalledWith(
      {
        body: { otpPin: 'AB1234' },
        headers: { idempotencyKey: 'interactive-otp' },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test('collects a complete create profile through guided terminal input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      {
        accountScope: scope,
        organizationScope: scope,
        stdin: interactiveInput([
          'yes',
          'organization',
          'Photon Interactive',
          'Photon Labs, Inc.',
          '123456789',
          'private_profit',
          'https://example.com',
          'Ada',
          'Lovelace',
          'registration@example.com',
          'support@example.com',
          '+14155550123',
          'technology',
          '1 Market Street',
          'San Francisco',
          'ca',
          '94105'
        ])
      }
    )

    const result = await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--idempotency-key',
      'interactive-create'
    ])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain(
      'Profile type (organization/sole_proprietor):'
    )
    expect(result.stderr).not.toContain('123456789')
    expect(result.stderr).not.toContain('+14155550123')
    expect(spies.createTenDlcBrand).toHaveBeenCalledWith(
      {
        body: {
          profile: {
            ...organizationInput,
            address: { ...organizationInput.address, state: 'CA' },
            displayName: 'Photon Interactive',
            ein: '12-3456789',
            website: 'https://example.com/'
          }
        },
        headers: { idempotencyKey: 'interactive-create' },
        path: {
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
  })

  test('does not persist sensitive profile or edit failures', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const profilePath = join(authenticated.configDirectory, 'sensitive.json')
    const patchPath = join(
      authenticated.configDirectory,
      'sensitive-patch.json'
    )
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    await writeFile(
      patchPath,
      JSON.stringify({ displayName: 'SENTINEL-DISPLAY', type: 'organization' }),
      { mode: 0o600 }
    )
    spies.createTenDlcBrand.mockRejectedValueOnce(new TransportError('offline'))
    spies.updateTenDlcBrand.mockRejectedValueOnce(new TransportError('offline'))
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const failures = [
      await invoke([
        'org',
        '10dlc',
        'brand',
        'create',
        '--profile-file',
        profilePath,
        '--yes',
        '--idempotency-key',
        'sensitive-create'
      ]),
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
        'sensitive-edit'
      ])
    ]
    for (const failure of failures) {
      expect(failure.stderr).toBe('')
      expect(failure.stderr).not.toContain('12-3456789')
      expect(failure.stdout).not.toContain('12-3456789')
      expect(failure.stderr).not.toContain('+14155550123')
      expect(failure.stdout).not.toContain('+14155550123')
      expect(failure.stderr).not.toContain('SENTINEL-DISPLAY')
      expect(failure.stdout).not.toContain('SENTINEL-DISPLAY')
      expect(JSON.parse(failure.stdout)).toMatchObject({
        error: {
          code: 'API_CONNECTION_ERROR',
          idempotencyKey: expect.any(String)
        }
      })
    }
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('replays an OTP send that an internal build journaled, with its original key', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const repository = new OperationRepository({
      apiOrigin: API_ORIGIN,
      authRepository: new AuthRepository({
        configDirectory: authenticated.configDirectory,
        platform: 'linux'
      }),
      now: () => TEST_NOW
    })
    const intent: OperationIntent = {
      brandId,
      kind: 'ten-dlc-brand-otp.send',
      organizationId: 'pho_org_00000000000000000000000001'
    }
    const recordedAt = new Date(TEST_NOW).toISOString()
    const operationId = `op_${randomUUID()}`
    await repository.create({
      ...(await repository.identity()),
      attemptCount: 1,
      createdAt: recordedAt,
      expiresAt: new Date(TEST_NOW + 86_400_000).toISOString(),
      idempotencyKey: 'otp-replay-1',
      intent,
      operationId,
      replayable: true,
      replayPolicy: operationDefinition(intent).replayPolicy,
      requestFingerprint: requestFingerprint(intent),
      status: 'outcome-unknown',
      updatedAt: recordedAt
    })
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const viewed = await invoke(['operation', 'view', operationId])
    expect(JSON.parse(viewed.stdout)).toMatchObject({
      operation: {
        command: 'org 10dlc brand otp send',
        input: { brandId },
        kind: 'ten-dlc-brand-otp.send'
      }
    })

    const replayed = await invoke(['operation', 'replay', operationId, '--yes'])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      operation: { kind: 'ten-dlc-brand-otp.send', status: 'resolved' },
      result: { otp: { brandId, status: 'sent' } }
    })
    expect(spies.triggerTenDlcBrandOtp).toHaveBeenLastCalledWith(
      {
        headers: { idempotencyKey: 'otp-replay-1' },
        path: {
          brandId,
          organizationId: 'pho_org_00000000000000000000000001'
        }
      },
      undefined
    )
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
  })

  test('maps registration, correction and service errors, with the reason of a refusal and not of a server error', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const profilePath = join(
      authenticated.configDirectory,
      'error-profile.json'
    )
    const patchPath = join(authenticated.configDirectory, 'error-patch.json')
    await writeFile(profilePath, JSON.stringify(organizationInput), {
      mode: 0o600
    })
    await writeFile(
      patchPath,
      JSON.stringify({ displayName: 'New Name', type: 'organization' }),
      { mode: 0o600 }
    )
    spies.createTenDlcBrand.mockRejectedValueOnce(
      apiError(
        429,
        'BRAND_REGISTRATION_RATE_LIMITED',
        new Headers({ 'retry-after': '60' })
      )
    )
    spies.updateTenDlcBrand
      .mockRejectedValueOnce(apiError(409, 'REGISTRATION_DETAILS_UNCHANGED'))
      .mockRejectedValueOnce(
        apiError(
          429,
          'BRAND_VERIFICATION_RATE_LIMITED',
          new Headers({ 'retry-after': '90' })
        )
      )
    spies.getTenDlcBrand.mockRejectedValueOnce(
      apiError(503, 'SERVICE_UNAVAILABLE')
    )
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const registrationRateLimited = await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--profile-file',
      profilePath,
      '--yes',
      '--idempotency-key',
      'registration-rate-limited'
    ])
    expect(JSON.parse(registrationRateLimited.stdout)).toMatchObject({
      error: {
        code: 'BRAND_REGISTRATION_RATE_LIMITED',
        idempotencyKey: 'registration-rate-limited',
        problem: expect.objectContaining({ status: 429 }),
        retryAfterSeconds: 60,
        retryable: true
      }
    })

    const unchanged = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      patchPath,
      '--yes',
      '--idempotency-key',
      'unchanged-correction'
    ])
    expect(JSON.parse(unchanged.stdout)).toMatchObject({
      error: {
        code: 'REGISTRATION_DETAILS_UNCHANGED',
        idempotencyKey: 'unchanged-correction',
        problem: expect.objectContaining({ status: 409 })
      }
    })

    const correctionRateLimited = await invoke([
      'org',
      '10dlc',
      'brand',
      'edit',
      brandId,
      '--profile-file',
      patchPath,
      '--yes',
      '--idempotency-key',
      'correction-rate-limited'
    ])
    expect(JSON.parse(correctionRateLimited.stdout)).toMatchObject({
      error: {
        code: 'BRAND_VERIFICATION_RATE_LIMITED',
        idempotencyKey: 'correction-rate-limited',
        problem: expect.objectContaining({ status: 429 }),
        retryAfterSeconds: 90,
        retryable: true
      }
    })

    const unavailable = await invoke(['org', '10dlc', 'brand', 'view', brandId])
    expect(JSON.parse(unavailable.stdout)).toMatchObject({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        problem: expect.objectContaining({ status: 503 }),
        retryable: true
      }
    })
    for (const result of [
      registrationRateLimited,
      unchanged,
      correctionRateLimited
    ]) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { message: 'SENTINEL-SENSITIVE-SERVICE-DETAIL' }
      })
    }
    expect(unavailable.stderr).not.toContain(
      'SENTINEL-SENSITIVE-SERVICE-DETAIL'
    )
    expect(unavailable.stdout).not.toContain(
      'SENTINEL-SENSITIVE-SERVICE-DETAIL'
    )
  })

  test("writes the organization into the rerun when it didn't come from --org", async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const stderr = collector()
    const stdout = collector()
    const exitCodes: number[] = []
    await runCli(
      [
        'org',
        '10dlc',
        'brand',
        'create',
        '--profile-file',
        '/does/not/exist.json',
        '--json'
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

    expect(exitCodes).toEqual([2])
    expect(JSON.parse(stdout.value())).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        next: [
          {
            description: 'Run it again with --yes',
            run: `${CLI_NAME} org 10dlc brand create --json --profile-file /does/not/exist.json --org pho_org_00000000000000000000000001 --yes`
          }
        ]
      }
    })
    expect(spies.createTenDlcBrand).not.toHaveBeenCalled()
  })

  test('confirms create and edit before reading sensitive profile input', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const createStdout = collector()
    const createConfirm = vi.fn(() => Promise.resolve(false))
    await runCli(
      [
        'org',
        '10dlc',
        'brand',
        'create',
        '--profile-file',
        '/does/not/exist.json',
        '--json'
      ],
      {
        accountScope: scope,
        configDirectory: authenticated.configDirectory,
        confirm: createConfirm,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        organizationScope: scope,
        platform: 'linux',
        projectScope: asProjectScope({}),
        stderr: collector(),
        stdout: createStdout
      }
    )
    const editStdout = collector()
    const editConfirm = vi.fn(() => Promise.resolve(false))
    await runCli(
      [
        'org',
        '10dlc',
        'brand',
        'edit',
        brandId,
        '--profile-file',
        '/does/not/exist.json',
        '--json'
      ],
      {
        accountScope: scope,
        configDirectory: authenticated.configDirectory,
        confirm: editConfirm,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        organizationScope: scope,
        platform: 'linux',
        projectScope: asProjectScope({}),
        stderr: collector(),
        stdout: editStdout
      }
    )

    expect(createStdout.value()).toBe('')
    expect(editStdout.value()).toBe('')
    expect(createConfirm).toHaveBeenCalledWith(CREATE_CONFIRMATION)
    expect(editConfirm).toHaveBeenCalledWith(
      expect.stringMatching(EDIT_CONFIRMATION_PATTERN)
    )
    expect(spies.createTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.updateTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()

    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )
    const confirmationRequired = await invoke([
      'org',
      '10dlc',
      'brand',
      'create',
      '--profile-file',
      '/does/not/exist.json'
    ])
    expect(JSON.parse(confirmationRequired.stdout)).toMatchObject({
      error: { code: 'CONFIRMATION_REQUIRED' }
    })
    expect(confirmationRequired.exitCodes).toEqual([2])
  })

  test('rejects removed commands and version flags', async () => {
    const authenticated = await createAuthenticatedConfig()
    const { scope, spies } = tenDlcMocks()
    const invoke = cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      { accountScope: scope, organizationScope: scope }
    )

    const removedCommand = await invoke([
      'org',
      '10dlc',
      'brand',
      'submit',
      brandId
    ])
    const removedFlag = await invoke([
      'org',
      '10dlc',
      'brand',
      'view',
      brandId,
      '--brand-version',
      '7'
    ])

    expect(JSON.parse(removedCommand.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(JSON.parse(removedFlag.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(removedCommand.exitCodes).toEqual([2])
    expect(removedFlag.exitCodes).toEqual([2])
    expect(spies.createTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.updateTenDlcBrand).not.toHaveBeenCalled()
    expect(spies.getTenDlcBrand).not.toHaveBeenCalled()
  })
})
