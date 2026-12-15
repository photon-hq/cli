import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { SDK_API_VERSION } from '#sdk-version'
import { publicCommands } from '../scripts/production-test/commands.ts'
import {
  cleanupStep,
  type Fetch,
  failureText,
  jobScope,
  type LeftoverReport,
  PhotonApi,
  type Removal,
  type RemovalMode,
  removalTable,
  removeLeftovers,
  reportFailed,
  type Scope,
  sweepMode,
  sweepScope,
  sweepStep
} from '../scripts/production-test/leftovers.ts'
import {
  type ExecutionResult,
  type Executor,
  jobPasses,
  namePrefix,
  type Pass,
  runScenarios
} from '../scripts/production-test/runner.ts'
import { scenarios } from '../scripts/production-test/scenarios.ts'
import { photonKey } from './key-support.ts'

const ORGANIZATION = 'pho_org_test'
const OTHER_ORGANIZATION = 'pho_org_other'
const KEY_ID_SUFFIX = '01kexampleexampleexampleex'
const SERVICE_KEY = photonKey('ask', `${KEY_ID_SUFFIX}_secretsecretsecret`)
const OWN_KEY_ID = photonKey('ask', KEY_ID_SUFFIX)
const RUN = '1234567890-1'
const TARGET = 'Linux npm 3.4.0'
const NOW = new Date('2026-12-05T12:00:00.000Z')
const MINUTE_MS = 60_000
const ROOT = join(import.meta.dirname, '..')
const PRODUCTION_TEST_COMMAND = join(
  ROOT,
  'scripts',
  'production-test',
  'index.ts'
)
const execFileAsync = promisify(execFile)
const RUN_TIMEOUT_MS = 60_000
const ORGANIZATION_PATH = /^\/v1\/organizations\/([^/]+)\//u
const UUID = /^[0-9a-f-]{36}$/u
const JOB_WARNING =
  /^::warning title=Left by the test::The test left 1 of what it made/u
const SWEEP_WARNING =
  /^::warning title=Left by earlier runs::Earlier runs of the test left 1 /u

const minutesAgo = (minutes: number): string =>
  new Date(NOW.getTime() - minutes * MINUTE_MS).toISOString()

type JsonRecord = Record<string, unknown>

interface FakeRequest {
  headers: Headers
  method: string
  url: URL
}

interface FakeOptions {
  // Answers each delete with these statuses first, then as Photon would.
  deleteStatuses?: number[]
  // A list that returns every organization's projects, to show the step
  // checks each project's organization itself.
  listEveryOrganization?: boolean
  // Answers the project list with this status.
  listStatus?: number
}

