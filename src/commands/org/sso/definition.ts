import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idempotencyKeyArg, yesArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { waitArg } from '../../generated-command.ts'
import { skip, tested } from '../../production-test.ts'
import { promotionCodeArg } from '../../project/args.ts'
import type { PhotonCommandParams } from '../../types.ts'

type OrgSsoParams = PhotonCommandParams

const subscriptionArgs = {
  idempotencyKey: idempotencyKeyArg,
  wait: waitArg,
  yes: yesArg
} as const

const subscribeArgs = {
  ...subscriptionArgs,
  promotionCode: promotionCodeArg
} as const

export type OrgSsoSubscribeParams = PhotonCommandParams<typeof subscribeArgs>
export type OrgSsoUnsubscribeParams = PhotonCommandParams<
  typeof subscriptionArgs
>

const subscribeDefinition = defineWithTypes<OrgSsoSubscribeParams>()({
  args: subscribeArgs,
  description: 'Subscribe the organization to SSO at the price Photon quotes',
  name: 'subscribe',
  toKebab: true
})

const unsubscribeDefinition = defineWithTypes<OrgSsoUnsubscribeParams>()({
  args: subscriptionArgs,
  description: "Cancel the organization's SSO subscription",
  name: 'unsubscribe',
  toKebab: true
})

// The generated SSO commands join this group.
export const orgSsoCommand = defineWithTypes<OrgSsoParams>()({
  description: 'Set up and manage single sign-on',
  name: 'sso',
  subCommands: {
    subscribe: tested(
      skip('charges the test organization for SSO every month'),
      beta(
        lazyWithTypes<OrgSsoSubscribeParams>()(
          async () => (await import('./run.ts')).runSubscribe,
          subscribeDefinition
        )
      )
    ),
    unsubscribe: tested(
      skip('needs an organization subscribed to SSO'),
      beta(
        lazyWithTypes<OrgSsoUnsubscribeParams>()(
          async () => (await import('./run.ts')).runUnsubscribe,
          unsubscribeDefinition
        )
      )
    )
  }
})
