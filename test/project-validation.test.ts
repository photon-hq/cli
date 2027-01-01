import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import {
  validateAgentProfileChanges,
  validateApiKeyId,
  validateBillingCategory,
  validateBillingOperationId,
  validateBillingPlanCode,
  validateEmailDomain,
  validateIdentifier,
  validatePagination,
  validatePlatformOperationId
} from '../src/project/validation.ts'
import { photonKey } from './key-support.ts'

describe('project validation', () => {
  test('rejects limits above the service pagination maximum', () => {
    expect(() => validatePagination(1001, undefined)).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail: 'Limit cannot exceed 1000.',
        message: 'The command contains invalid input.'
      })
    )
  })

  test('rejects conflicting last-name updates', () => {
    expect(() =>
      validateAgentProfileChanges({
        clearLastName: true,
        lastName: 'Agent'
      })
    ).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail: 'Pass either --last-name or --clear-last-name, not both.',
        message: 'The command contains invalid input.'
      })
    )
  })

  test.each([
    ['project_\u0085', 'Project ID cannot contain control characters.'],
    [
      'project_\u202E',
      'Project ID cannot contain whitespace or invisible characters.'
    ],
    [
      'project with space',
      'Project ID cannot contain whitespace or invisible characters.'
    ]
  ])('rejects unsafe ID %j', (value, detail) => {
    expect(() => validateIdentifier(value, 'Project ID')).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail
      })
    )
  })

  test('refuses a full API key credential and accepts its ID', () => {
    const apiKeyId = photonKey('sk', '01h455vb4pex5vsknk084sn02q')
    const credential = `${apiKeyId}_private-key-material`
    const args = ['project', 'api-key', 'revoke', credential, '--json']

    expect(validateApiKeyId(apiKeyId, args)).toBe(apiKeyId)
    expect(() => validateApiKeyId(credential, args)).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail: 'The value is a full API key. Only its ID is accepted.',
        exitCode: 2,
        next: [
          {
            description: 'Revoke the key by its ID',
            run: `${CLI_NAME} project api-key revoke ${apiKeyId} --json`
          },
          {
            description: 'List the API key IDs',
            run: `${CLI_NAME} project api-key list`
          }
        ]
      })
    )
  })

  test('rejects malformed API key credentials without echoing them', () => {
    const malformed = photonKey('sk', 'invalid_private-key-material')

    expect(() => validateApiKeyId(malformed, [])).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail: 'API key ID must be a canonical pho_sk_ identifier.'
      })
    )
  })

  test.each(['platforms', 'Platforms', `p${'a'.repeat(64)}`])(
    'leaves billing category %s to the API',
    (category) => {
      expect(validateBillingCategory(category)).toBe(category)
    }
  )

  test('trims a billing plan code and leaves the rest to the API', () => {
    expect(validateBillingPlanCode(' Business + Annual ')).toBe(
      'Business + Annual'
    )
    expect(validateBillingPlanCode('a'.repeat(65))).toBe('a'.repeat(65))
  })

  test('requires the generated billing operation ID prefix', () => {
    const operationId =
      'pho_bop_0000000000000000000000000000000000000000000000000000000000000001'

    expect(validateBillingOperationId(operationId)).toBe(operationId)
    expect(() => validateBillingOperationId('operation_1')).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail:
          'Operation ID must be pho_bop_ followed by 64 lowercase hexadecimal characters.'
      })
    )
    expect(() => validateBillingOperationId('pho_bop_operation')).toThrow(
      expect.objectContaining({ code: 'ARGUMENT_VALIDATION', exitCode: 2 })
    )
  })

  test('requires a canonical platform operation ID', () => {
    const operationId = 'pho_opr_01h455vb4pex5vsknk084sn02q'

    expect(validatePlatformOperationId(operationId)).toBe(operationId)
    expect(() => validatePlatformOperationId('op_local')).toThrow(
      expect.objectContaining({
        code: 'ARGUMENT_VALIDATION',
        detail: 'Platform operation ID must be a canonical pho_opr_ identifier.'
      })
    )
    expect(() => validatePlatformOperationId('pho_opr_not-a-ulid')).toThrow(
      expect.objectContaining({ code: 'ARGUMENT_VALIDATION' })
    )
  })

  test('canonicalizes email domains for idempotent operations', () => {
    expect(validateEmailDomain(' BÜCHER.Example. ')).toBe(
      'xn--bcher-kva.example'
    )
  })

  test.each([
    'https://example.com',
    'example.com/path',
    'example.com:8080',
    '*.example.com',
    '127.0.0.1',
    '123',
    'two..dots'
  ])('leaves the email domain %s to the API as it was typed', (domain) => {
    expect(validateEmailDomain(domain)).toBe(domain)
  })
})
