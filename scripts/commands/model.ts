import { isDeepStrictEqual } from 'node:util'
import { PHOTON_GLOBAL_OPTIONS } from '../../src/app/global-options.ts'
import type { ApiRoute } from '../../src/commands/api/route.ts'
import {
  fieldLabel,
  type GeneratedAccepted,
  type GeneratedArgument,
  type GeneratedAsync,
  type GeneratedGroup,
  type GeneratedOperation,
  type GeneratedOption,
  type GeneratedView,
  type GeneratedWrite,
  optionFlags
} from '../../src/commands/generated-command.ts'
import { MAXIMUM_PAGINATION_LIMIT } from '../../src/core/pagination.ts'
import {
  type Contract,
  type ContractOperation,
  type ContractParameter,
  type HttpMethod,
  isObject,
  type JsonObject
} from './contract.ts'
import type { NameTable, NameTableEntry } from './name-table.ts'

// Turns the contract and the name table into the commands to generate and
// the gaps to report. Nothing here reads or writes files.

/** A generated command as the generator writes it: the spec and its SDK calls. */
export interface PlannedOperation
  extends Omit<GeneratedOperation, 'call' | 'poll'> {
  /** The SDK function a 202's poller calls. */
  readonly pollSdk?: readonly string[]
  /** The SDK function: its namespaces, then its name. */
  readonly sdk: readonly string[]
}

export interface Plan {
  /** Problems that stop generation, such as a command name collision. */
  readonly errors: readonly string[]
  /** Each operation that isn't generated, with why. */
  readonly gaps: ReadonlyMap<string, readonly string[]>
  readonly generated: readonly PlannedOperation[]
  /** Groups the generated commands need that no hand-written command has. */
  readonly groups: readonly GeneratedGroup[]
  /** Every public operation in the contract. */
  readonly operationIds: readonly string[]
  /** Every write in the contract, for `photon api`. */
  readonly routes: readonly ApiRoute[]
  /** Writes that pass the check without all four risk marks. */
  readonly unmarked: readonly UnmarkedWrite[]
}

/** A write whose x-photon-behavior lacks some of the four risk marks. */
export interface UnmarkedWrite {
  /** The marks it lacks, which take MCP's defaults. */
  readonly missing: readonly string[]
  readonly operationId: string
}

/** The hand-written commands, which generated commands must not collide with. */
export interface HandWritten {
  /** Whether the words name a hand-written command, a group, or nothing. */
  readonly kind: (words: readonly string[]) => 'command' | 'group' | undefined
  /** Where the words moved, when they are an old name that only points to it. */
  readonly moved: (words: readonly string[]) => string | undefined
}

export interface PlanInput {
  readonly contract: Contract
  readonly handWritten: HandWritten
  readonly nameTable: NameTable
  /** The SDK function for each operationId: its namespaces, then its name. */
  readonly sdk: ReadonlyMap<string, readonly string[]>
}

const VERSION_SEGMENT = /^v\d+$/u
const PATH_PARAMETER = /^\{(.+)\}$/u
const ID_PATTERN = /^\^pho_[a-z]+_/u
const ID_FIELD = /Id$/u
const SUCCESS_STATUS = /^2\d\d$/u
const CENTS = /Cents$/u
const CENTS_DECIMAL = /CentsDecimal$/u
// The path segment before the parameter the current organization or project
// fills.
const SCOPE_SEGMENTS: Readonly<Record<string, 'organization' | 'project'>> = {
  organizations: 'organization',
  projects: 'project'
}
const PAGING_STYLES = ['page', 'cursor', 'after', 'before', 'offset']
const PAGE_TOKEN = 'pageToken'
const PAGE_SIZE = 'pageSize'
const DEFAULT_PAGE_SIZE_LIMIT = 100
const DEFAULT_COLUMN_COUNT = 6
const SHORT_WORD_LENGTH = 3
const LATIN_SINGULAR = /(?:ss|us|is|ics)$/u
const SIBILANT_PLURAL = /(?:sses|xes|ches|shes|uses)$/u
const WORD_BOUNDARY = /([a-z0-9])([A-Z])/gu
const ACRONYM_BOUNDARY = /([A-Z]+)([A-Z][a-z])/gu
const SCALAR_TYPES = ['boolean', 'integer', 'null', 'number', 'string']
const BACKTICK = '`'
// The headers the CLI's transport sends: Photon-Version always, and
// Idempotency-Key from --idempotency-key or the operation journal.
const OWNED_HEADERS: ReadonlySet<string> = new Set([
  'idempotency-key',
  'photon-version'
])
const IDEMPOTENCY_KEY = 'idempotency-key'
// A 202's body field that says whether the work runs, and its values while
// it does, as Photon's operations use them.
const STATUS_FIELDS = ['state', 'status']
const STATUS_CLASS = /^[1-5]XX$/u
// A Message is dispatched until its provider accepts or refuses it.
const RUNNING_VALUES = ['pending', 'running', 'dispatched']

/** The risk marks in x-photon-behavior, MCP's four tool annotations. */
export interface RiskMarks {
  readonly destructive: boolean
  readonly idempotent: boolean
  /** The marks the contract doesn't set, which take MCP's defaults. */
  readonly missing: readonly string[]
  readonly openWorld: boolean
  readonly readOnly: boolean
}

// MCP's default for a missing annotation: not read-only, destructive, not
// idempotent and open-world, so a write without marks confirms.
const MARK_DEFAULTS = {
  destructive: true,
  idempotent: false,
  openWorld: true,
  readOnly: false
} as const

/** How many risk marks there are: a write that lacks them all has none. */
export const RISK_MARK_COUNT = Object.keys(MARK_DEFAULTS).length

export const riskMarks = (behavior: JsonObject | undefined): RiskMarks => {
  const names = Object.keys(MARK_DEFAULTS) as (keyof typeof MARK_DEFAULTS)[]
  const mark = (name: keyof typeof MARK_DEFAULTS): boolean => {
    const value = behavior?.[name]
    return typeof value === 'boolean' ? value : MARK_DEFAULTS[name]
  }
  return {
    destructive: mark('destructive'),
    idempotent: mark('idempotent'),
    missing: names.filter((name) => typeof behavior?.[name] !== 'boolean'),
    openWorld: mark('openWorld'),
    readOnly: mark('readOnly')
  }
}

// Top-level path segments whose command group has another name in the CLI.
const TOP_LEVEL_GROUPS: Readonly<Record<string, string>> = {
  organizations: 'org'
}

/** A contract field's flag name: firstName is first-name. */
export const kebab = (name: string): string =>
  name
    .replace(WORD_BOUNDARY, '$1-$2')
    .replace(ACRONYM_BOUNDARY, '$1-$2')
    .replaceAll('_', '-')
    .toLowerCase()

/** Flags the CLI keeps for itself, which no contract field may take. */
export const RESERVED_FLAGS: ReadonlySet<string> = new Set([
  ...Object.entries(PHOTON_GLOBAL_OPTIONS).flatMap(([name, schema]) => {
    const flag = kebab(name)
    return 'negatable' in schema && schema.negatable === true
      ? [flag, `no-${flag}`]
      : [flag]
  }),
  'force',
  'help',
  'version',
  'y',
  'yes'
])

const LIST_FLAGS = ['limit', 'page-token']

const singular = (word: string): string => {
  const parts = word.split('-')
  const last = parts.at(-1) ?? word
  let one = last
  if (last.length <= SHORT_WORD_LENGTH || LATIN_SINGULAR.test(last)) {
    one = last
  } else if (last.endsWith('ies')) {
    one = `${last.slice(0, -3)}y`
  } else if (SIBILANT_PLURAL.test(last)) {
    one = last.slice(0, -2)
  } else if (last.endsWith('s')) {
    one = last.slice(0, -1)
  }
  return [...parts.slice(0, -1), one].join('-')
}

/**
 * The rule: the path gives the group, the method and shape the verb. A GET
 * is `list`, `view` or `count`; a POST on a collection `create`, and on an
 * action (`…/leave`) the action's name; a PATCH `edit`; a DELETE `delete`.
 * A PUT has no verb in the rule, so the name table gives its words.
 */
export const ruleCommand = (
  operation: ContractOperation,
  paged: boolean
): string[] | undefined => {
  const segments = operation.path
    .split('/')
    .filter((segment) => segment.length > 0 && !VERSION_SEGMENT.test(segment))
  const literals = segments.filter((segment) => !PATH_PARAMETER.test(segment))
  const last = segments.at(-1) ?? ''
  const group = (words: readonly string[]) =>
    words.map((word, index) =>
      index === 0 ? (TOP_LEVEL_GROUPS[word] ?? singular(word)) : singular(word)
    )
  const onItem = PATH_PARAMETER.test(last)
  switch (operation.method) {
    case 'delete':
      return [...group(literals), 'delete']
    case 'patch':
      return [...group(literals), 'edit']
    case 'post':
      if (onItem) {
        return
      }
      return singular(last) === last
        ? [...group(literals.slice(0, -1)), last]
        : [...group(literals), 'create']
    case 'put':
      return
    default:
      break
  }
  if (last === 'count') {
    return [...group(literals.slice(0, -1)), 'count']
  }
  if (onItem) {
    return [...group(literals), 'view']
  }
  const plural = singular(last) !== last
  return [...group(literals), paged || plural ? 'list' : 'view']
}

