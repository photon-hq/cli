import { invalidInput } from '../core/validation.ts'

export const MAXIMUM_TEN_DLC_OTP_CODE_BYTES = 128

const OTP_CODE_PATTERN = /^[A-Za-z0-9]{4,10}$/u

export const validateTenDlcOtpCode = (value: string): string => {
  const code = value.trim()
  if (!OTP_CODE_PATTERN.test(code)) {
    throw invalidInput('OTP code must contain 4–10 ASCII letters or numbers.')
  }
  return code
}
