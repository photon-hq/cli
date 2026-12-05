import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../core/photon-id.ts'
import { idempotencyKeyArg, yesArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type TenDlcParams = PhotonCommandParams

const otpSendArgs = {
  'brand-id': {
    description: 'Canonical 10DLC brand ID',
    parse: idArgument('tenDlcBrand', '10DLC brand ID'),
    type: 'positional'
  },
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const

const otpVerifyArgs = {
  'brand-id': otpSendArgs['brand-id'],
  code: {
    description: 'OTP code (may be visible in shell history)',
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg
} as const

export type TenDlcOtpSendParams = PhotonCommandParams<typeof otpSendArgs>
export type TenDlcOtpVerifyParams = PhotonCommandParams<typeof otpVerifyArgs>

const otpSendDefinition = defineWithTypes<TenDlcOtpSendParams>()({
  args: otpSendArgs,
  description: 'Send sole-proprietor OTP',
  name: 'send',
  toKebab: true
})

const otpVerifyDefinition = defineWithTypes<TenDlcOtpVerifyParams>()({
  args: otpVerifyArgs,
  description: 'Verify sole-proprietor OTP',
  name: 'verify',
  toKebab: true
})

// view is generated from the API contract and joins this group.
const otpCommand = defineWithTypes<TenDlcParams>()({
  description: 'Verify a sole-proprietor brand with a one-time code',
  name: 'otp',
  subCommands: {
    send: tested(
      skip(
        'It texts a verification code to a person, and it asks before it runs.'
      ),
      beta(
        lazyWithTypes<TenDlcOtpSendParams>()(
          async () => (await import('./run.ts')).runOtpSend,
          otpSendDefinition
        )
      )
    ),
    verify: tested(
      skip('It needs the code Photon texts to a person.'),
      beta(
        lazyWithTypes<TenDlcOtpVerifyParams>()(
          async () => (await import('./run.ts')).runOtpVerify,
          otpVerifyDefinition
        )
      )
    )
  }
})

const brandCommand = defineWithTypes<TenDlcParams>()({
  description: 'Verify 10DLC brands',
  name: 'brand',
  subCommands: { otp: otpCommand }
})

export const orgTenDlcCommand = defineWithTypes<TenDlcParams>()({
  description: '10DLC registration for US SMS',
  name: '10dlc',
  subCommands: { brand: brandCommand }
})