interface Scope {
  readonly kind: 'organization' | 'project'
  readonly name: string
  /** The organization's path parameter in a project's path that names both. */
  readonly organization?: string
}

// The path parameter that follows /organizations or /projects: the
// organization or project the command acts in, which comes from --org or
// --project, or the saved one. It counts when it's the first path parameter,
// and a project's after its organization's
// (`/organizations/{organizationId}/billing/projects/{projectId}/preview`)
// makes the project the scope, which gives the organization.
const scopeOf = (operation: ContractOperation): Scope | undefined => {
  const segments = operation.path.split('/')
  const index = segments.findIndex((segment) => PATH_PARAMETER.test(segment))
  const kind = SCOPE_SEGMENTS[segments[index - 1] ?? '']
  const name = PATH_PARAMETER.exec(segments[index] ?? '')?.[1]
  if (kind === undefined || name === undefined) {
    return
  }
  const projectIndex = segments.indexOf('projects', index + 1)
  const project = PATH_PARAMETER.exec(segments[projectIndex + 1] ?? '')?.[1]
  return kind === 'organization' &&
    projectIndex > index &&
    project !== undefined
    ? { kind: 'project', name: project, organization: name }
    : { kind, name }
}

const isScopeParameter = (
  scope: Scope | undefined,
  parameter: ContractParameter
): boolean =>
  parameter.in === 'path' &&
  (parameter.name === scope?.name || parameter.name === scope?.organization)

// A path ID is a positional argument: a path parameter with a `pho_…`
// pattern, or one whose name ends in Id, such as an OAuth client's clientId
// (`client_…`), which the hand-written oauth-client commands take as one too.
const isPathId = (parameter: ContractParameter): boolean => {
  const { pattern } = parameter.schema
  return (
    parameter.in === 'path' &&
    (ID_FIELD.test(parameter.name) ||
      (pattern !== undefined && ID_PATTERN.test(String(pattern))))
  )
}

interface OptionValue {
  readonly choices?: readonly string[]
  readonly multiple?: true
  readonly type: GeneratedOption['type']
}

// The flag type a parameter's schema takes, or undefined when it has none.
const optionValue = (
  contract: Contract,
  schema: JsonObject
): OptionValue | undefined => {
  if (
    Array.isArray(schema.enum) &&
    schema.enum.every((value) => typeof value === 'string')
  ) {
    return { choices: schema.enum as string[], type: 'enum' }
  }
  switch (schema.type) {
    case 'string':
      return { type: schema.format === 'date' ? 'date' : 'string' }
    case 'integer':
      return { type: 'integer' }
    case 'number':
      return { type: 'number' }
    case 'boolean':
      return { type: 'boolean' }
    case 'array': {
      const items = isObject(schema.items) ? contract.resolve(schema.items) : {}
      const item = optionValue(contract, items)
      return item === undefined ||
        item.multiple === true ||
        item.type === 'boolean'
        ? undefined
        : { ...item, multiple: true }
    }
    default:
      return
  }
}

const success = (operation: ContractOperation) =>
  Object.entries(operation.responses).find(([status]) => status.startsWith('2'))

const isPageParameter = (parameter: ContractParameter): boolean =>
  parameter.in === 'query' &&
  (parameter.name === PAGE_TOKEN || parameter.name === PAGE_SIZE)

// The parameters that become flags: query parameters other than paging, and
// path parameters that aren't the scope or an ID.
const flagParameters = (operation: ContractOperation) => {
  const scope = scopeOf(operation)
  return operation.parameters.filter(
    (parameter) =>
      (parameter.in === 'query' && !isPageParameter(parameter)) ||
      (parameter.in === 'path' &&
        !isScopeParameter(scope, parameter) &&
        !isPathId(parameter))
  )
}

// The request body's shapes: each variant of a body that's a choice of
// them (anyOf or oneOf), or else the body itself.
const bodyShapes = (
  contract: Contract,
  operation: ContractOperation
): JsonObject[] => {
  const schema = contract.jsonSchema(operation.requestBody)
  if (schema === undefined) {
    return []
  }
  const resolved = contract.resolve(schema)
  const variants = [resolved.anyOf, resolved.oneOf].find(Array.isArray)
  return variants === undefined ? [schema] : variants.filter(isObject)
}

// A body shape's top-level fields. A read-only property is the server's, so
// it's never sent.
const shapeFields = (
  contract: Contract,
  shape: JsonObject
): [string, JsonObject][] =>
  Object.entries(contract.properties(shape)).filter(
    ([, property]) => contract.resolve(property).readOnly !== true
  )

// The value a body shape gives a field, when the shape allows exactly one.
const constantOf = (
  contract: Contract,
  shape: JsonObject,
  field: string
): string | undefined => {
  const property = contract.properties(shape)[field]
  if (property === undefined) {
    return
  }
  const resolved = contract.resolve(property)
  if (typeof resolved.const === 'string') {
    return resolved.const
  }
  return Array.isArray(resolved.enum) &&
    resolved.enum.length === 1 &&
    typeof resolved.enum[0] === 'string'
    ? resolved.enum[0]
    : undefined
}

// The value each shape gives a field it requires, in the shapes' order, when
// every shape requires it and allows one value for it.
const constantsOf = (
  contract: Contract,
  shapes: readonly JsonObject[],
  field: string
): string[] | undefined => {
  const values = shapes.map((shape) =>
    contract.required(shape).has(field)
      ? constantOf(contract, shape, field)
      : undefined
  )
  return values.every((value) => value !== undefined) ? values : undefined
}

// The field a body that's a choice of shapes names its shape by, with the
// value each shape gives it, in the shapes' order. Every shape must require it
// and allow one value for it, so one flag can take it with the values as its
// choices. OpenAPI's discriminator names it. Without one, it's the one field
// whose value tells the shapes apart (a oneOf of two or more shapes that each
// require it with a value of their own), which JSON Schema validates the same
// way and TypeScript narrows a union by.
const discriminatorOf = (
  contract: Contract,
  operation: ContractOperation
): { field: string; values: string[] } | undefined => {
  const schema = contract.jsonSchema(operation.requestBody)
  if (schema === undefined) {
    return
  }
  const resolved = contract.resolve(schema)
  const shapes = bodyShapes(contract, operation)
  const { discriminator } = resolved
  if (isObject(discriminator)) {
    const field = discriminator.propertyName
    if (typeof field !== 'string') {
      return
    }
    const values = constantsOf(contract, shapes, field)
    return values === undefined ? undefined : { field, values }
  }
  if (!Array.isArray(resolved.oneOf) || shapes.length < 2) {
    return
  }
  const telling = Object.keys(contract.properties(shapes[0] ?? {})).flatMap(
    (field) => {
      const values = constantsOf(contract, shapes, field)
      return values !== undefined && new Set(values).size === values.length
        ? [{ field, values }]
        : []
    }
  )
  return telling.length === 1 ? telling[0] : undefined
}

// The request body's top-level fields, which become flags of a write: every
// shape's, each described as the first shape that has it describes it.
export const bodyFields = (
  contract: Contract,
  operation: ContractOperation
): Readonly<Record<string, JsonObject>> => {
  const fields: Record<string, JsonObject> = {}
  for (const shape of bodyShapes(contract, operation)) {
    for (const [field, property] of shapeFields(contract, shape)) {
      fields[field] ??= property
    }
  }
  return fields
}

// Fields two shapes give different values, which one flag can't take: the
// shapes may describe a field differently, but must take the same values. The
// discriminator is the exception: its flag takes each shape's value.
const differingFields = (
  contract: Contract,
  operation: ContractOperation
): string[] => {
  const values = new Map<string, JsonObject>()
  const differing = new Set<string>()
  const discriminator = discriminatorOf(contract, operation)?.field
  for (const shape of bodyShapes(contract, operation)) {
    for (const [field, property] of shapeFields(contract, shape)) {
      if (field === discriminator) {
        continue
      }
      const taken = { ...contract.resolve(property), description: undefined }
      const first = values.get(field)
      if (first === undefined) {
        values.set(field, taken)
      } else if (!isDeepStrictEqual(first, taken)) {
        differing.add(field)
      }
    }
  }
  return [...differing]
}

// Why the request body can't be flags: it isn't JSON, a shape of it isn't
// one JSON object, or its shapes take different values for a field.
const bodyReason = (
  contract: Contract,
  operation: ContractOperation
): string | undefined => {
  if (operation.requestBody === undefined) {
    return
  }
  if (contract.jsonSchema(operation.requestBody) === undefined) {
    return "the request body isn't JSON"
  }
  if (
    !bodyShapes(contract, operation).every((shape) =>
      isOneObject(contract, shape)
    )
  ) {
    return "the request body isn't one JSON object"
  }
  const differing = differingFields(contract, operation)
  return differing.length === 0
    ? undefined
    : `body shapes take different values for: ${differing.join(', ')}`
}

// One JSON object at the top of the body, so its fields can be flags.
const isOneObject = (contract: Contract, schema: JsonObject): boolean => {
  const resolved = contract.resolve(schema)
  return (
    resolved.anyOf === undefined &&
    resolved.oneOf === undefined &&
    (resolved.type === 'object' ||
      isObject(resolved.properties) ||
      Array.isArray(resolved.allOf))
  )
}

