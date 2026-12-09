import { describe, expect, test } from 'vitest'
import {
  validateTelemetryLogList,
  validateTelemetryTraceId,
  validateTelemetryTraceList
} from '../src/project/telemetry-validation.ts'

const from = '2026-08-24T01:02:03.004Z'
const to = '2026-08-24T10:03:04.005+08:00'
const zuluTo = '2026-08-24T02:03:04.005Z'
const traceId = '0123456789abcdef0123456789abcdef'
const spanId = '0123456789abcdef'
const ARGUMENT_ERROR = { code: 'ARGUMENT_VALIDATION', exitCode: 2 } as const

const capturedError = (action: () => unknown): unknown => {
  try {
    action()
  } catch (error) {
    return error
  }
}

describe('telemetry CLI validation', () => {
  test('normalizes valid log timestamps and maps log filters', () => {
    expect(
      validateTelemetryLogList({
        bodyContains: 'request failed',
        from,
        minimumSeverityNumber: 9,
        severityText: 'WARN',
        spanId,
        to,
        traceId
      })
    ).toEqual({
      bodyContains: 'request failed',
      from,
      minimumSeverityNumber: 9,
      severityText: 'WARN',
      spanId,
      to: zuluTo,
      traceId
    })
  })

  test('requires ordered RFC 3339 timestamps with at most three fractions', () => {
    for (const values of [
      { to },
      { from },
      { from: '2026-08-24T01:02:03.0001Z', to },
      { from: '2026-02-29T01:02:03Z', to },
      { from: to, to: from },
      { from, to: from }
    ]) {
      expect(
        capturedError(() => validateTelemetryLogList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
  })

  test('rejects log IDs, text, and severity outside API bounds', () => {
    const invalidValues = [
      { from, severityText: '', to },
      { bodyContains: 'x'.repeat(1025), from, to },
      { from, minimumSeverityNumber: 0, to },
      { from, minimumSeverityNumber: 24.5, to },
      { from, to, traceId: traceId.toUpperCase() },
      { from, spanId: `${spanId}0`, to }
    ]
    for (const values of invalidValues) {
      expect(
        capturedError(() => validateTelemetryLogList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
  })

  test('normalizes and maps valid trace filters', () => {
    expect(
      validateTelemetryTraceList({
        from,
        httpMethod: ' get ',
        httpStatusClass: '5xx',
        httpStatusCode: 502,
        minimumDurationMs: 250,
        requestId: 'request_checkout_123',
        route: '/v1/checkout',
        status: 'Error',
        to,
        type: 'delivery'
      })
    ).toEqual({
      from,
      httpMethod: 'GET',
      httpStatusClass: '5xx',
      httpStatusCode: 502,
      minimumDurationMs: 250,
      requestId: 'request_checkout_123',
      route: '/v1/checkout',
      status: 'Error',
      to: zuluTo,
      type: 'delivery'
    })
  })

  test('rejects trace filters outside API bounds', () => {
    const invalidValues = [
      { from, httpMethod: 'GET/POST', to },
      { from, httpMethod: 'ß', to },
      { from, minimumDurationMs: -1, to },
      { from, minimumDurationMs: 18_446_744_073_710, to },
      { from, requestId: '', to },
      { from, requestId: 'x'.repeat(129), to },
      { from, route: '', to },
      { from, httpStatusClass: '6xx', to },
      { from, httpStatusCode: 99, to },
      { from, httpStatusCode: 600, to },
      { from, status: '', to },
      { from, status: 'ok', to },
      { from, status: 'Succeeded', to },
      { from, to, type: '' },
      { from, to, type: 'REQUEST' },
      { from, to, type: 'other' }
    ]
    for (const values of invalidValues) {
      expect(
        capturedError(() => validateTelemetryTraceList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
  })

  test('requires canonical lowercase Trace IDs', () => {
    expect(validateTelemetryTraceId(traceId)).toBe(traceId)
    expect(
      capturedError(() => validateTelemetryTraceId(undefined))
    ).toMatchObject(ARGUMENT_ERROR)
    expect(
      capturedError(() => validateTelemetryTraceId(traceId.toUpperCase()))
    ).toMatchObject(ARGUMENT_ERROR)
  })
})
