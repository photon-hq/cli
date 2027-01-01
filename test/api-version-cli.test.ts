import { expect, test, vi } from 'vitest'
import { SDK_API_VERSION } from '#sdk-version'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import {
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  terminalInvoker
} from './project-test-support.ts'

test.each([
  { date: SDK_API_VERSION, env: {}, source: 'default' },
  {
    date: '2028-01-01',
    env: { PHOTON_API_VERSION: ' 2028-01-01 ' },
    source: 'env'
  }
])(
  'auth status reports the $source date sent by the SDK and raw API',
  async ({ date, env, source }) => {
    const { configDirectory } = await createAuthenticatedConfig()
    const sent: (string | null)[] = []
    const run = terminalInvoker(configDirectory, asProjectScope({}), {
      env,
      fetch: (input, init) => {
        sent.push(new Request(input, init).headers.get('Photon-Version'))
        return Promise.resolve(
          Response.json({
            accountId: 'account_123',
            createdAt: null,
            deletedAt: null,
            email: 'ada@example.test',
            firstName: 'Ada',
            lastName: 'Lovelace',
            phoneNumber: null,
            phoneVerifiedAt: null,
            pictureUrl: 'https://images.example.test/ada.png',
            updatedAt: null
          })
        )
      }
    })
    const status = await run(['auth', 'status'])
    expect(status.exitCodes, status.stdout).toEqual([])
    expect(status.stdout).toContain(`API version: ${SDK_API_VERSION} (default)`)
    if (source === 'default') {
      expect(status.stdout).not.toContain('api only:')
    } else {
      expect(status.stdout).toContain(
        `API version for ${CLI_NAME} api only: ${date} (${source})`
      )
    }
    const raw = await run(['api', '/v1/account'])
    expect(raw.exitCodes).toEqual([])
    expect(sent).toEqual([SDK_API_VERSION, date])
    const json = await run(['auth', 'status', '--json'])
    expect(json.exitCodes).toEqual([])
    const document = JSON.parse(json.stdout)
    expect(document.state).toBe('authenticated')
    expect(document.apiVersion).toBe(SDK_API_VERSION)
    expect(document.source).toBe('stored')
    if (source === 'env') {
      expect(json.stdout).not.toContain(date)
    }
    expect(sent).toEqual([SDK_API_VERSION, date, SDK_API_VERSION])
  }
)

test.each([
  ['whoami', '1998-01-01'],
  ['event-type list --api-version 2026-07-01', SDK_API_VERSION],
  ['project webhook api-version list', '2026-10-01'],
  ['auth status', SDK_API_VERSION],
  ['telemetry status', '1998-01-01']
])(
  '%s rejects --photon-version as an unknown option',
  async (command, date) => {
    const { configDirectory } = await createAuthenticatedConfig()
    const fetch = vi.fn<typeof globalThis.fetch>()
    const run = terminalInvoker(configDirectory, asProjectScope({}), {
      env: { PHOTON_API_VERSION: '1999-01-01' },
      fetch
    })
    const args = command.split(' ')
    const result = await run([...args, '--photon-version', date, '--json'])
    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: 'Unknown option: --photon-version'
    })
    const help = await run([...args, '--help'])
    expect(help.stdout).not.toContain('--photon-version')
    expect(fetch).not.toHaveBeenCalled()
  }
)

test('api advertises --photon-version and rejects impossible dates locally', async () => {
  const { configDirectory } = await createAuthenticatedConfig()
  const fetch = vi.fn<typeof globalThis.fetch>()
  const run = terminalInvoker(configDirectory, asProjectScope({}), { fetch })
  const help = await run(['api', '--help'])
  expect(help.stdout).toContain('--photon-version')
  const result = await run([
    'api',
    '/v1/account',
    '--photon-version',
    '2026-02-30',
    '--json'
  ])
  expect(result.exitCodes).toEqual([2])
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: 'ARGUMENT_VALIDATION',
    detail: '--photon-version must be a valid date in YYYY-MM-DD format.'
  })
  expect(fetch).not.toHaveBeenCalled()
})

