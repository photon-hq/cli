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

  test('rejects control characters and anything but a JSON object', () => {
    expect(() =>
      parseTenDlcProfile(
        JSON.stringify({
          ...organizationProfile,
          displayName: 'Photon\u0000Messages'
        })
      )
    ).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        issues: [expect.objectContaining({ path: ['displayName'] })]
      })
    )
    for (const input of ['[]', 'null', '"profile"']) {
      expect(() => parseTenDlcProfile(input)).toThrow(
        expect.objectContaining({
          detail: 'Profile input must be a JSON object.'
        })
      )
    }
  })

  test('leaves unknown fields and values to the API', () => {
    const profile = {
      ...soleProprietorProfile,
      address: { ...soleProprietorProfile.address, county: 'Alameda' },
      entityType: 'cooperative',
      futureField: [1, null],
      phone: '+442071838750',
      website: 'not a url'
    }
    expect(parseTenDlcProfile(JSON.stringify(profile))).toEqual({
      ...profile,
      address: { ...profile.address, state: 'CA' }
    })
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
    expect(() => validateTenDlcPagination(0, undefined, undefined)).toThrow()
  })

  test('trims an OTP code and refuses an empty one', () => {
    expect(validateTenDlcOtpCode(' A1b2C3\n')).toBe('A1b2C3')
    expect(() => validateTenDlcOtpCode(' ')).toThrow()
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
  })
})
