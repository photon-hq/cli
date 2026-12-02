import { execFile, spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { promisify, stripVTControlCharacters } from 'node:util'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { resolveTarget } from '../scripts/build-config.mjs'
import type { PhotonCommandServices } from '../src/app/services.ts'
import { notSignedInError } from '../src/auth/errors.ts'
import { AuthRepository } from '../src/auth/storage/repository.ts'
import { BUILD_CONFIG } from '../src/build-config.ts'
import { confirmRiskyAction } from '../src/commands/helpers.ts'
import { CliInput, type ReadableInput } from '../src/core/input.ts'
import { CLI_NAME } from '../src/meta.ts'
import { photonKey } from './key-support.ts'
import { collector } from './project-test-support.ts'

const TERMINAL = join(import.meta.dirname, 'support', 'terminal.py')
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const DESTINATION_ID = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const WEBHOOK_DELETE = [
  'project',
  'webhook',
  'delete',
  DESTINATION_ID,
  '--project',
  PROJECT_ID
]
const AVATAR_RESET = ['account', 'avatar', 'reset']
const QUESTION = `Delete webhook destination ${DESTINATION_ID} from project ${PROJECT_ID}? [y/N] `
const TIMEOUT_SECONDS = 10
const HOUR_MS = 3_600_000
const supported =
  process.platform !== 'win32' &&
  spawnSync('python3', ['--version']).status === 0

interface Run {
  exitCode: number
  stderr: string
  stdout: string
  timedOut: boolean
}

interface RunOptions {
  /** Typed on standard input once the y/N question shows. */
  answer?: string
  env?: Record<string, string>
  /** The API the stored sign-in is for, when not the test server's. */
  signedInAt?: string
  /** A stored sign-in whose access token expires this long from now. */
  signedInFor?: number
  stderr?: 'pipe' | 'terminal'
  stdout?: 'pipe' | 'terminal'
}

let directory: string
let bundle: string
let origin: string
let server: Server
const requests: string[] = []

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'photon-confirmation-sign-in-'))
  server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end('{}')
  })
  await new Promise<void>((listening) => {
    server.listen(0, '127.0.0.1', listening)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  bundle = join(directory, 'bundle.mjs')
  const { aliases, conditions } = resolveTarget(BUILD_CONFIG)
  await build({
    alias: aliases,
    bundle: true,
    conditions,
    external: ['@napi-rs/keyring'],
    format: 'esm',
    logLevel: 'silent',
    outfile: bundle,
    platform: 'node',
    stdin: {
      contents: [
        "import { runCli } from './main.ts'",
        `await runCli(process.argv.slice(2), { baseUrl: ${JSON.stringify(origin)}, configDirectory: process.env.TEST_CONFIG_DIRECTORY })`
      ].join('\n'),
      loader: 'ts',
      resolveDir: join(import.meta.dirname, '..', 'src')
    },
    target: 'node22'
  })
}, 60_000)

afterAll(async () => {
  server?.close()
  await rm(directory, { force: true, recursive: true })
})

/**
 * A temporary home for one run, with the configuration directory the bundle
 * reads from `TEST_CONFIG_DIRECTORY` on every platform. It holds a stored
 * sign-in for the test server's API when `signedInFor` is set. The
 * environment is that home, `options.env` and nothing from this shell.
 */
const environment = async (
  options: RunOptions
): Promise<Record<string, string>> => {
  const home = await mkdtemp(join(directory, 'home-'))
  const configDirectory = join(home, 'config')
  if (options.signedInFor !== undefined) {
    const repository = new AuthRepository({
      apiOrigin: options.signedInAt ?? origin,
      configDirectory,
      platform: 'linux'
    })
    const backend = await repository.prepareLoginBackend(true, undefined)
    const metadata = repository.createMetadata(backend, {
      email: 'ada@example.test',
      id: 'user_ada',
      name: 'Ada Lovelace'
    })
    await repository.withLock(async () => {
      await repository.persistSessionLocked(
        repository.createCredential(
          'stored-access-token',
          'stored-refresh-token',
          new Date(Date.now() + (options.signedInFor ?? 0))
        ),
        metadata,
        backend.backend
      )
    })
  }
  return {
    HOME: home,
    PATH: process.env.PATH ?? '',
    PHOTON_NO_UPDATE_NOTIFIER: '1',
    TERM: 'xterm-256color',
    TEST_CONFIG_DIRECTORY: configDirectory,
    ...options.env
  }
}