const runningValues = (
  contract: Contract,
  property: JsonObject | undefined
): string[] => {
  if (property === undefined) {
    return []
  }
  const resolved = contract.resolve(property)
  const values = [
    ...(Array.isArray(resolved.enum) ? resolved.enum : []),
    ...('const' in resolved ? [resolved.const] : [])
  ]
  return RUNNING_VALUES.filter((value) => values.includes(value))
}

// ADS-0004's fire-and-forget 202: x-photon-async on the response names the
// events that report the outcome ("event") or says none does ("none").
const asyncOf = (
  response: JsonObject | undefined
): GeneratedAsync | undefined => {
  const extension = response?.['x-photon-async']
  if (!isObject(extension)) {
    return
  }
  if (extension.outcome === 'none') {
    return { events: [] }
  }
  const { events } = extension
  if (
    extension.outcome === 'event' &&
    Array.isArray(events) &&
    events.length > 0 &&
    events.every((event) => typeof event === 'string')
  ) {
    return { events }
  }
}

const hasLocation = (response: JsonObject): boolean =>
  Object.keys(isObject(response.headers) ? response.headers : {}).some(
    (name) => name.toLowerCase() === 'location'
  )

// A 202 with no Location that ADS-0004 marks fire-and-forget.
const fireAndForgetOf = (
  operation: ContractOperation
): GeneratedAsync | undefined => {
  const response: JsonObject | undefined = operation.responses['202']
  return response === undefined || hasLocation(response)
    ? undefined
    : asyncOf(response)
}

// Why a 202 can't be generated: one with a Location the poller can't follow,
// or one with neither a Location nor ADS-0004's x-photon-async.
const acceptedReason = (
  contract: Contract,
  operation: ContractOperation
): string | undefined => {
  const accepted: JsonObject | undefined = operation.responses['202']
  if (accepted === undefined) {
    return
  }
  if (hasLocation(accepted)) {
    return followOf(contract, operation)?.reason
  }
  if (fireAndForgetOf(operation) === undefined) {
    return '202 without Location'
  }
}

interface Follow {
  readonly accepted?: GeneratedAccepted
  readonly monitor?: ContractOperation
  readonly reason?: string
}

interface Monitor {
  readonly holder?: string
  readonly operation: ContractOperation
}

// The schema an allOf extends: its first part, a reference the other parts
// constrain, as SetSpaceTypingResponse constrains a Message.
const baseOf = (contract: Contract, schema: unknown): string | undefined => {
  const { allOf } = contract.resolve(schema)
  const base = Array.isArray(allOf) ? allOf[0] : undefined
  return isObject(base) && typeof base.$ref === 'string' ? base.$ref : undefined
}

// The GETs that can be what a 202's Location names: the response is the
// 202's schema, has it as a oneOf or anyOf variant, extends the same schema,
// as getMessage's PlatformMessage and setSpaceTyping's 202 both extend a
// Message, or holds it in one top-level field, as GetOperationResponse holds
// an Operation.
const monitorsOf = (contract: Contract, ref: string): Monitor[] => {
  const base = baseOf(contract, { $ref: ref })
  return contract.operations().flatMap((operation): Monitor[] => {
    const schema =
      operation.method === 'get'
        ? contract.jsonSchema(success(operation)?.[1])
        : undefined
    if (schema === undefined) {
      return []
    }
    const resolved = contract.resolve(schema)
    const variants = [resolved.oneOf, resolved.anyOf].flatMap((list) =>
      Array.isArray(list) ? list : []
    )
    if (
      schema.$ref === ref ||
      variants.some((variant) => isObject(variant) && variant.$ref === ref) ||
      (base !== undefined && baseOf(contract, schema) === base)
    ) {
      return [{ operation }]
    }
    const holders = Object.entries(contract.properties(schema)).filter(
      ([, property]) => property.$ref === ref
    )
    const [holder] = holders
    return holder === undefined || holders.length > 1
      ? []
      : [{ holder: holder[0], operation }]
  })
}

// How a 202 is followed: its body's state or status, which its schema
// requires, says whether the work still runs, and the one GET that returns
// it is what its Location names. The values that say it runs come from the
// 202's schema and from the GET's other variants, which can run as well.
const followOf = (
  contract: Contract,
  operation: ContractOperation
): Follow | undefined => {
  const response: JsonObject | undefined = operation.responses['202']
  if (response === undefined) {
    return
  }
  const schema = contract.jsonSchema(response)
  const properties = schema === undefined ? {} : contract.properties(schema)
  const field = STATUS_FIELDS.find(
    (name) => runningValues(contract, properties[name]).length > 0
  )
  if (field === undefined) {
    return {
      reason:
        'its 202 response has no state or status that says the work is running'
    }
  }
  if (!contract.required(schema).has(field)) {
    return {
      reason: `its 202 response doesn't require ${field}, so a response without it can't say whether the work is running`
    }
  }
  const ref = schema?.$ref
  const monitors = typeof ref === 'string' ? monitorsOf(contract, ref) : []
  const [monitor] = monitors
  if (monitor === undefined || monitors.length > 1) {
    return {
      reason:
        "no one GET operation returns its 202 response, so its Location can't be followed"
    }
  }
  const work = contract.resolve(
    contract.jsonSchema(success(monitor.operation)?.[1]) ?? {}
  )
  const variants = [work.oneOf, work.anyOf].flatMap((list) =>
    Array.isArray(list) ? list : []
  )
  const running = new Set(
    [
      properties[field],
      ...variants.map((variant) => contract.properties(variant)[field])
    ].flatMap((property) => runningValues(contract, property))
  )
  const statuses = Object.entries(operation.responses)
    .filter(
      ([status, other]) =>
        SUCCESS_STATUS.test(status) &&
        status !== '202' &&
        contract.jsonSchema(other)?.$ref === ref
    )
    .map(([status]) => Number(status))
  return {
    accepted: {
      field,
      ...(monitor.holder === undefined ? {} : { holder: monitor.holder }),
      path: monitor.operation.path,
      pending: RUNNING_VALUES.filter((value) => running.has(value)),
      ...(statuses.length === 0 ? {} : { statuses })
    },
    monitor: monitor.operation
  }
}

interface Check {
  readonly paged: boolean
  readonly reasons: string[]
}

// Paging takes pageToken and pageSize together, and only a GET pages.
const pagingReason = (
  names: ReadonlySet<string>,
  method: string
): string | undefined => {
  const otherStyles = PAGING_STYLES.filter((style) => names.has(style))
  if (otherStyles.length > 0) {
    return `paging: query parameter ${otherStyles.join(', ')} (use pageToken and pageSize)`
  }
  if (names.has(PAGE_TOKEN) !== names.has(PAGE_SIZE)) {
    return 'paging: pageToken and pageSize go together'
  }
  if (names.has(PAGE_TOKEN) && method !== 'get') {
    return `paging: pageToken and pageSize on a ${method.toUpperCase()}, and only a GET pages`
  }
}

// The generator's check: every flag described, pageToken paging on a GET
// only, a 202 the poller can follow, a JSON success response, a flag type
// for every parameter, one JSON object as the request body, and no required
// header the CLI doesn't send.
export const check = (
  contract: Contract,
  operation: ContractOperation
): Check => {
  const reasons: string[] = []
  const query = operation.parameters.filter(
    ({ in: location }) => location === 'query'
  )
  const names = new Set(query.map(({ name }) => name))
  const paging = pagingReason(names, operation.method)
  if (paging !== undefined) {
    reasons.push(paging)
  }
  const flags = flagParameters(operation)
  const undescribed = [
    ...flags
      .filter(({ description }) => description === undefined)
      .map(({ name }) => name),
    ...Object.entries(bodyFields(contract, operation))
      .filter(([, schema]) => contract.description(schema) === undefined)
      .map(([name]) => name)
  ]
  if (undescribed.length > 0) {
    reasons.push(`undescribed flags: ${undescribed.join(', ')}`)
  }
  const unsupported = flags
    .filter(({ schema }) => optionValue(contract, schema) === undefined)
    .map(({ name }) => name)
  if (unsupported.length > 0) {
    reasons.push(`no flag type for: ${unsupported.join(', ')}`)
  }
  const accepted = acceptedReason(contract, operation)
  if (accepted !== undefined) {
    reasons.push(accepted)
  }
  const unsent = operation.parameters
    .filter(
      (parameter) =>
        parameter.in === 'header' &&
        parameter.required &&
        !OWNED_HEADERS.has(parameter.name.toLowerCase())
    )
    .map(({ name }) => name)
  if (unsent.length > 0) {
    reasons.push(
      `needs the ${unsent.join(', ')} header, which the CLI doesn't send`
    )
  }
  const body = bodyReason(contract, operation)
  if (body !== undefined) {
    reasons.push(body)
  }
  const [successStatus, successResponse] = success(operation) ?? [
    '2xx',
    undefined
  ]
  // A 204, and ADS-0004's fire-and-forget 202, need no body: there's
  // nothing to show but that Photon took the request.
  const bodiless =
    successStatus === '204' ||
    (successStatus === '202' && fireAndForgetOf(operation) !== undefined)
  if (!bodiless && contract.jsonSchema(successResponse) === undefined) {
    reasons.push(`${successStatus} response has no JSON body`)
  }
  return { paged: names.has(PAGE_TOKEN) && names.has(PAGE_SIZE), reasons }
}

