import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { CliError } from '../../../core/errors.ts'
import { detail, inert, presentList, table } from '../../../core/presenter.ts'
import { CLI_NAME } from '../../../meta.ts'
import { billingRejection } from '../../../operation/service.ts'
import {
  readRemovalFees,
  resolveProjectId
} from '../../../project/command-helpers.ts'
import {
  formatCents,
  paymentActionMessage,
  withPromotionCode
} from '../../../project/presenter.ts'
import {
  planChangeRemovalFeeConsequence,
  type RemovalFees,
  releasesDedicatedImessageLines
} from '../../../project/removal-fee.ts'
import {
  type BillingPaymentAction,
  type BillingPlan,
  type SettledBillingOperation,
  subscriptionNotFound
} from '../../../project/service.ts'
import {
  validateBillingCategory,
  validateBillingPlanCode,
  validatePagination,
  validatePromotionCode
} from '../../../project/validation.ts'
import {
  type ConfirmingCommand,
  cancelled,
  confirmRiskyAction
} from '../../helpers.ts'
import type { PhotonCommandParams } from '../../types.ts'
import type {
  BillingOperationViewParams,
  InvoiceListParams,
  PlanPurchaseParams,
  SubscriptionCancelParams,
  SubscriptionResumeParams
} from './definition.ts'

type BillingOverviewParams = PhotonCommandParams

const releasedCharges = new Intl.ListFormat('en', { type: 'conjunction' })

export const runOverview: CommandRunner<BillingOverviewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const [{ subscriptions }, { usage }] = await Promise.all([
    photon.projects.listSubscriptions(projectId),
    photon.projects.getBillingUsage(projectId)
  ])
  const entitlements = subscriptions.flatMap((subscription) =>
    subscription.entitlements.map((entitlement) => [
      subscription.category,
      entitlement.featureKey,
      entitlement.value
    ])
  )
  photon.output.success({ billing: { subscriptions, usage } }, [
    photon.output.style('bold', 'Subscriptions'),
    ...table(
      photon.output,
      ['CATEGORY', 'PLAN', 'STANDING', 'PERIOD END', 'SCHEDULED'],
      subscriptions.map((subscription) => {
        const scheduled = subscription.scheduledPlanChange
        const periodEnd = usage.find(
          (entry) => entry.subscriptionId === subscription.id
        )?.currentPeriodEnd
        return [
          subscription.category,
          subscription.planId,
          String(subscription.standing),
          { style: 'dim', text: periodEnd ?? '—' },
          scheduled === null
            ? { style: 'dim', text: '—' }
            : `${scheduled.planId} on ${scheduled.effectiveAt}`
        ]
      }),
      'No subscriptions found.'
    ),
    '',
    photon.output.style('bold', 'Entitlements'),
    ...table(
      photon.output,
      ['CATEGORY', 'FEATURE', 'VALUE'],
      entitlements,
      'No entitlements found.'
    ),
    '',
    photon.output.style('bold', 'Usage'),
    ...table(
      photon.output,
      ['CATEGORY', 'METRIC', 'UNITS', 'AMOUNT', 'CURRENCY'],
      usage.flatMap((entry) =>
        entry.items.map((item) => [
          entry.category,
          item.metricCode,
          item.units.toString(),
          formatCents(item.amountCents),
          entry.currency
        ])
      ),
      'No usage found.'
    )
  ])
}

export const runInvoiceList: CommandRunner<InvoiceListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const result = await photon.projects.listInvoices(
    projectId,
    validatePagination(context.values.limit, context.values.pageToken)
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No invoices found.',
    items: result.invoices,
    lines: table(
      photon.output,
      ['NUMBER', 'INVOICE ID', 'STATUS', 'TOTAL', 'CURRENCY', 'ISSUED'],
      result.invoices.map((invoice) => [
        invoice.number,
        { style: 'cyan', text: invoice.id },
        String(invoice.status),
        formatCents(invoice.totalCents),
        invoice.currency,
        { style: 'dim', text: invoice.issuedAt ?? '—' }
      ])
    ),
    page: {
      command: context,
      inDocument: true,
      scope: { project: projectId },
      token: result.nextPageToken
    }
  })
}

