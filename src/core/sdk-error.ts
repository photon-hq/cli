import {
  ApiError,
  ApiVersionError,
  ResponseValidationError,
  TransportError
} from '@photon-ai/api'
import { CLI_NAME } from '../meta.ts'
import {
  apiErrorOptions,
  parseApiProblem,
  safeRequestId,
  transportCode
} from './api-problem.ts'
import {
  CliError,
  type CliErrorOptions,
  type NextStep,
  SIGN_IN_EXIT_CODE
} from './errors.ts'
import { NetworkError } from './network.ts'

/**
 * Where a request's exchange holds something an error must not repeat. True:
 * in what it sends, such as a one-time code, so an error keeps none of the
 * API's wording. 'response': in the successful response only, such as a new
 * key, so a refusal (4xx) keeps the API's reason. A secret: in the request
 * too, such as a password, so a refusal keeps the reason unless it repeats
 * the secret. A server error, which says nothing about the input, and a
 * response the CLI couldn't read keep none.
 */
export type Sensitivity = boolean | 'response' | { readonly secret: string }

const repeatsSecret = ({ body }: ApiError, secret: string): boolean => {
  const { requestId: _requestId, ...problem } =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : { body }
  const quoted = JSON.stringify(secret.toLowerCase()).slice(1, -1)
  return JSON.stringify(problem).toLowerCase().includes(quoted)
}

const keepsNoWording = (error: ApiError, sensitivity: Sensitivity): boolean => {
  if (typeof sensitivity === 'boolean') {
    return sensitivity
  }
  return (
    error.status >= 500 ||
    (sensitivity !== 'response' && repeatsSecret(error, sensitivity.secret))
  )
}

export interface SdkErrorOptions {
  /**
   * A service's per-operation change to the mapped error, such as a message
   * that must name what the CLI already did. It never adds fix text.
   */
  override?: (error: CliError) => CliError
  sensitive?: Sensitivity
  signal?: AbortSignal
}

/**
 * The CLI's error for a successful response that isn't what this version of
 * the CLI reads.
 */
export const apiProtocolError = (options: CliErrorOptions = {}): CliError =>
  new CliError(
    'API_PROTOCOL_ERROR',
    "Photon's response didn't match what this version of the CLI expects.",
    options
  )

const SIGN_IN_STEP: NextStep = {
  description: 'Sign in again',
  person: true,
  run: `${CLI_NAME} login`
}

const diagnosticOptions = (
  error: unknown,
  sensitive: Sensitivity
): { cause?: unknown; debugSafe?: boolean } =>
  sensitive === false ? { cause: error } : { debugSafe: false }

const causeOfType = <Type>(
  error: unknown,
  type: new (...args: never[]) => Type
): Type | undefined => {
  const visited = new Set<unknown>()
  let current = error
  while (
    typeof current === 'object' &&
    current !== null &&
    !visited.has(current)
  ) {
    visited.add(current)
    if (current instanceof type) {
      return current
    }
    current = 'cause' in current ? current.cause : undefined
  }
}

/**
 * The message of the NetworkError behind an error: the host the request went
 * to, or the proxy that couldn't be reached, and after a timeout the time
 * limit.
 */
export const networkErrorMessage = (error: unknown): string | undefined =>
  causeOfType(error, NetworkError)?.message

/**
 * An API problem as the CLI's error: the server's code unchanged, its detail
 * as the message, and its reason, remediation, issues and request ID. The
 * CLI writes no fix of its own for an API error, except signing in again
 * after a 401, which is the CLI's own step.
 */
export const apiProblemError = (
  error: ApiError,
  sensitivity: Sensitivity = false
): CliError => {
  const sensitive = keepsNoWording(error, sensitivity)
  const problem = parseApiProblem(error)
  const { detail, ...options } = apiErrorOptions(error, sensitive)
  const fallback = `Photon's API answered HTTP ${error.status.toString()}.`
  return new CliError(
    problem.code ?? 'API_ERROR',
    sensitive ? fallback : (detail ?? problem.title ?? fallback),
    {
      ...options,
      ...(error.status === 401
        ? { exitCode: SIGN_IN_EXIT_CODE, next: [SIGN_IN_STEP] }
        : {})
    }
  )
}

const sdkCliError = (
  error: unknown,
  sensitive: Sensitivity
): CliError | undefined => {
  if (error instanceof ApiError) {
    return apiProblemError(error, sensitive)
  }
  if (error instanceof ApiVersionError && error.origin.kind === 'http') {
    return apiProblemError(error.origin.error, sensitive !== false)
  }
  if (error instanceof ResponseValidationError) {
    const requestId = safeRequestId(error.requestId)
    return apiProtocolError({
      ...diagnosticOptions(error, sensitive),
      ...(requestId === undefined ? {} : { requestId })
    })
  }
  if (error instanceof TransportError) {
    return new CliError(
      'API_CONNECTION_ERROR',
      networkErrorMessage(error) ?? "Photon's API could not be reached.",
      {
        ...diagnosticOptions(error, sensitive),
        retryable: true,
        transportCode: transportCode(error)
      }
    )
  }
}

const problemBody = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return text
  }
}

/**
 * The SDK's ApiError for a response the CLI read itself, built the way the
 * SDK builds one: the problem's detail as the message, or the status. It maps
 * to the same CLI error as an SDK call's.
 */
export const responseApiError = (
  response: Response,
  text: string,
  operationId?: string
): ApiError => {
  const body = problemBody(text)
  const requestId = response.headers.get('x-request-id')
  return new ApiError(
    typeof body === 'object' &&
      body !== null &&
      'detail' in body &&
      typeof body.detail === 'string'
      ? body.detail
      : `Photon API returned HTTP ${response.status.toString()}`,
    {
      body,
      headers: response.headers,
      ...(operationId === undefined ? {} : { operationId }),
      rawBody: text,
      ...(requestId === null ? {} : { requestId }),
      status: response.status
    }
  )
}

/**
 * The body of a successful response. The SDK types the data of an operation
 * that also declares 304 Not Modified as possibly undefined, but the CLI
 * sends no conditional request, so a response without a body is a protocol
 * error.
 */
export const responseBody = <Body>(body: Body): Exclude<Body, undefined> => {
  if (body === undefined) {
    throw apiProtocolError({ detail: 'The response had no body.' })
  }
  return body as Exclude<Body, undefined>
}

/**
 * The one mapper from SDK errors to the CLI's error. A CLI error found in the
 * cause chain is returned as it is; anything that isn't an SDK error is
 * returned unchanged.
 */
export const normalizeSdkError = (
  error: unknown,
  options: SdkErrorOptions = {}
): unknown => {
  options.signal?.throwIfAborted()
  const cliError = causeOfType(error, CliError)
  if (cliError !== undefined) {
    return cliError
  }
  const mapped = sdkCliError(error, options.sensitive ?? false)
  if (mapped === undefined) {
    return error
  }
  return options.override?.(mapped) ?? mapped
}
