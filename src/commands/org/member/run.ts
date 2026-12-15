import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { inert, presentList, table } from '../../../core/presenter.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import type { AssignableOrganizationRole } from '../../../organization/service.ts'
import {
  validateEmail,
  validatePagination
} from '../../../project/validation.ts'
import { warnIgnoredIdempotencyKey } from '../../args.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  OrgMemberEditParams,
  OrgMemberInviteParams,
  OrgMemberListParams,
  OrgMemberRemoveParams
} from './definition.ts'

export const runInvite: CommandRunner<OrgMemberInviteParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const email = validateEmail(context.values.email)
  const { role } = context.values
  const confirmed = await confirmRiskyAction(context, {
    action: `invite ${email} to organization ${organizationId} as ${role}`,
    consequence:
      'Photon emails the address a link to join, which stays valid for 7 days.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result } = await photon.operations.execute(
    { email, kind: 'organization-member.invite', organizationId, role },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      await photon.organizations.createInvitation(
        organizationId,
        email,
        role,
        idempotencyKey
      )
  )
  photon.output.success(
    result,
    photon.output.style('green', inert(`Invited ${result.email}.`))
  )
}

export const runList: CommandRunner<OrgMemberListParams> = async (context) => {
  const { photon } = context.extensions
  const pagination = validatePagination(
    context.values.limit,
    context.values.pageToken
  )
  const organizationId = await resolveOrganizationId(photon)
  const result = await photon.organizations.listMembers(
    organizationId,
    pagination
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No organization members found.',
    items: result.members,
    lines: table(
      photon.output,
      ['ACCOUNT ID', 'EMAIL', 'ROLE', 'STATUS', 'UPDATED'],
      result.members.map((member) => [
        { style: 'cyan', text: member.accountId },
        member.account?.email ?? '—',
        member.role,
        member.status,
        { style: 'dim', text: member.updatedAt }
      ])
    ),
    page: {
      command: context,
      inDocument: true,
      scope: { org: organizationId },
      token: result.nextPageToken
    }
  })
}

// Membership changes carry the member's current version.
const memberVersion = async (
  photon: PhotonCommandServices,
  organizationId: string,
  accountId: string
): Promise<string> =>
  (await photon.organizations.getActiveMember(organizationId, accountId))
    .version

const editIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  accountId: string,
  role: AssignableOrganizationRole
) => ({
  accountId,
  expectedVersion: await memberVersion(photon, organizationId, accountId),
  kind: 'organization-member.update' as const,
  organizationId,
  role
})

const removeIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  accountId: string
) => ({
  accountId,
  expectedVersion: await memberVersion(photon, organizationId, accountId),
  kind: 'organization-member.remove' as const,
  organizationId
})

export const runEdit: CommandRunner<OrgMemberEditParams> = async (context) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const organizationId = await resolveOrganizationId(photon)
  const accountId = context.values['account-id']
  const { role } = context.values
  const intent = await editIntent(photon, organizationId, accountId, role)
  const { result: member } = await photon.operations.execute(
    intent,
    undefined,
    async () =>
      await photon.organizations.updateMemberRole(
        organizationId,
        accountId,
        role,
        intent.expectedVersion
      )
  )
  photon.output.success(
    member,
    photon.output.style(
      'green',
      inert(`Updated ${member.accountId} to ${member.role}.`)
    )
  )
}

export const runRemove: CommandRunner<OrgMemberRemoveParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const organizationId = await resolveOrganizationId(photon)
  const accountId = context.values['account-id']
  const confirmed = await confirmRiskyAction(context, {
    action: `remove account ${accountId} from organization ${organizationId}`,
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const intent = await removeIntent(photon, organizationId, accountId)
  const { result: member } = await photon.operations.execute(
    intent,
    undefined,
    async () =>
      await photon.organizations.removeMember(
        organizationId,
        accountId,
        intent.expectedVersion
      )
  )
  photon.output.success(
    member,
    photon.output.style('green', `Removed organization member ${accountId}.`)
  )
}