const isScalar = (contract: Contract, schema: JsonObject): boolean => {
  const types = [contract.resolve(schema).type].flat()
  return (
    types.every((type) => SCALAR_TYPES.includes(String(type))) &&
    types.some((type) => type !== 'null')
  )
}

interface Built {
  readonly errors: string[]
  readonly operation?: PlannedOperation
}

type Written =
  | { readonly errors: string[] }
  | { readonly pollSdk?: readonly string[]; readonly write?: GeneratedWrite }

// The methods of an update or a replace. ADS-0009 marks every one that
// changes something destructive, because it overwrites.
const UPDATE_METHODS: ReadonlySet<HttpMethod> = new Set(['patch', 'put'])

/**
 * Why a write asks first, each as a phrase: open-world by its risk marks,
 * destructive on anything but an update or a replace (`PATCH` or `PUT`), or
 * a charge the name table marks. None when it's read-only, or when nothing
 * calls for a question. An update doesn't ask for overwriting alone, as in
 * gh, gcloud and Stripe's CLI; a delete does. The generated writes,
 * `photon api` and the check of the hand-written writes all take it from
 * here.
 */
export const questionReasons = (
  operation: ContractOperation,
  entry: NameTableEntry | undefined
): string[] => {
  const marks = riskMarks(operation.behavior)
  if (marks.readOnly) {
    return []
  }
  return [
    ...(marks.openWorld ? ['open-world'] : []),
    ...(marks.destructive && !UPDATE_METHODS.has(operation.method)
      ? [`destructive on ${operation.method.toUpperCase()}`]
      : []),
    ...(entry?.confirm === true ? ['a charge the name table marks'] : [])
  ]
}

const confirms = (
  operation: ContractOperation,
  entry: NameTableEntry | undefined
): boolean => questionReasons(operation, entry).length > 0

// The contract's name for an operation's Idempotency-Key header.
const idempotencyKeyOf = (operation: ContractOperation): string | undefined =>
  operation.parameters.find(
    (parameter) =>
      parameter.in === 'header' &&
      parameter.name.toLowerCase() === IDEMPOTENCY_KEY
  )?.name

// How a write may be replayed: with the same key when it takes one; without
// one when it changes nothing, or changes it the same way every time; or not
// at all.
const journalOf = (
  operation: ContractOperation,
  marks: RiskMarks
): GeneratedWrite['journal'] => {
  if (idempotencyKeyOf(operation) !== undefined) {
    return 'keyed'
  }
  return marks.idempotent || marks.readOnly ? 'natural' : 'none'
}

// A DELETE the journal replays without a key, whose replay counts a 404 as
// done.
const deletesOf = (
  operation: ContractOperation,
  journal: GeneratedWrite['journal']
): Pick<GeneratedWrite, 'deletes'> =>
  operation.method === 'delete' && journal === 'natural'
    ? { deletes: true }
    : {}

/** A write as `photon api` matches a request to it. */
const routeOf = (
  input: PlanInput,
  operation: ContractOperation,
  method: ApiRoute['method']
): ApiRoute => {
  const marks = riskMarks(operation.behavior)
  return {
    confirm: confirms(
      operation,
      input.nameTable.operations[operation.operationId]
    ),
    journal: journalOf(operation, marks),
    method,
    operationId: operation.operationId,
    path: operation.path,
    ...(input.nameTable.operations[operation.operationId]?.unrecorded ===
      true && idempotencyKeyOf(operation) === undefined
      ? { unrecorded: true }
      : {})
  }
}

// What the name table says a write's question names: the channel of a send,
// the cost of a charge, the line a release releases, or the removal fee
// quoted on that line. Each needs a write that asks, and the field it names.
const questionErrors = (
  contract: Contract,
  operation: ContractOperation,
  entry: NameTableEntry,
  shapes: readonly JsonObject[]
): string[] => {
  const { channel, consequence, cost, line, removalFee } = entry
  const named = Object.entries({ channel, consequence, cost, line, removalFee })
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
  if (named.length > 0 && !confirms(operation, entry)) {
    return named.map(
      (key) =>
        `the name table names its ${key}, but it never asks, so no question names it.`
    )
  }
  if (consequence !== undefined && cost !== undefined) {
    return [
      'the name table names both its cost and its consequence, but its question says one.'
    ]
  }
  if (
    line !== undefined &&
    !operation.parameters.some(
      (parameter) => parameter.in === 'path' && parameter.name === line
    )
  ) {
    return [`the name table's line field ${line} isn't a path parameter.`]
  }
  if (removalFee !== undefined && line === undefined) {
    return [
      'the name table marks its removal fee, but names no line field to read it from.'
    ]
  }
  if (
    channel !== undefined &&
    !shapes.every((shape) =>
      shapeFields(contract, shape).some(([field]) => field === channel)
    )
  ) {
    return [
      `the name table's channel field ${channel} isn't in every shape of its request body.`
    ]
  }
  return []
}

// The values a response field takes in any of the shapes that have it: its
// const or enum values, and its JSON types, where its schemas name them.
const fieldValues = (
  contract: Contract,
  properties: readonly JsonObject[]
): { types: Set<unknown>; values?: Set<unknown> } => {
  const resolved = properties.map((property) => contract.resolve(property))
  const listed = resolved.map((property) => {
    if ('const' in property) {
      return [property.const]
    }
    return Array.isArray(property.enum) ? property.enum : undefined
  })
  return {
    types: new Set(
      resolved.flatMap(({ type }) => (Array.isArray(type) ? type : [type]))
    ),
    ...(listed.every((values) => values !== undefined)
      ? { values: new Set(listed.flat()) }
      : {})
  }
}

// Why a value the name table's succeeds gives a response field can't match
// it: a status class needs an integer, a listed value one the field takes,
// and any other value a field of its JSON type.
const succeedsValueError = (
  field: string,
  value: boolean | string,
  { types, values }: { types: Set<unknown>; values?: Set<unknown> }
): string | undefined => {
  if (typeof value === 'string' && STATUS_CLASS.test(value)) {
    return types.has('integer')
      ? undefined
      : `the name table's succeeds field ${field} takes a status class, but isn't an integer.`
  }
  if (values !== undefined) {
    return values.has(value)
      ? undefined
      : `the name table's succeeds field ${field} is never ${String(value)} in its response.`
  }
  return types.has(undefined) || types.has(typeof value)
    ? undefined
    : `the name table's succeeds field ${field} isn't a ${typeof value} in its response.`
}

// Whether one response shape has every field the name table's succeeds names,
// each able to take the value it gives. The response's own fields count in
// each of its shapes.
const satisfiedBy = (
  contract: Contract,
  response: JsonObject,
  shape: JsonObject,
  succeeds: Readonly<Record<string, boolean | string>>
): boolean => {
  const properties = {
    ...contract.properties(response),
    ...contract.properties(shape)
  }
  return Object.entries(succeeds).every(([field, value]) => {
    const property = properties[field]
    return (
      property !== undefined &&
      succeedsValueError(field, value, fieldValues(contract, [property])) ===
        undefined
    )
  })
}

// The response fields the name table's succeeds names: at least one, each a
// field of the success response or of one of its shapes that can take the
// value it gives, and one shape takes them all at once. A 202 says only that
// Photon accepted the work, so an operation that can answer one takes none.
const succeedsErrors = (
  contract: Contract,
  operation: ContractOperation,
  entry: NameTableEntry
): string[] => {
  if (entry.succeeds === undefined) {
    return []
  }
  const [status, response] = success(operation) ?? []
  if (status === '202') {
    return [
      'the name table says what its response means when it succeeds, but it answers 202, which says only that Photon accepted it.'
    ]
  }
  const accepted: JsonObject | undefined = operation.responses['202']
  if (accepted !== undefined) {
    return [
      'the name table says what its response means when it succeeds, but it can also answer 202, which says only that Photon accepted it.'
    ]
  }
  const schema = contract.jsonSchema(response)
  const resolved = schema === undefined ? {} : contract.resolve(schema)
  const variants = (
    [resolved.anyOf, resolved.oneOf].find(Array.isArray) ?? []
  ).filter(isObject)
  const shapes = [schema, ...variants].filter(isObject)
  const { succeeds } = entry
  if (Object.keys(succeeds).length === 0) {
    return [
      "the name table's succeeds names no response field, so every response would count as success."
    ]
  }
  const errors = Object.entries(succeeds).flatMap(([field, value]) => {
    const properties = shapes
      .map((shape) => contract.properties(shape)[field])
      .filter((property) => property !== undefined)
    if (properties.length === 0) {
      return [`the name table's succeeds field ${field} isn't in its response.`]
    }
    const error = succeedsValueError(
      field,
      value,
      fieldValues(contract, properties)
    )
    return error === undefined ? [] : [error]
  })
  if (
    errors.length > 0 ||
    schema === undefined ||
    variants.length === 0 ||
    variants.some((shape) => satisfiedBy(contract, schema, shape, succeeds))
  ) {
    return errors
  }
  return [
    `no shape of its response has every value the name table's succeeds gives (${Object.keys(succeeds).join(', ')}), so the command could never succeed.`
  ]
}

