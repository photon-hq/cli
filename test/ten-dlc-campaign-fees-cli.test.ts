import { describe, expect, test } from 'vitest'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// org 10dlc campaign fees view is generated from the API contract, which
// types each fee as an amount of money: text shows it in units of its
// currency, and --json prints the response as Photon sent it.

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const FEES = `/v1/organizations/${ORGANIZATION_ID}/ten-dlc/fees`
const VIEW = [
  'org',
  '10dlc',
  'campaign',
  'fees',
  'view',
  '--org',
  ORGANIZATION_ID
]

const fees = {
  campaignMonthly: { amountCentsDecimal: '1500', currency: 'USD' },
  campaignRegistration: { amountCentsDecimal: '2000', currency: 'USD' }
}

const answering = (body: object): FakeRoute => ({
  body,
  method: 'GET',
  path: FEES
})

const run = async (body: object, args: readonly string[]) => {
  const api = await startFakeApi([answering(body)])
  try {
    return await api.run(args)
  } finally {
    await api.close()
  }
}

describe('org 10dlc campaign fees view', () => {
  test('shows each fee as an amount of its currency', async () => {
    const result = await run(fees, VIEW)

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toBe(
      [
        'Get campaign fees',
        'Campaign monthly       15.00 USD',
        'Campaign registration  20.00 USD',
        ''
      ].join('\n')
    )
  })

  test('prints the response unchanged with --json', async () => {
    const result = await run(fees, [...VIEW, '--json'])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(fees)
  })

  test('shows a fee outside the contract as Photon sent it, rather than as a wrong amount', async () => {
    const result = await run(
      {
        ...fees,
        campaignRegistration: { amountCentsDecimal: '2e3', currency: 'USD' }
      },
      VIEW
    )

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toContain('Campaign registration  2e3 cents USD')
  })

  test('escapes a control character in a currency', async () => {
    const result = await run(
      {
        ...fees,
        campaignRegistration: {
          amountCentsDecimal: '2000',
          currency: 'U\u001b[2JSD'
        }
      },
      VIEW
    )

    expect(result.stdout).toContain('Campaign registration  20.00 U^[[2JSD')
    expect(result.stdout).not.toContain('\u001b')
  })
})
