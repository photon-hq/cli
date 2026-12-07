import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import productionConfig from '../../config/cli.production.json' with {
  type: 'json'
}
import { cell } from './report.ts'
import { redact } from './runner.ts'

// What the production test made and didn't delete, found by name and deleted
// through Photon's API directly. A build that can't read Photon's answers, such
// as one whose create failed after Photon made the project, can't hide what it
// left, because nothing here runs it or its SDK. Every read takes only the
// fields it needs, so an answer with a field missing or added is still read.

// Every name the test gives what it makes: photon-cli-test-, the 12 hex
// digits of its job and pass (namePrefix), a dash, then a label.
export const TEST_NAME = /^photon-cli-test-[0-9a-f]{12}-/u
const TEST_NAME_SEARCH = 'photon-cli-test-'

// Longer than any job of the test runs (its timeout is 60 minutes), so the
// run-wide sweep never reaches what a running job made.
export const SWEEP_AGE_MS = 2 * 60 * 60 * 1000

// The API version whose list and delete answers this reads, pinned as the
// CLI's SDK pins it.
const PHOTON_VERSION = '2026-07-01'
const USER_AGENT = 'photon-cli-production-test'
const PAGE_SIZE = 100
// A test organization with more projects than this is a problem of its own.
const MAXIMUM_PAGES = 50
// AWS SDKs' standard retry: three attempts in all, for a timeout, throttling
// or a server error. A delete sends the same Idempotency-Key each time.
const ATTEMPTS = 3
const RETRY_WAIT_MS = 1000
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const NOT_FOUND = 404
const REQUEST_TIMEOUT_MS = 30_000
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/u
// The public ID at the start of an account service key, before its secret.
const SERVICE_KEY_ID_PATTERN = /^(pho_ask_[0-9a-z]{26})_/u

export type LeftoverKind = 'account service key' | 'OAuth client' | 'project'

export interface Leftover {
  createdAt: string
  id: string
  kind: LeftoverKind
  name: string
}

export interface Removal extends Leftover {
  detail?: string
  requestId?: string
  // deleted: deleted now; gone: Photon had already deleted it; listed: left in
  // place, because the step only lists; failed: the delete failed.
  result: 'deleted' | 'failed' | 'gone' | 'listed'
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>

export interface PhotonApiOptions {
  fetch?: Fetch
  origin?: string
  serviceKey: string
  wait?: (milliseconds: number) => Promise<void>
}

export class ApiFailure extends Error {
  readonly requestId: string | undefined

  constructor(message: string, requestId?: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ApiFailure'
    this.requestId = requestId
  }
}

type JsonRecord = Readonly<Record<string, unknown>>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOf = (record: JsonRecord, field: string): string | undefined => {
  const value = record[field]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const requestIdOf = (response: Response, body: unknown): string | undefined => {
  const id =
    response.headers.get('x-request-id') ??
    (isRecord(body) ? textOf(body, 'requestId') : undefined)
  return id !== undefined && REQUEST_ID_PATTERN.test(id) ? id : undefined
}

// The answer's JSON, or null when it has none.
const jsonOf = async (response: Response): Promise<unknown> => {
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const codeOf = (body: unknown): string => {
  const code = isRecord(body) ? textOf(body, 'code') : undefined
  return code === undefined ? '' : ` ${redact(code)}`
}

interface Answer {
  body: unknown
  status: number
}

type Attempt = { answer: Answer } | { failure: ApiFailure; retry: boolean }

export class PhotonApi {
  readonly #fetch: Fetch
  readonly #origin: string
  readonly #serviceKey: string
  readonly #wait: (milliseconds: number) => Promise<void>

  constructor(options: PhotonApiOptions) {
    this.#fetch = options.fetch ?? fetch
    this.#origin = options.origin ?? productionConfig.apiOrigin
    this.#serviceKey = options.serviceKey
    this.#wait =
      options.wait ?? (async (milliseconds) => await delay(milliseconds))
  }

  // The answer's status and JSON body. A delete of something Photon had
  // already deleted answers 404, which counts as done.
  async send(method: 'DELETE' | 'GET', path: string): Promise<Answer> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${this.#serviceKey}`,
      'photon-version': PHOTON_VERSION,
      'user-agent': USER_AGENT
    }
    if (method === 'DELETE') {
      headers['idempotency-key'] = randomUUID()
    }
    for (let attempt = 1; ; attempt += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each attempt waits for the one before it.
      const outcome = await this.#attempt(method, path, headers)
      if ('answer' in outcome) {
        return outcome.answer
      }
      if (!outcome.retry || attempt === ATTEMPTS) {
        throw outcome.failure
      }
      await this.#wait(RETRY_WAIT_MS * attempt)
    }
  }

  async #attempt(
    method: 'DELETE' | 'GET',
    path: string,
    headers: Record<string, string>
  ): Promise<Attempt> {
    const request = `${method} ${path}`
    let response: Response
    try {
      response = await this.#fetch(`${this.#origin}${path}`, {
        headers,
        method,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        failure: new ApiFailure(
          `${request} got no answer: ${redact(message)}`,
          undefined,
          { cause: error }
        ),
        retry: true
      }
    }
    if (method === 'DELETE' && response.status === NOT_FOUND) {
      await response.body?.cancel()
      return { answer: { body: null, status: response.status } }
    }
    let body: unknown
    try {
      body = await jsonOf(response)
    } catch (error) {
      // A delete Photon answered with success is done, whatever its body.
      if (response.ok && method === 'DELETE') {
        return { answer: { body: null, status: response.status } }
      }
      const message = error instanceof Error ? error.message : String(error)
      return {
        failure: new ApiFailure(
          `${request} answered ${response.status.toString()}, and its body couldn't be read: ${redact(message)}`,
          requestIdOf(response, null),
          { cause: error }
        ),
        retry: response.ok || RETRYABLE_STATUSES.has(response.status)
      }
    }
    if (response.ok && (body !== null || method === 'DELETE')) {
      return { answer: { body, status: response.status } }
    }
    return {
      failure: new ApiFailure(
        `${request} answered ${response.status.toString()}${response.ok ? ' without JSON' : codeOf(body)}`,
        requestIdOf(response, body)
      ),
      retry: !response.ok && RETRYABLE_STATUSES.has(response.status)
    }
  }
}

