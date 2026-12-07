import {
  type GetBillingOperationOutput,
  GetBillingOperationOutputSchema,
  type GetBillingOverviewOutput,
  GetBillingOverviewOutputSchema,
  type GetEffectiveTermsOutput,
  GetEffectiveTermsOutputSchema,
  type GetOrganizationBillingOverviewOutput,
  GetOrganizationBillingOverviewOutputSchema,
  type GetOrganizationCreditOutput,
  GetOrganizationCreditOutputSchema,
  type GetOrganizationTermsOutput,
  GetOrganizationTermsOutputSchema,
  type GetProjectOutput,
  type ListBillingPlansOutput,
  type ListCreditActivityOutput,
  ListCreditActivityOutputSchema,
  type ListInvoicesOutput,
  ListInvoicesOutputSchema,
  type ListProjectSubscriptionsOutput,
  ListProjectSubscriptionsOutputSchema,
  type PreviewOrganizationChangeOutput,
  PreviewOrganizationChangeOutputSchema,
  type PreviewProjectChangeOutput,
  PreviewProjectChangeOutputSchema
} from '@photon-ai/api-public'
import { z } from 'zod'
import {
  buildsDocument,
  type Declared,
  type FakeRoute,
  type GoldenCase,
  PLANTED,
  printsResponse,
  withNewField
} from './support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const OPERATION_ID = `pho_bop_${'0123456789abcdef'.repeat(4)}`
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const BILLING = `${PROJECT_PATH}/billing`
const PLANS = `${BILLING}/plans`
const OPERATION = `${BILLING}/operations/${OPERATION_ID}`
const ORGANIZATION_BILLING = `/v1/organizations/${ORGANIZATION_ID}/billing`
const TERMS = `${ORGANIZATION_BILLING}/projects/${PROJECT_ID}/terms`
const PURCHASE = `${ORGANIZATION_BILLING}/projects/${PROJECT_ID}/purchase`
const CATEGORY = 'platforms'
const createdAt = '2026-07-31T18:00:00.000Z'
const submittedAt = '2026-08-01T18:00:00.000Z'
const resolvedAt = '2026-08-01T18:00:05.000Z'
const periodStart = '2026-08-01T00:00:00.000Z'
const periodEnd = '2026-09-01T00:00:00.000Z'

const project = {
  agentProfile: {
    avatarUrl: 'https://images.example.test/agents/ada.png',
    firstName: 'Ada',
    lastName: 'Lovelace'
  },
  billingInitialization: 'completed',
  createdAt,
  deletedAt: null,
  name: 'Acme Support',
  organizationId: ORGANIZATION_ID,
  projectId: PROJECT_ID,
  slug: 'acme-support',
  updatedAt: createdAt
} satisfies Declared<GetProjectOutput>

// Every billing command that reaches the organization's billing reads the
// project first, for its organization ID.
const projectRoute = {
  body: project,
  method: 'GET',
  path: PROJECT_PATH
} as const satisfies FakeRoute

type Plan = ListBillingPlansOutput['plans'][string][number]

const freePlan = {
  baseAmountCents: 0,
  categoryDisplayName: 'Platforms',
  currency: 'USD',
  description: 'Shared lines for trying Photon.',
  entitlements: [
    { featureKey: 'imessage_shared_lines.max_user_assignments', value: '1' }
  ],
  fixedCharges: [],
  interval: 'monthly',
  isDefault: true,
  minimumCommitment: null,
  name: 'Free',
  payInAdvance: true,
  planCode: 'free',
  tier: 0,
  tierDisplayName: 'Free',
  usageCharges: [],
  usageThresholds: []
} satisfies Declared<Plan>

const businessPlan = {
  ...freePlan,
  baseAmountCents: 25_000,
  description: 'Dedicated lines and more assignments.',
  entitlements: [
    { featureKey: 'imessage_shared_lines.max_user_assignments', value: '5' }
  ],
  isDefault: false,
  minimumCommitment: { amountCents: 25_000, displayName: 'Platform minimum' },
  name: 'Business',
  planCode: 'business',
  tier: 1,
  tierDisplayName: 'Business',
  usageThresholds: [
    { amountCents: 50_000, displayName: 'Usage alert', recurring: false }
  ]
} satisfies Declared<Plan>

const plans = {
  plans: { [CATEGORY]: [freePlan, businessPlan] }
} satisfies Declared<ListBillingPlansOutput>