// A fake of Photon's API with only the projects, OAuth clients and account
// service keys the steps read, which records every request.
const fakePhoton = (options: FakeOptions = {}) => {
  const projects: JsonRecord[] = []
  const oauthClients: { organizationId: string; record: JsonRecord }[] = []
  const serviceKeys: JsonRecord[] = []
  const requests: FakeRequest[] = []
  const deleteStatuses = [...(options.deleteStatuses ?? [])]
  let next = 0
  const id = (prefix: string) => {
    next += 1
    return `${prefix}${next.toString().padStart(26, '0')}`
  }

  const addProject = (
    name: string,
    createdAt: string,
    extra: JsonRecord = {}
  ): JsonRecord => {
    const project: JsonRecord = {
      agentProfile: null,
      billingInitialization: 'completed',
      createdAt,
      deletedAt: null,
      name,
      organizationId: ORGANIZATION,
      projectId: id('pho_proj_'),
      slug: name,
      updatedAt: createdAt,
      ...extra
    }
    projects.push(project)
    return project
  }
  const addOauthClient = (
    name: string,
    createdAt: string,
    organizationId = ORGANIZATION
  ): JsonRecord => {
    const record: JsonRecord = {
      createdAt,
      description: null,
      id: id('pho_oac_'),
      name,
      previousSecret: null,
      redirectUris: ['https://example.com/callback'],
      scopes: [],
      secretHint: 'abcd',
      updatedAt: createdAt
    }
    oauthClients.push({ organizationId, record })
    return record
  }
  const addServiceKey = (
    name: string,
    createdAt: string,
    extra: JsonRecord = {}
  ): JsonRecord => {
    const record: JsonRecord = {
      accountId: 'pho_acct_test',
      createdAt,
      expiresAt: new Date(NOW.getTime() + 24 * 60 * MINUTE_MS).toISOString(),
      name,
      revokedAt: null,
      serviceKeyId: photonKey('ask', id('').slice(0, 26)),
      ...extra
    }
    serviceKeys.push(record)
    return record
  }

  const answer = (status: number, body?: unknown): Response =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      headers: {
        'content-type': 'application/json',
        'x-request-id': `req_${requests.length.toString()}`
      },
      status
    })

  const listProjects = (organizationId: string, url: URL): Response => {
    if (options.listStatus !== undefined) {
      return answer(options.listStatus, { code: 'FORBIDDEN', status: 403 })
    }
    const query = (url.searchParams.get('query') ?? '').toLowerCase()
    const createdBefore = url.searchParams.get('createdBefore')
    const pageSize = Number(url.searchParams.get('pageSize') ?? '20')
    const offset = Number(url.searchParams.get('pageToken') ?? '0')
    const matching = projects
      .filter(
        (project) =>
          (options.listEveryOrganization === true ||
            project.organizationId === organizationId) &&
          project.deletedAt === null &&
          [project.name, project.slug].some((value) =>
            String(value).toLowerCase().includes(query)
          ) &&
          (createdBefore === null ||
            Date.parse(String(project.createdAt)) < Date.parse(createdBefore))
      )
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    const page = matching.slice(offset, offset + pageSize)
    const more = offset + pageSize < matching.length
    return answer(200, {
      projects: page,
      ...(more ? { nextPageToken: (offset + pageSize).toString() } : {})
    })
  }

  const remove = (path: string): Response => {
    const status = deleteStatuses.shift()
    if (status !== undefined) {
      return answer(status, { code: 'INTERNAL', status })
    }
    const [, , kind, ...rest] = path.split('/')
    const removed = rest.at(-1) ?? ''
    if (kind === 'projects') {
      const project = projects.find(
        ({ deletedAt, projectId }) =>
          projectId === removed && deletedAt === null
      )
      if (project === undefined) {
        return answer(404, { code: 'NOT_FOUND' })
      }
      project.deletedAt = NOW.toISOString()
      return answer(200, project)
    }
    if (kind === 'organizations') {
      const index = oauthClients.findIndex(
        ({ record }) => record.id === removed
      )
      if (index === -1) {
        return answer(404, { code: 'NOT_FOUND' })
      }
      oauthClients.splice(index, 1)
      return answer(204)
    }
    const key = serviceKeys.find(
      ({ revokedAt, serviceKeyId }) =>
        serviceKeyId === removed && revokedAt === null
    )
    if (key === undefined) {
      return answer(404, { code: 'NOT_FOUND' })
    }
    key.revokedAt = NOW.toISOString()
    return answer(200, { serviceKey: key })
  }

  const fetch: Fetch = async (input, init) => {
    const url = new URL(input)
    const method = init.method ?? 'GET'
    requests.push({ headers: new Headers(init.headers), method, url })
    const path = url.pathname
    const organization = ORGANIZATION_PATH.exec(path)?.[1]
    if (method === 'DELETE') {
      return await Promise.resolve(remove(path))
    }
    if (organization !== undefined && path.endsWith('/projects')) {
      return await Promise.resolve(listProjects(organization, url))
    }
    if (organization !== undefined && path.endsWith('/oauth/clients')) {
      return await Promise.resolve(
        answer(200, {
          oauthClients: oauthClients
            .filter(({ organizationId }) => organizationId === organization)
            .map(({ record }) => record)
        })
      )
    }
    if (path === '/v1/account/service-keys') {
      return await Promise.resolve(answer(200, { serviceKeys }))
    }
    return await Promise.resolve(answer(404, { code: 'NOT_FOUND' }))
  }

  const liveProjects = () =>
    projects
      .filter(({ deletedAt }) => deletedAt === null)
      .map(({ name }) => name)
  const deletes = () =>
    requests
      .filter(({ method }) => method === 'DELETE')
      .map(({ url }) => url.pathname)

  return {
    addOauthClient,
    addProject,
    addServiceKey,
    deletes,
    fetch,
    liveProjects,
    oauthClients,
    requests,
    serviceKeys
  }
}

type FakePhoton = ReturnType<typeof fakePhoton>

const noWait = async () => await Promise.resolve()

const report = async (
  photon: FakePhoton,
  scope: Scope,
  mode: RemovalMode = 'delete',
  fetch: Fetch = photon.fetch
): Promise<LeftoverReport> =>
  await removeLeftovers({
    api: new PhotonApi({ fetch, serviceKey: SERVICE_KEY, wait: noWait }),
    mode,
    organizationId: ORGANIZATION,
    scope,
    serviceKey: SERVICE_KEY
  })

const remove = async (
  photon: FakePhoton,
  scope: Scope,
  mode: RemovalMode = 'delete'
): Promise<Removal[]> => (await report(photon, scope, mode)).removals

