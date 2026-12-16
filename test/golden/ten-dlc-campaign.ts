import {
  type GetTenDlcCampaignFeesOutput,
  GetTenDlcCampaignFeesOutputSchema,
  type ListTenDlcCampaignReviewHistoryOutput,
  ListTenDlcCampaignReviewHistoryOutputSchema
} from '#sdk-operations'
import {
  type Declared,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const CAMPAIGN_ID = 'pho_cmp_00000000000000000000000001'
const CAMPAIGN = `/v1/organizations/${ORGANIZATION_ID}/ten-dlc/campaigns/${CAMPAIGN_ID}`

const fees = withNewField({
  campaignMonthly: withNewField({
    amountCentsDecimal: '1500',
    currency: 'USD'
  }),
  campaignRegistration: withNewField({
    amountCentsDecimal: '2000',
    currency: 'USD'
  })
}) satisfies Declared<GetTenDlcCampaignFeesOutput>

const reviewHistory = withNewField({
  items: [
    withNewField({
      attemptNumber: 1,
      failureReasons: [
        { message: 'Sample messages do not match the use case.' }
      ],
      id: 'review_0001',
      occurredAt: '2026-07-31T18:10:00.000Z',
      recordedAt: '2026-07-31T18:11:00.000Z',
      result: 'failed',
      step: 'compliance_review',
      title: 'Compliance review'
    })
  ]
}) satisfies Declared<ListTenDlcCampaignReviewHistoryOutput>

// The other org 10dlc brand and campaign commands print documents of their
// own, which the golden registry lists as pending.
export const TEN_DLC_CAMPAIGN_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: ORGANIZATION,
    command: 'org 10dlc campaign fees view',
    route: {
      body: fees,
      method: 'GET',
      path: `/v1/organizations/${ORGANIZATION_ID}/ten-dlc/fees`
    },
    schema: GetTenDlcCampaignFeesOutputSchema,
    shows: '20.00 USD'
  }),
  printsResponse({
    args: [CAMPAIGN_ID, ...ORGANIZATION],
    command: 'org 10dlc campaign review-history list',
    route: {
      body: reviewHistory,
      method: 'GET',
      path: `${CAMPAIGN}/review-history?pageSize=30`
    },
    schema: ListTenDlcCampaignReviewHistoryOutputSchema,
    shows: 'Compliance review'
  })
]
