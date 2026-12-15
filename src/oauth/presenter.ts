import type {
  CreateOrganizationOauthClientOutput,
  GetOrganizationOauthClientOutput,
  ListOrganizationOauthClientsOutput,
  UpdateOrganizationOauthClientOutput
} from '#sdk-operations'
import { CliError, type NextStep } from '../core/errors.ts'
import type { CliOutput } from '../core/output.ts'
import { detail } from '../core/presenter.ts'
import { CLI_NAME } from '../meta.ts'

type OauthClientResource =
  | CreateOrganizationOauthClientOutput
  | GetOrganizationOauthClientOutput
  | NonNullable<ListOrganizationOauthClientsOutput>['oauthClients'][number]
  | UpdateOrganizationOauthClientOutput

const MAXIMUM_SECRET_LENGTH = 4096
const SECRET_PATTERN = /^[\x21-\x7e]+$/u

export const OAUTH_SECRET_WARNING =
  'Save this OAuth client secret now. It cannot be retrieved again.'

// Photon returns the plaintext only to the request that minted the secret. A
// retry with the same idempotency key reads the outcome with no plaintext.
export const withDeliveredOauthClientSecret = <
  Result extends { secret: null | string }
>(
  result: Result,
  clientId: string
): Result & { secret: string } => {
  const { secret: value } = result
  const replacement: NextStep = {
    description: 'Replace it',
    run: `${CLI_NAME} org oauth-client secret rotate ${clientId}`
  }
  if (value === null) {
    throw new CliError(
      'OAUTH_SECRET_NOT_DELIVERED',
      'Photon did not return the OAuth client secret.',
      {
        detail:
          'An earlier request with this idempotency key minted the secret, and its plaintext is gone.',
        next: [replacement]
      }
    )
  }
  if (
    value.length === 0 ||
    value.length > MAXIMUM_SECRET_LENGTH ||
    !SECRET_PATTERN.test(value)
  ) {
    throw new CliError(
      'OAUTH_PROTOCOL_ERROR',
      'Photon returned an invalid OAuth client response.',
      {
        debugSafe: false,
        detail: 'The OAuth client secret was not safe to display.',
        next: [replacement],
        retryable: false
      }
    )
  }
  return { ...result, secret: value }
}

const previousSecretLabel = (client: OauthClientResource): string =>
  client.previousSecret === null
    ? 'none'
    : `${client.previousSecret.hint}, works until ${client.previousSecret.expiresAt}`

export const oauthClientDetails = (
  output: CliOutput,
  client: OauthClientResource,
  heading = 'OAuth client'
): string[] =>
  detail(output, heading, [
    { label: 'Name', value: client.name },
    { label: 'Client ID', value: client.id },
    { label: 'Description', value: client.description },
    { label: 'Redirect URIs', value: client.redirectUris },
    { label: 'Scopes', value: client.scopes },
    { label: 'Secret hint', value: client.secretHint ?? 'none' },
    { label: 'Previous secret', value: previousSecretLabel(client) },
    { label: 'Created', value: client.createdAt },
    { label: 'Updated', value: client.updatedAt }
  ])
