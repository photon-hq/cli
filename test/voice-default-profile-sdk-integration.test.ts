import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, test } from 'vitest'
import type { CreateDefaultVoiceProfileOutput } from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

interface CapturedRequest {
  body: string
  headers: IncomingHttpHeaders
  method: string
  pathname: string
  searchParams: URLSearchParams
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const servers: ReturnType<typeof createServer>[] = []
const projectId = 'pho_prj_01h455vb4pex5vsknk084sn02q'
const profileId = 'pho_vpf_01h455vb4pex5vsknk084sn02q'
const timestamp = '2026-08-28T03:00:00.000Z'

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
  status = 200
): void => {
  response.writeHead(status, {
    'content-type': 'application/json',
    'x-request-id': 'request_voice_integration'
  })
  response.end(JSON.stringify(body))
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error)
              return
            }
            resolve()
          })
        })
    )
  )
})

test.each([
  { mediaEncryption: undefined, status: 201 },
  { mediaEncryption: undefined, status: 200 },
  { mediaEncryption: 'srtp', status: 409 }
] as const)(
  'creates the default with one POST, without a question, answered $status',
  async ({ mediaEncryption, status }) => {
    const captured: CapturedRequest[] = []
    const profilesPath = `/v1/projects/${projectId}/platforms/voice/profiles`
    const created = {
      configuration: { inbound: null, outbound: null },
      createdAt: timestamp,
      id: profileId,
      isDefault: true,
      lineCount: 0,
      mediaEncryption: 'auto',
      name: 'Default Profile',
      projectId,
      protocol: 'sip',
      updatedAt: timestamp,
      version: 1
    } satisfies Declared<CreateDefaultVoiceProfileOutput>
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      captured.push({
        body: await readBody(request),
        headers: request.headers,
        method: request.method ?? 'GET',
        pathname: url.pathname,
        searchParams: url.searchParams
      })
      if (
        request.method !== 'POST' ||
        url.pathname !== `${profilesPath}/default`
      ) {
        writeJson(response, { code: 'NOT_FOUND' }, 404)
        return
      }
      if (status === 409) {
        writeJson(
          response,
          {
            code: 'VOICE_DEFAULT_PROFILE_EXISTS',
            detail: 'Project already has a different default Voice profile',
            status: 409,
            title: 'Conflict'
          },
          409
        )
        return
      }
      if (status === 201) {
        response.setHeader('location', `${profilesPath}/${profileId}`)
      }
      writeJson(response, created, status)
    })
    servers.push(server)
    expectPinnedApiRequests(server)
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address() as AddressInfo
    const origin = `http://127.0.0.1:${address.port.toString()}`
    const authenticated = await createAuthenticatedConfig('user_ada', origin)
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []

    await runCli(
      [
        'project',
        'platform',
        'voice',
        'profile',
        'create',
        '--default',
        ...(mediaEncryption === undefined
          ? []
          : ['--media-encryption', mediaEncryption]),
        '--project',
        projectId,
        '--json'
      ],
      {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (code) => exitCodes.push(code),
        stderr,
        stdout
      }
    )

    // The command isn't journaled, so the CLI sends no key of its own: the
    // SDK makes one for the POST and keeps it for its retry.
    expect(
      captured.map((request) => ({
        body: JSON.parse(request.body),
        method: request.method,
        pathname: request.pathname,
        query: Object.fromEntries(request.searchParams)
      }))
    ).toEqual([
      {
        body: {
          protocol: 'sip',
          ...(mediaEncryption === undefined ? {} : { mediaEncryption })
        },
        method: 'POST',
        pathname: `${profilesPath}/default`,
        query: {}
      }
    ])
    expect(captured[0]?.headers['idempotency-key']).toMatch(UUID_PATTERN)
    expect(captured[0]?.headers.authorization).toBe(
      'Bearer project-access-token'
    )
    expect(stderr.value()).toBe('')
    if (status === 409) {
      expect(exitCodes).toEqual([1])
      expect(JSON.parse(stdout.value())).toMatchObject({
        error: { code: 'VOICE_DEFAULT_PROFILE_EXISTS' }
      })
    } else {
      expect(exitCodes).toEqual([])
      expect(JSON.parse(stdout.value())).toEqual(created)
    }
    await authenticated.remove()
  }
)
