import { randomUUID } from 'node:crypto'
import type { CommandRunner } from 'gunshi'
import type { ApiResponse, ApiService } from '../../api/service.ts'
import type { PhotonCommandServices } from '../../app/services.ts'
import { BUILD_CONFIG } from '../../build-config.ts'
import { apiHeaderName } from '../../core/api-version.ts'
import type { CliError } from '../../core/errors.ts'
import { invalidInput } from '../../core/validation.ts'
import { CLI_NAME } from '../../meta.ts'
import type { OperationExecutionContext } from '../../operation/service.ts'
import {
  type ApiIntent,
  validateIdempotencyKey
} from '../../operation/types.ts'
import { apiRoutes } from '../generated/routes.gen.ts'
import { parseJson, readSource, type Sources } from '../generated-run.ts'
import { cancelled, confirmRiskyAction } from '../helpers.ts'
import type { ApiParams } from './definition.ts'
import { routeFor } from './route.ts'

// Sends one request to a path on the API origin with the sign-in and prints
// the response as Photon sent it. It reads and checks all of its input
// first: the path, the headers, the fields and the --input body. A write
// then asks first when the operation its path matches would, or when it
// matches none, and is recorded in the operation journal.

type Fields = Record<string, unknown>
type Container = Fields | unknown[]

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
type Method = (typeof METHODS)[number]
type WriteMethod = ApiIntent['method']

const API_PREFIX = '/v1/'
const INTERNAL_PATH = '/v1/internal'
// Paths are checked against a base no request goes to.
const CHECK_ORIGIN = 'https://photon.invalid'
const EXAMPLE_PATH = '/v1/organizations'
const FILE_PREFIX = '@'
const INTEGER = /^-?\d+$/u
const FIELD_KEY = /^([^[\]=]+)((?:\[[^[\]]*\])*)$/u
const BRACKET = /\[([^[\]]*)\]/gu
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u
// What HTTP lets a header value hold: tabs, printable ASCII and Latin-1.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]*$/u
const PERCENT_ESCAPE = /%([0-9A-Fa-f]{2})/gu
// Node's fetch speaks HTTP/1.1, which --include's status line names.
const PROTOCOL = 'HTTP/1.1'
const UNMATCHED =
  'It matches no operation in the API contract this version of the CLI has, so it counts as destructive.'

const SIGNED_IN = `${CLI_NAME} api sends every request, with your sign-in, only to the API you are signed in to`
// Headers the CLI sets itself, and why --header can't.
const OWN_HEADERS: Readonly<Record<string, string>> = {
  authorization: `${CLI_NAME} api signs each request in with your stored sign-in, or with ${BUILD_CONFIG.apiTokenVariable}.`,
  host: `${SIGNED_IN}.`,
  'idempotency-key':
    'Give the key with --idempotency-key, which the operation journal records.'
}

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isMethod = (value: string): value is Method =>
  (METHODS as readonly string[]).includes(value)

const isWrite = (method: Method): method is WriteMethod =>
  method !== 'GET' && method !== 'HEAD'

const methodOf = (given: string | undefined, hasBody: boolean): Method => {
  if (given === undefined) {
    return hasBody ? 'POST' : 'GET'
  }
  const method = given.toUpperCase()
  if (!isMethod(method)) {
    throw invalidInput(
      '--method must be one of GET, HEAD, POST, PUT, PATCH or DELETE.'
    )
  }
  return method
}

