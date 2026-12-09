import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../core/photon-id.ts'
import { idempotencyKeyArg, ignoredIdempotencyKeyArg, yesArg } from '../args.ts'
import { beta } from '../beta.ts'
import { runs, skip, tested } from '../production-test.ts'
import { paginationArgs } from '../project/args.ts'
import type { PhotonCommandParams } from '../types.ts'
import { orgBillingCommand } from './billing/definition.ts'
import { orgInvitationCommand } from './invitation/definition.ts'
import { orgMemberCommand } from './member/definition.ts'
import { oauthClientCommand } from './oauth-client/definition.ts'
import { orgServiceIdentityCommand } from './service-identity/definition.ts'
import { orgSsoCommand } from './sso/definition.ts'
import { orgTenDlcCommand } from './ten-dlc/definition.ts'

type OrgParams = PhotonCommandParams
type OrgShowParams = PhotonCommandParams
type OrgClearParams = PhotonCommandParams

const useArgs = {
  'organization-id': {
    description: 'Organization ID to make active',
    parse: idArgument('organization', 'Organization ID'),
    type: 'positional'
  }
} as const
const leaveArgs = {
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const
const deleteArgs = {
  idempotencyKey: ignoredIdempotencyKeyArg,
  yes: yesArg
} as const
const transferOwnershipArgs = {
  'account-id': {
    description: 'Account ID of the member who becomes the Owner',
    parse: idArgument('account', 'Account ID'),
    type: 'positional'
  },
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const
const avatarUploadArgs = {
  file: {
    description: 'JPEG, PNG, or WebP avatar file, up to 5 MiB',
    type: 'positional'
  },
  idempotencyKey: idempotencyKeyArg
} as const
const avatarResetArgs = {
  idempotencyKey: ignoredIdempotencyKeyArg,
  yes: yesArg
} as const

export type OrgListParams = PhotonCommandParams<typeof paginationArgs>
export type OrgUseParams = PhotonCommandParams<typeof useArgs>
export type OrgLeaveParams = PhotonCommandParams<typeof leaveArgs>
export type OrgDeleteParams = PhotonCommandParams<typeof deleteArgs>
export type OrgTransferOwnershipParams = PhotonCommandParams<
  typeof transferOwnershipArgs
>
export type OrgAvatarUploadParams = PhotonCommandParams<typeof avatarUploadArgs>
export type OrgAvatarResetParams = PhotonCommandParams<typeof avatarResetArgs>

const listDefinition = defineWithTypes<OrgListParams>()({
  args: paginationArgs,
  description: 'List your organizations',
  name: 'list'
})
const useDefinition = defineWithTypes<OrgUseParams>()({
  args: useArgs,
  description: 'Validate and store an active organization',
  name: 'use'
})
const showDefinition = defineWithTypes<OrgShowParams>()({
  description: 'Show the current organization and how it was selected',
  name: 'show'
})
const clearDefinition = defineWithTypes<OrgClearParams>()({
  description: 'Clear the stored active organization',
  name: 'clear'
})
const leaveDefinition = defineWithTypes<OrgLeaveParams>()({
  args: leaveArgs,
  description: 'Leave the current organization',
  name: 'leave',
  toKebab: true
})
const deleteDefinition = defineWithTypes<OrgDeleteParams>()({
  args: deleteArgs,
  description: 'Delete the current organization, once nothing blocks it',
  name: 'delete',
  toKebab: true
})
const transferOwnershipDefinition =
  defineWithTypes<OrgTransferOwnershipParams>()({
    args: transferOwnershipArgs,
    description: "Make another member the current organization's Owner",
    name: 'transfer-ownership',
    toKebab: true
  })
const avatarUploadDefinition = defineWithTypes<OrgAvatarUploadParams>()({
  args: avatarUploadArgs,
  description: 'Upload a new organization avatar',
  name: 'upload',
  toKebab: true
})
const avatarResetDefinition = defineWithTypes<OrgAvatarResetParams>()({
  args: avatarResetArgs,
  description: 'Reset the organization avatar',
  name: 'reset',
  toKebab: true
})

const avatarCommand = defineWithTypes<OrgParams>()({
  description: 'Manage the organization avatar',
  name: 'avatar',
  subCommands: {
    reset: tested(
      skip(
        "resets the test organization's picture, which the test can't put back"
      ),
      beta(
        lazyWithTypes<OrgAvatarResetParams>()(
          async () => (await import('./run.ts')).runAvatarReset,
          avatarResetDefinition
        )
      )
    ),
    upload: tested(
      skip(
        "replaces the test organization's picture, which the test can't put back"
      ),
      beta(
        lazyWithTypes<OrgAvatarUploadParams>()(
          async () => (await import('./run.ts')).runAvatarUpload,
          avatarUploadDefinition
        )
      )
    )
  }
})

export const orgCommand = defineWithTypes<OrgParams>()({
  description: 'Manage Photon organizations',
  name: 'org',
  subCommands: {
    '10dlc': orgTenDlcCommand,
    avatar: avatarCommand,
    billing: orgBillingCommand,
    clear: tested(
      runs,
      lazyWithTypes<OrgClearParams>()(
        async () => (await import('./run.ts')).runClear,
        clearDefinition
      )
    ),
    delete: tested(
      skip("deletes the test organization, which can't be undone"),
      beta(
        lazyWithTypes<OrgDeleteParams>()(
          async () => (await import('./run.ts')).runDelete,
          deleteDefinition
        )
      )
    ),
    invitation: orgInvitationCommand,
    leave: tested(
      skip(
        'removes the test account from the test organization, which only another member can undo'
      ),
      beta(
        lazyWithTypes<OrgLeaveParams>()(
          async () => (await import('./run.ts')).runLeave,
          leaveDefinition
        )
      )
    ),
    list: tested(
      runs,
      beta(
        lazyWithTypes<OrgListParams>()(
          async () => (await import('./run.ts')).runList,
          listDefinition
        )
      )
    ),
    member: orgMemberCommand,
    'oauth-client': oauthClientCommand,
    'service-identity': orgServiceIdentityCommand,
    show: tested(
      runs,
      beta(
        lazyWithTypes<OrgShowParams>()(
          async () => (await import('./run.ts')).runShow,
          showDefinition
        )
      )
    ),
    sso: orgSsoCommand,
    'transfer-ownership': tested(
      skip(
        'gives the test organization to another account, which only that account can undo'
      ),
      beta(
        lazyWithTypes<OrgTransferOwnershipParams>()(
          async () => (await import('./run.ts')).runTransferOwnership,
          transferOwnershipDefinition
        )
      )
    ),
    use: tested(
      runs,
      beta(
        lazyWithTypes<OrgUseParams>()(
          async () => (await import('./run.ts')).runUse,
          useDefinition
        )
      )
    )
  },
  toKebab: true
})
