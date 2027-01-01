import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type {
  DeviceAuthorizeOutput,
  DeviceTokenOutput,
  GetAccountOutput,
  ListOrganizationsOutput,
  ListProjectsOutput
} from '#sdk-operations'
import type { DeviceAuthScope } from '../src/auth/types.ts'
import { BUILD_CONFIG } from '../src/build-config.ts'
import { recordWriteFailure } from '../src/core/output.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import {
  COMMAND_EVENT,
  type InstallMethod,
  SENT_PROPERTIES,
  type TelemetryEvent
} from '../src/telemetry/events.ts'
import type { TelemetryOptions } from '../src/telemetry/run.ts'
import {
  postTelemetry,
  type TelemetryDelivery
} from '../src/telemetry/sender.ts'
import { type Declared, unmanagedOrganization } from './golden/support.ts'
import {
  asOrganizationScope,
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  TEST_ORGANIZATION_ID,
  unusedDeviceScope
} from './project-test-support.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ACCOUNT_ID = 'pho_acc_00000000000000000000000001'
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const REQUEST_ID = 'request_telemetry_failure'
const INSTALL_ID = /^[0-9a-f-]{36}$/u
const ABSOLUTE = /^\//u
const timestamp = '2026-07-31T18:00:00.000Z'

const project = {
  agentProfile: {
    avatarUrl: 'https://images.example.test/agent.png',
    firstName: 'Photon',
    lastName: null
  },
  createdAt: timestamp,
  managedBy: null,
  name: 'Alpha Project',
  organizationId: TEST_ORGANIZATION_ID,
  projectId: PROJECT_ID,
  slug: 'alpha-project',
  updatedAt: timestamp
} satisfies Declared<NonNullable<ListProjectsOutput>['projects'][number]>

const account = {
  accountId: ACCOUNT_ID,
  createdAt: timestamp,
  deletedAt: null,
  email: 'ada@example.test',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phoneNumber: null,
  phoneVerifiedAt: null,
  pictureUrl: 'https://images.example.test/ada.png',
  updatedAt: timestamp
} satisfies Declared<GetAccountOutput>

const servers: ReturnType<typeof createServer>[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
  await Promise.all(
    directories
      .splice(0)
      .map(
        async (directory) =>
          await rm(directory, { force: true, recursive: true })
      )
  )
})

/** A configuration directory with no sign-in. */
const signedOutConfig = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), 'photon-telemetry-'))
  directories.push(directory)
  return directory
}

/** A Device Flow the browser approves at once, for ada@example.test. */
const approvingDevice = (): DeviceAuthScope => ({
  authorize: () =>
    Promise.resolve({
      device_code: 'device-code',
      expires_in: 600,
      interval: 5,
      user_code: 'ABCD-EFGH',
      verification_uri: 'https://auth.example.test/device',
      verification_uri_complete:
        'https://auth.example.test/device?user_code=ABCD-EFGH'
    } satisfies Declared<DeviceAuthorizeOutput>),
  token: () =>
    Promise.resolve({
      access_token: 'access-token',
      expires_in: 300,
      refresh_token: 'refresh-token',
      user: {
        email: account.email,
        first_name: account.firstName,
        id: 'user_ada',
        last_name: account.lastName
      }
    } satisfies Declared<DeviceTokenOutput>)
})

const reply = (
  response: ServerResponse,
  status: number,
  body: unknown,
  type = 'application/json'
): void => {
  response.writeHead(status, {
    'content-type': type,
    'x-request-id': REQUEST_ID
  })
  response.end(JSON.stringify(body))
}

/**
 * A local Photon API: the account, which answers 503 while `accountFailing`
 * is set, and one organization and its projects, whose list answers 500
 * while `failing` is set.
 */
const startApi = async () => {
  const api: { accountFailing: boolean; failing: boolean; origin: string } = {
    accountFailing: false,
    failing: false,
    origin: ''
  }
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    request.resume()
    if (pathname === '/v1/account') {
      if (api.accountFailing) {
        reply(
          response,
          503,
          {
            detail: 'The account service did not answer.',
            status: 503,
            title: 'Service Unavailable',
            type: 'about:blank'
          },
          'application/problem+json'
        )
        return
      }
      reply(response, 200, account)
      return
    }
    if (pathname === '/v1/organizations') {
      reply(response, 200, {
        acquisitionQuestionnaireExempt: false,
        organizations: [
          {
            avatarUrl: null,
            createdAt: timestamp,
            name: 'Acme',
            organizationId: TEST_ORGANIZATION_ID,
            updatedAt: timestamp,
            version: '1',
            ...unmanagedOrganization
          }
        ],
        ownedOrganizationIds: [TEST_ORGANIZATION_ID]
      } satisfies Declared<ListOrganizationsOutput>)
      return
    }
    if (pathname === `/v1/organizations/${TEST_ORGANIZATION_ID}/projects`) {
      if (api.failing) {
        reply(
          response,
          500,
          {
            detail: 'The project service did not answer.',
            status: 500,
            title: 'Internal Server Error',
            type: 'about:blank'
          },
          'application/problem+json'
        )
        return
      }
      if (request.method === 'POST') {
        reply(response, 201, project)
        return
      }
      reply(response, 200, {
        projects: [project]
      } satisfies Declared<ListProjectsOutput>)
      return
    }
    reply(response, 404, { code: 'NOT_FOUND' })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  api.origin = `http://127.0.0.1:${port.toString()}`
  return api
}

