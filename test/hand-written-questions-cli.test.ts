import { describe, expect, test } from 'vitest'
import { GOLDEN_CASES } from './golden/cases.ts'
import {
  type FakeRoute,
  type GoldenCase,
  startFakeApi
} from './golden/support.ts'

// The hand-written commands whose writes' risk marks call for a question, as
// a generated write's do (scripts/commands/hand-written-writes.ts). For each
// golden case that runs one with --yes, and so shows it goes ahead with
// --yes: at a terminal it asks, sends nothing when the answer is no, and
// sends what the golden case sends when it's yes; where it can't ask, it
// fails with CONFIRMATION_REQUIRED naming --yes and sends nothing.

const ASKING = [
  'org 10dlc brand otp verify',
  'org billing payment-method setup',
  'org invitation accept',
  'org member invite',
  'project agent-profile avatar upload',
  'project agent-profile edit',
  'project billing subscription resume',
  'project platform email connect',
  'project platform imessage assignment create',
  'project platform telegram connect',
  'project platform whatsapp-business number add',
  'project webhook create',
  'project webhook edit'
] as const

const WEBHOOK_EDIT_QUESTION =
  'Update webhook destination pho_whd_01h455vb4pex5vsknk084sn02q in project pho_prj_00000000000000000000000001?'

// What webhook edit's question adds when the edit disables the destination,
// in the words the webhooks contract gives `status: disabled`.
const DISABLE_CONSEQUENCE =
  ' Disabling it stops deliveries; events produced while it is disabled are not delivered later.'

// The question each command asks at a terminal, for its golden case's
// arguments.
const QUESTIONS: Readonly<Record<(typeof ASKING)[number], string>> = {
  'org 10dlc brand otp verify':
    "Verify 10DLC brand pho_brd_00000000000000000000000001 in organization pho_org_00000000000000000000000001 with its one-time code? A wrong code uses up one of the brand's attempts.",
  'org billing payment-method setup':
    'Start payment setup for organization pho_org_00000000000000000000000001? Its checkout page adds or replaces the card Photon charges for the organization.',
  'org invitation accept':
    'Join organization Acme (pho_org_00000000000000000000000001) as member?',
  'org member invite':
    'Invite grace@example.test to organization pho_org_00000000000000000000000001 as member? Photon emails the address a link to join, which stays valid for 7 days.',
  'project agent-profile avatar upload':
    'Replace the agent avatar of project pho_prj_00000000000000000000000001 with [CWD]/avatar.png? The people your project messages see the change.',
  'project agent-profile edit':
    'Change the agent profile of project pho_prj_00000000000000000000000001? The people your project messages see the change.',
  'project billing subscription resume':
    'Keep the Business plan for platforms in project pho_prj_00000000000000000000000001, dropping the change scheduled for 2026-09-01T00:00:00.000Z? The project stays on Business after 2026-09-01T00:00:00.000Z.',
  'project platform email connect':
    "Connect email domain mail.example.test to project pho_prj_00000000000000000000000001? It counts toward the project's email domain limit.",
  'project platform imessage assignment create':
    "Assign a shared iMessage line to +14155550123 in project pho_prj_00000000000000000000000001? It uses one of the project's iMessage seats, and Photon emails an invitation to ada@example.test.",
  'project platform telegram connect':
    'Connect a Telegram bot to project pho_prj_00000000000000000000000001? Photon starts a bot setup that you finish in Telegram, or continues the one in progress.',
  'project platform whatsapp-business number add':
    'Connect +14155550127 (pho_res_01h455vb4pex5vsknk084sn04c) to WhatsApp Business account 112233445566778 in project pho_prj_00000000000000000000000001? Photon registers the number with Meta as a WhatsApp sender.',
  'project webhook create':
    'Create webhook destination Production hook for https://hooks.example.test/deliver in project pho_prj_00000000000000000000000001? Photon starts sending the selected events to that URL.',
  'project webhook edit': `${WEBHOOK_EDIT_QUESTION}${DISABLE_CONSEQUENCE}`
}

