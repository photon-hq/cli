import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { lazy } from 'gunshi'
import { describe, expect, it } from 'vitest'
import {
  type CommandOption,
  type PublicCommand,
  publicCommands
} from '../scripts/production-test/commands.ts'
import {
  CHECKSUMS_FILE,
  MANIFEST_FILE,
  verifyFiles
} from '../scripts/production-test/files.ts'
import {
  FIRST_TESTED_MAJOR,
  latestReleaseSkip
} from '../scripts/production-test/latest.ts'
import { planPass, planProblems } from '../scripts/production-test/plan.ts'
import {
  commandSkew,
  referenceCommands,
  skewMarkdown,
  sourceTag
} from '../scripts/production-test/release.ts'
import {
  counts,
  failureLines,
  type JobReport,
  passFailed,
  passReport,
  summaryMarkdown
} from '../scripts/production-test/report.ts'
import {
  API_TOKEN_VARIABLE,
  argvProblems,
  childEnvironment,
  commandOf,
  type ExecutionResult,
  type Executor,
  type Invocation,
  type Pass,
  parseError,
  processExecutor,
  redact,
  runScenarios,
  type Scenario
} from '../scripts/production-test/runner.ts'
import { scenarios } from '../scripts/production-test/scenarios.ts'
import { BUILD_CONFIG } from '../src/build-config.ts'
import { generatedCommand } from '../src/commands/generated-command.ts'
import {
  expectError,
  productionTestOf,
  runs,
  skip,
  tested
} from '../src/commands/production-test.ts'
import { deleteWebhookDestination } from './generated/delete-webhook-destination.gen.ts'
import { listSpaces } from './generated/list-spaces.gen.ts'
import { photonKey } from './key-support.ts'

const ORGANIZATION = 'pho_org_test'
const SERVICE_KEY = photonKey('ask', 'live_0123456789abcdef')
const ROOT = join(import.meta.dirname, '..')
const PRODUCTION_TEST_COMMAND = join(
  ROOT,
  'scripts',
  'production-test',
  'index.ts'
)
const execFileAsync = promisify(execFile)
const RUN_TIMEOUT_MS = 60_000

const option = (
  name: string,
  type = 'string',
  extra: Partial<CommandOption> = {}
): CommandOption => ({
  global: false,
  multiple: false,
  name,
  negatable: false,
  required: false,
  type,
  ...extra
})

const globals = [
  option('json', 'boolean', { global: true }),
  option('org', 'string', { global: true })
]

const fixtureCommands: PublicCommand[] = [
  {
    options: [...globals, option('name', 'string', { required: true })],
    path: 'thing create',
    productionTest: runs
  },
  {
    options: [
      ...globals,
      option('id', 'positional', { required: true }),
      option('force', 'boolean')
    ],
    path: 'thing delete',
    productionTest: runs
  },
  { options: globals, path: 'thing list', productionTest: runs },
  {
    options: [...globals, option('force', 'boolean')],
    path: 'thing buy',
    productionTest: expectError('ENTITLEMENT_REQUIRED', 'card_required')
  },
  {
    options: globals,
    path: 'thing wipe',
    productionTest: skip('it cannot be undone')
  }
]

const ok = (json: unknown): ExecutionResult => ({
  exitCode: 0,
  stderr: '',
  stdout: `${JSON.stringify(json)}\n`
})

const refusal = (error: Record<string, string>): ExecutionResult => ({
  exitCode: 1,
  stderr: '',
  stdout: `${JSON.stringify({ error })}\n`
})

// A fake Photon that keeps its things in memory and records every call.
const fakePhoton = (
  buy: ExecutionResult = refusal({
    code: 'ENTITLEMENT_REQUIRED',
    reason: 'card_required',
    requestId: 'req_buy'
  })
) => {
  const things = new Map<string, string>()
  const calls: { argv: readonly string[]; stdin: string | undefined }[] = []
  let next = 0
  const executor: Executor = {
    dryRun: false,
    run: async (argv, stdin) => {
      calls.push({ argv, stdin })
      const [, verb, value] = argv
      const name = argv[argv.indexOf('--name') + 1] ?? ''
      if (verb === 'create') {
        next += 1
        const id = `thing_${next.toString()}`
        things.set(id, name)
        return await Promise.resolve(
          ok({ thing: { id, name, secret: 'pho_sk_live_secretvalue' } })
        )
      }
      if (verb === 'list') {
        return await Promise.resolve(
          ok({ things: [...things].map(([id, n]) => ({ id, name: n })) })
        )
      }
      if (verb === 'delete') {
        things.delete(value ?? '')
        return await Promise.resolve(ok({ deleted: true }))
      }
      return await Promise.resolve(buy)
    }
  }
  return { calls, executor, things }
}

const thingScenario: Scenario = {
  name: 'things',
  passes: ['first', 'second'],
  async run(context) {
    const created = await context.photon([
      'thing',
      'create',
      '--name',
      context.name('thing')
    ])
    const id = context.value(created, 'thing.id')
    context.defer(['thing', 'delete', id, '--force'])
    const listed = await context.photon(['thing', 'list'])
    context.check(listed, 'the thing is listed', (json) =>
      JSON.stringify(json).includes(id)
    )
    await context.part('purchase', async () => {
      await context.refused(['thing', 'buy', '--force'])
    })
  }
}

const leftoverScenario: Scenario = {
  name: 'nothing left behind',
  passes: ['first', 'second'],
  async run(context) {
    const listed = await context.photon(['thing', 'list'])
    context.check(
      listed,
      'no thing is left',
      (json) => !JSON.stringify(json).includes(context.namePrefix)
    )
  }
}

const versionedCommands: PublicCommand[] = [
  { options: globals, path: 'thing view', productionTest: runs },
  {
    options: [
      ...globals,
      option('expected-version', 'string', { required: true })
    ],
    path: 'thing edit',
    productionTest: runs
  }
]

// A thing that another job writes right after each of the first `writes`
// reads, so a write at the version just read gets the conflict. Reads after
// the first `reads` fail.
const contendedThing = (
  writes: number,
  { code = 'THING_VERSION_CONFLICT', reads = Number.POSITIVE_INFINITY } = {}
) => {
  let version = 1
  let left = writes
  let readsLeft = reads
  const edits: string[] = []
  const executor: Executor = {
    dryRun: false,
    run: async (argv) => {
      if (argv[1] === 'view') {
        if (readsLeft === 0) {
          return await Promise.resolve(refusal({ code: 'THING_UNAVAILABLE' }))
        }
        readsLeft -= 1
        const read = ok({ version: version.toString() })
        if (left > 0) {
          left -= 1
          version += 1
        }
        return await Promise.resolve(read)
      }
      const expected = argv[argv.indexOf('--expected-version') + 1] ?? ''
      edits.push(expected)
      if (expected !== version.toString()) {
        return await Promise.resolve(refusal({ code }))
      }
      version += 1
      return await Promise.resolve(ok({ version: version.toString() }))
    }
  }
  return { edits, executor }
}

