import type { CommandRunner } from 'gunshi'
import type { ApiService } from '../api/service.ts'
import type { PhotonCommandServices } from '../app/services.ts'
import { retryAfterMilliseconds } from '../auth/device-flow.ts'
import { CliError, copyCliError } from '../core/errors.ts'
import { registerSecret } from '../core/http-debug.ts'
import { STANDARD_INPUT_PATH } from '../core/input.ts'
import { formatMoney } from '../core/money.ts'
import { type PaginatedEnvelope, paginateEnvelope } from '../core/pagination.ts'
import {
  type CommandScope,
  detail,
  displayValue,
  type ListPage,
  presentList,
  shellArgument,
  table
} from '../core/presenter.ts'
import { responseBody } from '../core/sdk-error.ts'
import { invalidInput } from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'
import type { OperationExecutionContext } from '../operation/service.ts'
import type { GeneratedIntent } from '../operation/types.ts'
import { resolveOrganizationId } from '../organization/command-helpers.ts'
import {
  readRemovalFeeLine,
  resolveProjectId
} from '../project/command-helpers.ts'
import { sendOn } from '../project/message.ts'
import { platformResourcePhoneNumber } from '../project/presenter.ts'
import {
  lineReleaseRemovalFeeConsequence,
  sumResourceRemovalFees
} from '../project/removal-fee.ts'
import { validatePagination } from '../project/validation.ts'
import { warnIgnoredIdempotencyKey } from './args.ts'
import { getSpace } from './generated/get-space.gen.ts'
import {
  boundedLength,
  clearFlagOf,
  exactFormat,
  fieldLabel,
  type GeneratedAccepted,
  type GeneratedCall,
  type GeneratedIfMatch,
  type GeneratedInput,
  type GeneratedOperation,
  type GeneratedOption,
  type GeneratedParams,
  type GeneratedShape,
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
const NOT_FOUND = 404
// The most a JSON value or a request body may take from a file or standard
// input.
const MAXIMUM_JSON_BYTES = 1024 * 1024
const FILE_PREFIX = '@'
const PATH_PARAMETER = /^\{(.+)\}$/u
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/gu
const LOCATION_BASE = 'http://location.invalid'
const FAILED = 'failed'
const CANCELLED = 'cancelled'
// The 404s a Location may answer before its first read, as a Message's can
// for a moment after the 202.
const UNSAVED_READS = 5
const UPPER_THEN_LOWER = /^[A-Z][a-z]/u
const STATUS_CLASS = /^([1-5])XX$/u

const PAGINATION_PROTOCOL = {
  error: (message: string) => new CliError('API_PROTOCOL_ERROR', message),
  subject: 'API'
}

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isPlainFields = (value: unknown): value is Fields =>
  isFields(value) && Object.getPrototypeOf(value) === Object.prototype

// The SDK wraps a union member it doesn't know, such as a User on a platform
// added after it was generated, as { platform: 'UNKNOWN', raw }, where raw is
// the member as Photon sent it, with its own platform. No platform is
// 'UNKNOWN'. The CLI prints what Photon sent.
const isUnknownMember = (value: Fields): value is { raw: Fields } =>
  Object.keys(value).length === 2 &&
  value.platform === 'UNKNOWN' &&
  isPlainFields(value.raw) &&
  typeof value.raw.platform === 'string'

const asSent = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(asSent)
  }
  if (!isPlainFields(value)) {
    return value
  }
  if (isUnknownMember(value)) {
    return asSent(value.raw)
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [key, asSent(field)])
  )
}

export const protocolError = (reason: string, cause?: unknown): CliError =>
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

// Whether its --clear- flag was given, which sends null for the field.
const clears = (option: GeneratedOption, values: Readonly<Fields>): boolean => {
  const flag = clearFlagOf(option)
  return flag !== undefined && values[flag] === true
}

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

/** A JSON flag's value: inline, @path for a file, or @- for standard input. */
export const jsonValue = async (
  photon: PhotonCommandServices,
  flag: string,
  value: string,
  sources: Sources
): Promise<unknown> =>
  parseJson(
    flag,
    value.startsWith(FILE_PREFIX)
      ? await readSource(photon, flag, value.slice(1), sources)
      : value
  )

const TRAILING_NEWLINE = /\r?\n$/u

