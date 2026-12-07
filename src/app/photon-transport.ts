import {
  DEFAULT_API_VERSION,
  Photon,
  type PhotonOptions,
  type RetryOptions
} from '@photon-ai/api'
import { API_ORIGIN } from '../auth/constants.ts'
import { photonApiVersionOverride } from '../core/api-version.ts'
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
  const sdkTransport = {
    baseUrl,
    fetch: withNetworkErrors(sdkFetch, { timeoutMs }),
    timeoutMs,
    userAgent: photonProduct(env)
  }
  const versionOverride = photonApiVersionOverride(env)
  const versionHeader: Record<string, string> =
    versionOverride === undefined ? {} : { 'Photon-Version': versionOverride }
  const directVersionHeader = {
    'Photon-Version': versionOverride ?? DEFAULT_API_VERSION
  }
  const directFetch = withNetworkErrors(fetch, { timeoutMs })
  // The SDK accepts a response that fails its schema unless validation is
  // strict, and the CLI reports such a response as a protocol error, except
  // through a client that turns strict validation off for a tolerant reader,
  // which checks what it reads itself. The SDK sends the Photon-Version it
  // pins unless PHOTON_API_VERSION sets one, and puts the CLI's product
  // tokens in front of its own User-Agent. The auth device-code and token
  // routes ignore Photon-Version. Requests that bypass the SDK (`photon api`)
  // send the same date and the CLI's whole User-Agent themselves.
  return {
    apiOrigin,
    createApiClient: ({
      getBearer,
      onRetry,
      retry,
      strictResponseValidation = true
    }: ApiClientOptions = {}) =>
      new Photon({
        ...sdkTransport,
        headers:
          getBearer === undefined
            ? versionHeader
            : async () => ({
                ...versionHeader,
                authorization: `Bearer ${await getBearer()}`
              }),
        ...retryOptions(retry, onRetry),
        strictResponseValidation
      }),
    /**
     * Sends a request to a path on the API origin with the sign-in and
     * Photon-Version, as the SDK client sends them, through the CLI's fetch,
     * which sets its whole User-Agent, with the same time limit and network
     * errors. A header the request sets wins over Photon-Version, as it does
     * in the SDK. It refuses any other origin and follows no redirect, so the
     * token goes nowhere else.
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
        const headers = new Headers(directVersionHeader)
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