/** A build's telemetry with a fake sender that keeps each delivery. */
const fakeTelemetry = (overrides: Partial<TelemetryOptions> = {}) => {
  const deliveries: TelemetryDelivery[] = []
  const options: TelemetryOptions = {
    destination: {
      host: 'https://posthog.example.test',
      token: 'project-token'
    },
    installMethod: () => Promise.resolve('npm'),
    roots: [ROOT],
    send: (delivery) => {
      deliveries.push(delivery)
    },
    ...overrides
  }
  return {
    deliveries,
    events: (): TelemetryEvent[] =>
      deliveries.flatMap((delivery) => delivery.events),
    options
  }
}

interface PostedBatch {
  api_key: string
  batch: TelemetryEvent[]
}

/** A local PostHog that keeps the body of each request it receives. */
const startPostHog = async () => {
  const batches: PostedBatch[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk as Uint8Array))
    }
    batches.push(
      JSON.parse(Buffer.concat(chunks).toString('utf8')) as PostedBatch
    )
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"status":"Ok"}')
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return { batches, host: `http://127.0.0.1:${port.toString()}` }
}

/**
 * A build's telemetry whose sender posts each delivery to the PostHog at
 * `host`, as the background sender does, with `posted` to wait for them.
 */
const postingTelemetry = (host: string) => {
  const posts: Promise<void>[] = []
  return {
    options: {
      destination: { host, token: 'project-token' },
      installMethod: () => Promise.resolve('npm'),
      roots: [ROOT],
      send: (delivery) => {
        posts.push(postTelemetry(delivery, { env: {} }))
      }
    } satisfies TelemetryOptions,
    posted: async (): Promise<void> => {
      await Promise.all(posts.splice(0))
    }
  }
}

interface Terminals {
  stderr: boolean
  stdin: boolean
  stdout: boolean
}

interface InvokeOptions {
  configDirectory: string
  /** The Device Flow that `login` runs. */
  device?: DeviceAuthScope
  env?: NodeJS.ProcessEnv
  /** Streams whose write fails, as the entry point records it. */
  failedWrites?: readonly ('stderr' | 'stdout')[]
  organizationScope?: ReturnType<typeof asOrganizationScope>
  origin?: string
  telemetry?: TelemetryOptions
  terminal?: Terminals
}

const NO_TERMINAL: Terminals = { stderr: false, stdin: false, stdout: false }

const invoke = async (args: string[], options: InvokeOptions) => {
  const terminal = options.terminal ?? NO_TERMINAL
  const stdout = collector(terminal.stdout)
  const stderr = collector(terminal.stderr)
  for (const name of options.failedWrites ?? []) {
    recordWriteFailure(
      name === 'stdout' ? stdout : stderr,
      Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    )
  }
  const exitCodes: number[] = []
  await runCli(args, {
    ...(options.origin === undefined ? {} : { baseUrl: options.origin }),
    clock: instantPollClock(),
    configDirectory: options.configDirectory,
    cwd: options.configDirectory,
    deviceScope: options.device ?? unusedDeviceScope(),
    env: options.env ?? {},
    now: () => TEST_NOW,
    ...(options.organizationScope === undefined
      ? {}
      : { organizationScope: options.organizationScope }),
    platform: 'linux',
    setExitCode: (exitCode) => exitCodes.push(exitCode),
    stderr,
    stdin: Object.assign(new PassThrough(), { isTTY: terminal.stdin }),
    stdout,
    ...(options.telemetry === undefined ? {} : { telemetry: options.telemetry })
  })
  return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
}

const signedIn = async (origin?: string): Promise<string> =>
  (await createAuthenticatedConfig('user_ada', origin)).configDirectory

const commandEvent = (events: TelemetryEvent[]): TelemetryEvent => {
  const found = events.find((event) => event.event === COMMAND_EVENT)
  if (found === undefined) {
    throw new Error(`No ${COMMAND_EVENT} event in ${JSON.stringify(events)}`)
  }
  return found
}

const ALLOWED: ReadonlySet<string> = new Set(SENT_PROPERTIES)

/** The error document a `--json` run printed. */
const errorDocument = (stdout: string): Record<string, unknown> =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const listedProjects = () =>
  asOrganizationScope({
    projects: { list: () => Promise.resolve({ projects: [project] }) }
  })

// A project list that throws an error the CLI doesn't recognize, as a bug in
// the CLI would.
const PLANTED_MESSAGE = 'Cannot read the planted value at /srv/ada/secret.txt'
const brokenProjects = () =>
  asOrganizationScope({
    projects: {
      list: () => Promise.reject(new RangeError(PLANTED_MESSAGE))
    }
  })