// Every string in a secret's value is redacted wherever credentials are, for
// the rest of the command.
const registerSecrets = (value: unknown): void => {
  if (typeof value === 'string') {
    registerSecret(value)
    return
  }
  if (typeof value === 'object' && value !== null) {
    for (const item of Object.values(value)) {
      registerSecrets(item)
    }
  }
}

// A secret field's value, from the file its flag names, or standard input
// for -: JSON for a JSON field, or the text less its last line ending.
const secretValue = async (
  photon: PhotonCommandServices,
  flag: string,
  option: GeneratedOption,
  path: string,
  sources: Sources
): Promise<unknown> => {
  const text = await readSource(photon, flag, path, sources)
  let value: unknown = text.replace(TRAILING_NEWLINE, '')
  if (option.type === 'json') {
    try {
      value = JSON.parse(text) as unknown
    } catch {
      // biome-ignore lint/style/useErrorCause: the parser's error quotes the input, which holds a secret.
      throw invalidInput(`The ${flag} file isn't valid JSON.`)
    }
  }
  registerSecrets(value)
  return value
}

// Whether an --input field's value is one its flag would take.
const fits = (option: GeneratedOption, value: unknown): boolean => {
  if (option.type === 'json') {
    return true
  }
  if (value === null) {
    return option.nullable === true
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

const scalarKindOf = (option: GeneratedOption): string => {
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

const kindOf = (option: GeneratedOption): string =>
  option.nullable === true
    ? `${scalarKindOf(option)} or null`
    : scalarKindOf(option)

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
    if (typeof item === 'string') {
      boundedLength(option, source)(item)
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

// A body that's a choice of shapes takes one: the fields it gives are all
// one shape's, that shape's required fields are there, and its discriminator
// has the shape's value.
const checkShape = (
  fields: readonly GeneratedOption[],
  shapes: readonly GeneratedShape[],
  body: Readonly<Fields>,
  fromInput: boolean
): void => {
  const given = fields
    .filter((option) => body[option.field] !== undefined)
    .map(({ field }) => field)
  if (
    shapes.some(
      (shape) =>
        given.every((field) => shape.fields.includes(field)) &&
        shape.required.every((field) => given.includes(field)) &&
        Object.entries(shape.values ?? {}).every(
          ([field, value]) => body[field] === value
        )
    )
  ) {
    return
  }
  const named = (field: string, values?: Readonly<Record<string, string>>) => {
    const option = fields.find((candidate) => candidate.field === field)
    const name = fromInput || option === undefined ? field : `--${option.name}`
    const value = values?.[field]
    return value === undefined ? name : `${name} ${value}`
  }
  // The flags may leave the discriminator out, since the command fills it in
  // from the shape's other required fields. A shape that requires nothing
  // else is named only by its discriminator, so that one is needed.
  const choices = shapes.map(({ fields: own, required, values }) => {
    const inferred = (field: string) =>
      !fromInput && values?.[field] !== undefined
    const others = required.filter((field) => !inferred(field))
    const needed = others.length === 0 ? required : others
    const optional = [
      ...own.filter((field) => !required.includes(field)),
      ...required.filter((field) => !needed.includes(field))
    ]
    return `${needed.map((field) => named(field, values)).join(' and ')}${
      optional.length === 0
        ? ''
        : ` (optionally ${optional.map((field) => named(field, values)).join(', ')})`
    }`
  })
  throw invalidInput(
    fromInput
      ? `The --input body must have the fields of one of its shapes: ${choices.join('; or ')}.`
      : `Give ${choices.join('; or ')}. Or give the whole body with --input.`
  )
}

// A body the flags build without its discriminator takes it from the one
// shape the flags given fit: every field given is the shape's, and its
// required fields are there. A body that fits more than one, or none, keeps
// it out, so checkShape names the choices.
const withDiscriminator = (
  shapes: readonly GeneratedShape[] | undefined,
  body: Fields
): Fields => {
  const [field] = Object.keys(shapes?.[0]?.values ?? {})
  if (
    shapes === undefined ||
    field === undefined ||
    body[field] !== undefined
  ) {
    return body
  }
  const given = Object.keys(body)
  const fitting = shapes.filter(
    (shape) =>
      given.every((name) => shape.fields.includes(name)) &&
      shape.required.every((name) => name === field || given.includes(name))
  )
  const value = fitting.length === 1 ? fitting[0]?.values?.[field] : undefined
  return value === undefined ? body : { ...body, [field]: value }
}

// The request body from the body flags, or whole from --input, never both,
// with its required fields, its arrays' most items, its --input fields and
// its shape checked.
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
  const cleared = fields.filter((option) => clears(option, values))
  const sources: Sources = {}
  const input = values.input as string | undefined
  if (
    input === undefined &&
    given.length === 0 &&
    cleared.length === 0 &&
    write.body === 'optional'
  ) {
    return
  }
  let body: Fields
  if (input === undefined) {
    const set = await Promise.all(
      given.map(async (option) => {
        const value = values[option.name]
        const flag = `--${option.name}`
        if (option.secret === true) {
          return [
            option.field,
            await secretValue(photon, flag, option, String(value), sources)
          ] as const
        }
        return [
          option.field,
          option.type === 'json'
            ? await jsonValue(photon, flag, String(value), sources)
            : value
        ] as const
      })
    )
    body = withDiscriminator(
      write.shapes,
      Object.fromEntries([
        ...set,
        ...cleared.map((option) => [option.field, null] as const)
      ])
    )
  } else {
    const flags = [
      ...given.map(({ name }) => `--${name}`),
      ...cleared.map((option) => `--${clearFlagOf(option) ?? option.name}`)
    ]
    if (flags.length > 0) {
      throw invalidInput(
        `--input gives the whole request body, so it can't be used with ${flags.join(', ')}.`
      )
    }
    const parsed = parseJson(
      '--input',
      await readSource(photon, '--input', input, sources)
    )
    if (!isFields(parsed)) {
      throw invalidInput('--input must be a JSON object.')
    }
    for (const option of fields) {
      if (option.secret === true) {
        registerSecrets(parsed[option.field])
      }
    }
    body = parsed
  }
  checkBody(fields, body, input !== undefined)
  if (write.shapes !== undefined) {
    checkShape(fields, write.shapes, body, input !== undefined)
  }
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

// A project's path that also names its organization takes the project's
// own, read only once the command is sure to send its request.
const fillOrganization = async (
  operation: GeneratedOperation,
  photon: PhotonCommandServices,
  path: Fields
): Promise<void> => {
  const { scope } = operation
  if (scope?.organization !== undefined) {
    path[scope.organization] = await photon.projects.organizationIdOf(
      String(path[scope.field])
    )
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
  return {
    ...(response as unknown as RawResponse),
    data: asSent(response.data)
  }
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

// A failure's code and its detail: an operation's error, or a Message's
// failure, both Problem Details.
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
      `Photon accepted the request, but its ${response.status} response's Location doesn't name ${accepted.path}.`
    )
  }
  const polled = (raw: RawResponse, work: unknown): Polled => ({
    data: raw.data,
    retryAfter: retryAfterOf(api, raw),
    running:
      isFields(work) && accepted.pending.includes(String(work[accepted.field])),
    work
  })
  let unsaved = UNSAVED_READS
  const settled = await api.poll({
    initial: polled(response, response.data),
    isPending: (result: Polled): result is Running => result.running,
    poll: async (previous) => {
      let next: RawResponse
      try {
        next = await rawCall(api, poll, { path })
      } catch (error) {
        if (
          unsaved > 0 &&
          error instanceof CliError &&
          error.httpStatus === NOT_FOUND
        ) {
          unsaved -= 1
          return previous
        }
        throw error
      }
      unsaved = 0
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

// The entity tag an update sends in If-Match: the one the generated read at
// its path returns now, just before the write.
const entityTag = async (
  api: ApiService,
  ifMatch: GeneratedIfMatch,
  request: GeneratedInput
): Promise<string> => {
  const { generatedCommands } = await import('./generated/index.gen.ts')
  const read = generatedCommands.find(
    ({ generated }) => generated.operationId === ifMatch.operationId
  )?.generated
  if (read === undefined) {
    throw protocolError(
      `This version of the CLI has no command for ${ifMatch.operationId}.`
    )
  }
  const input = request.path === undefined ? {} : { path: request.path }
  const resource = fieldsOf(
    asSent(
      responseBody(
        await api.call((sdk, options) => read.call(sdk, input, options))
      )
    )
  )
  const tag = resource[ifMatch.field]
  if (typeof tag !== 'string' || tag.length === 0) {
    throw protocolError(`The response had no ${ifMatch.field}.`)
  }
  return tag
}

const ifMatchOf = async (
  api: ApiService,
  operation: GeneratedOperation,
  request: GeneratedInput
): Promise<string | undefined> =>
  operation.write?.ifMatch === undefined
    ? undefined
    : await entityTag(api, operation.write.ifMatch, request)

/**
 * Sends a write with its key, and with ifMatch in If-Match when it has one. A
 * 202's Location names the accepted work, which the journal records as the
 * remote operation and which, unless told not to wait, is followed to the
 * end. A fire-and-forget 202 has nothing to follow, so it calls
 * onFireAndForget with the events that report the outcome. Another success
 * whose response is the same work, as a keyed retry of work that ended
 * answers 200, is settled at once when the work has ended, wait or not, and
 * otherwise followed as a 202 is. A response without a body, such as a 204,
 * is an empty object.
 */
export const sendWrite = async (
  api: ApiService,
  operation: GeneratedOperation,
  request: GeneratedInput,
  idempotencyKey: string | undefined,
  wait: boolean,
  updateRemoteOperationId: (operationId: string) => Promise<void>,
  onFireAndForget?: (events: readonly string[]) => void,
  ifMatch?: string
): Promise<Fields> => {
  const headers = {
    ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
    ...(idempotencyKey === undefined ? {} : { idempotencyKey })
  }
  const response = await rawCall(api, operation.call, {
    ...request,
    ...(Object.keys(headers).length === 0 ? {} : { headers })
  })
  const data = response.data === undefined ? {} : fieldsOf(response.data)
  const fireAndForget = operation.write?.async
  if (response.status === ACCEPTED && fireAndForget !== undefined) {
    onFireAndForget?.(fireAndForget.events)
    return data
  }
  const accepted = operation.write?.accepted
  if (
    accepted === undefined ||
    (response.status !== ACCEPTED &&
      accepted.statuses?.includes(response.status) !== true)
  ) {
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
  const running =
    isFields(response.data) &&
    accepted.pending.includes(String(response.data[accepted.field]))
  if (response.status !== ACCEPTED && !running) {
    return settledResult(accepted, {
      data: response.data,
      retryAfter: undefined,
      running,
      work: response.data
    })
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
  const request = replayedRequest(operation, intent)
  // The secrets its record holds are registered as a fresh run registers
  // the ones it reads, so an error that echoes one doesn't print it.
  const { body } = request
  for (const option of operation.options) {
    if (option.secret === true && isFields(body)) {
      registerSecrets(body[option.field])
    }
  }
  return await sendWrite(
    api,
    operation,
    request,
    idempotencyKey,
    true,
    updateRemoteOperationId,
    undefined,
    replayedIfMatch(operation, intent)
  )
}

// The entity tag a replayed update sends: the one its first run read and sent.
// A tag read now would let the replay overwrite a change made since then.
const replayedIfMatch = (
  operation: GeneratedOperation,
  intent: GeneratedIntent
): string | undefined => {
  if (operation.write?.ifMatch === undefined) {
    return
  }
  if (intent.ifMatch === undefined) {
    throw new CliError(
      'OPERATION_NOT_REPLAYABLE',
      'The journal has no entity tag for this update, so a replay could overwrite a later change.',
      {
        detail: `It was sent by \`${intent.command}\`, for ${intent.apiOperation}.`,
        next: [
          {
            description:
              'Check the current settings, then run the command again.'
          }
        ]
      }
    )
  }
  return intent.ifMatch
}

// The request a replay sends, with the scope's ID in the path field the
// contract names now. A write recorded before the Base API renamed its project
// path parameter from id to projectId still holds the old name.
const replayedRequest = (
  operation: GeneratedOperation,
  intent: GeneratedIntent
): GeneratedInput => {
  const request = intent.request as GeneratedInput
  const id =
    operation.scope?.kind === 'project'
      ? intent.projectId
      : intent.organizationId
  if (operation.scope === undefined || id === undefined) {
    return request
  }
  return { ...request, path: { ...request.path, [operation.scope.field]: id } }
}

const lowerFirst = (text: string): string =>
  UPPER_THEN_LOWER.test(text)
    ? `${text.charAt(0).toLowerCase()}${text.slice(1)}`
    : text

// What a write does and the IDs it acts on, as hand-written deletes say it:
// "delete webhook destination pho_whd_… in project pho_prj_…", or "change
// plan for project ID pho_prj_… in organization pho_org_…".
// A line a release names: the path field and value that hold its resource
// ID, and its phone number.
interface NamedLine {
  readonly field: string
  readonly id: string
  readonly phoneNumber: string
}

const actionOf = (
  operation: GeneratedOperation,
  values: Readonly<Fields>,
  scope: CommandScope | undefined,
  lead = lowerFirst(operation.description),
  line?: NamedLine
): string => {
  const ids = operation.arguments
    .filter(({ field }) => field !== line?.field)
    .map(({ name }) => String(values[name]))
  const named = operation.options
    .filter(
      ({ field, in: location, name }) =>
        location === 'path' &&
        field !== line?.field &&
        values[name] !== undefined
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
    lead,
    ...(line === undefined ? [] : [`${line.phoneNumber} (${line.id})`]),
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

// A field the contract types as an amount of money, in text: its amount in
// units of its currency, such as 20.00 USD. A value of another shape shows as
// Photon sent it.
const shownValue = (
  operation: GeneratedOperation,
  field: string,
  value: unknown
): unknown => {
  const amount = operation.money?.[field]
  if (amount === undefined || !isFields(value)) {
    return value
  }
  const cents = value[amount]
  const { currency } = value
  return (typeof cents === 'number' || typeof cents === 'string') &&
    typeof currency === 'string'
    ? formatMoney(cents, currency)
    : value
}

// A list's response as it is with --json, and its items as a table of its
// columns in text.
const presentItems = (
  photon: PhotonCommandServices,
  operation: GeneratedOperation,
  document: Fields,
  itemKey: string,
  page?: ListPage
) => {
  const listed = document[itemKey]
  const items: unknown[] = Array.isArray(listed) ? listed : []
  presentList(photon.output, {
    document,
    emptyMessage: `No ${fieldLabel(itemKey).toLowerCase()} found.`,
    items,
    lines: table(
      photon.output,
      operation.columns.map((column) => fieldLabel(column).toUpperCase()),
      items.map((item) =>
        operation.columns.map((column) =>
          displayValue(
            shownValue(
              operation,
              column,
              isFields(item) ? item[column] : undefined
            )
          )
        )
      )
    ),
    ...(page === undefined ? {} : { page })
  })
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
        value: shownValue(operation, field, value)
      }))
    )
  )

// Whether a write's response has the values its succeeds names, where `2XX`
// is any status from 200 to 299.
const succeeded = (
  succeeds: Readonly<Record<string, boolean | string>>,
  result: Fields
): boolean =>
  Object.entries(succeeds).every(([field, expected]) => {
    const value = result[field]
    const statusClass =
      typeof expected === 'string'
        ? STATUS_CLASS.exec(expected)?.[1]
        : undefined
    return statusClass === undefined
      ? value === expected
      : typeof value === 'number' &&
          Math.floor(value / 100) === Number(statusClass)
  })

const STEP_FIELD = /\{([^}]+)\}/gu

// The steps the name table gives a write's problem code, each command with
// the write's path values and its --org or --project.
const steppedError = (
  write: GeneratedWrite,
  path: Readonly<Fields>,
  scope: CommandScope | undefined,
  error: unknown
): unknown => {
  const steps =
    error instanceof CliError &&
    write.steps !== undefined &&
    Object.hasOwn(write.steps, error.code)
      ? write.steps[error.code]
      : undefined
  if (!(error instanceof CliError) || steps === undefined) {
    return error
  }
  const scopeFlag =
    scope === undefined
      ? ''
      : ` ${'org' in scope ? '--org' : '--project'} ${shellArgument('org' in scope ? scope.org : scope.project)}`
  return copyCliError(error, {
    next: [
      ...error.next,
      ...steps.map(({ description, run }) => ({
        description,
        run: `${CLI_NAME} ${run.replace(STEP_FIELD, (_, field: string) =>
          shellArgument(String(path[field]))
        )}${scopeFlag}`
      }))
    ]
  })
}

// Sends a write, and adds the steps the name table gives its error.
const withSteps = async <Result>(
  write: GeneratedWrite,
  path: Readonly<Fields>,
  scope: CommandScope | undefined,
  send: () => Promise<Result>
): Promise<Result> => {
  try {
    return await send()
  } catch (error) {
    throw steppedError(write, path, scope, error)
  }
}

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

/** The channel a send goes out on, what it costs, and its Space. */
interface SentTo {
  readonly channel: string
  readonly cost?: string
  readonly spaceId: string
}

// A send says the channel of the Space it goes to and what a send there
// costs, as project message send does: "send an SMS in space pho_spc_…". It
// looks the Space up only when it's going to ask.
const channelOf = async (
  photon: PhotonCommandServices,
  write: GeneratedWrite,
  body: Fields | undefined,
  scope: CommandScope | undefined,
  yes: unknown
): Promise<SentTo | undefined> => {
  const spaceId =
    write.channel === undefined ? undefined : body?.[write.channel]
  if (
    yes === true ||
    typeof spaceId !== 'string' ||
    scope === undefined ||
    !('project' in scope)
  ) {
    return
  }
  const space = fieldsOf(
    asSent(
      responseBody(
        await photon.api.call((api, options) =>
          getSpace.generated.call(
            api,
            { path: { projectId: scope.project, spaceId } },
            options
          )
        )
      )
    )
  )
  if (typeof space.platform !== 'string') {
    throw protocolError('The Space Photon returned has no platform.')
  }
  return { ...sendOn(space.platform), spaceId }
}

/**
 * For a replayed generated write, what its question names as the first run's
 * did: the recorded Space a send goes to and its channel, or the line a write
 * on one line acts on, and what follows from it: a send's cost from its
 * channel, a release's from the removal fee quoted on its line, and any other
 * write's cost or consequence from the name table.
 */
export const replayedWriteOf = async (
  command: ConfirmingCommand,
  intent: GeneratedIntent
): Promise<{ readonly consequence?: string; readonly target?: string }> => {
  const { generatedCommands } = await import('./generated/index.gen.ts')
  const write = generatedCommands.find(
    ({ generated }) => generated.operationId === intent.apiOperation
  )?.generated.write
  if (write === undefined || intent.projectId === undefined) {
    const named = write?.cost ?? write?.consequence
    return named === undefined ? {} : { consequence: named }
  }
  const { body, path } = intent.request
  const fields = isFields(path) ? path : {}
  const scope = { project: intent.projectId }
  const sent = await channelOf(
    command.extensions.photon,
    write,
    isFields(body) ? body : undefined,
    scope,
    command.values.yes
  )
  const { line, removalFee } = await lineOf(command, write, fields, scope)
  const lineId = write.line === undefined ? undefined : fields[write.line]
  const named = line === undefined ? lineId : `${line.phoneNumber} (${line.id})`
  let target: string | undefined
  if (sent !== undefined) {
    target = `, which sends ${sent.channel} in space ${sent.spaceId}`
  } else if (typeof named === 'string') {
    target = ` for line ${named}`
  }
  const consequence =
    sent?.cost ?? removalFee ?? write.cost ?? write.consequence
  return {
    ...(consequence === undefined ? {} : { consequence }),
    ...(target === undefined ? {} : { target })
  }
}

// A release names the line it releases by its phone number, and the removal
// fee Photon quotes on it when the release charges that fee. It looks the
// line up before it asks, and not with --yes.
const lineOf = async (
  command: ConfirmingCommand,
  write: GeneratedWrite,
  path: Readonly<Fields>,
  scope: CommandScope | undefined
): Promise<{ readonly line?: NamedLine; readonly removalFee?: string }> => {
  const field = write.line
  const id = field === undefined ? undefined : path[field]
  if (
    command.values.yes === true ||
    field === undefined ||
    typeof id !== 'string' ||
    scope === undefined ||
    !('project' in scope)
  ) {
    return {}
  }
  const resource =
    write.removalFee === true
      ? await readRemovalFeeLine(command, scope.project, id, scope)
      : await command.extensions.photon.projects.getResource(scope.project, id)
  const phoneNumber = platformResourcePhoneNumber(resource)
  const fees =
    write.removalFee === true ? sumResourceRemovalFees([resource]) : undefined
  return {
    ...(phoneNumber === undefined ? {} : { line: { field, id, phoneNumber } }),
    ...(fees === undefined
      ? {}
      : { removalFee: lineReleaseRemovalFeeConsequence(fees) })
  }
}

const runWrite = async (
  context: Parameters<CommandRunner<GeneratedParams>>[0],
  operation: GeneratedOperation,
  write: GeneratedWrite,
  body: Fields | undefined
): Promise<void> => {
  const { photon } = context.extensions
  const values = context.values as Readonly<Fields>
  const ignoresKey = write.ignoredIdempotencyKey === true
  if (ignoresKey) {
    warnIgnoredIdempotencyKey(
      photon.output,
      values.idempotencyKey as string | undefined
    )
  }
  const scope = await scopeOf(operation, photon)
  const { path, query } = inputOf(operation, values, scope)
  const sent = await channelOf(photon, write, body, scope, values.yes)
  const { line, removalFee } = await lineOf(
    context as unknown as ConfirmingCommand,
    write,
    path,
    scope
  )
  const action = actionOf(
    operation,
    values,
    scope,
    sent === undefined
      ? undefined
      : `send ${sent.channel} in space ${sent.spaceId}`,
    line
  )
  const consequence =
    sent?.cost ?? removalFee ?? write.cost ?? write.consequence
  if (
    write.confirm &&
    !(await confirmRiskyAction(context as unknown as ConfirmingCommand, {
      action,
      ...(consequence === undefined ? {} : { consequence }),
      ...(scope === undefined ? {} : { scope })
    }))
  ) {
    cancelled(photon)
    return
  }
  await fillOrganization(operation, photon, path)
  const request = requestOf(path, query, body)
  // Read before the journal records the write, so a read that fails leaves
  // no record of a write the CLI never sent.
  const ifMatch = await ifMatchOf(photon.api, operation, request)
  const intent: GeneratedIntent = {
    apiOperation: operation.operationId,
    command: operation.command.join(' '),
    ...(write.deletes === true ? { deletes: true } : {}),
    ...(ifMatch === undefined ? {} : { ifMatch }),
    kind: 'generated',
    ...scopeIds(scope),
    replayPolicy: write.journal,
    request: request as GeneratedIntent['request']
  }
  let outcomeEvents: readonly string[] | undefined
  const send = async ({
    idempotencyKey,
    updateRemoteOperationId
  }: OperationExecutionContext) =>
    await photon.output.withLoading(
      `Waiting for Photon to ${action}…`,
      async () =>
        await sendWrite(
          photon.api,
          operation,
          request,
          idempotencyKey,
          values.wait !== false,
          updateRemoteOperationId,
          (events) => {
            outcomeEvents = events
          },
          ifMatch
        ),
      { nonInteractive: 'silent' }
    )
  const { result } = await withSteps(write, path, scope, async () =>
    write.unrecorded === true
      ? await photon.operations.unrecorded(intent, send)
      : await photon.operations.execute(
          intent,
          ignoresKey
            ? undefined
            : (values.idempotencyKey as string | undefined),
          send,
          write.view === undefined
            ? {}
            : { check: viewCommandOf(write.view, path, scope) }
        )
  )
  if (outcomeEvents === undefined) {
    presentDetail(photon, operation, result)
    if (write.succeeds !== undefined && !succeeded(write.succeeds, result)) {
      photon.setExitCode(1)
    }
    return
  }
  photon.output.success(result, acceptedInBackground(outcomeEvents))
}

// What a fire-and-forget 202 tells the person: the work goes on, and which
// events report how it ends.
const acceptedInBackground = (events: readonly string[]): string =>
  events.length === 0
    ? 'Photon accepted the request.'
    : `Photon accepted the request and finishes it in the background. A ${events.join(' or ')} event reports the outcome.`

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
    await fillOrganization(operation, photon, path)
    const call = async (pageQuery: Fields = {}): Promise<Fields> => {
      const request: Parameters<ApiService['call']>[0] = async (api, options) =>
        await operation.call(
          api,
          requestOf(path, { ...query, ...pageQuery }),
          options
        )
      return fieldsOf(
        asSent(
          responseBody(
            operation.anonymous === true
              ? await photon.api.callAnonymously(request)
              : await photon.api.call(request)
          )
        )
      )
    }

    if (operation.paging === undefined || pagination === undefined) {
      const result = await call()
      if (operation.items === undefined) {
        presentDetail(photon, operation, result)
      } else {
        presentItems(photon, operation, result, operation.items)
      }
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
    presentItems(photon, operation, result, itemKey, {
      command: context,
      inDocument: true,
      ...(scope === undefined ? {} : { scope }),
      token: result.nextPageToken
    })
  }
