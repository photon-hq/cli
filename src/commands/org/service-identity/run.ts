import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import {
  previousSecretConsequence,
  previousSecretSeconds
} from '../../../core/previous-secret.ts'
import { boundedText } from '../../../core/validation.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import {
  m2mClientJournalIds,
  SERVICE_IDENTITY_API_KEY_SECRET_WARNING,
  SERVICE_IDENTITY_M2M_CLIENT_SECRET_WARNING,
  serviceIdentityApiKeyDetails,
  serviceIdentityCredentialSecretRotationDetails,
  serviceIdentityM2MClientDetails,
  withDeliveredServiceIdentityCredentialSecret,
  withSafeServiceIdentityApiKeySecret,
  withSafeServiceIdentityM2MClientSecret
} from '../../../organization/presenter.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  ServiceIdentityApiKeyCreateParams,
  ServiceIdentityM2MClientCreateParams,
  ServiceIdentitySecretRotateParams
} from './definition.ts'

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

// A retry with the same --idempotency-key sends the identity version the
// first run read, so Photon answers it as the same request.
const m2mClientCreateIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  serviceIdentityId: string,
  label: string,
  suppliedIdempotencyKey: string | undefined
) => {
  const continued = await photon.operations.continuationIntent(
    'service-identity-m2m-client.create',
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
    kind: 'service-identity-m2m-client.create' as const,
    label,
    organizationId,
    serviceIdentityId
  }
}

// The secret is printed once and never journaled, as an API key's is. The
// record takes the client's IDs once Photon answers and waits until standard
// output has taken the secret, so after a failed write operation view and a
// replay name the client Photon created, without its secret.
export const runM2MClientCreate: CommandRunner<
  ServiceIdentityM2MClientCreateParams
> = async (context) => {
  const { photon } = context.extensions
  const label = boundedText(context.values.label, 'Label', MAXIMUM_LABEL_LENGTH)
  const serviceIdentityId = context.values['service-identity-id']
  const organizationId = await resolveOrganizationId(photon)
  const intent = await m2mClientCreateIntent(
    photon,
    organizationId,
    serviceIdentityId,
    label,
    context.values.idempotencyKey
  )
  const { operationId, result } = await photon.operations.executeAwaitingOutput(
    intent,
    context.values.idempotencyKey,
    async ({ idempotencyKey, updateIntent }) => {
      const client = await photon.organizations.createServiceIdentityM2MClient(
        organizationId,
        serviceIdentityId,
        {
          expectedIdentityVersion: intent.expectedIdentityVersion,
          label: intent.label
        },
        idempotencyKey
      )
      await updateIntent({ ...intent, ...m2mClientJournalIds(client) })
      return withSafeServiceIdentityM2MClientSecret(client)
    }
  )
  const human = serviceIdentityM2MClientDetails(photon.output, result)
  if (result.secret !== null) {
    photon.output.warning(SERVICE_IDENTITY_M2M_CLIENT_SECRET_WARNING)
  }
  await photon.operations.deliverOutput(operationId, () =>
    photon.output.successAndFlush(result, human)
  )
}

// Asks first, as org oauth-client secret rotate does: the replaced secret
// keeps working for --expire-previous-secret-in seconds, one hour by default,
// or stops now with --emergency. The new secret
// is printed once and never journaled; a retry whose answer holds no secret
// fails, since the caller has no working new secret.
export const runSecretRotate: CommandRunner<
  ServiceIdentitySecretRotateParams
> = async (context) => {
  const { photon } = context.extensions
  const serviceIdentityId = context.values['service-identity-id']
  const credentialId = context.values['credential-id']
  const expirePreviousSecretIn = previousSecretSeconds(context.values)
  const organizationId = await resolveOrganizationId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `rotate the secret of M2M client ${credentialId} of Service Identity ${serviceIdentityId}`,
    consequence: previousSecretConsequence(expirePreviousSecretIn),
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const credential = { credentialId, serviceIdentityId }
  const { operationId, result } = await photon.operations.executeAwaitingOutput(
    {
      credentialId,
      expirePreviousSecretIn,
      kind: 'service-identity-credential-secret.rotate',
      organizationId,
      serviceIdentityId
    },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      withDeliveredServiceIdentityCredentialSecret(
        await photon.organizations.rotateServiceIdentityCredentialSecret(
          organizationId,
          serviceIdentityId,
          credentialId,
          expirePreviousSecretIn,
          idempotencyKey
        ),
        credential
      )
  )
  const human = serviceIdentityCredentialSecretRotationDetails(
    photon.output,
    credentialId,
    result.secret,
    expirePreviousSecretIn
  )
  photon.output.warning(SERVICE_IDENTITY_M2M_CLIENT_SECRET_WARNING)
  await photon.operations.deliverOutput(operationId, () =>
    photon.output.successAndFlush(result, human)
  )
}
