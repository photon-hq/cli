import type { CommandRunner } from 'gunshi'
import { argumentValidationError } from '../../../core/errors.ts'
import type { CliOutput } from '../../../core/output.ts'
import { detail, inert, presentList, table } from '../../../core/presenter.ts'
import { CLI_NAME } from '../../../meta.ts'
import { createOauthAuthorization } from '../../../oauth/authorization.ts'
import {
  OAUTH_SECRET_WARNING,
  oauthClientDetails,
  withDeliveredOauthClientSecret
} from '../../../oauth/presenter.ts'
import { oauthScopeName } from '../../../oauth/scope-catalog.ts'
import {
  validateOauthClientCreateInput,
  validateOauthClientUpdateInput,
  validateOauthIdempotencyKey
} from '../../../oauth/validation.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type { PhotonCommandParams } from '../../types.ts'
import type {
  OauthClientAuthorizeParams,
  OauthClientCreateParams,
  OauthClientDeleteParams,
  OauthClientUpdateParams,
  OauthClientViewParams
} from './definition.ts'

type OauthClientListParams = PhotonCommandParams

const DEFAULT_REDIRECT_URI_WARNING =
  '--default-redirect-uri has no effect: Photon keeps no default redirect URI.'

const authorizationResult = (
  authorization: ReturnType<typeof createOauthAuthorization>,
  opened: boolean
) => ({ authorization: { ...authorization, opened } })

const printAuthorizationUrl = (
  output: CliOutput,
  authorization: ReturnType<typeof createOauthAuthorization>
): void => {
  output.success(
    authorizationResult(authorization, false),
    inert(`Authorization URL: ${authorization.authorizationUrl}`)
  )
}

export const runAuthorize: CommandRunner<OauthClientAuthorizeParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  const organizationId = await resolveOrganizationId(photon)
  const [client, server, scopeCatalog] = await Promise.all([
    photon.oauth.getClient(organizationId, clientId),
    photon.oauth.discoverAuthorizationServer(),
    photon.oauth.listScopes()
  ])
  const authorization = createOauthAuthorization({
    client,
    randomBytes: photon.randomBytes,
    ...(context.values.redirectUri === undefined
      ? {}
      : { redirectUri: context.values.redirectUri }),
    ...(context.values.scope === undefined
      ? {}
      : { scopes: context.values.scope }),
    scopesSupported: scopeCatalog.scopes.map(oauthScopeName),
    server
  })

  if (context.values.noBrowser ?? false) {
    printAuthorizationUrl(photon.output, authorization)
    return
  }

  try {
    await photon.browser.open(authorization.authorizationUrl)
    photon.output.success(
      authorizationResult(authorization, true),
      photon.output.style(
        'green',
        'Opened OAuth authorization in your browser.'
      )
    )
  } catch {
    photon.output.warning(
      'The browser could not be opened. Open the authorization URL manually.'
    )
    printAuthorizationUrl(photon.output, authorization)
  }
}

export const runList: CommandRunner<OauthClientListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const result = await photon.oauth.listClients(
    await resolveOrganizationId(photon)
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No OAuth clients found.',
    items: result.oauthClients,
    lines: table(
      photon.output,
      ['NAME', 'CLIENT ID', 'SCOPES', 'REDIRECTS', 'UPDATED'],
      result.oauthClients.map((client) => [
        client.name,
        { style: 'cyan', text: client.id },
        client.scopes.length.toString(),
        client.redirectUris.length.toString(),
        { style: 'dim', text: client.updatedAt }
      ])
    )
  })
}

export const runView: CommandRunner<OauthClientViewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  const client = await photon.oauth.getClient(
    await resolveOrganizationId(photon),
    clientId
  )
  photon.output.success(client, oauthClientDetails(photon.output, client))
}

export const runCreate: CommandRunner<OauthClientCreateParams> = async (
  context
) => {
  const { photon } = context.extensions
  if (context.values.defaultRedirectUri !== undefined) {
    photon.output.warning(DEFAULT_REDIRECT_URI_WARNING)
  }
  const input = validateOauthClientCreateInput({
    ...(context.values.description === undefined
      ? {}
      : { description: context.values.description }),
    name: context.values.name,
    redirectUris: context.values.redirectUri,
    ...(context.values.scope === undefined
      ? {}
      : { scopes: context.values.scope })
  })
  const created = await photon.oauth.createClient(
    await resolveOrganizationId(photon),
    input,
    validateOauthIdempotencyKey(context.values.idempotencyKey)
  )
  const client = withDeliveredOauthClientSecret(created, created.id)
  photon.output.warning(OAUTH_SECRET_WARNING)
  photon.output.success(client, [
    ...oauthClientDetails(photon.output, client, 'Created OAuth client'),
    '',
    ...detail(photon.output, 'Secret', [
      { label: 'Secret', value: client.secret }
    ])
  ])
}

export const runUpdate: CommandRunner<OauthClientUpdateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  if (context.values.defaultRedirectUri !== undefined) {
    photon.output.warning(DEFAULT_REDIRECT_URI_WARNING)
    const nothingElseToChange =
      !(context.values.clearDescription || context.values.clearScopes) &&
      [
        context.values.description,
        context.values.name,
        context.values.redirectUri,
        context.values.scope
      ].every((value) => value === undefined)
    if (nothingElseToChange) {
      throw argumentValidationError(
        'This update has nothing to change. To change the redirect URIs, pass the full set with --redirect-uri, once per URI.',
        {
          next: [
            {
              description: 'See the redirect URIs the OAuth client has now',
              run: `${CLI_NAME} org oauth-client view ${clientId}`
            }
          ]
        }
      )
    }
  }
  const input = validateOauthClientUpdateInput({
    clearDescription: context.values.clearDescription ?? false,
    clearScopes: context.values.clearScopes ?? false,
    ...(context.values.description === undefined
      ? {}
      : { description: context.values.description }),
    ...(context.values.name === undefined ? {} : { name: context.values.name }),
    ...(context.values.redirectUri === undefined
      ? {}
      : { redirectUris: context.values.redirectUri }),
    ...(context.values.scope === undefined
      ? {}
      : { scopes: context.values.scope })
  })
  const client = await photon.oauth.updateClient(
    await resolveOrganizationId(photon),
    clientId,
    input
  )
  photon.output.success(
    client,
    oauthClientDetails(photon.output, client, 'Updated OAuth client')
  )
}

export const runDelete: CommandRunner<OauthClientDeleteParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  const organizationId = await resolveOrganizationId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `delete OAuth client ${clientId}`,
    consequence: 'Existing authorizations and secrets will stop working.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  await photon.oauth.deleteClient(organizationId, clientId)
  photon.output.success(
    { clientId, deleted: true },
    photon.output.style('green', inert(`Deleted OAuth client ${clientId}.`))
  )
}
