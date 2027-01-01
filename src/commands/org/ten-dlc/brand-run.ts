import { randomUUID } from 'node:crypto'
import type { CommandRunner } from 'gunshi'
import type { GetTenDlcBrandOutput } from '#sdk-operations'
import { inert, inertLine, presentList } from '../../../core/presenter.ts'
import { invalidInput, validateFilePath } from '../../../core/validation.ts'
import { validateIdempotencyKey } from '../../../operation/types.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import {
  selectTenDlcBrand,
  selectTenDlcBrandSummary,
  type TenDlcBrandAddress,
  tenDlcBrandDetails,
  tenDlcBrandTable
} from '../../../organization/ten-dlc-presenter.ts'
import {
  MAXIMUM_TEN_DLC_PROFILE_BYTES,
  parseTenDlcBrandUpdate,
  parseTenDlcProfile,
  TEN_DLC_VERTICALS,
  type TenDlcEditableField,
  validateTenDlcPagination
} from '../../../organization/ten-dlc-validation.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  TenDlcBrandCreateParams,
  TenDlcBrandEditParams,
  TenDlcBrandListParams,
  TenDlcBrandViewParams
} from './definition.ts'

const inMemoryIdempotencyKey = (supplied: string | undefined): string =>
  supplied === undefined ? randomUUID() : validateIdempotencyKey(supplied)

const optionalInputFile = (
  value: string | undefined,
  label: string
): string | undefined =>
  value === undefined ? undefined : validateFilePath(value, label)

type RpcBrandProfile = NonNullable<GetTenDlcBrandOutput>['profile']
type TenDlcScalarEditableField = Exclude<TenDlcEditableField, 'address'>
type BrandEditContext = Parameters<CommandRunner<TenDlcBrandEditParams>>[0]

const MAXIMUM_CURRENT_VALUE_LABEL_LENGTH = 160

const FIELD_PROMPT_LABELS = {
  companyName: 'Legal company name',
  displayName: 'Display name',
  ein: 'EIN (9 digits)',
  email: 'Contact email',
  entityType: 'Entity type (private_profit/non_profit)',
  firstName: 'Contact first name',
  lastName: 'Contact last name',
  phone: 'Contact phone',
  supportEmail: 'Customer support email',
  vertical: 'Business vertical',
  website: 'Website (HTTP or HTTPS)'
} as const satisfies Record<Exclude<TenDlcEditableField, 'address'>, string>

const editPromptLabel = (label: string, currentValue: string): string =>
  `${label} [current: ${inertLine(currentValue, MAXIMUM_CURRENT_VALUE_LABEL_LENGTH)}; Enter to keep]`

const promptAndAssign = async (
  context: BrandEditContext,
  patch: Record<string, unknown>,
  field: TenDlcScalarEditableField,
  currentValue: string,
  label: string = FIELD_PROMPT_LABELS[field]
): Promise<void> => {
  const value = await context.extensions.photon.input.promptOptional(
    editPromptLabel(label, currentValue)
  )
  if (value !== undefined) {
    patch[field] = value
  }
}

const SOLE_PROPRIETOR_PHONE_LABEL =
  'SMS-capable US phone or Canadian phone (+1 and 10 digits)'
const DEFAULT_COUNTRY = 'US'

const regionPromptLabels = (
  country: string
): { postalCode: string; state: string } =>
  country.toUpperCase() === 'CA'
    ? {
        postalCode: 'Postal code (such as M5V 2T6)',
        state: 'Province or territory (2-letter code)'
      }
    : { postalCode: 'ZIP code (5 digits)', state: 'State (2-letter code)' }

// Only a personal brand can be outside the US, so only its prompts ask for
// the country. An edit sends the country only when it's entered, since the
// API keeps the current one otherwise, and a new country needs a new state
// and postal code with it.
const promptAddressPatch = async (
  context: BrandEditContext,
  profile: RpcBrandProfile
): Promise<Record<string, string> | undefined> => {
  const { input } = context.extensions.photon
  const { address: currentAddress }: { address: TenDlcBrandAddress } = profile
  const currentCountry = currentAddress.country ?? DEFAULT_COUNTRY
  const country =
    profile.type === 'sole_proprietor'
      ? await input.promptOptional(
          editPromptLabel('Country (US or CA)', currentCountry)
        )
      : undefined
  const moves =
    country !== undefined &&
    country.toUpperCase() !== currentCountry.toUpperCase()
  const labels = regionPromptLabels(country ?? currentCountry)
  const street = await input.promptOptional(
    editPromptLabel('Street address', currentAddress.street)
  )
  const city = await input.promptOptional(
    editPromptLabel('City', currentAddress.city)
  )
  const state = moves
    ? await input.prompt(labels.state)
    : await input.promptOptional(
        editPromptLabel(labels.state, currentAddress.state)
      )
  const postalCode = moves
    ? await input.prompt(labels.postalCode)
    : await input.promptOptional(
        editPromptLabel(labels.postalCode, currentAddress.postalCode)
      )
  if (
    !moves &&
    street === undefined &&
    city === undefined &&
    state === undefined &&
    postalCode === undefined
  ) {
    return
  }
  return {
    city: city ?? currentAddress.city,
    ...(country === undefined ? {} : { country }),
    postalCode: postalCode ?? currentAddress.postalCode,
    state: state ?? currentAddress.state,
    street: street ?? currentAddress.street
  }
}

