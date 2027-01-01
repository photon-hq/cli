import { z } from 'zod'
import {
  CreateOrganizationInvoicePaymentSessionOutputSchema,
  type GetBillingPlanOutput,
  GetBillingPlanOutputSchema,
  type GetOrganizationBillingAccountOutput,
  GetOrganizationBillingAccountOutputSchema,
  type GetOrganizationBillingContactOutput,
  GetOrganizationBillingContactOutputSchema,
  type GetOrganizationBillingCurrentPeriodOutput,
  GetOrganizationBillingCurrentPeriodOutputSchema,
  type GetOrganizationBillingDetailsOutput,
  GetOrganizationBillingDetailsOutputSchema,
  type GetOrganizationBillingOperationOutput,
  GetOrganizationBillingOperationOutputSchema,
  type GetOrganizationCreditOutput,
  GetOrganizationCreditOutputSchema,
  type GetOrganizationInvoiceOutput,
  GetOrganizationInvoiceOutputSchema,
  type GetOrganizationSubscriptionOutput,
  GetOrganizationSubscriptionOutputSchema,
  type GetProjectBillingOperationOutput,
  GetProjectBillingOperationOutputSchema,
  type GetProjectBillingUsageOutput,
  GetProjectBillingUsageOutputSchema,
  type GetProjectOutput,
  GetProjectSubscriptionOutputSchema,
  type ListBillingPlansOutput,
  ListBillingPlansOutputSchema,
  type ListOrganizationCreditTransactionsOutput,
  ListOrganizationCreditTransactionsOutputSchema,
  type ListOrganizationInvoicesOutput,
  ListOrganizationInvoicesOutputSchema,
  type ListOrganizationPaymentActionsOutput,
  ListOrganizationPaymentActionsOutputSchema,
  type ListProjectSubscriptionsOutput,
  ListProjectSubscriptionsOutputSchema,
  type PreviewOrganizationBillingChangeOutput,
  PreviewOrganizationBillingChangeOutputSchema,
  type PreviewProjectBillingChangeOutput,
  PreviewProjectBillingChangeOutputSchema,
  SetOrganizationBillingContactOutputSchema,
  UpdateOrganizationBillingDetailsOutputSchema
} from '#sdk-operations'
import {
  buildsDocument,
  type Declared,
  type FakeRoute,
  type GoldenCase,
  invoiceDispute,
  PLANTED,
  printsResponse,
  withNewField
} from './support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const OPERATION_ID = `pho_bop_${'0123456789abcdef'.repeat(4)}`
const CATEGORY = 'platforms'
const FREE_PLAN_ID = 'platforms_free'
const BUSINESS_PLAN_ID = 'platforms_business'
const SUBSCRIPTION_ID = `sub_${PROJECT_ID}_${CATEGORY}`
const ORGANIZATION_SUBSCRIPTION_ID = `sub_${ORGANIZATION_ID}`
const INVOICE_ID = 'pho_inv_01h455vb4pex5vsknk084sn02q'
const OPEN_INVOICE_ID = 'pho_inv_01h455vb4pex5vsknk084sn02r'
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const BILLING = `${PROJECT_PATH}/billing`
const SUBSCRIPTIONS = `${BILLING}/subscriptions`
const CHANGE_PLAN = `${SUBSCRIPTIONS}/${SUBSCRIPTION_ID}/change-plan`
const PLANS = `/v1/billing/plans?category=${CATEGORY}`
const OPERATION = `${BILLING}/operations/${OPERATION_ID}`
const ORGANIZATION_BILLING = `/v1/organizations/${ORGANIZATION_ID}/billing`
const createdAt = '2026-07-31T18:00:00.000Z'
const submittedAt = '2026-08-01T18:00:00.000Z'
const resolvedAt = '2026-08-01T18:00:05.000Z'
const periodStart = '2026-08-01T00:00:00.000Z'
const periodEnd = '2026-09-01T00:00:00.000Z'
const projectSubject = { projectId: PROJECT_ID, type: 'project' } as const
const organizationSubject = {
  organizationId: ORGANIZATION_ID,
  type: 'organization'
} as const

const project = {
  agentProfile: {
    avatarUrl: 'https://images.example.test/agents/ada.png',
    firstName: 'Ada',
    lastName: 'Lovelace'
  },
  billingInitialization: 'completed',
  createdAt,
  managedBy: null,
  name: 'Acme Support',
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  slug: 'acme-support',
  updatedAt: createdAt
} satisfies Declared<GetProjectOutput>

// Invoices belong to the project's organization, so project billing invoice
// list reads the project first, for its organization ID.
const projectRoute = {
  body: project,
  method: 'GET',
  path: PROJECT_PATH
} as const satisfies FakeRoute

type Plan = Declared<GetBillingPlanOutput>

