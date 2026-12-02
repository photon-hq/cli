import type { CommandRunner } from 'gunshi'
import { presentList, table } from '../../../../core/presenter.ts'
import {
  oauthScopeDescription,
  oauthScopeName
} from '../../../../oauth/scope-catalog.ts'
import type { PhotonCommandParams } from '../../../types.ts'

type OauthScopeListParams = PhotonCommandParams

export const runList: CommandRunner<OauthScopeListParams> = async (context) => {
  const { photon } = context.extensions
  const catalog = await photon.oauth.listScopes()
  const described = catalog.scopes.some(
    (scope) => oauthScopeDescription(scope) !== undefined
  )
  presentList(photon.output, {
    document: catalog,
    emptyMessage: 'Photon advertises no OAuth scopes.',
    items: catalog.scopes,
    lines: table(
      photon.output,
      described ? ['SCOPE', 'DESCRIPTION'] : ['SCOPE'],
      catalog.scopes.map((scope) =>
        described
          ? [
              oauthScopeName(scope),
              oauthScopeDescription(scope) ?? { style: 'dim', text: '—' }
            ]
          : [oauthScopeName(scope)]
      )
    )
  })
}
