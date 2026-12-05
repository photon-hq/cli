import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { boundedText } from '../../../core/validation.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import {
  SERVICE_IDENTITY_API_KEY_SECRET_WARNING,
  serviceIdentityApiKeyDetails,
  withSafeServiceIdentityApiKeySecret
} from '../../../organization/presenter.ts'
import type { ServiceIdentityApiKeyCreateParams } from './definition.ts'

const MAXIMUM_LABEL_LENGTH = 256

// A retry with the same --idempotency-key sends the identity version the
// first run read, so Photon answers it as the same request.
const apiKeyCreateIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  serviceIdentityId: string,
  label: string,
  suppliedIdempotencyKey: string | undefined
) => {
  const continued = await photon.operations.continuationIntent(
    'service-identity-api-key.create',
    suppliedIdempotencyKey,
    (intent) =>
      intent.organizationId === organizationId &&
      intent.serviceIdentityId === serviceIdentityId &&
      intent.label === label
  )
  if (continued !== undefined) {
    return continued
  }
  const identity = await photon.organizations.getServiceIdentity(
    organizationId,
    serviceIdentityId
  )
  return {
    expectedIdentityVersion: identity.version,
    kind: 'service-identity-api-key.create' as const,
    label,
    organizationId,
    serviceIdentityId
  }
}

// The key is printed once and never journaled. The record waits until
// standard output has taken it, so after a failed write a replay names the key
// Photon created, without its secret.
export const runApiKeyCreate: CommandRunner<
  ServiceIdentityApiKeyCreateParams
> = async (context) => {
  const { photon } = context.extensions
  const label = boundedText(context.values.label, 'Label', MAXIMUM_LABEL_LENGTH)
  const serviceIdentityId = context.values['service-identity-id']
  const organizationId = await resolveOrganizationId(photon)
  const intent = await apiKeyCreateIntent(
    photon,
    organizationId,
    serviceIdentityId,
    label,
    context.values.idempotencyKey
  )
  const { operationId, result } = await photon.operations.executeAwaitingOutput(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      withSafeServiceIdentityApiKeySecret(
        await photon.organizations.createServiceIdentityApiKey(
          organizationId,
          serviceIdentityId,
          {
            expectedIdentityVersion: intent.expectedIdentityVersion,
            label: intent.label
          },
          idempotencyKey
        )
      )
  )
  const human = serviceIdentityApiKeyDetails(photon.output, result)
  if (result.secret !== null) {
    photon.output.warning(SERVICE_IDENTITY_API_KEY_SECRET_WARNING)
  }
  await photon.operations.deliverOutput(operationId, () =>
    photon.output.successAndFlush(result, human)
  )
}