describe('usage events', () => {
  test.each([
    {
      args: ['projcet', 'list', 'value-4b1e'],
      command: '(unknown)',
      flags: ['json'],
      name: 'a mistyped command',
      values: ['projcet', 'value-4b1e']
    },
    {
      args: [
        'project',
        'create',
        '--slug',
        'launch-secret-7f3a',
        '--name=Launch Secret 7f3a'
      ],
      command: 'project create',
      flags: ['json', 'name', 'slug'],
      name: 'a secret in option values',
      values: ['launch-secret', 'Launch Secret', '7f3a']
    },
    {
      args: ['project', 'list', '--frobnicate', 'value-9c2d'],
      command: 'project list',
      flags: ['(unknown)', 'json'],
      name: 'an unknown flag',
      values: ['frobnicate', 'value-9c2d']
    },
    {
      args: [
        'project',
        'create',
        '--slug',
        'failing-secret-5e6f',
        '--name',
        'Failing Secret 5e6f'
      ],
      command: 'project create',
      failing: true,
      flags: ['json', 'name', 'slug'],
      name: 'a failing command',
      values: ['failing-secret', 'Failing Secret', '5e6f']
    },
    {
      args: [
        'project',
        'list',
        '--org',
        'org-secret-1a2b',
        '--project',
        'project-secret-3c4d'
      ],
      command: 'project list',
      env: {
        PHOTON_ORGANIZATION_ID: 'env-org-secret-5e6f',
        PHOTON_PROJECT_ID: 'env-project-secret-7a8b'
      },
      flags: ['json', 'org', 'project'],
      name: 'organization and project values that are not IDs',
      values: ['org-secret', 'project-secret']
    }
  ])(
    '$name sends only defined names and no value from the line',
    async ({ args, command, env = {}, failing = false, flags, values }) => {
      const api = await startApi()
      const configDirectory = await signedIn(api.origin)
      // whoami reads the account, so the run below is signed in and may
      // send the groups it holds.
      await invoke(['whoami', '--json'], {
        configDirectory,
        origin: api.origin,
        telemetry: fakeTelemetry().options
      })
      api.failing = failing
      const telemetry = fakeTelemetry()
      const result = await invoke([...args, '--json'], {
        configDirectory,
        env,
        origin: api.origin,
        telemetry: telemetry.options
      })

      const events = telemetry.events()
      const event = commandEvent(events)
      expect(event.distinct_id).toBe(ACCOUNT_ID)
      expect(event.properties).toMatchObject({ command, flags })
      expect(event.properties.exit_code).toBe(result.exitCodes.at(-1) ?? 0)
      if (failing) {
        expect(event.properties).toMatchObject({
          error_code: errorDocument(result.stdout).code,
          request_id: REQUEST_ID
        })
      }
      for (const sent of events) {
        expect(
          Object.keys(sent.properties).filter((key) => !ALLOWED.has(key))
        ).toEqual([])
      }
      const serialized = JSON.stringify(telemetry.deliveries)
      for (const value of values) {
        expect(serialized).not.toContain(value)
      }
    }
  )

  test('a failed API call sends the request ID the CLI printed, and a successful one none', async () => {
    const api = await startApi()
    const configDirectory = await signedIn(api.origin)

    api.failing = true
    const failing = fakeTelemetry()
    const failed = await invoke(['project', 'list', '--json'], {
      configDirectory,
      origin: api.origin,
      telemetry: failing.options
    })
    const printed = errorDocument(failed.stdout)
    expect(printed.requestId).toBe(REQUEST_ID)
    expect(commandEvent(failing.events()).properties).toMatchObject({
      command: 'project list',
      error_code: printed.code,
      exit_code: failed.exitCodes.at(-1),
      request_id: REQUEST_ID
    })

    api.failing = false
    const passing = fakeTelemetry()
    const passed = await invoke(['project', 'list', '--json'], {
      configDirectory,
      origin: api.origin,
      telemetry: passing.options
    })
    expect(passed.exitCodes).toEqual([])
    const event = commandEvent(passing.events())
    expect(event.properties).toMatchObject({ exit_code: 0 })
    expect(event.properties).not.toHaveProperty('request_id')
    expect(event.properties).not.toHaveProperty('error_code')
  })

  test('sends the run, the install and the machine, and no groups before sign-in', async () => {
    const telemetry = fakeTelemetry({
      installMethod: () => Promise.resolve('pnpm')
    })
    await invoke(['project', 'list', '--json', '--project', PROJECT_ID], {
      configDirectory: await signedIn(),
      env: { AI_AGENT: 'claude-code', CI: 'true' },
      organizationScope: listedProjects(),
      telemetry: telemetry.options
    })

    expect(telemetry.deliveries).toHaveLength(1)
    expect(telemetry.deliveries[0]?.destination).toEqual(
      telemetry.options.destination
    )
    const event = commandEvent(telemetry.events())
    expect(event).toMatchObject({
      distinct_id: expect.stringMatching(INSTALL_ID),
      event: 'cli_command_executed',
      timestamp: new Date(TEST_NOW).toISOString(),
      uuid: expect.stringMatching(INSTALL_ID)
    })
    expect(event.properties).toEqual({
      $geoip_disable: true,
      $process_person_profile: false,
      agent: 'claude-code',
      app: 'cli',
      arch: process.arch,
      ci: true,
      cli_version: expect.any(String),
      command: 'project list',
      deployment_environment: BUILD_CONFIG.environment,
      duration_ms: expect.any(Number),
      exit_code: 0,
      flags: ['json', 'project'],
      install_method: 'pnpm',
      os: process.platform,
      runtime: 'node',
      runtime_version: process.versions.node,
      stdout_is_terminal: false
    })
  })
})

