import { describe, expect, test } from 'vitest'
import {
  MAXIMUM_TEN_DLC_CAMPAIGN_INPUT_BYTES,
  parseTenDlcCampaign,
  parseTenDlcCampaignChange,
  tenDlcCampaignInputDigest,
  validateTenDlcCampaignEtag,
  validateTenDlcCampaignId,
  validateTenDlcCampaignPagination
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

  test('sorts use cases and leaves which ones and how many to the API', () => {
    for (const [useCases, sent] of [
      [
        ['MARKETING', 'CUSTOMER_CARE'],
        ['CUSTOMER_CARE', 'MARKETING']
      ],
      [[], []],
      [['FUTURE_CASE'], ['FUTURE_CASE']],
      [
        ['MARKETING', 'MARKETING'],
        ['MARKETING', 'MARKETING']
      ]
    ]) {
      expect(
        parseTenDlcCampaign(JSON.stringify({ ...campaignInput, useCases }))
      ).toMatchObject({ useCases: sent })
    }
  })

  test('leaves unknown fields, URLs, and attestations to the API', () => {
    const input = {
      constructor: 'x',
      embeddedLinkSample: 'https://example.com/account#private',
      futureField: { nested: true },
      helpKeywords: ['help!'],
      subscriberOptIn: false
    }
    expect(parseTenDlcCampaign(JSON.stringify(input))).toEqual(input)
  })

  test('rejects control characters, naming the field', () => {
    for (const [invalid, path] of [
      [{ name: 'Unsafe\nname' }, ['name']],
      [{ sampleMessages: ['ok', 'bad\u0000'] }, ['sampleMessages', 1]]
    ] as const) {
      expect(() =>
        parseTenDlcCampaign(JSON.stringify({ ...campaignInput, ...invalid }))
      ).toThrow(
        expect.objectContaining({
          code: 'ARGUMENT_VALIDATION',
          issues: [expect.objectContaining({ path })]
        })
      )
    }
  })

  test('reads an edit or a resubmission, whose etag is a flag', () => {
    expect(
      parseTenDlcCampaignChange(
        JSON.stringify({ embeddedLinkSample: null, name: ' Priority alerts ' }),
        'Campaign edit'
      )
    ).toEqual({ embeddedLinkSample: null, name: 'Priority alerts' })
    expect(parseTenDlcCampaignChange('{}', 'Resubmission')).toEqual({})
    expect(() =>
      parseTenDlcCampaignChange('{"etag":"campaign-v1"}', 'Campaign edit')
    ).toThrow(
      expect.objectContaining({
        detail: 'Give the etag with --etag, not in the file.'
      })
    )
    expect(() =>
      parseTenDlcCampaignChange('{"updateMask":["name"]}', 'Campaign edit')
    ).toThrow(
      expect.objectContaining({
        detail: expect.stringContaining('Leave updateMask out')
      })
    )
  })

  test('accepts an etag only as campaign view shows it', () => {
    expect(validateTenDlcCampaignEtag('cmp:01h455vb:7')).toBe('cmp:01h455vb:7')
    for (const etag of ['', '"campaign-v1"', 'W/campaign v1']) {
      expect(() => validateTenDlcCampaignEtag(etag)).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('validates IDs and the page size, and leaves filters to the API', () => {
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
    expect(() => validateTenDlcCampaignId('pho_cmp_ABC')).toThrow()
    expect(() => validateTenDlcCampaignPagination({ limit: 0 })).toThrow()
    expect(
      validateTenDlcCampaignPagination({
        limit: 101,
        status: 'future_status',
        useCases: ['UNKNOWN']
      })
    ).toEqual({ limit: 101, status: 'future_status', useCases: ['UNKNOWN'] })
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
