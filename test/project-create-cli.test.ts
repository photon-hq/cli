import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RawResponse } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type { GetProjectOutput } from '#sdk-operations'
import { listenForInterrupt } from '../src/core/interrupt.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import type { Declared } from './golden/support.ts'
import {
  asOrganizationRawScope,
  asOrganizationScope,
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  ONLY_ORGANIZATION_LINE,
  rawCreated,
  TEST_NOW,
  TEST_ORGANIZATION_ID,
  unusedDeviceScope
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const timestamp = '2026-07-31T18:00:00.000Z'
const CREATE = [
  'project',
  'create',
  '--name',
  'Acme Support',
  '--slug',
  'acme-support'
]
const WAITING = `Created project Acme Support (${PROJECT_ID}). Waiting for Photon to set up its billing. Press Ctrl-C to stop waiting; the setup continues.\n`

type BillingInitialization =
  | 'completed'
  | 'pending'
  | 'retry_required'
  | 'unknown'

const project = (billingInitialization: BillingInitialization) =>
  ({
    agentProfile: {
      avatarUrl: 'https://images.example.test/agents/ada.png',
      firstName: 'Ada',
      lastName: 'Lovelace'
    },
    billingInitialization,
    createdAt: timestamp,
    deletedAt: null,
    managedBy: null,
    name: 'Acme Support',
    organizationId: TEST_ORGANIZATION_ID,
    projectId: PROJECT_ID,
    slug: 'acme-support',
    updatedAt: timestamp
  }) satisfies Declared<GetProjectOutput>

const accepted = (retryAfter?: string) =>
  rawCreated(project('pending'), 202, retryAfter)

/**
 * A signed-in CLI whose create answers each of `created` in turn, and whose
 * project reads answer each of `reads` in turn, the last one from then on.
 */
const setUp = async (
  created: readonly RawResponse<ReturnType<typeof project>>[],
  reads: readonly BillingInitialization[] = []
) => {
  const authenticated = await createAuthenticatedConfig()
  const create = vi.fn()
  for (const response of created) {
    create.mockResolvedValueOnce(response)
  }
  const get = vi.fn()
  for (const state of reads) {
    get.mockResolvedValueOnce(project(state))
  }
  const last = reads.at(-1)
  if (last !== undefined) {
    get.mockResolvedValue(project(last))
  }
  const clock = instantPollClock()
  const scopes = {
    clock,
    organizationRawScope: asOrganizationRawScope({ projects: { create } })
  }
  return {
    authenticated,
    clock,
    create,
    get,
    invoke: async (args: string[], signal?: AbortSignal) =>
      await cliInvoker(
        authenticated.configDirectory,
        asProjectScope({ get }),
        signal === undefined ? scopes : { ...scopes, signal }
      )(args),
    text: async (args: string[]) => {
      const stdout = collector()
      const stderr = collector()
      const exitCodes: number[] = []
      await runCli([...args, '--no-color'], {
        ...scopes,
        configDirectory: authenticated.configDirectory,
        cwd: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        organizationScope: asOrganizationScope(),
        platform: 'linux',
        projectScope: asProjectScope({ get }),
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
    }
  }
}

const linkedProjectId = async (folder: string): Promise<unknown> =>
  (
    JSON.parse(
      await readFile(join(folder, '.photon', 'project.json'), 'utf8')
    ) as { projectId?: unknown }
  ).projectId

describe('project create, while Photon sets up the billing', () => {
  test('reads the project after each Retry-After until its billing is set up, and prints that read', async () => {
    const cli = await setUp(
      [accepted('3')],
      ['pending', 'retry_required', 'completed']
    )

    const result = await cli.invoke(CREATE)

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(project('completed'))
    expect(result.stderr).toBe(`${ONLY_ORGANIZATION_LINE}${WAITING}`)
    expect(cli.get).toHaveBeenCalledTimes(3)
    expect(cli.get).toHaveBeenCalledWith(
      { path: { projectId: PROJECT_ID } },
      undefined
    )
    expect(cli.clock.sleeps).toEqual([3000, 3000, 3000])
    await cli.authenticated.remove()
  })

  test.each(['completed', 'unknown'] as const)(
    'stops waiting once billingInitialization is %s',
    async (state) => {
      const cli = await setUp([accepted('2')], [state])

      const result = await cli.invoke(CREATE)

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(project(state))
      expect(cli.get).toHaveBeenCalledOnce()
      await cli.authenticated.remove()
    }
  )

  test('waits 2 seconds when the 202 gives no Retry-After', async () => {
    const cli = await setUp([accepted()], ['completed'])

    await cli.invoke(CREATE)

    expect(cli.clock.sleeps).toEqual([2000])
    await cli.authenticated.remove()
  })

  test('reads the project at most once a second when the 202 says Retry-After: 0', async () => {
    const cli = await setUp([accepted('0')], ['pending', 'completed'])

    await cli.invoke(CREATE)

    expect(cli.clock.sleeps).toEqual([1000, 1000])
    expect(cli.get).toHaveBeenCalledTimes(2)
    await cli.authenticated.remove()
  })

  test.each(['completed', 'unknown'] as const)(
    'sends no request after a 202 whose project is already %s',
    async (state) => {
      const cli = await setUp([rawCreated(project(state), 202, '2')])

      const result = await cli.invoke(CREATE)

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(project(state))
      expect(result.stderr).toBe(ONLY_ORGANIZATION_LINE)
      expect(cli.get).not.toHaveBeenCalled()
      expect(cli.clock.sleeps).toEqual([])
      await cli.authenticated.remove()
    }
  )

  test('sends no request after a 201', async () => {
    const cli = await setUp([rawCreated(project('completed'))])

    const result = await cli.invoke(CREATE)

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(project('completed'))
    expect(result.stderr).toBe(ONLY_ORGANIZATION_LINE)
    expect(cli.create).toHaveBeenCalledOnce()
    expect(cli.get).not.toHaveBeenCalled()
    expect(cli.clock.sleeps).toEqual([])
    await cli.authenticated.remove()
  })

  test('writes its progress to stderr in text output, and the project to stdout', async () => {
    const cli = await setUp([accepted('2')], ['pending', 'completed'])

    const result = await cli.text(CREATE)

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe(`${ONLY_ORGANIZATION_LINE}${WAITING}`)
    expect(result.stdout).toContain('Created project Acme Support.')
    expect(result.stdout).toContain('Billing       completed')
    expect(result.stdout).not.toContain('still setting up billing')
    await cli.authenticated.remove()
  })

  test('returns the 202 project at once with --no-wait, and says how to check on it', async () => {
    const cli = await setUp([accepted('2'), accepted('2')])

    const json = await cli.invoke([...CREATE, '--no-wait'])
    const text = await cli.text([...CREATE, '--no-wait'])

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(project('pending'))
    expect(json.stderr).toBe(ONLY_ORGANIZATION_LINE)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain('Billing       pending')
    expect(text.stdout).toContain(
      `Photon is still setting up billing for this project. To check it, run "${CLI_NAME} project view --project ${PROJECT_ID}".`
    )
    expect(cli.get).not.toHaveBeenCalled()
    expect(cli.clock.sleeps).toEqual([])
    await cli.authenticated.remove()
  })

  test('gives up after 2 minutes with a retryable error, and leaves the project created and linked', async () => {
    const cli = await setUp([accepted('5')], ['pending'])

    const result = await cli.invoke([...CREATE, '--link'])

    expect(result.exitCodes).toEqual([1])
    const { error } = JSON.parse(result.stdout) as {
      error: { operationId: string }
    }
    expect(error).toMatchObject({
      code: 'PROJECT_BILLING_SETUP_TIMEOUT',
      detail:
        'The project was created, and its billingInitialization was still pending after 2 minutes. Photon keeps setting it up.',
      message: `Photon is still setting up billing for project Acme Support (${PROJECT_ID}).`,
      next: [
        {
          description:
            'Read the project until its billingInitialization is completed',
          run: `${CLI_NAME} project view --project ${PROJECT_ID} --json`
        },
        {
          description: 'Replay the operation',
          run: `${CLI_NAME} operation replay ${error.operationId}`
        }
      ],
      retryAfterSeconds: 5,
      retryable: true
    })
    expect(cli.clock.sleeps.reduce((total, sleep) => total + sleep, 0)).toBe(
      120_000
    )
    expect(cli.get).toHaveBeenCalledTimes(24)
    expect(cli.create).toHaveBeenCalledOnce()
    await expect(
      linkedProjectId(cli.authenticated.configDirectory)
    ).resolves.toBe(PROJECT_ID)
    await cli.authenticated.remove()
  })

  test('reads the project one last time at the 2-minute mark when the interval does not divide it', async () => {
    const cli = await setUp([accepted('7')], ['pending'])

    await cli.invoke(CREATE)

    expect(cli.clock.sleeps.reduce((total, sleep) => total + sleep, 0)).toBe(
      120_000
    )
    expect(cli.clock.sleeps.at(-1)).toBe(1000)
    expect(cli.get).toHaveBeenCalledTimes(18)
    await cli.authenticated.remove()
  })

  test('stops only the wait on Ctrl-C, and a replay with the same key finishes it', async () => {
    const cli = await setUp(
      [accepted('2'), rawCreated(project('completed'))],
      ['completed']
    )
    const emitter = new EventEmitter()
    const interrupt = listenForInterrupt({
      exit: vi.fn(),
      on: (event, listener) => emitter.on(event, listener),
      removeListener: (event, listener) =>
        emitter.removeListener(event, listener)
    })
    let reachWait = (): void => undefined
    const waiting = new Promise<void>((resolve) => {
      reachWait = resolve
    })
    vi.spyOn(cli.clock, 'sleep').mockImplementationOnce(
      (_durationMs, abort) =>
        new Promise<void>((_resolve, reject) => {
          reachWait()
          abort?.addEventListener('abort', () => reject(abort.reason), {
            once: true
          })
        })
    )

    const run = cli.invoke(
      [...CREATE, '--link', '--idempotency-key', 'create-acme-support'],
      interrupt.signal
    )
    await waiting
    emitter.emit('SIGINT')
    const interrupted = await run
    interrupt.dispose()

    expect(interrupted.exitCodes).toEqual([130])
    expect(interrupted.stderr).toBe(`${ONLY_ORGANIZATION_LINE}${WAITING}`)
    const { error } = JSON.parse(interrupted.stdout) as {
      error: { operationId: string }
    }
    expect(error).toMatchObject({
      code: 'COMMAND_INTERRUPTED',
      idempotencyKey: 'create-acme-support',
      next: [
        {
          description: 'Replay the operation',
          run: `${CLI_NAME} operation replay ${error.operationId}`
        }
      ],
      replayable: true
    })
    await expect(
      linkedProjectId(cli.authenticated.configDirectory)
    ).resolves.toBe(PROJECT_ID)
    expect(cli.get).not.toHaveBeenCalled()

    const replayed = await cli.invoke([
      'operation',
      'replay',
      error.operationId,
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      operation: {
        kind: 'project.create',
        operationId: error.operationId,
        status: 'resolved'
      },
      result: { project: project('completed') }
    })
    expect(cli.create).toHaveBeenCalledTimes(2)
    expect(cli.create.mock.calls.map(([input]) => input.headers)).toEqual([
      { idempotencyKey: 'create-acme-support' },
      { idempotencyKey: 'create-acme-support' }
    ])
    expect(cli.get).not.toHaveBeenCalled()
    await cli.authenticated.remove()
  })

  test('waits again when the replay finds the billing still being set up', async () => {
    const cli = await setUp(
      [accepted('2'), accepted('2')],
      ['pending', 'completed']
    )
    vi.spyOn(cli.clock, 'sleep').mockRejectedValueOnce(
      new DOMException('interrupted', 'AbortError')
    )
    const interrupted = await cli.invoke(CREATE)
    const { error } = JSON.parse(interrupted.stdout) as {
      error: { operationId: string }
    }

    const replayed = await cli.invoke([
      'operation',
      'replay',
      error.operationId,
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      operation: { kind: 'project.create', status: 'resolved' },
      result: project('completed')
    })
    expect(cli.get).toHaveBeenCalledTimes(2)
    await cli.authenticated.remove()
  })
})
