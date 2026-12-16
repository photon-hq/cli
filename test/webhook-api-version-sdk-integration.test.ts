import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import type { GetWebhookDestinationOutput } from '#sdk-operations'
import { IGNORED_IDEMPOTENCY_KEY_WARNING } from '../src/commands/args.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import { type Declared, webhookStatus } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const destinationId = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const destinationPath = `/v1/projects/${projectId}/webhooks/destinations/${destinationId}`
const edit = `${CLI_NAME} project webhook edit ${destinationId} --project ${projectId}`
const ping = `${CLI_NAME} project webhook ping ${destinationId} --project ${projectId}`
const MOVE_AND_DISABLE =
  'Move it and disable it in one request; while it is disabled, Photon drops its events, including queued ones that come due'

// The API's two refusals, word for word.
const NOT_DISABLED =
  'apiVersion changes only when the destination is disabled before or after the request; send it together with status disabled, or with status enabled while the destination is disabled to deliver on that version'
const RETIRED =
  'apiVersion is retired and cannot be selected; while the destination is disabled, send a selectable apiVersion from the webhook API version catalog together with status enabled to move it in place'

const destination = ({
  status = 'enabled',
  ...overrides
}: Partial<
  Omit<
    Declared<NonNullable<GetWebhookDestinationOutput>>,
    'disabledReason' | 'status'
  >
> & { readonly status?: string }) =>
  ({
    apiVersion: '2026-07-01',
    createdAt: '2026-07-31T18:00:00.000Z',
    deletedAt: null,
    description: null,
    enabledEvents: ['message.created'],
    id: destinationId,
    name: 'SDK hook',
    projectId,
    updatedAt: '2026-07-31T18:00:00.000Z',
    url: 'https://hooks.example.test/sdk',
    ...overrides,
    ...webhookStatus(status)
  }) satisfies Declared<NonNullable<GetWebhookDestinationOutput>>

// The API's own 409 for each binding precondition.
const notDisabled = {
  code: 'WEBHOOK_DESTINATION_NOT_DISABLED',
  detail: NOT_DISABLED,
  status: 409,
  title: 'Webhook Destination Not Disabled',
  type: 'https://photon.codes/docs/problems/webhook-destination-not-disabled'
}
const retired = {
  code: 'WEBHOOK_API_VERSION_RETIRED',
  detail: RETIRED,
  status: 409,
  title: 'Webhook API Version Retired',
  type: 'https://photon.codes/docs/problems/webhook-api-version-retired'
}

interface CapturedRequest {
  body: string
  headers: IncomingHttpHeaders
  method: string
  pathname: string
  search: string
}

const servers: ReturnType<typeof createServer>[] = []

const readBody = async (request: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  return Buffer.concat(chunks).toString('utf8')
}

const writeJson = (
  response: ServerResponse,
  body: unknown,
  status: number
): void => {
  response.writeHead(status, {
    'content-type':
      status < 400 ? 'application/json' : 'application/problem+json',
    'x-request-id': 'request_webhook_api_version'
  })
  response.end(JSON.stringify(body))
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
})