test.each([
  { args: [], date: '1999-01-01', option: 'PHOTON_API_VERSION', source: 'env' },
  {
    args: ['--photon-version', '1998-01-01'],
    date: '1998-01-01',
    option: '--photon-version',
    source: 'flag'
  }
])(
  'raw requests send the $source date and name it on a 400',
  async ({ args, date, source, option }) => {
    const { configDirectory } = await createAuthenticatedConfig()
    const sent: (string | null)[] = []
    const run = terminalInvoker(configDirectory, asProjectScope({}), {
      env: { PHOTON_API_VERSION: '1999-01-01' },
      fetch: (input, init) => {
        sent.push(new Request(input, init).headers.get('Photon-Version'))
        return Promise.resolve(
          Response.json(
            {
              code: 'INVALID_API_VERSION',
              supportedVersions: [SDK_API_VERSION]
            },
            { status: 400 }
          )
        )
      }
    })
    const raw = await run(['api', '/v1/account', ...args, '--json'])
    expect(raw.exitCodes).toEqual([1])
    expect(sent).toEqual([date])
    expect(JSON.parse(raw.stdout).error).toMatchObject({
      code: 'INVALID_API_VERSION',
      message: expect.stringContaining(`${date} (${source})`),
      next: [{ description: expect.stringContaining(option) }]
    })
  }
)

test('typed requests ignore the raw environment override', async () => {
  const { configDirectory } = await createAuthenticatedConfig()
  const sent: (string | null)[] = []
  const run = terminalInvoker(configDirectory, asProjectScope({}), {
    env: { PHOTON_API_VERSION: '1999-01-01' },
    fetch: (input, init) => {
      sent.push(new Request(input, init).headers.get('Photon-Version'))
      return Promise.resolve(
        Response.json({
          apiVersion: '2026-07-01',
          eventTypes: [
            {
              audience: 'agent',
              description: 'A message was received.',
              schemaUrl:
                'https://api.example.test/v1/event-types/message.received/schema?apiVersion=2026-07-01',
              type: 'message.received'
            }
          ]
        })
      )
    }
  })
  const result = await run([
    'event-type',
    'list',
    '--api-version',
    '2026-07-01'
  ])
  expect(result.exitCodes, result.stderr).toEqual([])
  expect(result.stdout).toContain('message.received')
  expect(result.stderr).toBe('')
  expect(sent).toEqual([SDK_API_VERSION])
})

test('an explicit raw header wins for the call and its version error', async () => {
  const { configDirectory } = await createAuthenticatedConfig()
  const run = terminalInvoker(configDirectory, asProjectScope({}), {
    env: { PHOTON_API_VERSION: '2028-01-01' },
    fetch: (input, init) => {
      const date = new Request(input, init).headers.get('Photon-Version')
      return Promise.resolve(
        date === '2020-01-01'
          ? Response.json(
              {
                code: 'RETIRED_API_VERSION',
                supportedVersions: ['2028-03-01']
              },
              { status: 410 }
            )
          : new Response('ok', { headers: { 'Photon-Version': date ?? '' } })
      )
    }
  })
  const args = ['api', '/v1/account', '--photon-version=2028-02-01', '-i']
  const retired = await run([...args, '-H', 'photon-version: 2020-01-01'])
  expect(retired.exitCodes).toEqual([1])
  expect(retired.stderr).toContain(
    '2020-01-01 (header). Supported versions: 2028-03-01.'
  )
  expect(retired.stderr).toContain(
    'Choose a supported date for -H Photon-Version.'
  )
  const json = await run([
    'api',
    '/v1/account',
    '-H',
    'Photon-Version: 2020-01-01',
    '--json'
  ])
  expect(json.exitCodes).toEqual([1])
  expect(JSON.parse(json.stdout).error).toMatchObject({
    code: 'RETIRED_API_VERSION',
    message: expect.stringContaining('2020-01-01 (header)'),
    next: [{ description: 'Choose a supported date for -H Photon-Version.' }]
  })
  const response = await run([...args, '-H', 'Photon-Version: 2028-03-01'])
  expect(response.exitCodes).toEqual([])
  expect(response.stdout).toContain('photon-version: 2028-03-01')
  expect(response.stdout.endsWith('ok')).toBe(true)
})

