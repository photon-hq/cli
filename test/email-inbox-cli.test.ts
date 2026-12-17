import { describe, expect, test } from 'vitest'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// The project platform email inbox and operation commands are generated
// from the API contract. Create claims an address on a hosted domain and
// delete releases it for good, so both ask first, and the delete's question
// says its address is never assigned again. Both wait for their operation
// unless told not to, and fail with its problem when it fails.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const EMAIL = `/v1/projects/${PROJECT_ID}/platforms/email`
const INBOXES = `${EMAIL}/inboxes`
const OPERATIONS = `${EMAIL}/operations`
const INBOX_ID = 'pho_res_01h455vb4pex5vsknk084sn04a'
const INBOX = `${INBOXES}/${INBOX_ID}`
const CREATE_ID = 'pho_opr_01h455vb4pex5vsknk084sn04a'
const RELEASE_ID = 'pho_opr_01h455vb4pex5vsknk084sn04b'
const KEY = 'inbox-create-1'
const createdAt = '2026-07-31T18:00:00.000Z'
const completedAt = '2026-07-31T18:00:04.000Z'
const CREATE = ['project', 'platform', 'email', 'inbox', 'create']
const DELETE = ['project', 'platform', 'email', 'inbox', 'delete', INBOX_ID]
const createArgs = [...CREATE, '--domain', 'bots.love', ...PROJECT]
const deleteArgs = [...DELETE, ...PROJECT]
const NEVER_AGAIN = 'Its address is never assigned again.'

type Status = 'cancelled' | 'failed' | 'pending' | 'running' | 'succeeded'

const operationOf = (
  id: string,
  status: Status,
  problem?: { readonly code: string; readonly title: string }
) => ({
  completedAt:
    status === 'pending' || status === 'running' ? null : completedAt,
  createdAt,
  error:
    problem === undefined
      ? null
      : {
          ...problem,
          detail: 'The provider refused the request.',
          remediation: { action: 'Contact support@photon.codes.' },
          status: 502,
          type: `https://photon.codes/docs/problems/${problem.code.toLowerCase().replaceAll('_', '-')}`
        },
  id,
  response:
    status === 'succeeded' && id === CREATE_ID
      ? { resourceId: INBOX_ID }
      : null,
  status,
  type: id === CREATE_ID ? 'resource.provision' : 'resource.release',
  updatedAt: createdAt
})

const accepted = (
  method: 'DELETE' | 'POST',
  path: string,
  id: string,
  requestHeaders?: Readonly<Record<string, string>>
): FakeRoute => ({
  body: operationOf(id, 'pending'),
  headers: { location: `${OPERATIONS}/${id}`, 'retry-after': '1' },
  method,
  path,
  ...(requestHeaders === undefined ? {} : { requestHeaders }),
  status: 202
})

