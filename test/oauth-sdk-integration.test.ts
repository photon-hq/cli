import { readdir, readFile } from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import type {
  CreateOrganizationOauthClientOutput,
  GetOrganizationOauthClientOutput,
  ListOAuthGrantsOutput,
  ListOrganizationOauthClientsOutput,
  RotateOrganizationOauthClientSecretOutput,
  UpdateOrganizationOauthClientOutput
} from '#sdk-operations'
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
  search: string
}

const servers: ReturnType<typeof createServer>[] = []
const timestamp = '2026-08-07T04:24:09.000Z'
const clientId = 'client_sdk'
const plaintextSecret = 'oauth-sdk-secret-value'
const rotatedSecret = 'oauth-sdk-rotated-secret-value'
const oauthClientEtag = `"${'a'.repeat(43)}"`
const clients =
  '/v1/organizations/pho_org_00000000000000000000000001/oauth/clients'
const clientPath = `${clients}/${clientId}`

const oauthClient = {
  createdAt: timestamp,
  description: 'SDK integration client',
  id: clientId,
  name: 'SDK Client',
  previousSecret: { expiresAt: timestamp, hint: '…sdk000' },
  redirectUris: ['https://sdk.example/callback'],
  scopes: ['account:read'],
  secretHint: '…sdk123',
  updatedAt: timestamp
} satisfies Declared<GetOrganizationOauthClientOutput>

// Staging's OAuth grant clients carry registeredAt, which production doesn't
// serve yet. Spread in, it satisfies both SDKs' types.
const registration = { registeredAt: timestamp }

const grantId = 'pho_grt_01h455vb4pex5vsknk084sn02q'
const grants = {
  grants: [
    {
      client: {
        ...registration,
        id: clientId,
        idHost: null,
        name: 'SDK Client',
        privacyPolicyUrl: null,
        redirectHost: 'sdk.example',
        source: 'developer_app',
        termsOfServiceUrl: null,
        verified: false,
        websiteUrl: null
      },
      createdAt: timestamp,
      id: grantId,
      organizationId: 'pho_org_00000000000000000000000001',
      projectScope: { mode: 'all' },
      scopes: ['account:read']
    },
    {
      client: {
        ...registration,
        id: 'pho_app_01h455vb4pex5vsknk084sn02q',
        idHost: null,
        name: 'Photon App',
        privacyPolicyUrl: null,
        redirectHost: 'app.example',
        source: 'app',
        termsOfServiceUrl: null,
        verified: true,
        websiteUrl: null
      },
      createdAt: timestamp,
      id: 'pho_grt_01h455vb4pex5vsknk084sn02r',
      organizationId: 'pho_org_00000000000000000000000001',
      projectScope: { mode: 'all' },
      scopes: ['account:read']
    }
  ]
} satisfies Declared<ListOAuthGrantsOutput>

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
  status = 200,
  headers: Record<string, string> = {}
): void => {
  response.writeHead(status, {
    'content-type': 'application/json',
    'x-request-id': 'request_oauth_integration',
    ...headers
  })
  response.end(JSON.stringify(body))
}