const promptOrganizationFields = async (
  context: BrandEditContext,
  profile: Extract<RpcBrandProfile, { type: 'organization' }>,
  patch: Record<string, unknown>
): Promise<void> => {
  await promptAndAssign(context, patch, 'companyName', profile.companyName)
  await promptAndAssign(context, patch, 'ein', `ending in ${profile.einLast4}`)
  await promptAndAssign(context, patch, 'entityType', profile.entityType)
  await promptAndAssign(context, patch, 'website', profile.website)
}

const readInteractiveProfilePatch = async (
  context: BrandEditContext,
  profile: RpcBrandProfile
): Promise<string | undefined> => {
  const { output } = context.extensions.photon
  const patch: Record<string, unknown> = { type: profile.type }
  output.progress(
    inert(
      `Editing the existing ${profile.type.replaceAll('_', ' ')} profile. Its type cannot be changed.`
    )
  )
  output.progress(
    'Press Enter to keep a field unchanged. Whitespace-only answers are also treated as unchanged.'
  )
  output.progress('Phone and EIN current values are shown only by last four.')

  await promptAndAssign(context, patch, 'displayName', profile.displayName)
  if (profile.type === 'organization') {
    await promptOrganizationFields(context, profile, patch)
  }
  await promptAndAssign(context, patch, 'firstName', profile.firstName)
  await promptAndAssign(context, patch, 'lastName', profile.lastName)
  await promptAndAssign(context, patch, 'email', profile.email)
  await promptAndAssign(context, patch, 'supportEmail', profile.supportEmail)
  await promptAndAssign(
    context,
    patch,
    'phone',
    `ending in ${profile.phoneLast4}`,
    profile.type === 'sole_proprietor'
      ? SOLE_PROPRIETOR_PHONE_LABEL
      : FIELD_PROMPT_LABELS.phone
  )
  output.progress(`Supported verticals: ${TEN_DLC_VERTICALS.join(', ')}`)
  await promptAndAssign(context, patch, 'vertical', profile.vertical)
  const address = await promptAddressPatch(context, profile)
  if (address !== undefined) {
    patch.address = address
  }

  return Object.keys(patch).length === 1 ? undefined : JSON.stringify(patch)
}

const readInteractiveCreateProfile = async (
  context: Parameters<CommandRunner<TenDlcBrandCreateParams>>[0]
): Promise<string> => {
  const { input, output } = context.extensions.photon
  output.progress(
    'Enter the complete 10DLC brand profile. Values are not written to the operation journal.'
  )
  const type = await input.prompt('Profile type (organization/sole_proprietor)')
  if (type !== 'organization' && type !== 'sole_proprietor') {
    throw invalidInput('Profile type must be organization or sole_proprietor.')
  }

  const displayName = await input.prompt('Display name')
  const organization =
    type === 'organization'
      ? {
          companyName: await input.prompt('Legal company name'),
          ein: await input.prompt('EIN (9 digits)'),
          entityType: await input.prompt(
            'Entity type (private_profit/non_profit)'
          ),
          website: await input.prompt('Website (HTTP or HTTPS)')
        }
      : undefined
  const firstName = await input.prompt('Contact first name')
  const lastName = await input.prompt('Contact last name')
  const email = await input.prompt('Contact email')
  const supportEmail = await input.prompt('Customer support email')
  const phone = await input.prompt(
    type === 'sole_proprietor'
      ? SOLE_PROPRIETOR_PHONE_LABEL
      : 'Contact phone (E.164 format)'
  )
  output.progress(`Supported verticals: ${TEN_DLC_VERTICALS.join(', ')}`)
  const vertical = await input.prompt('Business vertical')
  const country =
    type === 'sole_proprietor'
      ? await input.promptOptional(`Country (US or CA) [${DEFAULT_COUNTRY}]`)
      : undefined
  const labels = regionPromptLabels(country ?? DEFAULT_COUNTRY)
  const street = await input.prompt('Street address')
  const city = await input.prompt('City')
  const state = await input.prompt(labels.state)
  const postalCode = await input.prompt(labels.postalCode)
  return JSON.stringify({
    address: {
      city,
      ...(country === undefined ? {} : { country }),
      postalCode,
      state,
      street
    },
    displayName,
    email,
    firstName,
    lastName,
    phone,
    supportEmail,
    type,
    vertical,
    ...(organization === undefined ? {} : organization)
  })
}