const spaceWrite = [
  'api',
  '/v1/projects/pho_prj_00000000000000000000000001/spaces',
  '-F',
  'platform=whatsapp',
  '--idempotency-key',
  'space-1',
  '--yes'
]

const retryableWrite = async () => {
  const { configDirectory } = await createAuthenticatedConfig()
  const requests: Request[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    requests.push(new Request(input, init))
    return Promise.resolve(
      requests.length === 1
        ? Response.json(
            { code: 'UPSTREAM_UNAVAILABLE', status: 503 },
            { headers: { 'retry-after': '3600' }, status: 503 }
          )
        : Response.json({ created: true }, { status: 201 })
    )
  }
  const cli = (env: NodeJS.ProcessEnv) =>
    cliInvoker(configDirectory, asProjectScope({}), { env, fetch })
  return { cli, configDirectory, fetch, requests }
}

test.each([
  { args: [], date: '2028-01-01', source: 'environment' },
  {
    args: ['--photon-version', '2028-02-01'],
    date: '2028-02-01',
    source: 'flag'
  },
  {
    args: [
      '--photon-version',
      '2028-02-01',
      '-H',
      'photon-version: 2028-03-01'
    ],
    date: '2028-03-01',
    source: 'header'
  }
])(
  'a raw write replays at the original $source date',
  async ({ args, date }) => {
    const { cli, requests } = await retryableWrite()
    const write = cli({ PHOTON_API_VERSION: '2028-01-01' })
    const failed = await write([
      ...spaceWrite,
      '-H',
      'X-Trace: replay',
      ...args
    ])
    expect(failed.exitCodes).toEqual([1])
    const replay = cli({ PHOTON_API_VERSION: '2028-04-01' })
    const listed = await replay(['operation', 'list'])
    const { operations } = JSON.parse(listed.stdout)
    expect(operations).toHaveLength(1)
    const result = await replay([
      'operation',
      'replay',
      operations[0].operationId,
      '--yes'
    ])
    expect(result.exitCodes, result.stdout).toEqual([])
    expect(
      requests.map(({ headers }) => headers.get('Photon-Version'))
    ).toEqual([date, date])
    for (const request of requests) {
      expect(request.headers.get('X-Trace')).toBe('replay')
      expect(request.headers.get('Idempotency-Key')).toBe('space-1')
    }
  }
)

test.each([
  { first: {}, retry: { PHOTON_API_VERSION: SDK_API_VERSION } },
  { first: { PHOTON_API_VERSION: SDK_API_VERSION }, retry: {} }
])(
  'the same key and date survive switching from $first to $retry',
  async ({ first, retry }) => {
    const { cli, requests } = await retryableWrite()
    const failed = await cli(first)(spaceWrite)
    expect(failed.exitCodes).toEqual([1])
    const retried = await cli(retry)(spaceWrite)
    expect(retried.exitCodes, retried.stdout).toEqual([])
    expect(requests).toHaveLength(2)
    for (const request of requests) {
      expect(request.headers.get('Photon-Version')).toBe(SDK_API_VERSION)
      expect(request.headers.get('Idempotency-Key')).toBe('space-1')
    }
  }
)

test('a raw write uses the same key when a header and the environment select the same date', async () => {
  const { cli, requests } = await retryableWrite()
  const args = [...spaceWrite, '-H', 'X-Trace: replay']
  const first = cli({})
  const failed = await first([...args, '-H', 'photon-version: 2028-02-01'])
  expect(failed.exitCodes).toEqual([1])
  const { operationId } = JSON.parse(failed.stdout).error
  const view = await first(['operation', 'view', operationId])
  const retry = cli({ PHOTON_API_VERSION: '2028-02-01' })
  const retried = await retry(args)
  expect(retried.exitCodes, retried.stdout).toEqual([])
  expect(JSON.parse(view.stdout).operation.input.headers).toEqual([
    'Photon-Version',
    'X-Trace'
  ])
  expect(requests.map(({ headers }) => headers.get('Photon-Version'))).toEqual([
    '2028-02-01',
    '2028-02-01'
  ])
})

