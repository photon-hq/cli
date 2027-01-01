import { argumentValidationError } from '../core/errors.ts'
import { validateId } from '../core/photon-id.ts'
import { invalidInput, requiredText } from '../core/validation.ts'
import {
  fields,
  type JsonFields,
  parseInput,
  replaced,
  trimmed,
  upperCased,
  url
} from './ten-dlc-input.ts'

export const MAXIMUM_TEN_DLC_PROFILE_BYTES = 16 * 1024

const EIN_PATTERN = /^(\d{2})-?(\d{7})$/u

// The verticals the interactive questions name. The API decides which ones it
// takes.
export const TEN_DLC_VERTICALS = [
  'agriculture',
  'communication',
  'construction',
  'education',
  'energy',
  'entertainment',
  'financial',
  'gambling',
  'government',
  'healthcare',
  'hospitality',
  'human_resources',
  'insurance',
  'legal',
  'manufacturing',
  'ngo',
  'political',
  'postal',
  'professional',
  'real_estate',
  'retail',
  'technology',
  'transportation'
] as const

export type TenDlcEditableField =
  | 'address'
  | 'companyName'
  | 'displayName'
  | 'ein'
  | 'email'
  | 'entityType'
  | 'firstName'
  | 'lastName'
  | 'phone'
  | 'supportEmail'
  | 'vertical'
  | 'website'

const tidyProfile = fields({
  address: fields({
    city: trimmed,
    country: upperCased,
    postalCode: trimmed,
    state: upperCased,
    street: trimmed
  }),
  companyName: trimmed,
  displayName: trimmed,
  ein: replaced(EIN_PATTERN, '$1-$2'),
  email: trimmed,
  firstName: trimmed,
  lastName: trimmed,
  phone: trimmed,
  supportEmail: trimmed,
  website: url
})

// What a complete profile names. The API merges an edit into the profile it
// holds, so it can't tell that a replacement left a field out.
const COMPLETE_ADDRESS = ['city', 'postalCode', 'state', 'street']
const COMPLETE_PROFILE = [
  'address',
  'displayName',
  'email',
  'firstName',
  'lastName',
  'phone',
  'supportEmail',
  'type',
  'vertical'
]
const COMPLETE_ORGANIZATION_PROFILE = [
  ...COMPLETE_PROFILE,
  'companyName',
  'ein',
  'entityType',
  'website'
]

// A JSON Merge Patch: the fields the profile names change, and the rest keep
// their values. A complete profile names every field, so it replaces them all.
export interface TenDlcBrandUpdate {
  profile: JsonFields
}

const missingFields = (profile: JsonFields): string[][] => {
  const { address } = profile
  const names =
    profile.type === 'organization'
      ? COMPLETE_ORGANIZATION_PROFILE
      : COMPLETE_PROFILE
  return [
    ...names
      .filter((name) => !Object.hasOwn(profile, name))
      .map((name) => [name]),
    ...(typeof address === 'object' && address !== null
      ? COMPLETE_ADDRESS.filter((name) => !Object.hasOwn(address, name)).map(
          (name) => ['address', name]
        )
      : [])
  ]
}

export const parseTenDlcProfile = (serialized: string): JsonFields =>
  parseInput(serialized, tidyProfile, 'Profile input')

export const parseTenDlcBrandUpdate = (
  serialized: string,
  replace: boolean
): TenDlcBrandUpdate => {
  const profile = parseTenDlcProfile(serialized)
  const missing = replace ? missingFields(profile) : []
  if (missing.length > 0) {
    throw argumentValidationError(
      '--replace needs the complete profile. To change only some fields, leave --replace out.',
      {
        issues: missing.map((path) => ({
          code: 'missing_field',
          message: 'The profile has no such field.',
          path
        }))
      }
    )
  }
  return { profile }
}

export const validateTenDlcBrandId = (value: string): string =>
  validateId('tenDlcBrand', value, '10DLC brand ID')

/** --limit on a list that reads one page, whose size the API caps. */
export const validateTenDlcLimit = (limit: number): number => {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw invalidInput('Limit must be a positive integer.')
  }
  return limit
}

export const validateTenDlcPagination = (
  limit: number | undefined,
  pageToken: string | undefined,
  status: string | undefined
): { limit: number; pageToken?: string; status?: string } => ({
  limit: validateTenDlcLimit(limit ?? 30),
  ...(pageToken === undefined
    ? {}
    : { pageToken: requiredText(pageToken, 'Page token') }),
  ...(status === undefined
    ? {}
    : { status: requiredText(status, 'Brand status') })
})