const editScenario: Scenario = {
  name: 'edit',
  passes: ['first'],
  async run(context) {
    await context.writeAtReadVersion(
      async () => await context.photon(['thing', 'view']),
      (current) => [
        'thing',
        'edit',
        '--expected-version',
        context.value(current, 'version')
      ],
      'THING_VERSION_CONFLICT'
    )
  }
}

const runEdit = async (executor: Executor): Promise<Invocation[]> =>
  await runScenarios({
    commands: versionedCommands,
    executor,
    namePrefix: 'photon-cli-test-1',
    organizationId: ORGANIZATION,
    pass: 'first',
    scenarios: [editScenario],
    serviceKey: SERVICE_KEY
  })

const editResult = (invocations: readonly Invocation[]) =>
  passReport('first', versionedCommands, new Set(), invocations).commands.find(
    ({ command }) => command === 'thing edit'
  )

const runFixture = async (
  executor: Executor,
  extra: { failAfter?: string; pass?: Pass } = {}
): Promise<Invocation[]> =>
  await runScenarios({
    commands: fixtureCommands,
    executor,
    ...(extra.failAfter === undefined ? {} : { failAfter: extra.failAfter }),
    namePrefix: 'photon-cli-test-1',
    organizationId: ORGANIZATION,
    pass: extra.pass ?? 'first',
    scenarios: [thingScenario, leftoverScenario],
    serviceKey: SERVICE_KEY
  })

const outcomes = (invocations: readonly Invocation[]) =>
  invocations.map(({ argv, cleanup, outcome }) => ({
    argv: argv.slice(0, 2).join(' '),
    cleanup,
    outcome
  }))

// Tests run the internal build, which adds staging-only commands; `pnpm
// test:production-plan` checks that every production command declares one.
const declaredCommands = async (): Promise<PublicCommand[]> =>
  (await publicCommands()).filter(
    ({ productionTest }) => productionTest !== undefined
  )

describe('production test declarations', () => {
  it('fits the plan to every declared command', async () => {
    const commands = await declaredCommands()
    expect(commands.length).toBeGreaterThan(100)
    expect(await planProblems(commands, scenarios)).toEqual([])
  })

  it('fails a command whose definition declares no production test', async () => {
    const declared = tested(
      runs,
      lazy(() => () => undefined, { args: {}, name: 'declared' })
    )
    const undeclared = lazy(() => () => undefined, {
      args: {},
      name: 'undeclared'
    })
    const commands = await publicCommands({ declared, undeclared })
    expect(
      commands.map(({ path, productionTest }) => [path, productionTest])
    ).toEqual([
      ['completion', runs],
      ['declared', runs],
      ['undeclared', undefined]
    ])
    expect(await planProblems(commands, [])).toContain(
      'undeclared declares no production test'
    )
    const report = passReport('first', commands, new Set(), [])
    expect(
      report.commands.find(({ command }) => command === 'undeclared')
    ).toMatchObject({
      note: 'its definition declares no production test',
      status: 'failed'
    })
    expect(passFailed(report)).toBe(true)
  })

  it('reports every declared command in a dry run of the whole plan', async () => {
    const commands = await declaredCommands()
    const declared = (kind: string) =>
      commands.filter(({ productionTest }) => productionTest?.kind === kind)
        .length
    const invocations = await planPass(commands, scenarios, 'first')
    const report = passReport(
      'first',
      commands,
      new Set(invocations.map(({ command }) => command)),
      invocations
    )
    expect(report.commands).toHaveLength(commands.length)
    expect(counts(report)).toEqual({
      'expected error': declared('expect-error'),
      failed: 0,
      passed: declared('run'),
      skipped: declared('skip')
    })
  })

  it('keeps every name a scenario makes short enough for a project slug', async () => {
    const commands = await declaredCommands()
    const prefix = 'photon-cli-test-0123456789ab'
    const invocations = await runScenarios({
      commands,
      executor: {
        dryRun: true,
        run: async () => await Promise.resolve(ok({}))
      },
      namePrefix: prefix,
      organizationId: ORGANIZATION,
      pass: 'first',
      scenarios,
      serviceKey: SERVICE_KEY
    })
    const names = invocations.flatMap(({ argv }) =>
      argv.filter((token) => token.startsWith(prefix))
    )
    expect(names.length).toBeGreaterThan(5)
    expect(names.filter((name) => name.length > 63)).toEqual([])
  })

  it('pings the disabled webhook destination it creates and expects Photon to refuse it, in both passes', async () => {
    const commands = await declaredCommands()
    expect(
      commands.find(({ path }) => path === 'project webhook ping')
        ?.productionTest
    ).toEqual(expectError('WEBHOOK_DESTINATION_DISABLED'))
    const passes = await Promise.all(
      (['first', 'second'] as const).map(
        async (pass) => await planPass(commands, scenarios, pass)
      )
    )
    for (const invocations of passes) {
      const create = invocations.findIndex(
        ({ command }) => command === 'project webhook create'
      )
      const pings = invocations.filter(
        ({ command }) => command === 'project webhook ping'
      )
      expect(invocations[create]?.argv).toEqual(
        expect.arrayContaining(['--status', 'disabled'])
      )
      expect(
        pings.map(({ argv, outcome }) => [argv.slice(4), outcome])
      ).toEqual([
        [['--yes', '--project', expect.any(String)], 'expected error']
      ])
      expect(
        invocations.findIndex(
          ({ command }) => command === 'project webhook ping'
        )
      ).toBeGreaterThan(create)
      expect(
        invocations
          .slice(create)
          .find(
            ({ argv, command }) =>
              command === 'project webhook edit' && argv.includes('enabled')
          )
      ).toBeUndefined()
    }
  })

  it('signs in with the key on stdin in both passes, never as an argument', async () => {
    const commands = await declaredCommands()
    const passes = await Promise.all(
      (['first', 'second'] as const).map(
        async (pass) => await planPass(commands, scenarios, pass)
      )
    )
    for (const invocations of passes) {
      expect(
        invocations.find(({ command }) => command === 'login')?.argv
      ).toEqual(['login', '--service-key', '--insecure-storage'])
      expect(JSON.stringify(invocations)).not.toContain('<key>')
    }
  })

  it('signs in through PHOTON_API_TOKEN in the environment pass, never with photon login', async () => {
    const commands = await declaredCommands()
    const invocations = await planPass(commands, scenarios, 'environment')
    expect(
      invocations.map(({ cleanup, command }) => [command, cleanup])
    ).toEqual([
      ['auth status', false],
      ['whoami', false],
      ['project create', false],
      ['project view', false],
      ['project delete', true],
      ['project list', false],
      ['org oauth-client list', false],
      ['account service-key list', false]
    ])
    expect(JSON.stringify(invocations)).not.toContain('<key>')
  })

  it(
    'runs only the environment pass with --environment-key, with the key in PHOTON_API_TOKEN',
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'photon-environment-key-'))
      // Answers like Photon would, and reports the key as read from the
      // environment only when PHOTON_API_TOKEN holds the test's key.
      const photon = join(directory, 'photon')
      await writeFile(
        photon,
        [
          '#!/usr/bin/env node',
          "const argv = process.argv.slice(2).join(' ')",
          `const source = process.env.PHOTON_API_TOKEN === ${JSON.stringify(SERVICE_KEY)} ? 'environment' : 'none'`,
          'const answers = [',
          "  ['auth status', { credentialKind: 'account_service_key', source, state: 'authenticated', variable: 'PHOTON_API_TOKEN' }],",
          "  ['whoami', { accountId: 'pho_acc_test' }],",
          "  ['project create', { projectId: 'pho_prj_test' }],",
          "  ['project view', { projectId: 'pho_prj_test' }]",
          ']',
          'const answer = answers.find(([prefix]) => argv.startsWith(prefix))',
          'console.log(JSON.stringify(answer?.[1] ?? {}))',
          ''
        ].join('\n'),
        { mode: 0o755 }
      )
      const report = join(directory, 'report')
      await execFileAsync(
        process.execPath,
        [
          '--import',
          'tsx',
          PRODUCTION_TEST_COMMAND,
          'run',
          '--environment-key',
          '--photon',
          photon,
          '--organization',
          ORGANIZATION,
          '--target',
          'Linux npm test PHOTON_API_TOKEN',
          '--report',
          report
        ],
        {
          cwd: ROOT,
          env: {
            ...process.env,
            GITHUB_STEP_SUMMARY: '',
            PHOTON_TEST_SERVICE_KEY: SERVICE_KEY
          }
        }
      )
      const job = JSON.parse(
        await readFile(
          join(report, 'linux-npm-test-photon-api-token.json'),
          'utf8'
        )
      ) as JobReport
      expect(job.passes.map(({ pass }) => pass)).toEqual(['environment'])
      expect(
        job.passes
          .flatMap(({ commands }) => commands)
          .map(({ command, status }) => `${command}: ${status}`)
          .sort((left, right) => left.localeCompare(right))
      ).toEqual([
        'account service-key list: passed',
        'auth status: passed',
        'org oauth-client list: passed',
        'project create: passed',
        'project delete: passed',
        'project list: passed',
        'project view: passed',
        'whoami: passed'
      ])
    },
    RUN_TIMEOUT_MS
  )

  it('lists the environment pass in the plan, which the workflow looks for', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', PRODUCTION_TEST_COMMAND, 'plan'],
      { cwd: ROOT }
    )
    expect(
      stdout.split('\n').filter((line) => line.endsWith(' pass:'))
    ).toEqual(['first pass:', 'second pass:', 'environment pass:'])
  })

  it("declares a generated write skipped, with the reason, when it confirms, and one that doesn't confirm as run", () => {
    expect(productionTestOf(deleteWebhookDestination)).toEqual(
      skip(
        'It asks before it runs: its risk marks say destructive or open-world, or the name table marks it confirm.'
      )
    )
    expect(productionTestOf(listSpaces)).toEqual(runs)
    expect(
      productionTestOf(
        generatedCommand({
          ...deleteWebhookDestination.generated,
          expectError: 'WEBHOOK_DESTINATION_NOT_FOUND'
        })
      )
    ).toEqual(expectError('WEBHOOK_DESTINATION_NOT_FOUND'))
    const { write } = deleteWebhookDestination.generated
    expect(
      productionTestOf(
        generatedCommand({
          ...deleteWebhookDestination.generated,
          ...(write === undefined
            ? {}
            : { write: { ...write, confirm: false } })
        })
      )
    ).toEqual(runs)
  })
})

