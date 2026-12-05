import type { PlatformResource } from './service.ts'

/** Billing fixed charge code for dedicated iMessage lines. */
export const IMESSAGE_DEDICATED_LINE_CHARGE_CODE = 'imessage_dedicated_line'

const TOS_VIOLATION_REASON = 'tos_violation'

/** One-off fee quoted on a dedicated iMessage line's detail. */
export interface RemovalFee {
  amountCents: number
  currency: string
  reason?: string
}

/** Combined removal fees quoted across one or more dedicated iMessage lines. */
export interface RemovalFees {
  allTosViolation: boolean
  lines: number
  totals: readonly RemovalFee[]
}

const currencyList = new Intl.ListFormat('en', { type: 'conjunction' })

/**
 * Reads the optional one-off removal fee quoted on a line's detail, or
 * returns undefined when the line carries no valid positive quote.
 */
export const selectRemovalFee = (
  detail: Record<string, unknown>
): RemovalFee | undefined => {
  const fee = detail.removalFee
  if (typeof fee !== 'object' || fee === null || Array.isArray(fee)) {
    return
  }
  if (!('amountCents' in fee && 'currency' in fee)) {
    return
  }
  const { amountCents, currency } = fee
  if (
    typeof amountCents !== 'number' ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    return
  }
  if (typeof currency !== 'string') {
    return
  }
  const normalizedCurrency = currency.trim().toUpperCase()
  if (normalizedCurrency.length === 0) {
    return
  }
  const rawReason = 'reason' in fee ? fee.reason : undefined
  const reason =
    typeof rawReason === 'string' && rawReason.trim().length > 0
      ? rawReason.trim()
      : undefined
  return {
    amountCents,
    currency: normalizedCurrency,
    ...(reason === undefined ? {} : { reason })
  }
}

/** Sums quoted removal fees across lines, returning undefined when none apply. */
export const sumRemovalFees = (
  fees: readonly (RemovalFee | undefined)[]
): RemovalFees | undefined => {
  let lines = 0
  let allTosViolation = true
  const totalsByCurrency = new Map<string, number>()
  for (const fee of fees) {
    if (fee === undefined) {
      continue
    }
    lines += 1
    if (fee.reason !== TOS_VIOLATION_REASON) {
      allTosViolation = false
    }
    totalsByCurrency.set(
      fee.currency,
      (totalsByCurrency.get(fee.currency) ?? 0) + fee.amountCents
    )
  }
  if (lines === 0) {
    return
  }
  const totals: RemovalFee[] = []
  for (const [currency, amountCents] of totalsByCurrency) {
    totals.push({ amountCents, currency })
  }
  return { allTosViolation, lines, totals }
}

/** Sums quoted removal fees across platform resources. */
export const sumResourceRemovalFees = (
  resources: readonly Pick<PlatformResource, 'detail'>[]
): RemovalFees | undefined =>
  sumRemovalFees(resources.map((resource) => selectRemovalFee(resource.detail)))

/** Formats a single removal fee amount, omitting .00 on whole-dollar values. */
export const formatRemovalFee = (fee: RemovalFee): string => {
  const amount = fee.amountCents / 100
  try {
    return new Intl.NumberFormat('en-US', {
      currency: fee.currency,
      maximumFractionDigits: 2,
      minimumFractionDigits: fee.amountCents % 100 === 0 ? 0 : 2,
      style: 'currency'
    }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${fee.currency}`
  }
}

/** Formats combined removal fees as a readable amount phrase (e.g. "$100"). */
export const formatRemovalFees = (fees: RemovalFees): string =>
  currencyList.format(fees.totals.map(formatRemovalFee))

/**
 * Whether a plan change's unsold fixed charges include dedicated iMessage
 * lines, which would be released when the change takes effect.
 */
export const releasesDedicatedImessageLines = (
  unsoldFixedCharges: readonly { fixedChargeCode: string }[]
): boolean =>
  unsoldFixedCharges.some(
    (charge) => charge.fixedChargeCode === IMESSAGE_DEDICATED_LINE_CHARGE_CODE
  )

/** Confirmation consequence for deleting a project with removal-fee lines. */
export const projectDeleteRemovalFeeConsequence = (
  fees: RemovalFees
): string => {
  const amount = formatRemovalFees(fees)
  if (fees.allTosViolation) {
    if (fees.lines === 1) {
      return `Deleting this project costs a one-off ${amount} removal fee because one of its dedicated iMessage lines violated the Terms of Service.`
    }
    return `Deleting this project costs ${amount} in one-off removal fees because ${fees.lines.toString()} of its dedicated iMessage lines violated the Terms of Service.`
  }
  if (fees.lines === 1) {
    return `Deleting this project costs a one-off ${amount} removal fee for one of its dedicated iMessage lines.`
  }
  return `Deleting this project costs ${amount} in one-off removal fees for ${fees.lines.toString()} of its dedicated iMessage lines.`
}

/** Confirmation consequence for releasing one line that quotes a removal fee. */
export const lineReleaseRemovalFeeConsequence = (fees: RemovalFees): string => {
  const amount = formatRemovalFees(fees)
  return fees.allTosViolation
    ? `Releasing this line costs a one-off ${amount} removal fee because it violated the Terms of Service.`
    : `Releasing this line costs a one-off ${amount} removal fee.`
}

/** Confirmation consequence appended when a plan change releases fee lines. */
export const planChangeRemovalFeeConsequence = (fees: RemovalFees): string => {
  const amount = formatRemovalFees(fees)
  if (fees.allTosViolation) {
    if (fees.lines === 1) {
      return `Releasing one of those dedicated iMessage lines costs a one-off ${amount} removal fee because it violated the Terms of Service, unless it is restored before the plan changes.`
    }
    return `Releasing ${fees.lines.toString()} of those dedicated iMessage lines costs ${amount} in one-off removal fees because they violated the Terms of Service; any line restored before the plan changes is released at no fee.`
  }
  if (fees.lines === 1) {
    return `Releasing one of those dedicated iMessage lines costs a one-off ${amount} removal fee if it still applies when the plan changes.`
  }
  return `Releasing ${fees.lines.toString()} of those dedicated iMessage lines costs ${amount} in one-off removal fees for lines where the fee still applies when the plan changes.`
}
