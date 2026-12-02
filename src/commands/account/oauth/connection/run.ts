import type { CommandRunner } from 'gunshi'
import { presentList, table } from '../../../../core/presenter.ts'
import { validateOauthGrantListInput } from '../../../../oauth/validation.ts'
import { cancelled, confirmRiskyAction } from '../../../helpers.ts'
import { renamedWarning } from '../../../moved.ts'
import type {
  OauthConnectionListParams,
  OauthConnectionRevokeParams
} from './definition.ts'

export const runList: CommandRunner<OauthConnectionListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const { after: oldPageToken } = context.values
  if (oldPageToken !== undefined) {
    photon.output.warning(
      renamedWarning(
        ['account', 'oauth', 'connection', 'list', '--after'],
        ['account', 'oauth', 'connection', 'list', '--page-token']
      )
    )
  }
  const query = validateOauthGrantListInput({
    limit: context.values.limit,
    pageToken: context.values.pageToken ?? oldPageToken
  })
  const result = await photon.oauth.listConnections(query)
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No connected OAuth applications found.',
    items: result.grants,
    lines: table(
      photon.output,
      ['GRANT ID', 'NAME', 'CLIENT ID', 'SCOPES', 'PROJECTS'],
      result.grants.map(({ client, id, projectScope, scopes }) => [
        { style: 'cyan', text: id },
        client.name ?? { style: 'dim', text: '—' },
        client.id,
        scopes.join(', '),
        projectScope.mode === 'all' ? 'all' : projectScope.projectIds.join(', ')
      ])
    ),
    page: {
      command: context,
      inDocument: true,
      token: result.nextPageToken ?? undefined
    }
  })
}

export const runRevoke: CommandRunner<OauthConnectionRevokeParams> = async (
  context
) => {
  const { photon } = context.extensions
  const grantId = context.values['grant-id']
  const confirmed = await confirmRiskyAction(context, {
    action: `revoke OAuth connection ${grantId}`,
    consequence:
      'The application will lose access until it is authorized again.'
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  await photon.oauth.revokeConnection(grantId)
  photon.output.success(
    { grantId, revoked: true },
    photon.output.style('green', `Revoked OAuth connection ${grantId}.`)
  )
}