describe('identity', () => {
  test('a signed-in run posts the account ID, one $identify per install, and the groups it holds', async () => {
    const api = await startApi()
    const posthog = await startPostHog()
    const configDirectory = await signedIn(api.origin)
    const telemetry = postingTelemetry(posthog.host)
    const run = async (args: string[]) => {
      await invoke(args, {
        configDirectory,
        origin: api.origin,
        telemetry: telemetry.options
      })
      await telemetry.posted()
      return posthog.batches.splice(0)
    }

    const before = await run(['project', 'list', '--json'])
    expect(before).toEqual([
      {
        api_key: 'project-token',
        batch: [
          expect.objectContaining({
            distinct_id: expect.stringMatching(INSTALL_ID),
            event: COMMAND_EVENT,
            properties: expect.objectContaining({
              $process_person_profile: false
            })
          })
        ]
      }
    ])
    const installId = before[0]?.batch[0]?.distinct_id
    expect(before[0]?.batch[0]?.properties).not.toHaveProperty('$groups')

    // whoami reads the account, so the CLI holds its ID from then on.
    const verified = await run(['whoami', '--json'])
    expect(verified).toEqual([
      {
        api_key: 'project-token',
        batch: [
          expect.objectContaining({
            distinct_id: ACCOUNT_ID,
            event: '$identify',
            properties: { $anon_distinct_id: installId, $geoip_disable: true }
          }),
          expect.objectContaining({
            distinct_id: ACCOUNT_ID,
            event: COMMAND_EVENT
          })
        ]
      }
    ])
    expect(verified[0]?.batch[1]?.properties).not.toHaveProperty(
      '$process_person_profile'
    )

    const after = await run(['project', 'list', '--json'])
    expect(after).toEqual([
      {
        api_key: 'project-token',
        batch: [
          expect.objectContaining({
            distinct_id: ACCOUNT_ID,
            event: COMMAND_EVENT,
            properties: expect.objectContaining({
              $groups: { organization: TEST_ORGANIZATION_ID }
            })
          })
        ]
      }
    ])
    const linked = await run([
      'project',
      'list',
      '--json',
      '--project',
      PROJECT_ID
    ])
    expect(linked[0]?.batch[0]?.properties).toMatchObject({
      $groups: { organization: TEST_ORGANIZATION_ID, project: PROJECT_ID }
    })
    const serialized = JSON.stringify([verified, after])
    expect(serialized).not.toContain('ada@example.test')
    expect(serialized).not.toContain('Ada')
    expect(serialized).not.toContain('Lovelace')
  })

  test('a device sign-in reads the account, so the next command carries its ID and groups with no whoami in between', async () => {
    const api = await startApi()
    const posthog = await startPostHog()
    const configDirectory = await signedOutConfig()
    const telemetry = postingTelemetry(posthog.host)
    const run = async (args: string[]) => {
      const result = await invoke(args, {
        configDirectory,
        device: approvingDevice(),
        origin: api.origin,
        telemetry: telemetry.options
      })
      await telemetry.posted()
      return {
        events: posthog.batches.splice(0).flatMap(({ batch }) => batch),
        result
      }
    }

    const login = await run([
      'login',
      '--insecure-storage',
      '--no-browser',
      '--json'
    ])
    expect(login.result.exitCodes).toEqual([])
    expect(login.events).toEqual([
      expect.objectContaining({
        distinct_id: ACCOUNT_ID,
        event: '$identify',
        properties: {
          $anon_distinct_id: expect.stringMatching(INSTALL_ID),
          $geoip_disable: true
        }
      }),
      expect.objectContaining({
        distinct_id: ACCOUNT_ID,
        event: COMMAND_EVENT,
        properties: expect.objectContaining({ command: 'login', exit_code: 0 })
      })
    ])

    const next = await run(['project', 'list', '--json'])
    expect(next.result.exitCodes).toEqual([])
    expect(next.events).toEqual([
      expect.objectContaining({
        distinct_id: ACCOUNT_ID,
        event: COMMAND_EVENT,
        properties: expect.objectContaining({
          $groups: { organization: TEST_ORGANIZATION_ID },
          command: 'project list'
        })
      })
    ])
    expect(JSON.stringify([login.events, next.events])).not.toContain(
      account.email
    )
  })

  test('a sign-in whose account read fails succeeds with the same output, and the next account read identifies it', async () => {
    const api = await startApi()
    const signIn = async (args: string[]) => {
      const configDirectory = await signedOutConfig()
      const telemetry = fakeTelemetry()
      const result = await invoke(
        ['login', '--insecure-storage', '--no-browser', ...args],
        {
          configDirectory,
          device: approvingDevice(),
          origin: api.origin,
          telemetry: telemetry.options
        }
      )
      return {
        configDirectory,
        output: {
          ...result,
          stderr: result.stderr.replaceAll(configDirectory, '<config>')
        },
        telemetry
      }
    }

    const failedRead = async (args: string[]) => {
      api.accountFailing = false
      const read = await signIn(args)
      api.accountFailing = true
      const failed = await signIn(args)
      expect(failed.output).toEqual(read.output)
      return failed
    }
    await failedRead([])
    const failed = await failedRead(['--json'])
    expect(failed.output.exitCodes).toEqual([])
    expect(JSON.parse(failed.output.stdout)).toMatchObject({
      alreadyAuthenticated: false,
      email: account.email
    })
    expect(commandEvent(failed.telemetry.events()).distinct_id).toMatch(
      INSTALL_ID
    )

    api.accountFailing = false
    const run = async (args: string[]): Promise<TelemetryEvent[]> => {
      await invoke(args, {
        configDirectory: failed.configDirectory,
        origin: api.origin,
        telemetry: failed.telemetry.options
      })
      return failed.telemetry.deliveries
        .splice(0)
        .flatMap(({ events }) => events)
    }
    failed.telemetry.deliveries.splice(0)
    const unidentified = commandEvent(await run(['project', 'list', '--json']))
    expect(unidentified.distinct_id).toMatch(INSTALL_ID)
    expect(unidentified.properties).not.toHaveProperty('$groups')

    const verified = await run(['whoami', '--json'])
    expect(verified.map(({ event }) => event)).toEqual([
      '$identify',
      COMMAND_EVENT
    ])
    expect(commandEvent(verified).distinct_id).toBe(ACCOUNT_ID)
  })

  test('a run with an API key in the environment sends the install ID', async () => {
    const telemetry = fakeTelemetry()
    await invoke(['project', 'list', '--json'], {
      configDirectory: await signedIn(),
      env: { [BUILD_CONFIG.apiTokenVariable]: 'unchecked-key-value' },
      organizationScope: listedProjects(),
      telemetry: telemetry.options
    })
    const event = commandEvent(telemetry.events())
    expect(event.distinct_id).toMatch(INSTALL_ID)
    expect(event.properties).toMatchObject({ $process_person_profile: false })
    expect(event.properties).not.toHaveProperty('$groups')
    expect(JSON.stringify(telemetry.deliveries)).not.toContain(
      'unchecked-key-value'
    )
  })

  test('signing out starts a new install ID, so later events are not linked to the account', async () => {
    const api = await startApi()
    const configDirectory = await signedIn(api.origin)
    const telemetry = fakeTelemetry()
    const run = async (args: string[]): Promise<TelemetryEvent[]> => {
      await invoke(args, {
        configDirectory,
        origin: api.origin,
        telemetry: telemetry.options
      })
      return telemetry.deliveries.splice(0).flatMap(({ events }) => events)
    }

    const identify = (await run(['whoami', '--json'])).find(
      ({ event }) => event === '$identify'
    )
    expect(identify).toMatchObject({
      distinct_id: ACCOUNT_ID,
      event: '$identify'
    })
    const identified = identify?.properties.$anon_distinct_id
    expect(identified).toMatch(INSTALL_ID)

    const signedOut = commandEvent(await run(['logout', '--json']))
    expect(signedOut.distinct_id).toMatch(INSTALL_ID)
    expect(signedOut.distinct_id).not.toBe(identified)
    expect(signedOut.properties).toMatchObject({
      $process_person_profile: false
    })
    const later = commandEvent(await run(['telemetry', 'status', '--json']))
    expect(later.distinct_id).toBe(signedOut.distinct_id)
  })
})

