import type { CommandRunner } from 'gunshi'
import { detail } from '../../../../core/presenter.ts'
import {
  previousSecretConsequence,
  previousSecretLifetime,
  previousSecretSeconds
} from '../../../../core/previous-secret.ts'
import {
  OAUTH_SECRET_WARNING,
  withDeliveredOauthClientSecret
} from '../../../../oauth/presenter.ts'
import { validateOauthIdempotencyKey } from '../../../../oauth/validation.ts'
import { resolveOrganizationId } from '../../../../organization/command-helpers.ts'
import { cancelled, confirmRiskyAction } from '../../../helpers.ts'
import type { OauthSecretRotateParams } from './definition.ts'

export const runRotate: CommandRunner<OauthSecretRotateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  const expirePreviousSecretIn = previousSecretSeconds(context.values)
  const organizationId = await resolveOrganizationId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `rotate the secret of OAuth client ${clientId}`,
    consequence: previousSecretConsequence(expirePreviousSecretIn),
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const result = withDeliveredOauthClientSecret(
    await photon.oauth.rotateClientSecret(
      organizationId,
      clientId,
      expirePreviousSecretIn,
      validateOauthIdempotencyKey(context.values.idempotencyKey)
    ),
    clientId
  )
  photon.output.warning(OAUTH_SECRET_WARNING)
  photon.output.success(
    result,
    detail(photon.output, 'Rotated secret', [
      { label: 'Secret', value: result.secret },
      {
        label: 'Previous secret',
        value: previousSecretLifetime(expirePreviousSecretIn)
      }
    ])
  )
}
