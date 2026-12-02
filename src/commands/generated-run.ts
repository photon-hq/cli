import type { CommandRunner } from 'gunshi'
import type { ApiService } from '../api/service.ts'
import type { PhotonCommandServices } from '../app/services.ts'
import { retryAfterMilliseconds } from '../auth/device-flow.ts'
import { CliError } from '../core/errors.ts'
import { STANDARD_INPUT_PATH } from '../core/input.ts'
import { type PaginatedEnvelope, paginateEnvelope } from '../core/pagination.ts'
import {
  type CommandScope,
  detail,
  displayValue,
  presentList,
  shellArgument,
  table
} from '../core/presenter.ts'
import { responseBody } from '../core/sdk-error.ts'
import { invalidInput } from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'
import type { GeneratedIntent } from '../operation/types.ts'
import { resolveOrganizationId } from '../organization/command-helpers.ts'
import { resolveProjectId } from '../project/command-helpers.ts'
import { validatePagination } from '../project/validation.ts'
import {
  exactFormat,
  fieldLabel,
  type GeneratedAccepted,
  type GeneratedCall,
  type GeneratedInput,
  type GeneratedOperation,
  type GeneratedOption,
  type GeneratedParams,
  type GeneratedView,
  type GeneratedWrite
} from './generated-command.ts'
import {
  type ConfirmingCommand,
  cancelled,
  confirmRiskyAction
} from './helpers.ts'

// Runs every generated command. It reads and checks all of its input first:
// the arguments, each JSON value and the --input body. Then it fills the
// current organization or project, asks before a risky write, records a
// write in the operation journal, calls the SDK function, follows a 202 to
// the end, and prints the API's response as JSON, or as a table or a detail
// list in text.

type Fields = Record<string, unknown>

const ACCEPTED = 202
// The most a JSON value or a request body may take from a file or standard
// input.
const MAXIMUM_JSON_BYTES = 1024 * 1024
const FILE_PREFIX = '@'
const PATH_PARAMETER = /^\{(.+)\}$/u
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/gu
const LOCATION_BASE = 'http://location.invalid'
const FAILED = 'failed'
const CANCELLED = 'cancelled'
const UPPER_THEN_LOWER = /^[A-Z][a-z]/u

const PAGINATION_PROTOCOL = {
  error: (message: string) => new CliError('API_PROTOCOL_ERROR', message),
  subject: 'API'
}

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const protocolError = (reason: string, cause?: unknown): CliError =>
  new CliError(
    'API_PROTOCOL_ERROR',
    "Photon's response didn't match what this version of the CLI expects.",
    { ...(cause === undefined ? {} : { cause }), detail: reason }
  )

const fieldsOf = (value: unknown): Fields => {
  if (isFields(value)) {
    return value
  }
  throw protocolError('The response was not a JSON object.')
}

const flagsOf = (options: readonly GeneratedOption[]): string =>
  options.map(({ name }) => `--${name}`).join(', ')

/** Which flag already read standard input, which only one flag can. */
export interface Sources {
  stdin?: string
}

/**
 * A flag's text from a file, or from standard input for -, up to the most a
 * JSON value or request body may take. `photon api` reads its files here
 * too.
 */
export const readSource = async (
  photon: PhotonCommandServices,
  flag: string,
  path: string,
  sources: Sources
): Promise<string> => {
  if (path === STANDARD_INPUT_PATH) {
    if (sources.stdin !== undefined) {
      throw invalidInput(
        `${sources.stdin} and ${flag} can't both read standard input.`
      )
    }
    sources.stdin = flag
  }
  return await photon.input.readText(path, {
    fileDescription: `${flag} file`,
    label: flag,
    maximumBytes: MAXIMUM_JSON_BYTES,
    option: flag
  })
}

export const parseJson = (flag: string, text: string): unknown => {
  try {
    return JSON.parse(text) as unknown
  } catch {
    // biome-ignore lint/style/useErrorCause: the parser's error quotes the input, which can hold a secret.
    throw invalidInput(
      `${flag} isn't valid JSON. Give it inline, as @path for a file, or as @- for standard input.`
    )
  }
}

// A JSON flag's value: inline, @path for a file, or @- for standard input.
const jsonValue = async (
  photon: PhotonCommandServices,
  option: GeneratedOption,
  value: string,
  sources: Sources
): Promise<unknown> => {
  const flag = `--${option.name}`
  return parseJson(
    flag,
    value.startsWith(FILE_PREFIX)
      ? await readSource(photon, flag, value.slice(1), sources)
      : value
  )
}

