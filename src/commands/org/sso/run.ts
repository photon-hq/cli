import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { CliError, copyCliError } from '../../../core/errors.ts'
import type { CliOutput } from '../../../core/output.ts'
import { detail, inert } from '../../../core/presenter.ts'
import { CLI_NAME } from '../../../meta.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import type {
  SsoQuote,
  SsoSubscription
} from '../../../organization/service.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  OrgSsoSubscribeParams,
  OrgSsoUnsubscribeParams
} from './definition.ts'

// The subscription's states while Photon charges, or cancels, it. Location
// names the subscription, read until its state is neither.
const SUBSCRIBING = 'subscribing'
const SUBSCRIBED = 'subscribed'
const CANCELLING = 'cancellation_pending'
const NEEDS_ATTENTION = 'needs_attention'
const CANCELLED: readonly SsoSubscription['state'][] = [
  'cancel_scheduled',
  'cancelled'
]

type Settling = SsoSubscription & {
  state: typeof CANCELLING | typeof SUBSCRIBING
}

const subscriptionDetails = (
  output: CliOutput,
  subscription: SsoSubscription
): string[] =>
  detail(output, 'SSO subscription', [
    { label: 'State', value: subscription.state },
    {
      label: 'Price',
      value: `${subscription.amount} ${subscription.currency.toUpperCase()}, billed ${subscription.interval}`
    },
    { label: 'Period ends', value: subscription.currentPeriodEnd },
    { label: 'Next renewal', value: subscription.nextRenewalAt },
    { label: 'Cancels at', value: subscription.cancelsAt },
    { label: 'Can set up SSO', value: subscription.canConfigure },
    { label: 'Failure', value: subscription.failureCode }
  ])

const settle = async (
  photon: PhotonCommandServices,
  organizationId: string
): Promise<SsoSubscription> =>
  await photon.api.poll({
    initial: await photon.organizations.getSsoSubscription(organizationId),
    isPending: (subscription: SsoSubscription): subscription is Settling =>
      subscription.state === SUBSCRIBING || subscription.state === CANCELLING,
    poll: async () =>
      await photon.organizations.getSsoSubscription(organizationId)
  })

// The wait succeeds only in a state the command asked for, as AWS CLI
// waiters and kubectl wait do. A subscription that needs attention failed to
// charge or to cancel, and failureCode says why.
const settled = (
  subscription: SsoSubscription,
  wanted: readonly SsoSubscription['state'][],
  failed: string
): SsoSubscription => {
  if (wanted.includes(subscription.state)) {
    return subscription
  }
  throw new CliError('SSO_SUBSCRIPTION_FAILED', failed, {
    detail:
      subscription.state === NEEDS_ATTENTION
        ? `The subscription needs attention: ${subscription.failureCode ?? 'Photon gave no reason'}.`
        : `The subscription is ${subscription.state}.`,
    next: [
      {
        description: 'See the subscription',
        run: `${CLI_NAME} org sso subscription`
      }
    ],
    reason: subscription.failureCode ?? subscription.state
  })
}

const paymentMethodRequired = (): CliError =>
  new CliError(
    'PAYMENT_METHOD_REQUIRED',
    'Add a payment card to the organization before subscribing to SSO.',
    {
      next: [
        {
          description: 'Add a card',
          run: `${CLI_NAME} org billing payment-method setup`
        }
      ]
    }
  )

const quoteOf = (subscription: SsoSubscription): SsoQuote => ({
  expectedAmount: subscription.amount,
  expectedCurrency: subscription.currency,
  expectedCurrentPeriodEnd: subscription.currentPeriodEnd
})

// The quote a retry with the same --idempotency-key recorded, or the one
// Photon quotes now. A live subscription is returned as it is, because
// subscribing again changes nothing.
const subscribeIntent = async (
  photon: PhotonCommandServices,
  organizationId: string,
  suppliedIdempotencyKey: string | undefined
) => {
  const recorded = await photon.operations.continuationIntent(
    'organization-sso.subscribe',
    suppliedIdempotencyKey,
    (intent) => intent.organizationId === organizationId
  )
  if (recorded !== undefined) {
    return { intent: recorded }
  }
  const subscription =
    await photon.organizations.getSsoSubscription(organizationId)
  if (subscription.state === SUBSCRIBED) {
    return { subscribed: subscription }
  }
  if (subscription.paymentMethodRequired) {
    throw paymentMethodRequired()
  }
  return {
    intent: {
      ...quoteOf(subscription),
      kind: 'organization-sso.subscribe' as const,
      organizationId
    }
  }
}