describe('production test runner', () => {
  it('puts the key in PHOTON_API_TOKEN for the environment pass only', () => {
    const environment = (pass: Pass) =>
      childEnvironment('/tmp/photon-test-home', pass, SERVICE_KEY)
    expect(API_TOKEN_VARIABLE).toBe('PHOTON_API_TOKEN')
    expect(environment('environment')).toMatchObject({
      [API_TOKEN_VARIABLE]: SERVICE_KEY,
      HOME: '/tmp/photon-test-home'
    })
    for (const pass of ['first', 'second'] as const) {
      expect(environment(pass)).not.toHaveProperty(API_TOKEN_VARIABLE)
      expect(Object.values(environment(pass))).not.toContain(SERVICE_KEY)
    }
  })

  it('passes the environment pass only when auth status read the key from the environment', async () => {
    const commands = await declaredCommands()
    const answers = new Map<string | undefined, unknown>([
      ['project create', { projectId: 'pho_prj_test' }],
      ['project view', { projectId: 'pho_prj_test' }],
      ['whoami', { accountId: 'pho_acc_test' }]
    ])
    const environmentStatus = {
      credentialKind: 'account_service_key',
      source: 'environment',
      state: 'authenticated',
      variable: API_TOKEN_VARIABLE
    }
    const runWith = async (status: Record<string, unknown>) =>
      await runScenarios({
        commands,
        executor: {
          dryRun: false,
          run: async (argv) => {
            const path = commandOf(commands, argv)?.path
            return await Promise.resolve(
              ok(path === 'auth status' ? status : (answers.get(path) ?? {}))
            )
          }
        },
        namePrefix: 'photon-cli-test-1',
        organizationId: ORGANIZATION,
        pass: 'environment',
        scenarios,
        serviceKey: SERVICE_KEY
      })
    const passed = await runWith(environmentStatus)
    expect(passed).toHaveLength(8)
    expect(passed.filter(({ outcome }) => outcome !== 'passed')).toEqual([])
    const stored = await runWith({ ...environmentStatus, source: 'stored' })
    expect(outcomes(stored)).toEqual([
      { argv: 'auth status', cleanup: false, outcome: 'failed' }
    ])
    expect(stored[0]?.note).toBe(
      `check failed: auth status checked the account service key in ${API_TOKEN_VARIABLE}`
    )
  })

  it('runs reads and writes, deferring each delete to the end of its scenario', async () => {
    const photon = fakePhoton()
    const invocations = await runFixture(photon.executor)
    expect(outcomes(invocations)).toEqual([
      { argv: 'thing create', cleanup: false, outcome: 'passed' },
      { argv: 'thing list', cleanup: false, outcome: 'passed' },
      { argv: 'thing buy', cleanup: false, outcome: 'expected error' },
      { argv: 'thing delete', cleanup: true, outcome: 'passed' },
      { argv: 'thing list', cleanup: false, outcome: 'passed' }
    ])
    expect(photon.things.size).toBe(0)
    expect(
      photon.calls.every(
        ({ argv }) =>
          argv.includes('--json') &&
          argv.at(-1) === ORGANIZATION &&
          argv.at(-2) === '--org'
      )
    ).toBe(true)
  })

  it('still deletes what a scenario made after a forced failure, and shows nothing left', async () => {
    const photon = fakePhoton()
    const invocations = await runFixture(photon.executor, {
      failAfter: 'thing create'
    })
    expect(outcomes(invocations)).toEqual([
      { argv: 'thing create', cleanup: false, outcome: 'passed' },
      { argv: 'thing list', cleanup: false, outcome: 'failed' },
      { argv: 'thing delete', cleanup: true, outcome: 'passed' },
      { argv: 'thing list', cleanup: false, outcome: 'passed' }
    ])
    expect(invocations[1]?.note).toBe(
      'forced failure after thing create (--fail-after)'
    )
    expect(photon.things.size).toBe(0)
    const report = passReport('first', fixtureCommands, new Set(), invocations)
    expect(
      report.commands.map(({ command, status }) => [command, status])
    ).toEqual([
      ['thing create', 'passed'],
      ['thing delete', 'passed'],
      ['thing list', 'failed'],
      ['thing buy', 'failed'],
      ['thing wipe', 'skipped']
    ])
  })

  it('fails a purchase refused for another reason, or one that goes through', async () => {
    const other = await runFixture(
      fakePhoton(
        refusal({
          code: 'ENTITLEMENT_REQUIRED',
          reason: 'billing_restricted',
          requestId: 'req_other'
        })
      ).executor
    )
    expect(other.find(({ command }) => command === 'thing buy')).toMatchObject({
      error: { reason: 'billing_restricted', requestId: 'req_other' },
      note: 'ENTITLEMENT_REQUIRED (card_required) was expected',
      outcome: 'failed'
    })
    const bought = await runFixture(fakePhoton(ok({ bought: true })).executor)
    expect(bought.find(({ command }) => command === 'thing buy')).toMatchObject(
      {
        note: 'succeeded, but ENTITLEMENT_REQUIRED (card_required) was expected',
        outcome: 'failed'
      }
    )
    expect(bought.at(-1)?.command).toBe('thing list')
  })

  it('passes a refusal on, so the next step can read the operation it names', async () => {
    const photon = fakePhoton(
      refusal({
        code: 'BILLING_OPERATION_REJECTED',
        reason: 'payment_method_required',
        remoteOperationId: 'pho_bop_1'
      })
    )
    const viewed: string[] = []
    await runScenarios({
      commands: [
        ...fixtureCommands.filter(({ path }) => path !== 'thing buy'),
        {
          options: [...globals, option('force', 'boolean')],
          path: 'thing buy',
          productionTest: expectError(
            'BILLING_OPERATION_REJECTED',
            'payment_method_required'
          )
        }
      ],
      executor: photon.executor,
      namePrefix: 'photon-cli-test-1',
      organizationId: ORGANIZATION,
      pass: 'first',
      scenarios: [
        {
          name: 'plan',
          passes: ['first'],
          async run(context) {
            const refused = await context.refused(['thing', 'buy', '--force'])
            viewed.push(context.value(refused, 'remoteOperationId'))
          }
        }
      ],
      serviceKey: SERVICE_KEY
    })
    expect(viewed).toEqual(['pho_bop_1'])
  })

  it('passes a refusal with no reason on whole, next steps included, and reports only its code', async () => {
    const next = [
      {
        description: 'Enable it',
        run: 'photon thing edit pho_thg_1 --status enabled'
      },
      { description: 'Ping it again', run: 'photon thing ping pho_thg_1' }
    ]
    const commands: PublicCommand[] = [
      ...fixtureCommands,
      {
        options: globals,
        path: 'thing ping',
        productionTest: expectError('THING_DISABLED')
      }
    ]
    const steps: unknown[] = []
    const run = async (error: Record<string, unknown>) =>
      await runScenarios({
        commands,
        executor: {
          dryRun: false,
          run: async () =>
            await Promise.resolve({
              exitCode: 1,
              stderr: '',
              stdout: `${JSON.stringify({ error })}\n`
            })
        },
        namePrefix: 'photon-cli-test-1',
        organizationId: ORGANIZATION,
        pass: 'first',
        scenarios: [
          {
            name: 'ping',
            passes: ['first'],
            async run(context) {
              const refused = await context.refused(['thing', 'ping'])
              context.check(refused, 'the refusal has next steps', (json) => {
                steps.push((json as { next?: unknown }).next)
                return true
              })
            }
          }
        ],
        serviceKey: SERVICE_KEY
      })

    const refused = await run({ code: 'THING_DISABLED', next, status: 409 })

    expect(outcomes(refused)).toEqual([
      { argv: 'thing ping', cleanup: false, outcome: 'expected error' }
    ])
    expect(steps).toEqual([next])
    expect(refused[0]?.error).toEqual({ code: 'THING_DISABLED' })
    const report = passReport('first', commands, new Set(), refused)
    expect(
      report.commands.find(({ command }) => command === 'thing ping')
    ).toEqual({
      command: 'thing ping',
      runs: 1,
      status: 'expected error',
      test: 'expect-error THING_DISABLED'
    })
    expect(JSON.stringify(report)).not.toContain('pho_thg_1')

    const otherReason = await run({ code: 'THING_DISABLED', reason: 'other' })

    expect(otherReason[0]).toMatchObject({
      note: 'THING_DISABLED was expected',
      outcome: 'failed'
    })
  })

  it('redacts the key itself, whatever its shape', async () => {
    const key = 'plain-key-without-a-prefix'
    const invocations = await runScenarios({
      commands: fixtureCommands,
      executor: {
        dryRun: false,
        run: async () =>
          await Promise.resolve(
            refusal({
              code: 'AUTH_SERVICE_KEY_REJECTED',
              message: `bad ${key}`
            })
          )
      },
      namePrefix: 'photon-cli-test-1',
      organizationId: ORGANIZATION,
      pass: 'first',
      scenarios: [thingScenario],
      serviceKey: key
    })
    expect(invocations[0]?.error?.message).toBe('bad [REDACTED]')
    expect(JSON.stringify(invocations)).not.toContain(key)
  })

  it('reads and writes again when another job writes between the read and the write', async () => {
    const thing = contendedThing(2)

    const invocations = await runEdit(thing.executor)

    expect(thing.edits).toEqual(['1', '2', '3'])
    expect(
      outcomes(invocations).map(({ argv, outcome }) => [argv, outcome])
    ).toEqual([
      ['thing view', 'passed'],
      ['thing edit', 'retried'],
      ['thing view', 'passed'],
      ['thing edit', 'retried'],
      ['thing view', 'passed'],
      ['thing edit', 'passed']
    ])
    expect(
      invocations
        .filter(({ outcome }) => outcome === 'retried')
        .map(({ note }) => note)
    ).toEqual([
      'THING_VERSION_CONFLICT: another job wrote it after the read, so it was read and written again',
      'THING_VERSION_CONFLICT: another job wrote it after the read, so it was read and written again'
    ])
    expect(editResult(invocations)).toMatchObject({
      note: 'written again after 2 version conflicts with another job',
      runs: 3,
      status: 'passed'
    })
  })

  it('fails the write after five version conflicts', async () => {
    const thing = contendedThing(Number.POSITIVE_INFINITY)

    const invocations = await runEdit(thing.executor)

    expect(thing.edits).toEqual(['1', '2', '3', '4', '5'])
    expect(invocations.at(-1)?.outcome).toBe('failed')
    expect(editResult(invocations)).toMatchObject({
      error: { code: 'THING_VERSION_CONFLICT' },
      note: 'THING_VERSION_CONFLICT on each of 5 writes',
      status: 'failed'
    })
  })

  it('fails the write when the read to write it again fails', async () => {
    const thing = contendedThing(1, { reads: 1 })

    const invocations = await runEdit(thing.executor)

    expect(thing.edits).toEqual(['1'])
    expect(editResult(invocations)).toMatchObject({
      error: { code: 'THING_VERSION_CONFLICT' },
      note: 'THING_VERSION_CONFLICT, and the read to write it again failed',
      status: 'failed'
    })
  })

  it('fails the write at once on any other error', async () => {
    const thing = contendedThing(1, { code: 'THING_UNAVAILABLE' })

    const invocations = await runEdit(thing.executor)

    expect(thing.edits).toEqual(['1'])
    expect(editResult(invocations)).toMatchObject({
      error: { code: 'THING_UNAVAILABLE' },
      status: 'failed'
    })
  })

  it('stops the pass when a required scenario fails', async () => {
    const photon = fakePhoton()
    const invocations = await runScenarios({
      commands: fixtureCommands,
      executor: photon.executor,
      namePrefix: 'photon-cli-test-1',
      organizationId: ORGANIZATION,
      pass: 'first',
      scenarios: [
        {
          name: 'sign in',
          passes: ['first'],
          required: true,
          async run(context) {
            await context.refused(['thing', 'list'])
          }
        },
        thingScenario
      ],
      serviceKey: SERVICE_KEY
    })
    expect(outcomes(invocations)).toEqual([
      { argv: 'thing list', cleanup: false, outcome: 'failed' }
    ])
  })

  it('keeps no command output and redacts secrets in error messages', async () => {
    const photon = fakePhoton(
      refusal({
        code: 'ENTITLEMENT_REQUIRED',
        message: `Key ${SERVICE_KEY} and https://example.com/a?token=abc123 were refused`,
        reason: 'card_required'
      })
    )
    const invocations = await runFixture(photon.executor)
    const text = JSON.stringify(
      passReport('first', fixtureCommands, new Set(), invocations)
    )
    expect(text).not.toContain('pho_sk_live_secretvalue')
    expect(text).not.toContain(SERVICE_KEY)
    expect(text).not.toContain('abc123')
    expect(
      redact(`Key ${SERVICE_KEY} and https://example.com/a?token=abc123`)
    ).toBe('Key pho_ask_[REDACTED] and https://example.com/a?token=[REDACTED]')
  })

  it('reads the code, reason and request ID of a JSON error, and nothing else', () => {
    expect(
      parseError(
        [
          'warning: something printed first',
          JSON.stringify({
            error: {
              code: 'NOT_FOUND',
              details: { secret: SERVICE_KEY },
              message: 'No project.',
              reason: 'project_not_found',
              requestId: 'req_1'
            }
          })
        ].join('\n')
      )
    ).toEqual({
      code: 'NOT_FOUND',
      message: 'No project.',
      reason: 'project_not_found',
      requestId: 'req_1'
    })
    expect(parseError('Segmentation fault')).toEqual({
      message: 'The command printed no JSON error.'
    })
  })

  it('checks a step against its command options', () => {
    const [create, remove] = fixtureCommands
    if (create === undefined || remove === undefined) {
      throw new Error('fixture commands are missing')
    }
    expect(argvProblems(create, ['thing', 'create', '--name', 'a'])).toEqual([])
    expect(argvProblems(create, ['thing', 'create', '--colour=red'])).toEqual([
      'thing create has no option --colour',
      'thing create needs --name'
    ])
    expect(argvProblems(create, ['thing', 'create', '--name'])).toEqual([
      '--name needs a value'
    ])
    expect(argvProblems(remove, ['thing', 'delete', 'a', 'b'])).toEqual([
      'thing delete takes 1 positional arguments, not 2'
    ])
    expect(argvProblems(remove, ['thing', 'delete', 'a', '--', '-x'])).toEqual(
      []
    )
  })

  it('runs a real process with the key on stdin and its own environment', async () => {
    const executor = processExecutor({
      env: { PATH: process.env.PATH, PHOTON_TEST_ONLY: 'yes' },
      executable: process.execPath,
      timeoutMs: 10_000
    })
    const result = await executor.run(
      [
        '-e',
        'let s="";process.stdin.on("data",(c)=>s+=c).on("end",()=>console.log(JSON.stringify({stdin:s,only:process.env.PHOTON_TEST_ONLY,key:process.env.PHOTON_TEST_SERVICE_KEY??null})))'
      ],
      'secret\n'
    )
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      key: null,
      only: 'yes',
      stdin: 'secret\n'
    })
  })

  it('reports a process that exits before reading its stdin', async () => {
    const executor = processExecutor({
      env: { PATH: process.env.PATH },
      executable: process.execPath,
      timeoutMs: 10_000
    })
    const result = await executor.run(
      ['-e', 'process.exit(3)'],
      'x'.repeat(4 * 1024 * 1024)
    )
    expect(result.exitCode).toBe(3)
  })
})

