import { describe, expect, test } from 'vitest'
import { IGNORED_IDEMPOTENCY_KEY_WARNING } from '../src/commands/args.ts'
import { type FakeApi, type FakeRoute, startFakeApi } from './golden/support.ts'

// These writes are generated from the API contract, which dropped their
// Idempotency-Key. They still take --idempotency-key, warn that it is
// ignored, and journal without a key, like the hand-written commands that
// ignore theirs.

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const RESOURCE_ID = 'pho_res_01h455vb4pex5vsknk084sn02q'
const SERVICE_IDENTITY_ID = 'pho_si_01h455vb4pex5vsknk084sn02q'
const ORGANIZATION = `/v1/organizations/${ORGANIZATION_ID}`
const PROJECT = `/v1/projects/${PROJECT_ID}`
const CAMPAIGN = `${PROJECT}/platforms/sms/lines/${RESOURCE_ID}/campaign`
const SERVICE_IDENTITY = `${ORGANIZATION}/service-identities/${SERVICE_IDENTITY_ID}`
const KEY = ['--idempotency-key', 'rerun-1']
const timestamp = '2026-07-31T18:00:00.000Z'
const platformOperation = {
  cancellable: false,
  createdAt: timestamp,
  operationId: 'pho_opr_01h455vb4pex5vsknk084sn02q',
  projectId: PROJECT_ID,
  resourceType: 'sms_line',
  state: 'succeeded',
  type: 'resource.update',
  updatedAt: timestamp
}

interface IgnoredKeyWrite {
  readonly args: readonly string[]
  readonly body: object
  readonly command: string
  readonly method: FakeRoute['method']
  readonly path: string
}

const writes: readonly IgnoredKeyWrite[] = [
  {
    args: ['--project', PROJECT_ID, '--yes', '--json'],
    body: platformOperation,
    command: 'project platform whatsapp-business account disconnect',
    method: 'DELETE',
    path: `${PROJECT}/platforms/whatsapp-business/account`
  },
  {
    args: [
      RESOURCE_ID,
      '--expected-version',
      '3',
      '--project',
      PROJECT_ID,
      '--yes',
      '--json'
    ],
    body: platformOperation,
    command: 'project platform sms line campaign clear',
    method: 'DELETE',
    path: `${CAMPAIGN}?expectedVersion=3`
  },
  {
    args: [
      RESOURCE_ID,
      '--campaign-id',
      'pho_cmp_01h455vb4pex5vsknk084sn02q',
      '--expected-version',
      '3',
      '--project',
      PROJECT_ID,
      '--yes',
      '--json'
    ],
    body: platformOperation,
    command: 'project platform sms line campaign set',
    method: 'PUT',
    path: CAMPAIGN
  },
  {
    args: [
      '--expected-version',
      '4',
      '--name',
      'Acme',
      '--org',
      ORGANIZATION_ID,
      '--json'
    ],
    body: {
      avatarUrl: null,
      createdAt: timestamp,
      managedBy: null,
      name: 'Acme',
      organizationId: ORGANIZATION_ID,
      updatedAt: timestamp,
      version: '5'
    },
    command: 'org edit',
    method: 'PATCH',
    path: ORGANIZATION
  },
  {
    args: [
      SERVICE_IDENTITY_ID,
      '--expected-version',
      '4',
      '--name',
      'Deploy bot',
      '--org',
      ORGANIZATION_ID,
      '--json'
    ],
    body: {
      appInstallationManaged: false,
      createdAt: timestamp,
      createdByAccountId: 'user_ada',
      name: 'Deploy bot',
      organizationId: ORGANIZATION_ID,
      permissions: ['projects:read'],
      serviceIdentityId: SERVICE_IDENTITY_ID,
      status: 'active',
      updatedAt: timestamp,
      updatedByAccountId: 'user_ada',
      version: '5'
    },
    command: 'org service-identity edit',
    method: 'PATCH',
    path: SERVICE_IDENTITY
  }
]

// Photon is unavailable for longer than the CLI waits, so the CLI can't know
// the outcome and keeps a replayable record.
const unavailable = (method: FakeRoute['method'], path: string): FakeRoute => ({
  body: {
    code: 'SERVICE_UNAVAILABLE',
    status: 503,
    title: 'Service Unavailable'
  },
  headers: { 'retry-after': '3600' },
  method,
  path,
  status: 503
})

const EDIT_PROJECT = [
  'project',
  'edit',
  '--name',
  'Production',
  '--project',
  PROJECT_ID,
  '--json'
]

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const operationsOf = async (api: FakeApi) =>
  (
    JSON.parse((await api.run(['operation', 'list', '--json'])).stdout) as {
      operations: Record<string, unknown>[]
    }
  ).operations

const attemptsOf = async (api: FakeApi, operationId: unknown) =>
  (
    JSON.parse(
      (await api.run(['operation', 'view', String(operationId), '--json']))
        .stdout
    ) as { operation: { attemptCount: number } }
  ).operation.attemptCount

describe.each(writes)(
  '$command with the --idempotency-key it ignores',
  ({ args, body, command, method, path }) => {
    const run = [...command.split(' '), ...args]

    test('sends its request while an unrelated record without a key waits in the journal', async () => {
      const api = await startFakeApi([
        unavailable('PATCH', PROJECT),
        { body, method, path }
      ])
      try {
        const edit = await api.run(EDIT_PROJECT)
        const { operationId } = errorOf(edit.stdout)

        const result = await api.run([...run, ...KEY])
        expect(result.exitCodes).toEqual([])
        expect(result.stderr).toBe(
          `Warning: ${IGNORED_IDEMPOTENCY_KEY_WARNING}\n`
        )
        expect(JSON.parse(result.stdout)).toEqual(body)
        expect(
          api.requests.map((request) => `${request.method} ${request.path}`)
        ).toEqual([`PATCH ${PROJECT}`, `${method} ${path}`])
        expect(await operationsOf(api)).toEqual([
          expect.objectContaining({
            command: 'project edit',
            operationId,
            replayable: true
          })
        ])
      } finally {
        await api.close()
      }
    })

    test('starts a new record on a rerun, and leaves the earlier one as it was', async () => {
      const api = await startFakeApi([
        unavailable(method, path),
        unavailable(method, path)
      ])
      try {
        const first = errorOf((await api.run(run)).stdout)
        expect(first.replayable).toBe(true)

        const rerun = await api.run([...run, ...KEY])
        expect(rerun.exitCodes).toEqual([1])
        const second = errorOf(rerun.stdout)
        expect(second.replayable).toBe(true)
        expect(second.operationId).not.toBe(first.operationId)

        const operations = await operationsOf(api)
        expect(operations.map((operation) => operation.command)).toEqual([
          command,
          command
        ])
        expect(await attemptsOf(api, first.operationId)).toBe(1)
        expect(await attemptsOf(api, second.operationId)).toBe(1)
        expect(api.requests.map((request) => request.method)).toEqual([
          method,
          method
        ])
      } finally {
        await api.close()
      }
    })
  }
)
