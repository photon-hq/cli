import { z } from 'zod'
import { argumentValidationError } from '../core/errors.ts'
import { validateId } from '../core/photon-id.ts'
import {
  boundedText,
  invalidInput,
  validateOpaqueToken
} from '../core/validation.ts'

export const MAXIMUM_TEN_DLC_PROFILE_BYTES = 16 * 1024
export const MAXIMUM_TEN_DLC_PAGE_SIZE = 100

const CONTROL_OR_FORMAT_CHARACTER_PATTERN = /[\p{Cc}\p{Cf}]/u
const ORGANIZATION_PHONE_PATTERN = /^\+[1-9]\d{7,14}$/u
const SOLE_PROPRIETOR_PHONE_PATTERN = /^\+1\d{10}$/u
const EIN_PATTERN = /^(\d{2})-?(\d{7})$/u
const POSTAL_CODE_PATTERN = /^\d{5}$/u
const STATE_PATTERN = /^[A-Z]{2}$/u
const EMAIL_PATTERN =
  /^(?!\.)(?!.*\.\.)([A-Za-z0-9_'+\-.]*)[A-Za-z0-9_+-]@([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u
const MAXIMUM_PAGE_TOKEN_LENGTH = 2048
const MAXIMUM_STATUS_LENGTH = 128
const MAXIMUM_PROFILE_TEXT_LENGTH = 100
const MAXIMUM_SUPPORT_EMAIL_LENGTH = 254
const MAXIMUM_WEBSITE_LENGTH = 100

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

const TEN_DLC_EDITABLE_FIELDS = [
  'address',
  'companyName',
  'displayName',
  'ein',
  'email',
  'entityType',
  'firstName',
  'lastName',
  'phone',
  'supportEmail',
  'vertical',
  'website'
] as const

export type TenDlcEditableField = (typeof TEN_DLC_EDITABLE_FIELDS)[number]

const safeText = (maximumLength: number) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1).max(maximumLength))
    .refine((value) => !CONTROL_OR_FORMAT_CHARACTER_PATTERN.test(value), {
      message: 'Control and format characters are not allowed.'
    })

const addressSchema = z.strictObject({
  city: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  postalCode: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().regex(POSTAL_CODE_PATTERN)),
  state: z
    .string()
    .transform((value) => value.trim().toUpperCase())
    .pipe(z.string().regex(STATE_PATTERN)),
  street: safeText(MAXIMUM_PROFILE_TEXT_LENGTH)
})

const emailSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().max(MAXIMUM_PROFILE_TEXT_LENGTH).regex(EMAIL_PATTERN))

const supportEmailSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().max(MAXIMUM_SUPPORT_EMAIL_LENGTH).regex(EMAIL_PATTERN))

const einSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().regex(EIN_PATTERN))
  .transform((value) => value.replace(EIN_PATTERN, '$1-$2'))

const websiteSchema = z
  .string()
  .transform((value) => value.trim())
  .superRefine((value, context) => {
    if (CONTROL_OR_FORMAT_CHARACTER_PATTERN.test(value)) {
      context.addIssue({
        code: 'custom',
        message: 'Control and format characters are not allowed.'
      })
      return
    }
    if (value.length === 0 || value.length > MAXIMUM_WEBSITE_LENGTH) {
      context.addIssue({
        code: 'custom',
        message: `Website must contain 1–${MAXIMUM_WEBSITE_LENGTH.toString()} characters.`
      })
      return
    }
    if (!URL.canParse(value)) {
      context.addIssue({
        code: 'custom',
        message: 'Website must be a valid absolute HTTP(S) URL.'
      })
      return
    }
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) {
      context.addIssue({
        code: 'custom',
        message: 'Website must use HTTP or HTTPS.'
      })
    }
    if (url.username.length > 0 || url.password.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'Website cannot contain credentials.'
      })
    }
    if (url.hash.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'Website cannot contain a fragment.'
      })
    }
  })
  .transform((value) => new URL(value).toString())
  .refine((value) => value.length <= MAXIMUM_WEBSITE_LENGTH, {
    message: `Website cannot exceed ${MAXIMUM_WEBSITE_LENGTH.toString()} characters after normalization.`
  })

const organizationProfileSchema = z.strictObject({
  address: addressSchema,
  companyName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  displayName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  ein: einSchema,
  email: emailSchema,
  entityType: z.enum(['private_profit', 'non_profit']),
  firstName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  lastName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  phone: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(20).regex(ORGANIZATION_PHONE_PATTERN)),
  supportEmail: supportEmailSchema,
  type: z.literal('organization'),
  vertical: z.enum(TEN_DLC_VERTICALS),
  website: websiteSchema
})

const soleProprietorProfileSchema = z.strictObject({
  address: addressSchema,
  displayName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  email: emailSchema,
  firstName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  lastName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH),
  phone: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().regex(SOLE_PROPRIETOR_PHONE_PATTERN)),
  supportEmail: supportEmailSchema,
  type: z.literal('sole_proprietor'),
  vertical: z.enum(TEN_DLC_VERTICALS)
})

