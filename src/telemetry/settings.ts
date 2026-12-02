import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import envPaths from 'env-paths'
import { z } from 'zod'
import { ACCOUNT_ID_PATTERN } from '../auth/constants.ts'
import { isMissingFileError } from '../auth/storage/atomic-file.ts'
import { BUILD_CONFIG } from '../build-config.ts'
import { isOn } from '../core/terminal.ts'

// The person's setting, which only `telemetry enable` and `disable` write,
// and what runs keep about this install, which only runs write. Each file
// has one writer, so a run that saves its install ID can't undo a
// `telemetry disable` saved while it ran.
const SETTINGS_FILE = 'telemetry.json'
const INSTALL_FILE = 'telemetry-install.json'
const PRIVATE_DIRECTORY_MODE = 0o700
// The values of PHOTON_TELEMETRY that turn telemetry off, as gh reads
// GH_TELEMETRY.
const PHOTON_TELEMETRY_OFF: ReadonlySet<string> = new Set([
  '0',
  'disabled',
  'false',
  'off'
])

const settingsSchema = z.object({ enabled: z.boolean().optional() })

export type TelemetrySettings = z.infer<typeof settingsSchema>

// A field that doesn't parse is dropped on its own: the install starts it
// again.
const installSchema = z.object({
  identifiedAs: z
    .string()
    .regex(ACCOUNT_ID_PATTERN)
    .optional()
    .catch(undefined),
  installId: z.uuid().optional().catch(undefined),
  noticeShownAt: z.iso.datetime().optional().catch(undefined)
})

/**
 * What runs keep about this install: its random ID, the account that ID was
 * sent in an `$identify` for, and when the notice was shown.
 */
export type TelemetryInstall = z.infer<typeof installSchema>

/** Whether this run sends events, prints them (log mode) or does neither. */
export type TelemetryState = 'log' | 'off' | 'on'

/**
 * What decided the state: an environment variable, the setting
 * `telemetry enable` and `telemetry disable` save, a settings file that
 * can't be read, the build (one without a PostHog destination sends
 * nothing), or nothing at all.
 */
export type TelemetryDecider =
  | 'DO_NOT_TRACK'
  | 'PHOTON_NO_TELEMETRY'
  | 'PHOTON_TELEMETRY'
  | 'build'
  | 'default'
  | 'setting'
  | 'unreadable-setting'

export interface TelemetryStatus {
  decidedBy: TelemetryDecider
  state: TelemetryState
}

const telemetryDirectory = (configDirectory: string | undefined): string =>
  configDirectory ??
  envPaths(BUILD_CONFIG.stateNamespace, { suffix: '' }).config

export const telemetrySettingsPath = (configDirectory?: string): string =>
  join(telemetryDirectory(configDirectory), SETTINGS_FILE)

export const telemetryInstallPath = (configDirectory?: string): string =>
  join(telemetryDirectory(configDirectory), INSTALL_FILE)

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// No settings file yet: nothing at the path, or a path through a file.
const isMissing = (error: unknown): boolean =>
  isMissingFileError(error) ||
  (error instanceof Error && 'code' in error && error.code === 'ENOTDIR')

/**
 * The saved settings, empty before the first save, or `undefined` when the
 * file can't be read or isn't valid. That leaves telemetry off, as Next.js
 * does with settings it can't read, so a saved `telemetry disable` never
 * turns back on, until `telemetry enable` or `disable` saves it again.
 */
export const readTelemetrySettings = async (
  path: string
): Promise<TelemetrySettings | undefined> => {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    return isMissing(error) ? {} : undefined
  }
  return settingsSchema.safeParse(parseJson(text)).data
}