// What the job's last step derives from the run, the target and the job's
// passes, as the workflow passes them to both steps.
const jobPrefixes = (environmentKey = false): string[] =>
  jobPasses(environmentKey).map((pass) => namePrefix(RUN, TARGET, pass))

const cleanUpJob = async (photon: FakePhoton, environmentKey = false) =>
  await remove(photon, jobScope(jobPrefixes(environmentKey)))

const failure = (code: string): ExecutionResult => ({
  exitCode: 1,
  stderr: '',
  stdout: `${JSON.stringify({ error: { code, message: 'Photon answered, but the CLI could not finish.', requestId: 'req_create' } })}\n`
})

const declaredCommands = async () =>
  (await publicCommands()).filter(
    ({ productionTest }) => productionTest !== undefined
  )

const scenarioNamed = (name: string) =>
  scenarios.filter((scenario) => scenario.name === name)

const PASS_SCENARIOS: Record<Pass, string> = {
  environment: 'project, signed in through the environment',
  first: 'project',
  second: 'project'
}

describe('production test names', () => {
  it('derives the same prefix as every release since 3.0.0, from the run, target and pass', () => {
    expect(namePrefix(RUN, TARGET, 'first')).toBe(
      'photon-cli-test-b47c3242b2b2'
    )
    expect(jobPrefixes()).toEqual([
      namePrefix(RUN, TARGET, 'first'),
      namePrefix(RUN, TARGET, 'second')
    ])
    expect(jobPrefixes(true)).toEqual([namePrefix(RUN, TARGET, 'environment')])
  })
})

describe("production test job's last step", () => {
  it.each([
    ['first', 'API_PROTOCOL_ERROR'],
    ['second', 'PROJECT_BILLING_SETUP_TIMEOUT'],
    ['environment', 'API_PROTOCOL_ERROR'],
    ['environment', 'PROJECT_BILLING_SETUP_TIMEOUT']
  ] as const)(
    'deletes the project Photon created when the %s pass exits with %s from project create',
    async (pass, code) => {
      const photon = fakePhoton()
      const executor: Executor = {
        dryRun: false,
        run: async (argv) => {
          if (argv[0] === 'project' && argv[1] === 'create') {
            photon.addProject(
              argv[argv.indexOf('--name') + 1] ?? '',
              minutesAgo(1)
            )
            return await Promise.resolve(failure(code))
          }
          return await Promise.resolve(failure('UNEXPECTED'))
        }
      }
      const prefix = namePrefix(RUN, TARGET, pass)
      const invocations = await runScenarios({
        commands: await declaredCommands(),
        executor,
        namePrefix: prefix,
        organizationId: ORGANIZATION,
        pass,
        scenarios: scenarioNamed(PASS_SCENARIOS[pass]),
        serviceKey: SERVICE_KEY
      })
      expect(
        invocations.map(({ command, error, outcome }) => [
          command,
          outcome,
          error?.code
        ])
      ).toEqual([['project create', 'failed', code]])
      expect(photon.liveProjects()).toEqual([`${prefix}-project`])

      const removals = await cleanUpJob(photon, pass === 'environment')

      expect(removals).toEqual([
        expect.objectContaining({
          kind: 'project',
          name: `${prefix}-project`,
          result: 'deleted'
        })
      ])
      expect(photon.liveProjects()).toEqual([])
    }
  )

  it('deletes what the test made when its run stopped right after project create, before any deferred delete ran', async () => {
    const photon = fakePhoton()
    let stopped: () => void = () => undefined
    const stop = new Promise<void>((resolve) => {
      stopped = resolve
    })
    const executor: Executor = {
      dryRun: false,
      run: async (argv) => {
        if (argv[0] === 'project' && argv[1] === 'create') {
          const project = photon.addProject(
            argv[argv.indexOf('--name') + 1] ?? '',
            minutesAgo(1)
          )
          return await Promise.resolve({
            exitCode: 0,
            stderr: '',
            stdout: `${JSON.stringify(project)}\n`
          })
        }
        // The job is cancelled or times out here: the test step's process
        // ends, and nothing after it runs, its deferred deletes included.
        stopped()
        return await new Promise<ExecutionResult>(() => undefined)
      }
    }
    const prefix = namePrefix(RUN, TARGET, 'first')
    await Promise.race([
      runScenarios({
        commands: await declaredCommands(),
        executor,
        namePrefix: prefix,
        organizationId: ORGANIZATION,
        pass: 'first',
        scenarios: scenarioNamed('project'),
        serviceKey: SERVICE_KEY
      }),
      stop
    ])
    expect(photon.deletes()).toEqual([])
    expect(photon.liveProjects()).toEqual([`${prefix}-project`])

    const removals = await cleanUpJob(photon)

    expect(removals.map(({ name, result }) => [name, result])).toEqual([
      [`${prefix}-project`, 'deleted']
    ])
    expect(photon.liveProjects()).toEqual([])
  })

  it("deletes the job's own OAuth clients and account service keys too, and only its own", async () => {
    const photon = fakePhoton()
    const [first, second] = jobPrefixes()
    const other = namePrefix(RUN, 'macOS npm 3.4.0', 'first')
    photon.addProject(`${first}-project-renamed`, minutesAgo(5), {
      slug: `${first}-project`
    })
    photon.addProject(`${other}-project`, minutesAgo(5))
    photon.addOauthClient(`${second}-oauth-client-renamed`, minutesAgo(5))
    photon.addOauthClient(`${other}-oauth-client`, minutesAgo(5))
    photon.addServiceKey(`${first}-service-key`, minutesAgo(5))
    photon.addServiceKey(`${other}-service-key`, minutesAgo(5))

    const removals = await cleanUpJob(photon)

    expect(
      removals.map(({ kind, name, result }) => [kind, name, result])
    ).toEqual([
      ['project', `${first}-project-renamed`, 'deleted'],
      ['OAuth client', `${second}-oauth-client-renamed`, 'deleted'],
      ['account service key', `${first}-service-key`, 'deleted']
    ])
    expect(photon.liveProjects()).toEqual([`${other}-project`])
    expect(photon.oauthClients.map(({ record }) => record.name)).toEqual([
      `${other}-oauth-client`
    ])
    expect(
      photon.serviceKeys
        .filter(({ revokedAt }) => revokedAt === null)
        .map(({ name }) => name)
    ).toEqual([`${other}-service-key`])
  })

  it('searches the project list for each of its prefixes, and sends the key, version and an idempotency key', async () => {
    const photon = fakePhoton()
    const [first] = jobPrefixes()
    const project = photon.addProject(`${first}-project`, minutesAgo(5))

    await cleanUpJob(photon)

    const lists = photon.requests.filter(({ url }) =>
      url.pathname.endsWith('/projects')
    )
    expect(lists.map(({ url }) => url.searchParams.get('query'))).toEqual(
      jobPrefixes()
    )
    for (const { headers } of photon.requests) {
      expect(headers.get('authorization')).toBe(`Bearer ${SERVICE_KEY}`)
      expect(headers.get('photon-version')).toBe(SDK_API_VERSION)
    }
    const deleted = photon.requests.filter(({ method }) => method === 'DELETE')
    expect(deleted.map(({ url }) => url.pathname)).toEqual([
      `/v1/projects/${String(project.projectId)}`
    ])
    expect(deleted[0]?.headers.get('idempotency-key')).toMatch(UUID)
    expect(
      photon.requests
        .filter(({ method }) => method === 'GET')
        .every(({ headers }) => !headers.has('idempotency-key'))
    ).toBe(true)
  })

  it('finds nothing when the test deleted all it made', async () => {
    const photon = fakePhoton()
    expect(await cleanUpJob(photon)).toEqual([])
    expect(photon.deletes()).toEqual([])
  })
})