const listOf = (body: unknown, field: string, request: string) => {
  const list = isRecord(body) ? body[field] : undefined
  if (!Array.isArray(list)) {
    throw new ApiFailure(`${request} answered without a ${field} list`)
  }
  return list.filter(isRecord)
}

// A field this needs, of something whose name matched: without it, the step
// fails instead of passing over what may be a leftover.
const required = (
  record: JsonRecord,
  field: string,
  kind: LeftoverKind,
  name: string
): string => {
  const value = textOf(record, field)
  if (value === undefined) {
    throw new ApiFailure(`The ${kind} named ${name} has no ${field}`)
  }
  return value
}

// Which names a step may delete, and since when.
export interface Scope {
  // Created before this, when set.
  readonly createdBefore?: Date
  readonly matches: (name: string) => boolean
  // What the project list searches for; it matches anywhere in a name or a
  // slug, so each project it returns is matched again.
  readonly searches: readonly string[]
}

// What one job of the test made: names that start with one of its passes'
// prefixes (namePrefix).
export const jobScope = (prefixes: readonly string[]): Scope => ({
  matches: (name) =>
    TEST_NAME.test(name) &&
    prefixes.some((prefix) => name.startsWith(`${prefix}-`)),
  searches: prefixes
})

// What any run of the test made more than SWEEP_AGE_MS before now.
export const sweepScope = (now: Date): Scope => ({
  createdBefore: new Date(now.getTime() - SWEEP_AGE_MS),
  matches: (name) => TEST_NAME.test(name),
  searches: [TEST_NAME_SEARCH]
})

const leftoverOf = (
  record: JsonRecord,
  kind: LeftoverKind,
  idField: string,
  names: readonly (string | undefined)[],
  scope: Scope
): Leftover | undefined => {
  const name = names.find(
    (candidate) => candidate !== undefined && scope.matches(candidate)
  )
  if (name === undefined) {
    return
  }
  const id = required(record, idField, kind, name)
  const createdAt = required(record, 'createdAt', kind, name)
  const created = Date.parse(createdAt)
  if (Number.isNaN(created)) {
    throw new ApiFailure(`The ${kind} named ${name} has no valid createdAt`)
  }
  if (
    scope.createdBefore !== undefined &&
    created >= scope.createdBefore.getTime()
  ) {
    return
  }
  return { createdAt, id, kind, name: textOf(record, 'name') ?? name }
}