describe('production test files', () => {
  const sha256 = (text: string) =>
    createHash('sha256').update(text).digest('hex')
  const integrity = (text: string) =>
    `sha512-${createHash('sha512').update(text).digest('base64')}`
  const directoryWith = async (files: Record<string, string>) => {
    const directory = await mkdtemp(join(tmpdir(), 'photon-production-files-'))
    await Promise.all(
      Object.entries(files).map(
        async ([name, contents]) =>
          await writeFile(join(directory, name), contents)
      )
    )
    return directory
  }

  it('checks a binary against its .sha256 and a candidate tarball against the release manifest', async () => {
    const manifest = {
      packages: [
        {
          production: {
            file: 'photon-ai-cli-3.0.0.tgz',
            integrity: integrity('package'),
            sha256: sha256('package')
          }
        }
      ]
    }
    const directory = await directoryWith({
      [MANIFEST_FILE]: JSON.stringify(manifest),
      'photon-ai-cli-3.0.0.tgz': 'package',
      'photon-linux-x64': 'binary',
      'photon-linux-x64.sha256': `${sha256('binary')}  dist/photon-linux-x64\n`
    })
    expect(await verifyFiles(directory)).toEqual([
      {
        against: MANIFEST_FILE,
        name: 'photon-ai-cli-3.0.0.tgz',
        sha256: sha256('package')
      },
      {
        against: 'photon-linux-x64.sha256',
        name: 'photon-linux-x64',
        sha256: sha256('binary')
      }
    ])
  })

  it('checks a registry tarball against the integrity npm published', async () => {
    const directory = await directoryWith({
      'photon-ai-cli-3.0.0.tgz': 'package'
    })
    expect(
      await verifyFiles(directory, { npmIntegrity: integrity('package') })
    ).toEqual([
      {
        against: 'the npm registry',
        name: 'photon-ai-cli-3.0.0.tgz',
        sha256: sha256('package')
      }
    ])
    await expect(
      verifyFiles(directory, { npmIntegrity: integrity('other') })
    ).rejects.toThrow('but the npm registry says')
  })

  it('refuses a file whose checksum differs or that has none', async () => {
    await expect(
      verifyFiles(
        await directoryWith({
          'photon-linux-x64': 'binary',
          'photon-linux-x64.sha256': `${sha256('other')}  photon-linux-x64\n`
        })
      )
    ).rejects.toThrow('but photon-linux-x64.sha256 says')
    await expect(
      verifyFiles(await directoryWith({ 'photon-linux-x64': 'binary' }))
    ).rejects.toThrow('photon-linux-x64 has no checksum to check it against.')
  })

  it("checks a release's archive and npm tarball against its checksums.txt", async () => {
    const directory = await directoryWith({
      [CHECKSUMS_FILE]: [
        `${sha256('package')}  photon-ai-cli-3.0.0.tgz`,
        `${sha256('other archive')}  photon-darwin-arm64.tar.gz`,
        `${sha256('archive')} *photon-linux-x64.tar.gz`,
        ''
      ].join('\n'),
      'photon-ai-cli-3.0.0.tgz': 'package',
      'photon-linux-x64.tar.gz': 'archive'
    })
    expect(await verifyFiles(directory)).toEqual([
      {
        against: CHECKSUMS_FILE,
        name: 'photon-ai-cli-3.0.0.tgz',
        sha256: sha256('package')
      },
      {
        against: CHECKSUMS_FILE,
        name: 'photon-linux-x64.tar.gz',
        sha256: sha256('archive')
      }
    ])
  })

  it('refuses a file checksums.txt lists differently or not at all, and a malformed checksums.txt', async () => {
    await expect(
      verifyFiles(
        await directoryWith({
          [CHECKSUMS_FILE]: `${sha256('other')}  photon-linux-x64.tar.gz\n`,
          'photon-linux-x64.tar.gz': 'archive'
        })
      )
    ).rejects.toThrow(`but ${CHECKSUMS_FILE} says`)
    await expect(
      verifyFiles(
        await directoryWith({
          [CHECKSUMS_FILE]: `${sha256('package')}  photon-ai-cli-3.0.0.tgz\n`,
          'photon-linux-x64.tar.gz': 'archive'
        })
      )
    ).rejects.toThrow(
      'photon-linux-x64.tar.gz has no checksum to check it against.'
    )
    await expect(
      verifyFiles(
        await directoryWith({
          [CHECKSUMS_FILE]: `${sha256('archive')}  photon-linux-x64.tar.gz\nnot a line\n`,
          'photon-linux-x64.tar.gz': 'archive'
        })
      )
    ).rejects.toThrow(`${CHECKSUMS_FILE} line 2 isn't`)
    await expect(
      verifyFiles(
        await directoryWith({
          [CHECKSUMS_FILE]: `${sha256('archive')}  photon-linux-x64.tar.gz\n${sha256('other')}  photon-linux-x64.tar.gz\n`,
          'photon-linux-x64.tar.gz': 'archive'
        })
      )
    ).rejects.toThrow(`${CHECKSUMS_FILE} lists photon-linux-x64.tar.gz twice.`)
  })
})

