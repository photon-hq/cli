import { createHash } from 'node:crypto'
import { z } from 'zod'
import type {
  CreateTenDlcCampaignInput,
  ListTenDlcCampaignsInput,
  UpdateTenDlcCampaignInput
} from '#sdk-operations'
import { argumentValidationError } from '../core/errors.ts'
import { validateId } from '../core/photon-id.ts'
import {
  invalidInput,
  type KnownEnumValue,
  validateOpaqueToken
} from '../core/validation.ts'
import { validateTenDlcBrandId } from './ten-dlc-validation.ts'

export const MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES = 64 * 1024
export const MAXIMUM_TEN_DLC_CAMPAIGN_PAGE_SIZE = 100
export const MINIMUM_TEN_DLC_CAMPAIGN_USE_CASES = 1
export const MAXIMUM_TEN_DLC_CAMPAIGN_USE_CASES = 5

const CAMPAIGN_IDEMPOTENCY_KEY_PATTERN = /^[!-~]{8,128}$/u
// RFC 9110 §8.8.3: the characters a strong entity tag may hold inside its
// quotes, which If-Match adds.
const CAMPAIGN_ETAG_PATTERN = /^[!#-~]{1,256}$/u
const CONTROL_OR_FORMAT_CHARACTER_PATTERN = /[\p{Cc}\p{Cf}]/u
const MAXIMUM_PAGE_TOKEN_LENGTH = 2048
const MAXIMUM_URL_LENGTH = 2048

type SdkCampaignStatus = NonNullable<
  NonNullable<ListTenDlcCampaignsInput['query']>['status']
>
type SdkCampaignUseCase = CreateTenDlcCampaignInput['body']['useCases'][number]
type SdkCampaignPatchField = keyof UpdateTenDlcCampaignInput['body']

const sdkEnumValues =
  <Expected extends string>() =>
  <const Values extends readonly Expected[]>(
    values: Exclude<KnownEnumValue<Expected>, Values[number]> extends never
      ? Values
      : never
  ): Values =>
    values

export const TEN_DLC_CAMPAIGN_STATUSES = sdkEnumValues<SdkCampaignStatus>()([
  'awaiting_brand_verification',
  'awaiting_brand_qualification',
  'submitting',
  'reviewing',
  'action_required',
  'activating',
  'ready',
  'suspended',
  'expired',
  'support_required'
])

export const TEN_DLC_CAMPAIGN_USE_CASES = sdkEnumValues<SdkCampaignUseCase>()([
  '2FA',
  'ACCOUNT_NOTIFICATION',
  'CUSTOMER_CARE',
  'DELIVERY_NOTIFICATION',
  'FRAUD_ALERT',
  'HIGHER_EDUCATION',
  'MARKETING',
  'POLLING_VOTING',
  'PUBLIC_SERVICE_ANNOUNCEMENT',
  'SECURITY_ALERT'
])

const TEN_DLC_CAMPAIGN_PATCH_FIELDS = sdkEnumValues<SdkCampaignPatchField>()([
  'name',
  'description',
  'messageFlow',
  'sampleMessages',
  'optInMessage',
  'optOutMessage',
  'helpMessage',
  'optInKeywords',
  'optOutKeywords',
  'helpKeywords',
  'privacyPolicyUrl',
  'termsAndConditionsUrl',
  'embeddedLinks',
  'embeddedPhoneNumbers',
  'embeddedLinkSample'
])

const normalizeMultilineText = (value: string): string =>
  value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim()

const multilineText = (minimumLength: number, maximumLength: number) =>
  z
    .string()
    .transform(normalizeMultilineText)
    .pipe(z.string().min(minimumLength).max(maximumLength))
    .refine(
      (value) =>
        !CONTROL_OR_FORMAT_CHARACTER_PATTERN.test(value.replaceAll('\n', '')),
      {
        message:
          'Control and format characters other than newlines are not allowed.'
      }
    )

const safeHttpUrl = z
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
    if (value.length === 0 || value.length > MAXIMUM_URL_LENGTH) {
      context.addIssue({
        code: 'custom',
        message: `URL must contain 1–${MAXIMUM_URL_LENGTH.toString()} characters.`
      })
      return
    }
    if (!URL.canParse(value)) {
      context.addIssue({
        code: 'custom',
        message: 'URL must be a valid absolute HTTP(S) URL.'
      })
      return
    }
    const parsed = new URL(value)
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      context.addIssue({
        code: 'custom',
        message: 'URL must use HTTP or HTTPS.'
      })
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'URL cannot contain credentials.'
      })
    }
    if (parsed.hash.length > 0) {
      context.addIssue({
        code: 'custom',
        message: 'URL cannot contain a fragment.'
      })
    }
  })
  .transform((value) => new URL(value).toString())
  .refine((value) => value.length <= MAXIMUM_URL_LENGTH, {
    message: `URL cannot exceed ${MAXIMUM_URL_LENGTH.toString()} characters after normalization.`
  })

