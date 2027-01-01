import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'
import { argumentValidationError } from '../core/errors.ts'
import { MAXIMUM_PAGINATION_LIMIT } from '../core/pagination.ts'
import { API_KEY_CREDENTIAL_PATTERN, validateId } from '../core/photon-id.ts'
import { shellArgument } from '../core/presenter.ts'
import {
  invalidInput,
  requiredText,
  tidyUrl,
  validateCalendarDate,
  validateTimestamp
} from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'
import type { OperationIntent } from '../operation/types.ts'
import type { ApiKeyPermission, SmsPurchaseInput } from './api-contract.ts'
import type {
  AgentProfileChanges,
  ApiKeyChanges,
  ProjectChanges,
  ProjectFilters,
  SharedLineAssignmentInput
} from './service.ts'

// An @ before the path, in a URL that parses or one that doesn't.
const URL_USER_INFO_PATTERN = /^(?:[^/?#]*\/\/)?[^/?#]*@/u
const EMAIL_DOMAIN_FORBIDDEN_INPUT_PATTERN = /[/:@*?#\\]/u
const FORMAT_CHARACTER_PATTERN = /\p{Cf}/u
const API_KEY_SECRET_TAIL_PATTERN = /(pho_sk_[^\s_]*)_\S*/gu
const WHITESPACE_PATTERN = /\s/u

export const isValidIdentifierText = (value: string): boolean => {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    if (
      WHITESPACE_PATTERN.test(character) ||
      codePoint < 32 ||
      codePoint === 127 ||
      (codePoint >= 128 && codePoint <= 159) ||
      FORMAT_CHARACTER_PATTERN.test(character)
    ) {
      return false
    }
  }
  return true
}

export const validateIdentifier = (value: string, label: string): string => {
  const identifier = requiredText(value, label)
  if (!isValidIdentifierText(identifier)) {
    throw invalidInput(
      `${label} cannot contain whitespace or invisible characters.`
    )
  }
  return identifier
}

export const withoutApiKeySecrets = (value: string): string =>
  value.replaceAll(API_KEY_SECRET_TAIL_PATTERN, '$1')

export const validateApiKeyId = (
  value: string,
  args: readonly string[],
  step = 'Revoke the key by its ID'
): string => {
  const normalized = validateIdentifier(value, 'API key ID')
  if (API_KEY_CREDENTIAL_PATTERN.test(normalized)) {
    throw argumentValidationError(
      'The value is a full API key. Only its ID is accepted.',
      {
        next: [
          {
            description: step,
            run: [
              CLI_NAME,
              ...args.map((arg) => shellArgument(withoutApiKeySecrets(arg)))
            ].join(' ')
          },
          {
            description: 'List the API key IDs',
            run: `${CLI_NAME} project api-key list`
          }
        ]
      }
    )
  }
  return validateId('apiKey', normalized, 'API key ID')
}

export const validateWebhookDestinationId = (value: string): string =>
  validateId('webhookDestination', value, 'Webhook destination ID')

// Photon refuses a URL with a password, and the CLI would record it in the
// journal and show it in the question before it's sent.
const validateWebhookUrl = (value: string): string => {
  const url = tidyUrl(requiredText(value, 'Webhook URL'))
  if (URL_USER_INFO_PATTERN.test(url)) {
    throw invalidInput('Webhook URL cannot contain a user name or password.')
  }
  return url
}

const validateWebhookEvents = (
  events: string[] | undefined,
  allEvents: boolean,
  required: boolean
): string[] | undefined => {
  const hasEvents = events !== undefined && events.length > 0
  if (allEvents && hasEvents) {
    throw invalidInput('Pass either --event or --all-events, not both.')
  }
  if (allEvents) {
    return ['*']
  }
  if (!hasEvents) {
    if (required) {
      throw invalidInput('Pass at least one --event or use --all-events.')
    }
    return
  }
  return events.map((event) => requiredText(event, 'Webhook event')).sort()
}

type ValidatedWebhookChanges = Extract<
  OperationIntent,
  { kind: 'webhook-destination.update' }
>['changes']

export const validateWebhookDestinationCreateInput = (input: {
  allEvents: boolean
  apiVersion: string
  description?: string
  events?: string[]
  name: string
  status: string
  url: string
}) => {
  const enabledEvents = validateWebhookEvents(
    input.events,
    input.allEvents,
    true
  )
  if (enabledEvents === undefined) {
    throw invalidInput('Pass at least one --event or use --all-events.')
  }
  return {
    apiVersion: validateCalendarDate(input.apiVersion, 'Webhook API version'),
    ...(input.description === undefined
      ? {}
      : {
          description: requiredText(input.description, 'Webhook description')
        }),
    enabledEvents,
    name: requiredText(input.name, 'Webhook name'),
    status: input.status,
    url: validateWebhookUrl(input.url)
  }
}

export const validateWebhookDestinationChanges = (input: {
  allEvents: boolean
  apiVersion?: string
  clearDescription: boolean
  description?: string
  events?: string[]
  name?: string
  status?: string
  url?: string
}): ValidatedWebhookChanges => {
  if (input.clearDescription && input.description !== undefined) {
    throw invalidInput(
      'Pass either --description or --clear-description, not both.'
    )
  }
  const enabledEvents = validateWebhookEvents(
    input.events,
    input.allEvents,
    false
  )
  const changes: ValidatedWebhookChanges = {}
  if (input.apiVersion !== undefined) {
    changes.apiVersion = validateCalendarDate(
      input.apiVersion,
      'Webhook API version'
    )
  }
  if (input.clearDescription) {
    changes.description = null
  } else if (input.description !== undefined) {
    changes.description = requiredText(
      input.description,
      'Webhook description',
      'To remove it, pass --clear-description.'
    )
  }
  if (enabledEvents !== undefined) {
    changes.enabledEvents = enabledEvents
  }
  if (input.name !== undefined) {
    changes.name = requiredText(input.name, 'Webhook name')
  }
  if (input.status !== undefined) {
    changes.status = input.status
  }
  if (input.url !== undefined) {
    changes.url = validateWebhookUrl(input.url)
  }
  if (Object.keys(changes).length === 0) {
    throw invalidInput(
      'Pass a webhook field to edit, or use --clear-description.'
    )
  }
  return changes
}

export const validateWebhookOverlapSeconds = (
  value: number | undefined
): number => {
  const overlapSeconds = value ?? 86_400
  if (!Number.isSafeInteger(overlapSeconds) || overlapSeconds < 0) {
    throw invalidInput(
      'Webhook secret overlap must be a whole number of seconds, 0 or more.'
    )
  }
  return overlapSeconds
}

export const validateProjectName = (value: string): string =>
  requiredText(value, 'Project name')

export const validateProjectSlug = (value: string): string =>
  requiredText(value, 'Project slug')

export const validateProjectChanges = (input: {
  name?: string
  slug?: string
}): ProjectChanges => {
  if (input.name === undefined && input.slug === undefined) {
    throw invalidInput('Pass --name, --slug, or both to edit the project.')
  }
  return {
    ...(input.name === undefined
      ? {}
      : { name: validateProjectName(input.name) }),
    ...(input.slug === undefined
      ? {}
      : { slug: validateProjectSlug(input.slug) })
  }
}

export const validateEmail = (value: string): string =>
  requiredText(value, 'Email')

// The domain as DNS spells it: in ASCII and lowercase, without the root dot.
// The conversion drops a path or a port, and turns a number into an IP
// address, without a word, so such a value is sent as it was typed, for the
// API to refuse.
export const validateEmailDomain = (value: string): string => {
  const input = requiredText(value, 'Email domain')
  const withoutRootDot = input.endsWith('.') ? input.slice(0, -1) : input
  if (EMAIL_DOMAIN_FORBIDDEN_INPUT_PATTERN.test(withoutRootDot)) {
    return input
  }
  const domain = domainToASCII(withoutRootDot).toLowerCase()
  return domain === '' || isIP(domain) !== 0 ? input : domain
}

export const validateBillingCategory = (value: string): string =>
  requiredText(value, 'Category')

export const validateBillingOperationId = (value: string): string =>
  validateId('billingOperation', value, 'Operation ID')

export const validatePlatformOperationId = (value: string): string =>
  validateId('platformOperation', value, 'Platform operation ID')

export const validateBillingPlanCode = (value: string): string =>
  requiredText(value, 'Plan code')

/** --promotion-code on a purchase. */
export const validatePromotionCode = (
  value: string | undefined
): string | undefined =>
  value === undefined ? undefined : requiredText(value, '--promotion-code')

export const validateSmsPurchaseInput = (value: {
  areaCode?: string
  countryCode: string
}): SmsPurchaseInput => ({
  ...(value.areaCode === undefined
    ? {}
    : { areaCode: requiredText(value.areaCode, 'Area code') }),
  countryCode: requiredText(value.countryCode, 'Country')
})

export const validatePagination = (
  limit: number | undefined,
  pageToken: string | undefined
): { limit: number; pageToken?: string } => {
  const normalizedLimit = limit ?? 30
  if (!Number.isSafeInteger(normalizedLimit) || normalizedLimit < 1) {
    throw invalidInput('Limit must be a positive integer.')
  }
  if (normalizedLimit > MAXIMUM_PAGINATION_LIMIT) {
    throw invalidInput(
      `Limit cannot exceed ${MAXIMUM_PAGINATION_LIMIT.toString()}.`
    )
  }
  if (pageToken === undefined) {
    return { limit: normalizedLimit }
  }
  return {
    limit: normalizedLimit,
    pageToken: requiredText(pageToken, 'Page token')
  }
}

// The API grants a permission once however often it's named.
const validateApiKeyPermissions = (
  values: readonly string[] | undefined
): ApiKeyPermission[] => {
  if (values === undefined || values.length === 0) {
    throw invalidInput('Pass at least one --permission.')
  }
  return values.map((value) => requiredText(value, 'Permission')).sort()
}

export const validateApiKeyChanges = (input: {
  name?: string
  permissions?: string[]
}): ApiKeyChanges => {
  const permissions =
    input.permissions === undefined || input.permissions.length === 0
      ? undefined
      : input.permissions
  if (input.name === undefined && permissions === undefined) {
    throw invalidInput(
      'Pass --name, --permission, or both to edit the API key.'
    )
  }
  return {
    ...(input.name === undefined
      ? {}
      : { name: requiredText(input.name, 'API key name') }),
    ...(permissions === undefined
      ? {}
      : { permissions: validateApiKeyPermissions(permissions) })
  }
}

export const validateApiKeyCreateInput = (input: {
  expiresAt?: string
  name: string
  noExpiry: boolean
  permissions?: string[]
}): { expiresAt?: string; name: string; permissions: ApiKeyPermission[] } => {
  if (input.expiresAt === undefined && !input.noExpiry) {
    throw invalidInput('Pass either --expires-at or --no-expiry.')
  }
  if (input.expiresAt !== undefined && input.noExpiry) {
    throw invalidInput('Pass either --expires-at or --no-expiry, not both.')
  }
  return {
    name: requiredText(input.name, 'API key name'),
    permissions: validateApiKeyPermissions(input.permissions),
    ...(input.expiresAt === undefined
      ? {}
      : { expiresAt: validateTimestamp(input.expiresAt, 'Expires-at') })
  }
}

export const validateProjectFilters = (input: {
  createdAfter?: string
  createdBefore?: string
  search?: string
}): ProjectFilters => {
  const createdAfter =
    input.createdAfter === undefined
      ? undefined
      : validateTimestamp(input.createdAfter, 'Created-after')
  const createdBefore =
    input.createdBefore === undefined
      ? undefined
      : validateTimestamp(input.createdBefore, 'Created-before')
  if (
    createdAfter !== undefined &&
    createdBefore !== undefined &&
    createdAfter > createdBefore
  ) {
    throw invalidInput('Created-after cannot be later than created-before.')
  }
  return {
    ...(createdAfter === undefined ? {} : { createdAfter }),
    ...(createdBefore === undefined ? {} : { createdBefore }),
    ...(input.search === undefined
      ? {}
      : { search: requiredText(input.search, 'Search') })
  }
}

export const validateAgentProfileChanges = (input: {
  clearLastName: boolean
  firstName?: string
  lastName?: string
}): AgentProfileChanges => {
  if (
    input.firstName === undefined &&
    input.lastName === undefined &&
    !input.clearLastName
  ) {
    throw invalidInput(
      'Pass --first-name, --last-name, or --clear-last-name to edit the agent profile.'
    )
  }
  if (input.clearLastName && input.lastName !== undefined) {
    throw invalidInput(
      'Pass either --last-name or --clear-last-name, not both.'
    )
  }
  const changes: AgentProfileChanges = {}
  if (input.firstName !== undefined) {
    changes.firstName = requiredText(input.firstName, 'First name')
  }
  if (input.clearLastName) {
    changes.lastName = null
  } else if (input.lastName !== undefined) {
    changes.lastName = requiredText(
      input.lastName,
      'Last name',
      'To remove it, pass --clear-last-name.'
    )
  }
  return changes
}

// Which handles a shared line takes is the API's to say. --phone-number is the
// option's earlier name.
const assignmentHandle = (
  handle: string | undefined,
  phoneNumber: string | undefined
): string => {
  if (handle !== undefined && phoneNumber !== undefined) {
    throw invalidInput('Pass either --handle or --phone-number, not both.')
  }
  const normalized = (handle ?? phoneNumber)?.trim() ?? ''
  if (normalized.length === 0) {
    throw invalidInput(
      "Pass the user's phone number or email address with --handle."
    )
  }
  return requiredText(normalized, 'Handle')
}

export const validateAssignmentInput = (input: {
  email?: string
  firstName?: string
  handle?: string
  lastName?: string
  phoneNumber?: string
}): SharedLineAssignmentInput => ({
  ...(input.email === undefined ? {} : { email: validateEmail(input.email) }),
  ...(input.firstName === undefined
    ? {}
    : { firstName: requiredText(input.firstName, 'First name') }),
  handle: assignmentHandle(input.handle, input.phoneNumber),
  ...(input.lastName === undefined
    ? {}
    : { lastName: requiredText(input.lastName, 'Last name') })
})
