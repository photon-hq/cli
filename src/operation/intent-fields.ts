import { z } from 'zod'

export const SHA256_PATTERN = /^[a-f0-9]{64}$/u
const UNSAFE_STORED_TEXT_PATTERN = /\p{Cc}/u
const WHITESPACE_PATTERN = /\s/u

/**
 * Text the API judges, such as a name. A record holds it as it was sent, with
 * no limit of the CLI's own, so that every recorded request can be read.
 */
export const sentText = z
  .string()
  .min(1)
  .refine((value) => !UNSAFE_STORED_TEXT_PATTERN.test(value))

export const safeText = (maximumLength: number) => sentText.max(maximumLength)

export const identifier = safeText(512).refine(
  (value) => !WHITESPACE_PATTERN.test(value)
)

// Records written before 10DLC and project creation moved to organizations
// have no organization ID. They stay readable, but cannot be replayed
// (see assertCurrentOperationContract).
export const legacyOrganizationId = identifier.optional()
