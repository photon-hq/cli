import {
  GetEmailDeliveryMetricsOutputSchema,
  GetEmailSendingPoliciesOutputSchema,
  ListEmailRecommendationsOutputSchema
} from '@photon-ai/api-public'
import { type GoldenCase, printsResponse, withNewField } from './support.ts'

// What Photon reports on a project's email: delivery metrics, sending limits
// and pauses, and recommendations.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const EMAIL = `/v1/projects/${PROJECT_ID}/platforms/email`
const DOMAIN_ID = 'pho_res_01h455vb4pex5vsknk084sn02r'
const readAt = '2026-07-31T18:00:00.000Z'
const updatedAt = '2026-07-30T09:00:00.000Z'

export const EMAIL_INSIGHT_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: ['--period', 'week', ...PROJECT],
    command: 'project platform email metrics view',
    route: {
      body: withNewField({
        availability: 'available',
        collectedAt: readAt,
        complaintVisibility: 'reported_feedback_only',
        coverage: 'eligible_single_recipient_messages',
        freshness: 'current',
        interval: {
          end: readAt,
          start: '2026-07-24T18:00:00.000Z'
        },
        period: 'week',
        readAt,
        series: [
          withNewField({
            metric: 'delivered',
            points: [{ at: '2026-07-31T00:00:00.000Z', count: 42 }],
            status: 'available',
            unit: 'messages'
          })
        ],
        source: 'supplementary_delivery'
      }),
      method: 'GET',
      path: `${EMAIL}/metrics?period=week`
    },
    schema: GetEmailDeliveryMetricsOutputSchema,
    shows: 'eligible_single_recipient_messages'
  }),
  printsResponse({
    args: PROJECT,
    command: 'project platform email sending-policy view',
    route: {
      body: withNewField({
        organization: withNewField({
          paused: false,
          recipientsPer24Hours: 10_000,
          recipientsPerMinute: 60,
          reviewStatus: 'reviewed',
          updatedAt
        }),
        project: withNewField({
          paused: true,
          reviewStatus: 'new',
          updatedAt
        })
      }),
      method: 'GET',
      path: `${EMAIL}/sending-policy`
    },
    schema: GetEmailSendingPoliciesOutputSchema,
    shows: '10000'
  }),
  // One page: --limit counts the domains it covers, and the next page's
  // token is the domain page's.
  printsResponse({
    args: ['--limit', '1', ...PROJECT],
    command: 'project platform email recommendation list',
    route: {
      body: withNewField({
        coverage: {
          deliveryAdvice: 'unavailable',
          reputation: 'unavailable',
          sendingPolicies: 'available',
          sendingSetup: { observationStatus: 'current', observedAt: readAt }
        },
        domainPage: {
          hasMore: true,
          nextPageToken: 'domains-2',
          observations: [
            {
              observationStatus: 'current',
              observedAt: readAt,
              resourceId: DOMAIN_ID
            }
          ]
        },
        readAt,
        recommendations: [
          withNewField({
            action: { code: 'contact_support' },
            category: 'sending_restriction',
            code: 'project_sending_paused',
            description:
              'Photon paused sending for this project. Contact support to resume it.',
            observationStatus: 'current',
            observedAt: readAt,
            scope: { type: 'project' },
            severity: 'warning',
            status: 'active',
            title: 'Sending is paused'
          }),
          withNewField({
            action: { code: 'review_domain_dns', resourceId: DOMAIN_ID },
            category: 'domain_health',
            code: 'domain_dns_records',
            description: 'A DNS record the domain needs is missing.',
            observationStatus: 'current',
            observedAt: readAt,
            scope: { resourceId: DOMAIN_ID, type: 'domain' },
            severity: 'warning',
            status: 'active',
            title: 'Fix the DNS records'
          })
        ]
      }),
      method: 'GET',
      path: `${EMAIL}/recommendations?pageSize=1`
    },
    schema: ListEmailRecommendationsOutputSchema,
    shows: 'Fix the DNS records'
  })
]
