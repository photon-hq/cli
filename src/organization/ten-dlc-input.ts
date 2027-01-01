import type { z } from 'zod'
import {
  argumentValidationError,
  type CliError,
  type CliIssue
} from '../core/errors.ts'
import { tidyUrl } from '../core/validation.ts'

// 10DLC profiles and campaigns are JSON the caller writes, and the API judges
// what's in them. The CLI reads the JSON and tidies the text it knows, such as
// an upper-case state code. A field or a value it doesn't know is sent as
// given.

type JsonValue = z.infer<ReturnType<typeof z.json>>
/** A JSON object's fields. */
export type JsonFields = Record<string, JsonValue>

type Path = readonly (number | string)[]
/** Tidies one value, and adds the paths it can't send to `refused`. */
type Tidy = (value: unknown, path: Path, refused: Path[]) => unknown

const CONTROL_CHARACTER_PATTERN = /\p{Cc}/u

const isJsonObject = (value: unknown): value is JsonFields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textField =
  (tidy: (value: string) => string, allowed = ''): Tidy =>
  (value, path, refused) => {
    if (typeof value !== 'string') {
      return value
    }
    const text = tidy(value.trim())
    if (CONTROL_CHARACTER_PATTERN.test(text.replaceAll(allowed, ''))) {
      refused.push(path)
    }
    return text
  }

export const trimmed = textField((value) => value)
export const upperCased = textField((value) => value.toUpperCase())
export const url = textField(tidyUrl)
export const multiline = textField(
  (value) => value.replaceAll('\r\n', '\n').replaceAll('\r', '\n').trim(),
  '\n'
)
export const replaced = (pattern: RegExp, replacement: string): Tidy =>
  textField((value) => value.replace(pattern, replacement))

/** Each item of a list. */
export const each =
  (tidy: Tidy): Tidy =>
  (value, path, refused) =>
    Array.isArray(value)
      ? value.map((item, index) => tidy(item, [...path, index], refused))
      : value

/** A list whose order says nothing, in one order. */
export const sorted: Tidy = (value) =>
  Array.isArray(value) ? [...value].sort() : value

/** An object's known fields. */
export const fields =
  (tidies: Readonly<Record<string, Tidy>>): Tidy =>
  (value, path, refused) =>
    isJsonObject(value)
      ? Object.fromEntries(
          Object.entries(value).map(([name, field]) => [
            name,
            Object.hasOwn(tidies, name)
              ? tidies[name]?.(field, [...path, name], refused)
              : field
          ])
        )
      : value

const refusedError = (label: string, refused: readonly Path[]): CliError =>
  argumentValidationError(`${label} contains control characters.`, {
    issues: refused.map(
      (path): CliIssue => ({
        code: 'custom',
        message: 'Control characters are not allowed.',
        path: [...path]
      })
    )
  })

export const tidyInput = (
  input: JsonFields,
  tidy: Tidy,
  label: string
): JsonFields => {
  const refused: Path[] = []
  const tidied = tidy(input, [], refused) as JsonFields
  if (refused.length > 0) {
    throw refusedError(label, refused)
  }
  return tidied
}

/** A file's JSON object, tidied. */
export const parseInput = (
  serialized: string,
  tidy: Tidy,
  label: string
): JsonFields => {
  let parsed: unknown
  try {
    parsed = JSON.parse(serialized) as unknown
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's message can repeat the input.
    throw argumentValidationError(`${label} must contain valid JSON.`)
  }
  if (!isJsonObject(parsed)) {
    throw argumentValidationError(`${label} must be a JSON object.`)
  }
  return tidyInput(parsed, tidy, label)
}
