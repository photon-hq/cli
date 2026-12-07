import type { CliOutput } from '../core/output.ts'
import { detail } from '../core/presenter.ts'

/** A 10DLC brand's OTP verification state, as Photon redacts it. */
export interface TenDlcOtp {
  attemptsRemaining?: number | undefined
  brandId: string
  expiresAt?: string | undefined
  phoneLast4: string
  retryAfterSeconds?: number | undefined
  status: string
}

export const tenDlcStatus = (value: string): string =>
  value.replaceAll('_', ' ')

export const tenDlcOtpDetails = (
  output: CliOutput,
  otp: TenDlcOtp,
  heading = '10DLC OTP'
): string[] =>
  detail(output, heading, [
    { label: 'Brand ID', value: otp.brandId },
    { label: 'Status', value: tenDlcStatus(otp.status) },
    { label: 'Phone last four', value: otp.phoneLast4 },
    { label: 'Attempts remaining', value: otp.attemptsRemaining },
    { label: 'Expires', value: otp.expiresAt },
    { label: 'Retry after', value: otp.retryAfterSeconds }
  ])
