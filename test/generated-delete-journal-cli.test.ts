import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// org service-identity credential delete is generated from the API contract,
// which marks deleteServiceIdentityCredential idempotent, so its journal
// replays the same DELETE. Its contract says a later delete answers 404.

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const SERVICE_IDENTITY_ID = 'pho_si_01h455vb4pex5vsknk084sn02q'
const CREDENTIAL_ID = 'pho_scred_01h455vb4pex5vsknk084sn02q'
const CREDENTIAL = `/v1/organizations/${ORGANIZATION_ID}/service-identities/${SERVICE_IDENTITY_ID}/credentials/${CREDENTIAL_ID}`
const DELETE = [
  'org',
  'service-identity',
  'credential',
  'delete',
  SERVICE_IDENTITY_ID,
  CREDENTIAL_ID,
  '--org',
  ORGANIZATION_ID,
  '--yes'
]
const DELETED = { body: undefined, method: 'DELETE', path: CREDENTIAL }

// A first attempt whose outcome the CLI can't know: Photon is unavailable
// for longer than the CLI waits.
const unavailable: FakeRoute = {
  body: {
    code: 'SERVICE_UNAVAILABLE',
    status: 503,
    title: 'Service Unavailable'
  },
  headers: { 'retry-after': '3600' },
  method: 'DELETE',
  path: CREDENTIAL,
  status: 503
}
const notFound: FakeRoute = {
  body: {
    code: 'SERVICE_CREDENTIAL_NOT_FOUND',
    detail: 'The credential does not exist.',
    status: 404,
    title: 'Service Credential Not Found'
  },
  method: 'DELETE',
  path: CREDENTIAL,
  status: 404
}

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('a generated delete in the operation journal', () => {
  test('a replay that Photon answers with 404 is done: the first attempt deleted it', async () => {
    const api = await startFakeApi([
      unavailable,
      notFound,
      { ...unavailable },
      { ...notFound }
    ])
    try {
      const failed = await api.run([...DELETE, '--json'])
      expect(failed.exitCodes).toEqual([1])
      const { operationId, replayable } = errorOf(failed.stdout)
      expect(replayable).toBe(true)

      const replayed = await api.run([
        'operation',
        'replay',
        String(operationId),
        '--yes',
        '--json'
      ])
      expect(replayed.exitCodes).toEqual([])
      expect(JSON.parse(replayed.stdout)).toEqual({
        operation: { kind: 'generated', operationId, status: 'resolved' },
        result: {}
      })
      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })

      const failedAgain = await api.run([...DELETE, '--json'])
      const { operationId: textOperationId } = errorOf(failedAgain.stdout)
      const replayedInText = await api.run([
        'operation',
        'replay',
        String(textOperationId),
        '--yes'
      ])
      expect(replayedInText.exitCodes).toEqual([])
      expect(replayedInText.stdout).toBe(
        `Replayed operation ${String(textOperationId)}.\n`
      )
      expect(replayedInText.stderr).toBe('')
      expect(api.requests).toEqual([DELETED, DELETED, DELETED, DELETED])
    } finally {
      await api.close()
    }
  })

  test('a 404 to the first attempt is an ordinary error: not replayable, with no step to replay it, and no record', async () => {
    const api = await startFakeApi([notFound, { ...notFound }])
    try {
      const json = await api.run([...DELETE, '--json'])
      expect(json.exitCodes).toEqual([1])
      const error = errorOf(json.stdout)
      expect(error).toMatchObject({
        code: 'SERVICE_CREDENTIAL_NOT_FOUND',
        problem: { status: 404 }
      })
      expect(error.next).toBeUndefined()
      expect(error.operationId).toBeUndefined()
      expect(error.replayable).toBeUndefined()

      const text = await api.run(DELETE)
      expect(text.exitCodes).toEqual([1])
      expect(text.stderr).toContain('(SERVICE_CREDENTIAL_NOT_FOUND)')
      expect(text.stderr).not.toContain(`${CLI_NAME} operation replay`)

      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })
      expect(api.requests).toEqual([DELETED, DELETED])
    } finally {
      await api.close()
    }
  })
})