describe('production test of the latest release', () => {
  it("skips while npm's latest is a 1.0 release, and runs from 3.x on, prereleases included", () => {
    expect(FIRST_TESTED_MAJOR).toBe(3)
    expect(latestReleaseSkip('2.3.0')).toBe(
      "npm's latest @photon-ai/cli is 2.3.0, a 1.0 release. The production test covers 3.x and later, so no command ran."
    )
    expect(latestReleaseSkip('2.99.99')).toBeDefined()
    expect(latestReleaseSkip('2.3.1-rc.1')).toBeDefined()
    for (const version of ['3.0.0-rc.1', '3.0.0', '3.0.1', '3.2.0', '10.0.0']) {
      expect(latestReleaseSkip(version), version).toBeUndefined()
    }
    expect(() => latestReleaseSkip('')).toThrow(
      'npm\'s latest version "" isn\'t a version.'
    )
  })

  it('prints its decision as JSON for the workflow', async () => {
    const decision = async (version: string): Promise<unknown> => {
      const { stdout } = await execFileAsync(
        process.execPath,
        ['--import', 'tsx', PRODUCTION_TEST_COMMAND, 'latest', version],
        { cwd: ROOT }
      )
      return JSON.parse(stdout)
    }
    expect(await decision('2.3.0')).toEqual({
      reason: latestReleaseSkip('2.3.0'),
      run: false
    })
    expect(await decision('3.0.0')).toEqual({ run: true })
  })
})

