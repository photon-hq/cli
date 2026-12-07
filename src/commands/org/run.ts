import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../app/services.ts'
import { contextSourceLabel } from '../../app/target-notice.ts'
import { CliError } from '../../core/errors.ts'
import { inert, presentList, table } from '../../core/presenter.ts'
import { validateFilePath } from '../../core/validation.ts'
import { CLI_NAME } from '../../meta.ts'
import { resolveOrganizationId } from '../../organization/command-helpers.ts'
import { organizationDetails } from '../../organization/presenter.ts'
import type { OrganizationMember } from '../../organization/service.ts'
import { cancelled, confirmRiskyAction } from '../helpers.ts'
import type { PhotonCommandParams } from '../types.ts'
import type {
  OrgAvatarResetParams,
  OrgAvatarUploadParams,
  OrgDeleteParams,
  OrgLeaveParams,
  OrgTransferOwnershipParams,
  OrgUseParams
} from './definition.ts'

type OrgListParams = PhotonCommandParams
type OrgShowParams = PhotonCommandParams
type OrgClearParams = PhotonCommandParams

export const runList: CommandRunner<OrgListParams> = async (context) => {
  const { photon } = context.extensions
  const result = await photon.organizations.list()
  const active = await photon.organizationContext.resolveAmong(
    result.organizations.map(({ organizationId }) => organizationId)
  )
  const owned = new Set(result.ownedOrganizationIds)
  presentList(photon.output, {
    document: { ...result, activeOrganizationId: active?.organizationId },
    emptyMessage: 'No organizations found.',
    items: result.organizations,
    lines: table(
      photon.output,
      ['NAME', 'ID', 'OWNER', 'ACTIVE', 'UPDATED'],
      result.organizations.map((organization) => [
        organization.name,
        { style: 'cyan', text: organization.organizationId },
        owned.has(organization.organizationId) ? 'yes' : 'no',
        active?.organizationId === organization.organizationId
          ? { style: 'yellow', text: '*' }
          : '',
        { style: 'dim', text: organization.updatedAt }
      ])
    )
  })
}

// "org use" saves the account's organization, which PHOTON_ORGANIZATION_ID
// and the folder's project outrank.
const warnIfOutranked = async (
  photon: PhotonCommandServices,
  organizationId?: string
): Promise<void> => {
  const outranking = await photon.organizationContext
    .outranking()
    .catch(() => undefined)
  if (
    outranking === undefined ||
    outranking.organizationId === organizationId
  ) {
    return
  }
  photon.output.warning(
    `${contextSourceLabel({ kind: 'organization', ...outranking })} still selects organization ${outranking.organizationId}.`
  )
}

export const runShow: CommandRunner<OrgShowParams> = async (context) => {
  const { photon } = context.extensions
  const selected = await photon.organizationContext.resolve()
  const organization = await photon.organizations.get(selected.organizationId)
  photon.output.success(
    {
      organization,
      source: selected.source,
      ...(selected.source === 'folder' ? { path: selected.path } : {})
    },
    organizationDetails(photon.output, organization, selected)
  )
}

export const runUse: CommandRunner<OrgUseParams> = async (context) => {
  const { photon } = context.extensions
  const organizationId = context.values['organization-id']
  const organization = await photon.organizations.get(organizationId)
  await photon.organizationContext.activate(organization.organizationId)
  await warnIfOutranked(photon, organization.organizationId)
  photon.output.success(
    { organization, source: 'stored' },
    photon.output.style(
      'green',
      inert(
        `Using organization ${organization.name} (${organization.organizationId}).`
      )
    )
  )
}

const leaveIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  suppliedIdempotencyKey: string | undefined
) => {
  const continued = await photon.operations.continuationIntent(
    'organization.leave',
    suppliedIdempotencyKey,
    (intent) => intent.organizationId === organizationId
  )
  if (continued !== undefined) {
    return continued
  }
  const { accountId } = await photon.account.get()
  const member = await photon.organizations.getActiveMember(
    organizationId,
    accountId
  )
  return {
    expectedVersion: member.version,
    kind: 'organization.leave' as const,
    organizationId
  }
}

