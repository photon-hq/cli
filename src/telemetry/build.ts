import { dirname, join } from 'node:path'
import { backgroundSend } from '#telemetry-sender'
import { BUILD_CONFIG } from '../build-config.ts'
import { realPath } from '../update/installation.ts'
import { cachedInstallMethod } from '../update/notice.ts'
import { BINARY_ASSET } from '../update/release.ts'
import type { TelemetryOptions } from './run.ts'
import type { TelemetryDestination } from './sender.ts'

declare const PHOTON_TELEMETRY_TOKEN: string | undefined

// The PostHog project token, which the release build reads from its
// POSTHOG_PROJECT_TOKEN variable and embeds. It is the public token the
// dashboard ships too. Source runs and staging builds carry none.
const TOKEN =
  typeof PHOTON_TELEMETRY_TOKEN === 'string'
    ? PHOTON_TELEMETRY_TOKEN
    : undefined

const HOST =
  'telemetryHost' in BUILD_CONFIG &&
  typeof BUILD_CONFIG.telemetryHost === 'string'
    ? BUILD_CONFIG.telemetryHost
    : undefined

/** Where this build sends events: only a production build with a token. */
export const BUILD_TELEMETRY_DESTINATION: TelemetryDestination | undefined =
  TOKEN === undefined || HOST === undefined
    ? undefined
    : { host: HOST, token: TOKEN }

const NPM_EXECUTABLE = 'bin.js'

/**
 * The entry point's telemetry: events go to this build's destination
 * through a detached copy of the CLI, which staging builds, with no
 * destination, don't carry. A standalone binary's stack frames are already
 * its source files; the npm package's are read back through dist/cli.js.map
 * beside the running bin.js.
 */
export const buildTelemetry = (env: NodeJS.ProcessEnv): TelemetryOptions => {
  const binary = BINARY_ASSET !== undefined
  const file = binary ? undefined : realPath(process.argv[1] ?? '')
  const folder = file === undefined ? undefined : dirname(file)
  const sourceMap =
    folder !== undefined && file?.endsWith(NPM_EXECUTABLE) === true
      ? { bundle: 'dist/cli.js', file: join(folder, 'cli.js.map') }
      : undefined
  return {
    destination: BUILD_TELEMETRY_DESTINATION,
    installMethod: cachedInstallMethod,
    roots: folder === undefined ? [] : [dirname(folder)],
    send: backgroundSend(env, binary),
    ...(sourceMap === undefined ? {} : { sourceMap })
  }
}