// Whether an --input field's value is one its flag would take.
const fits = (option: GeneratedOption, value: unknown): boolean => {
  if (option.type === 'json') {
    return true
  }
  if (option.type === 'boolean') {
    return typeof value === 'boolean'
  }
  if (option.type === 'integer') {
    return Number.isSafeInteger(value)
  }
  if (option.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
  }
  return (
    typeof value === 'string' &&
    (option.choices === undefined || option.choices.includes(value))
  )
}

const kindOf = (option: GeneratedOption): string => {
  if (option.choices !== undefined) {
    return `one of ${option.choices.join(', ')}`
  }
  if (option.type === 'boolean') {
    return 'true or false'
  }
  if (option.type === 'integer') {
    return 'an integer'
  }
  return option.type === 'number' ? 'a number' : 'a string'
}

// An --input field gets the checks its flag gets: its type, its choices and
// its pattern, on each item when the flag repeats.
const checkInputField = (
  option: GeneratedOption,
  value: unknown,
  source: string
): void => {
  const items = option.multiple === true ? value : [value]
  if (!Array.isArray(items)) {
    throw invalidInput(`${source} must be an array.`)
  }
  for (const item of items) {
    if (!fits(option, item)) {
      throw invalidInput(
        option.multiple === true
          ? `${source} must be an array whose items are each ${kindOf(option)}.`
          : `${source} must be ${kindOf(option)}.`
      )
    }
    if (option.pattern !== undefined && typeof item === 'string') {
      exactFormat(option.pattern, source)(item)
    }
  }
}

// Every required field is there, no array has more items than the contract
// allows, and an --input field is one its flag would take.
const checkBody = (
  fields: readonly GeneratedOption[],
  body: Readonly<Fields>,
  fromInput: boolean
): void => {
  for (const option of fields) {
    const value = body[option.field]
    const source = fromInput
      ? `The --input body's ${option.field}`
      : `--${option.name}`
    if (option.required === true && value === undefined) {
      throw invalidInput(
        fromInput
          ? `The --input body has no ${option.field}, which is required.`
          : `--${option.name} is required, or give the whole body with --input.`
      )
    }
    if (fromInput && value !== undefined) {
      checkInputField(option, value, source)
    }
    if (
      option.maxItems !== undefined &&
      Array.isArray(value) &&
      value.length > option.maxItems
    ) {
      throw invalidInput(`${source} takes at most ${option.maxItems} items.`)
    }
  }
}

// The request body from the body flags, or whole from --input, never both,
// with its required fields, its arrays' most items and its --input fields
// checked.
const bodyOf = async (
  photon: PhotonCommandServices,
  operation: GeneratedOperation,
  write: GeneratedWrite,
  values: Readonly<Fields>
): Promise<Fields | undefined> => {
  if (write.body === undefined) {
    return
  }
  const fields = operation.options.filter((option) => option.in === 'body')
  const given = fields.filter((option) => values[option.name] !== undefined)
  const sources: Sources = {}
  const input = values.input as string | undefined
  let body: Fields
  if (input === undefined) {
    body = Object.fromEntries(
      await Promise.all(
        given.map(async (option) => {
          const value = values[option.name]
          return [
            option.field,
            option.type === 'json'
              ? await jsonValue(photon, option, String(value), sources)
              : value
          ] as const
        })
      )
    )
  } else {
    if (given.length > 0) {
      throw invalidInput(
        `--input gives the whole request body, so it can't be used with ${flagsOf(given)}.`
      )
    }
    const parsed = parseJson(
      '--input',
      await readSource(photon, '--input', input, sources)
    )
    if (!isFields(parsed)) {
      throw invalidInput('--input must be a JSON object.')
    }
    body = parsed
  }
  checkBody(fields, body, input !== undefined)
  return Object.keys(body).length === 0 && write.body === 'optional'
    ? undefined
    : body
}

const scopeOf = async (
  operation: GeneratedOperation,
  photon: PhotonCommandServices
): Promise<CommandScope | undefined> => {
  if (operation.scope?.kind === 'organization') {
    return { org: await resolveOrganizationId(photon) }
  }
  if (operation.scope?.kind === 'project') {
    return { project: await resolveProjectId(photon) }
  }
}

const inputOf = (
  operation: GeneratedOperation,
  values: Readonly<Fields>,
  scope: CommandScope | undefined
): { path: Fields; query: Fields } => {
  const path: Fields = {}
  const query: Fields = {}
  for (const argument of operation.arguments) {
    path[argument.field] = values[argument.name]
  }
  for (const option of operation.options) {
    const value = values[option.name]
    if (value !== undefined && option.in !== 'body') {
      ;(option.in === 'path' ? path : query)[option.field] = value
    }
  }
  if (operation.scope !== undefined && scope !== undefined) {
    path[operation.scope.field] = 'org' in scope ? scope.org : scope.project
  }
  return { path, query }
}

