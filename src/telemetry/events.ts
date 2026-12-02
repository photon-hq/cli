import { randomUUID } from 'node:crypto'
import type { ExceptionEntry } from './stack.ts'

/** The event each command run sends, named object_verb like the dashboard's. */
export const COMMAND_EVENT = 'cli_command_executed'

/**
 * Every property a CLI event may carry. Each is a field of the "Sent" list in
 * the telemetry docs (https://photon.codes/docs/cli/telemetry), or one of
 * PostHog's own keys that says how to file the event. A property outside
 * this list is a bug, which `allowedEvent` turns into a dropped event.
 */
export const SENT_PROPERTIES = [
  // Which product and build sent it, as the dashboard's `app` does.
  'app',
  'deployment_environment',
  // The run.
  'command',
  'flags',
  'exit_code',
  'error_code',
  'duration_ms',
  'request_id',
  // The install and the machine.
  'cli_version',
  'install_method',
  'os',
  'arch',
  'runtime',
  'runtime_version',
  'ci',
  'agent',
  'stdout_is_terminal',
  // Internal errors: the error type and the CLI's own frames.
  '$exception_list',
  // PostHog's keys: the organization and project groups of a signed-in run,
  // no person profile before sign-in, the install ID an `$identify` links,
  // no location lookup.
  '$groups',
  '$process_person_profile',
  '$anon_distinct_id',
  '$geoip_disable'
] as const

export type SentProperty = (typeof SENT_PROPERTIES)[number]

const ALLOWED: ReadonlySet<string> = new Set(SENT_PROPERTIES)

export type InstallMethod =
  | 'binary'
  | 'bun'
  | 'npm'
  | 'npx'
  | 'pnpm'
  | 'project'
  | 'unknown'
  | 'yarn'

export interface TelemetryEvent {
  distinct_id: string
  event: string
  properties: Partial<Record<SentProperty, unknown>>
  timestamp: string
  uuid: string
}

/** What a run sends, gathered once it ends. */
export interface RunFacts {
  agent: string | undefined
  ci: boolean
  cliVersion: string
  command: string
  durationMs: number
  /** When the run ended, in milliseconds. */
  endedAt: number
  environment: string
  errorCode: string | undefined
  exception: ExceptionEntry | undefined
  exitCode: number
  flags: readonly string[]
  host: {
    arch: string
    os: string
    runtime: 'bun' | 'node'
    runtimeVersion: string
  }
  identity: RunIdentity
  installMethod: InstallMethod
  requestId: string | undefined
  stdoutIsTerminal: boolean
}

export interface RunIdentity {
  /** The signed-in account, when the CLI already holds its ID. */
  accountId: string | undefined
  /** Whether this install already linked its install ID to the account. */
  identified: boolean
  installId: string
  organizationId: string | undefined
  projectId: string | undefined
}

/**
 * An event with only allowlisted properties, or `undefined` for one with
 * any other, so a property added without its place in the list never leaves
 * the machine.
 */
export const allowedEvent = (
  event: TelemetryEvent
): TelemetryEvent | undefined =>
  Object.keys(event.properties).every((key) => ALLOWED.has(key))
    ? event
    : undefined

const groups = (
  identity: RunIdentity
): Partial<Record<'organization' | 'project', string>> => ({
  ...(identity.organizationId === undefined
    ? {}
    : { organization: identity.organizationId }),
  ...(identity.projectId === undefined ? {} : { project: identity.projectId })
})

/**
 * The events a run sends: the command event; an `$exception` event when an
 * error the CLI doesn't recognize ended it; and an `$identify` the first
 * time this install ID runs signed in to an account, which links the install
 * ID's earlier events to the account. Before sign-in the install ID is the
 * distinct ID, with no person profile and no groups: PostHog doesn't link an
 * anonymous event to groups.
 */
export const runEvents = (facts: RunFacts): TelemetryEvent[] => {
  const { identity } = facts
  const distinctId = identity.accountId ?? identity.installId
  const timestamp = new Date(facts.endedAt).toISOString()
  const runGroups = identity.accountId === undefined ? {} : groups(identity)
  const common: Partial<Record<SentProperty, unknown>> = {
    app: 'cli',
    command: facts.command,
    deployment_environment: facts.environment,
    exit_code: facts.exitCode,
    flags: [...facts.flags],
    ...(facts.errorCode === undefined ? {} : { error_code: facts.errorCode }),
    duration_ms: facts.durationMs,
    ...(facts.requestId === undefined ? {} : { request_id: facts.requestId }),
    arch: facts.host.arch,
    ci: facts.ci,
    cli_version: facts.cliVersion,
    install_method: facts.installMethod,
    os: facts.host.os,
    runtime: facts.host.runtime,
    runtime_version: facts.host.runtimeVersion,
    ...(facts.agent === undefined ? {} : { agent: facts.agent }),
    stdout_is_terminal: facts.stdoutIsTerminal,
    ...(Object.keys(runGroups).length === 0 ? {} : { $groups: runGroups }),
    ...(identity.accountId === undefined
      ? { $process_person_profile: false }
      : {}),
    $geoip_disable: true
  }
  const event = (
    name: string,
    properties: Partial<Record<SentProperty, unknown>>
  ): TelemetryEvent => ({
    distinct_id: distinctId,
    event: name,
    properties,
    timestamp,
    uuid: randomUUID()
  })
  const events: TelemetryEvent[] = []
  if (identity.accountId !== undefined && !identity.identified) {
    events.push(
      event('$identify', {
        $anon_distinct_id: identity.installId,
        $geoip_disable: true
      })
    )
  }
  events.push(event(COMMAND_EVENT, common))
  if (facts.exception !== undefined) {
    events.push(
      event('$exception', { ...common, $exception_list: [facts.exception] })
    )
  }
  return events.flatMap((candidate) => allowedEvent(candidate) ?? [])
}
