import type { CommandRunner } from 'gunshi'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import { sqlQuery, sqlQueryLines } from '../../../project/sql-query.ts'
import type { EventsQueryParams } from './definition.ts'

// A POST that only reads, so it doesn't ask.
export const runQuery: CommandRunner<EventsQueryParams> = async (context) => {
  const { photon } = context.extensions
  const query = sqlQuery(context.values)
  const projectId = await resolveProjectId(photon)
  const result = await photon.projects.queryEvents(projectId, query)
  photon.output.success(result, sqlQueryLines(photon.output, result))
}
