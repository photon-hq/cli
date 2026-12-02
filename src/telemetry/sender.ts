import { spawn } from 'node:child_process'
import { z } from 'zod'
import { withEnvironmentProxy } from '../core/proxy.ts'
import { photonUserAgent, withUserAgent } from '../core/user-agent.ts'
import type { TelemetryEvent } from './events.ts'
import { type ExceptionFrame, mapFrames } from './stack.ts'

/** The argument that starts the CLI as the background sender. */
export const TELEMETRY_SEND_ARGUMENT = '--photon-telemetry-send'

/** The variable that hands the sender its delivery. */
export const TELEMETRY_PAYLOAD_VARIABLE = 'PHOTON_TELEMETRY_PAYLOAD'

// How long the background sender waits for PostHog, as Next.js waits for its
// telemetry endpoint: a host that never answers keeps that copy no longer.
const SEND_TIMEOUT_MS = 5000

/** The PostHog host (the project's reverse proxy) and the project token. */
export interface TelemetryDestination {
  host: string
  token: string
}

/**
 * What the background sender posts: the events, and for the npm package the
 * bundle and its source map, which read the stack of an `$exception` event
 * back to the source files.
 */
export interface TelemetryDelivery {
  destination: TelemetryDestination
  events: TelemetryEvent[]
  sourceMap?: { bundle: string; file: string } | undefined
}

const deliverySchema = z.object({
  destination: z.object({ host: z.url(), token: z.string().min(1) }),
  events: z.array(
    z.object({
      distinct_id: z.string(),
      event: z.string(),
      properties: z.record(z.string(), z.unknown()),
      timestamp: z.string(),
      uuid: z.string()
    })
  ),
  sourceMap: z.object({ bundle: z.string(), file: z.string() }).optional()
})

/** How to start this copy of the CLI as the background sender. */
export interface SenderCommand {
  args: readonly string[]
  file: string
}

// Node's debugger flags, which would pause the detached sender before its
// script starts or have it take the command's debugger port. jest-worker
// leaves them out of its workers' flags too.
const DEBUGGER_FLAG =
  /^--(?:inspect|debug)(?:-brk|-port|-publish-uid|-wait)?(?:=|$)/u
// One option in NODE_OPTIONS as Node splits it: up to whitespace outside
// double quotes, so a quoted value keeps its spaces.
const NODE_OPTION = /(?:[^\s"]|"(?:[^"\\]|\\.)*")+/gu
// The debugger flags whose value can follow as the next argument.
const DEBUGGER_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '--debug-port',
  '--inspect-port',
  '--inspect-publish-uid'
])

/** The command's Node flags that the sender keeps: all but the debugger's. */
export const senderNodeFlags = (execArgv: readonly string[]): string[] => {
  const kept: string[] = []
  let skipValue = false
  for (const flag of execArgv) {
    if (skipValue) {
      skipValue = false
      continue
    }
    if (DEBUGGER_FLAG.test(flag)) {
      skipValue = DEBUGGER_VALUE_FLAGS.has(flag)
      continue
    }
    kept.push(flag)
  }
  return kept
}

/**
 * The environment the sender starts with: the command's, with the debugger
 * flags left out of NODE_OPTIONS as they are left out of its Node flags.
 */
export const senderEnvironment = (
  env: NodeJS.ProcessEnv
): NodeJS.ProcessEnv => {
  const options = env.NODE_OPTIONS?.match(NODE_OPTION) ?? []
  return options.some((option) => DEBUGGER_FLAG.test(option))
    ? { ...env, NODE_OPTIONS: senderNodeFlags(options).join(' ') }
    : env
}

/** Whether this copy of the CLI was started as the background sender. */
export const isTelemetrySend = (args: readonly string[]): boolean =>
  args[0] === TELEMETRY_SEND_ARGUMENT

/**
 * Starts a detached copy of the CLI that posts the delivery and exits, so the
 * command that ran exits at once: the copy holds no terminal and no output
 * stream, and a host that never answers costs only that copy its time.
 */
export const sendInBackground = (
  delivery: TelemetryDelivery,
  options: { command: SenderCommand; env: NodeJS.ProcessEnv }
): void => {
  try {
    const child = spawn(options.command.file, options.command.args, {
      detached: true,
      env: {
        ...options.env,
        [TELEMETRY_PAYLOAD_VARIABLE]: JSON.stringify(delivery)
      },
      stdio: 'ignore',
      windowsHide: true
    })
    child.on('error', () => undefined)
    child.unref()
  } catch {
    // Telemetry never fails a command.
  }
}

const withMappedFrames = async (
  event: TelemetryEvent,
  sourceMap: NonNullable<TelemetryDelivery['sourceMap']>
): Promise<TelemetryEvent> => {
  const list = event.properties.$exception_list
  if (!Array.isArray(list)) {
    return event
  }
  const mapped = await Promise.all(
    list.map(async (entry: { stacktrace?: { frames?: ExceptionFrame[] } }) =>
      entry.stacktrace?.frames === undefined
        ? entry
        : {
            ...entry,
            stacktrace: {
              ...entry.stacktrace,
              frames: await mapFrames(
                entry.stacktrace.frames,
                sourceMap.bundle,
                sourceMap.file
              )
            }
          }
    )
  )
  return {
    ...event,
    properties: { ...event.properties, $exception_list: mapped }
  }
}

/**
 * The `send` of a build with a destination: each delivery goes to a detached
 * copy of this CLI started as the sender, the binary itself or Node with the
 * running script.
 */
export const backgroundSend = (
  env: NodeJS.ProcessEnv,
  binary: boolean
): ((delivery: TelemetryDelivery) => void) => {
  const command: SenderCommand = {
    args: binary
      ? [TELEMETRY_SEND_ARGUMENT]
      : [
          ...senderNodeFlags(process.execArgv),
          process.argv[1] ?? '',
          TELEMETRY_SEND_ARGUMENT
        ],
    file: process.execPath
  }
  const senderEnv = senderEnvironment(env)
  return (delivery) => {
    sendInBackground(delivery, { command, env: senderEnv })
  }
}

/**
 * Posts the events in one request to PostHog's batch endpoint. Every
 * failure is silent: telemetry is best effort.
 */
export const postTelemetry = async (
  delivery: TelemetryDelivery,
  options: { env: NodeJS.ProcessEnv; fetch?: typeof globalThis.fetch }
): Promise<void> => {
  const { sourceMap } = delivery
  const events =
    sourceMap === undefined
      ? delivery.events
      : await Promise.all(
          delivery.events.map(
            async (event) => await withMappedFrames(event, sourceMap)
          )
        )
  const fetch = withUserAgent(
    options.fetch ?? withEnvironmentProxy(globalThis.fetch, options.env),
    photonUserAgent(options.env)
  )
  try {
    await fetch(new URL('/batch/', delivery.destination.host), {
      body: JSON.stringify({
        api_key: delivery.destination.token,
        batch: events
      }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
    })
  } catch {
    // Telemetry is best effort.
  }
}

/** The background sender: reads its delivery and posts it. */
export const runTelemetrySend = async (
  env: NodeJS.ProcessEnv = process.env
): Promise<void> => {
  let payload: unknown
  try {
    payload = JSON.parse(env[TELEMETRY_PAYLOAD_VARIABLE] ?? 'null')
  } catch {
    return
  }
  const parsed = deliverySchema.safeParse(payload)
  if (!parsed.success) {
    return
  }
  const { [TELEMETRY_PAYLOAD_VARIABLE]: _, ...rest } = env
  await postTelemetry(parsed.data as TelemetryDelivery, { env: rest })
}