const ERROR_STATUS = /^[45]/u
const STEP_FIELD = /\{([^}]+)\}/gu

// The problem codes the operation answers with: the codes its error
// responses' problems, or their shapes, can have.
const problemCodes = (
  contract: Contract,
  operation: ContractOperation
): Set<unknown> =>
  new Set(
    Object.entries(operation.responses)
      .filter(([status]) => ERROR_STATUS.test(status))
      .flatMap(([, response]) => {
        const schema = contract.jsonSchema(response)
        if (schema === undefined) {
          return []
        }
        const resolved = contract.resolve(schema)
        const variants =
          [resolved.anyOf, resolved.oneOf].find(Array.isArray) ?? []
        return [schema, ...variants].flatMap((shape) =>
          Object.entries(contract.properties(shape))
            .filter(([name]) => name === 'code')
            .flatMap(([, code]) => [
              ...(fieldValues(contract, [code]).values ?? [])
            ])
        )
      })
  )

// The name table's steps: each for a problem code the operation answers
// with, and each `{field}` in a step's command a path parameter.
const stepsErrors = (
  contract: Contract,
  operation: ContractOperation,
  entry: NameTableEntry
): string[] => {
  if (entry.steps === undefined) {
    return []
  }
  const codes = problemCodes(contract, operation)
  const path = new Set(
    operation.parameters
      .filter((parameter) => parameter.in === 'path')
      .map((parameter) => parameter.name)
  )
  return Object.entries(entry.steps).flatMap(([code, steps]) => [
    ...(codes.has(code)
      ? []
      : [
          `the name table gives steps for ${code}, which its contract never answers with.`
        ]),
    ...steps.flatMap((step) =>
      [...step.run.matchAll(STEP_FIELD)]
        .map(([, field]) => field)
        .filter((field) => field === undefined || !path.has(field))
        .map(
          (field) =>
            `the name table's step for ${code} names {${String(field)}}, which isn't a path parameter.`
        )
    )
  ])
}

// The refusal the production test expects: one the operation answers with,
// for a command the test runs rather than skips for what it needs.
const expectErrorErrors = (
  contract: Contract,
  operation: ContractOperation,
  entry: NameTableEntry
): string[] => {
  const code = entry.expectError
  if (code === undefined) {
    return []
  }
  return [
    ...(problemCodes(contract, operation).has(code)
      ? []
      : [
          `the name table expects the production test to get ${code}, which its contract never answers with.`
        ]),
    ...(entry.needs === undefined
      ? []
      : [
          'the name table expects the production test to get its error, but also skips it there for what it needs.'
        ])
  ]
}

// What the name table says about the command in the production test: the
// refusal it expects there, or what the test's new project lacks for it.
const productionTestMarks = ({
  expectError,
  needs
}: NameTableEntry): Pick<GeneratedOperation, 'expectError' | 'needs'> => ({
  ...(expectError === undefined ? {} : { expectError }),
  ...(needs === undefined ? {} : { needs })
})

// A write without a journal record has no key to keep in one.
const unrecordedErrors = (
  operation: ContractOperation,
  entry: NameTableEntry
): string[] =>
  entry.unrecorded === true && idempotencyKeyOf(operation) !== undefined
    ? [
        'the name table marks it unrecorded, but it takes Idempotency-Key, which its journal record holds.'
      ]
    : []

// A write's key: the contract's name for its Idempotency-Key header, or,
// where the contract dropped the header, a hidden --idempotency-key that the
// command ignores.
const keyOf = (
  operation: ContractOperation,
  entry: NameTableEntry
): Pick<GeneratedWrite, 'idempotencyKey' | 'ignoredIdempotencyKey'> => {
  const idempotencyKey = idempotencyKeyOf(operation)
  if (idempotencyKey !== undefined) {
    return { idempotencyKey }
  }
  return entry.ignoredIdempotencyKey === true
    ? { ignoredIdempotencyKey: true }
    : {}
}

const keyErrors = (
  operation: ContractOperation,
  entry: NameTableEntry
): string[] =>
  entry.ignoredIdempotencyKey === true &&
  idempotencyKeyOf(operation) !== undefined
    ? [
        'the name table marks its --idempotency-key ignored, but its contract takes Idempotency-Key.'
      ]
    : []

// A read needs nothing a write does, and the name table gives it nothing a
// write takes.
const readOf = (entry: NameTableEntry): Written => {
  const errors = [
    ...(entry.succeeds === undefined
      ? []
      : [
          'the name table says what its response means when it succeeds, but it is a read, which always succeeds when Photon answers.'
        ]),
    ...(entry.steps === undefined
      ? []
      : [
          "the name table gives it steps for an error, but it is a read, and only a write's error takes them."
        ]),
    ...(entry.unrecorded === undefined
      ? []
      : [
          'the name table marks it unrecorded, but it is a read, which the operation journal never records.'
        ])
  ]
  return errors.length === 0 ? {} : { errors }
}

// What the name table says about a write's outcome: the steps its errors add,
// the response that means it worked, and whether it keeps a journal record.
const outcomeMarks = ({
  steps,
  succeeds,
  unrecorded
}: NameTableEntry): Pick<
  GeneratedWrite,
  'steps' | 'succeeds' | 'unrecorded'
> => ({
  ...(steps === undefined ? {} : { steps }),
  ...(succeeds === undefined ? {} : { succeeds }),
  ...(unrecorded === undefined ? {} : { unrecorded })
})

// What a write needs: whether it asks first, its Idempotency-Key, its
// journal record, its body, and how its 202 is followed. A read needs none.
const writeOf = (
  input: PlanInput,
  operation: ContractOperation,
  entry: NameTableEntry
): Written => {
  if (operation.method === 'get') {
    return readOf(entry)
  }
  const marks = riskMarks(operation.behavior)
  if (marks.readOnly && entry.confirm === true) {
    return {
      errors: [
        'the name table marks it confirm, but its risk marks say read-only, which never confirms.'
      ]
    }
  }
  const follow = followOf(input.contract, operation)
  const monitor = follow?.monitor
  const pollSdk =
    monitor === undefined ? undefined : input.sdk.get(monitor.operationId)
  if (monitor !== undefined && pollSdk === undefined) {
    return {
      errors: [
        `the installed public SDK has no function for ${monitor.operationId}, which its 202 is followed through.`
      ]
    }
  }
  const { requestBody } = operation
  const shapes = bodyShapes(input.contract, operation)
  const discriminator = discriminatorOf(input.contract, operation)
  const errors = [
    ...keyErrors(operation, entry),
    ...questionErrors(input.contract, operation, entry, shapes),
    ...stepsErrors(input.contract, operation, entry),
    ...succeedsErrors(input.contract, operation, entry),
    ...unrecordedErrors(operation, entry)
  ]
  if (errors.length > 0) {
    return { errors }
  }
  const { channel, consequence, cost, line, removalFee } = entry
  const fireAndForget = fireAndForgetOf(operation)
  const journal = journalOf(operation, marks)
  return {
    ...(pollSdk === undefined ? {} : { pollSdk }),
    write: {
      ...(follow?.accepted === undefined ? {} : { accepted: follow.accepted }),
      ...(fireAndForget === undefined ? {} : { async: fireAndForget }),
      ...(requestBody === undefined
        ? {}
        : { body: requestBody.required === true ? 'required' : 'optional' }),
      ...(channel === undefined ? {} : { channel }),
      confirm: confirms(operation, entry),
      ...(consequence === undefined ? {} : { consequence }),
      ...(cost === undefined ? {} : { cost }),
      ...deletesOf(operation, journal),
      ...keyOf(operation, entry),
      journal,
      ...(line === undefined ? {} : { line }),
      ...(removalFee === undefined ? {} : { removalFee }),
      ...(shapes.length > 1 || discriminator !== undefined
        ? {
            shapes: shapes.map((shape, index) => ({
              fields: shapeFields(input.contract, shape).map(
                ([field]) => field
              ),
              required: [...input.contract.required(shape)],
              ...(discriminator === undefined
                ? {}
                : {
                    values: {
                      [discriminator.field]: discriminator.values[index] ?? ''
                    }
                  })
            }))
          }
        : {}),
      ...outcomeMarks(entry)
    }
  }
}

interface Inputs {
  readonly args: GeneratedArgument[]
  readonly options: GeneratedOption[]
}

const optionOf = (
  contract: Contract,
  parameter: ContractParameter,
  name: string
): GeneratedOption => {
  const pattern = String(parameter.schema.pattern ?? '')
  const value = optionValue(contract, parameter.schema) ?? { type: 'string' }
  return {
    ...(value.choices === undefined ? {} : { choices: value.choices }),
    description: parameter.description ?? '',
    field: parameter.name,
    in: parameter.in === 'path' ? 'path' : 'query',
    ...lengthOf(contract, value, parameter.schema),
    ...(value.multiple === undefined ? {} : { multiple: true }),
    name,
    ...(ID_PATTERN.test(pattern) ? { pattern } : {}),
    ...(parameter.required || parameter.in === 'path'
      ? { required: true }
      : {}),
    type: value.type
  }
}

