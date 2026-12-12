import type { CommandRunner } from 'gunshi'
import { invalidInput } from '../../../core/validation.ts'
import { validateIdempotencyKey } from '../../../operation/types.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import { tenDlcOtpDetails } from '../../../organization/ten-dlc-otp-presenter.ts'
import {
  MAXIMUM_TEN_DLC_OTP_CODE_BYTES,
  validateTenDlcOtpCode
} from '../../../organization/validation.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  TenDlcOtpSendParams,
  TenDlcOtpVerifyParams
} from './definition.ts'

// It texts a person, so it asks first, and the question names the phone it
// texts, which it looks up only when it's going to ask.
export const runOtpSend: CommandRunner<TenDlcOtpSendParams> = async (
  context
) => {
  const { photon } = context.extensions
  const brandId = context.values['brand-id']
  const organizationId = await resolveOrganizationId(photon)
  if (context.values.yes !== true) {
    const { phoneLast4 } = await photon.organizations.getTenDlcBrandOtp(
      organizationId,
      brandId
    )
    const confirmed = await confirmRiskyAction(context, {
      action: `text a verification code to the phone ending ${phoneLast4} for 10DLC brand ${brandId} in organization ${organizationId}`,
      scope: { org: organizationId }
    })
    if (!confirmed) {
      cancelled(photon)
      return
    }
  }
  const { result } = await photon.operations.execute(
    { brandId, kind: 'ten-dlc-brand-otp.trigger', organizationId },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      await photon.organizations.triggerTenDlcBrandOtp(
        organizationId,
        brandId,
        idempotencyKey
      )
  )
  photon.output.success(result, [
    photon.output.style('green', 'Photon is sending the verification code.'),
    ...tenDlcOtpDetails(photon.output, result)
  ])
}

// The code is a one-time secret: it's read without echo when --code isn't
// given, and it stays out of the operation journal, since a replay would
// spend an attempt on a code that has expired. Verifying submits the code to
// the brand's registration, so it asks first, before it reads the code.
export const runOtpVerify: CommandRunner<TenDlcOtpVerifyParams> = async (
  context
) => {
  const { photon } = context.extensions
  const { code: given, idempotencyKey } = context.values
  const brandId = context.values['brand-id']
  const { blocker } = photon.input
  if (given === undefined && blocker !== undefined) {
    throw invalidInput(
      `Pass the OTP with --code. Photon can't ask for it: ${blocker}.`
    )
  }
  const organizationId = await resolveOrganizationId(photon)
  const givenCode =
    given === undefined ? undefined : validateTenDlcOtpCode(given)
  const confirmed = await confirmRiskyAction(context, {
    action: `verify 10DLC brand ${brandId} in organization ${organizationId} with its one-time code`,
    consequence: "A wrong code uses up one of the brand's attempts.",
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const code =
    givenCode ??
    validateTenDlcOtpCode(
      await photon.input.promptSecret(
        'OTP verification code',
        MAXIMUM_TEN_DLC_OTP_CODE_BYTES
      )
    )
  const result = await photon.organizations.verifyTenDlcBrandOtp(
    organizationId,
    brandId,
    code,
    idempotencyKey === undefined
      ? undefined
      : validateIdempotencyKey(idempotencyKey)
  )
  photon.output.success(result, [
    photon.output.style('green', 'Verified the brand with its one-time code.'),
    ...tenDlcOtpDetails(photon.output, result)
  ])
}
