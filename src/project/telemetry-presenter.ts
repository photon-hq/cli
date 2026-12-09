import type { CliOutput } from '../core/output.ts'
import { detail, inertLine, table } from '../core/presenter.ts'
import type { TelemetryTrace } from './telemetry-service.ts'

type TelemetrySpan =
  TelemetryTrace['resourceSpans'][number]['scopeSpans'][number]['spans'][number]

interface FlattenedTelemetrySpan {
  resourceAttributes: readonly unknown[]
  scopeName?: string
  span: TelemetrySpan
}

const MAXIMUM_HUMAN_CELL_LENGTH = 120
const NANOS_PER_MILLISECOND = 1_000_000n
const MAXIMUM_DATE_MILLISECONDS = 8_640_000_000_000_000n
const NON_DIGIT_PATTERN = /\D/u
const TRAILING_ZERO_PATTERN = /0+$/u

export const inlineText = (
  value: string,
  maximumLength = MAXIMUM_HUMAN_CELL_LENGTH
): string => {
  const line = inertLine(value, maximumLength)
  return line.length === 0 ? '—' : line
}

const recordValue = (value: unknown, key: string): unknown | undefined =>
  typeof value === 'object' && value !== null && key in value
    ? value[key as keyof typeof value]
    : undefined

export const displayOtlpValue = (value: unknown): string => {
  const stringValue = recordValue(value, 'stringValue')
  if (typeof stringValue === 'string') {
    return inlineText(stringValue)
  }

  const boolValue = recordValue(value, 'boolValue')
  if (typeof boolValue === 'boolean') {
    return String(boolValue)
  }

  const intValue = recordValue(value, 'intValue')
  if (typeof intValue === 'string') {
    return intValue
  }

  const doubleValue = recordValue(value, 'doubleValue')
  if (typeof doubleValue === 'number' || typeof doubleValue === 'string') {
    return String(doubleValue)
  }

  const bytesValue = recordValue(value, 'bytesValue')
  if (typeof bytesValue === 'string') {
    return inlineText(bytesValue)
  }

  const arrayValues = recordValue(recordValue(value, 'arrayValue'), 'values')
  if (Array.isArray(arrayValues)) {
    return inlineText(
      `[${arrayValues.map((item) => displayOtlpValue(item)).join(', ')}]`
    )
  }

  const keyValues = recordValue(recordValue(value, 'kvlistValue'), 'values')
  if (Array.isArray(keyValues)) {
    const entries: string[] = []
    for (const entry of keyValues) {
      const key = recordValue(entry, 'key')
      if (typeof key !== 'string') {
        continue
      }
      entries.push(`${key}=${displayOtlpValue(recordValue(entry, 'value'))}`)
    }
    return inlineText(`{${entries.join(', ')}}`)
  }

  return '—'
}

const otlpAttribute = (
  attributes: readonly unknown[] | undefined,
  key: string
): string | undefined => {
  if (attributes === undefined) {
    return
  }
  for (const attribute of attributes) {
    if (recordValue(attribute, 'key') !== key) {
      continue
    }
    const displayed = displayOtlpValue(recordValue(attribute, 'value'))
    return displayed === '—' ? undefined : displayed
  }
}

const parseUnixNano = (value: string): bigint | undefined => {
  if (value.length === 0 || NON_DIGIT_PATTERN.test(value)) {
    return
  }
  try {
    return BigInt(value)
  } catch {
    // Invalid values are rendered as their bounded source text.
  }
}

export const displayUnixNano = (value: string): string => {
  const nanoseconds = parseUnixNano(value)
  if (nanoseconds === undefined) {
    return inlineText(value)
  }
  const milliseconds = nanoseconds / NANOS_PER_MILLISECOND
  if (milliseconds > MAXIMUM_DATE_MILLISECONDS) {
    return value
  }
  try {
    return new Date(Number(milliseconds)).toISOString()
  } catch {
    return value
  }
}