const polled = (
  id: string,
  status: Status,
  problem?: { readonly code: string; readonly title: string }
): FakeRoute => ({
  body: operationOf(id, status, problem),
  method: 'GET',
  path: `${OPERATIONS}/${id}`
})

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('project platform email inbox create', () => {
  test('at a terminal, asks first, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([accepted('POST', INBOXES, CREATE_ID)])
    const questions: string[] = []
    try {
      const declined = await api.run(
        createArgs,
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )

      expect(questions).toEqual([
        `Create email Inbox in project ${PROJECT_ID}?`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([accepted('POST', INBOXES, CREATE_ID)])
    try {
      const result = await api.run([...createArgs, '--json'])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        message: `This would create email Inbox in project ${PROJECT_ID}. Confirm it with --yes.`
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('with --yes, waits for the creation and prints the inbox its operation names', async () => {
    const api = await startFakeApi([
      accepted('POST', INBOXES, CREATE_ID),
      polled(CREATE_ID, 'running'),
      polled(CREATE_ID, 'succeeded')
    ])
    try {
      const result = await api.run([...createArgs, '--yes'])

      expect(result.exitCodes, result.stderr).toEqual([])
      expect(result.stdout).toContain('Status        succeeded')
      expect(result.stdout).toContain(`{"resourceId":"${INBOX_ID}"}`)
      expect(api.requests).toEqual([
        { body: { domain: 'bots.love' }, method: 'POST', path: INBOXES },
        { body: undefined, method: 'GET', path: `${OPERATIONS}/${CREATE_ID}` },
        { body: undefined, method: 'GET', path: `${OPERATIONS}/${CREATE_ID}` }
      ])
    } finally {
      await api.close()
    }
  })

  test('when the creation fails, exits 1 with its problem', async () => {
    const api = await startFakeApi([
      accepted('POST', INBOXES, CREATE_ID),
      polled(CREATE_ID, 'failed', {
        code: 'EMAIL_INBOX_PROVISION_FAILED',
        title: 'Email Inbox Provisioning Failed'
      })
    ])
    try {
      const result = await api.run([...createArgs, '--yes', '--json'])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'EMAIL_INBOX_PROVISION_FAILED',
        detail: 'The provider refused the request.'
      })
    } finally {
      await api.close()
    }
  })

  test('with --no-wait, prints the accepted operation, which operation view reads later', async () => {
    const api = await startFakeApi([
      accepted('POST', INBOXES, CREATE_ID),
      polled(CREATE_ID, 'succeeded')
    ])
    try {
      const started = await api.run([
        ...createArgs,
        '--no-wait',
        '--yes',
        '--json'
      ])
      const viewed = await api.run([
        'project',
        'platform',
        'email',
        'operation',
        'view',
        CREATE_ID,
        ...PROJECT,
        '--json'
      ])

      expect(started.exitCodes, started.stderr).toEqual([])
      expect(JSON.parse(started.stdout)).toEqual(
        operationOf(CREATE_ID, 'pending')
      )
      expect(viewed.exitCodes, viewed.stderr).toEqual([])
      expect(JSON.parse(viewed.stdout)).toEqual(
        operationOf(CREATE_ID, 'succeeded')
      )
      expect(api.requests.map(({ method }) => method)).toEqual(['POST', 'GET'])
    } finally {
      await api.close()
    }
  })

  test('retried with the same --idempotency-key, sends that key again and prints the operation the first request started', async () => {
    const api = await startFakeApi([
      accepted('POST', INBOXES, CREATE_ID, { 'idempotency-key': KEY }),
      {
        body: operationOf(CREATE_ID, 'succeeded'),
        method: 'POST',
        path: INBOXES,
        requestHeaders: { 'idempotency-key': KEY }
      }
    ])
    try {
      const keyed = [...createArgs, '--idempotency-key', KEY, '--yes', '--json']
      const first = await api.run([...keyed, '--no-wait'])
      const retried = await api.run(keyed)

      expect(first.exitCodes, first.stderr).toEqual([])
      expect(retried.exitCodes, retried.stderr).toEqual([])
      expect(JSON.parse(first.stdout)).toMatchObject({
        id: CREATE_ID,
        status: 'pending'
      })
      expect(JSON.parse(retried.stdout)).toMatchObject({
        id: CREATE_ID,
        response: { resourceId: INBOX_ID },
        status: 'succeeded'
      })
      expect(api.requests).toEqual([
        { body: { domain: 'bots.love' }, method: 'POST', path: INBOXES },
        { body: { domain: 'bots.love' }, method: 'POST', path: INBOXES }
      ])
    } finally {
      await api.close()
    }
  })
  test('retried with the key of a creation that failed, exits 1 with its problem when Photon answers 200 with that operation', async () => {
    const failed = {
      body: operationOf(CREATE_ID, 'failed', {
        code: 'EMAIL_INBOX_PROVISION_FAILED',
        title: 'Email Inbox Provisioning Failed'
      }),
      headers: { location: `${OPERATIONS}/${CREATE_ID}` },
      method: 'POST',
      path: INBOXES,
      requestHeaders: { 'idempotency-key': KEY }
    } as const satisfies FakeRoute
    const api = await startFakeApi([failed, { ...failed }])
    try {
      const keyed = [...createArgs, '--idempotency-key', KEY, '--yes', '--json']
      const waited = await api.run(keyed)
      const unwaited = await api.run([...keyed, '--no-wait'])

      for (const result of [waited, unwaited]) {
        expect(result.exitCodes).toEqual([1])
        expect(errorOf(result.stdout)).toMatchObject({
          code: 'EMAIL_INBOX_PROVISION_FAILED',
          detail: 'The provider refused the request.'
        })
      }
      expect(api.requests.map(({ method }) => method)).toEqual(['POST', 'POST'])
    } finally {
      await api.close()
    }
  })
})

describe('project platform email inbox delete', () => {
  test('at a terminal, asks first, saying the address is never assigned again, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([accepted('DELETE', INBOX, RELEASE_ID)])
    const questions: string[] = []
    try {
      const declined = await api.run(
        deleteArgs,
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )

      expect(questions).toEqual([
        `Delete email Inbox ${INBOX_ID} in project ${PROJECT_ID}? ${NEVER_AGAIN}`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes and the address, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([accepted('DELETE', INBOX, RELEASE_ID)])
    try {
      const text = await api.run(deleteArgs)
      const json = await api.run([...deleteArgs, '--json'])

      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(
        `Error: This would delete email Inbox ${INBOX_ID} in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(text.stderr).toContain(`Detail: ${NEVER_AGAIN}`)
      expect(json.exitCodes).toEqual([2])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED'
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('a replay of a release whose outcome is unknown asks again, saying the address is never assigned again', async () => {
    const api = await startFakeApi([
      {
        body: {
          code: 'SERVICE_UNAVAILABLE',
          status: 503,
          title: 'Service Unavailable'
        },
        headers: { 'retry-after': '3600' },
        method: 'DELETE',
        path: INBOX,
        status: 503
      },
      accepted('DELETE', INBOX, RELEASE_ID)
    ])
    try {
      const failed = await api.run([...deleteArgs, '--yes', '--json'])
      expect(failed.exitCodes).toEqual([1])
      const { operationId, replayable } = errorOf(failed.stdout)
      expect(replayable).toBe(true)

      const refused = await api.run([
        'operation',
        'replay',
        String(operationId)
      ])

      expect(refused.exitCodes).toEqual([2])
      expect(refused.stderr).toContain('(CONFIRMATION_REQUIRED)')
      expect(refused.stderr).toContain(NEVER_AGAIN)
      expect(api.requests.map(({ method }) => method)).toEqual(['DELETE'])
    } finally {
      await api.close()
    }
  })

  test('with --yes, waits for the release and prints its operation', async () => {
    const api = await startFakeApi([
      accepted('DELETE', INBOX, RELEASE_ID),
      polled(RELEASE_ID, 'succeeded')
    ])
    try {
      const result = await api.run([...deleteArgs, '--yes', '--json'])

      expect(result.exitCodes, result.stderr).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(
        operationOf(RELEASE_ID, 'succeeded')
      )
      expect(api.requests.map(({ method }) => method)).toEqual([
        'DELETE',
        'GET'
      ])
    } finally {
      await api.close()
    }
  })

  test('when the release fails, exits 1 with its problem', async () => {
    const api = await startFakeApi([
      accepted('DELETE', INBOX, RELEASE_ID),
      polled(RELEASE_ID, 'failed', {
        code: 'EMAIL_INBOX_RELEASE_FAILED',
        title: 'Email Inbox Release Failed'
      })
    ])
    try {
      const result = await api.run([...deleteArgs, '--yes', '--json'])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'EMAIL_INBOX_RELEASE_FAILED'
      })
    } finally {
      await api.close()
    }
  })
})
