import type { Commandable } from 'gunshi'
import { getCommandSubCommands } from 'gunshi/utils'
import { ACCOUNT_ID_PATTERN } from '../auth/constants.ts'
import { environmentKey } from '../auth/environment-key.ts'
import { AuthRepository } from '../auth/storage/repository.ts'
import { authIdentityDescriptor } from '../auth/types.ts'
import { BUILD_CONFIG } from '../build-config.ts'
import { CliError } from '../core/errors.ts'
import type { WritableOutput } from '../core/output.ts'
import {
  outputOptionsFromArgs,
  WRITE_FAILURE_CODE,
  writeFailed
} from '../core/output.ts'
import {
  canShowTelemetryNotice,
  isTerminal,
  runsInCi,
  type TerminalStream
} from '../core/terminal.ts'
import { detectAgent } from '../core/user-agent.ts'
import { CLI_NAME, CLI_VERSION } from '../meta.ts'
import { type CommandLineFacts, commandLineFacts } from './command-line.ts'
import {
  type InstallMethod,
  type RunFacts,
  type RunIdentity,
  runEvents
} from './events.ts'
import type { TelemetryDelivery, TelemetryDestination } from './sender.ts'
import {
  readTelemetryInstall,
  readTelemetrySettings,
  type TelemetryInstall,
  telemetryInstallPath,
  telemetrySettingsPath,
  telemetryStatus,
  updateTelemetryInstall,
  withInstallId,
  withInstallIdentity
} from './settings.ts'
import { type ExceptionEntry, exceptionEntry } from './stack.ts'

/** The page that lists what the CLI sends and how to turn it off. */
export const TELEMETRY_DOCS = 'https://photon.codes/docs/cli/telemetry'

const TELEMETRY_COMMAND = 'telemetry'
// A person who runs it wants nothing sent: not even that run, whose setting
// may not have been saved.
const DISABLE_COMMAND = 'telemetry disable'

/** How a build sends usage events, which the CLI's entry point supplies. */
export interface TelemetryOptions {
  /** Where events go; a build without one sends nothing. */
  destination: TelemetryDestination | undefined
  installMethod: () => Promise<InstallMethod>
  /** The folders the CLI runs from, which stack frames are made relative to. */
  roots: readonly string[]
  /** Hands the events to the background sender. */
  send: (delivery: TelemetryDelivery) => void
  sourceMap?: TelemetryDelivery['sourceMap']
}

/** Where the run's organization and project are, once a command ran. */
export interface HeldContext {
  organizationContext: { held: () => Promise<string | undefined> }
  projectContext: { held: () => Promise<string | undefined> }
}

export interface TelemetryRunOptions {
  configDirectory?: string | undefined
  env: NodeJS.ProcessEnv
  now?: (() => number) | undefined
  stderr: WritableOutput
  stdin: TerminalStream
  stdout: WritableOutput
  telemetry: TelemetryOptions
}

const noticeLines = (): string[] => [
  `${CLI_NAME} sends usage data to Photon: the commands and option names you run (never their values), errors, and your account, organization and project IDs when you are signed in.`,
  `What is sent: ${TELEMETRY_DOCS}`,
  `To turn it off, run ${CLI_NAME} telemetry disable or set DO_NOT_TRACK=1.`,
  ''
]

const hostFacts = (): RunFacts['host'] => ({
  arch: process.arch,
  os: process.platform,
  runtime: process.versions.bun === undefined ? 'node' : 'bun',
  runtimeVersion: process.versions.bun ?? process.versions.node
})

// The account of the saved sign-in. Unreadable sign-in metadata counts as
// signed out.
const signedInAccountId = async (
  options: TelemetryRunOptions
): Promise<string | undefined> => {
  const metadata = await new AuthRepository({
    ...(options.configDirectory === undefined
      ? {}
      : { configDirectory: options.configDirectory })
  })
    .loadMetadata()
    .catch(() => undefined)
  const accountId =
    metadata === undefined
      ? undefined
      : authIdentityDescriptor(metadata).accountId
  return accountId !== undefined && ACCOUNT_ID_PATTERN.test(accountId)
    ? accountId
    : undefined
}