export const displayDuration = (
  startTimeUnixNano: string,
  endTimeUnixNano: string
): string => {
  const start = parseUnixNano(startTimeUnixNano)
  const end = parseUnixNano(endTimeUnixNano)
  if (start === undefined || end === undefined || end < start) {
    return '—'
  }
  const duration = end - start
  const milliseconds = duration / NANOS_PER_MILLISECOND
  const fractional = (duration % NANOS_PER_MILLISECOND)
    .toString()
    .padStart(6, '0')
    .replace(TRAILING_ZERO_PATTERN, '')
  return fractional.length === 0
    ? `${milliseconds.toString()} ms`
    : `${milliseconds.toString()}.${fractional} ms`
}

export const displayStatus = (
  status: { code: number; message?: string | undefined } | undefined
): string => {
  if (status === undefined) {
    return 'unset'
  }
  let label: string
  switch (status.code) {
    case 0:
      label = 'unset'
      break
    case 1:
      label = 'ok'
      break
    case 2:
      label = 'error'
      break
    default:
      label = `code ${status.code.toString()}`
  }
  return status.message === undefined || status.message.length === 0
    ? label
    : `${label}: ${inlineText(status.message, 64)}`
}

export const humanCell = (value: unknown): string => {
  if (value === null || value === undefined || value === '') {
    return '—'
  }
  if (typeof value === 'string') {
    return inlineText(value)
  }
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value)
  }
  try {
    return inlineText(JSON.stringify(value))
  } catch {
    return '—'
  }
}

export const flattenTelemetrySpans = (
  trace: TelemetryTrace
): FlattenedTelemetrySpan[] => {
  const flattened: FlattenedTelemetrySpan[] = []
  for (const resourceSpans of trace.resourceSpans) {
    const resourceAttributes = resourceSpans.resource?.attributes ?? []
    for (const scopeSpans of resourceSpans.scopeSpans) {
      for (const span of scopeSpans.spans) {
        flattened.push({
          resourceAttributes,
          ...(scopeSpans.scope?.name === undefined
            ? {}
            : { scopeName: scopeSpans.scope.name }),
          span
        })
      }
    }
  }
  return flattened
}

const traceBounds = (
  spans: FlattenedTelemetrySpan[]
): { end: bigint | undefined; start: bigint | undefined } => {
  let start: bigint | undefined
  let end: bigint | undefined
  for (const { span } of spans) {
    const spanStart = parseUnixNano(span.startTimeUnixNano)
    const spanEnd = parseUnixNano(span.endTimeUnixNano)
    if (spanStart !== undefined && (start === undefined || spanStart < start)) {
      start = spanStart
    }
    if (spanEnd !== undefined && (end === undefined || spanEnd > end)) {
      end = spanEnd
    }
  }
  return { end, start }
}

export const telemetryTraceDetails = (
  output: CliOutput,
  trace: TelemetryTrace
): string[] => {
  const spans = flattenTelemetrySpans(trace)
  const { end, start } = traceBounds(spans)
  const traceId = spans[0]?.span.traceId
  const started =
    start === undefined ? undefined : displayUnixNano(String(start))
  const duration =
    start === undefined || end === undefined
      ? undefined
      : displayDuration(String(start), String(end))

  return [
    ...detail(output, 'Telemetry trace', [
      { label: 'Trace ID', value: traceId },
      { label: 'Spans', value: spans.length },
      { label: 'Started', value: started },
      { label: 'Duration', value: duration }
    ]),
    '',
    ...table(
      output,
      [
        'START',
        'DURATION',
        'STATUS',
        'SERVICE',
        'SCOPE',
        'NAME',
        'SPAN ID',
        'PARENT SPAN'
      ],
      spans.map(({ resourceAttributes, scopeName, span }) => [
        displayUnixNano(span.startTimeUnixNano),
        displayDuration(span.startTimeUnixNano, span.endTimeUnixNano),
        displayStatus(span.status),
        otlpAttribute(resourceAttributes, 'service.name') ?? '—',
        humanCell(scopeName),
        inlineText(span.name),
        span.spanId,
        humanCell(span.parentSpanId)
      ]),
      'No spans found in this trace.'
    )
  ]
}