const listen = async (captured: CapturedRequest[]): Promise<string> => {
  const server = createServer(async (request, response) => {
    try {
      const body = await readBody(request)
      const method = request.method ?? 'GET'
      const { pathname, search } = new URL(
        request.url ?? '/',
        'http://localhost'
      )
      captured.push({
        body,
        headers: request.headers,
        method,
        pathname,
        search
      })

      if (pathname === '/v1/auth/oauth/scopes' && method === 'GET') {
        writeJson(response, {
          scopes: [
            { description: null, name: 'openid' },
            { description: 'View account profile.', name: 'account:read' }
          ]
        })
        return
      }
      if (pathname === '/v1/account/oauth/grants' && method === 'GET') {
        writeJson(response, grants)
        return
      }
      if (
        pathname === `/v1/account/oauth/grants/${grantId}` &&
        method === 'DELETE'
      ) {
        response.writeHead(204).end()
        return
      }
      if (pathname === clients && method === 'GET') {
        writeJson(response, {
          oauthClients: [oauthClient]
        } satisfies Declared<ListOrganizationOauthClientsOutput>)
        return
      }
      if (pathname === clients && method === 'POST') {
        writeJson(
          response,
          {
            ...oauthClient,
            previousSecret: null,
            secret: plaintextSecret
          } satisfies Declared<CreateOrganizationOauthClientOutput>,
          201,
          { 'cache-control': 'no-store', pragma: 'no-cache' }
        )
        return
      }
      if (pathname === clientPath && method === 'GET') {
        writeJson(response, oauthClient, 200, { etag: oauthClientEtag })
        return
      }
      if (pathname === clientPath && method === 'PATCH') {
        writeJson(
          response,
          {
            ...oauthClient,
            name: 'Updated SDK Client'
          } satisfies Declared<UpdateOrganizationOauthClientOutput>,
          200,
          { etag: oauthClientEtag }
        )
        return
      }
      if (pathname === clientPath && method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      if (pathname === `${clientPath}/rotate-secret` && method === 'POST') {
        writeJson(
          response,
          {
            secret: rotatedSecret
          } satisfies Declared<RotateOrganizationOauthClientSecretOutput>,
          200,
          { 'cache-control': 'no-store', pragma: 'no-cache' }
        )
        return
      }
      writeJson(response, { code: 'NOT_FOUND' }, 404)
    } catch {
      if (response.headersSent) {
        response.end()
        return
      }
      writeJson(response, { code: 'INTERNAL_SERVER_ERROR' }, 500)
    }
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address() as AddressInfo
  return `http://127.0.0.1:${address.port.toString()}`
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

describe('generated OAuth SDK integration', () => {
  test('uses every OAuth route and redacts the one-time secret', async () => {
    const captured: CapturedRequest[] = []
    const baseUrl = await listen(captured)
    const authenticated = await createAuthenticatedConfig(
      'user_ada',
      new URL(baseUrl).origin
    )

    const invoke = async (args: string[]) => {
      const stdout = collector()
      const stderr = collector()
      const exitCodes: number[] = []
      // An explicit organization keeps the request list to the OAuth routes.
      const organizationArgs =
        args[0] === 'org' ? ['--org', 'pho_org_00000000000000000000000001'] : []
      await runCli([...args, ...organizationArgs, '--json'], {
        baseUrl,
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      expect(
        exitCodes,
        `${stderr.value()}\n${JSON.stringify(captured)}`
      ).toEqual([])
      return { stderr: stderr.value(), stdout: stdout.value() }
    }

    await invoke(['account', 'oauth', 'scope', 'list'])
    await invoke(['org', 'oauth-client', 'list'])
    await invoke(['org', 'oauth-client', 'view', clientId])
    const created = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'SDK Client',
      '--description',
      'SDK integration client',
      '--redirect-uri',
      'https://sdk.example/callback',
      '--scope',
      'account:read',
      '--debug'
    ])
    expect(JSON.parse(created.stdout)).toHaveProperty('secret', plaintextSecret)
    expect(created.stderr).not.toContain(plaintextSecret)
    expect(created.stderr).toContain('[REDACTED]')
    await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--name',
      'Updated SDK Client'
    ])
    const rotated = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--yes',
      '--debug'
    ])
    expect(JSON.parse(rotated.stdout)).toEqual({ secret: rotatedSecret })
    expect(rotated.stderr).not.toContain(rotatedSecret)
    expect(rotated.stderr).toContain('[REDACTED]')
    const persistedEntries = await readdir(authenticated.configDirectory, {
      recursive: true,
      withFileTypes: true
    })
    for (const entry of persistedEntries) {
      if (!entry.isFile()) {
        continue
      }
      // biome-ignore lint/performance/noAwaitInLoops: every persisted file must be inspected before the assertion can pass.
      const persistedContents = await readFile(
        join(entry.parentPath, entry.name),
        'utf8'
      )
      expect(persistedContents).not.toContain(plaintextSecret)
      expect(persistedContents).not.toContain(rotatedSecret)
    }
    await invoke(['org', 'oauth-client', 'delete', clientId, '--yes'])

    expect(
      captured.map(({ method, pathname }) => `${method} ${pathname}`)
    ).toEqual([
      'GET /v1/auth/oauth/scopes',
      `GET ${clients}`,
      `GET ${clientPath}`,
      `POST ${clients}`,
      `GET ${clientPath}`,
      `PATCH ${clientPath}`,
      `POST ${clientPath}/rotate-secret`,
      `DELETE ${clientPath}`
    ])
    const [scopeRequest, ...authenticatedRequests] = captured
    expect(scopeRequest?.headers.authorization).toBeUndefined()
    expect(
      authenticatedRequests.every(
        ({ headers }) => headers.authorization === 'Bearer project-access-token'
      )
    ).toBe(true)
    const createRequest = captured.find(
      ({ method, pathname }) => method === 'POST' && pathname === clients
    )
    const updateRequest = captured.find(
      ({ method, pathname }) => method === 'PATCH' && pathname === clientPath
    )
    const rotateRequest = captured.find(
      ({ pathname }) => pathname === `${clientPath}/rotate-secret`
    )
    if (
      createRequest === undefined ||
      updateRequest === undefined ||
      rotateRequest === undefined
    ) {
      throw new Error(
        'Expected OAuth client create, update and rotate requests.'
      )
    }
    expect(createRequest.headers['idempotency-key']).toEqual(expect.any(String))
    expect(JSON.parse(createRequest.body)).toEqual({
      description: 'SDK integration client',
      name: 'SDK Client',
      redirectUris: ['https://sdk.example/callback'],
      scopes: ['account:read']
    })
    expect(JSON.parse(updateRequest.body)).toEqual({
      name: 'Updated SDK Client'
    })
    expect(updateRequest.headers['if-match']).toBe(oauthClientEtag)
    expect(rotateRequest.headers['idempotency-key']).toEqual(expect.any(String))
    expect(JSON.parse(rotateRequest.body)).toEqual({
      expirePreviousSecretIn: 3600
    })
  })

  test("lists and revokes the account's OAuth connections", async () => {
    const captured: CapturedRequest[] = []
    const baseUrl = await listen(captured)
    const authenticated = await createAuthenticatedConfig(
      'user_ada',
      new URL(baseUrl).origin
    )
    const invoke = async (args: string[]) => {
      const stdout = collector()
      const stderr = collector()
      const exitCodes: number[] = []
      await runCli([...args, '--json'], {
        baseUrl,
        configDirectory: authenticated.configDirectory,
        deviceScope: unusedDeviceScope(),
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      expect(exitCodes, stderr.value()).toEqual([])
      return JSON.parse(stdout.value()) as unknown
    }

    expect(
      await invoke(['account', 'oauth', 'connection', 'list', '--limit', '5'])
    ).toEqual(grants)
    expect(
      await invoke([
        'account',
        'oauth',
        'connection',
        'revoke',
        grantId,
        '--yes'
      ])
    ).toEqual({ grantId, revoked: true })

    expect(
      captured.map(
        ({ method, pathname, search }) => `${method} ${pathname}${search}`
      )
    ).toEqual([
      'GET /v1/account/oauth/grants?pageSize=5',
      `DELETE /v1/account/oauth/grants/${grantId}`
    ])
    expect(
      captured.every(
        ({ headers }) => headers.authorization === 'Bearer project-access-token'
      )
    ).toBe(true)
  })
})