const requestOf = (
  path: Fields,
  query: Fields,
  body?: Fields
): GeneratedInput => ({
  ...(body === undefined ? {} : { body }),
  ...(Object.keys(path).length === 0 ? {} : { path }),
  ...(Object.keys(query).length === 0 ? {} : { query })
})

interface RawResponse {
  readonly data: unknown
  readonly headers: Headers
  readonly status: number
}

const rawCall = async (
  api: ApiService,
  call: GeneratedCall,
  input: GeneratedInput
): Promise<RawResponse> => {
  const response = await api.call((sdk, options) => call(sdk, input, options))
  if (
    !isFields(response) ||
    typeof response.status !== 'number' ||
    !(response.headers instanceof Headers)
  ) {
    throw protocolError('The SDK returned no HTTP response.')
  }
  return response as unknown as RawResponse
}

// The path parameters a Location names, when its path is the template's.
const locationParameters = (
  template: string,
  location: string | null
): Fields | undefined => {
  if (location === null) {
    return
  }
  const names: string[] = []
  const pattern = template
    .split('/')
    .map((segment) => {
      const name = PATH_PARAMETER.exec(segment)?.[1]
      if (name === undefined) {
        return segment.replace(REGEX_SPECIAL, '\\$&')
      }
      names.push(name)
      return '([^/]+)'
    })
    .join('/')
  const match = URL.canParse(location, LOCATION_BASE)
    ? new URL(location, LOCATION_BASE).pathname.match(
        new RegExp(`^${pattern}$`, 'u')
      )
    : null
  if (!match) {
    return
  }
  try {
    return Object.fromEntries(
      names.map((name, index) => [
        name,
        decodeURIComponent(match[index + 1] ?? '')
      ])
    )
  } catch (error) {
    throw protocolError(
      "Photon accepted the request, but its 202 response's Location isn't a valid path.",
      error
    )
  }
}

// Seconds, from a Retry-After that gives seconds or a date.
const retryAfterOf = (
  api: ApiService,
  response: RawResponse
): number | undefined => {
  const milliseconds = retryAfterMilliseconds(response, api.wallNow())
  return milliseconds === undefined ? undefined : milliseconds / 1000
}

interface Polled {
  readonly data: unknown
  readonly retryAfter: number | undefined
  readonly running: boolean
  /** The work: the response, or the field of it that holds the work. */
  readonly work: unknown
}

type Running = Polled & { readonly running: true }

const problemOf = (work: Fields): { code?: string; detail?: string } => {
  const problem = work.error ?? work.failure
  if (!isFields(problem)) {
    return {}
  }
  return {
    ...(typeof problem.code === 'string' ? { code: problem.code } : {}),
    ...(typeof problem.detail === 'string' ? { detail: problem.detail } : {})
  }
}

// Fails the way hand-written commands do when the work Photon accepted
// failed or was cancelled.
const settledResult = (accepted: GeneratedAccepted, settled: Polled) => {
  const work = fieldsOf(settled.work)
  const state = work[accepted.field]
  const remote =
    typeof work.operationId === 'string'
      ? { remoteOperationId: work.operationId }
      : {}
  const { code, detail: reason } = problemOf(work)
  if (state === FAILED) {
    throw new CliError(
      code ?? 'API_OPERATION_FAILED',
      'Photon could not complete the work it accepted.',
      {
        detail:
          reason ?? 'The remote operation failed without additional detail.',
        reason: code ?? FAILED,
        ...remote
      }
    )
  }
  if (state === CANCELLED) {
    throw new CliError(
      'API_OPERATION_CANCELLED',
      'The work Photon accepted was cancelled.',
      {
        detail:
          reason ??
          'Photon cancelled the remote operation before it completed.',
        ...remote
      }
    )
  }
  return fieldsOf(settled.data)
}

