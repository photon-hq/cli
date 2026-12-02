import { randomUUID } from 'node:crypto'
import type {
  CreateOrganizationOauthClientInput,
  CreateOrganizationOauthClientOutput,
  GetOrganizationOauthClientOutput,
  ListOAuthGrantsInput,
  ListOAuthGrantsOutput,
  ListOrganizationOauthClientsOutput,
  PhotonNamespaces,
  PhotonRawNamespaces,
  RequestOptions,
  RotateOrganizationOauthClientSecretOutput,
  UpdateOrganizationOauthClientInput,
  UpdateOrganizationOauthClientOutput
} from '@photon-ai/api'
import type { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import { CliError, copyCliError } from '../core/errors.ts'
import { normalizeSdkError, responseBody } from '../core/sdk-error.ts'
import { CLI_NAME } from '../meta.ts'
import {
  discoverOauthAuthorizationServer,
  type OauthAuthorizationServer
} from './discovery.ts'
import type { OauthScopeCatalog } from './scope-catalog.ts'

type OrganizationNamespace = PhotonNamespaces['organizations']
type RawOrganizationNamespace = PhotonRawNamespaces['organizations']

// OAuth clients and their secret belong to an organization. A client has one
// secret, plus the one it replaced while that one's grace period lasts. An
// account's connected applications are its OAuth grants.
export type OauthScope = Pick<
  OrganizationNamespace,
  | 'createOrganizationOauthClient'
  | 'deleteOrganizationOauthClient'
  | 'getOrganizationOauthClient'
  | 'listOrganizationOauthClients'
  | 'rotateOrganizationOauthClientSecret'
  | 'updateOrganizationOauthClient'
> &
  Pick<PhotonNamespaces['account'], 'listOAuthGrants' | 'revokeOAuthGrant'>

// The SDK operation's signature. The CLI reads the scope list itself
// (scope-catalog.ts) because Photon answers it in two forms.
export interface OauthCatalogScope {
  listOauthScopes: (
    input: Record<string, never>,
    options?: RequestOptions
  ) => Promise<OauthScopeCatalog>
}
export type OauthRawScope = Pick<
  RawOrganizationNamespace,
  'getOrganizationOauthClient'
>

export type OauthClientCreateInput = CreateOrganizationOauthClientInput['body']
export type OauthClientUpdateInput = UpdateOrganizationOauthClientInput['body']
export type OauthGrantListInput = NonNullable<ListOAuthGrantsInput['query']>

interface OauthServiceOptions {
  apiOrigin: string
  catalog: OauthCatalogScope
  fetch?: typeof globalThis.fetch
  rawScope: OauthRawScope
  request: AuthenticatedRequest
  scope: OauthScope
  signal?: AbortSignal
  timeoutMs?: number
}

export type OauthRequest<Result> = (options?: RequestOptions) => Promise<Result>

// A creation whose outcome is unknown is safe to repeat with its key: Photon
// returns what the first request created instead of creating it again.
const retryWithKey =
  (idempotencyKey: string) =>
  (error: CliError): CliError =>
    copyCliError(error, {
      idempotencyKey,
      ...(error.retryable ||
      error.httpStatus === undefined ||
      error.httpStatus >= 500
        ? {
            next: [
              {
                description: `Retry the same command with --idempotency-key ${idempotencyKey}`
              }
            ]
          }
        : {})
    })

// Runs an OAuth request with the account's credential and reports its failure
// as the CLI's error. A creation keeps its idempotency key in that error.
export const runOauthRequest = async <Result>(
  authenticated: AuthenticatedRequest,
  request: OauthRequest<Result>,
  options: { idempotencyKey?: string; signal?: AbortSignal | undefined } = {}
): Promise<Result> => {
  try {
    return await authenticated.run(request)
  } catch (error) {
    throw normalizeSdkError(error, {
      ...(options.idempotencyKey === undefined
        ? {}
        : { override: retryWithKey(options.idempotencyKey) }),
      ...(options.signal === undefined ? {} : { signal: options.signal })
    })
  }
}

const STRONG_ETAG_PATTERN = /^"[\x21\x23-\x7e\x80-\xff]*"$/u

export class OauthService {
  readonly #apiOrigin: string
  readonly #catalog: OauthCatalogScope
  readonly #fetch: typeof globalThis.fetch
  readonly #rawScope: OauthRawScope
  readonly #request: AuthenticatedRequest
  readonly #scope: OauthScope
  readonly #signal: AbortSignal | undefined
  readonly #timeoutMs: number | undefined

  constructor(options: OauthServiceOptions) {
    this.#apiOrigin = options.apiOrigin
    this.#catalog = options.catalog
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#rawScope = options.rawScope
    this.#request = options.request
    this.#scope = options.scope
    this.#signal = options.signal
    this.#timeoutMs = options.timeoutMs
  }

  async discoverAuthorizationServer(): Promise<OauthAuthorizationServer> {
    return await discoverOauthAuthorizationServer({
      apiOrigin: this.#apiOrigin,
      fetch: this.#fetch,
      ...(this.#signal === undefined ? {} : { signal: this.#signal }),
      ...(this.#timeoutMs === undefined ? {} : { timeoutMs: this.#timeoutMs })
    })
  }

  async listScopes(): Promise<OauthScopeCatalog> {
    try {
      return await this.#catalog.listOauthScopes(
        {},
        this.#signal === undefined ? undefined : { signal: this.#signal }
      )
    } catch (error) {
      return this.#throwOauthError(error)
    }
  }

  async listClients(
    organizationId: string
  ): Promise<NonNullable<ListOrganizationOauthClientsOutput>> {
    return responseBody(
      await this.#run((options) =>
        this.#scope.listOrganizationOauthClients(
          { path: { organizationId } },
          options
        )
      )
    )
  }

  async getClient(
    organizationId: string,
    clientId: string
  ): Promise<GetOrganizationOauthClientOutput> {
    return await this.#run((options) =>
      this.#scope.getOrganizationOauthClient(
        { path: { clientId, organizationId } },
        options
      )
    )
  }

  // The key is chosen once, so a retry after a token refresh repeats the same
  // logical creation. An uncertain outcome must be retried with the same key,
  // never a new one.
  async createClient(
    organizationId: string,
    input: OauthClientCreateInput,
    idempotencyKey: string = randomUUID()
  ): Promise<CreateOrganizationOauthClientOutput> {
    return await this.#run(
      (options) =>
        this.#scope.createOrganizationOauthClient(
          {
            body: input,
            headers: { idempotencyKey },
            path: { organizationId }
          },
          options
        ),
      idempotencyKey
    )
  }

  async updateClient(
    organizationId: string,
    clientId: string,
    input: OauthClientUpdateInput
  ): Promise<UpdateOrganizationOauthClientOutput> {
    const etag = await this.#getClientEtag(organizationId, clientId)
    return await this.#run((options) => {
      const headers = new Headers(options?.headers)
      headers.set('if-match', etag)
      return this.#scope.updateOrganizationOauthClient(
        {
          body: input,
          headers: { 'if-match': etag },
          path: { clientId, organizationId }
        },
        { ...options, headers }
      )
    })
  }

  async deleteClient(organizationId: string, clientId: string): Promise<void> {
    await this.#run((options) =>
      this.#scope.deleteOrganizationOauthClient(
        { path: { clientId, organizationId } },
        options
      )
    )
  }

  // The previous secret keeps working for expirePreviousSecretIn seconds; 0
  // stops it now.
  async rotateClientSecret(
    organizationId: string,
    clientId: string,
    expirePreviousSecretIn: number,
    idempotencyKey: string = randomUUID()
  ): Promise<RotateOrganizationOauthClientSecretOutput> {
    return await this.#run(
      (options) =>
        this.#scope.rotateOrganizationOauthClientSecret(
          {
            body: { expirePreviousSecretIn },
            headers: { idempotencyKey },
            path: { clientId, organizationId }
          },
          options
        ),
      idempotencyKey
    )
  }

  async listConnections(
    input: OauthGrantListInput
  ): Promise<ListOAuthGrantsOutput> {
    return await this.#run((options) =>
      this.#scope.listOAuthGrants({ query: input }, options)
    )
  }

  async revokeConnection(grantId: string): Promise<void> {
    await this.#run((options) =>
      this.#scope.revokeOAuthGrant({ path: { grantId } }, options)
    )
  }

  async #run<Result>(
    request: OauthRequest<Result>,
    idempotencyKey?: string
  ): Promise<Result> {
    return await runOauthRequest(this.#request, request, {
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      signal: this.#signal
    })
  }

  async #getClientEtag(
    organizationId: string,
    clientId: string
  ): Promise<string> {
    const response = await this.#run((options) =>
      this.#rawScope.getOrganizationOauthClient(
        { path: { clientId, organizationId } },
        options
      )
    )
    const etag = response.headers.get('etag')
    if (etag === null || !STRONG_ETAG_PATTERN.test(etag)) {
      throw new CliError(
        'OAUTH_PROTOCOL_ERROR',
        'Photon returned an invalid OAuth response.',
        {
          detail: 'The OAuth client response did not include a strong ETag.',
          next: [
            {
              description: 'View the client, then retry the update',
              run: `${CLI_NAME} org oauth-client view ${clientId}`
            }
          ],
          retryable: true
        }
      )
    }
    return etag
  }

  #throwOauthError(error: unknown): never {
    throw normalizeSdkError(error, {
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
  }
}
