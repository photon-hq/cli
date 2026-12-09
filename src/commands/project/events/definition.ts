import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { sqlParamArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { runs, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type EventsParams = PhotonCommandParams

export const queryArgs = {
  param: sqlParamArg,
  sql: {
    description:
      'Read-only SQL over message_events, space_events, user_events or call_events. project events schema lists their columns',
    required: true,
    type: 'string'
  }
} as const

export type EventsQueryParams = PhotonCommandParams<typeof queryArgs>

const queryDefinition = defineWithTypes<EventsQueryParams>()({
  args: queryArgs,
  description: "Run read-only SQL over the project's events",
  name: 'query'
})

// schema is generated from the API contract and joins this group.
export const eventsCommand = defineWithTypes<EventsParams>()({
  description: "Query the project's message, Space, user and call events",
  name: 'events',
  subCommands: {
    query: tested(
      runs,
      beta(
        lazyWithTypes<EventsQueryParams>()(
          async () => (await import('./run.ts')).runQuery,
          queryDefinition
        )
      )
    )
  }
})
