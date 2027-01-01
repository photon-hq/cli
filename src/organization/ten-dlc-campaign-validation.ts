import { createHash } from 'node:crypto'
import type {
  CreateTenDlcCampaignInput,
  ListTenDlcCampaignsInput
} from '#sdk-operations'
import { validateId } from '../core/photon-id.ts'
import {
  invalidInput,
  requiredText,
  sdkEnumValues
} from '../core/validation.ts'
import {
  each,
  fields,
  type JsonFields,
  multiline,
  parseInput,
  sorted,
  tidyInput,
  trimmed,
  url
} from './ten-dlc-input.ts'
import {
  validateTenDlcBrandId,
  validateTenDlcLimit
} from './ten-dlc-validation.ts'

export const MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES = 64 * 1024

// RFC 9110 §8.8.3: the characters a strong entity tag may hold inside its
// quotes, which If-Match adds.
const CAMPAIGN_ETAG_PATTERN = /^[!#-~]+$/u

type SdkCampaignStatus = NonNullable<
  NonNullable<ListTenDlcCampaignsInput['query']>['status']
>
type SdkCampaignUseCase = CreateTenDlcCampaignInput['body']['useCases'][number]

// The statuses and use cases help and the interactive questions name. The API
// decides which ones it takes, so the CLI sends any other value too.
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

const tidyCampaign = fields({
  appealReason: multiline,
  description: multiline,
  embeddedLinkSample: url,
  helpMessage: multiline,
  messageFlow: multiline,
  name: trimmed,
  optInMessage: multiline,
  optOutMessage: multiline,
  privacyPolicyUrl: url,
  sampleMessages: each(multiline),
  termsAndConditionsUrl: url,
  useCases: sorted
})

/**
 * A campaign edit or resubmission as the journal keeps it: the body, and
 * beside it the etag, which a replay sends again in If-Match.
 */
export type TenDlcCampaignChange = JsonFields & { etag: string }

export interface TenDlcCampaignListOptions {
  brandId?: string
  limit: number
  pageToken?: string
  status?: string
  useCases?: string[]
}

export const tidyTenDlcCampaign = (campaign: JsonFields): JsonFields =>
  tidyInput(campaign, tidyCampaign, 'Campaign input')

export const parseTenDlcCampaign = (serialized: string): JsonFields =>
  parseInput(serialized, tidyCampaign, 'Campaign input')

/** The JSON of an edit or a resubmission, whose etag comes from --etag. */
export const parseTenDlcCampaignChange = (
  serialized: string,
  label: string
): JsonFields => {
  const change = parseInput(serialized, tidyCampaign, label)
  if (Object.hasOwn(change, 'etag')) {
    throw invalidInput('Give the etag with --etag, not in the file.')
  }
  // A recorded edit with an updateMask is one an earlier version sent, which
  // can't be replayed, so a new one never holds it.
  if (Object.hasOwn(change, 'updateMask')) {
    throw invalidInput(
      'Leave updateMask out of the file: Photon changes the fields the file names.'
    )
  }
  return change
}

export const validateTenDlcCampaignEtag = (value: string): string => {
  if (!CAMPAIGN_ETAG_PATTERN.test(value)) {
    throw invalidInput(
      "Pass the campaign's etag as campaign view shows it: printable ASCII characters, without spaces or double quotes."
    )
  }
  return value
}

export const validateTenDlcCampaignId = (value: string): string =>
  validateId('tenDlcCampaign', value, '10DLC campaign ID')

export const validateTenDlcCampaignPagination = (input: {
  brandId?: string
  limit?: number
  pageToken?: string
  status?: string
  useCases?: string[]
}): TenDlcCampaignListOptions => ({
  limit: validateTenDlcLimit(input.limit ?? 25),
  ...(input.brandId === undefined
    ? {}
    : { brandId: validateTenDlcBrandId(input.brandId) }),
  ...(input.pageToken === undefined
    ? {}
    : { pageToken: requiredText(input.pageToken, 'Page token') }),
  ...(input.status === undefined
    ? {}
    : { status: requiredText(input.status, 'Campaign status') }),
  ...(input.useCases === undefined
    ? {}
    : {
        useCases: input.useCases
          .map((useCase) => requiredText(useCase, 'Use case'))
          .sort()
      })
})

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

export const tenDlcCampaignInputDigest = (input: JsonFields): string =>
  createHash('sha256')
    .update(JSON.stringify(canonicalJsonValue(input)))
    .digest('hex')