// The error the CLI didn't recognize behind an `UNEXPECTED_ERROR`: the
// thrown value, or the first cause of a CliError that isn't one.
const unrecognizedError = (thrown: unknown, error: CliError): unknown => {
  if (error.code !== 'UNEXPECTED_ERROR') {
    return
  }
  const seen = new Set<unknown>()
  let current = thrown
  while (current instanceof CliError && !seen.has(current)) {
    seen.add(current)
    current = current.cause
  }
  return current
}

const write = (stream: WritableOutput, line: string): void => {
  try {
    // A writer may return a promise, which isn't awaited but mustn't reject
    // unhandled.
    Promise.resolve(stream.write(`${line}\n`)).catch(() => undefined)
  } catch {
    // Telemetry never fails a command.
  }
}

/**
 * One run's telemetry: the first-run notice before the command, and after
 * it the events, printed in log mode or handed to the background sender.
 * Nothing here can fail or slow the command: every step that could is
 * caught and dropped.
 */
export class TelemetryRun {
  readonly #facts: CommandLineFacts | undefined
  readonly #json: boolean = false
  readonly #installPath: string
  readonly #options: TelemetryRunOptions
  readonly #settingsPath: string
  readonly #startedAt = performance.now()
  #errorCode: string | undefined
  #exception: ExceptionEntry | undefined
  #exitCode = 0
  #organizationId: string | undefined
  #projectId: string | undefined
  #requestId: string | undefined

