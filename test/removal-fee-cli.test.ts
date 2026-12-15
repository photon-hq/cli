import { Readable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { ApiError } from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type {
  GetProjectBillingOperationOutput,
  ListProjectSubscriptionsOutput,
  ListResourcesOutput
} from '#sdk-operations'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import {
  formatRemovalFee,
  formatRemovalFees,
  planChangeRemovalFeeConsequence,
  projectDeleteRemovalFeeConsequence,
  releasesDedicatedImessageLines,
  selectRemovalFee,
  sumRemovalFees
} from '../src/project/removal-fee.ts'
import type { Declared } from './golden/support.ts'
import {
  asOrganizationScope,
  asProjectRawScope,
  asProjectScope,
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  TEST_ORGANIZATION_ID,
  unusedDeviceScope
} from './project-test-support.ts'

const TIMESTAMP = '2026-07-31T18:00:00.000Z'
const PERIOD_END = '2026-08-31T18:00:00.000Z'
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const OPERATION_ID =
  'pho_bop_0000000000000000000000000000000000000000000000000000000000000001'

const projectFixture = {
  agentProfile: {
    avatarUrl: 'https://images.example.test/agent.png',
    firstName: 'Photon',
    lastName: 'Agent'
  },
  createdAt: TIMESTAMP,
  deletedAt: null,
  flags: ['beta'],
  managedBy: null,
  name: 'Alpha Project',
  organizationId: TEST_ORGANIZATION_ID,
  projectId: PROJECT_ID,
  slug: 'alpha-project',
  updatedAt: TIMESTAMP
}

const dedicatedLine = (
  id: string,
  options: {
    abilities?: string[]
    detail?: Record<string, unknown>
    state?: string
  } = {}
) => ({
  abilities: options.abilities ?? ['imessage', 'pstn_voice'],
  createdAt: TIMESTAMP,
  detail: {
    phoneNumber: '+14155550126',
    ...options.detail
  },
  id,
  projectId: PROJECT_ID,
  state: options.state ?? 'active',
  type: 'cosmos_line',
  updatedAt: TIMESTAMP
})

const feeQuote = (amountCents = 10_000, currency = 'USD') => ({
  removalFee: {
    amountCents,
    currency,
    reason: 'tos_violation'
  }
})

const planChangePreview = (
  unsoldFixedCharges: { fixedChargeCode: string; quantity: number }[]
) => ({
  balanceAfterCents: null,
  change: {
    effectiveAt: PERIOD_END,
    minimumCommitment: null,
    timing: 'period_end' as const,
    type: 'plan_change' as const,
    unsoldFixedCharges,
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
  nextCharge: null,
  nextInvoiceAt: null,
  timeZone: 'UTC',
  upcomingInvoices: []
})

const billingPlan = (planId: string, isDefault: boolean) => ({
  baseAmountCents: isDefault ? 0 : 25_000,
  category: 'platforms',
  categoryDisplayName: null,
  currency: 'USD',
  description: null,
  entitlements: [],
  fixedCharges: [],
  id: planId,
  interval: 'monthly',
  isDefault,
  minimumCommitment: null,
  name: isDefault ? 'Free' : 'Business',
  payInAdvance: true,
  scope: 'project',
  tier: isDefault ? 0 : 2,
  tierDisplayName: isDefault ? 'Free' : 'Business',
  usageCharges: [],
  usageThresholds: []
})

const SUBSCRIPTION_ID = `sub_${PROJECT_ID}_platforms`

const subscriptions = {
  subscriptions: [
    {
      category: 'platforms',
      entitlements: [],
      id: SUBSCRIPTION_ID,
      planId: 'business',
      scheduledPlanChange: null,
      standing: 'active',
      subject: { projectId: PROJECT_ID, type: 'project' }
    }
  ]
} satisfies Declared<NonNullable<ListProjectSubscriptionsOutput>>

const billingOperation = {
  completedAt: TIMESTAMP,
  createdAt: TIMESTAMP,
  error: null,
  id: OPERATION_ID,
  metadata: { subject: { projectId: PROJECT_ID, type: 'project' } },
  nextAction: null,
  response: {
    category: 'platforms',
    effectiveAt: PERIOD_END,
    planId: 'free',
    type: 'subscription.change_plan'
  },
  status: 'succeeded',
  type: 'subscription.change_plan',
  updatedAt: TIMESTAMP
} satisfies Declared<NonNullable<GetProjectBillingOperationOutput>>

type ResourcePage = NonNullable<ListResourcesOutput>

const createScope = (options: {
  preview?: ReturnType<typeof planChangePreview>
  resourceError?: ApiError
  resourcePages?: ResourcePage[]
}) => {
  const pages = options.resourcePages ?? [{ resources: [] }]
  let pageIndex = 0
  const listResources = vi.fn((): Promise<ResourcePage> => {
    if (options.resourceError !== undefined) {
      return Promise.reject(options.resourceError)
    }
    const page = pages[pageIndex] ?? { resources: [] }
    pageIndex += 1
    return Promise.resolve(page)
  })
  const deleteProject = vi.fn(() =>
    Promise.resolve({ ...projectFixture, deletedAt: TIMESTAMP })
  )
  const changePlan = vi.fn(() => Promise.resolve(billingOperation))
  const previewProjectBillingChange = vi.fn(() =>
    Promise.resolve(
      options.preview ??
        planChangePreview([
          { fixedChargeCode: 'imessage_dedicated_line', quantity: 2 }
        ])
    )
  )

  return {
    organizationScope: asOrganizationScope({
      projects: {
        list: vi.fn(() => Promise.resolve({ projects: [projectFixture] }))
      }
    }),
    projectRawScope: asProjectRawScope({}),
    projectScope: asProjectScope({
      billing: {
        changeProjectSubscriptionPlan: changePlan,
        getProjectBillingOperation: vi.fn(() =>
          Promise.resolve(billingOperation)
        ),
        listBillingPlans: vi.fn(() =>
          Promise.resolve({
            plans: [billingPlan('free', true), billingPlan('business', false)]
          })
        ),
        listProjectSubscriptions: vi.fn(() => Promise.resolve(subscriptions)),
        previewProjectBillingChange
      },
      delete: deleteProject,
      get: vi.fn(() => Promise.resolve(projectFixture)),
      platforms: { listResources }
    }),
    spies: {
      changePlan,
      deleteProject,
      listResources,
      previewProjectChange: previewProjectBillingChange
    }
  }
}

const invoke = async (
  args: string[],
  options: {
    answer?: string
    preview?: ReturnType<typeof planChangePreview>
    resourceError?: ApiError
    resourcePages?: ResourcePage[]
  } = {}
) => {
  const authenticated = await createAuthenticatedConfig()
  const { organizationScope, projectRawScope, projectScope, spies } =
    createScope(options)
  const atTerminal = options.answer !== undefined
  const stdin = Readable.from(
    atTerminal ? [options.answer ?? ''] : []
  ) as ReadableInput
  stdin.isTTY = atTerminal
  const stdout = collector(atTerminal)
  const stderr = collector(atTerminal)
  const exitCodes: number[] = []

  await runCli([...args, '--no-color'], {
    clock: instantPollClock(),
    configDirectory: authenticated.configDirectory,
    cwd: authenticated.configDirectory,
    deviceScope: unusedDeviceScope(),
    env: {},
    now: () => TEST_NOW,
    organizationScope,
    platform: 'linux',
    projectRawScope,
    projectScope,
    setExitCode: (code) => exitCodes.push(code),
    stderr,
    stdin,
    stdout
  })
  await authenticated.remove()
  return {
    exitCodes,
    spies,
    stderr: stripVTControlCharacters(stderr.value()),
    stdout: stdout.value()
  }
}

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('removal fee helpers', () => {
  test('selectRemovalFee accepts valid quotes and ignores invalid shapes', () => {
    expect(selectRemovalFee(feeQuote(10_000, ' usd '))).toEqual({
      amountCents: 10_000,
      currency: 'USD',
      reason: 'tos_violation'
    })
    expect(
      selectRemovalFee({
        removalFee: { amountCents: 10_000, currency: 'USD' }
      })
    ).toEqual({
      amountCents: 10_000,
      currency: 'USD'
    })
    for (const detail of [
      {},
      { removalFee: null },
      { removalFee: [10_000] },
      { removalFee: { amountCents: 0, currency: 'USD' } },
      { removalFee: { amountCents: -100, currency: 'USD' } },
      { removalFee: { amountCents: 100.5, currency: 'USD' } },
      { removalFee: { amountCents: 10_000, currency: '   ' } },
      { removalFee: { amountCents: '10000', currency: 'USD' } }
    ]) {
      expect(selectRemovalFee(detail)).toBeUndefined()
    }
  })

  test('sumRemovalFees and formatRemovalFees aggregate lines and format currency', () => {
    expect(sumRemovalFees([undefined, undefined])).toBeUndefined()

    const single = sumRemovalFees([
      undefined,
      { amountCents: 10_000, currency: 'USD', reason: 'tos_violation' }
    ])
    expect(single).toEqual({
      allTosViolation: true,
      lines: 1,
      totals: [{ amountCents: 10_000, currency: 'USD' }]
    })
    expect(single && formatRemovalFees(single)).toBe('$100')

    const fractional = formatRemovalFee({
      amountCents: 10_050,
      currency: 'USD'
    })
    expect(fractional).toBe('$100.50')

    const fallback = formatRemovalFee({
      amountCents: 10_000,
      currency: 'INVALID'
    })
    expect(fallback).toBe('100.00 INVALID')

    const mixed = sumRemovalFees([
      { amountCents: 10_000, currency: 'USD', reason: 'tos_violation' },
      { amountCents: 5000, currency: 'EUR', reason: 'other_reason' },
      { amountCents: 10_000, currency: 'USD', reason: 'tos_violation' }
    ])
    expect(mixed).toEqual({
      allTosViolation: false,
      lines: 3,
      totals: [
        { amountCents: 20_000, currency: 'USD' },
        { amountCents: 5000, currency: 'EUR' }
      ]
    })
    expect(mixed && formatRemovalFees(mixed)).toBe('$200 and €50')
  })

  test('uses neutral wording when a quote carries an unknown or omitted reason', () => {
    const unknownOne = {
      allTosViolation: false,
      lines: 1,
      totals: [{ amountCents: 10_000, currency: 'USD' }]
    }
    const unknownTwo = {
      allTosViolation: false,
      lines: 2,
      totals: [{ amountCents: 20_000, currency: 'USD' }]
    }

    expect(projectDeleteRemovalFeeConsequence(unknownOne)).toBe(
      'Deleting this project costs a one-off $100 removal fee for one of its dedicated iMessage lines.'
    )
    expect(projectDeleteRemovalFeeConsequence(unknownTwo)).toBe(
      'Deleting this project costs $200 in one-off removal fees for 2 of its dedicated iMessage lines.'
    )
    expect(planChangeRemovalFeeConsequence(unknownOne)).toBe(
      'Releasing one of those dedicated iMessage lines costs a one-off $100 removal fee if it still applies when the plan changes.'
    )
    expect(planChangeRemovalFeeConsequence(unknownTwo)).toBe(
      'Releasing 2 of those dedicated iMessage lines costs $200 in one-off removal fees for lines where the fee still applies when the plan changes.'
    )
  })

  test('releasesDedicatedImessageLines matches only imessage_dedicated_line', () => {
    expect(releasesDedicatedImessageLines([])).toBe(false)
    expect(
      releasesDedicatedImessageLines([
        { fixedChargeCode: 'whatsapp_personal_dedicated_line' }
      ])
    ).toBe(false)
    expect(
      releasesDedicatedImessageLines([
        { fixedChargeCode: 'whatsapp_personal_dedicated_line' },
        { fixedChargeCode: 'imessage_dedicated_line' }
      ])
    ).toBe(true)
  })
})

describe(`${CLI_NAME} project delete removal fee confirmation`, () => {
  const ONE_LINE_FEE = projectDeleteRemovalFeeConsequence({
    allTosViolation: true,
    lines: 1,
    totals: [{ amountCents: 10_000, currency: 'USD' }]
  })
  const TWO_LINE_FEE = projectDeleteRemovalFeeConsequence({
    allTosViolation: true,
    lines: 2,
    totals: [{ amountCents: 20_000, currency: 'USD' }]
  })

  test('prompts with the $100 removal fee when one line carries a quote', async () => {
    const resourcePages: ResourcePage[] = [
      {
        resources: [
          dedicatedLine('pho_res_00000000000000000000000001'),
          dedicatedLine('pho_res_00000000000000000000000002', {
            detail: feeQuote()
          })
        ]
      }
    ]

    const confirmed = await invoke(['project', 'delete', PROJECT_ID], {
      answer: 'Alpha Project\n',
      resourcePages
    })
    expect(confirmed.exitCodes).toEqual([])
    expect(confirmed.spies.deleteProject).toHaveBeenCalledTimes(1)
    expect(confirmed.stderr).toBe(
      `Delete project "Alpha Project" (${PROJECT_ID})? ${ONE_LINE_FEE}\nType Alpha Project to confirm: `
    )
    expect(confirmed.spies.listResources).toHaveBeenCalledWith(
      {
        path: { projectId: PROJECT_ID },
        query: {
          ability: 'imessage',
          pageSize: 200,
          state: 'active',
          type: 'cosmos_line'
        }
      },
      undefined
    )

    const declined = await invoke(['project', 'delete', PROJECT_ID], {
      answer: 'wrong\n',
      resourcePages
    })
    expect(declined.exitCodes).toEqual([1])
    expect(declined.spies.deleteProject).not.toHaveBeenCalled()
    expect(declined.stderr).toBe(
      `Delete project "Alpha Project" (${PROJECT_ID})? ${ONE_LINE_FEE}\nType Alpha Project to confirm: Cancelled.\n`
    )
  })

  test('sums fees across paginated pages and ignores retired or non-iMessage lines', async () => {
    const resourcePages: ResourcePage[] = [
      {
        nextPageToken: 'page-2',
        resources: [
          dedicatedLine('pho_res_00000000000000000000000001', {
            detail: feeQuote()
          }),
          dedicatedLine('pho_res_00000000000000000000000002', {
            detail: feeQuote(),
            state: 'retired'
          }),
          dedicatedLine('pho_res_00000000000000000000000004', {
            abilities: ['whatsapp_personal'],
            detail: feeQuote()
          })
        ]
      },
      {
        nextPageToken: 'page-3',
        resources: []
      },
      {
        resources: [
          dedicatedLine('pho_res_00000000000000000000000003', {
            detail: feeQuote()
          })
        ]
      }
    ]

    const json = await invoke(['project', 'delete', PROJECT_ID, '--json'], {
      resourcePages
    })
    expect(json.exitCodes).toEqual([2])
    expect(json.spies.deleteProject).not.toHaveBeenCalled()
    expect(json.spies.listResources).toHaveBeenCalledTimes(3)
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: `${TWO_LINE_FEE} Photon can't ask because --json is set.`
      }
    })
  })

  test('skips listing resources when --yes is passed', async () => {
    const result = await invoke([
      'project',
      'delete',
      PROJECT_ID,
      '--yes',
      '--json'
    ])
    expect(result.exitCodes).toEqual([])
    expect(result.spies.listResources).not.toHaveBeenCalled()
    expect(result.spies.deleteProject).toHaveBeenCalledTimes(1)
  })

  test('fails before confirmation when listing lines fails', async () => {
    const unavailable = new ApiError('service unavailable', {
      body: {
        code: 'SERVICE_UNAVAILABLE',
        detail: 'Platforms is temporarily unavailable.'
      },
      headers: new Headers(),
      operationId: 'listResources',
      status: 503
    })

    const asked = await invoke(['project', 'delete', PROJECT_ID], {
      answer: 'Alpha Project\n',
      resourceError: unavailable
    })
    expect(asked.exitCodes).toEqual([1])
    expect(asked.spies.deleteProject).not.toHaveBeenCalled()
    expect(asked.stderr).toContain(
      "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing. (SERVICE_UNAVAILABLE)"
    )
    expect(asked.stderr).toContain('Platforms is temporarily unavailable.')
    expect(asked.stderr).toContain(
      `Next: Run the command again: ${CLI_NAME} project delete ${PROJECT_ID} --no-color`
    )
    expect(asked.stderr).not.toContain('Type Alpha Project to confirm')

    const json = await invoke(['project', 'delete', PROJECT_ID, '--json'], {
      resourceError: unavailable
    })
    expect(json.exitCodes).toEqual([1])
    expect(json.spies.deleteProject).not.toHaveBeenCalled()
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        detail: 'Platforms is temporarily unavailable.',
        message:
          "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing.",
        next: [
          {
            description: 'Run the command again',
            run: `${CLI_NAME} project delete ${PROJECT_ID} --no-color --json`
          }
        ],
        retryable: true
      }
    })
  })

  test('explains the missing platforms:read permission and --yes option on 403', async () => {
    const forbidden = new ApiError('forbidden', {
      body: {
        code: 'FORBIDDEN',
        detail: 'Credential lacks platforms:read on this project.'
      },
      headers: new Headers(),
      operationId: 'listResources',
      status: 403
    })

    const asked = await invoke(['project', 'delete', PROJECT_ID], {
      answer: 'Alpha Project\n',
      resourceError: forbidden
    })
    expect(asked.exitCodes).toEqual([1])
    expect(asked.spies.deleteProject).not.toHaveBeenCalled()
    expect(asked.stderr).toContain(
      "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing. (FORBIDDEN)"
    )
    expect(asked.stderr).toContain(
      'Credential lacks platforms:read on this project.'
    )
    expect(asked.stderr).toContain(
      `1. Use a credential with platforms:read and run the command again: ${CLI_NAME} project delete ${PROJECT_ID} --no-color`
    )
    expect(asked.stderr).toContain(
      `2. Run it again with --yes only after a person has approved any removal fee (you do this): ${CLI_NAME} project delete ${PROJECT_ID} --no-color --yes`
    )
    expect(asked.stderr).not.toContain('Type Alpha Project to confirm')

    const json = await invoke(['project', 'delete', PROJECT_ID, '--json'], {
      resourceError: forbidden
    })
    expect(json.exitCodes).toEqual([1])
    expect(json.spies.deleteProject).not.toHaveBeenCalled()
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        detail: 'Credential lacks platforms:read on this project.',
        message:
          "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing.",
        next: [
          {
            description:
              'Use a credential with platforms:read and run the command again',
            run: `${CLI_NAME} project delete ${PROJECT_ID} --no-color --json`
          },
          {
            description:
              'Run it again with --yes only after a person has approved any removal fee',
            person: true,
            run: `${CLI_NAME} project delete ${PROJECT_ID} --no-color --json --yes`
          }
        ],
        retryable: false
      }
    })
  })
})

