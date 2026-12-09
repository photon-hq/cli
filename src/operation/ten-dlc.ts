import { z } from 'zod'
import { CliError } from '../core/errors.ts'
import { ID_FORMATS } from '../core/photon-id.ts'
import type { OrganizationService } from '../organization/service.ts'
import { selectTenDlcCampaign } from '../organization/ten-dlc-campaign-presenter.ts'
import {
  fieldMaskTenDlcCampaignUpdateInputSchema,
  legacyTenDlcCampaignCorrectionInputSchema,
  legacyTenDlcCampaignInputSchema,
  legacyTenDlcCampaignUpdateInputSchema,
  tenDlcCampaignInputDigest,
  tenDlcCampaignInputSchema,
  tenDlcCampaignResubmitInputSchema,
  tenDlcCampaignUpdateInputSchema
} from '../organization/ten-dlc-campaign-validation.ts'
import { selectTenDlcOtp } from '../organization/ten-dlc-presenter.ts'
import type { TenDlcService } from '../organization/ten-dlc-service.ts'
import { legacyOrganizationId, SHA256_PATTERN } from './intent-fields.ts'
import { legacyContractError, requiredIdempotencyKey } from './record-checks.ts'
import type { OperationDefinition, OperationRecord } from './types.ts'

// The 10DLC brand and campaign writes the journal records. Internal builds
// recorded them before they reached production builds, so the journal still
// reads those builds' records: an OTP send from the retired
// `account 10dlc brand otp send`, campaign corrections, and inputs from
// earlier contracts, which a replay refuses with what to do instead. This
// file must not import values from types.ts or service.ts, which read its
// intent schemas while they load.

const TEN_DLC_BRAND_ID_PATTERN = ID_FORMATS.tenDlcBrand.pattern
const TEN_DLC_CAMPAIGN_ID_PATTERN = ID_FORMATS.tenDlcCampaign.pattern

const tenDlcBrandOtpSendIntentSchema = z.strictObject({
  brandId: z.string().regex(TEN_DLC_BRAND_ID_PATTERN),
  kind: z.literal('ten-dlc-brand-otp.send'),
  organizationId: legacyOrganizationId
})

const tenDlcCampaignCreateIntentSchema = z
  .strictObject({
    brandId: z.string().regex(TEN_DLC_BRAND_ID_PATTERN),
    input: tenDlcCampaignInputSchema.or(legacyTenDlcCampaignInputSchema),
    inputDigest: z.string().regex(SHA256_PATTERN),
    kind: z.literal('ten-dlc-campaign.create'),
    organizationId: legacyOrganizationId
  })
  .refine(
    (intent) => tenDlcCampaignInputDigest(intent.input) === intent.inputDigest,
    {
      message: 'The campaign input digest does not match the stored input.',
      path: ['inputDigest']
    }
  )

const tenDlcCampaignCorrectIntentSchema = z
  .strictObject({
    campaignId: z.string().regex(TEN_DLC_CAMPAIGN_ID_PATTERN),
    input: legacyTenDlcCampaignCorrectionInputSchema,
    inputDigest: z.string().regex(SHA256_PATTERN),
    kind: z.literal('ten-dlc-campaign.correct'),
    organizationId: legacyOrganizationId
  })
  .refine(
    (intent) => tenDlcCampaignInputDigest(intent.input) === intent.inputDigest,
    {
      message:
        'The campaign correction digest does not match the stored input.',
      path: ['inputDigest']
    }
  )

const tenDlcCampaignResubmitIntentSchema = z
  .strictObject({
    campaignId: z.string().regex(TEN_DLC_CAMPAIGN_ID_PATTERN),
    input: tenDlcCampaignResubmitInputSchema,
    inputDigest: z.string().regex(SHA256_PATTERN),
    kind: z.literal('ten-dlc-campaign.resubmit'),
    organizationId: legacyOrganizationId
  })
  .refine(
    (intent) => tenDlcCampaignInputDigest(intent.input) === intent.inputDigest,
    {
      message:
        'The campaign correction digest does not match the stored input.',
      path: ['inputDigest']
    }
  )