const projectLeftover = (
  record: JsonRecord,
  organizationId: string,
  scope: Scope
): Leftover | undefined => {
  if (record.deletedAt !== null && record.deletedAt !== undefined) {
    return
  }
  const leftover = leftoverOf(
    record,
    'project',
    'projectId',
    [textOf(record, 'name'), textOf(record, 'slug')],
    scope
  )
  // The list is the organization's: a project of another organization in it
  // is left alone, whatever its name.
  if (
    leftover !== undefined &&
    required(record, 'organizationId', 'project', leftover.name) ===
      organizationId
  ) {
    return leftover
  }
}

// Every page of the organization's projects the search matches.
const projectsMatching = async (
  api: PhotonApi,
  path: string,
  search: string,
  scope: Scope
): Promise<JsonRecord[]> => {
  const records: JsonRecord[] = []
  let pageToken: string | undefined
  for (let page = 1; page <= MAXIMUM_PAGES; page += 1) {
    const query = new URLSearchParams({
      pageSize: PAGE_SIZE.toString(),
      query: search
    })
    if (scope.createdBefore !== undefined) {
      query.set('createdBefore', scope.createdBefore.toISOString())
    }
    if (pageToken !== undefined) {
      query.set('pageToken', pageToken)
    }
    // biome-ignore lint/performance/noAwaitInLoops: each page's request carries the token the page before it returned.
    const { body } = await api.send('GET', `${path}?${query.toString()}`)
    records.push(...listOf(body, 'projects', `GET ${path}`))
    pageToken = isRecord(body) ? textOf(body, 'nextPageToken') : undefined
    if (pageToken === undefined) {
      return records
    }
  }
  throw new ApiFailure(
    `GET ${path} has more than ${MAXIMUM_PAGES.toString()} pages of projects matching ${search}`
  )
}

const projectsOf = async (
  api: PhotonApi,
  organizationId: string,
  scope: Scope
): Promise<Leftover[]> => {
  const path = `/v1/organizations/${encodeURIComponent(organizationId)}/projects`
  const found = new Map<string, Leftover>()
  for (const search of scope.searches) {
    for (const record of await projectsMatching(api, path, search, scope)) {
      const leftover = projectLeftover(record, organizationId, scope)
      if (leftover !== undefined) {
        found.set(leftover.id, leftover)
      }
    }
  }
  return [...found.values()]
}

const oauthClientsOf = async (
  api: PhotonApi,
  organizationId: string,
  scope: Scope
): Promise<Leftover[]> => {
  const path = `/v1/organizations/${encodeURIComponent(organizationId)}/oauth/clients`
  const { body } = await api.send('GET', path)
  return listOf(body, 'oauthClients', `GET ${path}`).flatMap(
    (record) =>
      leftoverOf(
        record,
        'OAuth client',
        'id',
        [textOf(record, 'name')],
        scope
      ) ?? []
  )
}

// The service keys of the account the test signs in as. An expired key stays
// listed until it is revoked, so it is a leftover too; a revoked one is done,
// and the key this step signs in with is never one to revoke.
const serviceKeysOf = async (
  api: PhotonApi,
  scope: Scope,
  ownKeyId: string | undefined
): Promise<Leftover[]> => {
  const path = '/v1/account/service-keys'
  const { body } = await api.send('GET', path)
  return listOf(body, 'serviceKeys', `GET ${path}`).flatMap((record) => {
    if (
      (record.revokedAt !== null && record.revokedAt !== undefined) ||
      (ownKeyId !== undefined && textOf(record, 'serviceKeyId') === ownKeyId)
    ) {
      return []
    }
    return (
      leftoverOf(
        record,
        'account service key',
        'serviceKeyId',
        [textOf(record, 'name')],
        scope
      ) ?? []
    )
  })
}

const KIND_ORDER: readonly LeftoverKind[] = [
  'project',
  'OAuth client',
  'account service key'
]

export interface FindOptions {
  api: PhotonApi
  organizationId: string
  scope: Scope
  serviceKey: string
}

export interface Inventory {
  // The lists that failed. What the others found is still in found.
  failures: ApiFailure[]
  found: Leftover[]
}

// Every project, OAuth client and account service key that the scope matches,
// oldest first within each kind. A list that fails doesn't keep the others'
// leftovers from being deleted.
export const findLeftovers = async ({
  api,
  organizationId,
  scope,
  serviceKey
}: FindOptions): Promise<Inventory> => {
  const lists = [
    () => projectsOf(api, organizationId, scope),
    () => oauthClientsOf(api, organizationId, scope),
    () =>
      serviceKeysOf(api, scope, SERVICE_KEY_ID_PATTERN.exec(serviceKey)?.[1])
  ]
  const inventory: Inventory = { failures: [], found: [] }
  for (const list of lists) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one list at a time, in the order the summary shows them.
      inventory.found.push(...(await list()))
    } catch (error) {
      if (!(error instanceof ApiFailure)) {
        throw error
      }
      inventory.failures.push(error)
    }
  }
  inventory.found.sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.name.localeCompare(b.name)
  )
  return inventory
}