// Follows a 202 through the GET its Location names, waiting what each
// response's Retry-After says, until the work no longer runs.
const follow = async (
  api: ApiService,
  operation: GeneratedOperation,
  accepted: GeneratedAccepted,
  response: RawResponse,
  path: Fields | undefined
): Promise<Fields> => {
  const { poll } = operation
  if (poll === undefined || path === undefined) {
    throw protocolError(
      `Photon accepted the request, but its 202 response's Location doesn't name ${accepted.path}.`
    )
  }
  const polled = (raw: RawResponse, work: unknown): Polled => ({
    data: raw.data,
    retryAfter: retryAfterOf(api, raw),
    running:
      isFields(work) && accepted.pending.includes(String(work[accepted.field])),
    work
  })
  const settled = await api.poll({
    initial: polled(response, response.data),
    isPending: (result: Polled): result is Running => result.running,
    poll: async () => {
      const next = await rawCall(api, poll, { path })
      const { holder } = accepted
      return polled(
        next,
        holder === undefined || !isFields(next.data)
          ? next.data
          : next.data[holder]
      )
    },
    retryAfterSeconds: (result) => result.retryAfter
  })
  return settledResult(accepted, settled)
}

// Sends a write with its key. A 202's Location names the accepted work, which
// the journal records as the remote operation and which, unless told not to
// wait, is followed to the end. A response without a body, such as a 204, is
// an empty object.
const sendWrite = async (
  api: ApiService,
  operation: GeneratedOperation,
  request: GeneratedInput,
  idempotencyKey: string | undefined,
  wait: boolean,
  updateRemoteOperationId: (operationId: string) => Promise<void>
): Promise<Fields> => {
  const response = await rawCall(api, operation.call, {
    ...request,
    ...(idempotencyKey === undefined ? {} : { headers: { idempotencyKey } })
  })
  const data = response.data === undefined ? {} : fieldsOf(response.data)
  const accepted = operation.write?.accepted
  if (response.status !== ACCEPTED || accepted === undefined) {
    return data
  }
  const monitor = locationParameters(
    accepted.path,
    response.headers.get('location')
  )
  const remoteOperationId =
    monitor === undefined ? undefined : Object.values(monitor).at(-1)
  if (typeof remoteOperationId === 'string') {
    await updateRemoteOperationId(remoteOperationId)
  }
  return wait ? await follow(api, operation, accepted, response, monitor) : data
}

/** Replays a generated write from the operation journal. */
export const replayGenerated = async (
  api: ApiService,
  intent: GeneratedIntent,
  idempotencyKey: string | undefined,
  updateRemoteOperationId: (operationId: string) => Promise<void>
): Promise<object> => {
  const { generatedCommands } = await import('./generated/index.gen.ts')
  const operation = generatedCommands.find(
    ({ generated }) => generated.operationId === intent.apiOperation
  )?.generated
  if (operation?.write === undefined) {
    throw new CliError(
      'OPERATION_NOT_REPLAYABLE',
      'This version of the CLI has no command for the operation.',
      {
        detail: `It was sent by \`${intent.command}\`, for ${intent.apiOperation}.`,
        next: [
          {
            description:
              'Use the version of the CLI that sent it, or check the result before running a command again.'
          }
        ]
      }
    )
  }
  return await sendWrite(
    api,
    operation,
    intent.request as GeneratedInput,
    idempotencyKey,
    true,
    updateRemoteOperationId
  )
}

const lowerFirst = (text: string): string =>
  UPPER_THEN_LOWER.test(text)
    ? `${text.charAt(0).toLowerCase()}${text.slice(1)}`
    : text

// What a write does and the IDs it acts on, as hand-written deletes say it:
// "delete webhook destination pho_whd_… in project pho_prj_…", or "change
// plan for project ID pho_prj_… in organization pho_org_…".
const actionOf = (
  operation: GeneratedOperation,
  values: Readonly<Fields>,
  scope: CommandScope | undefined
): string => {
  const ids = operation.arguments.map(({ name }) => String(values[name]))
  const named = operation.options
    .filter(
      ({ in: location, name }) =>
        location === 'path' && values[name] !== undefined
    )
    .map(
      ({ field, name }) =>
        `${lowerFirst(fieldLabel(field))} ${String(values[name])}`
    )
  let where = ''
  if (scope !== undefined) {
    where =
      'org' in scope
        ? ` in organization ${scope.org}`
        : ` in project ${scope.project}`
  }
  return [
    lowerFirst(operation.description),
    ...ids,
    ...(named.length === 0 ? [] : [`for ${named.join(', ')}`])
  ]
    .join(' ')
    .concat(where)
}

const scopeIds = (
  scope: CommandScope | undefined
): { organizationId?: string; projectId?: string } => {
  if (scope === undefined) {
    return {}
  }
  return 'org' in scope
    ? { organizationId: scope.org }
    : { projectId: scope.project }
}

const presentDetail = (
  photon: PhotonCommandServices,
  operation: GeneratedOperation,
  result: Fields
) =>
  photon.output.success(
    result,
    detail(
      photon.output,
      operation.description,
      Object.entries(result).map(([field, value]) => ({
        label: fieldLabel(field),
        value
      }))
    )
  )