const organizationPatchSchema = z.strictObject({
  address: addressSchema.optional(),
  companyName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  displayName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  ein: einSchema.optional(),
  email: emailSchema.optional(),
  entityType: z.enum(['private_profit', 'non_profit']).optional(),
  firstName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  lastName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  phone: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(20).regex(ORGANIZATION_PHONE_PATTERN))
    .optional(),
  supportEmail: supportEmailSchema.optional(),
  type: z.literal('organization'),
  vertical: z.enum(TEN_DLC_VERTICALS).optional(),
  website: websiteSchema.optional()
})

const soleProprietorPatchSchema = z.strictObject({
  address: addressSchema.optional(),
  displayName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  email: emailSchema.optional(),
  firstName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  lastName: safeText(MAXIMUM_PROFILE_TEXT_LENGTH).optional(),
  phone: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().regex(SOLE_PROPRIETOR_PHONE_PATTERN))
    .optional(),
  supportEmail: supportEmailSchema.optional(),
  type: z.literal('sole_proprietor'),
  vertical: z.enum(TEN_DLC_VERTICALS).optional()
})

const completeProfileSchema = z.discriminatedUnion('type', [
  organizationProfileSchema,
  soleProprietorProfileSchema
])

const patchProfileSchema = z.union([
  organizationPatchSchema,
  soleProprietorPatchSchema
])

export type TenDlcProfile = z.infer<typeof completeProfileSchema>
type JsonOptionalFields<Value> = Value extends object
  ? { [Key in keyof Value]: Exclude<Value[Key], undefined> }
  : Value
export type TenDlcProfilePatch = JsonOptionalFields<
  z.infer<typeof patchProfileSchema>
>

// A JSON Merge Patch: the fields the profile names change, and the rest keep
// their values. A complete profile names every field, so it replaces them all.
export interface TenDlcBrandUpdate {
  profile: TenDlcProfile | TenDlcProfilePatch
}

const safeIssuePath = (path: PropertyKey[]): (number | string)[] =>
  path.map((part) =>
    typeof part === 'symbol' ? (part.description ?? '') : part
  )

const safeIssueMessage = (issue: { code: string; message: string }): string =>
  issue.code === 'unrecognized_keys'
    ? 'Unknown fields are not allowed.'
    : issue.message

const parseDocument = <Result>(
  serialized: string,
  schema: z.ZodType<Result>,
  label: string
): Result => {
  let invalidJson = false
  let parsed: unknown
  try {
    parsed = JSON.parse(serialized) as unknown
  } catch {
    invalidJson = true
  }
  if (invalidJson) {
    throw argumentValidationError(`${label} must contain valid JSON.`)
  }
  const result = schema.safeParse(parsed)
  if (!result.success) {
    throw argumentValidationError(
      `${label} does not match the supported 10DLC profile schema.`,
      {
        issues: result.error.issues.slice(0, 50).map((issue) => ({
          code: issue.code,
          message: safeIssueMessage(issue),
          path: safeIssuePath(issue.path)
        }))
      }
    )
  }
  return result.data
}

export const parseTenDlcProfile = (serialized: string): TenDlcProfile =>
  parseDocument(serialized, completeProfileSchema, 'Profile input')

export const parseTenDlcBrandUpdate = (
  serialized: string,
  replace: boolean
): TenDlcBrandUpdate => {
  if (replace) {
    return {
      profile: parseDocument(serialized, completeProfileSchema, 'Profile input')
    }
  }
  const profile = parseDocument(
    serialized,
    patchProfileSchema,
    'Profile patch input'
  )
  if (!TEN_DLC_EDITABLE_FIELDS.some((field) => Object.hasOwn(profile, field))) {
    throw invalidInput(
      'Profile patch input must contain at least one editable field in addition to type.'
    )
  }
  return { profile: profile as TenDlcProfilePatch }
}

export const validateTenDlcBrandId = (value: string): string =>
  validateId('tenDlcBrand', value, '10DLC brand ID')

export const validateTenDlcPagination = (
  limit: number | undefined,
  pageToken: string | undefined,
  status: string | undefined
): { limit: number; pageToken?: string; status?: string } => {
  const normalizedLimit = limit ?? 30
  if (
    !Number.isSafeInteger(normalizedLimit) ||
    normalizedLimit < 1 ||
    normalizedLimit > MAXIMUM_TEN_DLC_PAGE_SIZE
  ) {
    throw invalidInput(
      `Limit must be an integer from 1 to ${MAXIMUM_TEN_DLC_PAGE_SIZE.toString()}.`
    )
  }
  return {
    limit: normalizedLimit,
    ...(pageToken === undefined
      ? {}
      : {
          pageToken: validateOpaqueToken(
            pageToken,
            'Page token',
            MAXIMUM_PAGE_TOKEN_LENGTH
          )
        }),
    ...(status === undefined
      ? {}
      : {
          status: boundedText(status, 'Brand status', MAXIMUM_STATUS_LENGTH)
        })
  }
}
