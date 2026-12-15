import type { GetResourceOutput } from '#sdk-operations'
import type { PhotonCommandServices } from '../app/services.ts'
import type { ConfirmingCommand } from '../commands/helpers.ts'
import {
  type CliError,
  copyCliError,
  joinSentences,
  type NextStep,
  normalizeCliError
} from '../core/errors.ts'
import { type CommandScope, rerunCommand } from '../core/presenter.ts'
import { type RemovalFees, sumResourceRemovalFees } from './removal-fee.ts'

const REMOVAL_FEE_CHECK_FAILED_MESSAGE =
  "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing."

export const resolveProjectId = async (
  photon: PhotonCommandServices
): Promise<string> => (await photon.projectContext.resolve()).projectId

const removalFeeNextSteps = (
  command: ConfirmingCommand,
  error: CliError,
  scope: CommandScope | undefined
): readonly NextStep[] => {
  if (error.httpStatus === 401) {
    return error.next
  }
  const scopeOption = scope === undefined ? {} : { scope }
  const rerun = rerunCommand(command, {
    ...scopeOption,
    append: [],
    without: []
  })
  if (error.retryable) {
    return [
      {
        description: 'Run the command again',
        run: rerun
      },
      ...error.next
    ]
  }
  if (error.httpStatus === 403) {
    return [
      {
        description:
          'Use a credential with platforms:read and run the command again',
        run: rerun
      },
      {
        description:
          'Run it again with --yes only after a person has approved any removal fee',
        person: true,
        run: rerunCommand(command, {
          ...scopeOption,
          append: ['--yes'],
          without: ['yes']
        })
      },
      ...error.next
    ]
  }
  return error.next
}

const wrapRemovalFeeLookupError = (
  command: ConfirmingCommand,
  error: unknown,
  scope: CommandScope | undefined,
  message = REMOVAL_FEE_CHECK_FAILED_MESSAGE
): unknown => {
  const cliError = normalizeCliError(error)
  if (cliError.code === 'COMMAND_INTERRUPTED') {
    return error
  }
  const detail =
    cliError.detail === undefined || cliError.detail === cliError.message
      ? cliError.message
      : joinSentences(cliError.message, cliError.detail)
  return copyCliError(
    cliError,
    {
      detail,
      next: removalFeeNextSteps(command, cliError, scope)
    },
    message
  )
}

/**
 * Reads the project's active dedicated iMessage lines and sums any quoted
 * removal fees, wrapping lookup failures with removal-fee context and recovery
 * steps while keeping the API's error code and retryability.
 */
export const readRemovalFees = async (
  command: ConfirmingCommand,
  projectId: string,
  scope?: CommandScope
): Promise<RemovalFees | undefined> => {
  try {
    return sumResourceRemovalFees(
      await command.extensions.photon.projects.listDedicatedImessageLines(
        projectId
      )
    )
  } catch (error) {
    throw wrapRemovalFeeLookupError(command, error, scope)
  }
}

/**
 * Reads one dedicated iMessage line before a release that would charge the
 * removal fee quoted on it, wrapping a failed read as readRemovalFees does.
 */
export const readRemovalFeeLine = async (
  command: ConfirmingCommand,
  projectId: string,
  resourceId: string,
  scope?: CommandScope
): Promise<NonNullable<GetResourceOutput>> => {
  try {
    return await command.extensions.photon.projects.getResource(
      projectId,
      resourceId
    )
  } catch (error) {
    throw wrapRemovalFeeLookupError(
      command,
      error,
      scope,
      `Photon couldn't check dedicated iMessage line ${resourceId} for a removal fee, and changed nothing.`
    )
  }
}