const tenDlcCampaignUpdateIntentSchema = z
  .strictObject({
    campaignId: z.string().regex(TEN_DLC_CAMPAIGN_ID_PATTERN),
    input: tenDlcCampaignUpdateInputSchema
      .or(fieldMaskTenDlcCampaignUpdateInputSchema)
      .or(legacyTenDlcCampaignUpdateInputSchema),
    inputDigest: z.string().regex(SHA256_PATTERN),
    kind: z.literal('ten-dlc-campaign.update'),
    organizationId: legacyOrganizationId
  })
  .refine(
    (intent) => tenDlcCampaignInputDigest(intent.input) === intent.inputDigest,
    {
      message: 'The campaign update digest does not match the stored input.',
      path: ['inputDigest']
    }
  )

export const tenDlcIntentSchemas = [
  tenDlcBrandOtpSendIntentSchema,
  tenDlcCampaignCreateIntentSchema,
  tenDlcCampaignCorrectIntentSchema,
  tenDlcCampaignResubmitIntentSchema,
  tenDlcCampaignUpdateIntentSchema
] as const

type TenDlcOperationIntent = z.infer<(typeof tenDlcIntentSchemas)[number]>

export interface TenDlcOperationServices {
  organizations: OrganizationService
  tenDlc: TenDlcService
}

export const TEN_DLC_OPERATION_DEFINITIONS = {
  'ten-dlc-brand-otp.send': {
    command: 'org 10dlc brand otp send',
    replayPolicy: 'keyed'
  },
  'ten-dlc-campaign.correct': {
    command: 'org 10dlc campaign edit',
    replayPolicy: 'keyed'
  },
  'ten-dlc-campaign.create': {
    command: 'org 10dlc campaign create',
    replayPolicy: 'keyed'
  },
  'ten-dlc-campaign.resubmit': {
    command: 'org 10dlc campaign resubmit',
    replayPolicy: 'keyed'
  },
  'ten-dlc-campaign.update': {
    command: 'org 10dlc campaign edit',
    replayPolicy: 'keyed'
  }
} as const satisfies Record<TenDlcOperationIntent['kind'], OperationDefinition>

const TEN_DLC_KINDS: ReadonlySet<string> = new Set(
  Object.keys(TEN_DLC_OPERATION_DEFINITIONS)
)

export const isTenDlcIntent = (intent: {
  kind: string
}): intent is TenDlcOperationIntent => TEN_DLC_KINDS.has(intent.kind)

const organizationInput = (
  organizationId: string | undefined
): { organizationId?: string } =>
  organizationId === undefined ? {} : { organizationId }

export const tenDlcSafeInput = (
  intent: TenDlcOperationIntent
): Record<string, unknown> => {
  switch (intent.kind) {
    case 'ten-dlc-brand-otp.send':
      return {
        brandId: intent.brandId,
        ...organizationInput(intent.organizationId)
      }
    case 'ten-dlc-campaign.create':
      return {
        brandId: intent.brandId,
        inputDigest: intent.inputDigest,
        ...organizationInput(intent.organizationId)
      }
    case 'ten-dlc-campaign.resubmit':
    case 'ten-dlc-campaign.correct':
    case 'ten-dlc-campaign.update':
      return {
        campaignId: intent.campaignId,
        inputDigest: intent.inputDigest,
        ...organizationInput(intent.organizationId)
      }
    default:
      throw new CliError(
        'OPERATION_JOURNAL_CORRUPT',
        'The local operation has an unsupported kind.'
      )
  }
}

const legacyTenDlcError = (): CliError =>
  legacyContractError(
    "10DLC registrations now belong to an organization. Inspect the organization's 10DLC brands and campaigns before starting a new operation."
  )

