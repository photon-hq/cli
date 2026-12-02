import { z } from 'zod'
import type { GoldenCase } from './support.ts'

// What `telemetry status`, `enable` and `disable` print. The golden runs
// have no PostHog destination, as source runs and staging builds have none,
// so telemetry stays off whatever the setting says, and the status names the
// build as the reason.
const TelemetryStatusSchema = z.strictObject({
  decidedBy: z.enum([
    'DO_NOT_TRACK',
    'PHOTON_NO_TELEMETRY',
    'PHOTON_TELEMETRY',
    'build',
    'default',
    'setting',
    'unreadable-setting'
  ]),
  state: z.enum(['log', 'off', 'on'])
})

export const TELEMETRY_GOLDENS: readonly GoldenCase[] = [
  {
    args: [],
    command: 'telemetry status',
    document: { decidedBy: 'build', state: 'off' },
    routes: [],
    schema: TelemetryStatusSchema,
    shows: 'Telemetry: off',
    showsNoApiText: true
  },
  {
    args: [],
    command: 'telemetry enable',
    document: { decidedBy: 'build', state: 'off' },
    routes: [],
    schema: TelemetryStatusSchema,
    shows: 'Decided by: this build of',
    showsNoApiText: true
  },
  {
    args: [],
    command: 'telemetry disable',
    document: { decidedBy: 'setting', state: 'off' },
    routes: [],
    schema: TelemetryStatusSchema,
    shows: 'Decided by: the setting saved by telemetry enable or disable',
    showsNoApiText: true
  }
]
