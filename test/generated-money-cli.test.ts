import { afterEach, describe, expect, test, vi } from 'vitest'
import { runCli } from '../src/main.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// A generated list whose items carry an amount of money. The pinned contract
// has no such list, so this command stands in for one: in text, each price
// shows in units of its currency, and --json prints the response unchanged.

const listed = vi.hoisted(() => ({
  gadgets: [
    {
      id: 'gadget_1',
      price: { amountCents: 1234, currency: 'USD' }
    },
    {
      id: 'gadget_2',
      price: { amountCents: -250, currency: 'EUR' }
    },
    {
      id: 'gadget_3',
      price: { amountCents: 2.5e3, currency: 'USD' }
    }
  ]
}))

vi.mock('../src/commands/generated/index.gen.ts', async () => {
  const { generatedCommand } = await import(
    '../src/commands/generated-command.ts'
  )
  return {
    generatedCommands: [
      generatedCommand({
        arguments: [],
        call: () => Promise.resolve(listed),
        columns: ['id', 'price'],
        command: ['project', 'gadget', 'list'],
        description: 'List gadgets',
        items: 'gadgets',
        money: { price: 'amountCents' },
        operationId: 'listGadgets',
        options: [],
        scope: { field: 'projectId', kind: 'project' }
      })
    ],
    generatedGroups: [
      { command: ['project', 'gadget'], description: 'List gadgets' }
    ]
  }
})

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const SPACES = /\s+/u

const list = async (args: string[]) => {
  const authenticated = await createAuthenticatedConfig()
  const stdout = collector()
  const stderr = collector()
  const exitCodes: number[] = []
  try {
    await runCli(
      ['project', 'gadget', 'list', ...args, '--project', PROJECT_ID],
      {
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        env: {},
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
  } finally {
    await authenticated.remove()
  }
  return { exitCodes, stdout: stdout.value() }
}

afterEach(() => {
  vi.clearAllMocks()
})

describe('a generated list whose items carry an amount of money', () => {
  test('shows each amount in units of its currency in text', async () => {
    const result = await list([])

    expect(result.exitCodes).toEqual([])
    expect(
      result.stdout
        .trimEnd()
        .split('\n')
        .map((line) => line.trim().split(SPACES).join(' '))
    ).toEqual([
      'ID PRICE',
      'gadget_1 12.34 USD',
      'gadget_2 -2.50 EUR',
      'gadget_3 25.00 USD'
    ])
  })

  test('prints the response unchanged with --json', async () => {
    const result = await list(['--json'])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(listed)
  })
})
