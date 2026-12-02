import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { runs, tested } from '../production-test.ts'
import type { PhotonCommandParams } from '../types.ts'

export type TelemetryParams = PhotonCommandParams

const statusDefinition = defineWithTypes<TelemetryParams>()({
  description: 'Show whether usage data is sent, and which setting decided it',
  name: 'status'
})

const enableDefinition = defineWithTypes<TelemetryParams>()({
  description: 'Allow sending usage data from this machine',
  name: 'enable'
})

const disableDefinition = defineWithTypes<TelemetryParams>()({
  description: 'Stop sending usage data from this machine',
  name: 'disable'
})

export const telemetryCommand = defineWithTypes<TelemetryParams>()({
  description: 'Show or change whether the CLI sends usage data',
  name: 'telemetry',
  subCommands: {
    disable: tested(
      runs,
      lazyWithTypes<TelemetryParams>()(
        async () => (await import('./run.ts')).runDisable,
        disableDefinition
      )
    ),
    enable: tested(
      runs,
      lazyWithTypes<TelemetryParams>()(
        async () => (await import('./run.ts')).runEnable,
        enableDefinition
      )
    ),
    status: tested(
      runs,
      lazyWithTypes<TelemetryParams>()(
        async () => (await import('./run.ts')).runStatus,
        statusDefinition
      )
    )
  }
})