// Whether a path is under /v1/internal once its percent escapes are decoded
// and its empty segments dropped, so an escaped letter, an escaped slash or a
// doubled one can't hide it.
const isInternal = (pathname: string): boolean => {
  const decoded = pathname.replace(PERCENT_ESCAPE, (_escape, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  )
  const segments = new URL(decoded, CHECK_ORIGIN).pathname
    .toLowerCase()
    .split('/')
    .filter((segment) => segment !== '')
  return `/${segments.slice(0, 2).join('/')}` === INTERNAL_PATH
}

/**
 * The path and query a request goes to. It must be a path under /v1/: a URL,
 * or a path that names a host, is refused, so the sign-in goes only to the
 * API origin. Production builds refuse /v1/internal/, which isn't public.
 */
export const requestPath = (value: string | undefined): string => {
  if (value === undefined || value === '') {
    throw invalidInput(
      `Give the API path, such as ${CLI_NAME} api ${EXAMPLE_PATH}.`
    )
  }
  if (URL.canParse(value)) {
    throw invalidInput(
      `${CLI_NAME} api takes a path, not a URL. ${SIGNED_IN}, so give the path alone, such as ${EXAMPLE_PATH}.`
    )
  }
  if (value.startsWith('//')) {
    throw invalidInput(
      `A path that starts with // names a host. ${SIGNED_IN}, so give the path alone, such as ${EXAMPLE_PATH}.`
    )
  }
  const url = new URL(value, CHECK_ORIGIN)
  if (
    !value.startsWith(API_PREFIX) ||
    url.origin !== CHECK_ORIGIN ||
    !url.pathname.startsWith(API_PREFIX)
  ) {
    throw invalidInput(
      `The path must start with ${API_PREFIX} and stay under it, such as ${EXAMPLE_PATH}.`
    )
  }
  if (BUILD_CONFIG.environment === 'production' && isInternal(url.pathname)) {
    throw invalidInput(
      `Paths under ${INTERNAL_PATH}/ aren't part of Photon's public API.`
    )
  }
  return `${url.pathname}${url.search}`
}

const headersOf = (
  values: readonly string[] | undefined
): Record<string, string> | undefined => {
  if (values === undefined || values.length === 0) {
    return
  }
  const headers: Record<string, string> = {}
  for (const header of values) {
    const at = header.indexOf(':')
    const name = header.slice(0, at).trim()
    const value = header.slice(at + 1).trim()
    if (at === -1 || !HEADER_NAME.test(name)) {
      throw invalidInput(
        '--header takes "Name: value", such as --header "Accept: application/json".'
      )
    }
    if (!HEADER_VALUE.test(value)) {
      throw invalidInput(
        `The --header value of ${name} can hold only printable ASCII and Latin-1 characters, with no line break.`
      )
    }
    const reason = OWN_HEADERS[name.toLowerCase()]
    if (reason !== undefined) {
      throw invalidInput(`--header can't set ${name}. ${reason}`)
    }
    headers[apiHeaderName(name)] = value
  }
  return headers
}

/** A field as given: its key, its value as text and as a JSON value. */
interface Field {
  readonly key: string
  readonly segments: readonly string[]
  readonly text: string
  /** undefined for `key[]`, an empty array. */
  readonly value: unknown
}

// The key's name, then one segment for each [name] or []: a[b][] is a, b, ''.
const segmentsOf = (flag: string, key: string): string[] => {
  const match = FIELD_KEY.exec(key)
  if (match === null) {
    throw invalidInput(
      `${flag} takes key=value, and a key is a name followed by any [name] or [], such as tags[]=urgent.`
    )
  }
  return [
    match[1] ?? '',
    ...[...(match[2] ?? '').matchAll(BRACKET)].map(([, name]) => name ?? '')
  ]
}

// gh api's -F: true, false, null and integers become JSON values, and @path
// or @- reads the value from a file or standard input.
const typedValue = async (
  photon: PhotonCommandServices,
  text: string,
  sources: Sources
): Promise<{ text: string; value: unknown }> => {
  if (text.startsWith(FILE_PREFIX)) {
    const read = await readSource(photon, '--field', text.slice(1), sources)
    return { text: read, value: read }
  }
  if (text === 'true' || text === 'false') {
    return { text, value: text === 'true' }
  }
  if (text === 'null') {
    return { text, value: null }
  }
  const number = Number(text)
  return INTEGER.test(text) && Number.isSafeInteger(number)
    ? { text, value: number }
    : { text, value: text }
}

const fieldOf = async (
  flag: '--field' | '--raw-field',
  given: string,
  convert: (text: string) => Promise<{ text: string; value: unknown }>
): Promise<Field> => {
  const at = given.indexOf('=')
  const key = at === -1 ? given : given.slice(0, at)
  const segments = segmentsOf(flag, key)
  if (at === -1) {
    if (segments.at(-1) !== '') {
      throw invalidInput(
        `${flag} takes key=value, such as ${flag} name=Support. Only key[] goes without a value, for an empty array.`
      )
    }
    return { key, segments, text: '', value: undefined }
  }
  return { key, segments, ...(await convert(given.slice(at + 1))) }
}

// gh api reads -f before -F, which matters only to arrays of objects.
const fieldsOf = async (
  photon: PhotonCommandServices,
  values: {
    readonly field?: string[] | undefined
    readonly rawField?: string[] | undefined
  },
  sources: Sources
): Promise<Field[]> => {
  const raw = values.rawField ?? []
  const typed = values.field ?? []
  const fields: Field[] = []
  for (const given of raw) {
    // biome-ignore lint/performance/noAwaitInLoops: fields keep the order they were given in.
    const field = await fieldOf('--raw-field', given, async (text) => ({
      text,
      value: text
    }))
    fields.push(field)
  }
  for (const given of typed) {
    // biome-ignore lint/performance/noAwaitInLoops: fields keep their order, and only one may read standard input.
    const field = await fieldOf('--field', given, (text) =>
      typedValue(photon, text, sources)
    )
    fields.push(field)
  }
  return fields
}

const own = (container: Fields, key: string): unknown =>
  Object.hasOwn(container, key) ? container[key] : undefined

const setOwn = (container: Fields, key: string, value: unknown): void => {
  Object.defineProperty(container, key, {
    configurable: true,
    enumerable: true,
    value,
    writable: true
  })
}

const conflict = (key: string): CliError =>
  invalidInput(
    `--field ${key} gives a key another field gave a different shape. Give each key one shape, or the whole body with --input.`
  )

// The array a key[] field fills: key[]=value appends the value, and
// key[][name]=value sets name on the array's last object, or starts a new
// object when that one already has name, as gh api does.
const placeInArray = (
  container: unknown[],
  rest: readonly string[],
  field: Field
): void => {
  const [next] = rest
  if (next === undefined) {
    if (field.value !== undefined) {
      container.push(field.value)
    }
    return
  }
  if (next === '') {
    throw invalidInput(
      `--field ${field.key} nests an array in an array, which fields can't give. Give the whole body with --input.`
    )
  }
  const last = container.at(-1)
  if (isFields(last) && !Object.hasOwn(last, next)) {
    place(last, rest, field)
    return
  }
  const item: Fields = {}
  container.push(item)
  place(item, rest, field)
}

// The object or array a nested key goes into: the one an earlier field made,
// or a new one.
const childOf = (existing: unknown, next: string, key: string): Container => {
  if (existing === undefined) {
    return next === '' ? [] : {}
  }
  if (next === '' ? Array.isArray(existing) : isFields(existing)) {
    return existing as Container
  }
  throw conflict(key)
}

// Puts a field's value at its key in the body, as gh api does: key[name]
// nests an object and key[] an array.
const place = (
  container: Container,
  segments: readonly string[],
  field: Field
): void => {
  const [segment = '', ...rest] = segments
  if (Array.isArray(container)) {
    placeInArray(container, rest, field)
    return
  }
  const [next] = rest
  const existing = own(container, segment)
  if (next === undefined) {
    if (typeof existing === 'object' && existing !== null) {
      throw conflict(field.key)
    }
    setOwn(container, segment, field.value)
    return
  }
  const child = childOf(existing, next, field.key)
  setOwn(container, segment, child)
  place(child, rest, field)
}

const bodyOf = (fields: readonly Field[]): Fields => {
  const body: Fields = {}
  for (const field of fields) {
    place(body, field.segments, field)
  }
  return body
}

// Fields on a request without a JSON body from them go into the query
// string, as gh api sends them.
const withQuery = (path: string, fields: readonly Field[]): string => {
  if (fields.length === 0) {
    return path
  }
  const query = new URLSearchParams(
    fields.map(({ key, text }): [string, string] => [key, text])
  ).toString()
  return `${path}${path.includes('?') ? '&' : '?'}${query}`
}

/** What a request sends: its method, path, headers and body. */
interface Request {
  readonly body?: unknown
  readonly headers?: Record<string, string>
  readonly method: Method
  readonly path: string
}

const requestOf = async (
  context: Parameters<CommandRunner<ApiParams>>[0]
): Promise<Request> => {
  const { photon } = context.extensions
  const { values } = context
  const sources: Sources = {}
  const path = requestPath(values.path)
  const headers = headersOf(values.header)
  const fields = await fieldsOf(photon, values, sources)
  const { input } = values
  const method = methodOf(
    values.method,
    fields.length > 0 || input !== undefined
  )
  const common = { ...(headers === undefined ? {} : { headers }), method }
  if (!isWrite(method)) {
    if (input !== undefined) {
      throw invalidInput(
        `A ${method} request has no body, so it can't take --input.`
      )
    }
    if (values.idempotencyKey !== undefined) {
      throw invalidInput(
        `A ${method} request changes nothing, so it takes no --idempotency-key.`
      )
    }
    return { ...common, path: withQuery(path, fields) }
  }
  if (input !== undefined) {
    return {
      ...common,
      body: parseJson(
        '--input',
        await readSource(photon, '--input', input, sources)
      ),
      path: withQuery(path, fields)
    }
  }
  return {
    ...common,
    ...(fields.length === 0 ? {} : { body: bodyOf(fields) }),
    path
  }
}

const initOf = (
  request: {
    readonly body?: unknown
    readonly headers?: Record<string, string> | undefined
    readonly method: string
  },
  idempotencyKey: string | undefined
): RequestInit => {
  const headers = new Headers(request.headers)
  if (request.body !== undefined && !headers.has('content-type')) {
    headers.set('content-type', 'application/json')
  }
  if (idempotencyKey !== undefined) {
    headers.set('idempotency-key', idempotencyKey)
  }
  return {
    headers,
    method: request.method,
    ...(request.body === undefined
      ? {}
      : { body: JSON.stringify(request.body) })
  }
}

// The response as Photon sent it; --include puts the status line and the
// headers first.
const print = (
  photon: PhotonCommandServices,
  response: ApiResponse,
  include: boolean
): void => {
  if (include) {
    photon.output.raw(
      [
        `${PROTOCOL} ${response.status.toString()} ${response.statusText}`.trimEnd(),
        ...[...response.headers].map(([name, value]) => `${name}: ${value}`),
        '',
        ''
      ].join('\n')
    )
  }
  if (response.body.length > 0) {
    photon.output.raw(response.body)
  }
}

// A replayed write's response as the operation's result: its JSON object, or
// the body under body when it is something else.
const resultOf = (body: string): object => {
  if (body.trim() === '') {
    return {}
  }
  try {
    const parsed = JSON.parse(body) as unknown
    return typeof parsed === 'object' && parsed !== null
      ? parsed
      : { body: parsed }
  } catch {
    return { body }
  }
}

/** Sends a write from the operation journal again, as it was sent. */
export const replayApi = async (
  api: ApiService,
  intent: ApiIntent,
  idempotencyKey: string | undefined
): Promise<object> => {
  const response = await api.send(
    intent.path,
    initOf(intent, idempotencyKey),
    intent.apiOperation
  )
  return resultOf(new TextDecoder().decode(response.body))
}

export const run: CommandRunner<ApiParams> = async (context) => {
  const { photon } = context.extensions
  const { values } = context
  const request = await requestOf(context)
  const { method } = request
  if (!isWrite(method)) {
    print(
      photon,
      await photon.api.send(request.path, initOf(request, undefined)),
      values.include
    )
    return
  }
  const { pathname } = new URL(request.path, CHECK_ORIGIN)
  const route = routeFor(apiRoutes, method.toLowerCase(), pathname)
  const action = `send ${method} ${request.path}${route === undefined ? '' : ` (${route.operationId})`}`
  if (
    (route === undefined || route.confirm) &&
    !(await confirmRiskyAction(context, {
      action,
      ...(route === undefined ? { consequence: UNMATCHED } : {})
    }))
  ) {
    cancelled(photon)
    return
  }
  const replayPolicy = route === undefined ? 'none' : route.journal
  const intent: ApiIntent = {
    ...(route === undefined ? {} : { apiOperation: route.operationId }),
    ...(request.body === undefined
      ? {}
      : { body: request.body as ApiIntent['body'] }),
    headers: {
      'Photon-Version': photon.rawApiVersion.date,
      ...request.headers
    },
    kind: 'api',
    method,
    path: request.path,
    replayPolicy
  }
  // The journal makes and keeps the key of an operation that takes one. A
  // POST to any other path still sends a key, given or new.
  const keyed = replayPolicy === 'keyed'
  const supplied = values.idempotencyKey
  let ownKey: string | undefined
  if (!keyed) {
    ownKey =
      supplied === undefined ? undefined : validateIdempotencyKey(supplied)
    ownKey ??= method === 'POST' ? randomUUID() : undefined
  }
  const send = async ({ idempotencyKey }: OperationExecutionContext) =>
    await photon.api.send(
      request.path,
      initOf(request, keyed ? idempotencyKey : ownKey),
      route?.operationId
    )
  const { result } =
    route?.unrecorded === true
      ? await photon.operations.unrecorded(intent, send)
      : await photon.operations.execute(
          intent,
          keyed ? supplied : undefined,
          send
        )
  print(photon, result, values.include)
}