const subscription = {
  baseAmountCents: 25_000,
  cancelsAt: null,
  category: CATEGORY,
  categoryDisplayName: 'Platforms',
  currency: 'USD',
  currentPeriodEnd: periodEnd,
  entitlements: businessPlan.entitlements,
  fixedCharges: [],
  minimumCommitment: businessPlan.minimumCommitment,
  planCode: 'business',
  planName: 'Business',
  status: 'active',
  tierDisplayName: 'Business'
} satisfies Declared<GetBillingOverviewOutput['subscriptions'][number]>

const overview = {
  entitlementsVersion: 7,
  subscriptions: [withNewField(subscription)],
  usage: [
    withNewField({
      amountCents: 1250,
      category: CATEGORY,
      categoryDisplayName: 'Platforms',
      currency: 'USD',
      displayName: 'iMessage messages',
      metricCode: 'imessage_message',
      units: 125
    } satisfies Declared<GetBillingOverviewOutput>['usage'][number])
  ]
} satisfies Declared<GetBillingOverviewOutput>

const freeOverview = {
  ...overview,
  subscriptions: [
    {
      ...subscription,
      baseAmountCents: 0,
      entitlements: freePlan.entitlements,
      minimumCommitment: null,
      planCode: 'free',
      planName: 'Free',
      tierDisplayName: 'Free'
    }
  ]
} satisfies Declared<GetBillingOverviewOutput>

const subscriptionTerms = {
  cancelsAt: null,
  category: CATEGORY,
  coupons: [],
  currentPeriodEnd: periodEnd,
  currentPeriodStart: periodStart,
  nextBillingAt: periodEnd,
  paymentMode: 'automatic',
  plan: businessPlan,
  planSource: 'catalog',
  scheduledPlanChange: null
} satisfies Declared<GetEffectiveTermsOutput['subscriptions'][number]>

const terms = {
  subscriptions: [subscriptionTerms],
  timeZone: 'UTC'
} satisfies Declared<GetEffectiveTermsOutput>

// The business plan with the change to the free plan scheduled for the
// period end, as a cancellation leaves it.
const scheduledTerms = {
  ...terms,
  subscriptions: [
    withNewField({
      ...subscriptionTerms,
      scheduledPlanChange: { effectiveAt: periodEnd, planCode: 'free' }
    } satisfies Declared<GetEffectiveTermsOutput>['subscriptions'][number])
  ]
} satisfies Declared<GetEffectiveTermsOutput>

const invoices = {
  invoices: [
    withNewField({
      amountDueCents: 0,
      currency: 'USD',
      invoiceId: 'inv_01h455vb4pex5vsknk084sn02q',
      issuedAt: submittedAt,
      kind: 'subscription',
      number: 'INV-2026-0008',
      pageUrl: null,
      paymentActionRequired: false,
      paymentDueAt: null,
      paymentOverdue: false,
      paymentProcessing: false,
      paymentStatus: 'succeeded',
      pdfUrl: 'https://billing.example.test/invoices/INV-2026-0008.pdf',
      status: 'finalized',
      subjects: [{ projectId: PROJECT_ID, type: 'project' }],
      totalCents: 26_250
    } satisfies Declared<ListInvoicesOutput>['invoices'][number]),
    {
      amountDueCents: 4900,
      currency: 'USD',
      invoiceId: 'inv_01h455vb4pex5vsknk084sn02r',
      issuedAt: null,
      kind: 'one_off',
      number: 'INV-2026-0009',
      pageUrl: null,
      paymentActionRequired: true,
      paymentDueAt: periodEnd,
      paymentOverdue: false,
      paymentProcessing: false,
      paymentStatus: 'pending',
      pdfUrl: null,
      status: 'pending',
      subjects: [{ organizationId: ORGANIZATION_ID, type: 'organization' }],
      totalCents: 4900
    }
  ],
  nextCursor: 'invoices_token_2',
  nextPageToken: 'invoices_token_2'
} satisfies Declared<ListInvoicesOutput>

const pendingOperation = {
  failure: null,
  kind: 'change_plan',
  operationId: OPERATION_ID,
  paymentAction: null,
  resolvedAt: null,
  result: null,
  status: 'pending',
  submittedAt
} satisfies Declared<GetBillingOperationOutput>