// invitation accept previews the invitation before it asks, for the
// organization and the role the question names: a read-only POST that only a
// run without --yes sends.
const PREVIEW_INVITATION = GOLDEN_CASES.find(
  ({ command }) => command === 'org invitation preview'
)?.routes[0]

// subscription resume reads the subscription again once a person answers,
// to keep the plan only while the same change is still scheduled.
const RESUME = 'project billing subscription resume'
const isSubscriptionsRead = ({ method, path }: FakeRoute): boolean =>
  method === 'GET' && path.endsWith('/subscriptions')

// The golden case's routes, and those a run without --yes adds.
const routesWithoutYes = (golden: GoldenCase): readonly FakeRoute[] => {
  if (golden.command === 'org invitation accept' && PREVIEW_INVITATION) {
    return [PREVIEW_INVITATION, ...golden.routes]
  }
  const reread = golden.routes.find(isSubscriptionsRead)
  if (golden.command === RESUME && reread) {
    return [...golden.routes, { ...reread }]
  }
  return golden.routes
}

const confirmed = GOLDEN_CASES.filter(
  (golden) =>
    (ASKING as readonly string[]).includes(golden.command) &&
    golden.args.includes('--yes')
)

// The message of a confirmation Photon can't ask for.
const REFUSAL = /^This would .+\. Confirm it with --yes\.$/u

const errorOf = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

// The requests a run sends that could change something: any but a GET and
// the invitation preview.
const writes = (requests: readonly { method: string; path: string }[]) =>
  requests.filter(
    ({ method, path }) =>
      !(method === 'GET' || path === PREVIEW_INVITATION?.path)
  )

const runWithoutYes = async (
  golden: GoldenCase,
  flags: readonly string[],
  answer?: boolean
) => {
  const api = await startFakeApi(
    routesWithoutYes(golden),
    golden.files,
    golden.journal
  )
  const questions: string[] = []
  try {
    const result = await api.run(
      [
        ...golden.command.split(' '),
        ...golden.args.filter((arg) => arg !== '--yes'),
        ...flags
      ],
      golden.stdin,
      answer === undefined
        ? undefined
        : async (question) => {
            questions.push(question)
            return await Promise.resolve(answer)
          }
    )
    return { ...result, questions, requests: api.requests }
  } finally {
    await api.close()
  }
}

test('a golden case runs each asking command with --yes', () => {
  expect(
    ASKING.filter(
      (command) => !confirmed.some((golden) => golden.command === command)
    )
  ).toEqual([])
})

describe.each(confirmed)('$command $args', (golden) => {
  const goldenWrites = writes(golden.routes)

  test('at a terminal, asks its question once, and sends no write when the answer is no', async () => {
    const declined = await runWithoutYes(golden, [], false)

    expect(declined.questions).toEqual([
      QUESTIONS[golden.command as (typeof ASKING)[number]]
    ])
    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toContain('Cancelled.')
    expect(writes(declined.requests)).toEqual([])
  })

  test('at a terminal, sends what --yes sends when the answer is yes', async () => {
    const accepted = await runWithoutYes(golden, ['--json'], true)

    expect(accepted.questions).toHaveLength(1)
    expect(accepted.exitCodes).toEqual([])
    expect(
      writes(accepted.requests).map(({ method, path }) => ({ method, path }))
    ).toEqual(goldenWrites.map(({ method, path }) => ({ method, path })))
    expect(JSON.parse(accepted.stdout)).toEqual(
      JSON.parse(JSON.stringify(golden.document))
    )
  })

  test('without --yes and a terminal, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends no write', async () => {
    const refused = await runWithoutYes(golden, ['--json'])

    expect(refused.exitCodes).toEqual([2])
    expect(errorOf(refused.stdout)).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: expect.stringMatching(REFUSAL),
      next: [expect.objectContaining({ run: expect.stringContaining('--yes') })]
    })
    expect(writes(refused.requests)).toEqual([])
  })
})