const campaignNameSchema = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1).max(64))
  .refine((value) => !CONTROL_OR_FORMAT_CHARACTER_PATTERN.test(value), {
    message: 'Control and format characters are not allowed.'
  })

const sampleMessagesSchema = z
  .array(multilineText(20, 255))
  .min(2)
  .max(5)
  .refine(
    (messages) =>
      new Set(messages.map((message) => message.toLowerCase())).size ===
      messages.length,
    { message: 'Representative messages must be unique.' }
  )
const useCaseSchema = z.enum(TEN_DLC_CAMPAIGN_USE_CASES)
const useCasesSchema = z
  .array(useCaseSchema)
  .min(MINIMUM_TEN_DLC_CAMPAIGN_USE_CASES)
  .max(MAXIMUM_TEN_DLC_CAMPAIGN_USE_CASES)
  .refine((useCases) => new Set(useCases).size === useCases.length, {
    message: 'Campaign use cases must be unique.'
  })
  .transform((useCases) => [...useCases].sort())

const keywordsSchema = z.array(z.string().regex(/^[A-Z0-9]+$/u)).min(1)
const responseMessages = {
  helpKeywords: keywordsSchema.optional(),
  helpMessage: multilineText(20, 320).optional(),
  optInKeywords: keywordsSchema.optional(),
  optInMessage: multilineText(20, 320).optional(),
  optOutKeywords: keywordsSchema.optional(),
  optOutMessage: multilineText(20, 320).optional()
}

export const tenDlcCampaignInputSchema = z
  .strictObject({
    ...responseMessages,
    description: multilineText(40, 4096),
    embeddedLinkSample: safeHttpUrl.optional(),
    embeddedLinks: z.boolean(),
    embeddedPhoneNumbers: z.boolean(),
    messageFlow: multilineText(40, 2048),
    name: campaignNameSchema,
    privacyPolicyUrl: safeHttpUrl,
    sampleMessages: sampleMessagesSchema,
    subscriberHelp: z.literal(true),
    subscriberOptIn: z.literal(true),
    subscriberOptOut: z.literal(true),
    termsAndConditionsAccepted: z.literal(true),
    termsAndConditionsUrl: safeHttpUrl,
    useCases: useCasesSchema
  })
  .superRefine((campaign, context) => {
    if (campaign.sampleMessages.length < campaign.useCases.length) {
      context.addIssue({
        code: 'custom',
        message:
          'Provide at least one representative message per selected use case.',
        path: ['sampleMessages']
      })
    }
    if (!campaign.embeddedLinks && campaign.embeddedLinkSample !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'embeddedLinkSample requires embeddedLinks to be true.',
        path: ['embeddedLinkSample']
      })
    }
  })

// The journal keeps the etag a command sent beside its body, and sends it
// again in If-Match on replay.
const campaignEtagSchema = z.string().min(1).max(256)

