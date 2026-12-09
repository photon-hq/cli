import { describe, expect, test } from 'vitest'
import {
  parseTenDlcBrandUpdate,
  parseTenDlcProfile,
  validateTenDlcBrandId,
  validateTenDlcPagination
} from '../src/organization/ten-dlc-validation.ts'
import { validateTenDlcOtpCode } from '../src/organization/validation.ts'

const organizationProfile = {
  address: {
    city: 'San Francisco',
    postalCode: '94105',
    state: 'ca',
    street: '1 Market Street'
  },
  companyName: 'Photon Labs, Inc.',
  displayName: 'Photon',
  ein: '123456789',
  email: 'registration@example.com',
  entityType: 'private_profit',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phone: '+14155550123',
  supportEmail: 'support@example.com',
  type: 'organization',
  vertical: 'technology',
  website: 'https://example.com'
}

const soleProprietorProfile = {
  address: {
    city: 'Oakland',
    postalCode: '94612',
    state: 'ca',
    street: '1 Broadway'
  },
  displayName: 'Ada Consulting',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phone: '+14155550123',
  supportEmail: 'support@ada.example',
  type: 'sole_proprietor',
  vertical: 'professional'
}

describe('10DLC validation', () => {
  test('normalizes a complete organization profile', () => {
    expect(parseTenDlcProfile(JSON.stringify(organizationProfile))).toEqual({
      ...organizationProfile,
      address: { ...organizationProfile.address, state: 'CA' },
      ein: '12-3456789',
      website: 'https://example.com/'
    })
  })

  test('accepts the reduced sole-proprietor schema with a US phone', () => {
    expect(parseTenDlcProfile(JSON.stringify(soleProprietorProfile))).toEqual({
      ...soleProprietorProfile,
      address: { ...soleProprietorProfile.address, state: 'CA' }
    })
  })

  test('sends a partial profile as a Merge Patch naming only its fields', () => {
    expect(
      parseTenDlcBrandUpdate(
        JSON.stringify({
          address: organizationProfile.address,
          displayName: 'Photon Messages',
          ein: '98-7654321',
          type: 'organization'
        }),
        false
      )
    ).toEqual({
      profile: {
        address: { ...organizationProfile.address, state: 'CA' },
        displayName: 'Photon Messages',
        ein: '98-7654321',
        type: 'organization'
      }
    })
  })

  test('accepts partial updates for required support and policy fields', () => {
    expect(
      parseTenDlcBrandUpdate(
        JSON.stringify({
          supportEmail: 'new-support@example.com',
          type: 'organization'
        }),
        false
      )
    ).toEqual({
      profile: {
        supportEmail: 'new-support@example.com',
        type: 'organization'
      }
    })
  })

  test('requires a complete profile for replacement, which names every field', () => {
    expect(
      parseTenDlcBrandUpdate(JSON.stringify(soleProprietorProfile), true)
    ).toEqual({
      profile: {
        ...soleProprietorProfile,
        address: { ...soleProprietorProfile.address, state: 'CA' }
      }
    })
    expect(() =>
      parseTenDlcBrandUpdate(
        JSON.stringify({ displayName: 'Incomplete', type: 'organization' }),
        true
      )
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
  })

  test('rejects empty patches, unknown fields, unsafe URLs, and control characters', () => {
    const invalidProfiles = [
      { type: 'organization' },
      { displayName: 'Photon', futureField: true, type: 'organization' },
      { ...organizationProfile, website: 'javascript:alert(1)' },
      { ...organizationProfile, displayName: 'Photon\u0000Messages' }
    ]

    expect(() =>
      parseTenDlcBrandUpdate(JSON.stringify(invalidProfiles[0]), false)
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    expect(() =>
      parseTenDlcBrandUpdate(JSON.stringify(invalidProfiles[1]), false)
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    for (const profile of invalidProfiles.slice(2)) {
      expect(() => parseTenDlcProfile(JSON.stringify(profile))).toThrow(
        expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
      )
    }
  })

  test('rejects non-US sole-proprietor phones and unsupported entity types', () => {
    expect(() =>
      parseTenDlcProfile(
        JSON.stringify({ ...soleProprietorProfile, phone: '+442071838750' })
      )
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    expect(() =>
      parseTenDlcProfile(
        JSON.stringify({ ...organizationProfile, entityType: 'public_profit' })
      )
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
  })

  test('validates brand IDs, pagination, and opaque statuses', () => {
    const brandId = 'pho_brd_01h455vb4pex5vsknk084sn02q'
    expect(validateTenDlcBrandId(brandId)).toBe(brandId)
    expect(() =>
      validateTenDlcBrandId('pho_brd_81i455vb4pex5vsknk084sn02q')
    ).toThrow(expect.objectContaining({ code: 'ARGUMENT_VALIDATION' }))
    expect(validateTenDlcPagination(100, 'next-page', 'future_status')).toEqual(
      {
        limit: 100,
        pageToken: 'next-page',
        status: 'future_status'
      }
    )
    expect(() => validateTenDlcBrandId('brand_1')).toThrow()
    expect(() =>
      validateTenDlcBrandId('pho_brd_81I455vb4pex5vsknk084sn02q')
    ).toThrow()
    expect(() => validateTenDlcPagination(101, undefined, undefined)).toThrow()
  })

  test('accepts only bounded alphanumeric OTP codes', () => {
    expect(validateTenDlcOtpCode(' A1b2C3\n')).toBe('A1b2C3')
    expect(() => validateTenDlcOtpCode('123')).toThrow()
    expect(() => validateTenDlcOtpCode('1234-5')).toThrow()
    expect(() => validateTenDlcOtpCode('12345678901')).toThrow()
  })

  test('does not copy malformed profile contents into errors', () => {
    const sentinel = 'SENTINEL-RAW-EIN-12-3456789'
    try {
      parseTenDlcProfile(`{"type":"organization","ein":"${sentinel}"`)
      throw new Error('Expected profile parsing to fail.')
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain(sentinel)
      expect(error).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: 'Profile input must contain valid JSON.'
      })
    }

    const unknownField = 'SENTINEL-PRIVATE-UNKNOWN-FIELD'
    try {
      parseTenDlcProfile(
        JSON.stringify({
          ...organizationProfile,
          [unknownField]: 'SENTINEL-PRIVATE-UNKNOWN-VALUE'
        })
      )
      throw new Error('Expected unknown profile fields to fail.')
    } catch (error) {
      expect(JSON.stringify(error)).not.toContain('SENTINEL-PRIVATE')
      expect(error).toMatchObject({
        issues: [
          expect.objectContaining({
            code: 'unrecognized_keys',
            message: 'Unknown fields are not allowed.'
          })
        ]
      })
    }
  })
})
