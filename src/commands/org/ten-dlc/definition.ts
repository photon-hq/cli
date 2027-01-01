import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../core/photon-id.ts'
import { TEN_DLC_CAMPAIGN_STATUSES } from '../../../organization/ten-dlc-campaign-validation.ts'
import { idempotencyKeyArg, yesArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { runs, skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type TenDlcParams = PhotonCommandParams

const brandIdArg = {
  description: 'Canonical 10DLC brand ID',
  parse: idArgument('tenDlcBrand', '10DLC brand ID'),
  type: 'positional'
} as const

const profileFileArg = {
  description: 'Read raw 10DLC profile JSON from a file, or - for stdin',
  toKebab: true,
  type: 'string'
} as const

const campaignIdArg = {
  description: 'Canonical 10DLC campaign ID',
  parse: idArgument('tenDlcCampaign', '10DLC campaign ID'),
  type: 'positional'
} as const

const campaignFileArg = {
  description: 'Read campaign registration JSON from a file, or - for stdin',
  toKebab: true,
  type: 'string'
} as const

const resubmitFileArg = {
  description:
    'Read resubmission JSON with an optional appealReason from a file, or - for stdin',
  toKebab: true,
  type: 'string'
} as const

const listArgs = {
  limit: {
    default: 30,
    description: 'Maximum number of brands to return',
    type: 'number'
  },
  pageToken: {
    description: 'Start listing from this pagination token',
    toKebab: true,
    type: 'string'
  },
  status: {
    description: 'Filter by an opaque brand status',
    type: 'string'
  }
} as const

const viewArgs = { 'brand-id': brandIdArg } as const
const createArgs = {
  idempotencyKey: idempotencyKeyArg,
  profileFile: profileFileArg,
  yes: yesArg
} as const
const editArgs = {
  'brand-id': brandIdArg,
  idempotencyKey: idempotencyKeyArg,
  profileFile: profileFileArg,
  replace: {
    default: false,
    description: 'Replace the complete profile; type must remain unchanged',
    type: 'boolean'
  },
  yes: yesArg
} as const

const campaignListArgs = {
  brandId: {
    description: 'Filter by canonical 10DLC brand ID',
    parse: idArgument('tenDlcBrand', '10DLC brand ID'),
    toKebab: true,
    type: 'string'
  },
  limit: {
    default: 25,
    description: 'Maximum number of campaigns to return',
    type: 'number'
  },
  pageToken: {
    description: 'Start listing from this pagination token',
    toKebab: true,
    type: 'string'
  },
  status: {
    description: `Filter by campaign status, such as ${TEN_DLC_CAMPAIGN_STATUSES.join(', ')}`,
    type: 'string'
  },
  useCase: {
    description:
      'Filter by a campaign use-case code (repeatable), as campaign use-case list names it',
    multiple: true,
    toKebab: true,
    type: 'string'
  }
} as const
const campaignViewArgs = { 'campaign-id': campaignIdArg } as const
const campaignCreateArgs = {
  'brand-id': brandIdArg,
  campaignFile: campaignFileArg,
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const
const campaignEtagArg = {
  description:
    'ETag from campaign view (required); refused if the campaign changed since',
  type: 'string'
} as const

const campaignEditArgs = {
  'campaign-id': campaignIdArg,
  etag: campaignEtagArg,
  idempotencyKey: idempotencyKeyArg,
  name: {
    description: 'New caller-owned campaign name',
    type: 'string'
  },
  sampleMessage: {
    description: 'Complete replacement sample set (repeatable)',
    multiple: true,
    toKebab: true,
    type: 'string'
  },
  updateFile: {
    conflicts: ['name', 'sampleMessage'] as string[],
    description:
      'JSON Merge Patch naming only the fields to change, or - for stdin',
    toKebab: true,
    type: 'string'
  },
  yes: yesArg
} as const
const campaignResubmitArgs = {
  'campaign-id': campaignIdArg,
  etag: campaignEtagArg,
  idempotencyKey: idempotencyKeyArg,
  resubmitFile: resubmitFileArg,
  yes: yesArg
} as const

const otpSendArgs = {
  'brand-id': brandIdArg,
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const

const otpVerifyArgs = {
  'brand-id': brandIdArg,
  code: {
    description: 'OTP code (may be visible in shell history)',
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const

export type TenDlcBrandListParams = PhotonCommandParams<typeof listArgs>
export type TenDlcBrandViewParams = PhotonCommandParams<typeof viewArgs>
export type TenDlcBrandCreateParams = PhotonCommandParams<typeof createArgs>
export type TenDlcBrandEditParams = PhotonCommandParams<typeof editArgs>
export type TenDlcOtpSendParams = PhotonCommandParams<typeof otpSendArgs>
export type TenDlcOtpVerifyParams = PhotonCommandParams<typeof otpVerifyArgs>
export type TenDlcCampaignListParams = PhotonCommandParams<
  typeof campaignListArgs
>
export type TenDlcCampaignViewParams = PhotonCommandParams<
  typeof campaignViewArgs
>
export type TenDlcCampaignCreateParams = PhotonCommandParams<
  typeof campaignCreateArgs
>
export type TenDlcCampaignEditParams = PhotonCommandParams<
  typeof campaignEditArgs
>
export type TenDlcCampaignResubmitParams = PhotonCommandParams<
  typeof campaignResubmitArgs
>

const listDefinition = defineWithTypes<TenDlcBrandListParams>()({
  args: listArgs,
  description: 'List the organization 10DLC brands',
  name: 'list',
  toKebab: true
})

const viewDefinition = defineWithTypes<TenDlcBrandViewParams>()({
  args: viewArgs,
  description: 'View a redacted 10DLC brand and its status',
  name: 'view'
})

const createDefinition = defineWithTypes<TenDlcBrandCreateParams>()({
  args: createArgs,
  description: 'Register a 10DLC brand immediately',
  name: 'create',
  toKebab: true
})

const editDefinition = defineWithTypes<TenDlcBrandEditParams>()({
  args: editArgs,
  description: 'Correct a 10DLC brand registration',
  name: 'edit',
  toKebab: true
})

const otpSendDefinition = defineWithTypes<TenDlcOtpSendParams>()({
  args: otpSendArgs,
  description: 'Send sole-proprietor OTP',
  name: 'send',
  toKebab: true
})

const otpVerifyDefinition = defineWithTypes<TenDlcOtpVerifyParams>()({
  args: otpVerifyArgs,
  description: 'Verify sole-proprietor OTP',
  name: 'verify',
  toKebab: true
})

const campaignListDefinition = defineWithTypes<TenDlcCampaignListParams>()({
  args: campaignListArgs,
  description: 'List organization-owned 10DLC campaigns',
  name: 'list',
  toKebab: true
})

const campaignViewDefinition = defineWithTypes<TenDlcCampaignViewParams>()({
  args: campaignViewArgs,
  description: 'View a 10DLC campaign and its registration status',
  name: 'view'
})

const campaignCreateDefinition = defineWithTypes<TenDlcCampaignCreateParams>()({
  args: campaignCreateArgs,
  description: 'Register a 10DLC campaign for a brand',
  name: 'create',
  toKebab: true
})

const campaignEditDefinition = defineWithTypes<TenDlcCampaignEditParams>()({
  args: campaignEditArgs,
  description: 'Update a 10DLC campaign name or representative messages',
  name: 'edit',
  toKebab: true
})

const campaignResubmitDefinition =
  defineWithTypes<TenDlcCampaignResubmitParams>()({
    args: campaignResubmitArgs,
    description: 'Resubmit a 10DLC campaign',
    name: 'resubmit',
    toKebab: true
  })

const campaignUseCaseListDefinition = defineWithTypes<PhotonCommandParams>()({
  description: 'List available 10DLC campaign use cases',
  name: 'list'
})

const NEEDS_BRAND =
  "needs a 10DLC brand, and registering one takes one of the test organization's registration slots"
const NEEDS_CAMPAIGN =
  'needs a 10DLC campaign, and registering one charges a non-refundable fee'

const campaignUseCaseCommand = defineWithTypes<TenDlcParams>()({
  description: 'Discover available 10DLC campaign use cases',
  name: 'use-case',
  subCommands: {
    list: tested(
      runs,
      beta(
        lazyWithTypes<PhotonCommandParams>()(
          async () =>
            (await import('./campaign-run.ts')).runCampaignUseCaseList,
          campaignUseCaseListDefinition
        )
      )
    )
  }
})

// fees view is generated from the API contract and joins this group.
const campaignCommand = defineWithTypes<TenDlcParams>()({
  description: 'Register and manage organization-owned 10DLC campaigns',
  name: 'campaign',
  subCommands: {
    create: tested(
      skip('charges the test organization a non-refundable registration fee'),
      beta(
        lazyWithTypes<TenDlcCampaignCreateParams>()(
          async () => (await import('./campaign-run.ts')).runCampaignCreate,
          campaignCreateDefinition
        )
      )
    ),
    edit: tested(
      skip(NEEDS_CAMPAIGN),
      beta(
        lazyWithTypes<TenDlcCampaignEditParams>()(
          async () => (await import('./campaign-run.ts')).runCampaignEdit,
          campaignEditDefinition
        )
      )
    ),
    list: tested(
      runs,
      beta(
        lazyWithTypes<TenDlcCampaignListParams>()(
          async () => (await import('./campaign-run.ts')).runCampaignList,
          campaignListDefinition
        )
      )
    ),
    resubmit: tested(
      skip(
        'needs a rejected 10DLC campaign, and resubmitting one charges the registration fee again'
      ),
      beta(
        lazyWithTypes<TenDlcCampaignResubmitParams>()(
          async () => (await import('./campaign-run.ts')).runCampaignResubmit,
          campaignResubmitDefinition
        )
      )
    ),
    'use-case': campaignUseCaseCommand,
    view: tested(
      skip(NEEDS_CAMPAIGN),
      beta(
        lazyWithTypes<TenDlcCampaignViewParams>()(
          async () => (await import('./campaign-run.ts')).runCampaignView,
          campaignViewDefinition
        )
      )
    )
  }
})

// view is generated from the API contract and joins this group.
const otpCommand = defineWithTypes<TenDlcParams>()({
  description: 'Verify a sole-proprietor brand with a one-time code',
  name: 'otp',
  subCommands: {
    send: tested(
      skip(
        'It texts a verification code to a person, and it asks before it runs.'
      ),
      beta(
        lazyWithTypes<TenDlcOtpSendParams>()(
          async () => (await import('./run.ts')).runOtpSend,
          otpSendDefinition
        )
      )
    ),
    verify: tested(
      skip('It needs the code Photon texts to a person.'),
      beta(
        lazyWithTypes<TenDlcOtpVerifyParams>()(
          async () => (await import('./run.ts')).runOtpVerify,
          otpVerifyDefinition
        )
      )
    )
  }
})

// delete is generated from the API contract and joins this group.
const brandCommand = defineWithTypes<TenDlcParams>()({
  description: 'Register and manage organization-owned 10DLC brands',
  name: 'brand',
  subCommands: {
    create: tested(
      skip(
        "registers a brand with the registry, which takes one of the test organization's registration slots for good"
      ),
      beta(
        lazyWithTypes<TenDlcBrandCreateParams>()(
          async () => (await import('./brand-run.ts')).runCreate,
          createDefinition
        )
      )
    ),
    edit: tested(
      skip(NEEDS_BRAND),
      beta(
        lazyWithTypes<TenDlcBrandEditParams>()(
          async () => (await import('./brand-run.ts')).runEdit,
          editDefinition
        )
      )
    ),
    list: tested(
      runs,
      beta(
        lazyWithTypes<TenDlcBrandListParams>()(
          async () => (await import('./brand-run.ts')).runList,
          listDefinition
        )
      )
    ),
    otp: otpCommand,
    view: tested(
      skip(NEEDS_BRAND),
      beta(
        lazyWithTypes<TenDlcBrandViewParams>()(
          async () => (await import('./brand-run.ts')).runView,
          viewDefinition
        )
      )
    )
  }
})

export const orgTenDlcCommand = defineWithTypes<TenDlcParams>()({
  description: '10DLC registration for US SMS',
  name: '10dlc',
  subCommands: { brand: brandCommand, campaign: campaignCommand }
})