// A release's docs-reference.json, as photon-hq/cli attaches it: the root,
// the groups and the commands, each as a path that starts with the CLI's name.
const releaseReference = (version: string, paths: readonly string[]): string =>
  JSON.stringify({
    commands: [
      { path: ['photon'] },
      ...paths.map((path) => ({ path: ['photon', ...path.split(' ')] }))
    ],
    family: 'cli-stable',
    schemaVersion: 1,
    source: { package: '@photon-ai/cli', version }
  })

describe('production test of a published release', () => {
  it("names the tag that holds the release's own test", () => {
    expect(sourceTag('3.0.2')).toBe('cli-v3.0.2')
    expect(sourceTag('3.1.0-rc.1')).toBe('cli-v3.1.0-rc.1')
    for (const version of ['', '3.0', 'v3.0.2', '3.0.2/../main', '3.0.2 x']) {
      expect(() => sourceTag(version), version).toThrow(
        `"${version}" isn't a release version.`
      )
    }
  })

  it('lists the commands a release ships, without the root and the groups', () => {
    const reference = releaseReference('3.0.2', [
      'account',
      'account view',
      'complete',
      'org',
      'org oauth-client',
      'org oauth-client secret',
      'org oauth-client secret rotate',
      'update'
    ])
    expect(referenceCommands(reference, '3.0.2')).toEqual([
      'account view',
      'complete',
      'org oauth-client secret rotate',
      'update'
    ])
  })

  it("refuses a command list that is another release's or malformed", () => {
    expect(() =>
      referenceCommands(releaseReference('3.0.1', ['update']), '3.0.2')
    ).toThrow('docs-reference.json is for 3.0.1, not 3.0.2.')
    expect(() =>
      referenceCommands(
        JSON.stringify({
          commands: [{ description: 'no path' }],
          source: { version: '3.0.2' }
        }),
        '3.0.2'
      )
    ).toThrow('docs-reference.json has a command with no path.')
  })

  it('leaves out what only main has, and still runs what only the release has', () => {
    const skew = commandSkew(
      ['account view', 'completion', 'update'],
      ['account view', 'complete', 'update']
    )
    expect(skew).toEqual({
      onlyInRelease: ['complete'],
      onlyOnMain: ['completion']
    })
    expect(skewMarkdown('3.0.2', skew)).toEqual([
      '## Commands in 3.0.2 and on main',
      '',
      "The test is the one in cli-v3.0.2, not main's, so it runs the commands 3.0.2 ships, as 3.0.2 declares them.",
      '',
      'On main but not in 3.0.2, so not run: `completion`.',
      '',
      'In 3.0.2 but not on main, and run: `complete`.',
      ''
    ])
    expect(
      skewMarkdown('3.0.2', commandSkew(['update'], ['update']))
    ).toContain('Every command on main is in 3.0.2.')
  })

  it("reports the commands main has that a release lacks, from the release's reference", async () => {
    const directory = await mkdtemp(join(tmpdir(), 'production-test-skew-'))
    const reference = join(directory, 'docs-reference.json')
    await writeFile(reference, releaseReference('3.0.2', ['retired command']))
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        '--import',
        'tsx',
        PRODUCTION_TEST_COMMAND,
        'skew',
        '--reference',
        reference,
        '--version',
        '3.0.2',
        '--output',
        directory
      ],
      { cwd: ROOT }
    )
    const written = JSON.parse(
      await readFile(join(directory, 'command-skew.json'), 'utf8')
    )
    expect(written).toMatchObject({
      onlyInRelease: ['retired command'],
      schemaVersion: 1,
      version: '3.0.2'
    })
    expect(written.onlyOnMain).toContain('update')
    expect(stdout).toContain('On main but not in 3.0.2, so not run: ')
    expect(stdout).toContain(
      'In 3.0.2 but not on main, and run: `retired command`.'
    )
    expect(await readFile(join(directory, 'command-skew.md'), 'utf8')).toBe(
      `${stdout}`
    )
  })

  it('prints the tag for the workflow', async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      ['--import', 'tsx', PRODUCTION_TEST_COMMAND, 'source-tag', '3.0.2'],
      { cwd: ROOT }
    )
    expect(stdout).toBe('cli-v3.0.2\n')
  })

  it('tests a release without the commands main added, as the release declares them', async () => {
    const releaseScenario: Scenario = {
      name: 'things',
      passes: ['first', 'second'],
      async run(context) {
        const created = await context.photon([
          'thing',
          'create',
          '--name',
          context.name('thing')
        ])
        context.defer(['thing', 'delete', context.value(created, 'thing.id')])
        await context.photon(['thing', 'list'])
      }
    }
    const released = fixtureCommands.filter(({ path }) => path !== 'thing buy')
    const run = async (commands: readonly PublicCommand[]) => {
      const invocations = await runScenarios({
        commands,
        executor: fakePhoton().executor,
        namePrefix: 'photon-cli-test-1',
        organizationId: ORGANIZATION,
        pass: 'first',
        scenarios: [releaseScenario],
        serviceKey: SERVICE_KEY
      })
      return passReport('first', commands, new Set(), invocations)
    }
    const withReleaseCommands = await run(released)
    expect(passFailed(withReleaseCommands)).toBe(false)
    expect(counts(withReleaseCommands)).toEqual({
      'expected error': 0,
      failed: 0,
      passed: 3,
      skipped: 1
    })
    const withMainCommands = await run(fixtureCommands)
    expect(failureLines(withMainCommands)).toEqual([
      '- Not reached, because an earlier step failed: `thing buy`'
    ])
  })
})