const readProfileFileOrStdin = async (
  context:
    | Parameters<CommandRunner<TenDlcBrandCreateParams>>[0]
    | Parameters<CommandRunner<TenDlcBrandEditParams>>[0]
): Promise<string> => {
  const { photon } = context.extensions
  const profileFile = optionalInputFile(
    context.values.profileFile,
    'Profile file path'
  )
  return await photon.input.readText(profileFile, {
    fileDescription: '10DLC profile file',
    label: '10DLC profile input',
    maximumBytes: MAXIMUM_TEN_DLC_PROFILE_BYTES,
    option: '--profile-file'
  })
}

const readCreateProfileInput = async (
  context: Parameters<CommandRunner<TenDlcBrandCreateParams>>[0]
): Promise<string> => {
  if (
    context.values.profileFile === undefined &&
    context.extensions.photon.input.interactive
  ) {
    return await readInteractiveCreateProfile(context)
  }
  return await readProfileFileOrStdin(context)
}

const readEditProfileInput = async (
  context: Parameters<CommandRunner<TenDlcBrandEditParams>>[0],
  brandId: string
): Promise<string | undefined> => {
  const { photon } = context.extensions
  if (context.values.profileFile !== undefined || !photon.input.interactive) {
    return await readProfileFileOrStdin(context)
  }
  if (context.values.replace ?? false) {
    throw invalidInput(
      'Interactive complete replacement requires --profile-file with the complete profile JSON.'
    )
  }
  const { profile } = await photon.tenDlc.getTenDlcBrand(
    await resolveOrganizationId(photon),
    brandId
  )
  return await readInteractiveProfilePatch(context, profile)
}

export const runList: CommandRunner<TenDlcBrandListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const result = await photon.tenDlc.listTenDlcBrands(
    organizationId,
    validateTenDlcPagination(
      context.values.limit,
      context.values.pageToken,
      context.values.status
    )
  )
  const brands = result.items.map(selectTenDlcBrandSummary)
  presentList(photon.output, {
    document: { brands },
    emptyMessage: 'No 10DLC brands found.',
    items: brands,
    lines: tenDlcBrandTable(photon.output, brands),
    page: {
      command: context,
      scope: { org: organizationId },
      token: result.nextPageToken
    }
  })
}

export const runView: CommandRunner<TenDlcBrandViewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const brand = selectTenDlcBrand(
    await photon.tenDlc.getTenDlcBrand(
      await resolveOrganizationId(photon),
      context.values['brand-id']
    )
  )
  photon.output.success({ brand }, tenDlcBrandDetails(photon.output, brand))
}

export const runCreate: CommandRunner<TenDlcBrandCreateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  photon.input.requireSource(context.values.profileFile, '--profile-file')
  const confirmed = await confirmRiskyAction(context, {
    action: 'register this 10DLC brand now',
    consequence: 'Registration starts immediately.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const profile = parseTenDlcProfile(await readCreateProfileInput(context))
  const brand = selectTenDlcBrand(
    await photon.tenDlc.createTenDlcBrand(
      organizationId,
      profile,
      inMemoryIdempotencyKey(context.values.idempotencyKey)
    )
  )
  photon.output.success({ brand }, [
    photon.output.style('green', 'Started 10DLC brand registration.'),
    ...tenDlcBrandDetails(photon.output, brand)
  ])
}

export const runEdit: CommandRunner<TenDlcBrandEditParams> = async (
  context
) => {
  const { photon } = context.extensions
  const brandId = context.values['brand-id']
  const organizationId = await resolveOrganizationId(photon)
  photon.input.requireSource(context.values.profileFile, '--profile-file')
  const confirmed = await confirmRiskyAction(context, {
    action: `correct 10DLC brand ${brandId}`,
    consequence:
      'The current profile remains active until Photon accepts the correction, and automatic verification or OTP may follow.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const serializedProfile = await readEditProfileInput(context, brandId)
  if (serializedProfile === undefined) {
    cancelled(photon)
    return
  }
  const update = parseTenDlcBrandUpdate(
    serializedProfile,
    context.values.replace ?? false
  )
  const brand = selectTenDlcBrand(
    await photon.tenDlc.updateTenDlcBrand(
      organizationId,
      brandId,
      update,
      inMemoryIdempotencyKey(context.values.idempotencyKey)
    )
  )
  photon.output.success({ brand }, [
    photon.output.style('green', 'Started the 10DLC brand correction.'),
    ...tenDlcBrandDetails(photon.output, brand)
  ])
}