const SCALAR_FLAG_TYPES = ['boolean', 'integer', 'number', 'string'] as const

// A string flag's length bounds from the contract, a nullable field's from
// its string member, which the flag and --input check before the request. A
// minimum of 0 bounds nothing.
const lengthOf = (
  contract: Contract,
  value: OptionValue,
  schema: JsonObject
): { maxLength?: number; minLength?: number } => {
  if (value.type !== 'string' || value.multiple === true) {
    return {}
  }
  const whole = contract.resolve(schema)
  const resolved = nonNullMember(contract, whole) ?? whole
  const maxLength = Number(resolved.maxLength)
  const minLength = Number(resolved.minLength)
  return {
    ...(Number.isSafeInteger(maxLength) && maxLength >= 0 ? { maxLength } : {}),
    ...(Number.isSafeInteger(minLength) && minLength > 0 ? { minLength } : {})
  }
}

// A nullable field's one other member, when the schema is anyOf or oneOf
// with null: its flag takes that member's value, and its --clear- flag or
// --input sends null.
const nonNullMember = (
  contract: Contract,
  schema: JsonObject
): JsonObject | undefined => {
  const members = schema.anyOf ?? schema.oneOf
  if (!Array.isArray(members) || members.length !== 2) {
    return
  }
  const others = members
    .map((member) => contract.resolve(member))
    .filter((member) => member.type !== 'null')
  return others.length === 1 ? others[0] : undefined
}

// Whether a body field takes null as well as its own type.
const takesNull = (contract: Contract, field: JsonObject): boolean =>
  nonNullMember(contract, field) !== undefined ||
  [field.type].flat().includes('null')

// A body field's flag type: a scalar's own, or JSON for anything nested.
const bodyValue = (contract: Contract, field: JsonObject): OptionValue => {
  const schema = nonNullMember(contract, field) ?? field
  if (
    Array.isArray(schema.enum) &&
    schema.enum.every((value) => typeof value === 'string')
  ) {
    return { choices: schema.enum as string[], type: 'enum' }
  }
  const types = [schema.type]
    .flat()
    .filter((name) => name !== undefined && name !== 'null')
  const type = SCALAR_FLAG_TYPES.find((scalar) => scalar === types[0])
  return type === undefined ||
    types.length > 1 ||
    schema.anyOf !== undefined ||
    schema.oneOf !== undefined
    ? { type: 'json' }
    : { type }
}

// The discriminator's description: each shape describes its own value, so
// the flag's help gives every shape's description, after the value it
// describes.
const shapeDescriptions = (
  contract: Contract,
  operation: ContractOperation,
  discriminator: { readonly field: string; readonly values: string[] }
): string =>
  [
    ...new Set(
      bodyShapes(contract, operation).flatMap((shape, index) => {
        const property = contract.properties(shape)[discriminator.field]
        const description =
          property === undefined ? undefined : contract.description(property)
        const value = discriminator.values[index]
        if (description === undefined) {
          return []
        }
        return [value === undefined ? description : `${value}: ${description}`]
      })
    )
  ].join(' ')

const bodyOptions = (
  contract: Contract,
  operation: ContractOperation,
  flagNames: Readonly<Record<string, string>>
): GeneratedOption[] => {
  const [first, ...others] = bodyShapes(contract, operation).map((shape) =>
    contract.required(shape)
  )
  const discriminator = discriminatorOf(contract, operation)
  // The discriminator is never required of the flags: the command fills it
  // in from the one shape the other flags fit.
  const required = new Set(
    [...(first ?? [])].filter(
      (field) =>
        field !== discriminator?.field &&
        others.every((names) => names.has(field))
    )
  )
  return Object.entries(bodyFields(contract, operation)).map(
    ([field, property]) => {
      const resolved = contract.resolve(property)
      const value: OptionValue =
        field === discriminator?.field
          ? { choices: [...new Set(discriminator.values)], type: 'enum' }
          : bodyValue(contract, resolved)
      const maxItems = Number(resolved.maxItems)
      const pattern = String(resolved.pattern ?? '')
      const nullable = value.type !== 'json' && takesNull(contract, resolved)
      return {
        ...(value.choices === undefined ? {} : { choices: value.choices }),
        description:
          field === discriminator?.field
            ? shapeDescriptions(contract, operation, discriminator)
            : (contract.description(property) ?? ''),
        field,
        in: 'body',
        ...(Number.isSafeInteger(maxItems) &&
        [resolved.type].flat().includes('array')
          ? { maxItems }
          : {}),
        ...lengthOf(contract, value, resolved),
        name: flagNames[field] ?? kebab(field),
        ...(nullable ? { nullable: true } : {}),
        ...(ID_PATTERN.test(pattern) ? { pattern } : {}),
        ...(required.has(field) ? { required: true } : {}),
        type: value.type
      }
    }
  )
}

// The positional arguments and options: path IDs are arguments, in their
// order in the path, other path and query parameters and the request
// body's top-level fields options. Headers, the scope and the paging
// parameters never become flags.
const inputsOf = (
  contract: Contract,
  operation: ContractOperation,
  flagNames: Readonly<Record<string, string>>
): Inputs => {
  const scope = scopeOf(operation)
  const args: GeneratedArgument[] = []
  const options: GeneratedOption[] = []
  for (const parameter of operation.parameters) {
    const { description, name: field, schema } = parameter
    const location = parameter.in
    if (
      location === 'header' ||
      location === 'cookie' ||
      isPageParameter(parameter) ||
      isScopeParameter(scope, parameter)
    ) {
      continue
    }
    const pattern = String(schema.pattern ?? '')
    const name = flagNames[field] ?? kebab(field)
    if (isPathId(parameter)) {
      const label = fieldLabel(field)
      args.push({
        description: description ?? label,
        field,
        label,
        name,
        ...(ID_PATTERN.test(pattern) ? { pattern } : {})
      })
      continue
    }
    options.push(optionOf(contract, parameter, name))
  }
  const position = (field: string) => operation.path.indexOf(`{${field}}`)
  return {
    args: args.sort((a, b) => position(a.field) - position(b.field)),
    options: [...options, ...bodyOptions(contract, operation, flagNames)]
  }
}

const withSecret = ({ type, ...option }: GeneratedOption): GeneratedOption => ({
  ...option,
  name: `${option.name}-file`,
  secret: true,
  type
})

// A secret body field's flag takes a file, so its name says so, as
// --password-file does (clig.dev).
const withSecrets = (
  inputs: Inputs,
  secrets: readonly string[] = []
): Inputs => ({
  ...inputs,
  options: inputs.options.map((option) =>
    option.in === 'body' && secrets.includes(option.field)
      ? withSecret(option)
      : option
  )
})

// The flags a write keeps for itself, beside --yes, which every command
// keeps. --input is kept on every write, body or not.
const writeFlags = (write: GeneratedWrite | undefined): string[] => {
  if (write === undefined) {
    return []
  }
  return [
    'input',
    ...(write.idempotencyKey === undefined &&
    write.ignoredIdempotencyKey === undefined
      ? []
      : ['idempotency-key']),
    ...(write.accepted === undefined ? [] : ['wait', 'no-wait'])
  ]
}

// A boolean option takes its --no- form too, and a nullable field its
// --clear- flag, so those are taken as well.
const flagErrors = (
  inputs: Inputs,
  paged: boolean,
  write: GeneratedWrite | undefined
): string[] => {
  const taken = [
    ...inputs.args.map(({ name }) => name),
    ...inputs.options.flatMap(optionFlags)
  ]
  return taken.flatMap((flag, index) => {
    const reserved =
      RESERVED_FLAGS.has(flag) ||
      (paged && LIST_FLAGS.includes(flag)) ||
      writeFlags(write).includes(flag)
    return reserved || taken.indexOf(flag) !== index
      ? [
          `--${flag} is ${reserved ? 'reserved' : 'taken twice'}; give the field another flag name in the name table.`
        ]
      : []
  })
}

interface Listing {
  readonly error?: string
  readonly itemProperties: Readonly<Record<string, JsonObject>>
  /** The field that holds the items of a list that doesn't page. */
  readonly items?: string
  readonly paging?: NonNullable<PlannedOperation['paging']>
}

