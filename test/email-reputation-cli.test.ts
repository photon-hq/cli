import { describe, expect, test } from 'vitest'
import type { GetEmailReputationOutput } from '#sdk-operations'
import { type Declared, startFakeApi } from './golden/support.ts'

// project platform email reputation view is generated from the API
// contract. --json prints Photon's answer as it is, and text shows each of
// its fields, a nested one as JSON, as every generated view does.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const REPUTATION = `/v1/projects/${PROJECT_ID}/platforms/email/reputation`
const VIEW = [
  'project',
  'platform',
  'email',
  'reputation',
  'view',
  '--project',
  PROJECT_ID
]
const readAt = '2026-07-31T18:00:00.000Z'
const pausedAt = '2026-07-31T17:00:00.000Z'

const finding = {
  action: 'pause',
  period: 'day',
  rule: 'hard_bounce_rate'
} as const
const thresholds = [
  {
    action: 'warn',
    minimumDistinctHardBouncedRecipients: 2,
    rateDecimal: '2',
    rule: 'hard_bounce_rate'
  },
  {
    action: 'pause',
    minimumDistinctHardBouncedRecipients: 3,
    rateDecimal: '4',
    rule: 'hard_bounce_rate'
  }
] as const
const windows = [
  {
    acceptedDeliveries: 120,
    complaintRateDecimal: '0',
    complaintReports: 0,
    distinctHardBouncedRecipients: 6,
    hardBouncedDeliveries: 6,
    hardBounceRateDecimal: '5',
    interval: { end: readAt, start: '2026-07-30T18:00:00.000Z' },
    period: 'day',
    ruleEvaluations: [
      {
        action: 'pause',
        evaluatedRateDecimal: '5',
        minimumDistinctHardBouncedRecipientsMet: true,
        rule: 'hard_bounce_rate'
      }
    ],
    status: 'sufficient'
  }
] as const

// The reputation policy paused the project's sending over its hard bounces
// in the last day.
const paused = {
  availability: 'available',
  evaluation: 'pause',
  findings: [finding],
  pause: { findings: [finding], pausedAt },
  projectId: PROJECT_ID,
  readAt,
  thresholds: [...thresholds],
  windows: [{ ...windows[0], ruleEvaluations: [...windows[0].ruleEvaluations] }]
} satisfies Declared<GetEmailReputationOutput>

// A project Photon has no reputation data for yet.
const noData = {
  availability: 'no_data',
  evaluation: 'none',
  findings: [],
  pause: null,
  projectId: PROJECT_ID,
  readAt,
  thresholds: [],
  windows: []
} satisfies Declared<GetEmailReputationOutput>

describe('project platform email reputation view', () => {
  test('text shows every field of the reputation, and --json prints it unchanged', async () => {
    const api = await startFakeApi([
      { body: paused, method: 'GET', path: REPUTATION },
      { body: paused, method: 'GET', path: REPUTATION }
    ])
    try {
      const text = await api.run(VIEW)
      const json = await api.run([...VIEW, '--json'])

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe(
        [
          'Get email reputation',
          'Availability  available',
          'Evaluation    pause',
          `Findings      ${JSON.stringify(paused.findings)}`,
          `Pause         ${JSON.stringify(paused.pause)}`,
          `Project ID    ${PROJECT_ID}`,
          `Read at       ${readAt}`,
          `Thresholds    ${JSON.stringify(paused.thresholds)}`,
          // In the SDK schema's field order.
          'Windows       [{"acceptedDeliveries":120,"complaintRateDecimal":"0","complaintReports":0,"distinctHardBouncedRecipients":6,"hardBounceRateDecimal":"5","hardBouncedDeliveries":6,"interval":{"end":"2026-07-31T18:00:00.000Z","start":"2026-07-30T18:00:00.000Z"},"period":"day","ruleEvaluations":[{"action":"pause","evaluatedRateDecimal":"5","minimumDistinctHardBouncedRecipientsMet":true,"rule":"hard_bounce_rate"}],"status":"sufficient"}]',
          ''
        ].join('\n')
      )
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual(paused)
    } finally {
      await api.close()
    }
  })

  test('without reputation data, text shows the empty fields as empty', async () => {
    const api = await startFakeApi([
      { body: noData, method: 'GET', path: REPUTATION }
    ])
    try {
      const text = await api.run(VIEW)

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe(
        [
          'Get email reputation',
          'Availability  no_data',
          'Evaluation    none',
          'Findings      —',
          'Pause         —',
          `Project ID    ${PROJECT_ID}`,
          `Read at       ${readAt}`,
          'Thresholds    —',
          'Windows       —',
          ''
        ].join('\n')
      )
    } finally {
      await api.close()
    }
  })
})
