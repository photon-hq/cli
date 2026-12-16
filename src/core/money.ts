const CENT_DIGITS = 2
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/u
const LEADING_ZEROS = /^0+(?=\d)/u
const TRAILING_ZEROS = /0+$/u

/**
 * An amount in cents as an exact amount of its currency, keeping a fraction
 * of a cent: 2000 or "2000" is "20.00 USD", and "0.75" is "0.0075 USD". An
 * amount that isn't a plain decimal is shown as Photon sent it, in cents,
 * rather than converted into a wrong one.
 */
export const formatMoney = (
  cents: number | string,
  currency: string
): string => {
  const sent = String(cents)
  const match = DECIMAL.exec(sent)
  if (match === null) {
    return `${sent} cents ${currency}`
  }
  const [, sign = '', whole = '0', fraction = ''] = match
  const padded = whole.padStart(CENT_DIGITS + 1, '0')
  const units = padded.slice(0, -CENT_DIGITS).replace(LEADING_ZEROS, '')
  const decimals = `${padded.slice(-CENT_DIGITS)}${fraction}`
    .replace(TRAILING_ZEROS, '')
    .padEnd(CENT_DIGITS, '0')
  return `${sign}${units}.${decimals} ${currency}`
}