test('subscription resume keeps the plan only while the change is still scheduled once a person answers', async () => {
  const golden = confirmed.find(({ command }) => command === RESUME)
  const [plansRoute, scheduledRoute] = [
    golden?.routes.find(({ path }) => path.includes('/billing/plans')),
    golden?.routes.find(isSubscriptionsRead)
  ]
  if (golden === undefined || !plansRoute || !scheduledRoute?.body) {
    throw new Error('subscription resume has no golden case to start from.')
  }
  const { subscriptions } = scheduledRoute.body as {
    subscriptions: {
      planId: string
      scheduledPlanChange: { effectiveAt: string; planId: string } | null
    }[]
  }
  const applied = {
    subscriptions: subscriptions.map((subscription) => ({
      ...subscription,
      planId: subscription.scheduledPlanChange?.planId ?? subscription.planId,
      scheduledPlanChange: null
    }))
  }
  const api = await startFakeApi([
    plansRoute,
    scheduledRoute,
    { body: applied, method: 'GET', path: scheduledRoute.path }
  ])
  try {
    const result = await api.run(
      [...RESUME.split(' '), ...golden.args.filter((arg) => arg !== '--yes')],
      undefined,
      async () => await Promise.resolve(true)
    )

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toContain(
      'no longer has the change scheduled for 2026-09-01T00:00:00.000Z; nothing changed.'
    )
    expect(writes(api.requests)).toEqual([])
  } finally {
    await api.close()
  }
})

test.each([
  [
    ['--url', 'https://hooks.example.test/next'],
    ' While the destination is enabled, Photon sends its events to https://hooks.example.test/next from now on.'
  ],
  [
    ['--url', 'https://hooks.example.test/next', '--status', 'enabled'],
    ' Photon sends its events to https://hooks.example.test/next from now on.'
  ],
  [
    ['--url', 'https://hooks.example.test/next', '--status', 'disabled'],
    DISABLE_CONSEQUENCE
  ]
])(
  'webhook edit %j says where events go only when the destination can send them',
  async (flags, consequence) => {
    const golden = confirmed.find(
      ({ command }) => command === 'project webhook edit'
    )
    if (golden === undefined) {
      throw new Error('webhook edit has no golden case to start from.')
    }
    const [destinationId] = golden.args
    const api = await startFakeApi(golden.routes)
    const questions: string[] = []
    try {
      await api.run(
        [
          'project',
          'webhook',
          'edit',
          destinationId ?? '',
          '--project',
          'pho_prj_00000000000000000000000001',
          ...flags
        ],
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )
    } finally {
      await api.close()
    }

    expect(questions).toEqual([`${WEBHOOK_EDIT_QUESTION}${consequence}`])
  }
)

test.each([
  [['--status', 'disabled'], DISABLE_CONSEQUENCE],
  [
    ['--api-version', '2026-09-01', '--status', 'disabled'],
    DISABLE_CONSEQUENCE
  ],
  [['--status', 'enabled'], ''],
  [['--name', 'Renamed hook'], '']
])(
  'webhook edit %j says that events produced while the destination is disabled are not delivered later only when it disables it',
  async (flags, consequence) => {
    const golden = confirmed.find(
      ({ command }) => command === 'project webhook edit'
    )
    if (golden === undefined) {
      throw new Error('webhook edit has no golden case to start from.')
    }
    const [destinationId] = golden.args
    const api = await startFakeApi(golden.routes)
    const questions: string[] = []
    try {
      await api.run(
        [
          'project',
          'webhook',
          'edit',
          destinationId ?? '',
          '--project',
          'pho_prj_00000000000000000000000001',
          ...flags
        ],
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )
    } finally {
      await api.close()
    }

    expect(questions).toEqual([`${WEBHOOK_EDIT_QUESTION}${consequence}`])
  }
)
