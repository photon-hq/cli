import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../core/photon-id.ts'
import {
  TELEMETRY_SPAN_STATUSES,
  TELEMETRY_STATUS_CLASSES,
  TELEMETRY_TRACE_TYPES,
  validateTelemetryRequestId
} from '../../../project/telemetry-validation.ts'
import { sqlParamArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { runs, skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'
import { paginationArgs } from '../args.ts'

type TelemetryParams = PhotonCommandParams
type TelemetryLogParams = PhotonCommandParams
type TelemetryTraceParams = PhotonCommandParams

const timeRangeArgs = {
  from: {
    description:
      'RFC 3339 range start (millisecond precision); must be earlier than --to',
    required: true,
    type: 'string'
  },
  to: {
    description: 'RFC 3339 range end (millisecond precision)',
    required: true,
    type: 'string'
  }
} as const

const logListArgs = {
  bodyContains: {
    description: 'Only include LogRecords whose body contains this text',
    toKebab: true,
    type: 'string'
  },
  ...timeRangeArgs,
  ...paginationArgs,
  minimumSeverityNumber: {
    description: 'Minimum OTLP severity number, such as 17 for errors',
    toKebab: true,
    type: 'number'
  },
  severityText: {
    description: 'Only include this OTLP severity text',
    toKebab: true,
    type: 'string'
  },
  spanId: {
    description: 'Only include this 16-character lowercase hex Span ID',
    parse: idArgument('span', '--span-id'),
    toKebab: true,
    type: 'string'
  },
  traceId: {
    description: 'Only include this 32-character lowercase hex Trace ID',
    parse: idArgument('trace', '--trace-id'),
    toKebab: true,
    type: 'string'
  }
} as const

const traceListArgs = {
  ...timeRangeArgs,
  ...paginationArgs,
  httpMethod: {
    description: 'Only include this HTTP method, for example GET',
    toKebab: true,
    type: 'string'
  },
  httpStatusClass: {
    description: `Only include this HTTP status class, such as ${TELEMETRY_STATUS_CLASSES.join(', ')}`,
    toKebab: true,
    type: 'string'
  },
  httpStatusCode: {
    description: 'Only include this HTTP status code, such as 404',
    toKebab: true,
    type: 'number'
  },
  minimumDurationMs: {
    description: 'Minimum duration of the matched Span in milliseconds',
    toKebab: true,
    type: 'number'
  },
  requestId: {
    description: 'Only include traces for this request ID',
    parse: validateTelemetryRequestId,
    toKebab: true,
    type: 'string'
  },
  route: {
    description: 'Only include this route template, for example /v1/projects',
    type: 'string'
  },
  status: {
    description: `Only include this Span status, such as ${TELEMETRY_SPAN_STATUSES.join(', ')}; a successful request stays Unset`,
    type: 'string'
  },
  type: {
    description: `Only include traces of this type, such as ${TELEMETRY_TRACE_TYPES.join(', ')}`,
    type: 'string'
  }
} as const

const traceViewArgs = {
  'trace-id': {
    description: '32-character lowercase hexadecimal Trace ID',
    parse: idArgument('trace', 'Trace ID'),
    type: 'positional'
  }
} as const

const queryArgs = {
  param: sqlParamArg,
  sql: {
    description:
      'Read-only SQL over otel_logs, otel_traces or the hourly rollup views otel_request_hours, otel_delivery_duration_hours and otel_delivery_count_hours. project telemetry schema lists their columns',
    required: true,
    type: 'string'
  }
} as const

export type TelemetryLogListParams = PhotonCommandParams<typeof logListArgs>
export type TelemetryTraceListParams = PhotonCommandParams<typeof traceListArgs>
export type TelemetryTraceViewParams = PhotonCommandParams<typeof traceViewArgs>
export type TelemetryQueryParams = PhotonCommandParams<typeof queryArgs>

const logListDefinition = defineWithTypes<TelemetryLogListParams>()({
  args: logListArgs,
  description: 'List Developer OpenTelemetry LogRecords',
  name: 'list',
  toKebab: true
})

const traceListDefinition = defineWithTypes<TelemetryTraceListParams>()({
  args: traceListArgs,
  description: 'List Developer OpenTelemetry trace summaries',
  name: 'list',
  toKebab: true
})

const traceViewDefinition = defineWithTypes<TelemetryTraceViewParams>()({
  args: traceViewArgs,
  description: 'View one complete OTLP trace',
  name: 'view'
})

const queryDefinition = defineWithTypes<TelemetryQueryParams>()({
  args: queryArgs,
  description: "Run read-only SQL over the project's Developer telemetry",
  name: 'query'
})

const logCommand = defineWithTypes<TelemetryLogParams>()({
  description: 'Query Developer OpenTelemetry logs',
  name: 'log',
  subCommands: {
    list: tested(
      runs,
      beta(
        lazyWithTypes<TelemetryLogListParams>()(
          async () => (await import('./run.ts')).runLogList,
          logListDefinition
        )
      )
    )
  }
})

const traceCommand = defineWithTypes<TelemetryTraceParams>()({
  description: 'Query Developer OpenTelemetry traces',
  name: 'trace',
  subCommands: {
    list: tested(
      runs,
      beta(
        lazyWithTypes<TelemetryTraceListParams>()(
          async () => (await import('./run.ts')).runTraceList,
          traceListDefinition
        )
      )
    ),
    view: tested(
      skip("needs the ID of a trace in the test project's telemetry"),
      beta(
        lazyWithTypes<TelemetryTraceViewParams>()(
          async () => (await import('./run.ts')).runTraceView,
          traceViewDefinition
        )
      )
    )
  }
})

// schema is generated from the API contract and joins this group.
export const telemetryCommand = defineWithTypes<TelemetryParams>()({
  description: 'Query project Developer telemetry',
  name: 'telemetry',
  subCommands: {
    log: logCommand,
    query: tested(
      runs,
      beta(
        lazyWithTypes<TelemetryQueryParams>()(
          async () => (await import('./run.ts')).runQuery,
          queryDefinition
        )
      )
    ),
    trace: traceCommand
  },
  toKebab: true
})