// A list's items: the one array in its response, and the largest page the
// API serves. A `list` that doesn't page shows its items as a table when
// its response holds one array of objects, and its fields otherwise.
const listingOf = (
  contract: Contract,
  operation: ContractOperation,
  paged: boolean,
  listed: boolean
): Listing => {
  const schema = contract.jsonSchema(success(operation)?.[1])
  const properties = schema === undefined ? {} : contract.properties(schema)
  const [list, ...others] = Object.entries(properties).filter(
    ([, property]) => contract.resolve(property).type === 'array'
  )
  if (!paged) {
    const { items } = list === undefined ? {} : contract.resolve(list[1])
    const itemProperties = isObject(items) ? contract.properties(items) : {}
    return listed &&
      list !== undefined &&
      others.length === 0 &&
      Object.keys(itemProperties).length > 0
      ? { itemProperties, items: list[0] }
      : { itemProperties: properties }
  }
  if (list === undefined || others.length > 0) {
    return {
      error: 'a list needs exactly one array in its response, for its items.',
      itemProperties: {}
    }
  }
  if (!('nextPageToken' in properties)) {
    return {
      error: 'a list needs nextPageToken in its response.',
      itemProperties: {}
    }
  }
  const pageSize = operation.parameters.find(
    (parameter) => isPageParameter(parameter) && parameter.name === PAGE_SIZE
  )
  const maximum = Number(pageSize?.schema.maximum)
  const { items } = contract.resolve(list[1])
  return {
    itemProperties: isObject(items) ? contract.properties(items) : {},
    paging: {
      items: list[0],
      // ADS-0006 caps a list's maximum at 1000. A larger one, such as the
      // largest safe integer a schema library writes for any integer, says
      // nothing about the list, so the command asks for the default.
      maximumPageSize:
        Number.isSafeInteger(maximum) &&
        maximum > 0 &&
        maximum <= MAXIMUM_PAGINATION_LIMIT
          ? maximum
          : DEFAULT_PAGE_SIZE_LIMIT
    }
  }
}

// An amount of money as the contract writes one: an object of exactly
// currency and one amount in cents, an integer named …Cents or a decimal
// string named …CentsDecimal. The amount's name, when the schema is one.
const amountOf = (
  contract: Contract,
  schema: JsonObject
): string | undefined => {
  const resolved = contract.resolve(schema)
  const properties = contract.properties(resolved)
  const amounts = Object.keys(properties).filter((name) => name !== 'currency')
  const [amount] = amounts
  if (
    resolved.type !== 'object' ||
    !('currency' in properties) ||
    contract.resolve(properties.currency).type !== 'string' ||
    amount === undefined ||
    amounts.length > 1
  ) {
    return
  }
  const { type } = contract.resolve(properties[amount])
  return (CENTS.test(amount) && type === 'integer') ||
    (CENTS_DECIMAL.test(amount) && type === 'string')
    ? amount
    : undefined
}

// The fields text output shows as an amount of money, by their amount's name.
const moneyOf = (
  contract: Contract,
  properties: Readonly<Record<string, JsonObject>>
): Pick<PlannedOperation, 'money'> => {
  const money = Object.fromEntries(
    Object.entries(properties).flatMap(([field, property]) => {
      const amount = amountOf(contract, property)
      return amount === undefined ? [] : [[field, amount]]
    })
  )
  return Object.keys(money).length === 0 ? {} : { money }
}

const defaultColumns = (
  contract: Contract,
  itemProperties: Readonly<Record<string, JsonObject>>
): string[] =>
  Object.entries(itemProperties)
    .filter(([, property]) => isScalar(contract, property))
    .map(([name]) => name)
    .slice(0, DEFAULT_COLUMN_COUNT)

// One command from an operation that passed the check.
const build = (
  input: PlanInput,
  operation: ContractOperation,
  entry: NameTableEntry,
  paged: boolean
): Built => {
  const { contract } = input
  const { operationId } = operation
  const prefixed = (messages: readonly string[]) =>
    messages.map((message) => `${operationId}: ${message}`)
  const sdk = input.sdk.get(operationId)
  if (sdk === undefined) {
    return {
      errors: prefixed(['the installed public SDK has no function for it.'])
    }
  }
  const command = entry.command ?? ruleCommand(operation, paged)
  if (command === undefined) {
    return {
      errors: prefixed([
        `the naming rule has no verb for ${operation.method.toUpperCase()} ${operation.path}; give it its words in the name table.`
      ])
    }
  }
  const listing = listingOf(
    contract,
    operation,
    paged,
    operation.method === 'get' && command.at(-1) === 'list'
  )
  if (listing.error !== undefined) {
    return { errors: prefixed([listing.error]) }
  }
  const written = writeOf(input, operation, entry)
  if ('errors' in written) {
    return { errors: prefixed(written.errors) }
  }
  const { pollSdk, write } = written
  const flagNames = entry.flags ?? {}
  const inputs = withSecrets(
    inputsOf(contract, operation, flagNames),
    entry.secrets
  )
  const columns =
    entry.columns ??
    (paged || listing.items !== undefined
      ? defaultColumns(contract, listing.itemProperties)
      : [])
  const scope = scopeOf(operation)
  const fields = new Set([
    ...operation.parameters.map(({ name }) => name),
    ...Object.keys(bodyFields(contract, operation))
  ])
  return {
    errors: prefixed([
      ...anonymousWriteErrors(operation, write),
      ...expectErrorErrors(contract, operation, entry),
      ...Object.keys(flagNames)
        .filter((field) => !fields.has(field))
        .map(
          (field) =>
            `the name table names a flag for ${field}, which the operation doesn't have.`
        ),
      ...(entry.secrets ?? [])
        .filter((field) => !(field in bodyFields(contract, operation)))
        .map(
          (field) =>
            `the name table marks ${field} secret, which isn't a field of the request body.`
        ),
      ...flagErrors(inputs, paged, write),
      ...columns
        .filter((column) => !(column in listing.itemProperties))
        .map(
          (column) =>
            `the name table's column ${column} isn't a field of its items.`
        )
    ]),
    operation: {
      ...anonymousOf(operation),
      arguments: inputs.args,
      columns,
      command: [...command],
      description: operation.summary ?? operationId,
      ...(listing.items === undefined ? {} : { items: listing.items }),
      ...(entry.examples === undefined ? {} : { examples: entry.examples }),
      ...moneyOf(contract, listing.itemProperties),
      ...productionTestMarks(entry),
      operationId,
      options: inputs.options,
      ...(listing.paging === undefined ? {} : { paging: listing.paging }),
      ...(pollSdk === undefined ? {} : { pollSdk }),
      ...(scope === undefined
        ? {}
        : {
            scope: {
              field: scope.name,
              kind: scope.kind,
              ...(scope.organization === undefined
                ? {}
                : { organization: scope.organization })
            }
          }),
      sdk,
      ...(write === undefined ? {} : { write })
    }
  }
}

// An operation the contract lets anyone call runs without the sign-in.
const anonymousOf = (
  operation: ContractOperation
): Pick<PlannedOperation, 'anonymous'> =>
  operation.anonymous ? { anonymous: true } : {}

// A generated command sends the sign-in with every write, so a write the
// contract lets anyone call gets no command.
const anonymousWriteErrors = (
  operation: ContractOperation,
  write: GeneratedWrite | undefined
): string[] =>
  operation.anonymous && write !== undefined
    ? ['it needs no sign-in, and a generated write always sends one.']
    : []

const isPrefix = (prefix: readonly string[], words: readonly string[]) =>
  prefix.length < words.length &&
  prefix.every((word, index) => words[index] === word)

const quoted = (words: readonly string[]) =>
  `${BACKTICK}${words.join(' ')}${BACKTICK}`

// Why a generated command can't take its words: a hand-written command or
// group has them, they are a moved name, a hand-written command is in their
// way, or another generated command has them or is in their way.
const collisions = (
  input: PlanInput,
  operation: PlannedOperation,
  generated: readonly PlannedOperation[]
): string[] => {
  const words = operation.command
  const held = input.handWritten.kind(words)
  const movedTo = input.handWritten.moved(words)
  const blocking = words
    .map((_, length) => words.slice(0, length))
    .filter(
      (prefix) =>
        prefix.length > 0 && input.handWritten.kind(prefix) === 'command'
    )
  const other = generated.find(
    (candidate) =>
      candidate !== operation &&
      (candidate.command.join(' ') === words.join(' ') ||
        isPrefix(candidate.command, words))
  )
  return [
    ...(held === undefined
      ? []
      : [`${quoted(words)} is a hand-written ${held}`]),
    ...(movedTo === undefined
      ? []
      : [`${quoted(words)} is an old name: ${movedTo}`]),
    ...blocking.map(
      (prefix) => `${quoted(prefix)} is a hand-written command, not a group`
    ),
    ...(other === undefined
      ? []
      : [`its command ${quoted(words)} collides with ${other.operationId}'s`])
  ].map(
    (message) =>
      `${operation.operationId}: ${message}; give it other words in the name table.`
  )
}

// The groups the generated commands need where no hand-written group exists,
// each with its description from the name table.
const placement = (
  input: PlanInput,
  generated: readonly PlannedOperation[]
): { errors: string[]; groups: GeneratedGroup[] } => {
  const errors: string[] = []
  const needed = new Map<string, readonly string[]>()
  // Groups a command that collides needs are left out of the missing
  // descriptions: its collision is the error to fix first.
  const placeable = new Set<string>()
  for (const operation of generated) {
    const collided = collisions(input, operation, generated)
    errors.push(...collided)
    const { command } = operation
    for (let length = 1; length < command.length; length += 1) {
      const prefix = command.slice(0, length)
      if (input.handWritten.kind(prefix) === undefined) {
        needed.set(prefix.join(' '), prefix)
        if (collided.length === 0) {
          placeable.add(prefix.join(' '))
        }
      }
    }
  }
  const groups: GeneratedGroup[] = []
  for (const [key, command] of needed) {
    const description = input.nameTable.groups[key]
    if (description !== undefined) {
      groups.push({ command, description })
    } else if (placeable.has(key)) {
      errors.push(
        `${quoted(command)}: a new command group needs a description in the name table's groups.`
      )
    }
  }
  for (const key of Object.keys(input.nameTable.groups)) {
    if (!needed.has(key)) {
      errors.push(
        `${quoted([key])}: the name table describes a group that no generated command needs.`
      )
    }
  }
  return {
    errors,
    groups: groups.sort((a, b) =>
      a.command.join(' ').localeCompare(b.command.join(' '), 'en')
    )
  }
}