const freePlan = {
  baseAmountCents: 0,
  category: CATEGORY,
  categoryDisplayName: 'Platforms',
  currency: 'USD',
  description: 'Shared lines for trying Photon.',
  entitlements: [
    { featureKey: 'imessage_shared_lines.max_user_assignments', value: '1' }
  ],
  fixedCharges: [],
  id: FREE_PLAN_ID,
  interval: 'monthly',
  isDefault: true,
  minimumCommitment: null,
  name: 'Free',
  payInAdvance: true,
  scope: 'project',
  tier: 0,
  tierDisplayName: 'Free',
  usageCharges: [],
  usageThresholds: []
} satisfies Plan

const businessPlan = {
  ...freePlan,
  baseAmountCents: 25_000,
  description: 'Dedicated lines and more assignments.',
  entitlements: [
    { featureKey: 'imessage_shared_lines.max_user_assignments', value: '5' }
  ],
  id: BUSINESS_PLAN_ID,
  isDefault: false,
  minimumCommitment: { amountCents: 25_000, displayName: 'Platform minimum' },
  name: 'Business',
  tier: 1,
  tierDisplayName: 'Business',
  usageThresholds: [
    { amountCents: 50_000, displayName: 'Usage alert', recurring: false }
  ]
} satisfies Plan

const plans = {
  plans: [freePlan, businessPlan]
} satisfies Declared<ListBillingPlansOutput>

type SubscriptionSummary =
  Declared<ListProjectSubscriptionsOutput>['subscriptions'][number]

const subscription = {
  category: CATEGORY,
  entitlements: businessPlan.entitlements,
  id: SUBSCRIPTION_ID,
  planId: BUSINESS_PLAN_ID,
  scheduledPlanChange: null,
  standing: 'active',
  subject: projectSubject
} satisfies SubscriptionSummary

const subscriptions = {
  subscriptions: [withNewField(subscription)]
} satisfies Declared<ListProjectSubscriptionsOutput>

// The business plan with the change to the free plan scheduled for the
// period end, as a cancellation leaves it.
const scheduledSubscription = {
  ...subscription,
  scheduledPlanChange: { effectiveAt: periodEnd, planId: FREE_PLAN_ID }
} satisfies SubscriptionSummary

const scheduledSubscriptions = {
  subscriptions: [withNewField(scheduledSubscription)]
} satisfies Declared<ListProjectSubscriptionsOutput>

const freeSubscriptions = {
  subscriptions: [
    {
      ...subscription,
      entitlements: freePlan.entitlements,
      planId: FREE_PLAN_ID
    }
  ]
} satisfies Declared<ListProjectSubscriptionsOutput>

const usage = {
  usage: [
    withNewField({
      category: CATEGORY,
      categoryDisplayName: 'Platforms',
      currency: 'USD',
      currentPeriodEnd: periodEnd,
      currentPeriodStart: periodStart,
      items: [
        {
          amountCents: 1250,
          displayName: 'iMessage messages',
          metricCode: 'imessage_message',
          units: 125
        }
      ],
      subscriptionId: SUBSCRIPTION_ID,
      usageCents: 1250
    } satisfies Declared<GetProjectBillingUsageOutput>['usage'][number])
  ]
} satisfies Declared<GetProjectBillingUsageOutput>

const invoice = {
  amountDueCents: 0,
  currency: 'USD',
  dueAt: null,
  id: INVOICE_ID,
  issuedAt: submittedAt,
  kind: 'subscription',
  number: 'INV-2026-0008',
  pageUrl: null,
  paymentActionRequired: false,
  paymentFailed: false,
  pdfUrl: 'https://billing.example.test/invoices/INV-2026-0008.pdf',
  status: 'paid',
  subjects: [projectSubject],
  totalCents: 26_250,
  ...invoiceDispute
} satisfies Declared<GetOrganizationInvoiceOutput>

const openInvoice = {
  amountDueCents: 4900,
  currency: 'USD',
  dueAt: periodEnd,
  id: OPEN_INVOICE_ID,
  issuedAt: submittedAt,
  kind: 'one_off',
  number: 'INV-2026-0009',
  pageUrl: 'https://billing.example.test/pay/INV-2026-0009',
  paymentActionRequired: true,
  paymentFailed: false,
  pdfUrl: null,
  status: 'not_due',
  subjects: [organizationSubject],
  totalCents: 4900,
  ...invoiceDispute
} satisfies Declared<GetOrganizationInvoiceOutput>

const invoices = {
  invoices: [withNewField(invoice), openInvoice],
  nextPageToken: 'invoices_token_2'
} satisfies Declared<ListOrganizationInvoicesOutput>

const operationIdentity = {
  createdAt: submittedAt,
  id: OPERATION_ID,
  metadata: { subject: projectSubject },
  type: 'subscription.change_plan'
} as const

