import type { CliOutput } from '../core/output.ts'
import { table } from '../core/presenter.ts'
import {
  displayDuration,
  displayStatus,
  displayUnixNano,
  humanCell,
  inlineText
} from './telemetry-presenter.ts'
import type {
  TelemetryLog,
  TelemetryTraceSummary
} from './telemetry-service.ts'

export const telemetryLogsTable = (
  output: CliOutput,
  logs: TelemetryLog[]
): string[] =>
  table(
    output,
    ['TIME', 'SEVERITY', 'SERVICE', 'MESSAGE', 'TRACE ID', 'SPAN ID'],
    logs.map((log) => [
      log.timestamp,
      log.severityText || log.severityNumber.toString(),
      humanCell(log.serviceName),
      inlineText(log.body),
      humanCell(log.traceId),
      humanCell(log.spanId)
    ])
  )

export const telemetryTraceListTable = (
  output: CliOutput,
  traces: TelemetryTraceSummary[]
): string[] =>
  table(
    output,
    ['START', 'DURATION', 'STATUS', 'NAME', 'TRACE ID'],
    traces.map(({ rootSpan, traceId }) => [
      displayUnixNano(rootSpan.startTimeUnixNano),
      displayDuration(rootSpan.startTimeUnixNano, rootSpan.endTimeUnixNano),
      displayStatus(rootSpan.status),
      inlineText(rootSpan.name),
      traceId
    ])
  )
