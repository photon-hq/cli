import { type RequestOptions, TransportError } from '@photon-ai/api'
import type { Photon } from '#sdk-operations'
import type { ApiFetch } from '../app/photon-transport.ts'
import type { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import type { PollClock } from '../auth/device-flow.ts'
import { copyCliError } from '../core/errors.ts'
import { type PollUntilSettledOptions, pollUntilSettled } from '../core/poll.ts'
import {
  apiProblemError,
  normalizeSdkError,
  responseApiError
} from '../core/sdk-error.ts'

interface ApiServiceOptions {
  /** The same client without the sign-in. */
  anonymousApi: Photon
  api: Photon
  clock: PollClock
  fetch: ApiFetch
  request: AuthenticatedRequest
  signal?: AbortSignal
}

/** A 2xx answer to a request `photon api` sent, with its body's bytes. */
export interface ApiResponse {
  readonly body: Uint8Array
  readonly headers: Headers
  readonly status: number
  readonly statusText: string
}

// The signed-in SDK client for the commands generated from the API contract,
// which call its functions directly, and the signed-in fetch `photon api`
// sends its requests with. Their errors go through the same mapper as every
// other command's. An operation the contract lets anyone call goes through
// the client without the sign-in instead.
export class ApiService {
  readonly #anonymousApi: Photon
  readonly #api: Photon
  readonly #clock: PollClock
  readonly #fetch: ApiFetch
  readonly #request: AuthenticatedRequest
  readonly #signal: AbortSignal | undefined

  constructor(options: ApiServiceOptions) {
    this.#anonymousApi = options.anonymousApi
    this.#api = options.api
    this.#clock = options.clock
    this.#fetch = options.fetch
    this.#request = options.request
    this.#signal = options.signal
  }

  async call<Result>(
    request: (api: Photon, options?: RequestOptions) => Promise<Result>
  ): Promise<Result> {
    try {
      return await this.#request.run((options) => request(this.#api, options))
    } catch (error) {
      throw normalizeSdkError(error, {
        ...(this.#signal === undefined ? {} : { signal: this.#signal })
      })
    }
  }

  /**
   * Calls an operation that needs no credential without the sign-in, so it
   * works signed out, and a stored sign-in or PHOTON_API_TOKEN goes nowhere.
   */
  async callAnonymously<Result>(
    request: (api: Photon, options?: RequestOptions) => Promise<Result>
  ): Promise<Result> {
    try {
      return await request(
        this.#anonymousApi,
        this.#signal === undefined ? undefined : { signal: this.#signal }
      )
    } catch (error) {
      throw normalizeSdkError(error, {
        ...(this.#signal === undefined ? {} : { signal: this.#signal })
      })
    }
  }

  /**
   * Sends a request to a path on the API origin with the sign-in. An answer
   * that isn't 2xx fails as the SDK's ApiError, so it gets the same sign-in
   * refresh and the same CLI error as a generated command's. operationId is
   * the contract's operation the path matched, when it matched one.
   */
  async send(
    path: string,
    init: RequestInit,
    operationId?: string
  ): Promise<ApiResponse> {
    return await this.call(async (_api, options) => {
      let response: Response
      try {
        response = await this.#fetch(path, {
          ...init,
          ...(options?.signal === undefined ? {} : { signal: options.signal })
        })
      } catch (error) {
        throw new TransportError('Photon request failed', {
          cause: error,
          ...(operationId === undefined ? {} : { operationId })
        })
      }
      const body = new Uint8Array(await response.arrayBuffer())
      if (!response.ok) {
        const error = responseApiError(
          response,
          new TextDecoder().decode(body),
          operationId
        )
        const apiVersionHeader = new Headers(init.headers).get('Photon-Version')
        if (
          apiVersionHeader !== null &&
          (response.status === 400 || response.status === 410)
        ) {
          throw copyCliError(apiProblemError(error), { apiVersionHeader })
        }
        throw error
      }
      return {
        body,
        headers: response.headers,
        status: response.status,
        statusText: response.statusText
      }
    })
  }

  /** The wall-clock time, for a Retry-After that gives a date. */
  wallNow(): number {
    return this.#clock.wallNow()
  }

  /** Reads until the work settles, through the shared poller. */
  async poll<Result, Pending extends Result>(
    options: Omit<PollUntilSettledOptions<Result, Pending>, 'clock' | 'signal'>
  ): Promise<Exclude<Result, Pending>> {
    return await pollUntilSettled({
      ...options,
      clock: this.#clock,
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
  }
}