const API_ORIGIN = BUILD_CONFIG.apiOrigin
const API_HOST = new URL(API_ORIGIN).host

// The trace a command prints with --debug, as the CLI's HttpDebugRecorder
// shapes it: a request's headers and bodies with every exchange's timing.
const debugTrace = (
  exchanges: readonly {
    durationMs: number
    requestId?: string
    status?: number
    url: string
  }[]
) => ({
  droppedExchangeCount: 0,
  exchanges: exchanges.map(({ durationMs, requestId, status, url }, index) => ({
    durationMs,
    request: {
      body: { kind: 'json', value: { name: 'photon-cli-test-1-thing' } },
      headers: {
        authorization: `Bearer ${SERVICE_KEY}`,
        'idempotency-key': 'key_1'
      },
      method: 'POST',
      url
    },
    ...(status === undefined
      ? {
          transportError: {
            code: 'TimeoutError',
            message: `${API_HOST} didn't answer within 60 seconds.`,
            name: 'NetworkError'
          }
        }
      : {
          response: {
            body: { kind: 'json', value: { value: photonKey('cs', 'minted') } },
            headers: { 'content-type': 'application/json' },
            ...(requestId === undefined ? {} : { requestId }),
            status
          }
        }),
    sequence: index + 1,
    startedAt: `2026-01-01T00:0${index.toString()}:00.000Z`
  }))
})

