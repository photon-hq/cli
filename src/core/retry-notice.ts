import type { RetryContext } from '@photon-ai/api'

const MILLISECONDS_PER_SECOND = 1000

const seconds = (milliseconds: number): string => {
  const count = Math.max(1, Math.ceil(milliseconds / MILLISECONDS_PER_SECOND))
  return count === 1 ? '1 second' : `${count.toString()} seconds`
}

// The SDK retries a 409 only when its problem code is
// IDEMPOTENCY_REQUEST_IN_PROGRESS: Photon is still running an earlier
// attempt sent with the same key.
const IN_PROGRESS_STATUS = 409

const retryCause = (retry: RetryContext): string => {
  if (retry.status === undefined) {
    return "Photon couldn't be reached"
  }
  if (retry.status === IN_PROGRESS_STATUS) {
    return 'Photon is still processing an earlier attempt'
  }
  return `Photon answered HTTP ${retry.status.toString()}`
}

/**
 * The line a person sees while the SDK waits to retry a request: why, how
 * long, and which attempt comes next, as pnpm says it for its registry
 * retries.
 */
export const retryNotice = (retry: RetryContext): string =>
  `${retryCause(retry)}. Retrying in ${seconds(retry.delayMs)} (attempt ${retry.attempt.toString()} of ${retry.maxAttempts.toString()}).`