describe('production test sweep', () => {
  const OLD = 3 * 60
  const hex = (digit: string) => digit.repeat(12)

  it('touches only names photon-cli-test-<12 hex digits>-* in the organization, made more than 2 hours ago', async () => {
    const photon = fakePhoton({ listEveryOrganization: true })
    photon.addProject(`photon-cli-test-${hex('a')}-project`, minutesAgo(OLD))
    photon.addProject('my-photon-cli-test-app', minutesAgo(OLD))
    photon.addProject(`photon-cli-test-${hex('b')}-project`, minutesAgo(30))
    photon.addProject(`photon-cli-test-${hex('c')}-project`, minutesAgo(OLD), {
      organizationId: OTHER_ORGANIZATION
    })
    photon.addProject('photon-cli-test-plan-project', minutesAgo(OLD))
    photon.addProject(`photon-cli-test-${hex('A')}-project`, minutesAgo(OLD))
    photon.addOauthClient(
      `photon-cli-test-${hex('d')}-oauth-client`,
      minutesAgo(30)
    )
    photon.addOauthClient(
      `photon-cli-test-${hex('e')}-oauth-client`,
      minutesAgo(OLD),
      OTHER_ORGANIZATION
    )

    const removals = await remove(photon, sweepScope(NOW))

    expect(removals.map(({ name, result }) => [name, result])).toEqual([
      [`photon-cli-test-${hex('a')}-project`, 'deleted']
    ])
    expect(photon.liveProjects()).toEqual([
      'my-photon-cli-test-app',
      `photon-cli-test-${hex('b')}-project`,
      `photon-cli-test-${hex('c')}-project`,
      'photon-cli-test-plan-project',
      `photon-cli-test-${hex('A')}-project`
    ])
    expect(photon.oauthClients).toHaveLength(2)
    const list = photon.requests.find(({ url }) =>
      url.pathname.endsWith('/projects')
    )
    expect(list?.url.pathname).toBe(
      `/v1/organizations/${ORGANIZATION}/projects`
    )
    expect(list?.url.searchParams.get('query')).toBe('photon-cli-test-')
    expect(list?.url.searchParams.get('createdBefore')).toBe(minutesAgo(120))
  })

  it.each([
    ['list', undefined],
    ['list', ''],
    ['list', 'Delete'],
    ['list', 'true'],
    ['delete', 'delete']
  ] as const)('reads %s from PRODUCTION_TEST_SWEEP=%s', (mode, value) => {
    expect(sweepMode(value)).toBe(mode)
  })

  const leftovers = () => {
    const photon = fakePhoton()
    const project = photon.addProject(
      `photon-cli-test-${hex('1')}-project`,
      minutesAgo(OLD)
    )
    const client = photon.addOauthClient(
      `photon-cli-test-${hex('2')}-oauth-client-renamed`,
      minutesAgo(OLD)
    )
    const key = photon.addServiceKey(
      `photon-cli-test-${hex('3')}-service-key`,
      minutesAgo(OLD)
    )
    photon.addServiceKey(
      `photon-cli-test-${hex('4')}-service-key`,
      minutesAgo(OLD),
      {
        revokedAt: minutesAgo(OLD - 1)
      }
    )
    const expired = photon.addServiceKey(
      `photon-cli-test-${hex('5')}-service-key`,
      minutesAgo(OLD),
      {
        expiresAt: minutesAgo(1)
      }
    )
    photon.addServiceKey(
      `photon-cli-test-${hex('6')}-service-key`,
      minutesAgo(OLD),
      {
        serviceKeyId: OWN_KEY_ID
      }
    )
    return { client, expired, key, photon, project }
  }

  it('lists every leftover with its ID and creation time, and deletes nothing, unless told to delete', async () => {
    const { client, expired, key, photon, project } = leftovers()

    const removals = await remove(photon, sweepScope(NOW), 'list')

    expect(removals).toEqual([
      {
        createdAt: minutesAgo(OLD),
        id: project.projectId,
        kind: 'project',
        name: project.name,
        result: 'listed'
      },
      {
        createdAt: minutesAgo(OLD),
        id: client.id,
        kind: 'OAuth client',
        name: client.name,
        result: 'listed'
      },
      {
        createdAt: minutesAgo(OLD),
        id: key.serviceKeyId,
        kind: 'account service key',
        name: key.name,
        result: 'listed'
      },
      {
        createdAt: minutesAgo(OLD),
        id: expired.serviceKeyId,
        kind: 'account service key',
        name: expired.name,
        result: 'listed'
      }
    ])
    expect(photon.deletes()).toEqual([])
    expect(removalTable(removals)).toEqual([
      '| Kind | Name | ID | Created | Result |',
      '| --- | --- | --- | --- | --- |',
      `| project | \`${String(project.name)}\` | \`${String(project.projectId)}\` | ${minutesAgo(OLD)} | listed, not deleted |`,
      `| OAuth client | \`${String(client.name)}\` | \`${String(client.id)}\` | ${minutesAgo(OLD)} | listed, not deleted |`,
      `| account service key | \`${String(key.name)}\` | \`${String(key.serviceKeyId)}\` | ${minutesAgo(OLD)} | listed, not deleted |`,
      `| account service key | \`${String(expired.name)}\` | \`${String(expired.serviceKeyId)}\` | ${minutesAgo(OLD)} | listed, not deleted |`
    ])
  })

  it('deletes every leftover when told to, an expired key included, never a revoked key or the key it signs in with', async () => {
    const { client, expired, key, photon, project } = leftovers()
    const logged: string[] = []

    const { failures, removals } = await removeLeftovers({
      api: new PhotonApi({
        fetch: photon.fetch,
        serviceKey: SERVICE_KEY,
        wait: noWait
      }),
      mode: 'delete',
      onRemoval: ({ name, result }) => {
        logged.push(`${name}: ${result}`)
      },
      organizationId: ORGANIZATION,
      scope: sweepScope(NOW),
      serviceKey: SERVICE_KEY
    })

    expect(failures).toEqual([])
    expect(logged).toEqual(
      removals.map(({ name, result }) => `${name}: ${result}`)
    )
    expect(removals.map(({ result }) => result)).toEqual([
      'deleted',
      'deleted',
      'deleted',
      'deleted'
    ])
    expect(photon.deletes()).toEqual([
      `/v1/projects/${String(project.projectId)}`,
      `/v1/organizations/${ORGANIZATION}/oauth/clients/${String(client.id)}`,
      `/v1/account/service-keys/${String(key.serviceKeyId)}`,
      `/v1/account/service-keys/${String(expired.serviceKeyId)}`
    ])
    expect(
      photon.serviceKeys.find(({ serviceKeyId }) => serviceKeyId === OWN_KEY_ID)
        ?.revokedAt
    ).toBeNull()
  })

  it('reads each page of the project list with the same search', async () => {
    const photon = fakePhoton()
    for (let index = 0; index < 150; index += 1) {
      photon.addProject(
        `photon-cli-test-${index.toString(16).padStart(12, '0')}-project`,
        minutesAgo(OLD + index)
      )
    }

    const removals = await remove(photon, sweepScope(NOW), 'list')

    expect(removals).toHaveLength(150)
    const pages = photon.requests.filter(({ url }) =>
      url.pathname.endsWith('/projects')
    )
    expect(
      pages.map(({ url }) => [
        url.searchParams.get('query'),
        url.searchParams.get('pageSize'),
        url.searchParams.get('pageToken'),
        url.searchParams.get('createdBefore')
      ])
    ).toEqual([
      ['photon-cli-test-', '100', null, minutesAgo(120)],
      ['photon-cli-test-', '100', '100', minutesAgo(120)]
    ])
  })
})