describe('failed writes', () => {
  test('a failed write to stdout fails a run that had not failed: exit code 1 and OUTPUT_WRITE_FAILED', async () => {
    const telemetry = fakeTelemetry()
    await invoke(['telemetry', 'status', '--json'], {
      configDirectory: await signedIn(),
      failedWrites: ['stdout'],
      telemetry: telemetry.options
    })

    expect(commandEvent(telemetry.events()).properties).toMatchObject({
      error_code: 'OUTPUT_WRITE_FAILED',
      exit_code: 1
    })
  })

  test('a failed write to stderr alone gives exit code 1 and no error code, as the CLI names none', async () => {
    const telemetry = fakeTelemetry()
    await invoke(['telemetry', 'status', '--json'], {
      configDirectory: await signedIn(),
      failedWrites: ['stderr'],
      telemetry: telemetry.options
    })

    const { properties } = commandEvent(telemetry.events())
    expect(properties.exit_code).toBe(1)
    expect(properties).not.toHaveProperty('error_code')
  })

  test('a run that had already failed keeps its own exit and error codes', async () => {
    const telemetry = fakeTelemetry()
    const result = await invoke(
      ['project', 'list', '--no-such-flag', '--json'],
      {
        configDirectory: await signedIn(),
        failedWrites: ['stdout'],
        telemetry: telemetry.options
      }
    )

    expect(result.exitCodes).toEqual([2])
    expect(commandEvent(telemetry.events()).properties).toMatchObject({
      error_code: 'ARGUMENT_VALIDATION',
      exit_code: 2
    })
  })
})

describe('internal errors', () => {
  test('an error the CLI does not recognize sends one $exception with its own frames, no local path and no message', async () => {
    const telemetry = fakeTelemetry()
    const result = await invoke(['project', 'list', '--json'], {
      configDirectory: await signedIn(),
      organizationScope: brokenProjects(),
      telemetry: telemetry.options
    })
    expect(errorDocument(result.stdout)).toMatchObject({
      code: 'UNEXPECTED_ERROR'
    })

    const exceptions = telemetry
      .events()
      .filter(({ event }) => event === '$exception')
    expect(exceptions).toHaveLength(1)
    expect(exceptions[0]?.properties).toMatchObject({
      command: 'project list',
      error_code: 'UNEXPECTED_ERROR',
      exit_code: result.exitCodes.at(-1)
    })
    const entry = (
      (exceptions[0]?.properties.$exception_list ?? []) as {
        stacktrace: { frames: { filename: string; in_app: boolean }[] }
      }[]
    ).at(0)
    expect(entry).toMatchObject({
      mechanism: { handled: false, synthetic: false, type: 'generic' },
      stacktrace: { type: 'raw' },
      type: 'RangeError',
      value: ''
    })
    const frames = entry?.stacktrace.frames ?? []
    expect(frames).toContainEqual(
      expect.objectContaining({
        filename: 'test/telemetry-cli.test.ts',
        in_app: true
      })
    )
    expect(frames).toContainEqual(
      expect.objectContaining({
        filename: 'src/project/service.ts',
        in_app: true
      })
    )
    for (const frame of frames) {
      expect(frame.filename).not.toMatch(ABSOLUTE)
    }
    const serialized = JSON.stringify(telemetry.deliveries)
    expect(serialized).not.toContain(ROOT)
    expect(serialized).not.toContain('planted value')
    expect(serialized).not.toContain('/srv/ada')
  })

  test('a CliError sends no $exception', async () => {
    const api = await startApi()
    api.failing = true
    const telemetry = fakeTelemetry()
    await invoke(['project', 'list', '--json'], {
      configDirectory: await signedIn(api.origin),
      origin: api.origin,
      telemetry: telemetry.options
    })
    expect(telemetry.events().map(({ event }) => event)).toEqual([
      COMMAND_EVENT
    ])
  })
})

