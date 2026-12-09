import { invalidInput } from './validation.ts'

// How long a rotated client secret's previous secret keeps working: the
// expirePreviousSecretIn that org oauth-client secret rotate and org
// service-identity credential secret rotate send.

export const DEFAULT_PREVIOUS_SECRET_SECONDS = 3600
export const MAXIMUM_PREVIOUS_SECRET_SECONDS = 604_800

const FLAG = '--expire-previous-secret-in'

const UNITS = [
  [86_400, 'day'],
  [3600, 'hour'],
  [60, 'minute'],
  [1, 'second']
] as const

/** --expire-previous-secret-in's value: whole seconds, up to seven days. */
export const parsePreviousSecretSeconds = (value: string): number => {
  const seconds = Number(value)
  if (
    value.trim() === '' ||
    !Number.isSafeInteger(seconds) ||
    seconds < 0 ||
    seconds > MAXIMUM_PREVIOUS_SECRET_SECONDS
  ) {
    throw invalidInput(
      `${FLAG} must be a whole number of seconds from 0 to ${MAXIMUM_PREVIOUS_SECRET_SECONDS.toString()} (seven days).`
    )
  }
  return seconds
}

/** The seconds to send: 0 with --emergency, one hour by default. */
export const previousSecretSeconds = (values: {
  readonly emergency?: boolean | undefined
  readonly expirePreviousSecretIn?: number | undefined
}): number => {
  if (values.emergency === true) {
    if (values.expirePreviousSecretIn !== undefined) {
      throw invalidInput(
        `Give --emergency or ${FLAG}, not both: --emergency is ${FLAG} 0.`
      )
    }
    return 0
  }
  return values.expirePreviousSecretIn ?? DEFAULT_PREVIOUS_SECRET_SECONDS
}

// "one hour", "90 seconds": the largest unit that divides it.
const duration = (seconds: number): string => {
  const [size, unit] = UNITS.find(([length]) => seconds % length === 0) ?? [
    1,
    'second'
  ]
  const count = seconds / size
  return count === 1 ? `one ${unit}` : `${count.toString()} ${unit}s`
}

/** What happens to the current secret, for the question before a rotation. */
export const previousSecretConsequence = (seconds: number): string =>
  seconds === 0
    ? 'The current secret stops working now.'
    : `The current secret keeps working for ${duration(seconds)}.`

/** The previous secret's lifetime, as a rotation's result shows it. */
export const previousSecretLifetime = (seconds: number): string =>
  seconds === 0 ? 'stopped now' : `works for ${duration(seconds)}`
