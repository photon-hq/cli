import { describe, expect, test } from 'vitest'
import type {
  GetDeveloperTraceOutput,
  ListDeveloperOtelLogsOutput,
  ListDeveloperTracesOutput,
  QueryDeveloperOtelOutput
} from '#sdk-operations'
import { CliOutput } from '../src/core/output.ts'
import { sqlQueryLines } from '../src/project/sql-query.ts'
import {
  telemetryLogsTable,
  telemetryTraceListTable
} from '../src/project/telemetry-list-presenter.ts'
import {
  displayDuration,
  displayOtlpValue,
  displayUnixNano,
  flattenTelemetrySpans,
  telemetryTraceDetails
} from '../src/project/telemetry-presenter.ts'
import type { Declared } from './golden/support.ts'

const output = new CliOutput({ color: false, json: false })
const traceId = '0123456789abcdef0123456789abcdef'
const rootSpanId = '0123456789abcdef'
const childSpanId = 'fedcba9876543210'
const timestamp = '2026-08-24T01:02:03.004Z'
const startNano = BigInt(Date.parse(timestamp)) * 1_000_000n
const JOINER_CELL_PATTERN = /^a(?:\\u\{200d\})+…$/u

type TelemetrySpan = Declared<
  NonNullable<GetDeveloperTraceOutput>['resourceSpans'][number]['scopeSpans'][number]['spans'][number]
>

const span = (overrides: Partial<TelemetrySpan> = {}) =>
  ({
    attributes: [],
    endTimeUnixNano: String(startNano + 12_345_678n),
    events: [],
    kind: 2,
    links: [],
    name: 'GET /v1/calls',
    spanId: rootSpanId,
    startTimeUnixNano: String(startNano),
    status: { code: 1 },
    traceId,
    ...overrides
  }) satisfies TelemetrySpan

const trace = () =>
  ({
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: 'service.name', value: { stringValue: 'calls-api' } }
          ]
        },
        scopeSpans: [
          {
            scope: { attributes: [], name: 'router', version: '1.0.0' },
            spans: [
              span(),
              span({
                endTimeUnixNano: String(startNano + 8_000_000n),
                name: 'database query\nSELECT calls',
                parentSpanId: rootSpanId,
                spanId: childSpanId,
                startTimeUnixNano: String(startNano + 2_000_000n),
                status: { code: 2, message: 'database timeout' }
              })
            ]
          }
        ]
      }
    ]
  }) satisfies Declared<GetDeveloperTraceOutput>

describe('telemetry presenters', () => {
  test('reads all OTLP AnyValue variants used by attributes', () => {
    expect(displayOtlpValue({ stringValue: 'calls-api' })).toBe('calls-api')
    expect(displayOtlpValue({ boolValue: true })).toBe('true')
    expect(displayOtlpValue({ intValue: '42' })).toBe('42')
    expect(displayOtlpValue({ doubleValue: 'Infinity' })).toBe('Infinity')
    expect(
      displayOtlpValue({
        arrayValue: {
          values: [{ stringValue: 'calls' }, { intValue: '2' }]
        }
      })
    ).toBe('[calls, 2]')
    expect(
      displayOtlpValue({
        kvlistValue: {
          values: [{ key: 'region', value: { stringValue: 'us-east-1' } }]
        }
      })
    ).toBe('{region=us-east-1}')
    expect(displayOtlpValue({})).toBe('—')
  })

  test('writes control characters out and cuts a cell after it is written out', () => {
    expect(displayOtlpValue({ stringValue: 'calls\u001b[31mapi' })).toBe(
      'calls^[[31mapi'
    )
    const cell = displayOtlpValue({ stringValue: `a${'\u200d'.repeat(120)}` })
    expect(cell.length).toBeLessThanOrEqual(120)
    expect(cell).toMatch(JOINER_CELL_PATTERN)
  })

  test('formats OTLP nanosecond timestamps and durations without precision loss', () => {
    expect(displayUnixNano(String(startNano))).toBe(timestamp)
    expect(
      displayDuration(String(startNano), String(startNano + 12_345_678n))
    ).toBe('12.345678 ms')
    expect(displayDuration('20', '10')).toBe('—')
  })

  test('renders bounded single-line log rows and no lines for no logs', () => {
    const log = {
      attributes: [],
      body: `request failed\n${'x'.repeat(150)}`,
      eventName: '',
      resource: { attributes: [] },
      scope: { attributes: [], name: 'logger' },
      serviceName: 'calls-api',
      severityNumber: 17,
      severityText: 'ERROR',
      spanId: childSpanId,
      timestamp,
      traceFlags: 1,
      traceId
    } satisfies Declared<
      NonNullable<ListDeveloperOtelLogsOutput>['logs'][number]
    >

    const rendered = telemetryLogsTable(output, [log]).join('\n')
    expect(rendered).toContain('TIME')
    expect(rendered).toContain('ERROR')
    expect(rendered).toContain('request failed x')
    expect(rendered).not.toContain('request failed\n')
    expect(rendered).toContain('…')
    expect(telemetryLogsTable(output, [])).toEqual([])
  })

  test('renders trace summaries and every nested OTLP Span', () => {
    const rootSpan = span()
    const summary = {
      rootSpan,
      traceId
    } satisfies Declared<
      NonNullable<ListDeveloperTracesOutput>['traces'][number]
    >
    const list = telemetryTraceListTable(output, [summary]).join('\n')
    expect(list).toContain(timestamp)
    expect(list).toContain('12.345678 ms')
    expect(list).toContain('GET /v1/calls')

    const completeTrace = trace()
    expect(flattenTelemetrySpans(completeTrace)).toHaveLength(2)
    const details = telemetryTraceDetails(output, completeTrace).join('\n')
    expect(details).toContain('Telemetry trace')
    expect(details).toContain('calls-api')
    expect(details).toContain('router')
    expect(details).toContain(rootSpanId)
    expect(details).toContain(childSpanId)
    expect(details).toContain('database query SELECT calls')
    expect(details).toContain('error: database timeout')
  })

  test('keeps SQL column and positional row order', () => {
    const rendered = sqlQueryLines(output, {
      columns: [
        { name: 'trace_id', type: 'String' },
        { name: 'metadata', type: 'JSON' },
        { name: 'failed', type: 'Bool' }
      ],
      rows: [[traceId, { attempts: 2 }, false]],
      statistics: { bytesRead: 128, elapsedSeconds: 0.01, rowsRead: 1 }
    } satisfies Declared<QueryDeveloperOtelOutput>).join('\n')

    expect(rendered.indexOf('trace_id')).toBeLessThan(
      rendered.indexOf('metadata')
    )
    expect(rendered.indexOf('metadata')).toBeLessThan(
      rendered.indexOf('failed')
    )
    expect(rendered).toContain('{"attempts":2}')
    expect(rendered).toContain('false')
    expect(
      sqlQueryLines(output, {
        columns: [],
        rows: [],
        statistics: { bytesRead: 0, elapsedSeconds: 0, rowsRead: 0 }
      } satisfies Declared<QueryDeveloperOtelOutput>)
    ).toEqual(['No rows.', 'Read 0 rows (0 bytes) in 0 seconds.'])
  })
})
