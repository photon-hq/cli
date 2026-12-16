import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, test } from 'vitest'
import type { PingWebhookDestinationOutput } from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const destinationId = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const destinationPath = `/v1/projects/${projectId}/webhooks/destinations/${destinationId}`
const eventId = 'pho_evt_01h455vb4pex5vsknk084sn02q'
const pingArgs = ['project', 'webhook', 'ping', destinationId]
const delivered = {
  body: { eventId, outcome: 'answered', statusCode: 204 },
  status: 200
}

const disabledProblem = {
  code: 'WEBHOOK_DESTINATION_DISABLED',
  detail: 'webhook destination is disabled',
  status: 409,
  title: 'Webhook Destination Disabled',
  type: 'https://photon.codes/docs/problems/webhook-destination-disabled'
}

interface CapturedRequest {
  body: string
  headers: IncomingHttpHeaders
  method: string
  pathname: string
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
  status: number,
  headers: Record<string, string> = {}
): void => {
  response.writeHead(status, {
    'content-type':
      status < 400 ? 'application/json' : 'application/problem+json',
    'x-request-id': 'request_webhook_ping',
    ...headers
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

// The API with one destination, whose ping answers with `pinged`: a result
// or a problem, or a connection dropped before any answer. Anything else is
// not found.
const webhookApi = async (
  pinged:
    | {
        body: object
        headers?: Record<string, string>
        status: number
      }
    | 'dropped'
) => {
  const requests: CapturedRequest[] = []
  const server = createServer(async (request, response) => {
    const method = request.method ?? 'GET'
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    requests.push({
      body: await readBody(request),
      headers: request.headers,
      method,
      pathname
    })
    if (pathname === `${destinationPath}/pings` && method === 'POST') {
      if (pinged === 'dropped') {
        request.socket.destroy()
        return
      }
      writeJson(response, pinged.body, pinged.status, pinged.headers)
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
  const run = async (args: string[], answer?: string) => {
    const isTTY = answer !== undefined
    const stdout = collector(isTTY)
    const stderr = collector(isTTY)
    const exitCodes: number[] = []
    await runCli(args, {
      baseUrl,
      configDirectory,
      deviceScope: unusedDeviceScope(),
      env: {
        PHOTON_API_VERSION: process.env.PHOTON_API_VERSION,
        PHOTON_PROJECT_ID: projectId
      },
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdin: Object.assign(Readable.from(isTTY ? [answer] : []), { isTTY }),
      stdout
    })
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return {
    ping: async (...options: string[]) =>
      await run([...pingArgs, '--project', projectId, ...options]),
    requests,
    run
  }
}

describe('project webhook ping', () => {
  test('shows the target before asking and sends only on yes', async () => {
    const api = await webhookApi(delivered)
    const args = [...pingArgs, '--project', projectId, '--no-color']
    const prompt = `Project: ${projectId}, from --project\nPing webhook destination ${destinationId} in project ${projectId}? [y/N] `

    const declined = await api.run(args, 'n\n')

    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toBe(`${prompt}Cancelled.\n`)
    expect(declined.stdout).toBe('')
    expect(api.requests).toEqual([])

    const accepted = await api.run(args, 'y\n')

    expect(accepted.exitCodes).toEqual([])
    expect(accepted.stderr.startsWith(prompt)).toBe(true)
    expect(accepted.stdout).toContain(`Event ID     ${eventId}`)
    expect(api.requests.map(({ method }) => method)).toEqual(['POST'])
  })

  test('without a terminal requires --yes and sends nothing', async () => {
    const api = await webhookApi(delivered)

    const result = await api.ping('--no-color')

    expect(result.exitCodes).toEqual([2])
    expect(result.stderr).toContain('CONFIRMATION_REQUIRED')
    expect(result.stderr).toContain(
      `This would ping webhook destination ${destinationId} in project ${projectId}. Confirm it with --yes.`
    )
    expect(result.stderr).toContain(
      "Photon can't ask because standard input is not a terminal."
    )
    expect(api.requests).toEqual([])
  })

  test('--json without --yes suggests a rerun pinned to the project and sends nothing', async () => {
    const api = await webhookApi(delivered)

    const result = await api.run([...pingArgs, '--json'], 'y\n')

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      detail: "Photon can't ask because --json is set.",
      next: [
        {
          run: `${CLI_NAME} project webhook ping ${destinationId} --json --project ${projectId} --yes`
        }
      ]
    })
    expect(api.requests).toEqual([])
  })

  test('--yes shows the implicit project on stderr and sends once without asking', async () => {
    const api = await webhookApi(delivered)

    const result = await api.run([...pingArgs, '--yes', '--json'])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe(
      `Project: ${projectId}, from PHOTON_PROJECT_ID\n`
    )
    expect(JSON.parse(result.stdout)).toEqual(delivered.body)
    expect(api.requests.map(({ method }) => method)).toEqual(['POST'])
  })

  // Photon counts a delivery only when the endpoint answers with a 2xx
  // status, so any other answer, and no answer, exits 1 after printing it.
  test.each([
    {
      exitCodes: [],
      lines: [
        `Event ID     ${eventId}`,
        'Outcome      answered',
        'Status code  204'
      ],
      ping: { eventId, outcome: 'answered', statusCode: 204 }
    },
    {
      exitCodes: [],
      lines: [
        `Event ID     ${eventId}`,
        'Outcome      answered',
        'Status code  299'
      ],
      ping: { eventId, outcome: 'answered', statusCode: 299 }
    },
    {
      exitCodes: [1],
      lines: [
        `Event ID     ${eventId}`,
        'Outcome      answered',
        'Status code  301'
      ],
      ping: { eventId, outcome: 'answered', statusCode: 301 }
    },
    {
      exitCodes: [1],
      lines: [
        `Event ID     ${eventId}`,
        'Outcome      answered',
        'Status code  500'
      ],
      ping: { eventId, outcome: 'answered', statusCode: 500 }
    },
    {
      exitCodes: [1],
      lines: [
        `Event ID  ${eventId}`,
        'Outcome   unanswered',
        'Reason    timed_out'
      ],
      ping: { eventId, outcome: 'unanswered', reason: 'timed_out' }
    },
    {
      exitCodes: [1],
      lines: [
        `Event ID  ${eventId}`,
        'Outcome   unanswered',
        'Reason    tls_failed'
      ],
      ping: { eventId, outcome: 'unanswered', reason: 'tls_failed' }
    }
  ] satisfies {
    exitCodes: number[]
    lines: string[]
    ping: Declared<PingWebhookDestinationOutput>
  }[])(
    'prints $lines.1 and exits $exitCodes',
    async ({ exitCodes, lines, ping }) => {
      const api = await webhookApi({ body: ping, status: 200 })

      const result = await api.ping('--no-color', '--yes')

      expect(result.exitCodes).toEqual(exitCodes)
      expect(result.stderr).toBe('')
      expect(result.stdout).toBe(
        ['Ping webhook destination', ...lines, ''].join('\n')
      )
      expect(api.requests).toEqual([
        expect.objectContaining({
          body: '',
          method: 'POST',
          pathname: `${destinationPath}/pings`
        })
      ])
      expect(api.requests[0]?.headers['idempotency-key']).toBeUndefined()
    }
  )

  test('prints the API document unchanged with --json and journals nothing', async () => {
    const ping = {
      eventId,
      outcome: 'unanswered',
      reason: 'blocked_destination'
    } satisfies Declared<PingWebhookDestinationOutput>
    const api = await webhookApi({ body: ping, status: 200 })

    const result = await api.ping('--json', '--yes')

    expect(result.exitCodes).toEqual([1])
    expect(JSON.parse(result.stdout)).toEqual(ping)
    expect(
      JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
    ).toEqual({ operations: [] })
  })

  test('leaves a 409 without the disabled code as Photon answered it', async () => {
    const api = await webhookApi({
      body: {
        code: 'FAILED_PRECONDITION',
        detail: 'destination cannot take this ping',
        status: 409,
        title: 'Failed Precondition',
        type: 'https://photon.codes/docs/problems/failed-precondition'
      },
      status: 409
    })

    const result = await api.ping('--json', '--yes')

    expect(result.exitCodes).toEqual([1])
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'FAILED_PRECONDITION',
      message: 'destination cannot take this ping'
    })
    expect(JSON.parse(result.stdout).error.next ?? []).toEqual([])
    expect(api.requests.map(({ method }) => method)).toEqual(['POST'])
  })

  // A retry would send the endpoint a second test event, so a ping Photon
  // turns away is sent once, and the error says when to send another. A ping
  // changes nothing, so sending another is safe.
  test('sends a ping Photon rate limits once and says when to try again', async () => {
    const api = await webhookApi({
      body: {
        code: 'RATE_LIMITED',
        detail: 'Too many webhook pings are in progress. Try again later.',
        status: 429,
        title: 'Too Many Requests',
        type: 'https://photon.codes/docs/problems/rate-limited'
      },
      headers: { 'retry-after': '5' },
      status: 429
    })

    const result = await api.ping('--no-color', '--yes')

    expect(result.exitCodes).toEqual([1])
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(
      [
        'Error: Too many webhook pings are in progress. Try again later. (RATE_LIMITED)',
        'Request ID: request_webhook_ping',
        'Retry after: 5 seconds'
      ].join('\n')
    )
    expect(result.stderr).not.toContain("isn't safe to repeat")
    expect(api.requests.map(({ method }) => method)).toEqual(['POST'])
  })

  test('adds the steps that enable the destination when Photon says it is disabled', async () => {
    const api = await webhookApi({ body: disabledProblem, status: 409 })

    const result = await api.ping('--json', '--yes')

    expect(result.exitCodes).toEqual([1])
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: 'WEBHOOK_DESTINATION_DISABLED',
      next: [
        {
          description: 'Enable the destination',
          run: `${CLI_NAME} project webhook edit ${destinationId} --status enabled --project ${projectId}`
        },
        {
          description: 'Ping it again',
          run: `${CLI_NAME} project webhook ping ${destinationId} --project ${projectId}`
        }
      ]
    })
  })

  // A ping changes nothing Photon keeps, so whatever happens to it, the
  // operation journal has nothing to check or replay.
  test.each([
    {
      name: '429',
      pinged: {
        body: {
          code: 'RATE_LIMITED',
          status: 429,
          title: 'Too Many Requests',
          type: 'https://photon.codes/docs/problems/rate-limited'
        },
        status: 429
      }
    },
    {
      name: '503',
      pinged: {
        body: {
          code: 'UPSTREAM_UNAVAILABLE',
          status: 503,
          title: 'Upstream Unavailable',
          type: 'https://photon.codes/docs/problems/upstream-unavailable'
        },
        status: 503
      }
    },
    {
      name: '500',
      pinged: {
        body: {
          code: 'INTERNAL_ERROR',
          status: 500,
          title: 'Internal Error',
          type: 'https://photon.codes/docs/problems/internal-error'
        },
        status: 500
      }
    },
    { name: 'a dropped connection', pinged: 'dropped' as const }
  ])('keeps no operation record after $name', async ({ pinged }) => {
    const api = await webhookApi(pinged)

    const result = await api.ping('--json', '--yes')

    expect(result.exitCodes).toEqual([1])
    const { error } = JSON.parse(result.stdout)
    expect(error.operationId).toBeUndefined()
    expect(JSON.stringify(error.next ?? [])).not.toContain('operation')
    expect(
      JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
    ).toEqual({ operations: [] })
  })

  test.each([
    disabledProblem,
    {
      code: 'WEBHOOK_DESTINATION_DELETED',
      detail: 'webhook destination is deleted',
      status: 410,
      title: 'Webhook Destination Deleted',
      type: 'https://photon.codes/docs/problems/webhook-destination-deleted'
    },
    {
      code: 'WEBHOOK_DESTINATION_NOT_FOUND',
      detail: 'webhook destination not found',
      status: 404,
      title: 'Webhook Destination Not Found',
      type: 'https://photon.codes/docs/problems/webhook-destination-not-found'
    },
    {
      code: 'FORBIDDEN',
      detail: 'missing project:write permission',
      status: 403,
      title: 'Forbidden',
      type: 'https://photon.codes/docs/problems/forbidden'
    },
    {
      code: 'UPSTREAM_UNAVAILABLE',
      detail: 'delivery service unavailable',
      status: 503,
      title: 'Upstream Unavailable',
      type: 'https://photon.codes/docs/problems/upstream-unavailable'
    }
  ])('passes $status $code through once without retrying', async (problem) => {
    const api = await webhookApi({ body: problem, status: problem.status })

    const result = await api.ping('--json', '--yes')

    expect(result.exitCodes).toEqual([1])
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: problem.code,
      message: problem.detail
    })
    expect(api.requests.map(({ method }) => method)).toEqual(['POST'])
  })
})
