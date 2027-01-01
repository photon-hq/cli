import { validateId } from '../core/photon-id.ts'
import { invalidInput, requiredText } from '../core/validation.ts'
import { validateIdempotencyKey } from '../operation/types.ts'
import type {
  OauthClientCreateInput,
  OauthClientUpdateInput,
  OauthGrantListInput
} from './service.ts'

export const validateOauthClientId = (value: string): string =>
  validateId('oauthClient', value, 'OAuth client ID')

// OAuth creations are not journaled; a supplied key repeats an uncertain
// creation instead of starting a new one.
export const validateOauthIdempotencyKey = (
  value: string | undefined
): string | undefined =>
  value === undefined ? undefined : validateIdempotencyKey(value)

const validateRedirectUris = (
  values: readonly string[]
): OauthClientCreateInput['redirectUris'] => {
  if (values.length === 0) {
    throw invalidInput('Pass at least one --redirect-uri.')
  }
  return values.map((value) => requiredText(value, 'OAuth redirect URI'))
}

export const validateOauthScopes = (
  values: readonly string[],
  clearHint?: string
): string[] =>
  values.map((value) => requiredText(value, 'OAuth scope', clearHint))

export const validateOauthClientCreateInput = (input: {
  description?: string
  name: string
  redirectUris: readonly string[]
  scopes?: readonly string[]
}): OauthClientCreateInput => {
  const description =
    input.description === undefined
      ? undefined
      : requiredText(input.description, 'OAuth client description')
  // The contract requires the scope list; no --scope means no delegated scopes.
  const scopes =
    input.scopes === undefined ? [] : validateOauthScopes(input.scopes)

  return {
    ...(description === undefined ? {} : { description }),
    name: requiredText(input.name, 'OAuth client name'),
    redirectUris: validateRedirectUris(input.redirectUris),
    scopes
  }
}

export const validateOauthClientUpdateInput = (input: {
  clearDescription: boolean
  clearScopes: boolean
  description?: string
  name?: string
  redirectUris?: readonly string[]
  scopes?: readonly string[]
}): OauthClientUpdateInput => {
  const changes: OauthClientUpdateInput = {}
  if (input.clearDescription) {
    changes.description = null
  } else if (input.description !== undefined) {
    changes.description = requiredText(
      input.description,
      'OAuth client description',
      'To remove it, pass --clear-description.'
    )
  }
  if (input.name !== undefined) {
    changes.name = requiredText(input.name, 'OAuth client name')
  }
  if (input.redirectUris !== undefined) {
    changes.redirectUris = validateRedirectUris(input.redirectUris)
  }
  if (input.clearScopes) {
    changes.scopes = []
  } else if (input.scopes !== undefined) {
    changes.scopes = validateOauthScopes(
      input.scopes,
      'To remove every scope, pass --clear-scopes.'
    )
  }

  if (Object.keys(changes).length === 0) {
    throw invalidInput(
      'Pass a name, description, redirect URI set, scope, or clear option to update the OAuth client.'
    )
  }
  return changes
}

export const validateOauthGrantListInput = (input: {
  limit: number
  pageToken?: string | undefined
}): OauthGrantListInput => {
  if (!Number.isSafeInteger(input.limit) || input.limit < 1) {
    throw invalidInput('Limit must be a positive integer.')
  }
  return {
    pageSize: input.limit,
    ...(input.pageToken === undefined
      ? {}
      : { pageToken: requiredText(input.pageToken, 'Page token') })
  }
}