const settledOperation = withNewField({
  failure: null,
  kind: 'change_plan',
  operationId: OPERATION_ID,
  paymentAction: null,
  resolvedAt,
  result: { effectiveAt: periodEnd, type: 'version', version: 'version_8' },
  status: 'succeeded',
  submittedAt
} satisfies Declared<GetBillingOperationOutput>)

const failedOperation = withNewField({
  failure: {
    code: 'payment_failed',
    detail: 'payment_declined',
    retryable: false,
    unsoldFixedCharges: []
  },
  kind: 'change_plan',
  operationId: OPERATION_ID,
  paymentAction: null,
  resolvedAt,
  result: null,
  status: 'failed',
  submittedAt
} satisfies Declared<GetBillingOperationOutput>)

// A plan change answers with the pending operation, and the CLI polls the
// operation until it settles.
const changeRoutes = (planCode: string): readonly FakeRoute[] => [
  { ...projectRoute },
  {
    body: pendingOperation,
    method: 'POST',
    path: PURCHASE,
    requestBody: { category: CATEGORY, planCode },
    status: 202
  }
]

const settledRoute = {
  body: settledOperation,
  method: 'GET',
  path: OPERATION
} as const satisfies FakeRoute

const OverviewSchema = z.strictObject({
  billing: GetBillingOverviewOutputSchema,
  terms: GetEffectiveTermsOutputSchema
})

const CancelledSchema = z.strictObject({
  operation: GetBillingOperationOutputSchema,
  subscription: z.strictObject({
    cancellationScheduled: z.literal(true),
    cancelsAt: z.string().nullable(),
    category: z.string()
  })
})

const ssoCharge = {
  chargeModel: 'standard',
  displayName: 'SSO',
  fixedChargeCode: 'organization_sso',
  payInAdvance: true,
  pricing: { amount: '220', tiers: [] },
  prorated: true,
  quantity: 1
}

const organizationOverview = {
  currentPeriod: {
    currency: 'USD',
    estimatedTotalCents: 22_000,
    periodEnd,
    periodStart,
    transferBalanceCents: 0,
    usageCents: 0,
    usageLimitCents: null
  },
  entitlementsVersion: 13,
  subscription: {
    baseAmountCents: 0,
    cancelsAt: null,
    currency: 'USD',
    currentPeriodEnd: periodEnd,
    entitlements: [],
    fixedCharges: [ssoCharge],
    minimumCommitment: null,
    planCode: 'organization_standard',
    planName: 'Organization Standard',
    status: 'active'
  }
} satisfies Declared<GetOrganizationBillingOverviewOutput>

const credit = {
  balanceCents: 16_667,
  currency: 'USD'
} satisfies Declared<GetOrganizationCreditOutput>

const creditActivity = {
  entries: [
    {
      amountCents: 2500,
      balanceAfterCents: 16_667,
      creditNote: { id: 'credit-note-1', number: 'CN-0001' },
      currency: 'USD',
      invoice: null,
      kind: 'issued',
      occurredAt: '2026-07-14T18:00:00.000Z',
      source: {
        chargeCode: 'sms_local_us_number',
        chargeName: 'SMS local number',
        description: null,
        kind: 'release',
        subject: null
      },
      walletTransaction: null
    }
  ],
  nextPage: 2,
  nextPageToken: 'credit-page-2'
} satisfies Declared<ListCreditActivityOutput>

const organizationTerms = {
  subscription: {
    cancelsAt: null,
    coupons: [],
    currentPeriodEnd: periodEnd,
    currentPeriodStart: periodStart,
    nextBillingAt: periodEnd,
    paymentMode: 'automatic',
    plan: {
      baseAmountCents: 0,
      categoryDisplayName: null,
      currency: 'USD',
      description: null,
      entitlements: [],
      fixedCharges: [ssoCharge],
      interval: 'monthly',
      isDefault: true,
      minimumCommitment: null,
      name: 'Organization Standard',
      payInAdvance: false,
      planCode: 'organization_standard',
      tier: null,
      tierDisplayName: null,
      usageCharges: [],
      usageThresholds: []
    },
    planSource: 'catalog',
    scheduledPlanChange: null
  },
  timeZone: 'America/Los_Angeles'
} satisfies Declared<GetOrganizationTermsOutput>

