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

  test('requires RFC 3339 timestamps', () => {
    for (const values of [
      { to },
      { from },
      { from: 'yesterday', to },
      { from: '2026-02-29T01:02:03Z', to }
    ]) {
      expect(
        capturedError(() => validateTelemetryLogList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
  })

  test('sends a timestamp finer than a millisecond as it was typed', () => {
    const fine = '2026-08-24T01:02:03.0001Z'
    expect(validateTelemetryLogList({ from: fine, to })).toEqual({
      from: fine,
      to: zuluTo
    })
  })

  test('rejects malformed log IDs', () => {
    const invalidValues = [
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

  test('rejects an empty filter and an infinite number', () => {
    for (const values of [
      { from, severityText: '', to },
      { bodyContains: '', from, to },
      { from, minimumSeverityNumber: Number.POSITIVE_INFINITY, to }
    ]) {
      expect(
        capturedError(() => validateTelemetryLogList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
    for (const values of [
      { from, route: '', to },
      { from, status: '', to },
      { from, httpStatusClass: '', to },
      { from, to, type: '' }
    ]) {
      expect(
        capturedError(() => validateTelemetryTraceList(values))
      ).toMatchObject(ARGUMENT_ERROR)
    }
  })

  test('rejects a malformed request ID and an empty method', () => {
    for (const values of [
      { from, requestId: '', to },
      { from, requestId: 'a/b', to },
      { from, httpMethod: ' ', to }
    ]) {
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
