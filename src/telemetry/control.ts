import { CliError } from '../core/errors.ts'
import {
  readTelemetrySettings,
  type TelemetryStatus,
  telemetrySettingsPath,
  telemetryStatus,
  writeTelemetrySettings
} from './settings.ts'

export interface TelemetryControlOptions {
  /** Whether this build has somewhere to send events. */
  canSend: boolean
  configDirectory?: string | undefined
  env: NodeJS.ProcessEnv
}

const settingNotSaved = (
  path: string,
  enabled: boolean,
  cause: unknown
): CliError =>
  new CliError(
    'TELEMETRY_SETTING_NOT_SAVED',
    `Photon could not save the telemetry setting to ${path}.`,
    {
      cause,
      next: enabled
        ? []
        : [
            {
              description:
                'Set DO_NOT_TRACK=1 to turn telemetry off without the saved setting.'
            }
          ]
    }
  )

/** What `telemetry status`, `enable` and `disable` read and change. */
export class TelemetryControl {
  readonly #options: TelemetryControlOptions
  readonly #path: string

  constructor(options: TelemetryControlOptions) {
    this.#options = options
    this.#path = telemetrySettingsPath(options.configDirectory)
  }

  async status(): Promise<TelemetryStatus> {
    return telemetryStatus(
      this.#options.env,
      await readTelemetrySettings(this.#path),
      this.#options.canSend
    )
  }

  /**
   * Saves the setting and returns the status it leaves. A settings file that
   * can't be read is replaced, which is how it is repaired.
   */
  async set(enabled: boolean): Promise<TelemetryStatus> {
    try {
      await writeTelemetrySettings(this.#path, { enabled })
    } catch (error) {
      throw settingNotSaved(this.#path, enabled, error)
    }
    return await this.status()
  }
}
