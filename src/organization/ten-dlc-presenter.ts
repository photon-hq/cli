import type {
  GetTenDlcBrandOtpOutput,
  GetTenDlcBrandOutput,
  ListTenDlcBrandsOutput,
  TriggerTenDlcBrandOtpOutput,
  VerifyTenDlcBrandOtpOutput
} from '#sdk-operations'
import type { CliOutput } from '../core/output.ts'
import { detail, inertLine, table } from '../core/presenter.ts'
import { tenDlcStatus as displayStatus } from './ten-dlc-otp-presenter.ts'

type RpcBrand = NonNullable<GetTenDlcBrandOutput>
type RpcBrandSummary = NonNullable<ListTenDlcBrandsOutput>['items'][number]

/**
 * A brand's address, with the country that the API sends even where the SDK
 * this build pins has no type for it. A brand without one is in the US.
 */
export type TenDlcBrandAddress = RpcBrand['profile']['address'] & {
  country?: string
}

const selectAddress = (address: TenDlcBrandAddress) => ({
  city: address.city,
  country: address.country ?? 'US',
  postalCode: address.postalCode,
  state: address.state,
  street: address.street
})

const selectProfile = (profile: RpcBrand['profile']) => {
  const common = {
    address: selectAddress(profile.address),
    displayName: profile.displayName,
    email: profile.email,
    firstName: profile.firstName,
    lastName: profile.lastName,
    phoneLast4: profile.phoneLast4,
    supportEmail: profile.supportEmail,
    vertical: profile.vertical
  }
  if (profile.type === 'organization') {
    return {
      ...common,
      companyName: profile.companyName,
      einLast4: profile.einLast4,
      entityType: profile.entityType,
      type: profile.type,
      website: profile.website
    }
  }
  return { ...common, type: profile.type }
}

export const selectTenDlcBrand = (brand: RpcBrand) => ({
  brandId: brand.id,
  createdAt: brand.createdAt,
  feedback: brand.feedback.map((item) => ({
    category: item.category,
    message: item.message
  })),
  profile: selectProfile(brand.profile),
  ...(brand.registeredAt === undefined
    ? {}
    : { registeredAt: brand.registeredAt }),
  ...(brand.submittedAt === undefined
    ? {}
    : { submittedAt: brand.submittedAt }),
  status: brand.status,
  updatedAt: brand.updatedAt
})

export type TenDlcBrandView = ReturnType<typeof selectTenDlcBrand>

export const selectTenDlcBrandSummary = (brand: RpcBrandSummary) => ({
  brandId: brand.id,
  createdAt: brand.createdAt,
  displayName: brand.profile.displayName,
  ...(brand.profile.type === 'organization'
    ? { entityType: brand.profile.entityType }
    : {}),
  status: brand.status,
  type: brand.profile.type,
  updatedAt: brand.updatedAt
})

export type TenDlcBrandSummaryView = ReturnType<typeof selectTenDlcBrandSummary>

export const selectTenDlcOtp = (
  otp:
    | NonNullable<GetTenDlcBrandOtpOutput>
    | TriggerTenDlcBrandOtpOutput
    | VerifyTenDlcBrandOtpOutput
) => ({
  ...(otp.attemptsRemaining === undefined
    ? {}
    : { attemptsRemaining: otp.attemptsRemaining }),
  brandId: otp.brandId,
  ...(otp.expiresAt === undefined ? {} : { expiresAt: otp.expiresAt }),
  phoneLast4: otp.phoneLast4,
  ...(otp.retryAfterSeconds === undefined
    ? {}
    : { retryAfterSeconds: otp.retryAfterSeconds }),
  status: otp.status
})

export const tenDlcBrandTable = (
  output: CliOutput,
  brands: TenDlcBrandSummaryView[]
): string[] =>
  table(
    output,
    ['DISPLAY NAME', 'BRAND ID', 'TYPE', 'STATUS', 'UPDATED'],
    brands.map((brand) => [
      inertLine(brand.displayName),
      { style: 'cyan', text: brand.brandId },
      displayStatus(brand.type),
      displayStatus(brand.status),
      { style: 'dim', text: brand.updatedAt }
    ])
  )

const profileEntries = (brand: TenDlcBrandView) => {
  const { profile } = brand
  const entries: { label: string; value: unknown }[] = [
    { label: 'Profile type', value: displayStatus(profile.type) },
    { label: 'Display name', value: profile.displayName }
  ]
  if (profile.type === 'organization') {
    entries.push(
      { label: 'Company name', value: profile.companyName },
      { label: 'Entity type', value: displayStatus(profile.entityType) },
      { label: 'EIN last four', value: profile.einLast4 },
      { label: 'Website', value: profile.website }
    )
  }
  entries.push(
    { label: 'Contact', value: `${profile.firstName} ${profile.lastName}` },
    { label: 'Email', value: profile.email },
    { label: 'Phone last four', value: profile.phoneLast4 },
    { label: 'Support email', value: profile.supportEmail },
    { label: 'Vertical', value: displayStatus(profile.vertical) },
    {
      label: 'Address',
      value: `${profile.address.street}, ${profile.address.city}, ${profile.address.state} ${profile.address.postalCode}, ${profile.address.country}`
    }
  )
  return entries
}

export const tenDlcBrandDetails = (
  output: CliOutput,
  brand: TenDlcBrandView,
  heading = '10DLC brand'
): string[] => {
  const lines = detail(output, heading, [
    { label: 'Brand ID', value: brand.brandId },
    { label: 'Status', value: displayStatus(brand.status) },
    ...profileEntries(brand),
    { label: 'Created', value: brand.createdAt },
    { label: 'Updated', value: brand.updatedAt },
    { label: 'Submitted', value: brand.submittedAt },
    { label: 'Registered', value: brand.registeredAt }
  ])
  if (brand.feedback.length > 0) {
    lines.push('', output.style('bold', 'Registration feedback'))
    for (const item of brand.feedback) {
      lines.push(
        `${output.style('dim', inertLine(item.category))}  ${inertLine(item.message)}`
      )
    }
  }
  return lines
}
