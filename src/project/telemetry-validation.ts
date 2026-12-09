import { z } from 'zod'
import { argumentValidationError } from '../core/errors.ts'
import { ID_FORMATS, validateOpaqueId } from '../core/photon-id.ts'
import type {
  TelemetryLogFilters,
  TelemetryTraceFilters
} from './telemetry-service.ts'

const MAXIMUM_REQUEST_ID_LENGTH = 128
const MAXIMUM_ROUTE_LENGTH = 512
const MINIMUM_HTTP_STATUS_CODE = 100
const MAXIMUM_HTTP_STATUS_CODE = 599
const MINIMUM_TRACE_DURATION_MILLISECONDS = 0
const MAXIMUM_TRACE_DURATION_MILLISECONDS = 18_446_744_073_709

export const TELEMETRY_STATUS_CLASSES = [
  '1xx',
  '2xx',
  '3xx',
  '4xx',
  '5xx'
] as const satisfies readonly NonNullable<
  TelemetryTraceFilters['httpStatusClass']
>[]

export const TELEMETRY_TRACE_TYPES = ['request', 'delivery'] as const
type TelemetryTraceType = (typeof TELEMETRY_TRACE_TYPES)[number]

export const TELEMETRY_SPAN_STATUSES = ['Ok', 'Error', 'Unset'] as const
type TelemetrySpanStatus = (typeof TELEMETRY_SPAN_STATUSES)[number]

interface TelemetryLogListValues {
  bodyContains?: string
  from?: string
  minimumSeverityNumber?: number
  severityText?: string
  spanId?: string
  to?: string
  traceId?: string
}

interface TelemetryTraceListValues {
  from?: string
  httpMethod?: string
  httpStatusClass?: string
  httpStatusCode?: number
  minimumDurationMs?: number
  requestId?: string
  route?: string
  status?: string
  to?: string
  type?: string
}

const RFC3339_MILLISECOND_PATTERN =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
const HTTP_METHOD_PATTERN = /^[A-Za-z]{1,32}$/u
const TRACE_ID_PATTERN = ID_FORMATS.trace.pattern
const SPAN_ID_PATTERN = ID_FORMATS.span.pattern

const rfc3339MillisecondSchema = z.iso
  .datetime({ offset: true })
  .regex(RFC3339_MILLISECOND_PATTERN)

const invalid = (detail: string) => argumentValidationError(detail)

const normalizeTimestamp = (value: string): string =>
  new Date(value).toISOString()

const requiredTimestamp = (
  value: string | undefined,
  option: '--from' | '--to'
): string => {
  if (value === undefined) {
    throw invalid(`${option} is required.`)
  }
  if (!rfc3339MillisecondSchema.safeParse(value).success) {
    throw invalid(
      `${option} must be an RFC 3339 timestamp with at most millisecond precision.`
    )
  }
  return normalizeTimestamp(value)
}

const validateTimeRange = (
  fromValue: string | undefined,
  toValue: string | undefined
): Pick<TelemetryLogFilters, 'from' | 'to'> => {
  const from = requiredTimestamp(fromValue, '--from')
  const to = requiredTimestamp(toValue, '--to')
  if (Date.parse(from) >= Date.parse(to)) {
    throw invalid('--from must be earlier than --to.')
  }
  return { from, to }
}

const integerInRange = (
  value: number,
  label: string,
  minimum: number,
  maximum: number
): number => {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw invalid(
      `${label} must be an integer from ${minimum.toString()} to ${maximum.toString()}.`
    )
  }
  return value
}

const optionalBoundedString = (
  value: string | undefined,
  label: string,
  maximumLength: number
): string | undefined => {
  if (value === undefined) {
    return
  }
  if (value.length === 0 || value.length > maximumLength) {
    throw invalid(
      `${label} must contain 1–${maximumLength.toString()} characters.`
    )
  }
  return value
}

const optionalIdentifier = (
  value: string | undefined,
  label: string,
  pattern: RegExp,
  length: number
): string | undefined => {
  if (value === undefined) {
    return
  }
  if (!pattern.test(value)) {
    throw invalid(
      `${label} must contain ${length.toString()} lowercase hexadecimal characters.`
    )
  }
  return value
}