// Writes the file whole, through a temporary file that a failed write
// removes again.
const writeJson = async (path: string, value: object): Promise<void> => {
  const temporary = `${path}.${process.pid.toString()}.${randomUUID()}.tmp`
  try {
    await mkdir(dirname(path), {
      mode: PRIVATE_DIRECTORY_MODE,
      recursive: true
    })
    await writeFile(temporary, `${JSON.stringify(value)}\n`)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

/**
 * Saves the setting, for `telemetry enable` and `telemetry disable`, whose
 * whole job is the write: it throws when the file can't be written.
 */
export const writeTelemetrySettings = async (
  path: string,
  settings: TelemetrySettings
): Promise<void> => {
  await writeJson(path, settings)
}

/** The install's record, empty before the first save or when unreadable. */
export const readTelemetryInstall = async (
  path: string
): Promise<TelemetryInstall> =>
  installSchema.safeParse(
    parseJson(await readFile(path, 'utf8').catch(() => ''))
  ).data ?? {}

/**
 * Saves what a run changes onto the install's record as it is when the run
 * writes, as Next.js's telemetry store saves one key at a time: a field
 * another run saved meanwhile is kept. Telemetry never fails a command, so a
 * file that can't be written is left as it is.
 */
export const updateTelemetryInstall = async (
  path: string,
  change: (latest: TelemetryInstall) => TelemetryInstall
): Promise<void> => {
  await writeJson(path, change(await readTelemetryInstall(path))).catch(
    () => undefined
  )
}

/**
 * The latest record with a run's install ID and its identified account. An
 * account another run identified for the same install ID meanwhile is kept;
 * a new install ID has none.
 */
export const withInstallIdentity = (
  latest: TelemetryInstall,
  install: TelemetryInstall & { installId: string }
): TelemetryInstall => {
  const { identifiedAs, installId, ...kept } = latest
  const linked =
    install.identifiedAs ??
    (installId === install.installId ? identifiedAs : undefined)
  return {
    ...kept,
    installId: install.installId,
    ...(linked === undefined ? {} : { identifiedAs: linked })
  }
}

/**
 * The install's record for a run, with an install ID. Once that ID was sent
 * in an `$identify` for an account, a run that is signed out or signed in to
 * another account starts a new ID, as PostHog's `reset()` does at sign-out:
 * later events aren't linked to the earlier account.
 */
export const withInstallId = (
  install: TelemetryInstall,
  signedInAs: string | undefined
): TelemetryInstall & { installId: string } => {
  const { identifiedAs, installId, ...kept } = install
  if (identifiedAs !== undefined && identifiedAs !== signedInAs) {
    return { ...kept, installId: randomUUID() }
  }
  return { ...install, installId: installId ?? randomUUID() }
}

/**
 * Whether this run sends, logs or does nothing, and the switch that decided
 * it. The off switches win over everything: `DO_NOT_TRACK`,
 * `PHOTON_NO_TELEMETRY`, `PHOTON_TELEMETRY=0` (or `false`, `off`,
 * `disabled`), then `telemetry disable` or a settings file that can't be
 * read. `PHOTON_TELEMETRY=log` comes next, and prints what would be sent in
 * any build. A build without a PostHog destination sends nothing.
 */
export const telemetryStatus = (
  env: NodeJS.ProcessEnv,
  settings: TelemetrySettings | undefined,
  canSend: boolean
): TelemetryStatus => {
  const photonTelemetry = env.PHOTON_TELEMETRY?.trim().toLowerCase() ?? ''
  if (isOn(env.DO_NOT_TRACK)) {
    return { decidedBy: 'DO_NOT_TRACK', state: 'off' }
  }
  if (isOn(env.PHOTON_NO_TELEMETRY)) {
    return { decidedBy: 'PHOTON_NO_TELEMETRY', state: 'off' }
  }
  if (PHOTON_TELEMETRY_OFF.has(photonTelemetry)) {
    return { decidedBy: 'PHOTON_TELEMETRY', state: 'off' }
  }
  if (settings === undefined) {
    return { decidedBy: 'unreadable-setting', state: 'off' }
  }
  if (settings.enabled === false) {
    return { decidedBy: 'setting', state: 'off' }
  }
  if (photonTelemetry === 'log') {
    return { decidedBy: 'PHOTON_TELEMETRY', state: 'log' }
  }
  if (!canSend) {
    return { decidedBy: 'build', state: 'off' }
  }
  return {
    decidedBy: settings.enabled === true ? 'setting' : 'default',
    state: 'on'
  }
}