// A changed price is a 409: nothing was charged, and a new run reads the new
// quote.
const quoteChanged = (error: unknown): unknown =>
  error instanceof CliError && error.code === 'ORGANIZATION_VERSION_CONFLICT'
    ? copyCliError(error, {
        detail:
          'The SSO price or billing period changed since Photon quoted it, so nothing was charged.',
        next: [
          {
            description: 'See the new price and subscribe again',
            run: `${CLI_NAME} org sso subscribe`
          }
        ]
      })
    : error

const organizationLabel = async (
  photon: PhotonCommandServices,
  organizationId: string
): Promise<string> => {
  const organization = await photon.organizations.get(organizationId)
  return `organization "${organization.name}" (${organizationId})`
}

export const runSubscribe: CommandRunner<OrgSsoSubscribeParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const quote = await subscribeIntent(
    photon,
    organizationId,
    context.values.idempotencyKey
  )
  if ('subscribed' in quote) {
    photon.output.success(quote.subscribed, [
      inert(`Organization ${organizationId} is already subscribed to SSO.`),
      ...subscriptionDetails(photon.output, quote.subscribed)
    ])
    return
  }
  const { intent } = quote
  const price = `${intent.expectedAmount} ${intent.expectedCurrency.toUpperCase()}`
  const confirmed = await confirmRiskyAction(context, {
    action: `subscribe ${await organizationLabel(photon, organizationId)} to SSO for ${price} a month`,
    consequence: `It's billed monthly in advance, and the first charge is prorated to the end of the period on ${intent.expectedCurrentPeriodEnd}.`,
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  let accepted: Awaited<
    ReturnType<PhotonCommandServices['organizations']['subscribeSso']>
  >
  try {
    accepted = (
      await photon.operations.execute(
        intent,
        context.values.idempotencyKey,
        async ({ idempotencyKey }) =>
          await photon.organizations.subscribeSso(
            organizationId,
            {
              expectedAmount: intent.expectedAmount,
              expectedCurrency: intent.expectedCurrency,
              expectedCurrentPeriodEnd: intent.expectedCurrentPeriodEnd
            },
            idempotencyKey
          )
      )
    ).result
  } catch (error) {
    throw quoteChanged(error)
  }
  if (context.values.wait === false) {
    photon.output.success(
      accepted,
      inert(
        `Photon accepted the SSO subscription. See it with "${CLI_NAME} org sso subscription".`
      )
    )
    return
  }
  const subscription = settled(
    await settle(photon, organizationId),
    [SUBSCRIBED],
    'Photon could not start the SSO subscription.'
  )
  photon.output.success(subscription, [
    photon.output.style('green', 'Subscribed the organization to SSO.'),
    ...subscriptionDetails(photon.output, subscription)
  ])
}

// SSO has to be turned off first; Photon answers 409 while it is required.
const ssoStillOn = (error: unknown): unknown =>
  error instanceof CliError && error.code === 'ORGANIZATION_SSO_ENABLED'
    ? copyCliError(error, {
        next: [
          {
            description: 'Turn SSO off first',
            run: `${CLI_NAME} org sso disable --expected-version <version>`
          },
          {
            description: 'See the SSO configuration and its version',
            run: `${CLI_NAME} org sso view`
          }
        ]
      })
    : error

export const runUnsubscribe: CommandRunner<OrgSsoUnsubscribeParams> = async (
  context
) => {
  const { photon } = context.extensions
  const organizationId = await resolveOrganizationId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `cancel the SSO subscription of ${await organizationLabel(photon, organizationId)}`,
    consequence:
      'SSO setup closes, and the unused days become organization credit.',
    scope: { org: organizationId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  let accepted: Awaited<
    ReturnType<PhotonCommandServices['organizations']['cancelSsoSubscription']>
  >
  try {
    accepted = (
      await photon.operations.execute(
        { kind: 'organization-sso.unsubscribe', organizationId },
        context.values.idempotencyKey,
        async ({ idempotencyKey }) =>
          await photon.organizations.cancelSsoSubscription(
            organizationId,
            idempotencyKey
          )
      )
    ).result
  } catch (error) {
    throw ssoStillOn(error)
  }
  if (context.values.wait === false) {
    photon.output.success(
      accepted,
      inert(
        `Photon accepted the cancellation. See it with "${CLI_NAME} org sso subscription".`
      )
    )
    return
  }
  const subscription = settled(
    await settle(photon, organizationId),
    CANCELLED,
    'Photon could not cancel the SSO subscription.'
  )
  photon.output.success(subscription, [
    photon.output.style(
      'green',
      "Cancelled the organization's SSO subscription."
    ),
    ...subscriptionDetails(photon.output, subscription)
  ])
}