const pendingOperation = {
  ...operationIdentity,
  completedAt: null,
  error: null,
  nextAction: null,
  response: null,
  status: 'pending',
  updatedAt: submittedAt
} satisfies Declared<GetProjectBillingOperationOutput>

// A change that waits for a person to confirm the payment on an invoice.
const paymentAction = {
  amountCents: 4900,
  currency: 'USD',
  expiresAt: periodEnd,
  invoiceId: OPEN_INVOICE_ID,
  invoiceNumber: 'INV-2026-0009',
  organizationId: ORGANIZATION_ID,
  type: 'confirm_payment'
} as const

const actionOperation = {
  ...operationIdentity,
  completedAt: null,
  error: null,
  nextAction: paymentAction,
  response: null,
  status: 'requires_action',
  updatedAt: submittedAt
} satisfies Declared<GetProjectBillingOperationOutput>

const settledOperation = withNewField({
  ...operationIdentity,
  completedAt: resolvedAt,
  error: null,
  nextAction: null,
  response: {
    category: CATEGORY,
    effectiveAt: periodEnd,
    planId: BUSINESS_PLAN_ID,
    type: 'subscription.change_plan'
  },
  status: 'succeeded',
  updatedAt: resolvedAt
} satisfies Declared<GetProjectBillingOperationOutput>)

const failedOperation = withNewField({
  ...operationIdentity,
  completedAt: resolvedAt,
  error: {
    code: 'PAYMENT_FAILED',
    detail: 'The card was declined.',
    reason: 'payment_declined',
    retryable: false,
    status: 402,
    title: 'Payment Failed',
    type: 'https://photon.codes/docs/problems/payment-failed',
    unsoldFixedCharges: []
  },
  nextAction: null,
  response: null,
  status: 'failed',
  updatedAt: resolvedAt
} satisfies Declared<GetProjectBillingOperationOutput>)

// A plan change finds the subscription that holds the category, changes its
// plan, which answers with the pending operation, and polls the operation
// until it settles.
const changeRoutes = (
  planId: string,
  held: object = subscriptions
): readonly FakeRoute[] => [
  { body: held, method: 'GET', path: SUBSCRIPTIONS },
  {
    body: pendingOperation,
    method: 'POST',
    path: CHANGE_PLAN,
    requestBody: { planId },
    status: 202
  }
]

const scheduledSubscriptionsRoute = {
  body: scheduledSubscriptions,
  method: 'GET',
  path: SUBSCRIPTIONS
} as const satisfies FakeRoute

const usageRoute = {
  body: usage,
  method: 'GET',
  path: `${BILLING}/usage`
} as const satisfies FakeRoute

const settledRoute = {
  body: settledOperation,
  method: 'GET',
  path: OPERATION
} as const satisfies FakeRoute

// What project billing overview prints: the project's subscriptions and its
// usage this period, as the API returns them.
const OverviewSchema = z.strictObject({
  billing: z.strictObject({
    subscriptions: ListProjectSubscriptionsOutputSchema.shape.subscriptions,
    usage: GetProjectBillingUsageOutputSchema.shape.usage
  })
})

const CancelledSchema = z.strictObject({
  operation: GetProjectBillingOperationOutputSchema,
  subscription: z.strictObject({
    cancellationScheduled: z.literal(true),
    cancelsAt: z.string().nullable(),
    category: z.string()
  })
})

const UncancelledSchema = z.strictObject({
  subscription: z.strictObject({
    cancellationScheduled: z.literal(false),
    cancelsAt: z.null(),
    category: z.string()
  })
})

const ResumedSchema = z.strictObject({
  operation: GetProjectBillingOperationOutputSchema,
  subscription: z.strictObject({
    category: z.string(),
    resumed: z.literal(true)
  })
})

const UnresumedSchema = z.strictObject({
  subscription: z.strictObject({
    category: z.string(),
    resumed: z.literal(false)
  })
})

const ssoCharge = {
  displayName: 'SSO',
  fixedChargeCode: 'organization_sso',
  payInAdvance: true,
  pricing: { model: 'standard', unitAmountCentsDecimal: '22000' },
  prorated: true,
  quantity: 1
} as const

const organizationPlan = {
  baseAmountCents: 0,
  category: 'organization',
  categoryDisplayName: null,
  currency: 'USD',
  description: null,
  entitlements: [],
  fixedCharges: [ssoCharge],
  id: 'organization_standard',
  interval: 'monthly',
  isDefault: true,
  minimumCommitment: null,
  name: 'Organization Standard',
  payInAdvance: false,
  scope: 'organization',
  tier: null,
  tierDisplayName: null,
  usageCharges: [],
  usageThresholds: []
} satisfies Plan