describe('production test leftovers and odd answers', () => {
  it("finds and deletes a project whose answer lacks fields the CLI's SDK requires and has fields it doesn't know", async () => {
    const photon = fakePhoton()
    const [first] = jobPrefixes()
    const project = photon.addProject(`${first}-project`, minutesAgo(5), {
      agentProfile: undefined,
      somethingNew: { nested: [1, 2, 3] },
      updatedAt: undefined
    })
    expect(project).not.toHaveProperty('createdByAccountId')

    const removals = await cleanUpJob(photon)

    expect(removals.map(({ name, result }) => [name, result])).toEqual([
      [`${first}-project`, 'deleted']
    ])
    expect(photon.liveProjects()).toEqual([])
  })

  it('fails, naming the resource and the request ID, when a delete answers 500 after three attempts, and still deletes the rest', async () => {
    const photon = fakePhoton({ deleteStatuses: [500, 500, 500] })
    const [first, second] = jobPrefixes()
    const failing = photon.addProject(`${first}-project`, minutesAgo(5))
    photon.addProject(`${second}-project`, minutesAgo(4))

    const result = await report(photon, jobScope(jobPrefixes()))
    const { removals } = result

    expect(removals).toEqual([
      {
        createdAt: minutesAgo(5),
        detail: `DELETE /v1/projects/${String(failing.projectId)} answered 500 INTERNAL`,
        id: failing.projectId,
        kind: 'project',
        name: `${first}-project`,
        requestId: 'req_7',
        result: 'failed'
      },
      expect.objectContaining({ name: `${second}-project`, result: 'deleted' })
    ])
    expect(reportFailed(result)).toBe(true)
    const attempts = photon.requests.filter(
      ({ method, url }) =>
        method === 'DELETE' && url.pathname.endsWith(String(failing.projectId))
    )
    expect(attempts).toHaveLength(3)
    expect(
      new Set(attempts.map(({ headers }) => headers.get('idempotency-key')))
        .size
    ).toBe(1)
    expect(removalTable(removals)[2]).toBe(
      `| project | \`${first}-project\` | \`${String(failing.projectId)}\` | ${minutesAgo(5)} | delete failed: DELETE /v1/projects/${String(failing.projectId)} answered 500 INTERNAL: request req_7 |`
    )
  })

  it('deletes after a server error that a second attempt gets past, and counts a 404 as already deleted', async () => {
    const photon = fakePhoton({ deleteStatuses: [503] })
    const [first, second] = jobPrefixes()
    photon.addProject(`${first}-project`, minutesAgo(5))
    const client = photon.addOauthClient(
      `${second}-oauth-client`,
      minutesAgo(5)
    )
    const result = await report(
      photon,
      jobScope(jobPrefixes()),
      'delete',
      async (url, init) => {
        const response = await photon.fetch(url, init)
        if (init.method === 'DELETE' && url.includes(String(client.id))) {
          photon.oauthClients.length = 0
          return new Response(null, { status: 404 })
        }
        return response
      }
    )

    expect(
      result.removals.map(({ name, result: done }) => [name, done])
    ).toEqual([
      [`${first}-project`, 'deleted'],
      [`${second}-oauth-client`, 'gone']
    ])
    expect(reportFailed(result)).toBe(false)
  })

  it('fails the step, naming the request ID, when a list is refused, and still deletes what the other lists found', async () => {
    const photon = fakePhoton({ listStatus: 403 })
    const [first] = jobPrefixes()
    photon.addProject(`${first}-project`, minutesAgo(5))
    photon.addOauthClient(`${first}-oauth-client`, minutesAgo(5))
    photon.addServiceKey(`${first}-service-key`, minutesAgo(5))

    const result = await report(photon, jobScope(jobPrefixes()))

    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]).toMatchObject({
      message: `GET /v1/organizations/${ORGANIZATION}/projects?pageSize=100&query=${first} answered 403 FORBIDDEN`,
      requestId: 'req_1'
    })
    expect(result.failures.map(failureText)).toEqual([
      `GET /v1/organizations/${ORGANIZATION}/projects?pageSize=100&query=${first} answered 403 FORBIDDEN: request req_1`
    ])
    expect(
      result.removals.map(({ name, result: done }) => [name, done])
    ).toEqual([
      [`${first}-oauth-client`, 'deleted'],
      [`${first}-service-key`, 'deleted']
    ])
    expect(reportFailed(result)).toBe(true)
  })

  it('fails the step instead of passing over a matching project it cannot read the ID of', async () => {
    const photon = fakePhoton()
    const [first] = jobPrefixes()
    photon.addProject(`${first}-project`, minutesAgo(5), {
      projectId: undefined
    })

    const result = await report(photon, jobScope(jobPrefixes()))

    expect(result.failures.map(({ message }) => message)).toEqual([
      `The project named ${first}-project has no projectId`
    ])
    expect(reportFailed(result)).toBe(true)
  })

  it('counts a delete whose success answer breaks off as done, and tries again after an error answer that breaks off', async () => {
    const photon = fakePhoton({ deleteStatuses: [503] })
    const [first] = jobPrefixes()
    const project = photon.addProject(`${first}-project`, minutesAgo(5))
    const broken = (response: Response) =>
      new Response(
        new ReadableStream({
          start: (controller) => {
            controller.error(new Error('the connection was reset'))
          }
        }),
        { headers: response.headers, status: response.status }
      )

    const result = await report(
      photon,
      jobScope(jobPrefixes()),
      'delete',
      async (url, init) => {
        const response = await photon.fetch(url, init)
        return init.method === 'DELETE' ? broken(response) : response
      }
    )

    expect(
      result.removals.map(({ name, result: done }) => [name, done])
    ).toEqual([[`${first}-project`, 'deleted']])
    expect(photon.deletes()).toEqual([
      `/v1/projects/${String(project.projectId)}`,
      `/v1/projects/${String(project.projectId)}`
    ])
    expect(photon.liveProjects()).toEqual([])
    expect(reportFailed(result)).toBe(false)
  })

  it('fails a list whose answer breaks off on every attempt, naming the request ID', async () => {
    const photon = fakePhoton()
    const result = await report(
      photon,
      sweepScope(NOW),
      'list',
      async (url, init) => {
        const response = await photon.fetch(url, init)
        return url.includes('/oauth/clients')
          ? new Response(
              new ReadableStream({
                start: (controller) => {
                  controller.error(new Error('the connection was reset'))
                }
              }),
              { headers: response.headers, status: 200 }
            )
          : response
      }
    )

    expect(result.failures.map(failureText)).toEqual([
      `GET /v1/organizations/${ORGANIZATION}/oauth/clients answered 200, and its body couldn't be read: the connection was reset: request req_4`
    ])
    expect(
      photon.requests.filter(({ url }) =>
        url.pathname.endsWith('/oauth/clients')
      )
    ).toHaveLength(3)
  })
})

