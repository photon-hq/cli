import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { transform } from 'esbuild'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { runCli } from '../src/main.ts'
import { CLI_VERSION } from '../src/meta.ts'
import { buildTelemetry } from '../src/telemetry/build.ts'
import { COMMAND_EVENT, type TelemetryEvent } from '../src/telemetry/events.ts'
import type { TelemetryOptions } from '../src/telemetry/run.ts'
import {
  postTelemetry,
  runTelemetrySend,
  senderEnvironment,
  senderNodeFlags,
  sendInBackground,
  TELEMETRY_PAYLOAD_VARIABLE,
  TELEMETRY_SEND_ARGUMENT,
  type TelemetryDelivery
} from '../src/telemetry/sender.ts'
import {
  telemetryStatus,
  updateTelemetryInstall,
  withInstallId,
  withInstallIdentity,
  writeTelemetrySettings
} from '../src/telemetry/settings.ts'
import {
  exceptionEntry,
  exceptionFrames,
  mapFrames
} from '../src/telemetry/stack.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
// The background sender's start-up runs the CLI from source.
const SENDER_TIMEOUT_MS = 30_000
const INSTALL_ID = /^[0-9a-f-]{36}$/u
const TRAILING_SEPARATOR = /[\\/]$/u

interface Received {
  body: unknown
  headers: IncomingMessage['headers']
  method: string | undefined
  url: string | undefined
}

const servers: ReturnType<typeof createServer>[] = []
const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all([
    ...servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        })
    ),
    ...directories
      .splice(0)
      .map(
        async (directory) =>
          await rm(directory, { force: true, recursive: true })
      )
  ])
})

/** A local PostHog that keeps each request it receives. */
const startPostHog = async () => {
  const received: Received[] = []
  let notify: () => void = () => undefined
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk as Uint8Array))
    }
    received.push({
      body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
      headers: request.headers,
      method: request.method,
      url: request.url
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"status":"Ok"}')
    notify()
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  return {
    host: `http://127.0.0.1:${port.toString()}`,
    received,
    request: async (): Promise<Received> => {
      if (received[0] === undefined) {
        await new Promise<void>((resolve) => {
          notify = resolve
        })
      }
      return received[0] as Received
    }
  }
}

const event = (overrides: Partial<TelemetryEvent> = {}): TelemetryEvent => ({
  distinct_id: 'pho_acc_00000000000000000000000001',
  event: COMMAND_EVENT,
  properties: { app: 'cli', command: 'project list', exit_code: 0 },
  timestamp: '2026-07-31T18:00:00.000Z',
  uuid: '00000000-0000-4000-8000-000000000001',
  ...overrides
})