const tenDlcCampaignResubmissionSchema = z.strictObject({
  appealReason: multilineText(20, 2000).optional()
})

export const tenDlcCampaignResubmitInputSchema =
  tenDlcCampaignResubmissionSchema.extend({ etag: campaignEtagSchema })

const campaignPatchFields = {
  ...responseMessages,
  description: multilineText(40, 4096).optional(),
  embeddedLinkSample: safeHttpUrl.nullable().optional(),
  embeddedLinks: z.boolean().optional(),
  embeddedPhoneNumbers: z.boolean().optional(),
  messageFlow: multilineText(40, 2048).optional(),
  name: campaignNameSchema.optional(),
  privacyPolicyUrl: safeHttpUrl.optional(),
  sampleMessages: sampleMessagesSchema.optional(),
  termsAndConditionsUrl: safeHttpUrl.optional()
}

const namesCampaignField = (
  patch: Partial<Record<SdkCampaignPatchField, unknown>>
): boolean =>
  TEN_DLC_CAMPAIGN_PATCH_FIELDS.some((field) => patch[field] !== undefined)

const namesCampaignFieldIssue = {
  message: 'Name at least one campaign field to change.'
}

const tenDlcCampaignPatchSchema = z
  .strictObject(campaignPatchFields)
  .refine(namesCampaignField, namesCampaignFieldIssue)

export const tenDlcCampaignUpdateInputSchema = z
  .strictObject({ ...campaignPatchFields, etag: campaignEtagSchema })
  .refine(namesCampaignField, namesCampaignFieldIssue)

// Campaign edits recorded before updates became JSON Merge Patch, with the
// fields they changed named in updateMask.
export const fieldMaskTenDlcCampaignUpdateInputSchema = z
  .strictObject({
    ...campaignPatchFields,
    etag: campaignEtagSchema,
    updateMask: z
      .array(z.enum(TEN_DLC_CAMPAIGN_PATCH_FIELDS))
      .min(1)
      .max(TEN_DLC_CAMPAIGN_PATCH_FIELDS.length)
      .refine((paths) => new Set(paths).size === paths.length, {
        message: 'Update paths must be unique.'
      })
  })
  .superRefine((update, context) => {
    for (const path of TEN_DLC_CAMPAIGN_PATCH_FIELDS) {
      const named = update.updateMask.includes(path)
      const supplied = update[path] !== undefined
      if (named && !supplied) {
        context.addIssue({
          code: 'custom',
          message: `${path} is named by updateMask but has no value.`,
          path: [path]
        })
      }
      if (supplied && !named) {
        context.addIssue({
          code: 'custom',
          message: `${path} was supplied but is not named by updateMask.`,
          path: ['updateMask']
        })
      }
    }
  })

const LEGACY_TEN_DLC_CAMPAIGN_UPDATE_PATHS = ['name', 'sampleMessages'] as const
const legacySampleMessagesSchema = z
  .array(multilineText(1, 1024))
  .min(2)
  .max(5)
  .refine(
    (messages) =>
      new Set(messages.map((message) => message.toLowerCase())).size ===
      messages.length,
    { message: 'Representative messages must be unique.' }
  )
export const legacyTenDlcCampaignInputSchema = z
  .strictObject({
    description: multilineText(40, 4096),
    embeddedLinkSample: safeHttpUrl.optional(),
    embeddedLinks: z.boolean(),
    embeddedPhoneNumbers: z.boolean(),
    messageFlow: multilineText(40, 4096),
    name: campaignNameSchema,
    sampleMessages: legacySampleMessagesSchema,
    subscriberHelp: z.literal(true),
    subscriberOptIn: z.literal(true),
    subscriberOptOut: z.literal(true),
    termsAndConditionsAccepted: z.literal(true),
    useCases: useCasesSchema
  })
  .superRefine((campaign, context) => {
    if (campaign.sampleMessages.length < campaign.useCases.length) {
      context.addIssue({
        code: 'custom',
        message:
          'Provide at least one representative message per selected use case.',
        path: ['sampleMessages']
      })
    }
    if (!campaign.embeddedLinks && campaign.embeddedLinkSample !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'embeddedLinkSample requires embeddedLinks to be true.',
        path: ['embeddedLinkSample']
      })
    }
  })