const organizationSubscription = {
  cancelsAt: null,
  category: 'organization',
  collectionMethod: 'charge_automatically',
  coupons: [],
  currentPeriodEnd: periodEnd,
  currentPeriodStart: periodStart,
  entitlements: [],
  heldFixedCharges: [{ fixedChargeCode: 'organization_sso', quantity: 1 }],
  id: ORGANIZATION_SUBSCRIPTION_ID,
  nextBillingAt: periodEnd,
  plan: organizationPlan,
  planId: 'organization_standard',
  planSource: 'catalog',
  scheduledPlanChange: null,
  standing: 'active',
  subject: organizationSubject,
  timeZone: 'America/Los_Angeles'
} satisfies Declared<GetOrganizationSubscriptionOutput>

const projectSubscription = {
  ...organizationSubscription,
  category: CATEGORY,
  coupons: [
    {
      amountCents: null,
      appliesTo: { feeKinds: ['base_fee'], fixedChargeCodes: [] },
      couponCode: 'launch_20',
      currency: null,
      duration: 'repeating',
      endsAt: periodEnd,
      name: 'Launch discount',
      organizationWide: false,
      promotionCode: 'LAUNCH20',
      rateDecimal: '20'
    }
  ],
  entitlements: businessPlan.entitlements,
  heldFixedCharges: [],
  id: SUBSCRIPTION_ID,
  plan: businessPlan,
  planId: BUSINESS_PLAN_ID,
  subject: projectSubject,
  timeZone: 'UTC'
} satisfies Declared<GetOrganizationSubscriptionOutput>

const account = {
  agreement: null,
  collectionMethod: 'charge_automatically',
  organizationId: ORGANIZATION_ID,
  purchaseEligibility: { eligible: true, reason: null },
  standing: 'active',
  timeZone: 'America/Los_Angeles'
} satisfies Declared<GetOrganizationBillingAccountOutput>

const contact = {
  effectiveEmails: ['billing@acme.example'],
  recipients: [{ email: 'billing@acme.example', type: 'email' }],
  source: 'billing_contact',
  updatedAt: submittedAt
} satisfies Declared<GetOrganizationBillingContactOutput>

const currentPeriod = {
  currency: 'USD',
  estimatedTotalCents: 22_000,
  organizationId: ORGANIZATION_ID,
  periodEnd,
  periodStart,
  transferBalanceCents: 0,
  usageCents: 0,
  usageLimitCents: null
} satisfies Declared<GetOrganizationBillingCurrentPeriodOutput>

const details = {
  addressLine1: '1 Market St',
  addressLine2: null,
  city: 'San Francisco',
  contactName: 'Ada Lovelace',
  country: 'US',
  legalName: 'Acme Inc.',
  legalNumber: null,
  state: 'CA',
  taxIdentificationNumber: null,
  zipcode: '94105'
} satisfies Declared<GetOrganizationBillingDetailsOutput>

const organizationOperation = {
  completedAt: resolvedAt,
  createdAt: submittedAt,
  error: null,
  id: OPERATION_ID,
  metadata: { subject: organizationSubject },
  nextAction: null,
  response: {
    category: 'organization',
    effectiveAt: null,
    fixedChargeCode: 'organization_sso',
    increment: 1,
    scheduledUnits: null,
    type: 'fixed_charge.adjust_quantity'
  },
  status: 'succeeded',
  type: 'fixed_charge.adjust_quantity',
  updatedAt: resolvedAt
} satisfies Declared<GetOrganizationBillingOperationOutput>

const paymentActions = {
  nextPageToken: 'actions_token_2',
  paymentActions: [
    withNewField({
      amountCents: 4900,
      currency: 'USD',
      expiresAt: periodEnd,
      invoiceId: OPEN_INVOICE_ID,
      invoiceNumber: 'INV-2026-0009',
      operation: {
        id: OPERATION_ID,
        metadata: { subject: projectSubject },
        type: 'subscription.change_plan'
      },
      subjects: [projectSubject]
    } satisfies Declared<ListOrganizationPaymentActionsOutput>['paymentActions'][number])
  ]
} satisfies Declared<ListOrganizationPaymentActionsOutput>

const credit = {
  balanceCents: 16_667,
  currency: 'USD'
} satisfies Declared<GetOrganizationCreditOutput>

const creditTransactions = {
  nextPageToken: 'credit-page-2',
  transactions: [
    {
      amountCents: 2500,
      balanceAfterCents: 16_667,
      creditNoteId: 'credit-note-1',
      creditNoteNumber: 'CN-0001',
      currency: 'USD',
      invoiceId: null,
      invoiceNumber: null,
      kind: 'issued',
      occurredAt: '2026-07-14T18:00:00.000Z',
      source: {
        chargeCode: 'sms_local_us_number',
        chargeName: 'SMS local number',
        description: null,
        kind: 'release',
        subject: projectSubject
      }
    }
  ]
} satisfies Declared<ListOrganizationCreditTransactionsOutput>