export const validateTelemetryLogList = (
  values: TelemetryLogListValues
): TelemetryLogFilters => {
  const severityText = optionalBoundedString(
    values.severityText,
    '--severity-text',
    64
  )
  const bodyContains = optionalBoundedString(
    values.bodyContains,
    '--body-contains',
    1024
  )
  const traceId = optionalIdentifier(
    values.traceId,
    '--trace-id',
    TRACE_ID_PATTERN,
    32
  )
  const spanId = optionalIdentifier(
    values.spanId,
    '--span-id',
    SPAN_ID_PATTERN,
    16
  )
  const minimumSeverityNumber =
    values.minimumSeverityNumber === undefined
      ? undefined
      : integerInRange(
          values.minimumSeverityNumber,
          '--minimum-severity-number',
          1,
          24
        )

  return {
    ...validateTimeRange(values.from, values.to),
    ...(severityText === undefined ? {} : { severityText }),
    ...(minimumSeverityNumber === undefined ? {} : { minimumSeverityNumber }),
    ...(bodyContains === undefined ? {} : { bodyContains }),
    ...(traceId === undefined ? {} : { traceId }),
    ...(spanId === undefined ? {} : { spanId })
  }
}

const validateHttpStatusClass = (
  value: string | undefined
): TelemetryTraceFilters['httpStatusClass'] => {
  if (value === undefined) {
    return
  }
  const httpStatusClass = TELEMETRY_STATUS_CLASSES.find(
    (candidate) => candidate === value
  )
  if (httpStatusClass === undefined) {
    throw invalid(
      '--http-status-class must be one of 1xx, 2xx, 3xx, 4xx, or 5xx.'
    )
  }
  return httpStatusClass
}

const validateSpanStatus = (
  value: string | undefined
): TelemetrySpanStatus | undefined => {
  if (value === undefined) {
    return
  }
  const status = TELEMETRY_SPAN_STATUSES.find(
    (candidate) => candidate === value
  )
  if (status === undefined) {
    throw invalid('--status must be one of Ok, Error, or Unset.')
  }
  return status
}

const validateHttpMethod = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return
  }
  const method = value.trim()
  if (!HTTP_METHOD_PATTERN.test(method)) {
    throw invalid(
      '--http-method must contain 1–32 ASCII letters, for example GET or POST.'
    )
  }
  return method.toUpperCase()
}

const validateTraceType = (
  value: string | undefined
): TelemetryTraceType | undefined => {
  if (value === undefined) {
    return
  }
  const traceType = TELEMETRY_TRACE_TYPES.find(
    (candidate) => candidate === value
  )
  if (traceType === undefined) {
    throw invalid('--type must be either request or delivery.')
  }
  return traceType
}

export const validateTelemetryRequestId = (value: string): string =>
  validateOpaqueId(value, '--request-id', MAXIMUM_REQUEST_ID_LENGTH)

export const validateTelemetryTraceList = (
  values: TelemetryTraceListValues
): TelemetryTraceFilters => {
  const requestId =
    values.requestId === undefined
      ? undefined
      : validateTelemetryRequestId(values.requestId)
  const route = optionalBoundedString(
    values.route,
    '--route',
    MAXIMUM_ROUTE_LENGTH
  )
  const httpMethod = validateHttpMethod(values.httpMethod)
  const type = validateTraceType(values.type)
  const status = validateSpanStatus(values.status)
  const httpStatusClass = validateHttpStatusClass(values.httpStatusClass)
  const httpStatusCode =
    values.httpStatusCode === undefined
      ? undefined
      : integerInRange(
          values.httpStatusCode,
          '--http-status-code',
          MINIMUM_HTTP_STATUS_CODE,
          MAXIMUM_HTTP_STATUS_CODE
        )
  const minimumDurationMs =
    values.minimumDurationMs === undefined
      ? undefined
      : integerInRange(
          values.minimumDurationMs,
          '--minimum-duration-ms',
          MINIMUM_TRACE_DURATION_MILLISECONDS,
          MAXIMUM_TRACE_DURATION_MILLISECONDS
        )

  return {
    ...validateTimeRange(values.from, values.to),
    ...(requestId === undefined ? {} : { requestId }),
    ...(route === undefined ? {} : { route }),
    ...(httpMethod === undefined ? {} : { httpMethod }),
    ...(httpStatusCode === undefined ? {} : { httpStatusCode }),
    ...(httpStatusClass === undefined ? {} : { httpStatusClass }),
    ...(status === undefined ? {} : { status }),
    ...(minimumDurationMs === undefined ? {} : { minimumDurationMs }),
    ...(type === undefined ? {} : { type })
  }
}

export const validateTelemetryTraceId = (value: string | undefined): string => {
  const traceId = optionalIdentifier(value, 'Trace ID', TRACE_ID_PATTERN, 32)
  if (traceId === undefined) {
    throw invalid('Trace ID is required.')
  }
  return traceId
}
