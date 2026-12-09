import type { CommandRunner } from 'gunshi'
import { presentList } from '../../../core/presenter.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import { sqlQuery, sqlQueryLines } from '../../../project/sql-query.ts'
import {
  telemetryLogsTable,
  telemetryTraceListTable
} from '../../../project/telemetry-list-presenter.ts'
import { telemetryTraceDetails } from '../../../project/telemetry-presenter.ts'
import {
  validateTelemetryLogList,
  validateTelemetryTraceList
} from '../../../project/telemetry-validation.ts'
import { validatePagination } from '../../../project/validation.ts'
import type {
  TelemetryLogListParams,
  TelemetryQueryParams,
  TelemetryTraceListParams,
  TelemetryTraceViewParams
} from './definition.ts'

export const runLogList: CommandRunner<TelemetryLogListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const result = await photon.developerTelemetry.listLogs(
    projectId,
    validateTelemetryLogList(context.values),
    validatePagination(context.values.limit, context.values.pageToken)
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No telemetry logs found.',
    items: result.logs,
    lines: telemetryLogsTable(photon.output, result.logs),
    page: {
      command: context,
      inDocument: true,
      scope: { project: projectId },
      token: result.nextPageToken
    }
  })
}

export const runTraceList: CommandRunner<TelemetryTraceListParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const result = await photon.developerTelemetry.listTraces(
    projectId,
    validateTelemetryTraceList(context.values),
    validatePagination(context.values.limit, context.values.pageToken)
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No telemetry traces found.',
    items: result.traces,
    lines: telemetryTraceListTable(photon.output, result.traces),
    page: {
      command: context,
      inDocument: true,
      scope: { project: projectId },
      token: result.nextPageToken
    }
  })
}

export const runTraceView: CommandRunner<TelemetryTraceViewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const result = await photon.developerTelemetry.getTrace(
    await resolveProjectId(photon),
    context.values['trace-id']
  )
  photon.output.success(result, telemetryTraceDetails(photon.output, result))
}

// A POST that only reads, so it doesn't ask.
export const runQuery: CommandRunner<TelemetryQueryParams> = async (
  context
) => {
  const { photon } = context.extensions
  const query = sqlQuery(context.values)
  const projectId = await resolveProjectId(photon)
  const result = await photon.developerTelemetry.query(projectId, query)
  photon.output.success(result, sqlQueryLines(photon.output, result))
}