const previewLine = (code: string, name: string, amountCents: number) =>
  ({
    amountCents,
    code,
    discountCents: 0,
    kind: code === 'organization_sso' ? 'fixed_charge' : 'base_fee',
    name,
    periodEnd,
    periodStart,
    unitsDecimal: '1'
  }) as const

const organizationPreview = {
  balanceAfterCents: 10_067,
  change: {
    quote: {
      currency: 'USD',
      currentPeriodEnd: periodEnd,
      unitAmountCentsDecimal: '22000'
    },
    type: 'fixed_charge'
  },
  dueLater: { currency: 'USD', lines: [], totalCents: 0 },
  dueNow: {
    creditsCents: 6600,
    currency: 'USD',
    discountCents: 0,
    feesCents: 6600,
    lines: [previewLine('organization_sso', 'SSO', 6600)],
    taxesCents: 0,
    totalCents: 0
  },
  nextCharge: { amountCents: 22_000, at: periodEnd, currency: 'USD' },
  nextInvoiceAt: null,
  timeZone: 'America/Los_Angeles',
  upcomingInvoices: [
    {
      at: periodEnd,
      invoice: {
        creditsCents: 0,
        currency: 'USD',
        discountCents: 0,
        feesCents: 22_000,
        lines: [previewLine('organization_sso', 'SSO', 22_000)],
        taxesCents: 0,
        totalCents: 22_000
      }
    }
  ]
} satisfies Declared<PreviewOrganizationBillingChangeOutput>

const projectPreview = {
  balanceAfterCents: null,
  change: {
    effectiveAt: null,
    minimumCommitment: {
      amountCents: 25_000,
      currentPeriodAmountCents: 25_000,
      currentPeriodEnd: periodEnd,
      currentPeriodStart: periodStart
    },
    timing: 'immediate',
    type: 'plan_change',
    unsoldFixedCharges: [],
    unusedTimeCredit: null
  },
  dueLater: { currency: 'USD', lines: [], totalCents: 0 },
  dueNow: {
    creditsCents: 0,
    currency: 'USD',
    discountCents: 0,
    feesCents: 25_000,
    lines: [previewLine(BUSINESS_PLAN_ID, 'Business', 25_000)],
    taxesCents: 0,
    totalCents: 25_000
  },
  nextCharge: { amountCents: 25_000, at: periodEnd, currency: 'USD' },
  nextInvoiceAt: periodEnd,
  timeZone: 'America/Los_Angeles',
  upcomingInvoices: []
} satisfies Declared<PreviewProjectBillingChangeOutput>

