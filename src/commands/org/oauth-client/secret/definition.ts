import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { internalCommands } from '#internal'
import { idArgument } from '../../../../core/photon-id.ts'
import {
  emergencyArg,
  expirePreviousSecretInArg,
  idempotencyKeyArg,
  yesArg
} from '../../../args.ts'
import { runs, tested } from '../../../production-test.ts'
import type { PhotonCommandParams } from '../../../types.ts'

const rotateArgs = {
  'client-id': {
    description: 'OAuth client ID',
    parse: idArgument('oauthClient', 'OAuth client ID'),
    type: 'positional'
  },
  emergency: emergencyArg,
  expirePreviousSecretIn: expirePreviousSecretInArg,
  idempotencyKey: idempotencyKeyArg,
  yes: yesArg
} as const

export type OauthSecretRotateParams = PhotonCommandParams<typeof rotateArgs>

const rotateDefinition = defineWithTypes<OauthSecretRotateParams>()({
  args: rotateArgs,
  description: "Replace the OAuth client's secret with a new one",
  name: 'rotate'
})

export const oauthSecretCommand = defineWithTypes<PhotonCommandParams>()({
  description: 'Manage the OAuth client secret',
  name: 'secret',
  subCommands: {
    ...internalCommands['org oauth-client secret'],
    rotate: tested(
      runs,
      lazyWithTypes<OauthSecretRotateParams>()(
        async () => (await import('./run.ts')).runRotate,
        rotateDefinition
      )
    )
  },
  toKebab: true
})