describe('production test steps', () => {
  const step = (photon: FakePhoton, fetch: Fetch = photon.fetch) => {
    const lines: string[] = []
    return {
      lines,
      options: {
        api: new PhotonApi({ fetch, serviceKey: SERVICE_KEY, wait: noWait }),
        organizationId: ORGANIZATION,
        serviceKey: SERVICE_KEY,
        write: (line: string) => {
          lines.push(line)
        }
      }
    }
  }
  const OLD = 3 * 60

  it("passes the job's step, with no summary, when the test left nothing", async () => {
    const photon = fakePhoton()
    const { lines, options } = step(photon)

    const result = await cleanupStep({
      ...options,
      prefixes: jobPrefixes(),
      target: TARGET
    })

    expect(result).toEqual({ exitCode: 0, summary: [] })
    expect(lines).toEqual([
      `Nothing named ${jobPrefixes()
        .map((prefix) => `${prefix}-*`)
        .join(
          ' or '
        )} is left in ${ORGANIZATION} or among the account's service keys.`
    ])
  })

  it("fails the job's step when a delete fails, and says so in the summary", async () => {
    const photon = fakePhoton({ deleteStatuses: [500, 500, 500] })
    const [first] = jobPrefixes()
    photon.addProject(`${first}-project`, minutesAgo(5))
    const { lines, options } = step(photon)

    const result = await cleanupStep({
      ...options,
      prefixes: jobPrefixes(),
      target: TARGET
    })

    expect(result.exitCode).toBe(1)
    expect(result.summary.slice(0, 3)).toEqual([
      `## Left by the test: ${TARGET}`,
      '',
      `The test didn't delete these, named ${jobPrefixes()
        .map((prefix) => `${prefix}-*`)
        .join(
          ' or '
        )}, so the job's last step tried to. Each row has its result.`
    ])
    expect(result.summary.join('\n')).toContain('delete failed')
    expect(lines.at(-1)).toMatch(JOB_WARNING)
  })

  it("fails the job's step when a list fails, naming it and its request ID in the log and the summary", async () => {
    const photon = fakePhoton({ listStatus: 403 })
    const { lines, options } = step(photon)

    const result = await cleanupStep({
      ...options,
      prefixes: jobPrefixes(),
      target: TARGET
    })

    const failed = `GET /v1/organizations/${ORGANIZATION}/projects?pageSize=100&query=${jobPrefixes()[0] ?? ''} answered 403 FORBIDDEN: request req_1`
    expect(result.exitCode).toBe(1)
    expect(lines).toEqual([`::error title=List failed::${failed}`])
    expect(result.summary).toEqual([
      `## Left by the test: ${TARGET}`,
      '',
      "These lists failed, so what they hold wasn't checked:",
      '',
      `- ${failed}`,
      ''
    ])
  })

  it('passes the sweep in list mode and warns, with every leftover in the summary', async () => {
    const photon = fakePhoton()
    const project = photon.addProject(
      `photon-cli-test-${'f'.repeat(12)}-project`,
      minutesAgo(OLD)
    )
    const { lines, options } = step(photon)

    const result = await sweepStep({ ...options, mode: 'list', now: NOW })

    expect(result.exitCode).toBe(0)
    expect(photon.deletes()).toEqual([])
    expect(result.summary).toEqual([
      '## Left by earlier production test runs',
      '',
      `Projects and OAuth clients in \`${ORGANIZATION}\`, and service keys of the account the test signs in as, named \`photon-cli-test-<12 hex digits>-*\` and created before ${minutesAgo(120)}, 2 hours before this check.`,
      '',
      "Listed only: the repository variable `PRODUCTION_TEST_SWEEP` isn't `delete`, so nothing was deleted.",
      '',
      '| Kind | Name | ID | Created | Result |',
      '| --- | --- | --- | --- | --- |',
      `| project | \`${String(project.name)}\` | \`${String(project.projectId)}\` | ${minutesAgo(OLD)} | listed, not deleted |`,
      ''
    ])
    expect(lines.at(-1)).toMatch(SWEEP_WARNING)
  })

  it('passes the sweep in delete mode once every delete is done', async () => {
    const photon = fakePhoton()
    photon.addProject(
      `photon-cli-test-${'f'.repeat(12)}-project`,
      minutesAgo(OLD)
    )
    const { lines, options } = step(photon)

    const result = await sweepStep({ ...options, mode: 'delete', now: NOW })

    expect(result.exitCode).toBe(0)
    expect(photon.liveProjects()).toEqual([])
    expect(result.summary[4]).toBe(
      'Deleted one at a time, because the repository variable `PRODUCTION_TEST_SWEEP` is `delete`. Each row has its result.'
    )
    expect(lines.some((line) => line.startsWith('::warning'))).toBe(false)
  })

  it('says none is left when the sweep finds nothing', async () => {
    const photon = fakePhoton()
    const { options } = step(photon)

    const result = await sweepStep({ ...options, mode: 'list', now: NOW })

    expect(result.exitCode).toBe(0)
    expect(result.summary.slice(-2)).toEqual(['None is left.', ''])
  })
})

describe('production test cleanup commands', () => {
  it.each([['cleanup', '--run', RUN, '--target', TARGET], ['sweep']])(
    '%s refuses to run without the test key',
    async (...args) => {
      const result = await execFileAsync(
        process.execPath,
        [
          '--import',
          'tsx',
          PRODUCTION_TEST_COMMAND,
          ...args,
          '--organization',
          ORGANIZATION
        ],
        {
          cwd: ROOT,
          env: { PATH: process.env.PATH },
          timeout: RUN_TIMEOUT_MS
        }
      ).catch((error: unknown) => error as { code: number; stderr: string })
      expect(result).toMatchObject({
        code: 1,
        stderr: 'PHOTON_TEST_SERVICE_KEY is not set.\n'
      })
    }
  )
})