export const runLeave: CommandRunner<OrgLeaveParams> = async (context) => {
  const { photon } = context.extensions
  const { organizationId } = await photon.organizationContext.resolve()
  const confirmed = await confirmRiskyAction(context, {
    action: `leave organization ${organizationId}`,
    consequence: 'You lose access to its projects.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const intent = await leaveIntent(
    photon,
    organizationId,
    context.values.idempotencyKey
  )
  const { result: member } = await photon.operations.execute(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      await photon.organizations.leave(
        organizationId,
        intent.expectedVersion,
        idempotencyKey
      )
  )
  try {
    await photon.organizationContext.clearIfActive(organizationId)
  } catch {
    photon.output.warning(
      'You left the organization, but Photon could not clear the stored active organization.'
    )
  }
  photon.output.success(
    member,
    photon.output.style('green', `Left organization ${organizationId}.`)
  )
}

export const runClear: CommandRunner<OrgClearParams> = async (context) => {
  const { photon } = context.extensions
  const cleared = await photon.organizationContext.clear()
  await warnIfOutranked(photon)
  photon.output.success(
    { cleared },
    cleared
      ? 'Cleared the stored organization.'
      : 'No stored organization was selected.'
  )
}

const organizationLabel = (organization: {
  name: string
  organizationId: string
}): string =>
  `organization "${organization.name}" (${organization.organizationId})`

// Photon names what blocks the deletion: active_projects,
// organization_not_active, organization_changed, or Billing's own blockers.
const deletionBlocked = (
  organizationId: string,
  blockers: readonly string[]
): CliError =>
  new CliError(
    'ORGANIZATION_DELETION_BLOCKED',
    inert(`Organization ${organizationId} can't be deleted yet.`),
    {
      detail: inert(`Photon reported these blockers: ${blockers.join(', ')}.`),
      next: blockers.includes('active_projects')
        ? [
            {
              description: 'Delete its projects first',
              run: `${CLI_NAME} project list`
            }
          ]
        : [],
      reason: blockers[0] ?? 'blocked'
    }
  )

// A retry with the same --idempotency-key sends the version the first run
// checked; otherwise the deletion check gives it, or names the blockers.
const deleteIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  suppliedIdempotencyKey: string | undefined
) => {
  const continued = await photon.operations.continuationIntent(
    'organization.delete',
    suppliedIdempotencyKey,
    (intent) => intent.organizationId === organizationId
  )
  if (continued !== undefined) {
    return continued
  }
  const check = await photon.organizations.checkDeletion(organizationId)
  if (!check.canDelete) {
    throw deletionBlocked(organizationId, check.blockers)
  }
  return {
    expectedVersion: check.version,
    kind: 'organization.delete' as const,
    organizationId
  }
}

export const runDelete: CommandRunner<OrgDeleteParams> = async (context) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const intent = await deleteIntent(
    photon,
    organizationId,
    context.values.idempotencyKey
  )
  if (context.values.yes !== true) {
    const organization = await photon.organizations.get(organizationId)
    const confirmed = await confirmRiskyAction(context, {
      action: `delete ${organizationLabel(organization)}`,
      consequence:
        "Its members lose access, and Photon then releases its app installations, registrations and billing subscriptions. This can't be undone.",
      scope: { org: organizationId },
      typed: organization.name
    })
    if (!confirmed) {
      cancelled(photon)
      return
    }
  }
  const { result } = await photon.operations.execute(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey }) => {
      await photon.organizations.close(
        organizationId,
        intent.expectedVersion,
        idempotencyKey
      )
      return { deleted: true, organizationId }
    }
  )
  try {
    await photon.organizationContext.clearIfActive(organizationId)
  } catch {
    photon.output.warning(
      'The organization was deleted, but Photon could not clear the stored active organization.'
    )
  }
  photon.output.success(
    result,
    photon.output.style('green', `Deleted organization ${organizationId}.`)
  )
}