describe('switches', () => {
  test.each([
    { decidedBy: 'DO_NOT_TRACK', env: { DO_NOT_TRACK: '1' } },
    { decidedBy: 'PHOTON_NO_TELEMETRY', env: { PHOTON_NO_TELEMETRY: '1' } },
    { decidedBy: 'PHOTON_TELEMETRY', env: { PHOTON_TELEMETRY: 'false' } }
  ])(
    '$decidedBy stops every event, errors included, and status names it',
    async ({ decidedBy, env }) => {
      const telemetry = fakeTelemetry()
      const configDirectory = await signedIn()
      const failed = await invoke(['project', 'list', '--json'], {
        configDirectory,
        env,
        organizationScope: brokenProjects(),
        telemetry: telemetry.options
      })
      expect(errorDocument(failed.stdout)).toMatchObject({
        code: 'UNEXPECTED_ERROR'
      })

      const status = await invoke(['telemetry', 'status', '--json'], {
        configDirectory,
        env,
        telemetry: telemetry.options
      })
      expect(JSON.parse(status.stdout)).toEqual({ decidedBy, state: 'off' })
      expect(telemetry.deliveries).toEqual([])
    }
  )

  test('telemetry disable stops every event until telemetry enable', async () => {
    const telemetry = fakeTelemetry()
    const options = {
      configDirectory: await signedIn(),
      organizationScope: brokenProjects(),
      telemetry: telemetry.options
    }

    const disabled = await invoke(['telemetry', 'disable', '--json'], options)
    expect(JSON.parse(disabled.stdout)).toEqual({
      decidedBy: 'setting',
      state: 'off'
    })
    await invoke(['project', 'list', '--json'], options)
    const status = await invoke(['telemetry', 'status', '--json'], options)
    expect(JSON.parse(status.stdout)).toEqual({
      decidedBy: 'setting',
      state: 'off'
    })
    expect(telemetry.deliveries).toEqual([])

    const enabled = await invoke(['telemetry', 'enable', '--json'], options)
    expect(JSON.parse(enabled.stdout)).toEqual({
      decidedBy: 'setting',
      state: 'on'
    })
    await invoke(['project', 'list', '--json'], options)
    expect(
      telemetry
        .events()
        .map(({ event, properties }) => [event, properties.command])
    ).toEqual([
      [COMMAND_EVENT, 'telemetry enable'],
      [COMMAND_EVENT, 'project list'],
      ['$exception', 'project list']
    ])
  })

  test('a telemetry disable saved while a run finishes is not undone by that run', async () => {
    const configDirectory = await signedIn()
    let finishing: () => void = () => undefined
    const reading = new Promise<void>((resolve) => {
      finishing = resolve
    })
    let release: () => void = () => undefined
    const held = new Promise<InstallMethod>((resolve) => {
      release = () => resolve('npm')
    })
    // The run has read its settings by the time it asks for the install
    // method, and saves after it has the answer.
    const running = invoke(['project', 'list', '--json'], {
      configDirectory,
      organizationScope: listedProjects(),
      telemetry: fakeTelemetry({
        installMethod: () => {
          finishing()
          return held
        }
      }).options
    })
    await reading
    const telemetry = fakeTelemetry()
    await invoke(['telemetry', 'disable', '--json'], {
      configDirectory,
      telemetry: telemetry.options
    })
    release()
    await running

    const status = await invoke(['telemetry', 'status', '--json'], {
      configDirectory,
      telemetry: telemetry.options
    })
    expect(JSON.parse(status.stdout)).toEqual({
      decidedBy: 'setting',
      state: 'off'
    })
    await invoke(['project', 'list', '--json'], {
      configDirectory,
      organizationScope: listedProjects(),
      telemetry: telemetry.options
    })
    expect(telemetry.deliveries).toEqual([])
  })

  test('a run keeps what another run saved to the install record while it finished', async () => {
    const configDirectory = await signedIn()
    const path = join(configDirectory, 'telemetry-install.json')
    const noticeShownAt = '2026-07-31T18:00:00.000Z'
    let finishing: () => void = () => undefined
    const reading = new Promise<void>((resolve) => {
      finishing = resolve
    })
    let release: () => void = () => undefined
    const held = new Promise<InstallMethod>((resolve) => {
      release = () => resolve('npm')
    })
    const running = invoke(['project', 'list', '--json'], {
      configDirectory,
      organizationScope: listedProjects(),
      telemetry: fakeTelemetry({
        installMethod: () => {
          finishing()
          return held
        }
      }).options
    })
    await reading
    // Another run shows the notice and saves that it did.
    await writeFile(path, JSON.stringify({ noticeShownAt }))
    release()
    await running

    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      installId: expect.stringMatching(INSTALL_ID),
      noticeShownAt
    })
  })

  test('an environment switch outranks telemetry enable', async () => {
    const telemetry = fakeTelemetry()
    const configDirectory = await signedIn()
    await invoke(['telemetry', 'enable'], {
      configDirectory,
      telemetry: telemetry.options
    })
    const status = await invoke(['telemetry', 'status'], {
      configDirectory,
      env: { DO_NOT_TRACK: '1' },
      telemetry: telemetry.options
    })
    expect(status.stdout).toBe(
      [
        'Telemetry: off',
        'Decided by: DO_NOT_TRACK is set',
        'What is sent: https://photon.codes/docs/cli/telemetry',
        ''
      ].join('\n')
    )
  })

  test('a telemetry disable that cannot save its setting fails and sends nothing', async () => {
    // A settings folder that is a file: the setting reads as unset, and
    // can't be saved.
    const configDirectory = join(await signedIn(), 'not-a-folder')
    await writeFile(configDirectory, '')
    const telemetry = fakeTelemetry()

    const disabled = await invoke(['telemetry', 'disable', '--json'], {
      configDirectory,
      telemetry: telemetry.options
    })
    expect(disabled.exitCodes).toEqual([1])
    const error = errorDocument(disabled.stdout)
    expect(error).toMatchObject({ code: 'TELEMETRY_SETTING_NOT_SAVED' })
    expect(JSON.stringify(error)).toContain('DO_NOT_TRACK=1')
    expect(telemetry.deliveries).toEqual([])

    const enabled = await invoke(['telemetry', 'enable', '--json'], {
      configDirectory,
      telemetry: telemetry.options
    })
    expect(errorDocument(enabled.stdout)).toMatchObject({
      code: 'TELEMETRY_SETTING_NOT_SAVED'
    })
    expect(
      telemetry
        .events()
        .map(({ event, properties }) => [
          event,
          properties.command,
          properties.error_code
        ])
    ).toEqual([
      [COMMAND_EVENT, 'telemetry enable', 'TELEMETRY_SETTING_NOT_SAVED']
    ])
  })

  test('status says how to repair a settings file it cannot read', async () => {
    const configDirectory = await signedIn()
    await writeFile(join(configDirectory, 'telemetry.json'), '{"enabled":')
    const status = await invoke(['telemetry', 'status'], {
      configDirectory,
      telemetry: fakeTelemetry().options
    })
    expect(status.stdout).toBe(
      [
        'Telemetry: off',
        `Decided by: the saved setting can't be read; run ${CLI_NAME} telemetry enable or disable to save it again`,
        'What is sent: https://photon.codes/docs/cli/telemetry',
        ''
      ].join('\n')
    )
  })

  test('status names the default, the build and log mode', async () => {
    const configDirectory = await signedIn()
    const on = await invoke(['telemetry', 'status'], {
      configDirectory,
      telemetry: fakeTelemetry().options
    })
    expect(on.stdout).toBe(
      [
        'Telemetry: on',
        'Decided by: it is on unless you turn it off',
        `To turn it off, run ${CLI_NAME} telemetry disable or set DO_NOT_TRACK=1.`,
        'What is sent: https://photon.codes/docs/cli/telemetry',
        ''
      ].join('\n')
    )
    const build = await invoke(['telemetry', 'status', '--json'], {
      configDirectory,
      telemetry: fakeTelemetry({ destination: undefined }).options
    })
    expect(JSON.parse(build.stdout)).toEqual({
      decidedBy: 'build',
      state: 'off'
    })
    const log = await invoke(['telemetry', 'status', '--json'], {
      configDirectory,
      env: { PHOTON_TELEMETRY: 'log' },
      telemetry: fakeTelemetry().options
    })
    expect(JSON.parse(log.stdout)).toEqual({
      decidedBy: 'PHOTON_TELEMETRY',
      state: 'log'
    })
    const off = await invoke(['telemetry', 'status'], {
      configDirectory,
      env: { PHOTON_TELEMETRY: '0' },
      telemetry: fakeTelemetry().options
    })
    expect(off.stdout).toBe(
      [
        'Telemetry: off',
        'Decided by: PHOTON_TELEMETRY turns it off',
        'What is sent: https://photon.codes/docs/cli/telemetry',
        ''
      ].join('\n')
    )
  })
})

