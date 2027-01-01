import type { CreateProjectApiKeyInput } from '#sdk-operations'
import { sdkEnumValues } from '../core/validation.ts'

export type ApiKeyPermission =
  CreateProjectApiKeyInput['body']['permissions'][number]

// The permissions help names. The API decides which ones it grants, so the
// CLI sends any other value too.
const API_KEY_PERMISSIONS = sdkEnumValues<ApiKeyPermission>()([
  'calls:read',
  'insights:read',
  'insights:write',
  'messages:read',
  'models:use',
  'platforms:read',
  'platforms:write',
  'project:read',
  'project:read_billing',
  'project:read_usage',
  'project:write'
])

export const API_KEY_PERMISSIONS_HELP = `such as ${API_KEY_PERMISSIONS.join(', ')}`

/** --area-code, --country and --promotion-code on an SMS number purchase. */
export interface SmsPurchaseInput {
  areaCode?: string
  countryCode: string
  promotionCode?: string
}
