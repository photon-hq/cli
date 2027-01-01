import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import type { GetProjectOutput, ListOrganizationsOutput } from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { type Declared, unmanagedOrganization } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

const timestamp = '2026-07-31T18:00:00.000Z'
const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const PROJECT_ID = 'pho_prj_00000000000000000000000002'
const PROJECTS_PATH = `/v1/organizations/${ORGANIZATION_ID}/projects`
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`

type BillingInitialization =
  | 'completed'
  | 'pending'
  | 'retry_required'
  | 'unknown'

const project = (billingInitialization: BillingInitialization) =>
  ({
    agentProfile: {
      avatarUrl: 'https://images.example.test/avatar.png',
      firstName: 'Photon',
      lastName: null
    },
    billingInitialization,
    createdAt: timestamp,
    managedBy: null,
    name: 'Alpha Project',
    organizationId: ORGANIZATION_ID,
    projectId: PROJECT_ID,
    slug: 'alpha-project',
    updatedAt: timestamp
  }) satisfies Declared<GetProjectOutput>

const servers: ReturnType<typeof createServer>[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
})

/**
 * A Photon API whose project create answers `createStatus`, and whose
 * project reads answer each of `reads` in turn, the last one from then on.
 * It records every project request it gets.
 */
const startApi = async (
  createStatus: 201 | 202,
  reads: readonly BillingInitialization[] = []
) => {
  const requests: string[] = []
  let readCount = 0
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost')
    const reply = (
      status: number,
      body: unknown,
      headers: Record<string, string> = {}
    ) => {
      response.writeHead(status, {
        'content-type': 'application/json',
        ...headers
      })
      response.end(JSON.stringify(body))
    }
    if (pathname === '/v1/organizations') {
      reply(200, {
        acquisitionQuestionnaireExempt: false,
        organizations: [
          {
            avatarUrl: null,
            createdAt: timestamp,
            name: 'Acme',
            organizationId: ORGANIZATION_ID,
            updatedAt: timestamp,
            version: '1',
            ...unmanagedOrganization
          }
        ],
        ownedOrganizationIds: [ORGANIZATION_ID]
      } satisfies Declared<ListOrganizationsOutput>)
      return
    }
    requests.push(`${request.method ?? ''} ${pathname}`)
    if (pathname === PROJECTS_PATH && request.method === 'POST') {
      if (createStatus === 201) {
        reply(201, project('completed'))
        return
      }
      reply(202, project('pending'), {
        location: PROJECT_PATH,
        'retry-after': '3'
      })
      return
    }
    if (pathname === PROJECT_PATH && request.method === 'GET') {
      const state = reads[Math.min(readCount, reads.length - 1)]
      readCount += 1
      reply(200, project(state ?? 'completed'))
      return
    }
    reply(404, { code: 'NOT_FOUND' })
  })
  servers.push(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    origin
  )
  const clock = instantPollClock()
  const run = async (args: string[]) => {
    const stdout = collector()
    const stderr = collector()
    const exitCodes: number[] = []
    await runCli([...args, '--json'], {
      baseUrl: origin,
      clock,
      configDirectory,
      cwd: configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      platform: 'linux',
      setExitCode: (code) => exitCodes.push(code),
      stderr,
      stdout
    })
    return {
      document: JSON.parse(stdout.value()) as unknown,
      exitCodes,
      stderr: stderr.value()
    }
  }
  return { clock, requests, run }
}

const CREATE = [
  'project',
  'create',
  '--name',
  'Alpha Project',
  '--slug',
  'alpha-project'
]

describe('project create against a Photon API that sets up billing', () => {
  test.each([
    {
      expectedReads: 2,
      reads: ['pending', 'completed'] as const,
      title: 'pending, then completed'
    },
    {
      expectedReads: 2,
      reads: ['retry_required', 'completed'] as const,
      title: 'retry_required, then completed'
    },
    { expectedReads: 1, reads: ['unknown'] as const, title: 'unknown' }
  ])(
    'reads the project after a 202 until billing is settled: $title',
    async ({ expectedReads, reads }) => {
      const api = await startApi(202, reads)

      const result = await api.run(CREATE)

      expect(result.exitCodes).toEqual([])
      expect(result.document).toEqual(project(reads.at(-1) ?? 'completed'))
      expect(api.requests).toEqual([
        `POST ${PROJECTS_PATH}`,
        ...Array.from({ length: expectedReads }, () => `GET ${PROJECT_PATH}`)
      ])
      expect(api.clock.sleeps).toEqual(
        Array.from({ length: expectedReads }, () => 3000)
      )
    }
  )

  test('sends no request after a 201', async () => {
    const api = await startApi(201)

    const result = await api.run(CREATE)

    expect(result.exitCodes).toEqual([])
    expect(result.document).toEqual(project('completed'))
    expect(api.requests).toEqual([`POST ${PROJECTS_PATH}`])
    expect(api.clock.sleeps).toEqual([])
  })

  test('sends no request after a 202 with --no-wait', async () => {
    const api = await startApi(202, ['completed'])

    const result = await api.run([...CREATE, '--no-wait'])

    expect(result.exitCodes).toEqual([])
    expect(result.document).toEqual(project('pending'))
    expect(api.requests).toEqual([`POST ${PROJECTS_PATH}`])
  })
})
