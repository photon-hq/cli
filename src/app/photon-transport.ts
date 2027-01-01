import type { PhotonOptions, RetryOptions } from '@photon-ai/api'
import { Photon } from '#sdk-operations'
import { API_ORIGIN } from '../auth/constants.ts'
import { type ApiVersion, BUILD_API_VERSION } from '../core/api-version.ts'
import { CliError } from '../core/errors.ts'
import { HttpDebugRecorder } from '../core/http-debug.ts'
import { withNetworkErrors } from '../core/network.ts'
import { withEnvironmentProxy } from '../core/proxy.ts'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../core/request.ts'
import {
  photonProduct,
  photonUserAgent,
  withUserAgent
} from '../core/user-agent.ts'
import { installPhotonSdkHeaderCompatibility } from '../project/sdk-compatibility.ts'

export interface PhotonTransportOptions
  extends Pick<PhotonOptions, 'baseUrl' | 'fetch' | 'timeoutMs'> {
  apiVersion?: ApiVersion
  debug?: boolean
  env?: NodeJS.ProcessEnv
  now?: () => number
}

interface ApiClientOptions {
  getBearer?: () => string | Promise<string>
  /** Called before each automatic retry, unless `retry` turns retries off. */
  onRetry?: RetryOptions['onRetry']
  retry?: false
  /**
   * True by default. False reads a successful response that fails the SDK's
   * schema as far as the schema allows instead of rejecting it, for a caller
   * that checks the parts it reads itself.
   */
  strictResponseValidation?: boolean
  /** The time limit of each request, when it isn't the CLI's. */
  timeoutMs?: number
}

const retryOptions = (
  retry: false | undefined,
  onRetry: RetryOptions['onRetry'] | undefined
): Pick<PhotonOptions, 'retry'> => {
  if (retry === false) {
    return { retry }
  }
  return onRetry === undefined ? {} : { retry: { onRetry } }
}

/** A request to a path on the API origin, such as `/v1/organizations`. */
export type ApiFetch = (path: string, init?: RequestInit) => Promise<Response>

const apiOriginOf = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).origin
  } catch (error) {
    // biome-ignore lint/style/useErrorCause: CliError forwards this cause through its options object.
    throw new CliError(
      'ARGUMENT_VALIDATION',
      'Photon API base URL must be a valid URL.',
      { cause: error, exitCode: 2 }
    )
  }
}

export const createPhotonTransport = (options: PhotonTransportOptions) => {
  installPhotonSdkHeaderCompatibility()
  const baseUrl = options.baseUrl ?? API_ORIGIN
  const apiOrigin = apiOriginOf(baseUrl)
  const env = options.env ?? process.env
  const baseFetch =
    options.fetch ??
    withEnvironmentProxy(
      async (input, init) => await globalThis.fetch(input, init),
      env
    )
  const httpTrace =
    options.debug === true
      ? new HttpDebugRecorder({
          trustedOrigin: apiOrigin,
          ...(options.now === undefined ? {} : { now: options.now })
        })
      : undefined
  const sdkFetch = httpTrace?.wrap(baseFetch) ?? baseFetch
  const fetch = withUserAgent(sdkFetch, photonUserAgent(env))
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  const apiVersion = options.apiVersion ?? BUILD_API_VERSION
  const versionHeader = { 'Photon-Version': apiVersion.date }
  const directFetch = withNetworkErrors(fetch, { timeoutMs })
  // The SDK accepts a response that fails its schema unless validation is
  // strict, and the CLI reports such a response as a protocol error, except
  // through a client that turns strict validation off for a tolerant reader,
  // which checks what it reads itself.
  return {
    apiOrigin,
    apiVersion,
    createApiClient: ({
      getBearer,
      onRetry,
      retry,
      strictResponseValidation = true,
      timeoutMs: limitMs = timeoutMs
    }: ApiClientOptions = {}) =>
      new Photon({
        baseUrl,
        fetch: withNetworkErrors(sdkFetch, { timeoutMs: limitMs }),
        headers:
          getBearer === undefined
            ? {}
            : async () => ({
                authorization: `Bearer ${await getBearer()}`
              }),
        ...retryOptions(retry, onRetry),
        strictResponseValidation,
        timeoutMs: limitMs,
        userAgent: photonProduct(env)
      }),
    /**
     * Sends a raw request with the sign-in and the selected Photon-Version
     * unless the caller sets the header. It uses the CLI's time limit and
     * network errors, refuses other origins and follows no redirect.
     */
    createApiFetch:
      ({
        getBearer
      }: Required<Pick<ApiClientOptions, 'getBearer'>>): ApiFetch =>
      async (path, init = {}) => {
        const url = new URL(path, apiOrigin)
        if (url.origin !== apiOrigin) {
          throw new CliError(
            'ARGUMENT_VALIDATION',
            `Photon sends the sign-in only to ${apiOrigin}.`,
            { exitCode: 2 }
          )
        }
        const headers = new Headers(versionHeader)
        for (const [name, value] of new Headers(init.headers)) {
          headers.set(name, value)
        }
        headers.set('authorization', `Bearer ${await getBearer()}`)
        const timeout = AbortSignal.timeout(timeoutMs)
        return await directFetch(url, {
          ...init,
          headers,
          redirect: 'manual',
          signal:
            init.signal === undefined || init.signal === null
              ? timeout
              : AbortSignal.any([init.signal, timeout])
        })
      },
    fetch,
    httpTrace
  }
}