export const legacyTenDlcCampaignCorrectionInputSchema = z.strictObject({
  appealReason: multilineText(20, 2000),
  sampleMessages: legacySampleMessagesSchema.optional()
})

export const legacyTenDlcCampaignUpdateInputSchema = z
  .strictObject({
    name: campaignNameSchema.optional(),
    sampleMessages: legacySampleMessagesSchema.optional(),
    updateMask: z
      .array(z.enum(LEGACY_TEN_DLC_CAMPAIGN_UPDATE_PATHS))
      .min(1)
      .max(LEGACY_TEN_DLC_CAMPAIGN_UPDATE_PATHS.length)
      .refine((paths) => new Set(paths).size === paths.length, {
        message: 'Update paths must be unique.'
      })
  })
  .superRefine((update, context) => {
    for (const path of LEGACY_TEN_DLC_CAMPAIGN_UPDATE_PATHS) {
      const named = update.updateMask.includes(path)
      const supplied = update[path] !== undefined
      if (named && !supplied) {
        context.addIssue({
          code: 'custom',
          message: `${path} is named by updateMask but has no value.`,
          path: [path]
        })
      }
      if (supplied && !named) {
        context.addIssue({
          code: 'custom',
          message: `${path} was supplied but is not named by updateMask.`,
          path: ['updateMask']
        })
      }
    }
  })

export type TenDlcCampaignInput = z.infer<typeof tenDlcCampaignInputSchema>
export type TenDlcCampaignResubmission = z.infer<
  typeof tenDlcCampaignResubmissionSchema
>
export type TenDlcCampaignResubmitInput = z.infer<
  typeof tenDlcCampaignResubmitInputSchema
>
export type TenDlcCampaignPatch = z.infer<typeof tenDlcCampaignPatchSchema>
export type TenDlcCampaignUpdateInput = z.infer<
  typeof tenDlcCampaignUpdateInputSchema
>
export type TenDlcCampaignStatus = (typeof TEN_DLC_CAMPAIGN_STATUSES)[number]
export type TenDlcCampaignUseCase = (typeof TEN_DLC_CAMPAIGN_USE_CASES)[number]

export interface TenDlcCampaignListOptions {
  brandId?: string
  limit: number
  pageToken?: string
  status?: TenDlcCampaignStatus
  useCases?: TenDlcCampaignUseCase[]
}

const issuePath = (path: PropertyKey[]): (number | string)[] =>
  path.map((part) =>
    typeof part === 'symbol' ? (part.description ?? '') : part
  )

const parseDocument = <Result>(
  serialized: string,
  schema: z.ZodType<Result>,
  label: string
): Result => {
  if (
    Buffer.byteLength(serialized, 'utf8') > MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES
  ) {
    throw invalidInput(
      `${label} cannot exceed ${MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES.toString()} bytes.`
    )
  }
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
  return parseValue(parsed, schema, label)
}

const parseValue = <Result>(
  value: unknown,
  schema: z.ZodType<Result>,
  label: string
): Result => {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw argumentValidationError(
      `${label} does not match the supported 10DLC campaign schema.`,
      {
        issues: result.error.issues.slice(0, 50).map((issue) => ({
          code: issue.code,
          message:
            issue.code === 'unrecognized_keys'
              ? 'Unknown fields are not allowed.'
              : issue.message,
          path: issuePath(issue.path)
        }))
      }
    )
  }
  return result.data
}

export const parseTenDlcCampaign = (serialized: string): TenDlcCampaignInput =>
  parseDocument(serialized, tenDlcCampaignInputSchema, 'Campaign input')

