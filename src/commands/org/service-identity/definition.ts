import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { validateOpaqueId } from '../../../core/photon-id.ts'
import { idempotencyKeyArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type GroupParams = PhotonCommandParams

const apiKeyCreateArgs = {
  idempotencyKey: {
    ...idempotencyKeyArg,
    description:
      'Identify or continue the same logical request, as a UUID. A retry with the same key gets the key without its secret.'
  },
  label: {
    description: 'Your name for the key, 1 to 256 characters',
    required: true,
    type: 'string'
  },
  'service-identity-id': {
    description: "The Service Identity's ID, pho_si_…",
    parse: (value: string) => validateOpaqueId(value, 'Service Identity ID'),
    type: 'positional'
  }
} as const

export type ServiceIdentityApiKeyCreateParams = PhotonCommandParams<
  typeof apiKeyCreateArgs
>

const apiKeyCreateDefinition =
  defineWithTypes<ServiceIdentityApiKeyCreateParams>()({
    args: apiKeyCreateArgs,
    description:
      'Create an API key that acts as a Service Identity, and show it once',
    name: 'create',
    toKebab: true
  })

const apiKeyCommand = defineWithTypes<GroupParams>()({
  description: "Create a Service Identity's API keys",
  name: 'api-key',
  subCommands: {
    create: tested(
      skip(
        "creates a Service Identity API key, which the CLI can't delete yet"
      ),
      beta(
        lazyWithTypes<ServiceIdentityApiKeyCreateParams>()(
          async () => (await import('./run.ts')).runApiKeyCreate,
          apiKeyCreateDefinition
        )
      )
    )
  }
})

// The generated credential commands join this group.
const credentialCommand = defineWithTypes<GroupParams>()({
  description: "Manage a Service Identity's credentials",
  name: 'credential',
  subCommands: { 'api-key': apiKeyCommand }
})

// The generated Service Identity commands join this group.
export const orgServiceIdentityCommand = defineWithTypes<GroupParams>()({
  description: 'Manage machine identities for the organization',
  name: 'service-identity',
  subCommands: { credential: credentialCommand }
})