describe('the sender', () => {
  test('posts the events in one batch with the project token and the CLI User-Agent', async () => {
    const posthog = await startPostHog()
    const events = [event()]
    await postTelemetry(
      { destination: { host: posthog.host, token: 'project-token' }, events },
      { env: {} }
    )
    expect(posthog.received).toEqual([
      {
        body: { api_key: 'project-token', batch: events },
        headers: expect.objectContaining({
          'content-type': 'application/json',
          'user-agent': expect.stringContaining(`photon-cli/${CLI_VERSION}`)
        }),
        method: 'POST',
        url: '/batch/'
      }
    ])
  })

  test('a host that refuses the connection is not an error', async () => {
    await expect(
      postTelemetry(
        {
          destination: { host: 'http://127.0.0.1:9', token: 'project-token' },
          events: [event()]
        },
        { env: {} }
      )
    ).resolves.toBeUndefined()
  })

  test('the sender keeps the command Node flags but not the debugger ones', () => {
    expect(
      senderNodeFlags([
        '--inspect-brk=0',
        '--import',
        'tsx',
        '--inspect',
        '--inspect-port',
        '9230',
        '--debug-port=9231',
        '--inspect-wait',
        '--conditions=photon',
        '--enable-source-maps'
      ])
    ).toEqual([
      '--import',
      'tsx',
      '--conditions=photon',
      '--enable-source-maps'
    ])
  })

  test('the sender leaves the debugger flags out of NODE_OPTIONS too', () => {
    expect(
      senderEnvironment({
        LANG: 'C',
        NODE_OPTIONS:
          ' --inspect-brk --max-old-space-size=4096 --inspect-port 9230'
      })
    ).toEqual({ LANG: 'C', NODE_OPTIONS: '--max-old-space-size=4096' })

    expect(
      senderEnvironment({
        NODE_OPTIONS: '--inspect=0 --require "./a  b.js" --title="a \\" b"'
      })
    ).toEqual({ NODE_OPTIONS: '--require "./a  b.js" --title="a \\" b"' })

    const env = { NODE_OPTIONS: '--require "./a  b.js"' }
    expect(senderEnvironment(env)).toBe(env)
    expect(senderEnvironment({})).toEqual({})
  })

  test('the background sender ignores a missing or malformed delivery', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    await runTelemetrySend({})
    await runTelemetrySend({ [TELEMETRY_PAYLOAD_VARIABLE]: '{not json' })
    await runTelemetrySend({
      [TELEMETRY_PAYLOAD_VARIABLE]: JSON.stringify({ events: [] })
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  test(
    'a detached copy of the CLI posts the delivery after the command returned',
    async () => {
      const posthog = await startPostHog()
      const delivery: TelemetryDelivery = {
        destination: { host: posthog.host, token: 'project-token' },
        events: [event()]
      }
      sendInBackground(delivery, {
        command: {
          args: [
            '--import',
            'tsx',
            join(ROOT, 'src', 'bin.ts'),
            TELEMETRY_SEND_ARGUMENT
          ],
          file: process.execPath
        },
        env: { ...process.env, DO_NOT_TRACK: '1' }
      })
      expect(posthog.received).toEqual([])
      const request = await posthog.request()
      expect(request).toMatchObject({
        body: { api_key: 'project-token', batch: delivery.events },
        url: '/batch/'
      })
    },
    SENDER_TIMEOUT_MS
  )
})

describe('stack frames', () => {
  const stackOf = (lines: string[]): Error =>
    Object.assign(new Error('a message with /srv/ada/notes.txt'), {
      stack: ['Error: a message with /srv/ada/notes.txt', ...lines].join('\n')
    })

  test('keep the CLI own frames and Node frames, relative, oldest first', () => {
    const frames = exceptionFrames(
      stackOf([
        '    at run (/opt/photon/lib/node_modules/@photon-ai/cli/dist/cli.js:10:5)',
        '    at async Promise.all (index 0)',
        '    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)',
        '    at load (/srv/ada/project/plugin.js:1:1)',
        '    at file:///opt/photon/lib/node_modules/@photon-ai/cli/node_modules/zod/index.js:20:7',
        '    at Object.<anonymous> (/$bunfs/root/src/main.ts:3:4)',
        '    at C:\\Program Files\\photon\\dist\\cli.js:7:8'
      ]),
      [
        '/opt/photon/lib/node_modules/@photon-ai/cli/',
        'C:\\Program Files\\photon'
      ]
    )
    expect(frames).toEqual([
      expect.objectContaining({ filename: 'dist/cli.js', lineno: 7 }),
      {
        colno: 4,
        filename: 'src/main.ts',
        function: 'Object.<anonymous>',
        in_app: true,
        lineno: 3,
        platform: 'node:javascript'
      },
      expect.objectContaining({
        filename: 'node_modules/zod/index.js',
        function: '<anonymous>',
        in_app: false
      }),
      expect.objectContaining({
        filename: 'node:internal/process/task_queues',
        in_app: false
      }),
      {
        colno: 5,
        filename: 'dist/cli.js',
        function: 'run',
        in_app: true,
        lineno: 10,
        platform: 'node:javascript'
      }
    ])
  })

  test('keep at most 50 frames', () => {
    const lines = Array.from(
      { length: 60 },
      (_, index) =>
        `    at f${index.toString()} (/opt/photon/dist/cli.js:${(index + 1).toString()}:1)`
    )
    const frames = exceptionFrames(stackOf(lines), ['/opt/photon'])
    expect(frames).toHaveLength(50)
    expect(frames.at(-1)?.function).toBe('f0')
  })

  test('send a type that is not a plain name as Error, and a stack that is not text as no frames', () => {
    const named = (name: unknown): Error =>
      Object.assign(new Error('a message'), { name })
    expect(exceptionEntry(named('TypeError'), [ROOT]).type).toBe('TypeError')
    expect(
      exceptionEntry(named('Failed for ada@example.test'), [ROOT]).type
    ).toBe('Error')
    expect(exceptionEntry(named(42), [ROOT]).type).toBe('Error')
    expect(exceptionEntry('a thrown string', [ROOT]).type).toBe('NonError')
    expect(
      exceptionEntry(Object.assign(new Error('a message'), { stack: 42 }), [
        ROOT
      ]).stacktrace.frames
    ).toEqual([])
  })

  test('map the npm bundle positions back to the source files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'photon-telemetry-map-'))
    directories.push(directory)
    const { map } = await transform('const a = 1\nconst b = 2\n', {
      sourcefile: '../src/main.ts',
      sourcemap: 'external'
    })
    const mapFile = join(directory, 'cli.js.map')
    await writeFile(mapFile, map)
    const bundled = {
      colno: 1,
      filename: 'dist/cli.js',
      function: 'b',
      in_app: true,
      lineno: 2,
      platform: 'node:javascript'
    } as const
    const internal = { ...bundled, filename: 'node:internal/modules/run_main' }
    expect(
      await mapFrames([bundled, internal], 'dist/cli.js', mapFile)
    ).toEqual([{ ...bundled, filename: 'src/main.ts' }, internal])
    expect(
      await mapFrames([bundled], 'dist/cli.js', join(directory, 'missing.map'))
    ).toEqual([bundled])
  })
})

describe('the state', () => {
  test.each([
    [{}, true, { decidedBy: 'default', state: 'on' }],
    [{ DO_NOT_TRACK: '0' }, true, { decidedBy: 'default', state: 'on' }],
    [{ DO_NOT_TRACK: 'false' }, true, { decidedBy: 'default', state: 'on' }],
    [
      { DO_NOT_TRACK: '1', PHOTON_TELEMETRY: 'log' },
      true,
      { decidedBy: 'DO_NOT_TRACK', state: 'off' }
    ],
    [
      { PHOTON_NO_TELEMETRY: 'true', PHOTON_TELEMETRY: 'log' },
      true,
      { decidedBy: 'PHOTON_NO_TELEMETRY', state: 'off' }
    ],
    [
      { PHOTON_TELEMETRY: 'LOG' },
      true,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'log' }
    ],
    [
      { PHOTON_TELEMETRY: 'log' },
      false,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'log' }
    ],
    [{ PHOTON_TELEMETRY: 'on' }, false, { decidedBy: 'build', state: 'off' }],
    [
      { PHOTON_TELEMETRY: '0' },
      true,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'off' }
    ],
    [
      { PHOTON_TELEMETRY: 'False' },
      true,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'off' }
    ],
    [
      { PHOTON_TELEMETRY: 'off' },
      true,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'off' }
    ],
    [
      { PHOTON_TELEMETRY: 'disabled' },
      true,
      { decidedBy: 'PHOTON_TELEMETRY', state: 'off' }
    ],
    [{ PHOTON_TELEMETRY: '' }, true, { decidedBy: 'default', state: 'on' }]
  ])('%j with a destination %s is %j', (env, canSend, status) => {
    expect(telemetryStatus(env, {}, canSend)).toEqual(status)
  })

  test('a settings file that cannot be read is off, and only the environment outranks it', () => {
    expect(
      telemetryStatus({ PHOTON_TELEMETRY: 'log' }, undefined, true)
    ).toEqual({ decidedBy: 'unreadable-setting', state: 'off' })
    expect(telemetryStatus({ DO_NOT_TRACK: '1' }, undefined, true)).toEqual({
      decidedBy: 'DO_NOT_TRACK',
      state: 'off'
    })
  })

  test('telemetry disable outranks log mode, and enable does not outrank the build', () => {
    expect(
      telemetryStatus({ PHOTON_TELEMETRY: 'log' }, { enabled: false }, true)
    ).toEqual({ decidedBy: 'setting', state: 'off' })
    expect(telemetryStatus({}, { enabled: true }, false)).toEqual({
      decidedBy: 'build',
      state: 'off'
    })
  })

  const runWith = (configDirectory: string) => {
    const deliveries: TelemetryDelivery[] = []
    const telemetry: TelemetryOptions = {
      destination: { host: 'https://posthog.example.test', token: 'token' },
      installMethod: () => Promise.resolve('unknown'),
      roots: [ROOT],
      send: (delivery) => {
        deliveries.push(delivery)
      }
    }
    const run = async (args: string[]) => {
      const stdout = collector()
      await runCli(args, {
        configDirectory,
        cwd: configDirectory,
        deviceScope: unusedDeviceScope(),
        env: {},
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: () => undefined,
        stderr: collector(),
        stdin: new PassThrough(),
        stdout,
        telemetry
      })
      return stdout.value()
    }
    return { deliveries, run }
  }

  test('a settings file that cannot be read sends nothing and stays as it is until telemetry enable', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const path = join(configDirectory, 'telemetry.json')
    await writeFile(path, '{"enabled":')
    const { deliveries, run } = runWith(configDirectory)

    expect(JSON.parse(await run(['telemetry', 'status', '--json']))).toEqual({
      decidedBy: 'unreadable-setting',
      state: 'off'
    })
    await run(['complete', 'project', ''])
    expect(deliveries).toEqual([])
    expect(await readFile(path, 'utf8')).toBe('{"enabled":')

    expect(JSON.parse(await run(['telemetry', 'enable', '--json']))).toEqual({
      decidedBy: 'setting',
      state: 'on'
    })
    await run(['complete', 'project', ''])
    expect(deliveries.at(-1)?.events[0]?.distinct_id).toMatch(INSTALL_ID)
  })

  test('an install record that does not parse is started again', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const path = join(configDirectory, 'telemetry-install.json')
    await writeFile(
      path,
      JSON.stringify({
        identifiedAs: 1,
        installId: 'not-an-install-id',
        noticeShownAt: 'yesterday'
      })
    )
    const { deliveries, run } = runWith(configDirectory)

    await run(['telemetry', 'status', '--json'])
    const installId = deliveries.at(-1)?.events[0]?.distinct_id
    expect(installId).toMatch(INSTALL_ID)
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ installId })
  })

  test('shell completion sends nothing, and the next command sends', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const { deliveries, run } = runWith(configDirectory)

    await run(['complete', 'project', ''])
    expect(deliveries).toEqual([])

    await run(['telemetry', 'status', '--json'])
    expect(deliveries).toHaveLength(1)
  })

  test('a new install ID once the identified account signs out or another signs in', () => {
    const account = 'pho_acc_00000000000000000000000001'
    const installId = randomUUID()
    const install = {
      identifiedAs: account,
      installId,
      noticeShownAt: '2026-07-31T18:00:00.000Z'
    }
    expect(withInstallId(install, account)).toEqual(install)
    for (const signedInAs of [
      undefined,
      'pho_acc_00000000000000000000000002'
    ]) {
      const next = withInstallId(install, signedInAs)
      expect(next).toEqual({
        installId: expect.stringMatching(INSTALL_ID),
        noticeShownAt: install.noticeShownAt
      })
      expect(next.installId).not.toBe(installId)
    }
    expect(withInstallId({ installId }, account)).toEqual({ installId })
  })

  test('a save keeps the account another run identified for the same install ID', () => {
    const account = 'pho_acc_00000000000000000000000001'
    const installId = randomUUID()
    const noticeShownAt = '2026-07-31T18:00:00.000Z'
    const latest = { identifiedAs: account, installId, noticeShownAt }
    expect(withInstallIdentity(latest, { installId })).toEqual(latest)
    const next = randomUUID()
    expect(withInstallIdentity(latest, { installId: next })).toEqual({
      installId: next,
      noticeShownAt
    })
    expect(
      withInstallIdentity({ installId }, { identifiedAs: account, installId })
    ).toEqual({ identifiedAs: account, installId })
  })

  test('a write that fails leaves no temporary file, and only the setting throws', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'photon-telemetry-write-'))
    directories.push(directory)
    // A folder where each file goes: the temporary file is written, and
    // moving it into place fails.
    const settings = join(directory, 'telemetry.json')
    const install = join(directory, 'telemetry-install.json')
    await mkdir(settings)
    await mkdir(install)

    await expect(
      writeTelemetrySettings(settings, { enabled: false })
    ).rejects.toMatchObject({ syscall: 'rename' })
    await updateTelemetryInstall(install, () => ({ installId: randomUUID() }))
    expect((await readdir(directory)).sort()).toEqual([
      'telemetry-install.json',
      'telemetry.json'
    ])
  })

  test('a field that does not parse keeps a saved telemetry disable', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    await writeFile(
      join(configDirectory, 'telemetry.json'),
      JSON.stringify({
        enabled: false,
        identified: [1],
        installId: 'not-an-install-id'
      })
    )
    const { deliveries, run } = runWith(configDirectory)

    expect(JSON.parse(await run(['telemetry', 'status', '--json']))).toEqual({
      decidedBy: 'setting',
      state: 'off'
    })
    await run(['complete', 'project', ''])
    expect(deliveries).toEqual([])
  })
})

describe('the entry point', () => {
  const runFrom = (file: string) => {
    const saved = [...process.argv]
    process.argv.splice(1, 1, file)
    try {
      return buildTelemetry({})
    } finally {
      process.argv.splice(0, process.argv.length, ...saved)
    }
  }

  test('reads the npm package frames back through dist/cli.js.map beside bin.js', async () => {
    const directory = await realpath(
      await mkdtemp(join(tmpdir(), 'photon-telemetry-package-'))
    )
    directories.push(directory)
    await mkdir(join(directory, 'dist'))
    const executable = join(directory, 'dist', 'bin.js')
    await writeFile(executable, '')

    const telemetry = runFrom(executable)
    expect(telemetry.sourceMap).toEqual({
      bundle: 'dist/cli.js',
      file: join(directory, 'dist', 'cli.js.map')
    })
    expect(telemetry.roots).toEqual([directory])
  })

  test('a run from source has no source map and no destination', () => {
    const telemetry = runFrom(join(ROOT, 'src', 'bin.ts'))
    expect(telemetry.sourceMap).toBeUndefined()
    expect(telemetry.roots).toEqual([ROOT.replace(TRAILING_SEPARATOR, '')])
    expect(telemetry.destination).toBeUndefined()
  })
})
