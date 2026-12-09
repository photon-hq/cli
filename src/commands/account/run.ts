import type { CommandRunner } from 'gunshi'
import { accountDetails } from '../../account/presenter.ts'
import { validateAccountChanges } from '../../account/validation.ts'
import { inert } from '../../core/presenter.ts'
import { validateFilePath } from '../../core/validation.ts'
import { warnIgnoredIdempotencyKey } from '../args.ts'
import {
  cancelled,
  confirmRiskyAction,
  removeDeletedAccountSession
} from '../helpers.ts'
import type { PhotonCommandParams } from '../types.ts'
import type {
  AccountAvatarResetParams,
  AccountAvatarUploadParams,
  AccountDeleteParams,
  AccountEditParams
} from './definition.ts'

type AccountViewParams = PhotonCommandParams

export const runView: CommandRunner<AccountViewParams> = async (context) => {
  const { photon } = context.extensions
  const account = await photon.account.get()
  photon.output.success(account, accountDetails(photon.output, account))
}

export const runEdit: CommandRunner<AccountEditParams> = async (context) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const changes = validateAccountChanges({
    clearLastName: context.values.clearLastName ?? false,
    ...(context.values.firstName === undefined
      ? {}
      : { firstName: context.values.firstName }),
    ...(context.values.lastName === undefined
      ? {}
      : { lastName: context.values.lastName })
  })
  const { result: account } = await photon.operations.execute(
    { changes, kind: 'account.update' },
    undefined,
    async () => await photon.account.update(changes)
  )
  photon.output.success(account, [
    photon.output.style('green', 'Updated the account.'),
    ...accountDetails(photon.output, account)
  ])
}

export const runAvatarUpload: CommandRunner<AccountAvatarUploadParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const file = validateFilePath(context.values.file, 'Avatar file path')
  const { result: account } =
    await photon.operations.executeAccountAvatarUpload(file)
  photon.output.success(account, [
    photon.output.style('green', 'Uploaded the account avatar.'),
    ...accountDetails(photon.output, account)
  ])
}

export const runAvatarReset: CommandRunner<AccountAvatarResetParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const confirmed = await confirmRiskyAction(context, {
    action: 'reset your Photon account avatar'
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result: account } = await photon.operations.execute(
    { kind: 'account-avatar.reset' },
    undefined,
    async () => await photon.account.resetAvatar()
  )
  photon.output.success(
    account,
    photon.output.style('green', 'Reset the account avatar.')
  )
}

export const runDelete: CommandRunner<AccountDeleteParams> = async (
  context
) => {
  const { photon } = context.extensions
  if (context.values.yes !== true) {
    const account = await photon.account.get()
    const confirmed = await confirmRiskyAction(context, {
      action: `delete account ${account.email} (${account.accountId})`,
      consequence: "This can't be undone.",
      typed: account.email
    })
    if (!confirmed) {
      cancelled(photon)
      return
    }
  }
  const { result } = await photon.operations.execute(
    { kind: 'account.delete' },
    undefined,
    async () => await photon.account.delete()
  )
  photon.output.success(
    result,
    photon.output.style('green', inert(`Deleted account ${result.email}.`))
  )
  await removeDeletedAccountSession(photon)
}