const deletePath = (organizationId: string, leftover: Leftover): string => {
  const id = encodeURIComponent(leftover.id)
  if (leftover.kind === 'project') {
    return `/v1/projects/${id}`
  }
  if (leftover.kind === 'OAuth client') {
    return `/v1/organizations/${encodeURIComponent(organizationId)}/oauth/clients/${id}`
  }
  return `/v1/account/service-keys/${id}`
}

export type RemovalMode = 'delete' | 'list'

const removeOne = async (
  api: PhotonApi,
  organizationId: string,
  leftover: Leftover,
  mode: RemovalMode
): Promise<Removal> => {
  if (mode === 'list') {
    return { ...leftover, result: 'listed' }
  }
  try {
    const { status } = await api.send(
      'DELETE',
      deletePath(organizationId, leftover)
    )
    return { ...leftover, result: status === NOT_FOUND ? 'gone' : 'deleted' }
  } catch (error) {
    if (!(error instanceof ApiFailure)) {
      throw error
    }
    return {
      ...leftover,
      detail: error.message,
      ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
      result: 'failed'
    }
  }
}

export interface RemoveOptions extends FindOptions {
  mode: RemovalMode
  // Called as each one is deleted or listed, so the log keeps what was done
  // even when the step is stopped part way.
  onRemoval?: (removal: Removal) => void
}

export interface LeftoverReport {
  // The lists that failed.
  failures: ApiFailure[]
  removals: Removal[]
}

// Finds what the scope matches, then deletes each, one at a time, or only
// lists them. A list or a delete that fails is reported, and the rest still
// run.
export const removeLeftovers = async (
  options: RemoveOptions
): Promise<LeftoverReport> => {
  const { failures, found } = await findLeftovers(options)
  const removals: Removal[] = []
  for (const leftover of found) {
    // biome-ignore lint/performance/noAwaitInLoops: one delete at a time, so a failing API isn't sent them all at once.
    const removal = await removeOne(
      options.api,
      options.organizationId,
      leftover,
      options.mode
    )
    options.onRemoval?.(removal)
    removals.push(removal)
  }
  return { failures, removals }
}

export const reportFailed = ({ failures, removals }: LeftoverReport): boolean =>
  failures.length > 0 || removals.some(({ result }) => result === 'failed')

export const failureText = (failure: ApiFailure): string =>
  failure.requestId === undefined
    ? failure.message
    : `${failure.message}: request ${failure.requestId}`

// The repository variable PRODUCTION_TEST_SWEEP: delete deletes, and anything
// else only lists.
export const sweepMode = (value: string | undefined): RemovalMode =>
  value === 'delete' ? 'delete' : 'list'

const RESULT_TEXT: Record<Removal['result'], string> = {
  deleted: 'deleted',
  failed: 'delete failed',
  gone: 'already deleted',
  listed: 'listed, not deleted'
}

export const resultText = (removal: Removal): string =>
  [
    RESULT_TEXT[removal.result],
    removal.detail,
    removal.requestId === undefined ? undefined : `request ${removal.requestId}`
  ]
    .filter((part) => part !== undefined)
    .join(': ')

export const removalLine = (removal: Removal): string =>
  `${removal.kind} ${removal.name} (${removal.id}, created ${removal.createdAt}): ${resultText(removal)}`

export const removalTable = (removals: readonly Removal[]): string[] => [
  '| Kind | Name | ID | Created | Result |',
  '| --- | --- | --- | --- | --- |',
  ...removals.map(
    (removal) =>
      `| ${removal.kind} | \`${cell(removal.name)}\` | \`${cell(removal.id)}\` | ${cell(removal.createdAt)} | ${cell(resultText(removal))} |`
  )
]

export interface StepOptions {
  api: PhotonApi
  organizationId: string
  serviceKey: string
  // Writes one line to the step's log.
  write: (line: string) => void
}

export interface StepResult {
  exitCode: 0 | 1
  // Markdown for the job summary; empty when there is nothing to show.
  summary: string[]
}