describe('production test timings', () => {
  it('keeps the --debug timings of a failed command, redacted, and drops those of a passing one', async () => {
    const calls: (readonly string[])[] = []
    const passing = {
      stderr: `${JSON.stringify({ debug: { http: debugTrace([{ durationMs: 40, requestId: 'req_create', status: 201, url: `${API_ORIGIN}/v1/things` }]) } })}\n`
    }
    const invocations = await runFixture({
      dryRun: false,
      run: async (argv) => {
        calls.push(argv)
        const [, verb] = argv
        if (verb === 'create') {
          return await Promise.resolve({
            ...ok({
              thing: { id: 'thing_1', name: 'photon-cli-test-1-thing' }
            }),
            ...passing
          })
        }
        if (verb === 'list') {
          return await Promise.resolve(ok({ things: [{ id: 'thing_1' }] }))
        }
        if (verb === 'buy') {
          return await Promise.resolve({
            exitCode: 1,
            stderr: '',
            stdout: `${JSON.stringify({
              error: {
                code: 'OAUTH_SECRET_NOT_DELIVERED',
                debug: {
                  causes: [],
                  http: debugTrace([
                    {
                      durationMs: 60_001,
                      url: `${API_ORIGIN}/v1/things/buy?token=abc123`
                    },
                    {
                      durationMs: 1861,
                      requestId: 'req_retry',
                      status: 200,
                      url: `${API_ORIGIN}/v1/things/buy?token=abc123`
                    }
                  ])
                },
                message: 'Photon did not return the secret.'
              }
            })}\n`
          })
        }
        return await Promise.resolve(ok({ deleted: true }))
      }
    })
    const report = passReport('first', fixtureCommands, new Set(), invocations)
    expect(calls.every((argv) => argv.includes('--debug'))).toBe(true)
    expect(
      report.commands.find(({ command }) => command === 'thing create')
    ).toEqual({
      command: 'thing create',
      runs: 1,
      status: 'passed',
      test: 'run'
    })
    expect(
      report.commands.find(({ command }) => command === 'thing buy')?.http
    ).toEqual([
      {
        durationMs: 60_001,
        method: 'POST',
        sequence: 1,
        startedAt: '2026-01-01T00:00:00.000Z',
        transportError: `NetworkError [TimeoutError]: ${API_HOST} didn't answer within 60 seconds.`,
        url: `${API_ORIGIN}/v1/things/buy?token=[REDACTED]`
      },
      {
        durationMs: 1861,
        method: 'POST',
        requestId: 'req_retry',
        sequence: 2,
        startedAt: '2026-01-01T00:01:00.000Z',
        status: 200,
        url: `${API_ORIGIN}/v1/things/buy?token=[REDACTED]`
      }
    ])
    expect(failureLines(report)).toEqual([
      '- `thing buy`: ENTITLEMENT_REQUIRED (card_required) was expected; OAUTH_SECRET_NOT_DELIVERED; Photon did not return the secret.',
      `  - #1 \`POST ${API_ORIGIN}/v1/things/buy?token=[REDACTED]\` at 2026-01-01T00:00:00.000Z: NetworkError [TimeoutError]: ${API_HOST} didn't answer within 60 seconds. after 60001 ms`,
      `  - #2 \`POST ${API_ORIGIN}/v1/things/buy?token=[REDACTED]\` at 2026-01-01T00:01:00.000Z: 200 after 1861 ms, request req_retry`
    ])
    const text = JSON.stringify(report)
    expect(text).not.toContain(SERVICE_KEY)
    expect(text).not.toContain(photonKey('cs', 'minted'))
    expect(text).not.toContain('abc123')
    expect(text).not.toContain('idempotency-key')
    expect(text).not.toContain('req_create')
  })

  it('keeps the timings of a command that exited 0 but whose output failed a check', async () => {
    const invocations = await runFixture({
      dryRun: false,
      run: async (argv) => {
        const [, verb] = argv
        if (verb === 'create') {
          return await Promise.resolve(ok({ thing: { id: 'thing_1' } }))
        }
        if (verb === 'list') {
          return await Promise.resolve({
            ...ok({ things: [] }),
            stderr: `${JSON.stringify({ debug: { http: debugTrace([{ durationMs: 25, requestId: 'req_list', status: 200, url: `${API_ORIGIN}/v1/things` }]) } })}\n`
          })
        }
        return await Promise.resolve(ok({ deleted: true }))
      }
    })
    const report = passReport('first', fixtureCommands, new Set(), invocations)
    expect(
      report.commands.find(({ command }) => command === 'thing list')
    ).toMatchObject({
      http: [
        {
          durationMs: 25,
          method: 'POST',
          requestId: 'req_list',
          sequence: 1,
          status: 200,
          url: `${API_ORIGIN}/v1/things`
        }
      ],
      note: 'check failed: the thing is listed',
      status: 'failed'
    })
  })
})

describe('production test report', () => {
  it('lists what failed first and what it kept from running on one line', async () => {
    const invocations = await runScenarios({
      commands: fixtureCommands,
      executor: {
        dryRun: false,
        run: async () =>
          await Promise.resolve(
            refusal({
              code: 'AUTH_SERVICE_KEY_REJECTED',
              requestId: 'req_login'
            })
          )
      },
      namePrefix: 'photon-cli-test-1',
      organizationId: ORGANIZATION,
      pass: 'first',
      scenarios: [thingScenario],
      serviceKey: SERVICE_KEY
    })
    expect(
      failureLines(passReport('first', fixtureCommands, new Set(), invocations))
    ).toEqual([
      '- `thing create`: AUTH_SERVICE_KEY_REJECTED; request req_login',
      '- Not reached, because an earlier step failed: `thing delete`, `thing list`, `thing buy`'
    ])
  })

  it('lists the failing commands with their request IDs in the summary', async () => {
    const invocations = await runFixture(
      fakePhoton(
        refusal({
          code: 'ENTITLEMENT_REQUIRED',
          reason: 'billing_restricted',
          requestId: 'req_other'
        })
      ).executor
    )
    const report: JobReport = {
      files: [],
      finishedAt: '2026-01-01T00:01:00.000Z',
      organizationId: ORGANIZATION,
      passes: [passReport('first', fixtureCommands, new Set(), invocations)],
      schemaVersion: 1,
      startedAt: '2026-01-01T00:00:00.000Z',
      target: 'Linux npm 3.0.0'
    }
    expect(summaryMarkdown([report])).toEqual([
      '# Production test',
      '',
      '| Target | Pass | Result |',
      '| --- | --- | --- |',
      '| Linux npm 3.0.0 | first | 3 passed, 0 expected error, 1 skipped, 1 failed |',
      '',
      '## Failed: Linux npm 3.0.0, first pass',
      '',
      '- `thing buy`: ENTITLEMENT_REQUIRED (card_required) was expected; ENTITLEMENT_REQUIRED (billing_restricted); request req_other',
      ''
    ])
  })
})
