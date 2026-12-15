import {
  type GetTenDlcBrandOtpOutput,
  GetTenDlcBrandOtpOutputSchema,
  type TriggerTenDlcBrandOtpOutput,
  TriggerTenDlcBrandOtpOutputSchema,
  type VerifyTenDlcBrandOtpOutput,
  VerifyTenDlcBrandOtpOutputSchema
} from '@photon-ai/api-public'
import { otpVerification, tenDlcSegment } from '../target-support.ts'
import {
  type Declared,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const BRAND_ID = 'pho_brd_00000000000000000000000001'
const OTP = `/v1/organizations/${ORGANIZATION_ID}/${tenDlcSegment}/brands/${BRAND_ID}/otp`

const notRequested = withNewField({
  brandId: BRAND_ID,
  phoneLast4: '0123',
  status: 'not_requested'
}) satisfies Declared<GetTenDlcBrandOtpOutput>

const sent = withNewField({
  attemptsRemaining: 3,
  brandId: BRAND_ID,
  expiresAt: '2026-07-31T18:10:00.000Z',
  phoneLast4: '0123',
  retryAfterSeconds: 60,
  status: 'sent'
}) satisfies Declared<TriggerTenDlcBrandOtpOutput>

const verified = withNewField({
  brandId: BRAND_ID,
  phoneLast4: '0123',
  status: 'verified'
}) satisfies Declared<VerifyTenDlcBrandOtpOutput>

export const TEN_DLC_OTP_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: [BRAND_ID, ...ORGANIZATION],
    command: 'org 10dlc brand otp view',
    route: { body: withNewField(notRequested), method: 'GET', path: OTP },
    schema: GetTenDlcBrandOtpOutputSchema,
    shows: 'not_requested'
  }),
  printsResponse({
    args: [
      BRAND_ID,
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-otp-send'
    ],
    command: 'org 10dlc brand otp send',
    route: {
      body: withNewField(sent),
      method: 'POST',
      path: OTP,
      status: 202
    },
    schema: TriggerTenDlcBrandOtpOutputSchema,
    shows: 'Photon is sending the verification code.'
  }),
  printsResponse({
    args: [
      BRAND_ID,
      '--code',
      '123456',
      ...ORGANIZATION,
      '--idempotency-key',
      'golden-otp-verify',
      '--yes'
    ],
    command: 'org 10dlc brand otp verify',
    route: {
      body: withNewField(verified),
      method: otpVerification.method,
      path: `${OTP}${otpVerification.suffix}`,
      requestBody: { otpPin: '123456' }
    },
    schema: VerifyTenDlcBrandOtpOutputSchema,
    shows: 'verified'
  })
]
