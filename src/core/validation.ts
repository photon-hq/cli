import { z } from 'zod'
import { argumentValidationError, type CliError } from './errors.ts'

// What a hand-written command checks itself is only what it needs to run: that
// a required value is there, that flags don't conflict, that an ID, a date or
// JSON can be read. How long a value is, how it's written, how many there are
// and which ones exist is the API's to say, so those values are sent as given.

// SDK enums are open (`"a" | "b" | (string & {})`) so a value added to the API
// later still decodes. These are the values this CLI can name in its help.
export type KnownEnumValue<Value extends string> = Value extends string
  ? string extends Value
    ? never
    : Value
  : never

/**
 * The values of an SDK enum, in the order given. It fails to compile when one
 * the SDK knows is missing, so the list can't fall behind.
 */
export const sdkEnumValues =
  <Expected extends string>() =>
  <const Values extends readonly Expected[]>(
    values: Exclude<KnownEnumValue<Expected>, Values[number]> extends never
      ? Values
      : never
  ): Values =>
    values

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u
export const MAX_FILE_PATH_LENGTH = 4096
const RFC3339_TIMESTAMP = z.iso.datetime({ offset: true })

export const invalidInput = (message: string): CliError =>
  argumentValidationError(message)

/**
 * A value's text without the spaces around it. An empty one counts as
 * missing, as from a shell variable that isn't set. Photon stores a control
 * character as it's given, so the CLI refuses one.
 */
export const requiredText = (
  value: string,
  label: string,
  clearHint?: string
): string => {
  const text = value.trim()
  if (text.length === 0) {
    throw invalidInput(
      clearHint === undefined
        ? `${label} cannot be empty.`
        : `${label} cannot be empty. ${clearHint}`
    )
  }
  if (CONTROL_CHARACTER_PATTERN.test(text)) {
    throw invalidInput(`${label} cannot contain control characters.`)
  }
  return text
}

/** A value sent as it's given, spaces included, which can't be empty. */
export const nonEmpty = (value: string, label: string): string => {
  if (value === '') {
    throw invalidInput(`${label} cannot be empty.`)
  }
  return value
}

/** A URL as the URL standard writes it, or the text when it isn't one. */
export const tidyUrl = (value: string): string =>
  URL.canParse(value) ? new URL(value).toString() : value

export const CALENDAR_DATE = z.iso.date()

export const validateCalendarDate = (value: string, label: string): string => {
  const date = requiredText(value, label)
  if (!CALENDAR_DATE.safeParse(date).success) {
    throw invalidInput(
      `${label} must be a valid calendar date in YYYY-MM-DD format.`
    )
  }
  return date
}

export const readTimestamp = (value: string, label: string): string => {
  const timestamp = requiredText(value, label)
  if (!RFC3339_TIMESTAMP.safeParse(timestamp).success) {
    throw invalidInput(`${label} must be a valid RFC 3339 timestamp.`)
  }
  return timestamp
}

/** A timestamp in UTC, to the millisecond. */
export const validateTimestamp = (value: string, label: string): string =>
  new Date(readTimestamp(value, label)).toISOString()

export const validateFilePath = (value: string, label: string): string => {
  if (value.length === 0) {
    throw invalidInput(`${label} cannot be empty.`)
  }
  if (value.length > MAX_FILE_PATH_LENGTH) {
    throw invalidInput(
      `${label} cannot exceed ${MAX_FILE_PATH_LENGTH.toString()} characters.`
    )
  }
  if (value.includes('\0')) {
    throw invalidInput(`${label} cannot contain a null byte.`)
  }
  return value
}