// Finds what the scope matches and deletes or lists it, writing each result
// to the log as it happens. A list or a delete that fails is reported, the
// rest still run, and the step fails at the end.
const handle = async (
  options: StepOptions,
  scope: Scope,
  mode: RemovalMode
): Promise<LeftoverReport> => {
  const report = await removeLeftovers({
    ...options,
    mode,
    onRemoval: (removal) => {
      options.write(removalLine(removal))
    },
    scope
  })
  for (const failure of report.failures) {
    options.write(`::error title=List failed::${failureText(failure)}`)
  }
  return report
}

const listFailureLines = ({ failures }: LeftoverReport): string[] =>
  failures.length === 0
    ? []
    : [
        "These lists failed, so what they hold wasn't checked:",
        '',
        ...failures.map((failure) => `- ${cell(failureText(failure))}`),
        ''
      ]

const deleteFailed = ({ removals }: LeftoverReport): boolean =>
  removals.some(({ result }) => result === 'failed')

const exitCodeOf = (report: LeftoverReport): 0 | 1 =>
  reportFailed(report) ? 1 : 0

// The job's last step: deletes whatever is named with one of the job's
// prefixes (namePrefix), whenever it was made.
export const cleanupStep = async (
  options: StepOptions & { prefixes: readonly string[]; target: string }
): Promise<StepResult> => {
  const names = options.prefixes.map((prefix) => `${prefix}-*`).join(' or ')
  const report = await handle(options, jobScope(options.prefixes), 'delete')
  const { removals } = report
  if (removals.length === 0 && report.failures.length === 0) {
    options.write(
      `Nothing named ${names} is left in ${options.organizationId} or among the account's service keys.`
    )
    return { exitCode: 0, summary: [] }
  }
  if (removals.length > 0) {
    options.write(
      `::warning title=Left by the test::The test left ${removals.length.toString()} of what it made, named ${names}. This step deleted what it could, and the job summary lists them.`
    )
  }
  return {
    exitCode: exitCodeOf(report),
    summary: [
      `## Left by the test: ${options.target}`,
      '',
      ...(removals.length === 0
        ? []
        : [
            deleteFailed(report)
              ? `The test didn't delete these, named ${names}, so the job's last step tried to. Each row has its result.`
              : `The test didn't delete these, named ${names}, so the job's last step did.`,
            '',
            ...removalTable(removals),
            ''
          ]),
      ...listFailureLines(report)
    ]
  }
}

// The run-wide step: lists whatever any run of the test named and made more
// than SWEEP_AGE_MS before now, and deletes it only in delete mode.
export const sweepStep = async (
  options: StepOptions & { mode: RemovalMode; now: Date }
): Promise<StepResult> => {
  const { mode } = options
  const scope = sweepScope(options.now)
  const report = await handle(options, scope, mode)
  const { removals } = report
  const hours = (SWEEP_AGE_MS / 3_600_000).toString()
  const heading = [
    '## Left by earlier production test runs',
    '',
    `Projects and OAuth clients in \`${options.organizationId}\`, and service keys of the account the test signs in as, named \`photon-cli-test-<12 hex digits>-*\` and created before ${scope.createdBefore?.toISOString() ?? ''}, ${hours} hours before this check.`,
    ''
  ]
  if (removals.length === 0 && report.failures.length === 0) {
    options.write(
      `Nothing a run of the test made more than ${hours} hours ago is left in ${options.organizationId} or among the account's service keys.`
    )
    return { exitCode: 0, summary: [...heading, 'None is left.', ''] }
  }
  if (mode === 'list' && removals.length > 0) {
    options.write(
      `::warning title=Left by earlier runs::Earlier runs of the test left ${removals.length.toString()} projects, OAuth clients or account service keys in the test organization and its account. The run summary lists them. Set the repository variable PRODUCTION_TEST_SWEEP to delete to delete them.`
    )
  }
  const modeLine =
    mode === 'list'
      ? "Listed only: the repository variable `PRODUCTION_TEST_SWEEP` isn't `delete`, so nothing was deleted."
      : 'Deleted one at a time, because the repository variable `PRODUCTION_TEST_SWEEP` is `delete`. Each row has its result.'
  return {
    exitCode: exitCodeOf(report),
    summary: [
      ...heading,
      ...(removals.length === 0
        ? ['None is left in the lists that answered.', '']
        : [modeLine, '', ...removalTable(removals), '']),
      ...listFailureLines(report)
    ]
  }
}
