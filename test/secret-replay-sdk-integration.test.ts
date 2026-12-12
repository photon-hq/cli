import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import { photonKey } from './key-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'
import { stagingTarget } from './target-support.ts'

// Photon returns a one-time secret only to the request that minted it. When
// the SDK retries a create or a rotation with the same Idempotency-Key, after
// an answer that didn't say whether it worked, the retry reads the outcome
// with the secret null. The CLI says the secret wasn't delivered and how to
// replace it, and never prints null. The contract the staging SDK is built
// from allows the null; the production contract doesn't yet.

interface CapturedRequest {
  headers: IncomingHttpHeaders
  method: string
  pathname: string
}

interface Invocation {
  exitCodes: number[]
  stderr: string
  stdout: string
}

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const DESTINATION_ID = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const API_KEY_ID = photonKey('sk', '00000000000000000000000001')
const SERVICE_KEY_ID = photonKey('ask', '01h455vb4pex5vsknk084sn02s')
const timestamp = '2026-07-31T18:00:00.000Z'

const servers: ReturnType<typeof createServer>[] = []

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

const apiKey = {
  apiKeyId: API_KEY_ID,
  createdAt: timestamp,
  createdByAccountId: 'account_owner',
  expiresAt: null,
  managedBy: null,
  name: 'CI key',
  permissions: ['project:read'],
  permissionsUpdatedAt: null,
  projectId: PROJECT_ID,
  revokedAt: null
}

const destination = {
  apiVersion: '2026-07-01',
  createdAt: timestamp,
  deletedAt: null,
  description: null,
  destinationId: DESTINATION_ID,
  enabledEvents: ['message.created'],
  name: 'Orders',
  projectId: PROJECT_ID,
  status: 'enabled',
  updatedAt: timestamp,
  url: 'https://hooks.example.test/orders'
}

// Answers the first request to `path` with a 503, as a gateway does when it
// can't tell whether the request went through, and the retry with `replay`.
const serveRetriedWrite = async (
  path: string,
  replay: { body: object; status: number }
): Promise<{
  captured: CapturedRequest[]
  invoke: (args: string[]) => Promise<Invocation>
}> => {
  const captured: CapturedRequest[] = []
  let origin = ''
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', origin)
    request.resume()
    if (request.method !== 'POST' || pathname !== path) {
      response.writeHead(404, { 'content-type': 'application/problem+json' })
      response.end(JSON.stringify({ code: 'NOT_FOUND', status: 404 }))
      return
    }
    captured.push({
      headers: request.headers,
      method: request.method,
      pathname
    })
    if (captured.length === 1) {
      response.writeHead(503, { 'content-type': 'application/problem+json' })
      response.end(
        JSON.stringify({
          code: 'SERVICE_UNAVAILABLE',
          status: 503,
          title: 'Service Unavailable'
        })
      )
      return
    }
    response.writeHead(replay.status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(replay.body))
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  const invoke = async (args: string[]): Promise<Invocation> => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli([...args, '--project', PROJECT_ID, '--json'], {
      baseUrl: origin,
      configDirectory: authenticated.configDirectory,
      cwd: authenticated.configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (exitCode) => exitCodes.push(exitCode),
      stderr,
      stdout
    })
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { captured, invoke }
}

// The Idempotency-Key each request carried.
const idempotencyKeys = (
  captured: readonly CapturedRequest[]
): (string | string[] | undefined)[] =>
  captured.map(({ headers }) => headers['idempotency-key'])