  constructor(
    args: readonly string[],
    commands: Record<string, Commandable>,
    options: TelemetryRunOptions
  ) {
    try {
      this.#facts = commandLineFacts(
        args,
        getCommandSubCommands({ subCommands: commands }) ?? new Map()
      )
      this.#json = outputOptionsFromArgs(args).json
    } catch {
      // Telemetry never fails a command: a run it can't read sends nothing.
    }
    this.#options = options
    this.#installPath = telemetryInstallPath(options.configDirectory)
    this.#settingsPath = telemetrySettingsPath(options.configDirectory)
  }

  /**
   * Prints the notice the first time a command runs on with telemetry on,
   * for a person at a terminal: standard input, output and error are
   * terminals, and there is no `--json` and no `CI`.
   */
  async beforeCommand(): Promise<void> {
    try {
      if (!this.#noticeAllowed()) {
        return
      }
      const settings = await readTelemetrySettings(this.#settingsPath)
      const install = await readTelemetryInstall(this.#installPath)
      if (
        install.noticeShownAt !== undefined ||
        telemetryStatus(this.#options.env, settings, this.#canSend).state !==
          'on'
      ) {
        return
      }
      for (const line of noticeLines()) {
        write(this.#options.stderr, line)
      }
      const noticeShownAt = new Date(this.#now()).toISOString()
      await updateTelemetryInstall(this.#installPath, (latest) => ({
        ...latest,
        noticeShownAt
      }))
    } catch {
      // Telemetry never fails a command.
    }
  }

  setExitCode(exitCode: number): void {
    this.#exitCode = exitCode
  }

  /**
   * Records the error a run ended with: its code and, when an API call
   * failed, the request ID the CLI printed. A thrown value the CLI doesn't
   * recognize also becomes an `$exception` event.
   */
  recordError(thrown: unknown, error: CliError): void {
    try {
      this.#errorCode = error.code
      this.#requestId = error.requestId
      const unrecognized = unrecognizedError(thrown, error)
      if (unrecognized !== undefined) {
        this.#exception = exceptionEntry(
          unrecognized,
          this.#options.telemetry.roots
        )
      }
    } catch {
      // Telemetry never fails a command.
    }
  }

  /** Records the organization and project the run already holds. */
  async recordContext(context: HeldContext): Promise<void> {
    try {
      const [organizationId, projectId] = await Promise.all([
        context.organizationContext.held().catch(() => undefined),
        context.projectContext.held().catch(() => undefined)
      ])
      this.#organizationId = organizationId
      this.#projectId = projectId
    } catch {
      // Telemetry never fails a command.
    }
  }

  async finish(): Promise<void> {
    try {
      await this.#finish()
    } catch {
      // Telemetry never fails a command.
    }
  }

  get #canSend(): boolean {
    return this.#options.telemetry.destination !== undefined
  }

  #now(): number {
    return (this.#options.now ?? Date.now)()
  }

  #noticeAllowed(): boolean {
    const { env, stderr, stdin, stdout } = this.#options
    return (
      this.#facts !== undefined &&
      this.#facts.command.split(' ')[0] !== TELEMETRY_COMMAND &&
      canShowTelemetryNotice(
        { stderr, stdin, stdout },
        { env, json: this.#json }
      )
    )
  }

  // The run's exit and error codes. A failed write to stdout or stderr fails
  // a run that hadn't failed, as the CLI's entry point does: exit code 1, and
  // OUTPUT_WRITE_FAILED for stdout. The CLI names no error for a failed write
  // to stderr. A run that had already failed keeps its own codes.
  #outcome(): { errorCode: string | undefined; exitCode: number } {
    const stdoutFailed = writeFailed(this.#options.stdout)
    if (
      this.#exitCode !== 0 ||
      !(stdoutFailed || writeFailed(this.#options.stderr))
    ) {
      return { errorCode: this.#errorCode, exitCode: this.#exitCode }
    }
    return {
      errorCode:
        this.#errorCode ?? (stdoutFailed ? WRITE_FAILURE_CODE : undefined),
      exitCode: 1
    }
  }

  async #finish(): Promise<void> {
    const facts = this.#facts
    if (facts === undefined || facts.command === DISABLE_COMMAND) {
      return
    }
    const status = telemetryStatus(
      this.#options.env,
      await readTelemetrySettings(this.#settingsPath),
      this.#canSend
    )
    if (status.state === 'off') {
      return
    }
    const { destination } = this.#options.telemetry
    const signedInAs = await signedInAccountId(this.#options)
    const install = withInstallId(
      await readTelemetryInstall(this.#installPath),
      signedInAs
    )
    const identity = this.#identity(install, signedInAs)
    const installMethod = await this.#options.telemetry
      .installMethod()
      .catch(() => 'unknown' as const)
    // Read last, so a failed write reported during the awaits above counts.
    const outcome = this.#outcome()
    const events = runEvents({
      agent: detectAgent(this.#options.env),
      ci: runsInCi(this.#options.env),
      cliVersion: CLI_VERSION,
      command: facts.command,
      durationMs: Math.round(performance.now() - this.#startedAt),
      endedAt: this.#now(),
      environment: BUILD_CONFIG.environment,
      errorCode: outcome.errorCode,
      exception: this.#exception,
      exitCode: outcome.exitCode,
      flags: facts.flags,
      host: hostFacts(),
      identity,
      installMethod,
      requestId: this.#requestId,
      stdoutIsTerminal: isTerminal(this.#options.stdout)
    })
    if (status.state === 'log' || destination === undefined) {
      for (const event of events) {
        write(this.#options.stderr, JSON.stringify(event))
      }
      await updateTelemetryInstall(this.#installPath, (latest) =>
        withInstallIdentity(latest, install)
      )
      return
    }
    this.#options.telemetry.send({
      destination,
      events,
      ...(this.#options.telemetry.sourceMap === undefined
        ? {}
        : { sourceMap: this.#options.telemetry.sourceMap })
    })
    const linked =
      identity.accountId === undefined
        ? install
        : { ...install, identifiedAs: identity.accountId }
    await updateTelemetryInstall(this.#installPath, (latest) =>
      withInstallIdentity(latest, linked)
    )
  }

  // A run with an API key in the environment isn't the signed-in account's.
  #identity(
    install: TelemetryInstall & { installId: string },
    signedInAs: string | undefined
  ): RunIdentity {
    const accountId =
      environmentKey(this.#options.env) === undefined ? signedInAs : undefined
    return {
      accountId,
      identified: accountId !== undefined && install.identifiedAs === accountId,
      installId: install.installId,
      organizationId: this.#organizationId,
      projectId: this.#projectId
    }
  }
}