// When a plan change takes effect: a time for one the API scheduled.
const effectiveAtOf = (operation: SettledBillingOperation): string | null => {
  const { response } = operation
  return response?.type === 'subscription.change_plan'
    ? response.effectiveAt
    : null
}

// While a billing operation waits for a person to confirm its payment, the
// command keeps waiting, as the API asks, and says once where they confirm it.
const paymentActionWarning =
  (photon: PhotonCommandServices) =>
  (action: BillingPaymentAction): void => {
    photon.output.warning(paymentActionMessage(action))
  }

export const runOperationView: CommandRunner<
  BillingOperationViewParams
> = async (context) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const operation = await photon.output.withLoading(
    'Waiting for the billing operation to finish…',
    async () => {
      const initial = await photon.projects.getBillingOperation(
        projectId,
        context.values['operation-id']
      )
      return await photon.projects.pollBillingOperation(
        projectId,
        initial,
        paymentActionWarning(photon)
      )
    },
    { nonInteractive: 'silent' }
  )
  const { error, response } = operation
  photon.output.success(
    operation,
    detail(photon.output, 'Billing operation', [
      { label: 'ID', value: operation.id },
      { label: 'Type', value: operation.type },
      { label: 'Status', value: operation.status },
      { label: 'Error', value: error?.code },
      { label: 'Error reason', value: error?.reason },
      { label: 'Error detail', value: error?.detail },
      { label: 'Retryable', value: error?.retryable },
      {
        label: 'Plan',
        value:
          response?.type === 'subscription.change_plan'
            ? response.planId
            : undefined
      },
      { label: 'Effective', value: effectiveAtOf(operation) },
      { label: 'Created', value: operation.createdAt },
      { label: 'Completed', value: operation.completedAt }
    ])
  )
}

