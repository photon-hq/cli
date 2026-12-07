import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { beta } from '../../beta.ts'
import { runs, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type MetricsParams = PhotonCommandParams

const queryArgs = {
  param: {
    description:
      'Query parameter as name=value, for a placeholder in the SQL (repeatable)',
    multiple: true,
    type: 'string'
  },
  sql: {
    description:
      'Read-only SQL over message_events or call_events. project metrics schema lists their columns',
    required: true,
    type: 'string'
  }
} as const

export type MetricsQueryParams = PhotonCommandParams<typeof queryArgs>

const queryDefinition = defineWithTypes<MetricsQueryParams>()({
  args: queryArgs,
  description: "Run read-only SQL over the project's message and call events",
  name: 'query'
})

// schema and backfill are generated from the API contract and join this
// group.
export const metricsCommand = defineWithTypes<MetricsParams>()({
  description: 'Query message and call metrics',
  name: 'metrics',
  subCommands: {
    query: tested(
      runs,
      beta(
        lazyWithTypes<MetricsQueryParams>()(
          async () => (await import('./run.ts')).runQuery,
          queryDefinition
        )
      )
    )
  }
})
