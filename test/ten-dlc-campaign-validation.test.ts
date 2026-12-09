import { describe, expect, test } from 'vitest'
import {
  MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
  parseTenDlcCampaign,
  parseTenDlcCampaignPatch,
  parseTenDlcCampaignResubmit,
  tenDlcCampaignInputDigest,
  validateTenDlcCampaignEtag,
  validateTenDlcCampaignId,
  validateTenDlcCampaignIdempotencyKey,
  validateTenDlcCampaignPagination,
  validateTenDlcCampaignUpdate
} from '../src/organization/ten-dlc-campaign-validation.ts'

const campaignInput = {
  description:
    'Photon sends requested account alerts to customers of Example Company.',
  embeddedLinkSample: ' https://example.com/account ',
  embeddedLinks: true,
  embeddedPhoneNumbers: false,
  messageFlow:
    'Customers opt in on the Example Company account page. Messages identify Example Company and explain HELP and STOP.',
  name: ' Account alerts ',
  privacyPolicyUrl: 'https://example.com/privacy',
  sampleMessages: [
    'Example Company: Your account alert is ready. Reply HELP for help or STOP to opt out.',
    'Example Company: Review your requested alert at https://example.com/account. Reply STOP to opt out.'
  ],
  subscriberHelp: true,
  subscriberOptIn: true,
  subscriberOptOut: true,
  termsAndConditionsAccepted: true,
  termsAndConditionsUrl: 'https://example.com/terms',
  useCases: ['ACCOUNT_NOTIFICATION']
} as const