const fieldMaskCampaignUpdateError = (): CliError =>
  legacyContractError(
    'Campaign edits now send only the changed fields, with the etag in If-Match. Inspect the campaign and edit it again.'
  )

const requiredOrganizationId = (organizationId: string | undefined): string => {
  if (organizationId === undefined) {
    throw legacyTenDlcError()
  }
  return organizationId
}

export const assertCurrentTenDlcContract = (
  intent: TenDlcOperationIntent
): void => {
  switch (intent.kind) {
    case 'ten-dlc-brand-otp.send':
    case 'ten-dlc-campaign.resubmit':
      if (intent.organizationId === undefined) {
        throw legacyTenDlcError()
      }
      return
    case 'ten-dlc-campaign.create':
      if (!('privacyPolicyUrl' in intent.input)) {
        throw legacyContractError(
          'Campaign creation now requires compliance URLs. Inspect existing campaigns before creating another.'
        )
      }
      if (intent.organizationId === undefined) {
        throw legacyTenDlcError()
      }
      return
    case 'ten-dlc-campaign.correct':
      throw legacyContractError(
        'Campaign corrections were replaced by edit and resubmit. Inspect the campaign before proceeding.'
      )
    case 'ten-dlc-campaign.update':
      if (!('etag' in intent.input)) {
        throw legacyContractError(
          'Campaign edits now require an etag. Inspect the campaign before editing it again.'
        )
      }
      if (intent.organizationId === undefined) {
        throw legacyTenDlcError()
      }
      if ('updateMask' in intent.input) {
        throw fieldMaskCampaignUpdateError()
      }
      return
    default:
      throw new CliError(
        'OPERATION_JOURNAL_CORRUPT',
        'The local operation has an unsupported kind.'
      )
  }
}

export const dispatchTenDlcOperation = async (
  record: OperationRecord,
  intent: TenDlcOperationIntent,
  services: TenDlcOperationServices
): Promise<object> => {
  switch (intent.kind) {
    case 'ten-dlc-brand-otp.send':
      return {
        otp: selectTenDlcOtp(
          await services.organizations.triggerTenDlcBrandOtp(
            requiredOrganizationId(intent.organizationId),
            intent.brandId,
            requiredIdempotencyKey(record)
          )
        )
      }
    case 'ten-dlc-campaign.create': {
      if (!('privacyPolicyUrl' in intent.input)) {
        throw legacyContractError(
          'Campaign creation now requires compliance URLs. Check the existing campaign before creating another.'
        )
      }
      const result = await services.tenDlc.createTenDlcCampaign(
        requiredOrganizationId(intent.organizationId),
        intent.brandId,
        intent.input,
        requiredIdempotencyKey(record)
      )
      return { campaign: selectTenDlcCampaign(result) }
    }
    case 'ten-dlc-campaign.correct':
      throw legacyContractError(
        'Campaign corrections were replaced by edit and resubmit. Inspect the campaign before proceeding.'
      )
    case 'ten-dlc-campaign.resubmit': {
      const result = await services.tenDlc.resubmitTenDlcCampaign(
        requiredOrganizationId(intent.organizationId),
        intent.campaignId,
        intent.input,
        requiredIdempotencyKey(record)
      )
      return { campaign: selectTenDlcCampaign(result) }
    }
    case 'ten-dlc-campaign.update': {
      if (!('etag' in intent.input)) {
        throw legacyContractError(
          'Campaign edits now require an etag. Inspect the campaign and use its current etag in a new edit.'
        )
      }
      if ('updateMask' in intent.input) {
        throw fieldMaskCampaignUpdateError()
      }
      const result = await services.tenDlc.updateTenDlcCampaign(
        requiredOrganizationId(intent.organizationId),
        intent.campaignId,
        intent.input,
        requiredIdempotencyKey(record)
      )
      return { campaign: selectTenDlcCampaign(result) }
    }
    default:
      throw new CliError(
        'OPERATION_JOURNAL_CORRUPT',
        'The local operation has an unsupported kind.'
      )
  }
}
