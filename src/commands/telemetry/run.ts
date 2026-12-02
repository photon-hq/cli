import type { CommandContext, CommandRunner } from 'gunshi'
import { CLI_NAME } from '../../meta.ts'
import { TELEMETRY_DOCS } from '../../telemetry/run.ts'
import type { TelemetryStatus } from '../../telemetry/settings.ts'
import type { TelemetryParams } from './definition.ts'

type Context = Readonly<CommandContext<TelemetryParams>>

const DECIDED_BY: Record<
  Exclude<TelemetryStatus['decidedBy'], 'PHOTON_TELEMETRY'>,
  string
> = {
  build: `this build of ${CLI_NAME} sends no usage data`,
  DO_NOT_TRACK: 'DO_NOT_TRACK is set',
  default: 'it is on unless you turn it off',
  PHOTON_NO_TELEMETRY: 'PHOTON_NO_TELEMETRY is set',
  setting: 'the setting saved by telemetry enable or disable',
  'unreadable-setting': `the saved setting can't be read; run ${CLI_NAME} telemetry enable or disable to save it again`
}

const decidedBy = (status: TelemetryStatus): string => {
  if (status.decidedBy !== 'PHOTON_TELEMETRY') {
    return DECIDED_BY[status.decidedBy]
  }
  return status.state === 'log'
    ? 'PHOTON_TELEMETRY=log prints each event on stderr and sends nothing'
    : 'PHOTON_TELEMETRY turns it off'
}

const STATE: Record<TelemetryStatus['state'], string> = {
  log: 'Telemetry: log only',
  off: 'Telemetry: off',
  on: 'Telemetry: on'
}

const statusLines = (status: TelemetryStatus): string[] => [
  STATE[status.state],
  `Decided by: ${decidedBy(status)}`,
  ...(status.state === 'on'
    ? [
        `To turn it off, run ${CLI_NAME} telemetry disable or set DO_NOT_TRACK=1.`
      ]
    : []),
  `What is sent: ${TELEMETRY_DOCS}`
]

const print = (context: Context, status: TelemetryStatus): void => {
  context.extensions.photon.output.success(status, statusLines(status))
}

export const runStatus: CommandRunner<TelemetryParams> = async (context) => {
  print(context, await context.extensions.photon.telemetry.status())
}

export const runEnable: CommandRunner<TelemetryParams> = async (context) => {
  print(context, await context.extensions.photon.telemetry.set(true))
}

export const runDisable: CommandRunner<TelemetryParams> = async (context) => {
  print(context, await context.extensions.photon.telemetry.set(false))
}