describe(`${CLI_NAME} project billing removal fee confirmation`, () => {
  const ONE_LINE_BILLING_FEE = planChangeRemovalFeeConsequence({
    allTosViolation: true,
    lines: 1,
    totals: [{ amountCents: 10_000, currency: 'USD' }]
  })
  const TWO_LINE_BILLING_FEE = planChangeRemovalFeeConsequence({
    allTosViolation: true,
    lines: 2,
    totals: [{ amountCents: 20_000, currency: 'USD' }]
  })

  test('plan purchase and subscription cancel include removal fees when releasing iMessage lines', async () => {
    const oneFeeLine: ResourcePage[] = [
      {
        resources: [
          dedicatedLine('pho_res_00000000000000000000000001', {
            detail: feeQuote()
          })
        ]
      }
    ]
    const twoFeeLines: ResourcePage[] = [
      {
        resources: [
          dedicatedLine('pho_res_00000000000000000000000001', {
            detail: feeQuote()
          }),
          dedicatedLine('pho_res_00000000000000000000000002', {
            detail: feeQuote()
          })
        ]
      }
    ]

    const purchaseJson = await invoke(
      [
        'project',
        'billing',
        'plan',
        'purchase',
        '--category',
        'platforms',
        '--plan-code',
        'free',
        '--project',
        PROJECT_ID,
        '--json'
      ],
      { resourcePages: oneFeeLine }
    )
    expect(purchaseJson.exitCodes).toEqual([2])
    expect(purchaseJson.spies.changePlan).not.toHaveBeenCalled()
    expect(JSON.parse(purchaseJson.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: `It takes effect on ${PERIOD_END}, and Photon then releases imessage_dedicated_line x2. ${ONE_LINE_BILLING_FEE} Photon can't ask because --json is set.`
      }
    })

    const cancelAsked = await invoke(
      [
        'project',
        'billing',
        'subscription',
        'cancel',
        '--category',
        'platforms',
        '--project',
        PROJECT_ID
      ],
      { answer: 'y\n', resourcePages: twoFeeLines }
    )
    expect(cancelAsked.exitCodes).toEqual([])
    expect(cancelAsked.spies.changePlan).toHaveBeenCalledTimes(1)
    expect(cancelAsked.stderr).toContain(
      `Cancel the Business plan for project ${PROJECT_ID}? It moves to Free on ${PERIOD_END}, and Photon then releases imessage_dedicated_line x2. ${TWO_LINE_BILLING_FEE} [y/N] `
    )
  })

  test('does not list iMessage lines when the plan change releases only other charges', async () => {
    const result = await invoke(
      [
        'project',
        'billing',
        'plan',
        'purchase',
        '--category',
        'platforms',
        '--plan-code',
        'free',
        '--project',
        PROJECT_ID,
        '--json'
      ],
      {
        preview: planChangePreview([
          { fixedChargeCode: 'whatsapp_personal_dedicated_line', quantity: 1 }
        ]),
        resourcePages: [
          {
            resources: [
              dedicatedLine('pho_res_00000000000000000000000001', {
                detail: feeQuote()
              })
            ]
          }
        ]
      }
    )
    expect(result.exitCodes).toEqual([2])
    expect(result.spies.listResources).not.toHaveBeenCalled()
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: `It takes effect on ${PERIOD_END}, and Photon then releases whatsapp_personal_dedicated_line x1. Photon can't ask because --json is set.`
      }
    })
  })

  test('fails before confirmation when listing iMessage lines fails during plan downgrade', async () => {
    const unavailable = new ApiError('service unavailable', {
      body: {
        code: 'SERVICE_UNAVAILABLE',
        detail: 'Platforms is temporarily unavailable.'
      },
      headers: new Headers(),
      operationId: 'listResources',
      status: 503
    })

    const result = await invoke(
      [
        'project',
        'billing',
        'subscription',
        'cancel',
        '--category',
        'platforms',
        '--project',
        PROJECT_ID,
        '--json'
      ],
      { resourceError: unavailable }
    )
    expect(result.exitCodes).toEqual([1])
    expect(result.spies.changePlan).not.toHaveBeenCalled()
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        detail: 'Platforms is temporarily unavailable.',
        message:
          "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing.",
        next: [
          {
            description: 'Run the command again',
            run: `${CLI_NAME} project billing subscription cancel --no-color --json --category platforms --project ${PROJECT_ID}`
          }
        ],
        retryable: true
      }
    })
  })

  test('explains the missing platforms:read permission and --yes option on 403 during plan downgrade', async () => {
    const forbidden = new ApiError('forbidden', {
      body: {
        code: 'FORBIDDEN',
        detail: 'Credential lacks platforms:read on this project.'
      },
      headers: new Headers(),
      operationId: 'listResources',
      status: 403
    })

    const cancelResult = await invoke(
      [
        'project',
        'billing',
        'subscription',
        'cancel',
        '--category',
        'platforms',
        '--project',
        PROJECT_ID,
        '--json'
      ],
      { resourceError: forbidden }
    )
    expect(cancelResult.exitCodes).toEqual([1])
    expect(cancelResult.spies.changePlan).not.toHaveBeenCalled()
    expect(JSON.parse(cancelResult.stdout)).toMatchObject({
      error: {
        code: 'FORBIDDEN',
        detail: 'Credential lacks platforms:read on this project.',
        message:
          "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing.",
        next: [
          {
            description:
              'Use a credential with platforms:read and run the command again',
            run: `${CLI_NAME} project billing subscription cancel --no-color --json --category platforms --project ${PROJECT_ID}`
          },
          {
            description:
              'Run it again with --yes only after a person has approved any removal fee',
            person: true,
            run: `${CLI_NAME} project billing subscription cancel --no-color --json --category platforms --project ${PROJECT_ID} --yes`
          }
        ],
        retryable: false
      }
    })

    const purchaseResult = await invoke(
      [
        'project',
        'billing',
        'plan',
        'purchase',
        '--category',
        'platforms',
        '--plan-code',
        'free',
        '--project',
        PROJECT_ID
      ],
      { answer: 'y\n', resourceError: forbidden }
    )
    expect(purchaseResult.exitCodes).toEqual([1])
    expect(purchaseResult.spies.changePlan).not.toHaveBeenCalled()
    expect(purchaseResult.stderr).toContain(
      "Photon couldn't check this project's dedicated iMessage lines for removal fees, and changed nothing. (FORBIDDEN)"
    )
    expect(purchaseResult.stderr).toContain(
      `1. Use a credential with platforms:read and run the command again: ${CLI_NAME} project billing plan purchase --no-color --category platforms --plan-code free --project ${PROJECT_ID}`
    )
    expect(purchaseResult.stderr).toContain(
      `2. Run it again with --yes only after a person has approved any removal fee (you do this): ${CLI_NAME} project billing plan purchase --no-color --category platforms --plan-code free --project ${PROJECT_ID} --yes`
    )
  })
})
