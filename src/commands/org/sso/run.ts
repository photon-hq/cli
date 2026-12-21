import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { CliError, copyCliError } from '../../../core/errors.ts'
import type { CliOutput } from '../../../core/output.ts'
import {
  type CommandRun,
  detail,
  inert,
  rerunCommand
} from '../../../core/presenter.ts'
import { CLI_NAME } from '../../../meta.ts'
import { resolveOrganizationId } from '../../../organization/command-helpers.ts'
import type {
  SsoQuote,
  SsoSubscription
} from '../../../organization/service.ts'
import { withPromotionCode } from '../../../project/presenter.ts'
import { boundedLength } from '../../generated-command.ts'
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
const PROMOTION_CODE_REJECTED = 'promotion_code_rejected'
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
    { label: 'Failure', value: subscription.failureCode },
    { label: 'Failure detail', value: subscription.failureDetail }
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

const failureOf = (subscription: SsoSubscription): string => {
  const code = subscription.failureCode ?? 'Photon gave no reason'
  return subscription.failureDetail === null
    ? code
    : `${code} (${subscription.failureDetail})`
}

// Any other state the wait ended in, with the failure Photon recorded on it.
const endedIn = (subscription: SsoSubscription): string => {
  const reported = [
    subscription.failureCode,
    subscription.failureDetail === null
      ? null
      : `(${subscription.failureDetail})`
  ].filter((part) => part !== null)
  return reported.length === 0
    ? `The subscription is ${subscription.state}.`
    : `The subscription is ${subscription.state}: ${reported.join(' ')}.`
}

interface NextStep {
  description: string
  run: string
}

// The same subscribe for the same organization, asking again: without --yes,
// and without the --idempotency-key, so the new purchase gets a new one.
const subscribeAgain = (
  command: CommandRun,
  organizationId: string,
  without: readonly string[] = []
): string =>
  rerunCommand(command, {
    append: [],
    scope: { org: organizationId },
    without: ['idempotencyKey', 'yes', ...without]
  })

// A refused code ends the purchase. A new one goes without it or with
// another, under a new idempotency key.
const afterRefusedCode = (
  command: CommandRun,
  organizationId: string
): NextStep[] => {
  const withoutCode = subscribeAgain(command, organizationId, ['promotionCode'])
  return [
    { description: 'Subscribe without the promotion code', run: withoutCode },
    {
      description: 'Or with another promotion code',
      run: `${withoutCode} --promotion-code <code>`
    }
  ]
}

// The wait succeeds only in a state the command asked for, as AWS CLI
// waiters and kubectl wait do. A subscription that needs attention failed to
// charge or to cancel: failureCode says why, and failureDetail, when Photon
// gives one, says more.
const settled = (
  subscription: SsoSubscription,
  wanted: readonly SsoSubscription['state'][],
  failed: string,
  organizationId: string,
  refusedCode: () => NextStep[] = () => []
): SsoSubscription => {
  if (wanted.includes(subscription.state)) {
    return subscription
  }
  const needsAttention = subscription.state === NEEDS_ATTENTION
  throw new CliError('SSO_SUBSCRIPTION_FAILED', failed, {
    detail: needsAttention
      ? `The subscription needs attention: ${failureOf(subscription)}.`
      : endedIn(subscription),
    next: [
      ...(needsAttention && subscription.failureCode === PROMOTION_CODE_REJECTED
        ? refusedCode()
        : []),
      {
        description: 'See the subscription',
        run: `${CLI_NAME} org sso subscription --org ${organizationId}`
      }
    ],
    reason: subscription.failureCode ?? subscription.state
  })
}

const REFUSED_CODE =
  " A refused code ends the purchase, and the subscription's failure detail says why."

/** --promotion-code as the contract takes it: at least one character. */
const validatePromotionCode = (value: string | undefined) =>
  value === undefined
    ? undefined
    : boundedLength({ minLength: 1 }, '--promotion-code')(value)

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
  suppliedIdempotencyKey: string | undefined,
  promotionCode: string | undefined
) => {
  const recorded = await photon.operations.continuationIntent(
    'organization-sso.subscribe',
    suppliedIdempotencyKey,
    (intent) =>
      intent.organizationId === organizationId &&
      intent.promotionCode === promotionCode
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
      organizationId,
      ...(promotionCode === undefined ? {} : { promotionCode })
    }
  }
}

// A changed price is a 409: nothing was charged, and a new run, with the
// same promotion code, reads the new quote.
const quoteChanged = (error: unknown, subscribe: string): unknown =>
  error instanceof CliError && error.code === 'ORGANIZATION_VERSION_CONFLICT'
    ? copyCliError(error, {
        detail:
          'The SSO price or billing period changed since Photon quoted it, so nothing was charged.',
        next: [
          {
            description: 'See the new price and subscribe again',
            run: subscribe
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
  const promotionCode = validatePromotionCode(context.values.promotionCode)
  const organizationId = await resolveOrganizationId(photon)
  const quote = await subscribeIntent(
    photon,
    organizationId,
    context.values.idempotencyKey,
    promotionCode
  )
  if ('subscribed' in quote) {
    if (promotionCode !== undefined) {
      photon.output.warning(
        `The organization is already subscribed, so this run didn't redeem promotion code ${promotionCode}.`
      )
    }
    photon.output.success(quote.subscribed, [
      inert(`Organization ${organizationId} is already subscribed to SSO.`),
      ...subscriptionDetails(photon.output, quote.subscribed)
    ])
    return
  }
  const { intent } = quote
  const price = `${intent.expectedAmount} ${intent.expectedCurrency.toUpperCase()}`
  const confirmed = await confirmRiskyAction(context, {
    action: `subscribe ${await organizationLabel(photon, organizationId)} to SSO for ${price} a month${withPromotionCode(intent.promotionCode)}`,
    consequence: `It's billed monthly in advance, and the first charge is prorated to the end of the period on ${intent.expectedCurrentPeriodEnd}.${intent.promotionCode === undefined ? '' : REFUSED_CODE}`,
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
              expectedCurrentPeriodEnd: intent.expectedCurrentPeriodEnd,
              ...(intent.promotionCode === undefined
                ? {}
                : { promotionCode: intent.promotionCode })
            },
            idempotencyKey
          )
      )
    ).result
  } catch (error) {
    throw quoteChanged(error, subscribeAgain(context, organizationId))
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
    'Photon could not start the SSO subscription.',
    organizationId,
    () => afterRefusedCode(context, organizationId)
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
    'Photon could not cancel the SSO subscription.',
    organizationId
  )
  photon.output.success(subscription, [
    photon.output.style(
      'green',
      "Cancelled the organization's SSO subscription."
    ),
    ...subscriptionDetails(photon.output, subscription)
  ])
}
