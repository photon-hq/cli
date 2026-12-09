import {
  DEFAULT_PREVIOUS_SECRET_SECONDS,
  MAXIMUM_PREVIOUS_SECRET_SECONDS,
  parsePreviousSecretSeconds
} from '../core/previous-secret.ts'

/**
 * Confirms what a command would otherwise ask about: something that costs
 * money or can't be undone.
 */
export const yesArg = {
  default: false,
  description: 'Confirm without being asked',
  short: 'y',
  type: 'boolean'
} as const

export const idempotencyKeyArg = {
  description: 'Identify or continue the same logical request',
  toKebab: true,
  type: 'string'
} as const

/**
 * --idempotency-key on a command whose request has the same effect when it's
 * sent again, so Photon takes no key for it. Hidden, it still parses, so
 * scripts that pass it keep running; the command warns and sends no key.
 */
export const ignoredIdempotencyKeyArg = {
  description: 'Ignored: sending this request again has the same effect',
  hidden: true,
  toKebab: true,
  type: 'string'
} as const

export const IGNORED_IDEMPOTENCY_KEY_WARNING =
  '"--idempotency-key" is ignored: sending this request again has the same effect.'

/**
 * --idempotency-key on `project webhook retry`. Photon takes no key for a
 * delivery retry, but a repeat doesn't have the same effect: once the first
 * attempt has ended and the delivery waits again, it starts another attempt.
 */
export const ignoredRetryIdempotencyKeyArg = {
  ...ignoredIdempotencyKeyArg,
  description: 'Ignored: Photon takes no idempotency key for a delivery retry'
} as const

export const IGNORED_RETRY_IDEMPOTENCY_KEY_WARNING =
  '"--idempotency-key" is ignored: Photon takes no idempotency key for a delivery retry, so a repeat can start another attempt.'

export const warnIgnoredIdempotencyKey = (
  output: { warning: (message: string) => void },
  value: string | undefined,
  warning: string = IGNORED_IDEMPOTENCY_KEY_WARNING
): void => {
  if (value !== undefined) {
    output.warning(warning)
  }
}

export const tokenFileArg = {
  description: 'Read the invitation token from a file, or - for standard input',
  toKebab: true,
  type: 'string'
} as const

/** --emergency on a client secret rotation: --expire-previous-secret-in 0. */
export const emergencyArg = {
  description:
    'Stop the current secret now: the same as --expire-previous-secret-in 0',
  type: 'boolean'
} as const

export const expirePreviousSecretInArg = {
  description: `Seconds the current secret keeps working after the rotation, from 0 to ${MAXIMUM_PREVIOUS_SECRET_SECONDS.toString()} (seven days); ${DEFAULT_PREVIOUS_SECRET_SECONDS.toString()} if omitted`,
  parse: parsePreviousSecretSeconds,
  toKebab: true,
  type: 'number'
} as const

/** --param on a command that runs SQL: the value of one of its placeholders. */
export const sqlParamArg = {
  description:
    'Query parameter as name=value, for a placeholder in the SQL (repeatable)',
  multiple: true,
  type: 'string'
} as const
