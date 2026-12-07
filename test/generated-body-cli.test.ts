import { afterEach, describe, expect, test, vi } from 'vitest'
import { runCli } from '../src/main.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// A generated write whose body is optional and one of two shapes. The pinned
// contract has no such operation, so this command stands in for one: it sends
// no body when no body flag is given, and checks a body that is given against
// its shapes.

const calls = vi.hoisted(() => [] as unknown[])

vi.mock('../src/commands/generated/index.gen.ts', async () => {
  const { generatedCommand } = await import(
    '../src/commands/generated-command.ts'
  )
  return {
    generatedCommands: [
      generatedCommand({
        arguments: [],
        call: (_api, input) => {
          calls.push(input)
          return Promise.resolve({
            data: { painted: true },
            headers: new Headers(),
            status: 200
          })
        },
        columns: [],
        command: ['project', 'gadget', 'paint'],
        description: 'Paint a gadget',
        operationId: 'paintGadget',
        options: [
          {
            description: 'Its shade',
            field: 'shade',
            in: 'body',
            name: 'shade',
            type: 'string'
          },
          {
            description: 'Its size',
            field: 'size',
            in: 'body',
            name: 'size',
            type: 'integer'
          }
        ],
        scope: { field: 'projectId', kind: 'project' },
        write: {
          body: 'optional',
          confirm: false,
          journal: 'none',
          shapes: [
            { fields: ['shade'], required: ['shade'] },
            { fields: ['size'], required: ['size'] }
          ]
        }
      })
    ],
    generatedGroups: [
      { command: ['project', 'gadget'], description: 'Paint gadgets' }
    ]
  }
})

const PROJECT_ID = 'pho_prj_00000000000000000000000001'

const paint = async (args: string[]) => {
  const authenticated = await createAuthenticatedConfig()
  const stdout = collector()
  const stderr = collector()
  const exitCodes: number[] = []
  await runCli(
    ['project', 'gadget', 'paint', ...args, '--project', PROJECT_ID, '--json'],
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
  return { exitCodes, stdout: stdout.value() }
}

afterEach(() => {
  calls.length = 0
})

describe('a generated write with an optional body of several shapes', () => {
  test('sends no body when no body flag is given', async () => {
    const result = await paint([])
    expect(result.exitCodes).toEqual([])
    expect(calls).toEqual([{ path: { projectId: PROJECT_ID } }])
  })

  test('sends a body that fits one shape, and fails before the call on one that fits none', async () => {
    expect((await paint(['--shade', 'red'])).exitCodes).toEqual([])
    expect(calls).toEqual([
      { body: { shade: 'red' }, path: { projectId: PROJECT_ID } }
    ])

    const mixed = await paint(['--shade', 'red', '--size', '2'])
    expect(mixed.exitCodes).toEqual([2])
    expect(JSON.parse(mixed.stdout).error).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: 'Give --shade; or --size. Or give the whole body with --input.'
    })
    expect(calls).toHaveLength(1)
  })
})
