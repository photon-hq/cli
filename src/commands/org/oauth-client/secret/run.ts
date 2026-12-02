import type { CommandRunner } from 'gunshi'
import { detail } from '../../../../core/presenter.ts'
import {
  OAUTH_SECRET_WARNING,
  withDeliveredOauthClientSecret
} from '../../../../oauth/presenter.ts'
import { validateOauthIdempotencyKey } from '../../../../oauth/validation.ts'
import { resolveOrganizationId } from '../../../../organization/command-helpers.ts'
import { cancelled, confirmRiskyAction } from '../../../helpers.ts'
import type { OauthSecretRotateParams } from './definition.ts'

const PREVIOUS_SECRET_GRACE_SECONDS = 3600

export const runRotate: CommandRunner<OauthSecretRotateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const clientId = context.values['client-id']
  const emergency = context.values.emergency ?? false
  const organizationId = await resolveOrganizationId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `rotate the secret of OAuth client ${clientId}`,
    consequence: emergency
      ? 'The current secret stops working now.'
      : 'The current secret keeps working for one hour.',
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
      emergency ? 0 : PREVIOUS_SECRET_GRACE_SECONDS,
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
        value: emergency ? 'stopped now' : 'works for one hour'
      }
    ])
  )
}