const webhookApi = async (patched: { body: object; status: number }) => {
  const requests: CapturedRequest[] = []
  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET'
    const { pathname, search } = new URL(request.url ?? '/', 'http://localhost')
    requests.push({
      body: await readBody(request),
      headers: request.headers,
      method,
      pathname,
      search
    })
    if (pathname === destinationPath && method === 'PATCH') {
      writeJson(response, patched.body, patched.status)
      return
    }
    writeJson(response, { code: 'NOT_FOUND' }, 404)
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    baseUrl
  )
  const runEdit = async (args: string[]) => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli(
      [
        'project',
        'webhook',
        'edit',
        destinationId,
        '--project',
        projectId,
        '--yes',
        ...args
      ],
      {
        baseUrl,
        configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  const sent = () =>
    requests.map(({ body, method }) => ({
      body: body === '' ? undefined : (JSON.parse(body) as unknown),
      method
    }))
  return { requests, runEdit, sent }
}

test('moves a disabled destination to another API version in place without an Idempotency-Key header', async () => {
  const moved = destination({ apiVersion: '2026-09-01', status: 'enabled' })
  const api = await webhookApi({ body: moved, status: 200 })

  const result = await api.runEdit([
    '--api-version',
    '2026-09-01',
    '--status',
    'enabled',
    '--idempotency-key',
    'sdk-webhook-move',
    '--json'
  ])

  expect(result.exitCodes).toEqual([])
  expect(result.stderr).toBe(`Warning: ${IGNORED_IDEMPOTENCY_KEY_WARNING}\n`)
  expect(JSON.parse(result.stdout)).toEqual(moved)
  expect(api.sent()).toEqual([
    { body: { apiVersion: '2026-09-01', status: 'enabled' }, method: 'PATCH' }
  ])
  expect(api.requests[0]?.headers['idempotency-key']).toBeUndefined()
})

test('moves an enabled destination to another API version in the request that disables it, from the 409 code alone', async () => {
  const api = await webhookApi({ body: notDisabled, status: 409 })

  const result = await api.runEdit([
    '--api-version',
    '2026-09-01',
    '--no-color'
  ])

  expect(result.exitCodes).toEqual([1])
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe(
    [
      `Error: ${NOT_DISABLED} (WEBHOOK_DESTINATION_NOT_DISABLED)`,
      'Next:',
      `  1. ${MOVE_AND_DISABLE}: ${edit} --api-version 2026-09-01 --status disabled`,
      `  2. Resume deliveries: ${edit} --status enabled`,
      `  3. Check that its endpoint answers: ${ping}`,
      'Request ID: request_webhook_api_version',
      'Docs: https://photon.codes/docs/problems/webhook-destination-not-disabled',
      ''
    ].join('\n')
  )
  expect(api.sent()).toEqual([
    { body: { apiVersion: '2026-09-01' }, method: 'PATCH' }
  ])
})

test("keeps the edit's changes in the move after WEBHOOK_DESTINATION_NOT_DISABLED", async () => {
  const api = await webhookApi({ body: notDisabled, status: 409 })

  const result = await api.runEdit([
    '--api-version',
    '2026-09-01',
    '--all-events',
    '--name',
    'Orders EU',
    '--json'
  ])

  expect(result.exitCodes).toEqual([1])
  expect(JSON.parse(result.stdout).error.next).toEqual([
    {
      description: MOVE_AND_DISABLE,
      run: `${edit} --api-version 2026-09-01 --name 'Orders EU' --all-events --status disabled`
    },
    { description: 'Resume deliveries', run: `${edit} --status enabled` },
    { description: 'Check that its endpoint answers', run: ping }
  ])
  expect(api.sent().map(({ method }) => method)).toEqual(['PATCH'])
})

test('points a request for a retired API version to a selectable one without adding --status, without reading the destination', async () => {
  const api = await webhookApi({ body: retired, status: 409 })

  const result = await api.runEdit(['--api-version', '2026-04-01', '--json'])

  expect(result.exitCodes).toEqual([1])
  expect(JSON.parse(result.stdout)).toMatchObject({
    error: {
      code: 'WEBHOOK_API_VERSION_RETIRED',
      message: RETIRED,
      next: [
        {
          description: 'Find a selectable API version',
          run: `${CLI_NAME} project webhook api-version list --project ${projectId}`
        },
        {
          description: 'Move it to that version instead',
          run: `${edit} --api-version <api-version>`
        }
      ]
    }
  })
  expect(api.sent().map(({ method }) => method)).toEqual(['PATCH'])
})

test('points a destination on a retired API version to a selectable one, keeping explicit --status', async () => {
  const disabledApi = await webhookApi({ body: retired, status: 409 })
  const disabledResult = await disabledApi.runEdit([
    '--status',
    'disabled',
    '--api-version',
    '2026-04-01',
    '--json'
  ])

  expect(disabledResult.exitCodes).toEqual([1])
  expect(JSON.parse(disabledResult.stdout).error.next).toEqual([
    {
      description: 'Find a selectable API version',
      run: `${CLI_NAME} project webhook api-version list --project ${projectId}`
    },
    {
      description: 'Move it to that version instead',
      run: `${edit} --api-version <api-version> --status disabled`
    }
  ])
  expect(disabledApi.sent()).toEqual([
    { body: { apiVersion: '2026-04-01', status: 'disabled' }, method: 'PATCH' }
  ])

  const enabledApi = await webhookApi({ body: retired, status: 409 })
  const enabledResult = await enabledApi.runEdit([
    '--status',
    'enabled',
    '--json'
  ])

  expect(enabledResult.exitCodes).toEqual([1])
  expect(JSON.parse(enabledResult.stdout).error.next).toEqual([
    {
      description: 'Find a selectable API version',
      run: `${CLI_NAME} project webhook api-version list --project ${projectId}`
    },
    {
      description: 'Move it to that version with the same changes',
      run: `${edit} --api-version <api-version> --status enabled`
    }
  ])
  expect(enabledApi.sent()).toEqual([
    { body: { status: 'enabled' }, method: 'PATCH' }
  ])
})

test("keeps the edit's changes without adding --status when no status was given on a retired API version", async () => {
  const api = await webhookApi({ body: retired, status: 409 })

  const result = await api.runEdit([
    '--event',
    'message.created',
    '--name',
    'Orders EU',
    '--json'
  ])

  expect(result.exitCodes).toEqual([1])
  expect(JSON.parse(result.stdout).error.next).toEqual([
    {
      description: 'Find a selectable API version',
      run: `${CLI_NAME} project webhook api-version list --project ${projectId}`
    },
    {
      description: 'Move it to that version with the same changes',
      run: `${edit} --api-version <api-version> --name 'Orders EU' --event message.created`
    }
  ])
  expect(api.sent().map(({ method }) => method)).toEqual(['PATCH'])
})

test('following the retired-version step changes the date and events without turning delivery on', async () => {
  const refused = await webhookApi({ body: retired, status: 409 })
  const result = await refused.runEdit([
    '--api-version',
    '2026-04-01',
    '--all-events',
    '--json'
  ])
  const { error } = JSON.parse(result.stdout)
  expect(error.code).toBe('WEBHOOK_API_VERSION_RETIRED')
  const move: string = error.next[1].run
  expect(move.startsWith(`${edit} `)).toBe(true)

  const disabled = destination({ enabledEvents: ['*'], status: 'disabled' })
  const retry = await webhookApi({ body: disabled, status: 200 })
  const flags = move
    .slice(edit.length + 1)
    .replace('<api-version>', disabled.apiVersion)
    .split(' ')
  const retried = await retry.runEdit([...flags, '--json'])

  expect(retried.exitCodes).toEqual([])
  expect(retry.sent()).toEqual([
    {
      body: { apiVersion: disabled.apiVersion, enabledEvents: ['*'] },
      method: 'PATCH'
    }
  ])
})

test('leaves a 409 without a binding code as Photon answered it', async () => {
  const api = await webhookApi({
    body: {
      code: 'FAILED_PRECONDITION',
      detail: 'destination cannot take this change',
      status: 409,
      title: 'Failed Precondition',
      type: 'https://photon.codes/docs/problems/failed-precondition'
    },
    status: 409
  })

  const result = await api.runEdit(['--api-version', '2026-09-01', '--json'])

  expect(result.exitCodes).toEqual([1])
  const { error } = JSON.parse(result.stdout)
  expect(error.code).toBe('FAILED_PRECONDITION')
  expect(error).not.toHaveProperty('next')
  expect(api.sent().map(({ method }) => method)).toEqual(['PATCH'])
})

test('leaves 400 INVALID_ARGUMENT as Photon answered it without guessing via extra reads', async () => {
  const api = await webhookApi({
    body: {
      code: 'INVALID_ARGUMENT',
      detail: 'enabledEvents must identify events in the selected API version',
      status: 400,
      title: 'Invalid Argument',
      type: 'https://photon.codes/docs/problems/invalid-argument'
    },
    status: 400
  })

  const result = await api.runEdit([
    '--api-version',
    '2026-09-01',
    '--status',
    'enabled',
    '--no-color'
  ])

  expect(result.exitCodes).toEqual([1])
  expect(result.stdout).toBe('')
  expect(result.stderr).toBe(
    [
      'Error: enabledEvents must identify events in the selected API version (INVALID_ARGUMENT)',
      'Request ID: request_webhook_api_version',
      'Docs: https://photon.codes/docs/problems/invalid-argument',
      'Review the error detail and correct the request before retrying.',
      ''
    ].join('\n')
  )
  expect(api.requests.map(({ method }) => method)).toEqual(['PATCH'])
})

test('passes 410 WEBHOOK_DESTINATION_DELETED through without extra reads', async () => {
  const api = await webhookApi({
    body: {
      code: 'WEBHOOK_DESTINATION_DELETED',
      detail: 'webhook destination is deleted',
      status: 410,
      title: 'Webhook Destination Deleted',
      type: 'https://photon.codes/docs/problems/webhook-destination-deleted'
    },
    status: 410
  })

  const result = await api.runEdit(['--api-version', '2026-09-01', '--json'])

  expect(result.exitCodes).toEqual([1])
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: 'WEBHOOK_DESTINATION_DELETED',
    message: 'webhook destination is deleted'
  })
  expect(api.requests.map(({ method }) => method)).toEqual(['PATCH'])
})