export const runPlanPurchase: CommandRunner<PlanPurchaseParams> = async (
  context
) => {
  const { photon } = context.extensions
  const category = validateBillingCategory(context.values.category)
  const planCode = validateBillingPlanCode(context.values.planCode)
  const promotionCode = validatePromotionCode(context.values.promotionCode)
  const projectId = await resolveProjectId(photon)
  const release = await periodEndRelease(context, {
    category,
    planCode,
    projectId,
    promotionCode
  })
  const confirmed = await confirmRiskyAction(context, {
    action: `purchase plan ${planCode} in category ${category} for project ${projectId}${withPromotionCode(promotionCode)}`,
    ...(release === undefined
      ? {}
      : {
          consequence: withRemovalFeeConsequence(
            `It takes effect ${release.when}, and Photon then releases ${release.charges}.`,
            release.removalFees
          )
        }),
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const execution = await photon.output.withLoading(
    'Purchasing the plan and waiting for the billing operation to finish…',
    async () =>
      await photon.operations.execute(
        {
          category,
          kind: 'billing.plan.purchase',
          planCode,
          projectId,
          ...(promotionCode === undefined ? {} : { promotionCode })
        },
        context.values.idempotencyKey,
        async ({ idempotencyKey }) => {
          const operation = await photon.projects.purchasePlan(
            projectId,
            category,
            planCode,
            idempotencyKey,
            promotionCode,
            paymentActionWarning(photon)
          )
          const rejected = billingRejection(operation)
          if (rejected !== undefined) {
            throw rejected
          }
          return operation
        }
      ),
    { nonInteractive: 'silent' }
  )
  const operation = execution.result
  photon.output.success(
    operation,
    photon.output.style(
      'green',
      inert(`Completed plan purchase ${operation.id}.`)
    )
  )
}

const planName = (plans: readonly BillingPlan[], planId: string): string =>
  plans.find((plan) => plan.id === planId)?.name ?? planId

// Cancelling is a change to the category's default plan, which the API
// schedules for the end of the billing period, as the Dashboard cancels.
export const runSubscriptionCancel: CommandRunner<
  SubscriptionCancelParams
> = async (context) => {
  const { photon } = context.extensions
  const category = validateBillingCategory(context.values.category)
  const projectId = await resolveProjectId(photon)
  const [{ plans }, held] = await Promise.all([
    photon.projects.listBillingPlans(category),
    photon.projects.subscriptionFor(projectId, category)
  ])
  const defaultPlan = plans.find(
    (plan) => plan.category === category && plan.isDefault
  )
  if (defaultPlan === undefined) {
    throw new CliError(
      'BILLING_DEFAULT_PLAN_NOT_FOUND',
      `The ${category} category has no default plan to move to.`,
      {
        next: [
          {
            description: 'Check the category',
            run: `${CLI_NAME} project billing overview`
          }
        ]
      }
    )
  }
  if (held === undefined || held.planId === defaultPlan.id) {
    photon.output.success(
      {
        subscription: {
          cancellationScheduled: false,
          cancelsAt: null,
          category
        }
      },
      `The project is on the default ${category} plan; nothing changed.`
    )
    return
  }
  const release = await periodEndRelease(context, {
    category,
    planCode: defaultPlan.id,
    projectId,
    subscriptionId: held.id
  })
  const confirmed = await confirmRiskyAction(context, {
    action: `cancel the ${planName(plans, held.planId)} plan for project ${projectId}`,
    consequence:
      release === undefined
        ? `It moves to ${defaultPlan.name} at the end of the billing period.`
        : withRemovalFeeConsequence(
            `It moves to ${defaultPlan.name} ${release.when}, and Photon then releases ${release.charges}.`,
            release.removalFees
          ),
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const operation = await changePlan(photon, {
    category,
    failure: 'The cancellation failed.',
    idempotencyKey: context.values.idempotencyKey,
    planCode: defaultPlan.id,
    projectId
  })
  const subscription = {
    cancellationScheduled: true,
    cancelsAt: effectiveAtOf(operation),
    category
  }
  const when =
    subscription.cancelsAt === null
      ? 'at the end of the billing period'
      : `on ${subscription.cancelsAt}`
  photon.output.success(
    { operation, subscription },
    photon.output.style(
      'green',
      inert(
        `Scheduled cancellation for ${category}: the project moves to ${defaultPlan.name} ${when}.`
      )
    )
  )
}

// A question can stay open past the period end, when the scheduled change
// applies, and changing to the plan held before it would then be an upgrade.
// So once a person answers, the command reads the subscription again, and
// keeps the plan only while the same change is still scheduled.
const stillScheduled = async (
  photon: PhotonCommandServices,
  projectId: string,
  held: { readonly category: string; readonly planId: string },
  scheduled: { readonly effectiveAt: string; readonly planId: string }
): Promise<boolean> => {
  const current = await photon.projects.subscriptionFor(
    projectId,
    held.category
  )
  return (
    current?.planId === held.planId &&
    current.scheduledPlanChange?.planId === scheduled.planId &&
    current.scheduledPlanChange.effectiveAt === scheduled.effectiveAt
  )
}

// Changing to the plan already held drops the change scheduled for the period
// end, as the Dashboard's "Keep <plan>" does.
export const runSubscriptionResume: CommandRunner<
  SubscriptionResumeParams
> = async (context) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const category = validateBillingCategory(context.values.category)
  const [{ plans }, held] = await Promise.all([
    photon.projects.listBillingPlans(category),
    photon.projects.subscriptionFor(projectId, category)
  ])
  const scheduled = held?.scheduledPlanChange ?? null
  if (held === undefined || scheduled === null) {
    photon.output.success(
      { subscription: { category, resumed: false } },
      `The ${category} subscription has no change scheduled for the period end; nothing changed.`
    )
    return
  }
  const kept = planName(plans, held.planId)
  const confirmed = await confirmRiskyAction(context, {
    action: `keep the ${kept} plan for ${category} in project ${projectId}, dropping the change scheduled for ${scheduled.effectiveAt}`,
    consequence: `The project stays on ${kept} after ${scheduled.effectiveAt}.`,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  if (
    context.values.yes !== true &&
    !(await stillScheduled(photon, projectId, held, scheduled))
  ) {
    photon.output.success(
      { subscription: { category, resumed: false } },
      `The ${category} subscription no longer has the change scheduled for ${scheduled.effectiveAt}; nothing changed.`
    )
    return
  }
  const operation = await changePlan(photon, {
    category,
    failure: 'Keeping the plan failed.',
    idempotencyKey: context.values.idempotencyKey,
    planCode: held.planId,
    projectId
  })
  photon.output.success(
    { operation, subscription: { category, resumed: true } },
    photon.output.style(
      'green',
      inert(
        `Kept the ${kept} plan for ${category}; the change scheduled for ${scheduled.effectiveAt} is dropped.`
      )
    )
  )
}

const withRemovalFeeConsequence = (
  base: string,
  removalFees: RemovalFees | undefined
): string =>
  removalFees === undefined
    ? base
    : `${base} ${planChangeRemovalFeeConsequence(removalFees)}`

// A plan change the API schedules for the period end releases, when it
// applies, the held fixed charges the target plan doesn't sell. The
// confirmation names them from the read-only preview (and any removal fees on
// dedicated iMessage lines it releases); with --yes there is no confirmation,
// so neither is read. A read that fails fails the command, where Photon can't
// ask too: the question, or the CONFIRMATION_REQUIRED detail an agent shows
// the user, mustn't read as if the change releases nothing or costs nothing.
const periodEndRelease = async (
  context: ConfirmingCommand,
  change: {
    category: string
    planCode: string
    projectId: string
    promotionCode?: string | undefined
    subscriptionId?: string
  }
): Promise<
  { charges: string; removalFees?: RemovalFees; when: string } | undefined
> => {
  if (context.values.yes === true) {
    return
  }
  const { photon } = context.extensions
  return await photon.output.withLoading(
    'Previewing the plan change…',
    async () => {
      const subscriptionId =
        change.subscriptionId ??
        (
          await photon.projects.subscriptionFor(
            change.projectId,
            change.category
          )
        )?.id
      if (subscriptionId === undefined) {
        throw subscriptionNotFound(change.category)
      }
      const preview = await photon.projects.previewPlanChange(
        change.projectId,
        subscriptionId,
        change.planCode,
        change.promotionCode
      )
      const effect = preview.change
      if (
        effect.type !== 'plan_change' ||
        effect.timing !== 'period_end' ||
        effect.unsoldFixedCharges.length === 0
      ) {
        return
      }
      const removalFees = releasesDedicatedImessageLines(
        effect.unsoldFixedCharges
      )
        ? await readRemovalFees(context, change.projectId, {
            project: change.projectId
          })
        : undefined
      return {
        charges: releasedCharges.format(
          effect.unsoldFixedCharges.map(
            (charge) =>
              `${charge.fixedChargeCode} x${charge.quantity.toString()}`
          )
        ),
        ...(removalFees === undefined ? {} : { removalFees }),
        when:
          effect.effectiveAt === null
            ? 'at the end of the billing period'
            : `on ${effect.effectiveAt}`
      }
    },
    { nonInteractive: 'silent' }
  )
}

// A plan change is journaled as a plan purchase: the same keyed request, so a
// retry with the same idempotency key reads the same outcome.
const changePlan = async (
  photon: PhotonCommandServices,
  change: {
    category: string
    failure: string
    idempotencyKey: string | undefined
    planCode: string
    projectId: string
  }
) => {
  const { category, failure, planCode, projectId } = change
  const execution = await photon.output.withLoading(
    'Changing the plan and waiting for the billing operation to finish…',
    async () =>
      await photon.operations.execute(
        { category, kind: 'billing.plan.purchase', planCode, projectId },
        change.idempotencyKey,
        async ({ idempotencyKey }) => {
          const operation = await photon.projects.purchasePlan(
            projectId,
            category,
            planCode,
            idempotencyKey,
            undefined,
            paymentActionWarning(photon)
          )
          const rejected = billingRejection(operation, failure)
          if (rejected !== undefined) {
            throw rejected
          }
          return operation
        }
      ),
    { nonInteractive: 'silent' }
  )
  return execution.result
}