describe('10DLC campaign validation', () => {
  test('normalizes outer whitespace and URLs while preserving sample order and newlines', () => {
    const parsed = parseTenDlcCampaign(
      JSON.stringify({
        ...campaignInput,
        description: `  ${campaignInput.description}\r\nSecond line describing the campaign.  `,
        sampleMessages: [
          `  ${campaignInput.sampleMessages[0]}\r\nSecond line.  `,
          campaignInput.sampleMessages[1]
        ]
      })
    )

    expect(parsed).toMatchObject({
      description: `${campaignInput.description}\nSecond line describing the campaign.`,
      embeddedLinkSample: 'https://example.com/account',
      name: 'Account alerts',
      sampleMessages: [
        `${campaignInput.sampleMessages[0]}\nSecond line.`,
        campaignInput.sampleMessages[1]
      ]
    })
  })

  test('normalizes 1–5 distinct use cases and scales the sample minimum', () => {
    expect(
      parseTenDlcCampaign(
        JSON.stringify({
          ...campaignInput,
          useCases: ['MARKETING', 'CUSTOMER_CARE']
        })
      )
    ).toMatchObject({
      useCases: ['CUSTOMER_CARE', 'MARKETING']
    })
    for (const invalid of [
      { ...campaignInput, useCases: [] },
      { ...campaignInput, useCases: ['MARKETING', 'MARKETING'] },
      {
        ...campaignInput,
        useCases: [
          '2FA',
          'ACCOUNT_NOTIFICATION',
          'CUSTOMER_CARE',
          'DELIVERY_NOTIFICATION',
          'FRAUD_ALERT',
          'MARKETING'
        ]
      },
      {
        ...campaignInput,
        useCases: ['ACCOUNT_NOTIFICATION', 'CUSTOMER_CARE', 'MARKETING']
      },
      {
        ...campaignInput,
        useCase: 'ACCOUNT_NOTIFICATION',
        useCases: undefined
      }
    ]) {
      expect(() => parseTenDlcCampaign(JSON.stringify(invalid))).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }

    expect(
      parseTenDlcCampaign(
        JSON.stringify({
          ...campaignInput,
          sampleMessages: [
            ...campaignInput.sampleMessages,
            'Example Company: A customer care specialist replied. Reply STOP to opt out.'
          ],
          useCases: ['MARKETING', 'ACCOUNT_NOTIFICATION', 'CUSTOMER_CARE']
        })
      )
    ).toMatchObject({
      useCases: ['ACCOUNT_NOTIFICATION', 'CUSTOMER_CARE', 'MARKETING']
    })
  })

  test('rejects removed MIXED and SOLE_PROPRIETOR catalog codes', () => {
    expect(() =>
      parseTenDlcCampaign(
        JSON.stringify({ ...campaignInput, useCases: ['MIXED'] })
      )
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    expect(() =>
      parseTenDlcCampaign(
        JSON.stringify({ ...campaignInput, useCases: ['SOLE_PROPRIETOR'] })
      )
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
  })

  test('rejects legacy fields, unsafe URLs, control characters, and false attestations', () => {
    const invalidInputs = [
      { ...campaignInput, helpKeywords: ['help!'] },
      { ...campaignInput, embeddedLinkSample: 'javascript:alert(1)' },
      { ...campaignInput, description: `${campaignInput.description}\u0000` },
      { ...campaignInput, name: 'Unsafe\nname' },
      { ...campaignInput, subscriberOptIn: false },
      {
        ...campaignInput,
        embeddedLinkSample: 'https://user:secret@example.com/account'
      },
      {
        ...campaignInput,
        embeddedLinkSample: 'https://example.com/account#private'
      },
      { ...campaignInput, embeddedLinks: false }
    ]
    for (const invalid of invalidInputs) {
      expect(() => parseTenDlcCampaign(JSON.stringify(invalid))).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('reads an optional appeal reason for resubmission and rejects the etag and edits', () => {
    const appealReason = 'The samples now explain how subscribers can opt out.'
    expect(parseTenDlcCampaignResubmit('{}')).toEqual({})
    expect(
      parseTenDlcCampaignResubmit(JSON.stringify({ appealReason }))
    ).toEqual({ appealReason })
    for (const input of [
      { etag: 'campaign-v1' },
      { appealReason: 'Too short' },
      { sampleMessages: campaignInput.sampleMessages }
    ]) {
      expect(() => parseTenDlcCampaignResubmit(JSON.stringify(input))).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('reads a campaign Merge Patch that names at least one field and no etag or mask', () => {
    expect(
      parseTenDlcCampaignPatch(
        JSON.stringify({ embeddedLinkSample: null, name: ' Priority alerts ' })
      )
    ).toEqual({ embeddedLinkSample: null, name: 'Priority alerts' })
    for (const input of [
      {},
      { etag: 'campaign-v1', name: 'Priority alerts' },
      { name: 'Priority alerts', updateMask: ['name'] }
    ]) {
      expect(() => parseTenDlcCampaignPatch(JSON.stringify(input))).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('accepts an etag only as campaign view shows it', () => {
    expect(validateTenDlcCampaignEtag('cmp:01h455vb:7')).toBe('cmp:01h455vb:7')
    for (const etag of [
      '',
      '"campaign-v1"',
      'W/campaign v1',
      'x'.repeat(257)
    ]) {
      expect(() => validateTenDlcCampaignEtag(etag)).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('normalizes campaign updates into the changed fields beside the etag', () => {
    expect(
      validateTenDlcCampaignUpdate({
        etag: 'campaign-v1',
        name: '  Priority alerts  '
      })
    ).toEqual({
      etag: 'campaign-v1',
      name: 'Priority alerts'
    })
    expect(
      validateTenDlcCampaignUpdate({
        etag: 'campaign-v1',
        name: 'Priority alerts',
        sampleMessages: [...campaignInput.sampleMessages]
      })
    ).toEqual({
      etag: 'campaign-v1',
      name: 'Priority alerts',
      sampleMessages: campaignInput.sampleMessages
    })
    for (const invalid of [
      {},
      { name: ' ' },
      { name: 'x'.repeat(65) },
      { sampleMessages: ['Only one sample'] },
      {
        sampleMessages: [
          campaignInput.sampleMessages[0],
          campaignInput.sampleMessages[0].toUpperCase()
        ]
      }
    ]) {
      expect(() =>
        validateTenDlcCampaignUpdate({ ...invalid, etag: 'campaign-v1' })
      ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    }
  })

  test('validates IDs, pagination filters, and campaign idempotency keys', () => {
    const campaignId = 'pho_cmp_01h455vb4pex5vsknk084sn02q'
    expect(validateTenDlcCampaignId(campaignId)).toBe(campaignId)
    expect(
      validateTenDlcCampaignPagination({
        brandId: 'pho_brd_01h455vb4pex5vsknk084sn02q',
        limit: 100,
        pageToken: 'next-page',
        status: 'awaiting_brand_verification',
        useCases: ['MARKETING', 'ACCOUNT_NOTIFICATION']
      })
    ).toEqual({
      brandId: 'pho_brd_01h455vb4pex5vsknk084sn02q',
      limit: 100,
      pageToken: 'next-page',
      status: 'awaiting_brand_verification',
      useCases: ['ACCOUNT_NOTIFICATION', 'MARKETING']
    })
    expect(validateTenDlcCampaignIdempotencyKey('campaign-key')).toBe(
      'campaign-key'
    )
    expect(() => validateTenDlcCampaignId('pho_cmp_ABC')).toThrow()
    expect(() => validateTenDlcCampaignPagination({ limit: 0 })).toThrow()
    expect(() =>
      validateTenDlcCampaignPagination({ status: 'future_status' })
    ).toThrow()
    expect(() =>
      validateTenDlcCampaignPagination({ useCases: ['UNKNOWN'] })
    ).toThrow()
    expect(() =>
      validateTenDlcCampaignPagination({
        useCases: ['MARKETING', 'MARKETING']
      })
    ).toThrow()
    expect(() => validateTenDlcCampaignIdempotencyKey('short')).toThrow()
    expect(() =>
      validateTenDlcCampaignIdempotencyKey('campaign key with spaces')
    ).toThrow()
  })

  test('enforces the 64 KiB document limit and computes stable normalized digests', () => {
    expect(() =>
      parseTenDlcCampaign(' '.repeat(MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES + 1))
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))

    const first = parseTenDlcCampaign(JSON.stringify(campaignInput))
    const second = parseTenDlcCampaign(
      JSON.stringify({
        ...campaignInput,
        description: ` ${campaignInput.description} `,
        embeddedLinkSample: 'https://example.com/account',
        embeddedLinks: true,
        embeddedPhoneNumbers: false,
        messageFlow: ` ${campaignInput.messageFlow} `,
        name: 'Account alerts',
        sampleMessages: [...campaignInput.sampleMessages],
        subscriberHelp: true,
        subscriberOptIn: true,
        subscriberOptOut: true,
        termsAndConditionsAccepted: true,
        useCases: campaignInput.useCases
      })
    )
    expect(tenDlcCampaignInputDigest(first)).toBe(
      tenDlcCampaignInputDigest(second)
    )
  })
})