// Whether an operation is generated, and if not, why, and whether it
// passed the check.
const planned = (
  input: PlanInput,
  operation: ContractOperation
): { built: Built } | { gap: string[]; passed: boolean } => {
  const { paged, reasons } = check(input.contract, operation)
  const entry = input.nameTable.operations[operation.operationId]
  if (reasons.length > 0) {
    return { gap: reasons, passed: false }
  }
  if (entry === undefined) {
    return { gap: ['not in the name table'], passed: true }
  }
  if (entry.kind === undefined) {
    return { gap: ['the name table gives it no kind'], passed: true }
  }
  if (entry.kind === 'hand-written') {
    return { gap: ['hand-written, not written yet'], passed: true }
  }
  if (entry.requireQuery === undefined) {
    return { built: build(input, operation, entry, paged) }
  }
  const { field, obsoleteDefault } = entry.requireQuery
  const query = operation.parameters.find(
    (parameter) => parameter.in === 'query' && parameter.name === field
  )
  if (query === undefined || query.required) {
    const reason =
      query === undefined
        ? 'has no such query parameter'
        : 'already requires it'
    return {
      built: {
        errors: [
          `${operation.operationId}: Remove requireQuery for ${field} from scripts/commands/name-table.ts: the contract ${reason}.`
        ]
      }
    }
  }
  const parameters = operation.parameters.map((parameter) =>
    parameter === query
      ? {
          ...query,
          description: query.description?.replace(obsoleteDefault, ''),
          required: true
        }
      : parameter
  )
  return { built: build(input, { ...operation, parameters }, entry, paged) }
}

const viewOf = (read: PlannedOperation): GeneratedView => {
  const flags = Object.fromEntries(
    read.options
      .filter((option) => option.in === 'path')
      .map(({ field, name }) => [name, field])
  )
  return {
    arguments: read.arguments.map(({ field }) => field),
    command: read.command,
    ...(Object.keys(flags).length === 0 ? {} : { flags })
  }
}

// Where the read that shows what a write changes can be: at the write's
// path, or a level up for an action (`…/{id}/revoke`), a part of a resource
// (`…/{id}/inbound`) or an item without a GET of its own. What a create adds
// to a collection only that collection's list shows. A POST is a create when
// its last segment is plural or its command, from the naming rule or the name
// table, ends in `create`, as an irregular collection's (`…/children`) must.
const viewPaths = (
  { method, path }: ContractOperation,
  command: readonly string[]
): string[] => {
  const segments = path.split('/')
  const last = segments.at(-1) ?? ''
  const creates =
    method === 'post' &&
    !PATH_PARAMETER.test(last) &&
    (singular(last) !== last || command.at(-1) === 'create')
  return creates ? [path] : [path, segments.slice(0, -1).join('/')]
}

// Each write that can never be replayed, the only kind whose failure names
// a read to check with, gets the generated read that shows what it changes:
// one that needs only the IDs the write sends and acts in the same
// organization or project.
const withViews = (
  operations: readonly ContractOperation[],
  generated: readonly PlannedOperation[]
): PlannedOperation[] => {
  const contract = new Map(
    operations.map((operation) => [operation.operationId, operation])
  )
  const reads = new Map(
    generated
      .filter(
        ({ options, write }) =>
          write === undefined &&
          options.every(
            (option) => option.in === 'path' || option.required !== true
          )
      )
      .map((read) => [contract.get(read.operationId)?.path, read])
  )
  return generated.map((operation) => {
    const { write } = operation
    const written = contract.get(operation.operationId)
    if (write?.journal !== 'none' || written === undefined) {
      return operation
    }
    const read = viewPaths(written, operation.command)
      .map((path) => reads.get(path))
      .find(
        (candidate) =>
          candidate !== undefined &&
          candidate.scope?.kind === operation.scope?.kind
      )
    return read === undefined
      ? operation
      : { ...operation, write: { ...write, view: viewOf(read) } }
  })
}

const IF_MATCH = 'if-match'
const ENTITY_TAG_FIELD = 'etag'

// An update that takes If-Match sends the entity tag the generated read at
// its path returns, read just before it writes (RFC 9110, 13.1.1), when that
// read's response requires a string etag field.
const withIfMatch = (
  contract: Contract,
  operations: readonly ContractOperation[],
  generated: readonly PlannedOperation[]
): PlannedOperation[] => {
  const byId = new Map(
    operations.map((operation) => [operation.operationId, operation])
  )
  const tagged = (read: PlannedOperation): boolean => {
    const operation = byId.get(read.operationId)
    const schema =
      operation === undefined
        ? undefined
        : contract.jsonSchema(success(operation)?.[1])
    if (schema === undefined) {
      return false
    }
    const properties = contract.properties(schema)
    return (
      ENTITY_TAG_FIELD in properties &&
      contract.resolve(properties[ENTITY_TAG_FIELD]).type === 'string' &&
      contract.required(schema).has(ENTITY_TAG_FIELD)
    )
  }
  const reads = new Map(
    generated
      .filter(({ write }) => write === undefined)
      .map((read) => [byId.get(read.operationId)?.path, read])
  )
  return generated.map((operation) => {
    const { write } = operation
    const written = byId.get(operation.operationId)
    if (
      write === undefined ||
      written === undefined ||
      !written.parameters.some(
        (parameter) =>
          parameter.in === 'header' && parameter.name.toLowerCase() === IF_MATCH
      )
    ) {
      return operation
    }
    const read = reads.get(written.path)
    return read === undefined ||
      read.scope?.kind !== operation.scope?.kind ||
      !tagged(read)
      ? operation
      : {
          ...operation,
          write: Object.fromEntries(
            Object.entries({
              ...write,
              ifMatch: {
                field: ENTITY_TAG_FIELD,
                operationId: read.operationId
              }
            }).sort(([a], [b]) => (a < b ? -1 : 1))
          ) as unknown as GeneratedWrite
        }
  })
}

const byCommand = (a: PlannedOperation, b: PlannedOperation) =>
  a.command.join(' ').localeCompare(b.command.join(' '), 'en')

const sdkErrors = (
  known: ReadonlySet<string>,
  sdk: PlanInput['sdk']
): string[] => {
  const contractOnly = [...known].filter((operationId) => !sdk.has(operationId))
  const sdkOnly = [...sdk]
    .filter(([operationId]) => !known.has(operationId))
    .map(([operationId, path]) => `${operationId} (${path.join('.')})`)
  if (contractOnly.length === 0 && sdkOnly.length === 0) {
    return []
  }
  return [
    'the contract and the installed public SDK name different operations; copy openapi/openapi.json from photon-hq/api at the tag of the @photon-ai/api-public version that package.json pins.',
    ...(contractOnly.length === 0
      ? []
      : [`  in the contract only: ${contractOnly.join(', ')}`]),
    ...(sdkOnly.length === 0
      ? []
      : [`  in the SDK only: ${sdkOnly.join(', ')}`])
  ]
}

export const plan = (input: PlanInput): Plan => {
  const operations = input.contract.operations()
  const known = new Set(operations.map(({ operationId }) => operationId))
  const errors = [
    ...sdkErrors(known, input.sdk),
    ...Object.keys(input.nameTable.operations)
      .filter((operationId) => !known.has(operationId))
      .map(
        (operationId) =>
          `${operationId}: the name table lists it, but the contract has no such operation.`
      )
  ]
  errors.push(
    ...operations
      .filter(
        ({ method, operationId }) =>
          method === 'get' &&
          input.nameTable.operations[operationId]?.confirm === true
      )
      .map(
        ({ operationId }) =>
          `${operationId}: the name table marks a read confirm; only writes confirm.`
      )
  )
  const gaps = new Map<string, string[]>()
  const generated: PlannedOperation[] = []
  const unmarked: UnmarkedWrite[] = []
  for (const operation of operations) {
    const step = planned(input, operation)
    const { missing } = riskMarks(operation.behavior)
    if (
      operation.method !== 'get' &&
      ('built' in step || step.passed) &&
      missing.length > 0
    ) {
      unmarked.push({ missing, operationId: operation.operationId })
    }
    if ('gap' in step) {
      gaps.set(operation.operationId, step.gap)
      continue
    }
    errors.push(...step.built.errors)
    if (step.built.operation !== undefined) {
      generated.push(step.built.operation)
    }
  }
  const placed = placement(input, generated)
  return {
    errors: [...errors, ...placed.errors],
    gaps,
    generated: withIfMatch(
      input.contract,
      operations,
      withViews(operations, generated)
    ).sort(byCommand),
    groups: placed.groups,
    operationIds: operations.map(({ operationId }) => operationId),
    routes: operations.flatMap((operation) => {
      const { method } = operation
      return method === 'get' ? [] : [routeOf(input, operation, method)]
    }),
    unmarked
  }
}