export const parseTenDlcCampaignResubmit = (
  serialized: string
): TenDlcCampaignResubmission =>
  parseDocument(
    serialized,
    tenDlcCampaignResubmissionSchema,
    'Campaign resubmission input'
  )

export const parseTenDlcCampaignPatch = (
  serialized: string
): TenDlcCampaignPatch =>
  parseDocument(serialized, tenDlcCampaignPatchSchema, 'Campaign patch input')

export const validateTenDlcCampaignUpdate = (
  input: TenDlcCampaignPatch & { etag: string }
): TenDlcCampaignUpdateInput =>
  parseValue(input, tenDlcCampaignUpdateInputSchema, 'Campaign update input')

export const validateTenDlcCampaignEtag = (value: string): string => {
  if (!CAMPAIGN_ETAG_PATTERN.test(value)) {
    throw invalidInput(
      "Pass the campaign's etag as campaign view shows it: 1–256 printable ASCII characters, without spaces or double quotes."
    )
  }
  return value
}

export const validateTenDlcCampaignId = (value: string): string =>
  validateId('tenDlcCampaign', value, '10DLC campaign ID')

export const validateTenDlcCampaignIdempotencyKey = (value: string): string => {
  if (!CAMPAIGN_IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw invalidInput(
      'Campaign idempotency keys must contain 8–128 printable, non-whitespace ASCII characters.'
    )
  }
  return value
}

export const validateTenDlcCampaignPagination = (input: {
  brandId?: string
  limit?: number
  pageToken?: string
  status?: string
  useCases?: string[]
}): TenDlcCampaignListOptions => {
  const limit = input.limit ?? 25
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAXIMUM_TEN_DLC_CAMPAIGN_PAGE_SIZE
  ) {
    throw invalidInput(
      `Limit must be an integer from 1 to ${MAXIMUM_TEN_DLC_CAMPAIGN_PAGE_SIZE.toString()}.`
    )
  }
  const status =
    input.status === undefined
      ? undefined
      : z.enum(TEN_DLC_CAMPAIGN_STATUSES).safeParse(input.status)
  if (status !== undefined && !status.success) {
    throw invalidInput(
      `Campaign status must be one of: ${TEN_DLC_CAMPAIGN_STATUSES.join(', ')}.`
    )
  }
  const useCases =
    input.useCases === undefined
      ? undefined
      : useCasesSchema.safeParse(input.useCases)
  if (useCases !== undefined && !useCases.success) {
    throw invalidInput(
      `Campaign use cases must be 1–5 unique values from: ${TEN_DLC_CAMPAIGN_USE_CASES.join(', ')}.`
    )
  }
  return {
    limit,
    ...(input.brandId === undefined
      ? {}
      : { brandId: validateTenDlcBrandId(input.brandId) }),
    ...(input.pageToken === undefined
      ? {}
      : {
          pageToken: validateOpaqueToken(
            input.pageToken,
            'Page token',
            MAXIMUM_PAGE_TOKEN_LENGTH
          )
        }),
    ...(status === undefined ? {} : { status: status.data }),
    ...(useCases === undefined ? {} : { useCases: useCases.data })
  }
}

const canonicalJsonValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalJsonValue)
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [key, canonicalJsonValue(entryValue)])
  )
}

export const tenDlcCampaignInputDigest = (
  input:
    | TenDlcCampaignResubmitInput
    | z.infer<typeof legacyTenDlcCampaignInputSchema>
    | z.infer<typeof legacyTenDlcCampaignCorrectionInputSchema>
    | z.infer<typeof legacyTenDlcCampaignUpdateInputSchema>
    | z.infer<typeof fieldMaskTenDlcCampaignUpdateInputSchema>
    | TenDlcCampaignInput
    | TenDlcCampaignUpdateInput
): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalJsonValue(input)))
    .digest('hex')