const memberLabel = (member: OrganizationMember): string =>
  member.account === null
    ? `account ${member.accountId}`
    : `${member.account.email} (${member.accountId})`

export const runTransferOwnership: CommandRunner<
  OrgTransferOwnershipParams
> = async (context) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const accountId = context.values['account-id']
  const continued = await photon.operations.continuationIntent(
    'organization.transfer',
    context.values.idempotencyKey,
    (recorded) =>
      recorded.organizationId === organizationId &&
      recorded.newOwnerAccountId === accountId
  )
  const [organization, member] = await Promise.all([
    photon.organizations.get(organizationId),
    photon.organizations.getActiveMember(organizationId, accountId)
  ])
  if (continued === undefined && member.role === 'owner') {
    throw new CliError(
      'ORGANIZATION_TRANSFER_TO_SELF',
      `Account ${accountId} is already the Owner of organization ${organizationId}.`,
      {
        exitCode: 2,
        next: [
          {
            description: 'List active members',
            run: `${CLI_NAME} org member list`
          }
        ]
      }
    )
  }
  const confirmed = await confirmRiskyAction(context, {
    action: `make ${memberLabel(member)} the Owner of ${organizationLabel(organization)}`,
    consequence:
      'You become a Member, and only the new Owner can give it back.',
    scope: { org: organizationId },
    typed: organization.name
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const intent = continued ?? {
    expectedVersion: organization.version,
    kind: 'organization.transfer' as const,
    newOwnerAccountId: accountId,
    organizationId
  }
  const { result } = await photon.operations.execute(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      await photon.organizations.transferOwnership(
        organizationId,
        accountId,
        intent.expectedVersion,
        idempotencyKey
      )
  )
  photon.output.success(
    result,
    photon.output.style(
      'green',
      `Made account ${accountId} the Owner of organization ${organizationId}.`
    )
  )
}

export const runAvatarUpload: CommandRunner<OrgAvatarUploadParams> = async (
  context
) => {
  const { photon } = context.extensions
  const file = validateFilePath(context.values.file, 'Avatar file path')
  const organizationId = await resolveOrganizationId(photon)
  const recorded = await photon.operations.continuationIntent(
    'organization-avatar.upload',
    context.values.idempotencyKey,
    (intent) => intent.organizationId === organizationId
  )
  const version =
    recorded?.expectedVersion ??
    (await photon.organizations.get(organizationId)).version
  const { result: organization } =
    await photon.operations.executeOrganizationAvatarUpload(
      organizationId,
      file,
      version,
      context.values.idempotencyKey
    )
  photon.output.success(organization, [
    photon.output.style('green', 'Uploaded the organization avatar.'),
    ...organizationDetails(photon.output, organization)
  ])
}

export const runAvatarReset: CommandRunner<OrgAvatarResetParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const current = await photon.organizations.get(organizationId)
  const confirmed = await confirmRiskyAction(context, {
    action: `reset the avatar of ${organizationLabel(current)}`,
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const intent = (await photon.operations.continuationIntent(
    'organization-avatar.reset',
    context.values.idempotencyKey,
    (recorded) => recorded.organizationId === organizationId
  )) ?? {
    expectedVersion: current.version,
    kind: 'organization-avatar.reset' as const,
    organizationId
  }
  const { result: organization } = await photon.operations.execute(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      await photon.organizations.removeAvatar(
        organizationId,
        intent.expectedVersion,
        idempotencyKey
      )
  )
  photon.output.success(organization, [
    photon.output.style('green', 'Reset the organization avatar.'),
    ...organizationDetails(photon.output, organization)
  ])
}
