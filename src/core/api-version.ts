import { z } from 'zod'
import { SDK_API_VERSION } from '#sdk-version'
import { type CliError, copyCliError, joinSentences } from './errors.ts'
import { redactDiagnosticText } from './http-debug.ts'

export interface ApiVersion {
  readonly date: string
  readonly source: 'default' | 'flag' | 'env' | 'header'
}

export const apiDate = z.iso.date()
export const BUILD_API_VERSION = {
  date: SDK_API_VERSION,
  source: 'default'
} as const

export const isApiVersionProblem = (
  status: number | undefined,
  code: string | undefined
): boolean =>
  (status === 400 && code === 'INVALID_API_VERSION') ||
  (status === 410 && code === 'RETIRED_API_VERSION')

export const resolveApiVersion = (
  env: NodeJS.ProcessEnv,
  flag?: string
): ApiVersion => {
  if (flag !== undefined) {
    return { date: flag, source: 'flag' }
  }
  const date = env.PHOTON_API_VERSION?.trim()
  return date ? { date, source: 'env' } : BUILD_API_VERSION
}

export const describeApiVersion = ({ date, source }: ApiVersion): string =>
  `${redactDiagnosticText(date)} (${source})`

export const apiHeaderName = (name: string): string =>
  name.toLowerCase() === 'photon-version' ? 'Photon-Version' : name

export const apiVersionError = (
  error: CliError,
  version: ApiVersion
): CliError => {
  if (!isApiVersionProblem(error.httpStatus, error.code)) {
    return error
  }
  const requested: ApiVersion =
    error.apiVersionHeader === undefined
      ? version
      : { date: error.apiVersionHeader, source: 'header' }
  const supported = error.problem?.supportedVersions
  const dates = Array.isArray(supported)
    ? supported.filter((value) => typeof value === 'string')
    : []
  const message = joinSentences(
    error.message,
    `Requested API version: ${describeApiVersion(requested)}.`
  )
  const advice = {
    default: 'Upgrade the CLI to use a supported API version.',
    env: 'Choose a supported date for PHOTON_API_VERSION or unset it to use the CLI default.',
    flag: 'Choose a supported date for --photon-version.',
    header: 'Choose a supported date for -H Photon-Version.'
  }
  return copyCliError(
    error,
    { next: [{ description: advice[requested.source] }, ...error.next] },
    dates.length === 0
      ? message
      : `${message} Supported versions: ${dates.join(', ')}.`
  )
}
