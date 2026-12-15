import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, test, vi } from 'vitest'
import type {
  GetTenDlcBrandOtpOutput,
  TriggerTenDlcBrandOtpOutput,
  VerifyTenDlcBrandOtpOutput
} from '#sdk-operations'
import type { ReadableInput } from '../src/core/input.ts'
import type { OrganizationScope } from '../src/organization/service.ts'
import type { Declared } from './golden/support.ts'
import {
  asOrganizationScope,
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'
import { tenDlcOrganizationField } from './target-support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const BRAND_ID = 'pho_brd_00000000000000000000000001'
const ARGS = [
  'org',
  '10dlc',
  'brand',
  'otp',
  'send',
  BRAND_ID,
  '--org',
  ORGANIZATION_ID
]

const status = {
  brandId: BRAND_ID,
  phoneLast4: '0123',
  status: 'not_requested'
} satisfies Declared<GetTenDlcBrandOtpOutput>

const sent = {
  attemptsRemaining: 3,
  brandId: BRAND_ID,
  phoneLast4: '0123',
  status: 'sent'
} satisfies Declared<TriggerTenDlcBrandOtpOutput>

const verified = {
  brandId: BRAND_ID,
  phoneLast4: '0123',
  status: 'verified'
} satisfies Declared<VerifyTenDlcBrandOtpOutput>

const organization = () => {
  const getTenDlcBrandOtp = vi.fn<OrganizationScope['getTenDlcBrandOtp']>(() =>
    Promise.resolve(status)
  )
  const triggerTenDlcBrandOtp = vi.fn<
    OrganizationScope['triggerTenDlcBrandOtp']
  >(() => Promise.resolve(sent))
  const verifyTenDlcBrandOtp = vi.fn<OrganizationScope['verifyTenDlcBrandOtp']>(
    () => Promise.resolve(verified)
  )
  return {
    getTenDlcBrandOtp,
    scope: asOrganizationScope({
      getTenDlcBrandOtp,
      triggerTenDlcBrandOtp,
      verifyTenDlcBrandOtp
    }),
    triggerTenDlcBrandOtp,
    verifyTenDlcBrandOtp
  }
}

const VERIFY = [
  'org',
  '10dlc',
  'brand',
  'otp',
  'verify',
  BRAND_ID,
  '--org',
  ORGANIZATION_ID
]

// Every file under a directory, for a search of what the CLI wrote.
const filesUnder = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true
  })
  return await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(
        async (entry) =>
          await readFile(join(entry.parentPath, entry.name), 'utf8')
      )
  )
}

const secretTerminal = (answer: string): ReadableInput => {
  const stdin = Readable.from([`${answer}\n`]) as ReadableInput
  stdin.isRaw = false
  stdin.isTTY = true
  stdin.setRawMode = (mode) => {
    stdin.isRaw = mode
  }
  return stdin
}

const terminal = (answer: string): ReadableInput => {
  const stdin = Readable.from([answer]) as ReadableInput
  stdin.isTTY = true
  return stdin
}

const QUESTION = `Organization: ${ORGANIZATION_ID}, from --org\nText a verification code to the phone ending 0123 for 10DLC brand ${BRAND_ID} in organization ${ORGANIZATION_ID}? [y/N] `

