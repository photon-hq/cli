import type { RequestOptions } from '@photon-ai/api'
import type {
  GetDeveloperTraceOutput,
  ListDeveloperOtelLogsInput,
  ListDeveloperOtelLogsOutput,
  ListDeveloperTracesInput,
  ListDeveloperTracesOutput,
  PhotonNamespaces,
  QueryDeveloperOtelInput,
  QueryDeveloperOtelOutput
} from '#sdk-operations'
import type { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import { CliError } from '../core/errors.ts'
import {
  type PaginatedEnvelope,
  type PaginationOptions,
  type PaginationProtocol,
  paginateEnvelope
} from '../core/pagination.ts'
import {
  normalizeSdkError,
  responseBody,
  type Sensitivity
} from '../core/sdk-error.ts'

export type TelemetryScope = Pick<
  PhotonNamespaces['projects'],
  | 'getDeveloperTrace'
  | 'listDeveloperOtelLogs'
  | 'listDeveloperTraces'
  | 'queryDeveloperOtel'
>

type TelemetryPageQuery = 'pageSize' | 'pageToken'

export type TelemetryLogListQuery = ListDeveloperOtelLogsInput['query']
export type TelemetryLogFilters = Omit<
  TelemetryLogListQuery,
  TelemetryPageQuery
>
export type TelemetryTraceListQuery = ListDeveloperTracesInput['query']
export type TelemetryTraceFilters = Omit<
  TelemetryTraceListQuery,
  TelemetryPageQuery
>
export type TelemetryQuery = QueryDeveloperOtelInput['body']

export type TelemetryLog =
  NonNullable<ListDeveloperOtelLogsOutput>['logs'][number]
export type TelemetryLogList = PaginatedEnvelope<'logs', TelemetryLog>
export type TelemetryTraceSummary =
  NonNullable<ListDeveloperTracesOutput>['traces'][number]
export type TelemetryTraceList = PaginatedEnvelope<
  'traces',
  TelemetryTraceSummary
>
export type TelemetryTrace = NonNullable<GetDeveloperTraceOutput>
export type TelemetryQueryResult = QueryDeveloperOtelOutput

const TELEMETRY_PAGE_SIZE_LIMIT = 100

const TELEMETRY_PAGINATION: PaginationProtocol = {
  error: (message) => new CliError('TELEMETRY_PROTOCOL_ERROR', message),
  subject: 'telemetry'
}

export interface TelemetryServiceOptions {
  request: AuthenticatedRequest
  scope: TelemetryScope
  signal?: AbortSignal
}

// Runs one developer telemetry call with the stored sign-in, and turns an SDK
// failure into the CLI's error. A query can
// hold a customer's data, so an error that repeats it keeps none of the API's
// wording.
const runTelemetryCall = async <Result>(
  options: TelemetryServiceOptions,
  run: (
    scope: TelemetryScope,
    requestOptions?: RequestOptions
  ) => Promise<Result>,
  sensitive: Sensitivity = false
): Promise<Result> => {
  try {
    return await options.request.run((requestOptions) =>
      run(options.scope, requestOptions)
    )
  } catch (error) {
    throw normalizeSdkError(error, {
      sensitive,
      ...(options.signal === undefined ? {} : { signal: options.signal })
    })
  }
}

export class TelemetryService {
  readonly #options: TelemetryServiceOptions

  constructor(options: TelemetryServiceOptions) {
    this.#options = options
  }

  async listLogs(
    projectId: string,
    filters: TelemetryLogFilters,
    pagination: PaginationOptions
  ): Promise<TelemetryLogList> {
    return await paginateEnvelope<'logs', TelemetryLog>(
      {
        ...pagination,
        itemKey: 'logs',
        maximumPageSize: TELEMETRY_PAGE_SIZE_LIMIT,
        request: async (pageSize, pageToken) =>
          responseBody(
            await runTelemetryCall(this.#options, (scope, options) =>
              scope.listDeveloperOtelLogs(
                {
                  path: { projectId },
                  query: {
                    ...filters,
                    pageSize,
                    ...(pageToken === undefined ? {} : { pageToken })
                  }
                },
                options
              )
            )
          )
      },
      TELEMETRY_PAGINATION
    )
  }

  async listTraces(
    projectId: string,
    filters: TelemetryTraceFilters,
    pagination: PaginationOptions
  ): Promise<TelemetryTraceList> {
    return await paginateEnvelope<'traces', TelemetryTraceSummary>(
      {
        ...pagination,
        itemKey: 'traces',
        maximumPageSize: TELEMETRY_PAGE_SIZE_LIMIT,
        request: async (pageSize, pageToken) =>
          responseBody(
            await runTelemetryCall(this.#options, (scope, options) =>
              scope.listDeveloperTraces(
                {
                  path: { projectId },
                  query: {
                    ...filters,
                    pageSize,
                    ...(pageToken === undefined ? {} : { pageToken })
                  }
                },
                options
              )
            )
          )
      },
      TELEMETRY_PAGINATION
    )
  }

  async getTrace(projectId: string, traceId: string): Promise<TelemetryTrace> {
    return responseBody(
      await runTelemetryCall(this.#options, (scope, options) =>
        scope.getDeveloperTrace({ path: { projectId, traceId } }, options)
      )
    )
  }

  async query(
    projectId: string,
    query: TelemetryQuery
  ): Promise<TelemetryQueryResult> {
    return await runTelemetryCall(
      this.#options,
      (scope, options) =>
        scope.queryDeveloperOtel({ body: query, path: { projectId } }, options),
      { secret: query.sql }
    )
  }
}
