import {
  type RequestOptions,
  ResponseValidationError,
  TransportError
} from '@photon-ai/api'
import { z } from 'zod'
import { responseApiError } from '../core/sdk-error.ts'

const OPERATION_ID = 'listOauthScopes'
const SCOPES_PATH = '/v1/auth/oauth/scopes'
const TRAILING_SLASH = /\/$/u

/**
 * GET /v1/auth/oauth/scopes as Photon answers it: each scope is a string, or
 * an object with its name and description. Fields the CLI doesn't read are
 * allowed, and --json prints them.
 */
const OauthScopeCatalogSchema = z.looseObject({
  scopes: z.array(
    z.union([
      z.string(),
      z.looseObject({
        description: z.string().nullish(),
        name: z.string()
      })
    ])
  )
})

export type OauthScopeCatalog = z.infer<typeof OauthScopeCatalogSchema>
type OauthScopeEntry = OauthScopeCatalog['scopes'][number]

export const oauthScopeName = (scope: OauthScopeEntry): string =>
  typeof scope === 'string' ? scope : scope.name

export const oauthScopeDescription = (
  scope: OauthScopeEntry
): string | undefined =>
  typeof scope === 'string' ? undefined : (scope.description ?? undefined)

interface OauthScopeCatalogOptions {
  baseUrl: string
  fetch: typeof globalThis.fetch
  headers: Readonly<Record<string, string>>
  timeoutMs: number
}

/**
 * The SDK operation listOauthScopes, read by the CLI. The SDKs accept only
 * the string form of each scope, and Photon APIs answer with either form
 * until every one of them answers with objects. Failures are the SDK's
 * errors, so the CLI maps them as it maps any SDK call's. They carry no
 * attempt count or Zod issues, which the CLI doesn't read.
 */
export const createOauthScopeCatalog = (options: OauthScopeCatalogOptions) => ({
  listOauthScopes: async (
    _input: Record<string, never>,
    requestOptions?: RequestOptions
  ): Promise<OauthScopeCatalog> => {
    const timeoutSignal = AbortSignal.timeout(options.timeoutMs)
    const signal =
      requestOptions?.signal === undefined
        ? timeoutSignal
        : AbortSignal.any([requestOptions.signal, timeoutSignal])
    let response: Response
    try {
      response = await options.fetch(
        `${options.baseUrl.replace(TRAILING_SLASH, '')}${SCOPES_PATH}`,
        {
          headers: {
            ...options.headers,
            accept: 'application/json, application/problem+json'
          },
          signal
        }
      )
    } catch (error) {
      throw new TransportError('Photon request failed', {
        cause: error,
        operationId: OPERATION_ID
      })
    }
    const requestId = response.headers.get('x-request-id')
    const diagnostics = {
      ...(requestId === null ? {} : { requestId }),
      status: response.status
    }
    const text = await response.text()
    if (!response.ok) {
      throw responseApiError(response, text, OPERATION_ID)
    }
    let document: unknown
    try {
      document = JSON.parse(text)
    } catch (error) {
      // biome-ignore lint/style/useErrorCause: ResponseValidationError forwards this cause through its options object.
      throw new ResponseValidationError(OPERATION_ID, [], {
        ...diagnostics,
        cause: error
      })
    }
    const catalog = OauthScopeCatalogSchema.safeParse(document)
    if (!catalog.success) {
      throw new ResponseValidationError(OPERATION_ID, [], {
        ...diagnostics,
        cause: catalog.error
      })
    }
    // The document as Photon sent it: the parsed copy puts each scope's keys
    // in the schema's order.
    return document as OauthScopeCatalog
  }
})