describe('org 10dlc brand otp send', () => {
  test('without a terminal or --yes fails with CONFIRMATION_REQUIRED, names the phone it would text and sends nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(ARGS)

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        message: `This would text a verification code to the phone ending 0123 for 10DLC brand ${BRAND_ID} in organization ${ORGANIZATION_ID}. Confirm it with --yes.`
      }
    })
    expect(mocks.triggerTenDlcBrandOtp).not.toHaveBeenCalled()
  })

  test('at a terminal asks first, naming the phone, and sends only on yes', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const declinedMocks = organization()

    const declined = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      {
        organizationScope: declinedMocks.scope,
        stdin: terminal('n\n')
      }
    )(ARGS)

    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toBe(`${QUESTION}Cancelled.\n`)
    expect(declinedMocks.triggerTenDlcBrandOtp).not.toHaveBeenCalled()

    const acceptedMocks = organization()
    const accepted = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      {
        organizationScope: acceptedMocks.scope,
        stdin: terminal('y\n')
      }
    )(ARGS)

    expect(accepted.exitCodes).toEqual([])
    expect(accepted.stderr).toBe(QUESTION)
    expect(accepted.stdout).toContain(
      'Photon is sending the verification code.'
    )
    expect(acceptedMocks.triggerTenDlcBrandOtp).toHaveBeenCalledTimes(1)
  })

  test('with --yes sends without looking the phone up, under the idempotency key it gets', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })([...ARGS, '--yes', '--idempotency-key', 'otp-send-1'])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(sent)
    expect(mocks.getTenDlcBrandOtp).not.toHaveBeenCalled()
    expect(mocks.triggerTenDlcBrandOtp).toHaveBeenCalledWith(
      {
        headers: { idempotencyKey: 'otp-send-1' },
        path: { brandId: BRAND_ID, [tenDlcOrganizationField]: ORGANIZATION_ID }
      },
      undefined
    )
  })

  test('rejects a brand ID that is not one before it calls Photon', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })([
      'org',
      '10dlc',
      'brand',
      'otp',
      'send',
      'brand_1',
      '--org',
      ORGANIZATION_ID,
      '--yes'
    ])

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(mocks.triggerTenDlcBrandOtp).not.toHaveBeenCalled()
  })
})

describe('org 10dlc brand otp verify', () => {
  test('sends --code under the idempotency key it gets, and writes the code to no local file', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })([
      ...VERIFY,
      '--code',
      ' Zq81xK ',
      '--idempotency-key',
      'otp-verify-1',
      '--yes'
    ])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(verified)
    expect(mocks.verifyTenDlcBrandOtp).toHaveBeenCalledWith(
      {
        body: { otpPin: 'Zq81xK' },
        headers: { idempotencyKey: 'otp-verify-1' },
        path: { brandId: BRAND_ID, [tenDlcOrganizationField]: ORGANIZATION_ID }
      },
      undefined
    )
    for (const contents of await filesUnder(configDirectory)) {
      expect(contents).not.toContain('Zq81xK')
    }
  })

  test('at a terminal with --yes reads the code without echo, and asks nothing else', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await terminalInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope,
      stdin: secretTerminal('Zq81xK')
    })([...VERIFY, '--yes'])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toContain('OTP verification code:')
    expect(result.stderr).not.toContain('Zq81xK')
    expect(result.stderr).not.toContain('[y/N]')
    expect(result.stdout).toContain(
      'Verified the brand with its one-time code.'
    )
    expect(mocks.verifyTenDlcBrandOtp).toHaveBeenCalledWith(
      expect.objectContaining({ body: { otpPin: 'Zq81xK' } }),
      undefined
    )
  })

  test('at a terminal asks first, and on no reads no code and sends nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const declined = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      {
        organizationScope: mocks.scope,
        stdin: terminal('n\n')
      }
    )(VERIFY)

    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toBe(
      `Organization: ${ORGANIZATION_ID}, from --org\nVerify 10DLC brand ${BRAND_ID} in organization ${ORGANIZATION_ID} with its one-time code? A wrong code uses up one of the brand's attempts. [y/N] Cancelled.\n`
    )
    expect(mocks.verifyTenDlcBrandOtp).not.toHaveBeenCalled()
  })

  test.each([
    ['without a terminal or --code', [], 'Pass the OTP with --code.'],
    [
      'with a code that is not 4–10 letters or numbers',
      ['--code', '12-4'],
      'OTP code must contain 4–10 ASCII letters or numbers.'
    ]
  ])('%s fails before it calls Photon', async (_case, args, shown) => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = organization()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })([...VERIFY, ...args])

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout).error.detail).toContain(shown)
    expect(mocks.verifyTenDlcBrandOtp).not.toHaveBeenCalled()
  })
})
