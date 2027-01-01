import { validateId, validateOpaqueId } from '../core/photon-id.ts'
import {
  invalidInput,
  nonEmpty,
  readTimestamp,
  requiredText
} from '../core/validation.ts'
import type {
  TelemetryLogFilters,
  TelemetryTraceFilters
} from './telemetry-service.ts'

// The values help names. The API decides which ones it filters by, so the CLI
// sends any other value too.
export const TELEMETRY_STATUS_CLASSES = ['1xx', '2xx', '3xx', '4xx', '5xx']
export const TELEMETRY_TRACE_TYPES = ['request', 'delivery']
export const TELEMETRY_SPAN_STATUSES = ['Ok', 'Error', 'Unset']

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

const finite = (value: number, option: string): number => {
  if (!Number.isFinite(value)) {
    throw invalidInput(`${option} must be a number.`)
  }
  return value
}

const FINER_THAN_MILLISECONDS = /\.\d{4}/u

// A timestamp in UTC. One finer than a millisecond is sent as it was typed,
// because rounding it would change the range without a word.
const rangeTimestamp = (
  value: string | undefined,
  option: '--from' | '--to'
): string => {
  if (value === undefined) {
    throw invalidInput(`${option} is required.`)
  }
  const timestamp = readTimestamp(value, option)
  return FINER_THAN_MILLISECONDS.test(timestamp)
    ? timestamp
    : new Date(timestamp).toISOString()
}

const timeRange = (values: {
  from?: string
  to?: string
}): Pick<TelemetryLogFilters, 'from' | 'to'> => ({
  from: rangeTimestamp(values.from, '--from'),
  to: rangeTimestamp(values.to, '--to')
})

export const validateTelemetryLogList = (
  values: TelemetryLogListValues
): TelemetryLogFilters => ({
  ...timeRange(values),
  ...(values.severityText === undefined
    ? {}
    : { severityText: nonEmpty(values.severityText, '--severity-text') }),
  ...(values.minimumSeverityNumber === undefined
    ? {}
    : {
        minimumSeverityNumber: finite(
          values.minimumSeverityNumber,
          '--minimum-severity-number'
        )
      }),
  ...(values.bodyContains === undefined
    ? {}
    : { bodyContains: nonEmpty(values.bodyContains, '--body-contains') }),
  ...(values.traceId === undefined
    ? {}
    : { traceId: validateId('trace', values.traceId, '--trace-id') }),
  ...(values.spanId === undefined
    ? {}
    : { spanId: validateId('span', values.spanId, '--span-id') })
})

export const validateTelemetryRequestId = (value: string): string =>
  validateOpaqueId(value, '--request-id')

export const validateTelemetryTraceList = (
  values: TelemetryTraceListValues
): TelemetryTraceFilters => {
  const { httpStatusClass, status, type } = values
  return {
    ...timeRange(values),
    ...(values.requestId === undefined
      ? {}
      : { requestId: validateTelemetryRequestId(values.requestId) }),
    ...(values.route === undefined
      ? {}
      : { route: nonEmpty(values.route, '--route') }),
    ...(values.httpMethod === undefined
      ? {}
      : {
          httpMethod: requiredText(
            values.httpMethod,
            '--http-method'
          ).toUpperCase()
        }),
    ...(values.httpStatusCode === undefined
      ? {}
      : {
          httpStatusCode: finite(values.httpStatusCode, '--http-status-code')
        }),
    ...(httpStatusClass === undefined
      ? {}
      : { httpStatusClass: nonEmpty(httpStatusClass, '--http-status-class') }),
    ...(status === undefined ? {} : { status: nonEmpty(status, '--status') }),
    ...(values.minimumDurationMs === undefined
      ? {}
      : {
          minimumDurationMs: finite(
            values.minimumDurationMs,
            '--minimum-duration-ms'
          )
        }),
    ...(type === undefined ? {} : { type: nonEmpty(type, '--type') })
  } as TelemetryTraceFilters
}

export const validateTelemetryTraceId = (value: string | undefined): string => {
  if (value === undefined) {
    throw invalidInput('Trace ID is required.')
  }
  return validateId('trace', value, 'Trace ID')
}
