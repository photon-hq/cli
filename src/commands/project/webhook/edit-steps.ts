import { CliError, copyCliError, type NextStep } from '../../../core/errors.ts'
import { shellArgument } from '../../../core/presenter.ts'
import { CLI_NAME } from '../../../meta.ts'
import type { WebhookDestinationChanges } from '../../../project/service.ts'

// The changes of the edit someone ran, as its flags, apart from the API
// version and the status. A step that moves the destination repeats them, so
// running it makes the edit that was refused.
const editChangeFlags = (changes: WebhookDestinationChanges): string[] => {
  const events = changes.enabledEvents
  const flags: string[] = []
  if (changes.name !== undefined) {
    flags.push(`--name ${shellArgument(changes.name)}`)
  }
  if (changes.url !== undefined) {
    flags.push(`--url ${shellArgument(changes.url)}`)
  }
  if (changes.description === null) {
    flags.push('--clear-description')
  } else if (changes.description !== undefined) {
    flags.push(`--description ${shellArgument(changes.description)}`)
  }
  if (events?.includes('*')) {
    flags.push('--all-events')
  } else if (events !== undefined) {
    flags.push(...events.map((event) => `--event ${shellArgument(event)}`))
  }
  return flags
}

const MOVE_AND_DISABLE =
  'Move it and disable it in one request; while it is disabled, Photon drops its events, including queued ones that come due'

/** The step that enables a disabled destination again. */
export const resumeDeliveriesStep = (
  destinationId: string,
  projectId: string
): NextStep => ({
  description: 'Resume deliveries',
  run: `${CLI_NAME} project webhook edit ${destinationId} --project ${projectId} --status enabled`
})

/**
 * The steps after Photon refuses an edit with one of its binding
 * preconditions, from the code alone: each repeats the edit's own changes.
 * WEBHOOK_DESTINATION_NOT_DISABLED means the destination is enabled and stays
 * so, so the move goes in the request that disables it, and deliveries
 * resume after. WEBHOOK_API_VERSION_RETIRED means the request would bind or
 * enable the destination on a retired API version, so it moves to a
 * selectable one, keeping --status only when --status was given. Any other
 * code has none.
 */
const bindingRefusalSteps = (
  edit: {
    changes: WebhookDestinationChanges
    destinationId: string
    projectId: string
  },
  code: string
): NextStep[] | undefined => {
  const { changes, destinationId, projectId } = edit
  const command = `${CLI_NAME} project webhook edit ${destinationId} --project ${projectId}`
  const status =
    changes.status === undefined ? [] : [`--status ${changes.status}`]
  if (code === 'WEBHOOK_DESTINATION_NOT_DISABLED') {
    if (changes.apiVersion === undefined) {
      return []
    }
    return [
      {
        description: MOVE_AND_DISABLE,
        run: [
          command,
          `--api-version ${changes.apiVersion}`,
          ...editChangeFlags(changes),
          '--status disabled'
        ].join(' ')
      },
      resumeDeliveriesStep(destinationId, projectId),
      {
        description: 'Check that its endpoint answers',
        run: `${CLI_NAME} project webhook ping ${destinationId} --project ${projectId}`
      }
    ]
  }
  if (code === 'WEBHOOK_API_VERSION_RETIRED') {
    return [
      {
        description: 'Find a selectable API version',
        run: `${CLI_NAME} project webhook api-version list --project ${projectId}`
      },
      {
        description:
          changes.apiVersion === undefined
            ? 'Move it to that version with the same changes'
            : 'Move it to that version instead',
        run: [
          command,
          '--api-version <api-version>',
          ...editChangeFlags(changes),
          ...status
        ].join(' ')
      }
    ]
  }
}

/** An edit's error, with the steps after a binding refusal added. */
export const webhookEditRefusal = (
  edit: {
    changes: WebhookDestinationChanges
    destinationId: string
    projectId: string
  },
  error: unknown
): unknown => {
  const steps =
    error instanceof CliError
      ? bindingRefusalSteps(edit, error.code)
      : undefined
  return error instanceof CliError && steps !== undefined
    ? copyCliError(error, { next: [...error.next, ...steps] })
    : error
}
