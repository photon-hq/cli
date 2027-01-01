import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { apiKeyIdArgument } from '../../../core/photon-id.ts'
import { API_KEY_PERMISSIONS_HELP } from '../../../project/api-contract.ts'
import {
  idempotencyKeyArg,
  ignoredIdempotencyKeyArg,
  yesArg
} from '../../args.ts'
import { beta } from '../../beta.ts'
import { runs, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

export type ApiKeyListParams = PhotonCommandParams

const createArgs = {
  expiresAt: {
    conflicts: 'noExpiry',
    description: 'RFC 3339 expiration timestamp',
    toKebab: true,
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg,
  name: {
    description: 'Descriptive API key name',
    required: true,
    type: 'string'
  },
  noExpiry: {
    conflicts: 'expiresAt',
    default: false,
    description: 'Create a key that does not expire',
    toKebab: true,
    type: 'boolean'
  },
  permission: {
    description: `Permission to grant (repeatable), ${API_KEY_PERMISSIONS_HELP}`,
    multiple: true,
    required: true,
    type: 'string'
  }
} as const

const revokeArgs = {
  'api-key-id': {
    description: 'API key ID to revoke',
    parse: apiKeyIdArgument,
    type: 'positional'
  },
  idempotencyKey: ignoredIdempotencyKeyArg,
  yes: yesArg
} as const

const editArgs = {
  'api-key-id': {
    description: 'API key ID to change',
    parse: apiKeyIdArgument,
    type: 'positional'
  },
  idempotencyKey: ignoredIdempotencyKeyArg,
  name: {
    description: 'New API key name',
    type: 'string'
  },
  permission: {
    description: `Permission the key keeps or gets (repeatable), ${API_KEY_PERMISSIONS_HELP}. The key ends up with exactly these`,
    multiple: true,
    type: 'string'
  }
} as const

const viewArgs = {
  'api-key-id': {
    description: 'API key ID to show',
    parse: apiKeyIdArgument,
    type: 'positional'
  }
} as const

export type ApiKeyCreateParams = PhotonCommandParams<typeof createArgs>
export type ApiKeyEditParams = PhotonCommandParams<typeof editArgs>
export type ApiKeyRevokeParams = PhotonCommandParams<typeof revokeArgs>
export type ApiKeyViewParams = PhotonCommandParams<typeof viewArgs>

const listDefinition = defineWithTypes<ApiKeyListParams>()({
  description: 'List live project API keys',
  name: 'list'
})

const createDefinition = defineWithTypes<ApiKeyCreateParams>()({
  args: createArgs,
  description: 'Create a project API key',
  name: 'create',
  toKebab: true
})

const editDefinition = defineWithTypes<ApiKeyEditParams>()({
  args: editArgs,
  description: 'Change the permissions of a project API key',
  name: 'edit',
  toKebab: true
})

const revokeDefinition = defineWithTypes<ApiKeyRevokeParams>()({
  args: revokeArgs,
  description: 'Revoke a project API key',
  name: 'revoke',
  toKebab: true
})

const viewDefinition = defineWithTypes<ApiKeyViewParams>()({
  args: viewArgs,
  description: 'Show a project API key, including a revoked or expired one',
  name: 'view',
  toKebab: true
})

export const apiKeyCommand = defineWithTypes<PhotonCommandParams>()({
  description: 'Manage project API keys',
  name: 'api-key',
  subCommands: {
    create: tested(
      runs,
      lazyWithTypes<ApiKeyCreateParams>()(
        async () => (await import('./run.ts')).runCreate,
        createDefinition
      )
    ),
    edit: tested(
      runs,
      beta(
        lazyWithTypes<ApiKeyEditParams>()(
          async () => (await import('./run.ts')).runEdit,
          editDefinition
        )
      )
    ),
    list: tested(
      runs,
      lazyWithTypes<ApiKeyListParams>()(
        async () => (await import('./run.ts')).runList,
        listDefinition
      )
    ),
    revoke: tested(
      runs,
      lazyWithTypes<ApiKeyRevokeParams>()(
        async () => (await import('./run.ts')).runRevoke,
        revokeDefinition
      )
    ),
    view: tested(
      runs,
      beta(
        lazyWithTypes<ApiKeyViewParams>()(
          async () => (await import('./run.ts')).runView,
          viewDefinition
        )
      )
    )
  },
  toKebab: true
})
