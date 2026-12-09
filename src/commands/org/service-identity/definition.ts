import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument, validateOpaqueId } from '../../../core/photon-id.ts'
import {
  emergencyArg,
  expirePreviousSecretInArg,
  idempotencyKeyArg,
  yesArg
} from '../../args.ts'
import { beta } from '../../beta.ts'
import { skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type GroupParams = PhotonCommandParams

const SERVICE_IDENTITY_NEEDS =
  'needs a Service Identity, and the API has no way to remove one the test creates'

const serviceIdentityIdArg = {
  description: "The Service Identity's ID, pho_si_…",
  parse: (value: string) => validateOpaqueId(value, 'Service Identity ID'),
  type: 'positional'
} as const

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
  'service-identity-id': serviceIdentityIdArg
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

const m2mClientCreateArgs = {
  idempotencyKey: {
    ...idempotencyKeyArg,
    description:
      'Identify or continue the same logical request, as a UUID. A retry with the same key gets the client without its secret.'
  },
  label: {
    description: 'Your name for the M2M client, 1 to 256 characters',
    required: true,
    type: 'string'
  },
  'service-identity-id': serviceIdentityIdArg
} as const

export type ServiceIdentityM2MClientCreateParams = PhotonCommandParams<
  typeof m2mClientCreateArgs
>

const m2mClientCreateDefinition =
  defineWithTypes<ServiceIdentityM2MClientCreateParams>()({
    args: m2mClientCreateArgs,
    description:
      'Create an M2M client that acts as a Service Identity, and show its secret once',
    name: 'create',
    toKebab: true
  })

// The Service Identity comes before its credential, as in the API's path.
// biome-ignore assist/source/useSortedKeys: Gunshi reads positionals in the order they are declared.
const secretRotateArgs = {
  'service-identity-id': serviceIdentityIdArg,
  'credential-id': {
    description: "The M2M client's credential ID, pho_scred_…",
    parse: idArgument('serviceCredential', 'Credential ID'),
    type: 'positional'
  },
  emergency: emergencyArg,
  expirePreviousSecretIn: expirePreviousSecretInArg,
  idempotencyKey: {
    ...idempotencyKeyArg,
    description:
      'Identify or continue the same logical request, as a UUID. A retry with the same key rotates nothing and gets no secret.'
  },
  yes: yesArg
} as const

export type ServiceIdentitySecretRotateParams = PhotonCommandParams<
  typeof secretRotateArgs
>

const secretRotateDefinition =
  defineWithTypes<ServiceIdentitySecretRotateParams>()({
    args: secretRotateArgs,
    description: "Replace an M2M client's secret with a new one, shown once",
    name: 'rotate',
    toKebab: true
  })

const apiKeyCommand = defineWithTypes<GroupParams>()({
  description: "Create a Service Identity's API keys",
  name: 'api-key',
  subCommands: {
    create: tested(
      skip(SERVICE_IDENTITY_NEEDS),
      beta(
        lazyWithTypes<ServiceIdentityApiKeyCreateParams>()(
          async () => (await import('./run.ts')).runApiKeyCreate,
          apiKeyCreateDefinition
        )
      )
    )
  }
})

const m2mClientCommand = defineWithTypes<GroupParams>()({
  description: "Create a Service Identity's M2M clients",
  name: 'm2m-client',
  subCommands: {
    create: tested(
      skip(SERVICE_IDENTITY_NEEDS),
      beta(
        lazyWithTypes<ServiceIdentityM2MClientCreateParams>()(
          async () => (await import('./run.ts')).runM2MClientCreate,
          m2mClientCreateDefinition
        )
      )
    )
  }
})

// The generated revoke-previous joins this group.
const secretCommand = defineWithTypes<GroupParams>()({
  description: "Manage an M2M client's secret",
  name: 'secret',
  subCommands: {
    rotate: tested(
      skip(SERVICE_IDENTITY_NEEDS),
      beta(
        lazyWithTypes<ServiceIdentitySecretRotateParams>()(
          async () => (await import('./run.ts')).runSecretRotate,
          secretRotateDefinition
        )
      )
    )
  }
})

// The generated credential commands join this group.
const credentialCommand = defineWithTypes<GroupParams>()({
  description: "Manage a Service Identity's credentials",
  name: 'credential',
  subCommands: {
    'api-key': apiKeyCommand,
    'm2m-client': m2mClientCommand,
    secret: secretCommand
  }
})

// The generated Service Identity commands join this group.
export const orgServiceIdentityCommand = defineWithTypes<GroupParams>()({
  description: 'Manage machine identities for the organization',
  name: 'service-identity',
  subCommands: { credential: credentialCommand }
})