test('a raw write at the build date keeps it when a newer CLI replays it', async ({
  onTestFinished
}) => {
  const { cli, configDirectory, fetch, requests } = await retryableWrite()
  const write = cli({})
  const failed = await write(spaceWrite)
  expect(failed.exitCodes).toEqual([1])
  const { operations } = JSON.parse((await write(['operation', 'list'])).stdout)
  const { operationId } = operations[0]
  const view = await write(['operation', 'view', operationId])

  const newerDate = `${Number(SDK_API_VERSION.slice(0, 4)) + 1}-01-01`
  vi.resetModules()
  vi.doMock('#sdk-version', async (original) => ({
    ...(await original<typeof import('#sdk-version')>()),
    SDK_API_VERSION: newerDate
  }))
  onTestFinished(() => {
    vi.doUnmock('#sdk-version')
    vi.resetModules()
  })
  const { runCli: upgraded } = await import('../src/main.ts')
  const { BUILD_API_VERSION } = await import('../src/core/api-version.ts')
  expect(BUILD_API_VERSION.date).toBe(newerDate)
  const exitCodes: number[] = []
  const stdout = collector()
  await upgraded(['operation', 'replay', operationId, '--yes', '--json'], {
    configDirectory,
    env: {},
    fetch,
    now: () => TEST_NOW,
    platform: 'linux',
    setExitCode: (code) => exitCodes.push(code),
    stderr: collector(),
    stdout
  })
  expect(exitCodes, stdout.value()).toEqual([])
  expect(requests.map(({ headers }) => headers.get('Photon-Version'))).toEqual([
    SDK_API_VERSION,
    SDK_API_VERSION
  ])
  expect(JSON.parse(view.stdout).operation.input.headers).toEqual([
    'Photon-Version'
  ])
})

test('webhook creation requires the event date and sends it separately from the request date', async () => {
  const { configDirectory } = await createAuthenticatedConfig()
  const requests: Request[] = []
  const args = [
    'project',
    'webhook',
    'create',
    '--project',
    'pho_prj_00000000000000000000000001',
    '--name',
    'Events',
    '--url',
    'https://hooks.example.test/events',
    '--all-events',
    '--yes'
  ]
  const exitCodes: number[] = []
  const stderr = collector()
  const options = {
    configDirectory,
    env: { PHOTON_API_VERSION: '1999-01-01' },
    fetch: (input: string | URL | Request, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return Promise.resolve(
        Response.json(
          {
            code: 'INVALID_API_VERSION',
            detail: 'sensitive detail',
            supportedVersions: ['2028-02-01', 'not-a-date']
          },
          { status: 400 }
        )
      )
    },
    now: () => TEST_NOW,
    platform: 'linux' as const,
    setExitCode: (code: number) => exitCodes.push(code),
    stderr,
    stdout: collector()
  }
  await runCli(args, options)
  expect(exitCodes).toEqual([2])
  expect(requests).toHaveLength(0)
  await runCli([...args, '--api-version', '2027-12-01'], options)
  expect(exitCodes).toEqual([2, 1])
  expect(requests).toHaveLength(1)
  expect(requests[0]?.headers.get('Photon-Version')).toBe(SDK_API_VERSION)
  expect(await requests[0]?.json()).toMatchObject({ apiVersion: '2027-12-01' })
  expect(stderr.value()).toContain(
    `${SDK_API_VERSION} (default). Supported versions: 2028-02-01.`
  )
  expect(stderr.value()).toContain(
    'Next: Upgrade the CLI to use a supported API version.'
  )
  expect(stderr.value()).not.toContain('sensitive detail')
  expect(stderr.value()).not.toContain('not-a-date')
})
