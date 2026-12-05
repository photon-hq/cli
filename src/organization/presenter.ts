import type {
  CreateServiceIdentityApiKeyOutput,
  GetOrganizationOutput
} from '@photon-ai/api'
import { CliError } from '../core/errors.ts'
import type { CliOutput } from '../core/output.ts'
import { detail } from '../core/presenter.ts'
import { CLI_NAME } from '../meta.ts'
import type { ResolvedOrganizationContext } from './context-service.ts'
import type { OrganizationPaymentStatus } from './service.ts'

const BRAND_SEPARATOR_PATTERN = /[_-]+/gu
const BRAND_WORD_PATTERN = /\b[a-z]/gu

const sourceLabel = (context: ResolvedOrganizationContext): string => {
  switch (context.source) {
    case 'default':
      return 'account default'
    case 'environment':
      return 'PHOTON_ORGANIZATION_ID'
    case 'flag':
      return '--org flag'
    case 'folder':
      return context.path
    case 'stored':
      return `${CLI_NAME} org use`
    default:
      return context satisfies never
  }
}

export const organizationDetails = (
  output: CliOutput,
  organization: NonNullable<GetOrganizationOutput>,
  context?: ResolvedOrganizationContext
): string[] =>
  detail(output, 'Organization', [
    { label: 'Name', value: organization.name },
    { label: 'ID', value: organization.organizationId },
    ...(context === undefined
      ? []
      : [{ label: 'Selected by', value: sourceLabel(context) }]),
    { label: 'Created', value: organization.createdAt },
    { label: 'Updated', value: organization.updatedAt }
  ])

const displayBrand = (brand: string): string =>
  brand
    .replace(BRAND_SEPARATOR_PATTERN, ' ')
    .replace(BRAND_WORD_PATTERN, (character) => character.toUpperCase())

export const paymentDetails = (
  output: CliOutput,
  payment: OrganizationPaymentStatus
): string[] => {
  const entries: { label: string; value: unknown }[] = [
    { label: 'Card on file', value: payment.cardOnFile ? 'yes' : 'no' }
  ]
  if (payment.paymentMethod === null) {
    if (payment.cardOnFile) {
      entries.push({ label: 'Details', value: 'unavailable' })
    }
  } else {
    entries.push(
      { label: 'Brand', value: displayBrand(payment.paymentMethod.brand) },
      { label: 'Last four', value: payment.paymentMethod.last4 },
      {
        label: 'Expires',
        value: `${String(payment.paymentMethod.expiresMonth).padStart(2, '0')}/${payment.paymentMethod.expiresYear}`
      }
    )
  }
  return detail(output, 'Payment method', entries)
}

export type ServiceIdentityApiKey =
  NonNullable<CreateServiceIdentityApiKeyOutput>

export const SERVICE_IDENTITY_API_KEY_SECRET_WARNING =
  'Save this API key now. It cannot be retrieved again.'

// The contract's limit, and only visible ASCII, so printing the key can't
// move the cursor or change the terminal.
const MAXIMUM_SERVICE_IDENTITY_API_KEY_LENGTH = 8192
const VISIBLE_ASCII_PATTERN = /^[\x21-\x7e]+$/u

const isSafeServiceIdentityApiKeySecret = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= MAXIMUM_SERVICE_IDENTITY_API_KEY_LENGTH &&
  VISIBLE_ASCII_PATTERN.test(value)

// A 201 holds the key once; a retry with the same Idempotency-Key answers
// 200 with secret null.
export const isServiceIdentityApiKey = (
  value: unknown
): value is ServiceIdentityApiKey =>
  typeof value === 'object' &&
  value !== null &&
  'id' in value &&
  typeof value.id === 'string' &&
  'serviceIdentityId' in value &&
  typeof value.serviceIdentityId === 'string' &&
  'secret' in value &&
  (value.secret === null || isSafeServiceIdentityApiKeySecret(value.secret))

const unsafeSecret = (): CliError =>
  new CliError(
    'ORGANIZATION_PROTOCOL_ERROR',
    'Photon returned an invalid organization response.',
    {
      debugSafe: false,
      detail:
        "Photon created the Service Identity API key, but the CLI didn't print it because it wasn't safe to display.",
      next: [
        {
          description: `Use the operation ID from this error with ${CLI_NAME} operation replay <operation-id> to see the key's ID. Photon can't show the key again.`
        }
      ],
      retryable: true
    }
  )

// Checks the key before anything prints it, and returns the response
// unchanged.
export const withSafeServiceIdentityApiKeySecret = (
  result: ServiceIdentityApiKey
): ServiceIdentityApiKey => {
  if (!isServiceIdentityApiKey(result)) {
    throw unsafeSecret()
  }
  return result
}

export const serviceIdentityApiKeyDetails = (
  output: CliOutput,
  key: ServiceIdentityApiKey,
  heading = 'Created API key'
): string[] => [
  ...detail(output, heading, [
    { label: 'Label', value: key.label },
    { label: 'ID', value: key.id },
    { label: 'Service Identity', value: key.serviceIdentityId },
    { label: 'Expires', value: key.expiresAt ?? 'never' },
    { label: 'Created', value: key.createdAt }
  ]),
  ...(key.secret === null
    ? [
        'Photon showed this key once, when it created it, and cannot show it again. Create another key if it is lost.'
      ]
    : detail(output, 'One-time API key', [
        { label: 'API key', value: key.secret }
      ]))
]