describe.runIf(stagingTarget)(
  'a one-time secret Photon withholds on a retry',
  () => {
    test('api-key create says the secret was not delivered and how to replace the key', async () => {
      const { captured, invoke } = await serveRetriedWrite(
        `/v1/projects/${PROJECT_ID}/api-keys`,
        { body: { ...apiKey, secret: null }, status: 201 }
      )

      const failed = await invoke([
        'project',
        'api-key',
        'create',
        '--name',
        'CI key',
        '--permission',
        'project:read',
        '--no-expiry'
      ])

      const [first, retry, ...more] = idempotencyKeys(captured)
      expect(first).toEqual(expect.any(String))
      expect(retry).toBe(first)
      expect(more).toEqual([])
      expect(failed.exitCodes).toEqual([1])
      expect(failed.stdout).not.toContain('null')
      expect(JSON.parse(failed.stdout)).toMatchObject({
        error: {
          code: 'API_KEY_SECRET_NOT_DELIVERED',
          detail:
            'An earlier request with this idempotency key created the API key, and its secret is gone.',
          message: 'Photon did not return the API key secret.',
          next: [
            {
              description: 'Revoke the key',
              run: `${CLI_NAME} project api-key revoke ${API_KEY_ID} --project ${PROJECT_ID}`
            },
            {
              description:
                'Create another key with the same name and permissions'
            }
          ],
          retryable: false
        }
      })
    })

    test('account service-key create says the secret was not delivered and how to replace the key', async () => {
      const { captured, invoke } = await serveRetriedWrite(
        '/v1/account/service-keys',
        {
          body: {
            secret: null,
            serviceKey: {
              accountId: 'pho_acc_01h455vb4pex5vsknk084sn02q',
              createdAt: timestamp,
              expiresAt: null,
              name: 'CI automation',
              revokedAt: null,
              serviceKeyId: SERVICE_KEY_ID
            }
          },
          status: 201
        }
      )

      const failed = await invoke([
        'account',
        'service-key',
        'create',
        '--name',
        'CI automation',
        '--no-expiry'
      ])

      const [first, retry, ...more] = idempotencyKeys(captured)
      expect(first).toEqual(expect.any(String))
      expect(retry).toBe(first)
      expect(more).toEqual([])
      expect(failed.exitCodes).toEqual([1])
      expect(failed.stdout).not.toContain('null')
      expect(JSON.parse(failed.stdout)).toMatchObject({
        error: {
          code: 'ACCOUNT_SERVICE_KEY_SECRET_NOT_DELIVERED',
          detail:
            'An earlier request with this idempotency key created the service key, and its secret is gone.',
          message: 'Photon did not return the account service key secret.',
          next: [
            {
              description: 'Revoke the key',
              run: `${CLI_NAME} account service-key revoke ${SERVICE_KEY_ID}`
            },
            { description: 'Create another key with the same name' }
          ],
          retryable: false
        }
      })
    })

    test('webhook create says the signing secret was not delivered and how to replace it', async () => {
      const { captured, invoke } = await serveRetriedWrite(
        `/v1/projects/${PROJECT_ID}/webhooks/destinations`,
        { body: { destination, signingSecret: null }, status: 201 }
      )

      const failed = await invoke([
        'project',
        'webhook',
        'create',
        '--name',
        'Orders',
        '--url',
        'https://hooks.example.test/orders',
        '--api-version',
        '2026-07-01',
        '--event',
        'message.created',
        '--yes'
      ])

      const [first, retry, ...more] = idempotencyKeys(captured)
      expect(first).toEqual(expect.any(String))
      expect(retry).toBe(first)
      expect(more).toEqual([])
      expect(failed.exitCodes).toEqual([1])
      expect(failed.stdout).not.toContain('null')
      expect(JSON.parse(failed.stdout)).toMatchObject({
        error: {
          code: 'WEBHOOK_SIGNING_SECRET_NOT_DELIVERED',
          detail:
            'An earlier request with this idempotency key created the destination, and its signing secret is gone.',
          message: 'Photon did not return the webhook signing secret.',
          next: [
            {
              description: 'Replace it',
              run: `${CLI_NAME} project webhook rotate-secret ${DESTINATION_ID} --project ${PROJECT_ID}`
            }
          ],
          retryable: false
        }
      })
    })

    test('webhook rotate-secret says the new secret was not delivered and how to rotate again', async () => {
      const { captured, invoke } = await serveRetriedWrite(
        `/v1/projects/${PROJECT_ID}/webhooks/destinations/${DESTINATION_ID}/secret-rotations`,
        {
          body: { previousSecretExpiresAt: timestamp, signingSecret: null },
          status: 200
        }
      )

      const failed = await invoke([
        'project',
        'webhook',
        'rotate-secret',
        DESTINATION_ID,
        '--yes'
      ])

      const [first, retry, ...more] = idempotencyKeys(captured)
      expect(first).toEqual(expect.any(String))
      expect(retry).toBe(first)
      expect(more).toEqual([])
      expect(failed.exitCodes).toEqual([1])
      expect(failed.stdout).not.toContain('null')
      expect(JSON.parse(failed.stdout)).toMatchObject({
        error: {
          code: 'WEBHOOK_SIGNING_SECRET_NOT_DELIVERED',
          detail:
            'An earlier request with this idempotency key rotated the signing secret, and the new secret is gone.',
          message: 'Photon did not return the webhook signing secret.',
          next: [
            {
              description: 'Replace it',
              run: `${CLI_NAME} project webhook rotate-secret ${DESTINATION_ID} --project ${PROJECT_ID}`
            }
          ],
          retryable: false
        }
      })
    })
  }
)
