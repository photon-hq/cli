import { describe, expect, test } from 'vitest'
import { formatMoney } from '../src/core/money.ts'

describe('formatMoney', () => {
  test.each([
    [2000, '20.00 USD'],
    ['2000', '20.00 USD'],
    ['1500', '15.00 USD'],
    [5, '0.05 USD'],
    ['0', '0.00 USD'],
    ['0.75', '0.0075 USD'],
    ['123.50', '1.235 USD'],
    ['0100', '1.00 USD'],
    ['1234567', '12345.67 USD'],
    [-250, '-2.50 USD'],
    ['-0.5', '-0.005 USD']
  ])('%s cents read exactly as %s', (cents, shown) => {
    expect(formatMoney(cents, 'USD')).toBe(shown)
  })

  test.each([
    ['2e3', '2e3 cents USD'],
    ['20.00 USD', '20.00 USD cents USD'],
    ['', ' cents USD'],
    [Number.POSITIVE_INFINITY, 'Infinity cents USD']
  ])(
    'an amount that is not a plain decimal, %s, reads as Photon sent it: %s',
    (cents, shown) => {
      expect(formatMoney(cents, 'USD')).toBe(shown)
    }
  )
})