export const BILLING_GOLDENS: readonly GoldenCase[] = [
  {
    args: [...PROJECT, '--limit', '2'],
    command: 'project billing invoice list',
    document: invoices,
    routes: [
      projectRoute,
      {
        body: invoices,
        method: 'GET',
        path: `${ORGANIZATION_BILLING}/invoices?pageSize=2`
      }
    ],
    schema: ListOrganizationInvoicesOutputSchema,
    shows: 'INV-2026-0008'
  },
  // It polls the operation until it settles, and prints the operation it
  // settles as.
  {
    args: [OPERATION_ID, ...PROJECT],
    command: 'project billing operation view',
    document: settledOperation,
    routes: [
      { body: pendingOperation, method: 'GET', path: OPERATION },
      settledRoute
    ],
    schema: GetProjectBillingOperationOutputSchema,
    shows: BUSINESS_PLAN_ID
  },
  // An operation that settles as failed prints the same way, and exits 0.
  {
    args: [OPERATION_ID, ...PROJECT],
    command: 'project billing operation view',
    document: failedOperation,
    routes: [
      { body: pendingOperation, method: 'GET', path: OPERATION },
      { body: failedOperation, method: 'GET', path: OPERATION }
    ],
    schema: GetProjectBillingOperationOutputSchema,
    shows: 'payment_declined'
  },
  // While the operation waits for a person to confirm a payment, it keeps
  // polling, and says once on stderr how to get the page where they confirm
  // it.
  {
    args: [OPERATION_ID, ...PROJECT],
    command: 'project billing operation view',
    document: settledOperation,
    routes: [
      {
        body: actionOperation,
        method: 'GET',
        path: OPERATION,
        planted: {
          ...actionOperation,
          nextAction: {
            ...paymentAction,
            invoiceNumber: `INV${PLANTED}-2026-0009`,
            organizationId: `pho_org${PLANTED}`
          }
        }
      },
      { body: actionOperation, method: 'GET', path: OPERATION },
      settledRoute
    ],
    schema: GetProjectBillingOperationOutputSchema,
    shows: BUSINESS_PLAN_ID
  },
  // It reads the subscriptions and the usage at once.
  buildsDocument({
    args: PROJECT,
    build: (held: typeof scheduledSubscriptions, metered: typeof usage) => ({
      billing: { subscriptions: held.subscriptions, usage: metered.usage }
    }),
    command: 'project billing overview',
    concurrent: 2,
    from: [scheduledSubscriptionsRoute, usageRoute],
    routes: [scheduledSubscriptionsRoute, usageRoute],
    schema: OverviewSchema,
    shows: `${FREE_PLAN_ID} on ${periodEnd}`
  }),
  {
    args: [
      '--category',
      CATEGORY,
      '--plan-code',
      BUSINESS_PLAN_ID,
      ...PROJECT,
      '--yes'
    ],
    command: 'project billing plan purchase',
    document: settledOperation,
    routes: [...changeRoutes(BUSINESS_PLAN_ID), settledRoute],
    schema: GetProjectBillingOperationOutputSchema,
    shows: `Completed plan purchase ${OPERATION_ID}.`
  },
  // It reads the plan catalog and the subscriptions at once, moves the
  // project to the category's default plan, and prints the operation it
  // settles as beside what the change means for the subscription. Text shows
  // the default plan's name from the catalog.
  buildsDocument({
    args: ['--category', CATEGORY, ...PROJECT, '--yes'],
    build: (operation: typeof settledOperation) => ({
      operation,
      subscription: {
        cancellationScheduled: true,
        cancelsAt: operation.response.effectiveAt,
        category: CATEGORY
      }
    }),
    command: 'project billing subscription cancel',
    concurrent: 2,
    from: [settledRoute],
    routes: [
      {
        body: plans,
        method: 'GET',
        path: PLANS,
        planted: {
          plans: [{ ...freePlan, name: `a${PLANTED}Free` }, businessPlan]
        } satisfies Declared<ListBillingPlansOutput>,
        plantedOn: 'stdout'
      },
      { body: subscriptions, method: 'GET', path: SUBSCRIPTIONS },
      ...changeRoutes(FREE_PLAN_ID),
      settledRoute
    ],
    schema: CancelledSchema,
    shows: `the project moves to Free on ${periodEnd}.`
  }),
  // A project already on the default plan has nothing to cancel, so the CLI
  // changes nothing.
  {
    args: ['--category', CATEGORY, ...PROJECT, '--yes'],
    command: 'project billing subscription cancel',
    concurrent: 2,
    document: {
      subscription: {
        cancellationScheduled: false,
        cancelsAt: null,
        category: CATEGORY
      }
    },
    routes: [
      { body: plans, method: 'GET', path: PLANS, unshown: true },
      {
        body: freeSubscriptions,
        method: 'GET',
        path: SUBSCRIPTIONS,
        unshown: true
      }
    ],
    schema: UncancelledSchema,
    shows: `The project is on the default ${CATEGORY} plan; nothing changed.`,
    showsNoApiText: true
  },
  // It reads the plan catalog and the subscriptions at once, changes to the
  // plan the project holds, which drops the change scheduled for the period
  // end, and prints the operation it settles as. Text shows the plan's name
  // from the catalog and the date from the subscription.
  buildsDocument({
    args: ['--category', CATEGORY, ...PROJECT, '--yes'],
    build: (operation: typeof settledOperation) => ({
      operation,
      subscription: { category: CATEGORY, resumed: true }
    }),
    command: 'project billing subscription resume',
    concurrent: 2,
    from: [settledRoute],
    routes: [
      {
        body: plans,
        method: 'GET',
        path: PLANS,
        planted: {
          plans: [freePlan, { ...businessPlan, name: `a${PLANTED}Business` }]
        } satisfies Declared<ListBillingPlansOutput>,
        plantedOn: 'stdout'
      },
      {
        body: scheduledSubscriptions,
        method: 'GET',
        path: SUBSCRIPTIONS,
        planted: {
          subscriptions: [
            {
              ...scheduledSubscription,
              scheduledPlanChange: {
                effectiveAt: `a${PLANTED}${periodEnd}`,
                planId: FREE_PLAN_ID
              }
            }
          ]
        } satisfies Declared<ListProjectSubscriptionsOutput>,
        plantedOn: 'stdout'
      },
      ...changeRoutes(BUSINESS_PLAN_ID, scheduledSubscriptions),
      settledRoute
    ],
    schema: ResumedSchema,
    shows: `Kept the Business plan for ${CATEGORY}; the change scheduled for ${periodEnd} is dropped.`
  }),
  // With no change scheduled for the period end there's nothing to keep, so
  // the CLI changes nothing.
  {
    args: ['--category', CATEGORY, ...PROJECT],
    command: 'project billing subscription resume',
    concurrent: 2,
    document: { subscription: { category: CATEGORY, resumed: false } },
    routes: [
      { body: plans, method: 'GET', path: PLANS, unshown: true },
      { body: subscriptions, method: 'GET', path: SUBSCRIPTIONS, unshown: true }
    ],
    schema: UnresumedSchema,
    shows: `The ${CATEGORY} subscription has no change scheduled for the period end; nothing changed.`,
    showsNoApiText: true
  },
  printsResponse({
    args: PROJECT,
    command: 'project billing subscription list',
    route: { body: subscriptions, method: 'GET', path: SUBSCRIPTIONS },
    schema: ListProjectSubscriptionsOutputSchema,
    shows: BUSINESS_PLAN_ID
  }),
  printsResponse({
    args: [SUBSCRIPTION_ID, ...PROJECT],
    command: 'project billing subscription view',
    route: {
      body: withNewField(projectSubscription),
      method: 'GET',
      path: `${SUBSCRIPTIONS}/${SUBSCRIPTION_ID}`
    },
    schema: GetProjectSubscriptionOutputSchema,
    shows: BUSINESS_PLAN_ID
  }),
  printsResponse({
    args: PROJECT,
    command: 'project billing usage list',
    route: usageRoute,
    schema: GetProjectBillingUsageOutputSchema,
    shows: periodStart
  }),
  printsResponse({
    args: ['--category', CATEGORY],
    command: 'project billing plan list',
    route: { body: withNewField(plans), method: 'GET', path: PLANS },
    schema: ListBillingPlansOutputSchema,
    shows: BUSINESS_PLAN_ID
  }),
  printsResponse({
    args: [BUSINESS_PLAN_ID],
    command: 'project billing plan view',
    route: {
      body: withNewField(businessPlan),
      method: 'GET',
      path: `/v1/billing/plans/${BUSINESS_PLAN_ID}`
    },
    schema: GetBillingPlanOutputSchema,
    shows: 'Dedicated lines and more assignments.'
  }),
  // A preview changes nothing, so it runs without --yes. It names a plan
  // change by its fields, so the CLI fills in type.
  printsResponse({
    args: [
      '--subscription-id',
      SUBSCRIPTION_ID,
      '--plan-code',
      BUSINESS_PLAN_ID,
      ...PROJECT
    ],
    command: 'project billing preview',
    route: {
      body: withNewField(projectPreview),
      method: 'POST',
      path: `${BILLING}/preview`,
      requestBody: {
        planId: BUSINESS_PLAN_ID,
        subscriptionId: SUBSCRIPTION_ID,
        type: 'plan_change'
      }
    },
    schema: PreviewProjectBillingChangeOutputSchema,
    shows: 'America/Los_Angeles'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing account view',
    route: {
      body: withNewField(account),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/account`
    },
    schema: GetOrganizationBillingAccountOutputSchema,
    shows: 'America/Los_Angeles'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing subscription view',
    route: {
      body: withNewField(organizationSubscription),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/subscription`
    },
    schema: GetOrganizationSubscriptionOutputSchema,
    shows: 'organization_standard'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing current-period view',
    route: {
      body: withNewField(currentPeriod),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/current-period`
    },
    schema: GetOrganizationBillingCurrentPeriodOutputSchema,
    shows: '22000'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing contact view',
    route: {
      body: withNewField(contact),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/contact`
    },
    schema: GetOrganizationBillingContactOutputSchema,
    shows: 'billing@acme.example'
  }),
  printsResponse({
    args: [
      '--recipients',
      '[{"email":"billing@acme.example","type":"email"}]',
      ...ORGANIZATION
    ],
    command: 'org billing contact set',
    route: {
      body: withNewField(contact),
      method: 'PUT',
      path: `${ORGANIZATION_BILLING}/contact`,
      requestBody: {
        recipients: [{ email: 'billing@acme.example', type: 'email' }]
      }
    },
    schema: SetOrganizationBillingContactOutputSchema,
    shows: 'billing@acme.example'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing details view',
    route: {
      body: withNewField(details),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/details`
    },
    schema: GetOrganizationBillingDetailsOutputSchema,
    shows: 'Acme Inc.'
  }),
  // A field's flag takes its text as it is, and an empty one clears it.
  printsResponse({
    args: [
      '--legal-name',
      'Acme Inc.',
      '--legal-number',
      '',
      '--yes',
      ...ORGANIZATION
    ],
    command: 'org billing details edit',
    route: {
      body: withNewField(details),
      method: 'PATCH',
      path: `${ORGANIZATION_BILLING}/details`,
      requestBody: { legalName: 'Acme Inc.', legalNumber: '' }
    },
    schema: UpdateOrganizationBillingDetailsOutputSchema,
    shows: 'Acme Inc.'
  }),
  // A nullable field's --clear- flag sends null, beside the other fields.
  printsResponse({
    args: [
      '--city',
      'Austin',
      '--clear-legal-number',
      '--yes',
      ...ORGANIZATION
    ],
    command: 'org billing details edit',
    route: {
      body: withNewField(details),
      method: 'PATCH',
      path: `${ORGANIZATION_BILLING}/details`,
      requestBody: { city: 'Austin', legalNumber: null }
    },
    schema: UpdateOrganizationBillingDetailsOutputSchema,
    shows: 'Acme Inc.'
  }),
  // The value flag sends "null" as the string it is: only --clear- sends null.
  printsResponse({
    args: ['--legal-number', 'null', '--yes', ...ORGANIZATION],
    command: 'org billing details edit',
    route: {
      body: withNewField(details),
      method: 'PATCH',
      path: `${ORGANIZATION_BILLING}/details`,
      requestBody: { legalNumber: 'null' }
    },
    schema: UpdateOrganizationBillingDetailsOutputSchema,
    shows: 'Acme Inc.'
  }),
  // --input sends null for a field that takes it, which clears the field.
  printsResponse({
    args: ['--input', '-', '--yes', ...ORGANIZATION],
    command: 'org billing details edit',
    route: {
      body: withNewField(details),
      method: 'PATCH',
      path: `${ORGANIZATION_BILLING}/details`,
      requestBody: { city: 'Austin', legalNumber: null }
    },
    schema: UpdateOrganizationBillingDetailsOutputSchema,
    shows: 'Acme Inc.',
    stdin: '{"city":"Austin","legalNumber":null}'
  }),
  printsResponse({
    args: [...ORGANIZATION, '--limit', '2'],
    command: 'org billing invoice list',
    route: {
      body: invoices,
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/invoices?pageSize=2`
    },
    schema: ListOrganizationInvoicesOutputSchema,
    shows: 'INV-2026-0008'
  }),
  printsResponse({
    args: [OPEN_INVOICE_ID, ...ORGANIZATION],
    command: 'org billing invoice view',
    route: {
      body: withNewField(openInvoice),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/invoices/${OPEN_INVOICE_ID}`
    },
    schema: GetOrganizationInvoiceOutputSchema,
    shows: 'INV-2026-0009'
  }),
  // The page takes payment, so the CLI asks first, and --yes answers.
  printsResponse({
    args: [
      OPEN_INVOICE_ID,
      '--return-url',
      'https://acme.example/billing',
      ...ORGANIZATION,
      '--yes'
    ],
    command: 'org billing invoice payment-session create',
    route: {
      body: withNewField({
        url: 'https://checkout.example.test/pay_golden'
      }),
      method: 'POST',
      path: `${ORGANIZATION_BILLING}/invoices/${OPEN_INVOICE_ID}/payment-sessions`,
      requestBody: { returnUrl: 'https://acme.example/billing' },
      status: 201
    },
    schema: CreateOrganizationInvoicePaymentSessionOutputSchema,
    shows: 'https://checkout.example.test/pay_golden'
  }),
  printsResponse({
    args: [OPERATION_ID, ...ORGANIZATION],
    command: 'org billing operation view',
    route: {
      body: withNewField(organizationOperation),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/operations/${OPERATION_ID}`
    },
    schema: GetOrganizationBillingOperationOutputSchema,
    shows: 'fixed_charge.adjust_quantity'
  }),
  printsResponse({
    args: [...ORGANIZATION, '--limit', '1'],
    command: 'org billing payment-action list',
    route: {
      body: paymentActions,
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/payment-actions?pageSize=1`
    },
    schema: ListOrganizationPaymentActionsOutputSchema,
    shows: OPEN_INVOICE_ID
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing credit view',
    route: {
      body: withNewField(credit),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/credit`
    },
    schema: GetOrganizationCreditOutputSchema,
    shows: '16667'
  }),
  // --limit and --page-token page it with pageSize and pageToken.
  printsResponse({
    args: [...ORGANIZATION, '--limit', '1', '--page-token', 'credit-page-1'],
    command: 'org billing credit activity list',
    route: {
      body: withNewField(creditTransactions),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/credit-transactions?pageSize=1&pageToken=credit-page-1`
    },
    schema: ListOrganizationCreditTransactionsOutputSchema,
    shows: 'issued'
  }),
  // A preview changes nothing, so it runs without --yes. Its one shape is a
  // fixed charge, so the CLI fills in type.
  printsResponse({
    args: [
      '--fixed-charge',
      '{"fixedChargeCode":"organization_sso","increment":1}',
      ...ORGANIZATION
    ],
    command: 'org billing preview',
    route: {
      body: withNewField(organizationPreview),
      method: 'POST',
      path: `${ORGANIZATION_BILLING}/preview`,
      requestBody: {
        fixedCharge: { fixedChargeCode: 'organization_sso', increment: 1 },
        type: 'fixed_charge'
      }
    },
    schema: PreviewOrganizationBillingChangeOutputSchema,
    shows: 'America/Los_Angeles'
  })
]
