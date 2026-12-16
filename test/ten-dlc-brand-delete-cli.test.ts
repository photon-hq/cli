import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// org 10dlc brand delete is generated from the API contract, which marks
// deleteTenDlcBrand destructive, open-world and idempotent: it asks before it
// deletes, --yes confirms it, and its journal replays the same request. The
// contract says a retry that gets BRAND_NOT_FOUND after a lost response can
// count as done, so a replay does.

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const BRAND_ID = 'pho_brd_00000000000000000000000001'
const BRAND = `/v1/organizations/${ORGANIZATION_ID}/ten-dlc/brands/${BRAND_ID}`
const DELETE = [
  'org',
  '10dlc',
  'brand',
  'delete',
  BRAND_ID,
  '--org',
  ORGANIZATION_ID
]
const QUESTION = `Delete an unverified brand registration ${BRAND_ID} in organization ${ORGANIZATION_ID}?`
const REFUSAL = `This would delete an unverified brand registration ${BRAND_ID} in organization ${ORGANIZATION_ID}. Confirm it with --yes.`

const deleted: FakeRoute = { method: 'DELETE', path: BRAND, status: 204 }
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
  path: BRAND,
  status: 503
}
// A second delete of the same brand: the first one went through.
const brandNotFound: FakeRoute = {
  body: { code: 'BRAND_NOT_FOUND', status: 404, title: 'Not Found' },
  method: 'DELETE',
  path: BRAND,
  status: 404
}

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('org 10dlc brand delete', () => {
  test('at a terminal, asks before it deletes, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([deleted])
    const questions: string[] = []
    try {
      const declined = await api.run(DELETE, undefined, async (question) => {
        questions.push(question)
        return await Promise.resolve(false)
      })

      expect(questions).toEqual([QUESTION])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('at a terminal, sends the DELETE once when the answer is yes', async () => {
    const api = await startFakeApi([deleted])
    try {
      const confirmed = await api.run(
        DELETE,
        undefined,
        async () => await Promise.resolve(true)
      )

      expect(confirmed.exitCodes).toEqual([])
      expect(confirmed.stdout).toBe('Delete an unverified brand registration\n')
      expect(api.requests).toEqual([
        { body: undefined, method: 'DELETE', path: BRAND }
      ])
    } finally {
      await api.close()
    }
  })

  test('--yes confirms it without a question', async () => {
    const api = await startFakeApi([deleted])
    try {
      const result = await api.run([...DELETE, '--yes', '--json'])

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual({})
      expect(api.requests).toEqual([
        { body: undefined, method: 'DELETE', path: BRAND }
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([deleted])
    try {
      const text = await api.run(DELETE)
      const json = await api.run([...DELETE, '--json'])

      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(`Error: ${REFUSAL} (CONFIRMATION_REQUIRED)`)
      expect(text.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} ${DELETE.join(' ')} --yes`
      )
      expect(json.exitCodes).toEqual([2])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        message: REFUSAL
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('a delete whose outcome is unknown replays the same request, and is done once Photon answers', async () => {
    const api = await startFakeApi([unavailable, deleted])
    try {
      const failed = await api.run([...DELETE, '--yes', '--json'])
      expect(failed.exitCodes).toEqual([1])
      const { operationId, replayable } = errorOf(failed.stdout)
      expect(replayable).toBe(true)

      const listed = await api.run(['operation', 'list', '--json'])
      expect(JSON.parse(listed.stdout)).toMatchObject({
        operations: [
          {
            command: 'org 10dlc brand delete',
            kind: 'generated',
            operationId,
            replayable: true
          }
        ]
      })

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
      expect(api.requests).toEqual([
        { body: undefined, method: 'DELETE', path: BRAND },
        { body: undefined, method: 'DELETE', path: BRAND }
      ])
      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })
    } finally {
      await api.close()
    }
  })

  test('a replay after the first attempt went through sends only the same DELETE, and counts BRAND_NOT_FOUND as done', async () => {
    const api = await startFakeApi([unavailable, brandNotFound])
    try {
      const failed = await api.run([...DELETE, '--yes', '--json'])
      const { operationId } = errorOf(failed.stdout)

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
      expect(api.requests).toEqual([
        { body: undefined, method: 'DELETE', path: BRAND },
        { body: undefined, method: 'DELETE', path: BRAND }
      ])
      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })
    } finally {
      await api.close()
    }
  })
})