const projectSubscriptions = {
  subscriptions: [
    {
      baseAmountCents: 25_000,
      category: CATEGORY,
      categoryDisplayName: 'Platforms',
      currency: 'USD',
      minimumCommitment: businessPlan.minimumCommitment,
      planCode: 'business',
      planName: 'Business',
      status: 'active',
      tierDisplayName: 'Business'
    }
  ]
} satisfies Declared<ListProjectSubscriptionsOutput>

const previewLine = (code: string, name: string, amountCents: number) =>
  ({
    amountCents,
    code,
    discountCents: 0,
    kind: code === 'organization_sso' ? 'fixed_charge' : 'subscription',
    name,
    periodEnd,
    periodStart,
    units: '1.0'
  }) as const

const organizationPreview = {
  balanceAfterCents: 10_067,
  change: {
    quote: { amount: '220', currency: 'USD', currentPeriodEnd: periodEnd },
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
} satisfies Declared<PreviewOrganizationChangeOutput>

const projectPreview = {
  balanceAfterCents: null,
  change: {
    effectiveAt: periodEnd,
    minimumCommitment: {
      amountCents: 25_000,
      currentPeriodAmountCents: 25_000,
      currentPeriodEnd: periodEnd,
      currentPeriodStart: periodStart
    },
    timing: 'period_end',
    type: 'plan_change',
    unsoldFixedCharges: [],
    unusedTimeCredit: null
  },
  dueLater: { currency: 'USD', lines: [], totalCents: 0 },
  dueNow: {
    creditsCents: 0,
    currency: 'USD',
    discountCents: 0,
    feesCents: 0,
    lines: [],
    taxesCents: 0,
    totalCents: 0
  },
  nextCharge: { amountCents: 25_000, at: periodEnd, currency: 'USD' },
  nextInvoiceAt: null,
  timeZone: 'America/Los_Angeles',
  upcomingInvoices: [
    {
      at: periodEnd,
      invoice: {
        creditsCents: 0,
        currency: 'USD',
        discountCents: 0,
        feesCents: 25_000,
        lines: [previewLine('business', 'Business', 25_000)],
        taxesCents: 0,
        totalCents: 25_000
      }
    }
  ]
} satisfies Declared<PreviewProjectChangeOutput>

const previewedProject = withNewField(projectPreview)

const UncancelledSchema = z.strictObject({
  subscription: z.strictObject({
    cancellationScheduled: z.literal(false),
    cancelsAt: z.null(),
    category: z.string()
  })
})

const ResumedSchema = z.strictObject({
  operation: GetBillingOperationOutputSchema,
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

export const BILLING_GOLDENS: readonly GoldenCase[] = [
  // Invoices belong to the project's organization, so the CLI reads the
  // project for its organization ID first.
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
    schema: ListInvoicesOutputSchema,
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
    schema: GetBillingOperationOutputSchema,
    shows: 'version_8'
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
    schema: GetBillingOperationOutputSchema,
    shows: 'payment_declined'
  },
  // It reads the overview and the effective terms at once, and the terms
  // read reads the project for its organization ID first.
  {
    args: PROJECT,
    command: 'project billing overview',
    concurrent: 3,
    document: { billing: overview, terms: scheduledTerms },
    embeds: ['billing', 'terms'],
    routes: [
      { body: overview, method: 'GET', path: BILLING },
      projectRoute,
      { body: scheduledTerms, method: 'GET', path: TERMS }
    ],
    schema: OverviewSchema,
    shows: `free on ${periodEnd}`
  },
  {
    args: [
      '--category',
      CATEGORY,
      '--plan-code',
      'business',
      ...PROJECT,
      '--yes'
    ],
    command: 'project billing plan purchase',
    document: settledOperation,
    routes: [...changeRoutes('business'), settledRoute],
    schema: GetBillingOperationOutputSchema,
    shows: `Completed plan purchase ${OPERATION_ID}.`
  },
  // It reads the plan catalog and the overview at once, moves the project to
  // the category's default plan, and prints the operation it settles as
  // beside what the change means for the subscription. Text shows the
  // default plan's name from the catalog.
  buildsDocument({
    args: ['--category', CATEGORY, ...PROJECT, '--yes'],
    build: (operation: typeof settledOperation) => ({
      operation,
      subscription: {
        cancellationScheduled: true,
        cancelsAt: operation.result.effectiveAt,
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
          plans: {
            [CATEGORY]: [{ ...freePlan, name: `a${PLANTED}Free` }, businessPlan]
          }
        } satisfies Declared<ListBillingPlansOutput>,
        plantedOn: 'stdout'
      },
      { body: overview, method: 'GET', path: BILLING },
      ...changeRoutes('free'),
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
      { body: freeOverview, method: 'GET', path: BILLING, unshown: true }
    ],
    schema: UncancelledSchema,
    shows: `The project is on the default ${CATEGORY} plan; nothing changed.`,
    showsNoApiText: true
  },
  // It reads the overview and the effective terms at once, changes to the
  // plan the project holds, which drops the change scheduled for the period
  // end, and prints the operation it settles as. Text shows the plan's name
  // from the overview and the date from the terms.
  buildsDocument({
    args: ['--category', CATEGORY, ...PROJECT],
    build: (operation: typeof settledOperation) => ({
      operation,
      subscription: { category: CATEGORY, resumed: true }
    }),
    command: 'project billing subscription resume',
    concurrent: 3,
    from: [settledRoute],
    routes: [
      {
        body: overview,
        method: 'GET',
        path: BILLING,
        planted: {
          ...overview,
          subscriptions: [{ ...subscription, planName: `a${PLANTED}Business` }]
        } satisfies Declared<GetBillingOverviewOutput>,
        plantedOn: 'stdout'
      },
      projectRoute,
      {
        body: scheduledTerms,
        method: 'GET',
        path: TERMS,
        planted: {
          ...scheduledTerms,
          subscriptions: [
            {
              ...subscriptionTerms,
              scheduledPlanChange: {
                effectiveAt: `a${PLANTED}${periodEnd}`,
                planCode: 'free'
              }
            }
          ]
        } satisfies Declared<GetEffectiveTermsOutput>,
        plantedOn: 'stdout'
      },
      ...changeRoutes('business'),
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
    concurrent: 3,
    document: { subscription: { category: CATEGORY, resumed: false } },
    routes: [
      { body: overview, method: 'GET', path: BILLING, unshown: true },
      { ...projectRoute, unshown: true },
      { body: terms, method: 'GET', path: TERMS, unshown: true }
    ],
    schema: UnresumedSchema,
    shows: `The ${CATEGORY} subscription has no change scheduled for the period end; nothing changed.`,
    showsNoApiText: true
  },
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing overview',
    route: {
      body: withNewField(organizationOverview),
      method: 'GET',
      path: ORGANIZATION_BILLING
    },
    schema: GetOrganizationBillingOverviewOutputSchema,
    shows: 'Organization Standard'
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
  // --limit and --page-token page it with pageSize and pageToken; the
  // deprecated page is never sent.
  printsResponse({
    args: [...ORGANIZATION, '--limit', '1', '--page-token', 'credit-page-1'],
    command: 'org billing credit activity list',
    route: {
      body: withNewField(creditActivity),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/credit/activity?pageSize=1&pageToken=credit-page-1`
    },
    schema: ListCreditActivityOutputSchema,
    shows: 'issued'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org billing terms view',
    route: {
      body: withNewField(organizationTerms),
      method: 'GET',
      path: `${ORGANIZATION_BILLING}/terms`
    },
    schema: GetOrganizationTermsOutputSchema,
    shows: 'America/Los_Angeles'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project billing subscription list',
    route: {
      body: withNewField(projectSubscriptions),
      method: 'GET',
      path: `${BILLING}/subscriptions`
    },
    schema: ListProjectSubscriptionsOutputSchema,
    shows: 'Business'
  }),
  // A preview changes nothing, so it runs without --yes.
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
        fixedCharge: { fixedChargeCode: 'organization_sso', increment: 1 }
      }
    },
    schema: PreviewOrganizationChangeOutputSchema,
    shows: 'America/Los_Angeles'
  }),
  // The project's path names its organization, so the CLI reads the project
  // first, for its organization ID.
  {
    args: ['--category', CATEGORY, '--plan-code', 'business', ...PROJECT],
    command: 'project billing preview',
    document: previewedProject,
    routes: [
      projectRoute,
      {
        body: previewedProject,
        method: 'POST',
        path: `${ORGANIZATION_BILLING}/projects/${PROJECT_ID}/preview`,
        requestBody: { category: CATEGORY, planCode: 'business' }
      }
    ],
    schema: PreviewProjectChangeOutputSchema,
    shows: 'America/Los_Angeles'
  }
]