describe('log mode', () => {
  test.each([
    { build: 'with a destination', destination: true },
    { build: 'without a destination', destination: false }
  ])(
    'PHOTON_TELEMETRY=log prints each event on stderr and sends nothing, $build',
    async ({ destination }) => {
      const api = await startApi()
      const configDirectory = await signedIn(api.origin)
      const telemetry = fakeTelemetry(
        destination ? {} : { destination: undefined }
      )
      const quiet = await invoke(['project', 'list', '--json'], {
        configDirectory,
        origin: api.origin
      })
      const logged = await invoke(['project', 'list', '--json'], {
        configDirectory,
        env: { PHOTON_TELEMETRY: 'log' },
        origin: api.origin,
        telemetry: telemetry.options
      })

      expect(telemetry.deliveries).toEqual([])
      expect(logged.stdout).toBe(quiet.stdout)
      const events = logged.stderr
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as TelemetryEvent)
      expect(events.map(({ event }) => event)).toEqual([COMMAND_EVENT])
      expect(events[0]?.properties).toMatchObject({
        command: 'project list',
        flags: ['json']
      })
    }
  )

  test('a stderr whose write returns a rejected promise changes nothing', async () => {
    const configDirectory = await signedIn()
    const quiet = await invoke(['project', 'list', '--json'], {
      configDirectory,
      organizationScope: listedProjects()
    })
    const stdout = collector()
    const exitCodes: number[] = []
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      await runCli(['project', 'list', '--json'], {
        configDirectory,
        cwd: configDirectory,
        deviceScope: unusedDeviceScope(),
        env: { PHOTON_TELEMETRY: 'log' },
        now: () => TEST_NOW,
        organizationScope: listedProjects(),
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr: {
          isTTY: false,
          write: () => Promise.reject(new Error('stderr is closed'))
        },
        stdin: Object.assign(new PassThrough(), { isTTY: false }),
        stdout,
        telemetry: fakeTelemetry().options
      })
      await new Promise((resolve) => {
        setTimeout(resolve, 10)
      })
    } finally {
      process.off('unhandledRejection', unhandled)
    }
    expect(unhandled).not.toHaveBeenCalled()
    expect(stdout.value()).toBe(quiet.stdout)
    expect(exitCodes).toEqual(quiet.exitCodes)
  })
})

