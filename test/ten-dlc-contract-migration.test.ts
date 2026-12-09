import { describe, expect, test, vi } from 'vitest'
import type { OperationIntent } from '../src/operation/types.ts'
import {
  parseTenDlcCampaignPatch,
  tenDlcCampaignInputDigest,
  validateTenDlcCampaignUpdate
} from '../src/organization/ten-dlc-campaign-validation.ts'
import { expectReplayRefused } from './operation-replay-support.ts'
import { asOrganizationScope } from './project-test-support.ts'

describe('current API contract migration of 10DLC', () => {
  test('takes campaign edits as a Merge Patch, without an update mask, and keeps the etag beside it', () => {
    const patch = {
      helpKeywords: ['HELP'],
      privacyPolicyUrl: 'https://example.com/privacy'
    }
    expect(parseTenDlcCampaignPatch(JSON.stringify(patch))).toEqual(patch)
    expect(
      validateTenDlcCampaignUpdate({ ...patch, etag: 'revision-2' })
    ).toEqual({ ...patch, etag: 'revision-2' })
    expect(() =>
      parseTenDlcCampaignPatch(
        JSON.stringify({
          ...patch,
          updateMask: ['privacyPolicyUrl', 'helpKeywords']
        })
      )
    ).toThrow()
  })

  const campaignId = 'pho_cmp_01h455vb4pex5vsknk084sn02q'
  const oldCorrection = {
    appealReason:
      'The samples now correctly explain how subscribers can opt out.'
  }
  const oldUpdate = {
    name: 'Updated campaign',
    updateMask: ['name'] as 'name'[]
  }
  const brandId = 'pho_brd_01h455vb4pex5vsknk084sn02q'
  const legacyIntents: OperationIntent[] = [
    { brandId, kind: 'ten-dlc-brand-otp.send' },
    {
      campaignId,
      input: oldCorrection,
      inputDigest: tenDlcCampaignInputDigest(oldCorrection),
      kind: 'ten-dlc-campaign.correct'
    },
    {
      campaignId,
      input: oldUpdate,
      inputDigest: tenDlcCampaignInputDigest(oldUpdate),
      kind: 'ten-dlc-campaign.update'
    }
  ]

  // Current-format 10DLC inputs without an organization: only the
  // organization check can block them.
  const campaignInput = {
    description:
      'Example Company sends requested account alerts to its customers.',
    embeddedLinks: false,
    embeddedPhoneNumbers: false,
    messageFlow:
      'Customers opt in on the Example Company account page. Messages identify the company and explain HELP and STOP.',
    name: 'Account alerts',
    privacyPolicyUrl: 'https://example.com/privacy',
    sampleMessages: [
      'Example Company: Your requested alert is ready. Reply HELP for help or STOP to opt out.',
      'Example Company: Your account settings changed today. Reply HELP for help or STOP to opt out.'
    ],
    subscriberHelp: true as const,
    subscriberOptIn: true as const,
    subscriberOptOut: true as const,
    termsAndConditionsAccepted: true as const,
    termsAndConditionsUrl: 'https://example.com/terms',
    useCases: ['ACCOUNT_NOTIFICATION' as const]
  }
  const resubmission = { etag: 'campaign-v1' }
  const currentUpdate = { etag: 'campaign-v1', name: 'Updated campaign' }
  const organizationlessIntents: OperationIntent[] = [
    {
      brandId,
      input: campaignInput,
      inputDigest: tenDlcCampaignInputDigest(campaignInput),
      kind: 'ten-dlc-campaign.create'
    },
    {
      campaignId,
      input: resubmission,
      inputDigest: tenDlcCampaignInputDigest(resubmission),
      kind: 'ten-dlc-campaign.resubmit'
    },
    {
      campaignId,
      input: currentUpdate,
      inputDigest: tenDlcCampaignInputDigest(currentUpdate),
      kind: 'ten-dlc-campaign.update'
    }
  ]
  // A campaign edit recorded while edits named their fields in updateMask.
  const fieldMaskUpdate = {
    etag: 'campaign-v1',
    name: 'Updated campaign',
    updateMask: ['name'] as 'name'[]
  }
  const fieldMaskIntent: OperationIntent = {
    campaignId,
    input: fieldMaskUpdate,
    inputDigest: tenDlcCampaignInputDigest(fieldMaskUpdate),
    kind: 'ten-dlc-campaign.update',
    organizationId: 'pho_org_00000000000000000000000001'
  }
  const replayCases = [
    ...legacyIntents.map((intent) => ({ detail: undefined, intent })),
    ...organizationlessIntents.map((intent) => ({
      detail: '10DLC registrations now belong to an organization.',
      intent
    })),
    {
      detail: 'Campaign edits now send only the changed fields',
      intent: fieldMaskIntent
    }
  ]

  test.each(replayCases)(
    'preserves $intent.kind records and blocks replay before any mutation',
    async ({ detail, intent }) => {
      const mutation = vi.fn()
      await expectReplayRefused({
        detail,
        intent,
        mutation,
        organizationScope: asOrganizationScope({
          createOrganizationInvitation: mutation,
          createTenDlcCampaign: mutation,
          leaveOrganization: mutation,
          projects: { create: mutation },
          resubmitTenDlcCampaign: mutation,
          revokeOrganizationInvitation: mutation,
          triggerTenDlcBrandOtp: mutation,
          updateTenDlcCampaign: mutation
        })
      })
    }
  )
})
