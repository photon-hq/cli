import { requiredText } from '../core/validation.ts'

export const MAXIMUM_TEN_DLC_OTP_CODE_BYTES = 128

export const validateTenDlcOtpCode = (value: string): string =>
  requiredText(value, 'OTP code')