// The command that shows what a write changes, with the IDs the write sent
// and the organization or project it acted on.
const viewCommandOf = (
  view: GeneratedView,
  path: Readonly<Fields>,
  scope: CommandScope | undefined
): string => {
  const words = [
    CLI_NAME,
    ...view.command,
    ...view.arguments.map((field) => String(path[field])),
    ...Object.entries(view.flags ?? {}).map(
      ([flag, field]) => `--${flag}=${String(path[field])}`
    )
  ]
  if (scope !== undefined) {
    words.push(
      ...('org' in scope ? ['--org', scope.org] : ['--project', scope.project])
    )
  }
  return words.map(shellArgument).join(' ')
}

const runWrite = async (
  context: Parameters<CommandRunner<GeneratedParams>>[0],
  operation: GeneratedOperation,
  write: GeneratedWrite,
  body: Fields | undefined
): Promise<void> => {
  const { photon } = context.extensions
  const values = context.values as Readonly<Fields>
  const scope = await scopeOf(operation, photon)
  const { path, query } = inputOf(operation, values, scope)
  const action = actionOf(operation, values, scope)
  if (
    write.confirm &&
    !(await confirmRiskyAction(context as unknown as ConfirmingCommand, {
      action,
      ...(scope === undefined ? {} : { scope })
    }))
  ) {
    cancelled(photon)
    return
  }
  const request = requestOf(path, query, body)
  const intent: GeneratedIntent = {
    apiOperation: operation.operationId,
    command: operation.command.join(' '),
    kind: 'generated',
    ...scopeIds(scope),
    replayPolicy: write.journal,
    request: request as GeneratedIntent['request']
  }
  const { result } = await photon.operations.execute(
    intent,
    values.idempotencyKey as string | undefined,
    async ({ idempotencyKey, updateRemoteOperationId }) =>
      await photon.output.withLoading(
        `Waiting for Photon to ${action}…`,
        async () =>
          await sendWrite(
            photon.api,
            operation,
            request,
            idempotencyKey,
            values.wait !== false,
            updateRemoteOperationId
          ),
        { nonInteractive: 'silent' }
      ),
    write.view === undefined
      ? {}
      : { check: viewCommandOf(write.view, path, scope) }
  )
  presentDetail(photon, operation, result)
}

export const runner =
  (operation: GeneratedOperation): CommandRunner<GeneratedParams> =>
  async (context) => {
    const { photon } = context.extensions
    const values = context.values as Readonly<Fields>
    const { write } = operation
    if (write !== undefined) {
      await runWrite(
        context,
        operation,
        write,
        await bodyOf(photon, operation, write, values)
      )
      return
    }
    const pagination =
      operation.paging === undefined
        ? undefined
        : validatePagination(
            values.limit as number | undefined,
            values.pageToken as string | undefined
          )
    const scope = await scopeOf(operation, photon)
    const { path, query } = inputOf(operation, values, scope)
    const call = async (pageQuery: Fields = {}): Promise<Fields> =>
      fieldsOf(
        responseBody(
          await photon.api.call((api, options) =>
            operation.call(
              api,
              requestOf(path, { ...query, ...pageQuery }),
              options
            )
          )
        )
      )

    if (operation.paging === undefined || pagination === undefined) {
      presentDetail(photon, operation, await call())
      return
    }

    const { items: itemKey, maximumPageSize } = operation.paging
    const result = await paginateEnvelope<string, unknown>(
      {
        ...pagination,
        itemKey,
        maximumPageSize,
        // The SDK checked the page against the contract, which the
        // generator read the item field and the token from.
        request: async (pageSize, pageToken) =>
          (await call({
            pageSize,
            ...(pageToken === undefined ? {} : { pageToken })
          })) as PaginatedEnvelope<string, unknown>
      },
      PAGINATION_PROTOCOL
    )
    const items = result[itemKey] ?? []
    presentList(photon.output, {
      document: result,
      emptyMessage: `No ${fieldLabel(itemKey).toLowerCase()} found.`,
      items,
      lines: table(
        photon.output,
        operation.columns.map((column) => fieldLabel(column).toUpperCase()),
        items.map((item) =>
          operation.columns.map((column) =>
            displayValue(isFields(item) ? item[column] : undefined)
          )
        )
      ),
      page: {
        command: context,
        inDocument: true,
        ...(scope === undefined ? {} : { scope }),
        token: result.nextPageToken
      }
    })
  }