/**
 * The command with standard input on a pseudo-terminal, and standard output
 * and error on pseudo-terminals unless `options` pipes them.
 */
const runInTerminal = async (
  args: string[],
  options: RunOptions = {}
): Promise<Run> => {
  const env = await environment(options)
  requests.length = 0
  const result = await promisify(execFile)('python3', [
    TERMINAL,
    JSON.stringify({
      ...(options.answer === undefined
        ? {}
        : { answer: { after: '[y/N] ', send: options.answer } }),
      command: [process.execPath, bundle, ...args],
      env,
      stderr: options.stderr ?? 'terminal',
      stdout: options.stdout ?? 'terminal',
      timeoutSeconds: TIMEOUT_SECONDS
    })
  ])
  const run = JSON.parse(result.stdout) as Run
  return {
    ...run,
    stderr: stripVTControlCharacters(run.stderr),
    stdout: stripVTControlCharacters(run.stdout)
  }
}

/** The command with all three standard streams on pipes: no terminal. */
const runWithoutTerminal = async (
  args: string[],
  options: RunOptions = {}
): Promise<Omit<Run, 'timedOut'>> => {
  const env = await environment(options)
  requests.length = 0
  return await new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [bundle, ...args],
      { env, timeout: TIMEOUT_SECONDS * 1000 },
      (error, stdout, stderr) => {
        resolve({
          exitCode:
            error === null ? 0 : (child.exitCode ?? Number(error.code ?? 1)),
          stderr,
          stdout
        })
      }
    )
    child.stdin?.end()
  })
}

const notSignedIn = [
  'Error: You are not signed in to Photon. (NOT_AUTHENTICATED)',
  `Next: Sign in (you do this): ${CLI_NAME} login`,
  'Docs: https://photon.codes/docs/cli/output#errors',
  ''
].join('\n')

const apiKey = (): Record<string, string> => ({
  [BUILD_CONFIG.apiTokenVariable]: photonKey(
    'sk',
    '01h455vb4pex5vsknk084sn02q_confirmation-sign-in-secret'
  )
})

describe.runIf(supported)('a confirmation at a terminal', () => {
  test('signed out, fails with NOT_AUTHENTICATED and exit 4 before the question, sending nothing', async () => {
    const run = await runInTerminal(WEBHOOK_DELETE)

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(4)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(notSignedIn)
    expect(run.stderr).not.toContain('[y/N]')
    expect(requests).toEqual([])
  })

  test('signed out, fails the same way for account avatar reset, whose call site is unchanged', async () => {
    const run = await runInTerminal(AVATAR_RESET)

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(4)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(notSignedIn)
    expect(run.stderr).not.toContain('[y/N]')
    expect(requests).toEqual([])
  })

  test('with a stored sign-in for another API, fails as the request would, before the question', async () => {
    const run = await runInTerminal(WEBHOOK_DELETE, {
      signedInAt: 'https://api.example.test',
      signedInFor: HOUR_MS
    })

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr).toContain('(AUTH_ORIGIN_MISMATCH)')
    expect(run.stderr).not.toContain('[y/N]')
    expect(requests).toEqual([])
  })

  test.each<[string, RunOptions]>([
    ['a key in the API token variable', { env: apiKey() }],
    ['a stored sign-in', { signedInFor: HOUR_MS }],
    ['an expired stored sign-in', { signedInFor: -HOUR_MS }]
  ])(
    'with %s, asks, and nothing reaches the API before the answer',
    async (_case, options) => {
      const run = await runInTerminal(WEBHOOK_DELETE, {
        ...options,
        answer: 'n\n'
      })

      expect(run.timedOut).toBe(false)
      expect(run.exitCode).toBe(1)
      expect(run.stdout).toBe('')
      expect(run.stderr).toBe(
        `Project: ${PROJECT_ID}, from --project\n${QUESTION}Cancelled.\n`
      )
      expect(requests).toEqual([])
    }
  )

  test('signed in with standard output piped, asks on standard error', async () => {
    const run = await runInTerminal(WEBHOOK_DELETE, {
      answer: 'n\n',
      signedInFor: HOUR_MS,
      stdout: 'pipe'
    })

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(1)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(
      `Project: ${PROJECT_ID}, from --project\n${QUESTION}Cancelled.\n`
    )
    expect(requests).toEqual([])
  })
})