describe('the command itself', () => {
  test.each([
    [['project', 'list']],
    [['project', 'list', '--json']],
    [['project', 'create', '--slug', 'alpha-project', '--name', 'Alpha']],
    [['whoami', '--json']],
    [['projcet', 'list']],
    [['project', 'list', '--frobnicate']]
  ])(
    '%j writes the same output and exit code with telemetry on and off',
    async (args) => {
      const api = await startApi()
      const configDirectory = await signedIn(api.origin)
      const run = async (env: NodeJS.ProcessEnv) => {
        const telemetry = fakeTelemetry()
        const result = await invoke(args, {
          configDirectory,
          env,
          origin: api.origin,
          telemetry: telemetry.options
        })
        return { ...result, sent: telemetry.deliveries.length }
      }
      const on = await run({})
      const off = await run({ DO_NOT_TRACK: '1' })
      expect(on.sent).toBe(1)
      expect(off.sent).toBe(0)
      expect(on.stdout).toBe(off.stdout)
      expect(on.stderr).toBe(off.stderr)
      expect(on.exitCodes).toEqual(off.exitCodes)
    }
  )

  test('a sender that fails changes nothing', async () => {
    const api = await startApi()
    const configDirectory = await signedIn(api.origin)
    const quiet = await invoke(['project', 'list', '--json'], {
      configDirectory,
      origin: api.origin
    })
    const result = await invoke(['project', 'list', '--json'], {
      configDirectory,
      origin: api.origin,
      telemetry: fakeTelemetry({
        installMethod: () => Promise.reject(new Error('no state file')),
        send: () => {
          throw new Error('spawn failed')
        }
      }).options
    })
    expect(result).toEqual(quiet)
  })
})

describe('the notice', () => {
  const allTerminals: Terminals = { stderr: true, stdin: true, stdout: true }
  const noticeStart = `${CLI_NAME} sends usage data to Photon`

  test('appears once, on stderr, the first time a person runs a command at a terminal', async () => {
    const telemetry = fakeTelemetry()
    const options = {
      configDirectory: await signedIn(),
      organizationScope: listedProjects(),
      telemetry: telemetry.options,
      terminal: allTerminals
    }
    const first = await invoke(['project', 'list', '--no-color'], options)
    expect(first.stderr).toBe(
      [
        `${CLI_NAME} sends usage data to Photon: the commands and option names you run (never their values), errors, and your account, organization and project IDs when you are signed in.`,
        'What is sent: https://photon.codes/docs/cli/telemetry',
        `To turn it off, run ${CLI_NAME} telemetry disable or set DO_NOT_TRACK=1.`,
        '',
        ''
      ].join('\n')
    )

    const second = await invoke(['project', 'list', '--no-color'], options)
    expect(second.stderr).toBe('')
    expect(second.stdout).toBe(first.stdout)
    expect(telemetry.deliveries).toHaveLength(2)
  })

  test.each([
    { args: ['--json'], case: '--json', env: {}, terminal: allTerminals },
    { args: [], case: 'CI', env: { CI: 'true' }, terminal: allTerminals },
    {
      args: [],
      case: 'standard input not a terminal',
      env: {},
      terminal: { ...allTerminals, stdin: false }
    },
    {
      args: [],
      case: 'standard output not a terminal',
      env: {},
      terminal: { ...allTerminals, stdout: false }
    },
    {
      args: [],
      case: 'standard error not a terminal',
      env: {},
      terminal: { ...allTerminals, stderr: false }
    },
    {
      args: [],
      case: 'telemetry off',
      env: { DO_NOT_TRACK: '1' },
      terminal: allTerminals
    }
  ])(
    'never appears with $case, and still shows later at a terminal',
    async ({ args, env, terminal }) => {
      const options = {
        configDirectory: await signedIn(),
        organizationScope: listedProjects(),
        telemetry: fakeTelemetry().options
      }
      const quiet = await invoke(['project', 'list', '--no-color', ...args], {
        ...options,
        env,
        terminal
      })
      expect(`${quiet.stdout}${quiet.stderr}`).not.toContain(noticeStart)

      const later = await invoke(['project', 'list', '--no-color'], {
        ...options,
        terminal: allTerminals
      })
      expect(later.stderr).toContain(noticeStart)
    }
  )

  test('the telemetry commands never print it', async () => {
    const telemetry = fakeTelemetry()
    const disabled = await invoke(['telemetry', 'disable'], {
      configDirectory: await signedIn(),
      telemetry: telemetry.options,
      terminal: allTerminals
    })
    expect(disabled.stderr).toBe('')
    expect(telemetry.deliveries).toEqual([])
  })
})