describe.runIf(supported)('a confirmation Photon cannot ask', () => {
  const confirmationRequired = (reason: string): string =>
    [
      `Error: This would delete webhook destination ${DESTINATION_ID} from project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`,
      `Detail: Photon can't ask because ${reason}.`,
      `Next: Run it again with --yes: ${CLI_NAME} project webhook delete ${DESTINATION_ID} --project ${PROJECT_ID} --yes`,
      'Docs: https://photon.codes/docs/cli/output#errors',
      ''
    ].join('\n')

  test('signed out without a terminal, still fails with CONFIRMATION_REQUIRED and exit 2', async () => {
    const run = await runWithoutTerminal(WEBHOOK_DELETE)

    expect(run.exitCode).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(
      confirmationRequired('standard input is not a terminal')
    )
    expect(requests).toEqual([])
  })

  test('signed out with standard error piped, still fails with CONFIRMATION_REQUIRED and exit 2', async () => {
    const run = await runInTerminal(WEBHOOK_DELETE, { stderr: 'pipe' })

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(
      confirmationRequired('standard error is not a terminal')
    )
    expect(requests).toEqual([])
  })

  test('signed out at a terminal an AI agent runs, still fails with CONFIRMATION_REQUIRED and exit 2', async () => {
    const run = await runInTerminal(WEBHOOK_DELETE, {
      env: { AI_AGENT: 'codex' }
    })

    expect(run.timedOut).toBe(false)
    expect(run.exitCode).toBe(2)
    expect(run.stdout).toBe('')
    expect(run.stderr).toBe(
      confirmationRequired(
        'an AI agent is running this command (codex). Ask the user before you run the command again with --yes'
      )
    )
    expect(requests).toEqual([])
  })
})

describe('confirmRiskyAction with a typed confirmation', () => {
  const typedDelete = (requireCredential: () => Promise<void>) => {
    const stdin = Readable.from(['Alpha Project\n']) as ReadableInput
    stdin.isTTY = true
    const stderr = collector(true)
    const input = new CliInput({
      env: {},
      stderr,
      stdin,
      stdout: collector(true)
    })
    const confirmExact = vi.spyOn(input, 'confirmExact')
    const photon = { auth: { requireCredential }, input }
    const outcome = confirmRiskyAction(
      {
        args: {},
        commandPath: ['project', 'delete'],
        explicit: {},
        extensions: { photon: photon as unknown as PhotonCommandServices },
        values: { yes: undefined }
      },
      { action: `delete project ${PROJECT_ID}`, typed: 'Alpha Project' }
    )
    return { confirmExact, outcome, stderr }
  }

  test('signed out, fails with NOT_AUTHENTICATED before asking for the name', async () => {
    const requireCredential = vi.fn(() => Promise.reject(notSignedInError()))
    const run = typedDelete(requireCredential)

    await expect(run.outcome).rejects.toMatchObject({
      code: 'NOT_AUTHENTICATED',
      exitCode: 4
    })
    expect(requireCredential).toHaveBeenCalledOnce()
    expect(run.confirmExact).not.toHaveBeenCalled()
    expect(run.stderr.value()).toBe('')
  })

  test('with a credential, asks for the name', async () => {
    const requireCredential = vi.fn(() => Promise.resolve())
    const run = typedDelete(requireCredential)

    await expect(run.outcome).resolves.toBe(true)
    expect(requireCredential).toHaveBeenCalledOnce()
    expect(run.confirmExact).toHaveBeenCalledOnce()
  })
})
