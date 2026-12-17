import { describe, expect, test } from 'vitest'
import type { GetOperationOutput } from '#sdk-operations'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// A generated write that Photon accepts with a 202 and an Operation also
// answers 200 with that Operation once the work has ended, as a keyed retry
// of finished work does (ADS-0004), or as a release whose work ends at once
// does. The CLI settles that 200 the way it settles the 202's work: one that
// failed or was cancelled exits 1 with its problem, wait or not, and one
// still running is followed through its Location.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const LINE_ID = 'pho_res_01h455vb4pex5vsknk084sn02q'
const CAMPAIGN_ID = 'pho_tdc_01h455vb4pex5vsknk084sn02q'
const OPERATION_ID = 'pho_opr_01h455vb4pex5vsknk084sn02q'
const PLATFORMS = `/v1/projects/${PROJECT_ID}/platforms`
const OPERATION = `${PLATFORMS}/operations/${OPERATION_ID}`
const createdAt = '2026-07-31T18:00:00.000Z'
const endedAt = '2026-07-31T18:05:00.000Z'

type State = GetOperationOutput['operation']['state']

const problem = {
  code: 'RESOURCE_RELEASE_FAILED',
  detail: 'The provider refused the request.',
  status: 502,
  title: 'Resource Release Failed',
  type: 'https://photon.codes/docs/problems/resource-release-failed'
}

const operation = (state: State) => ({
  cancellable: state === 'running',
  createdAt,
  ...(state === 'running' ? {} : { endedAt }),
  ...(state === 'failed' ? { error: problem } : {}),
  operationId: OPERATION_ID,
  projectId: PROJECT_ID,
  resourceId: LINE_ID,
  resourceType: 'cosmos_line',
  startedAt: createdAt,
  state,
  type: 'resource.release',
  updatedAt: state === 'running' ? createdAt : endedAt
})

// The released generated writes whose 200 is the Operation their 202 is.
const writes = [
  {
    args: [
      'project',
      'platform',
      'sms',
      'line',
      'campaign',
      'set',
      LINE_ID,
      '--campaign-id',
      CAMPAIGN_ID,
      '--expected-version',
      '3'
    ],
    method: 'PUT',
    path: `${PLATFORMS}/sms/lines/${LINE_ID}/campaign`
  },
  {
    args: [
      'project',
      'platform',
      'sms',
      'line',
      'campaign',
      'clear',
      LINE_ID,
      '--expected-version',
      '3'
    ],
    method: 'DELETE',
    path: `${PLATFORMS}/sms/lines/${LINE_ID}/campaign?expectedVersion=3`
  },
  {
    args: ['project', 'platform', 'imessage', 'release', LINE_ID],
    method: 'DELETE',
    path: `${PLATFORMS}/imessage/dedicated/${LINE_ID}`
  },
  {
    args: ['project', 'platform', 'whatsapp', 'release', LINE_ID],
    method: 'DELETE',
    path: `${PLATFORMS}/whatsapp/dedicated/${LINE_ID}`
  },
  {
    args: ['project', 'platform', 'whatsapp-business', 'account', 'disconnect'],
    method: 'DELETE',
    path: `${PLATFORMS}/whatsapp-business/account`
  }
] as const

const answered = (
  write: (typeof writes)[number],
  state: State,
  status = 200
): FakeRoute => ({
  body: operation(state),
  headers: { location: OPERATION },
  method: write.method,
  path: write.path,
  status
})

const polled = (state: State): FakeRoute => ({
  body: { operation: operation(state) },
  method: 'GET',
  path: OPERATION
})

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const WORD = /^[a-z][a-z-]*$/u

// The command's words, without its arguments and flags.
const command = (write: (typeof writes)[number]) =>
  write.args.filter((arg) => WORD.test(arg)).join(' ')

describe.each(writes.map((write) => [command(write), write] as const))(
  '%s answered 200',
  (_, write) => {
    const run = [...write.args, ...PROJECT, '--yes', '--json']

    test('with an operation that failed, exits 1 with its problem, waiting or not, reads nothing more, and keeps nothing to replay', async () => {
      const api = await startFakeApi([
        answered(write, 'failed'),
        answered(write, 'failed')
      ])
      try {
        const waited = await api.run(run)
        const unwaited = await api.run([...run, '--no-wait'])

        for (const result of [waited, unwaited]) {
          expect(result.exitCodes).toEqual([1])
          expect(errorOf(result.stdout)).toMatchObject({
            code: problem.code,
            detail: problem.detail,
            message: 'Photon could not complete the work it accepted.',
            remoteOperationId: OPERATION_ID
          })
        }
        expect(api.requests.map(({ path }) => path)).toEqual([
          write.path,
          write.path
        ])
        expect(
          JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
        ).toEqual({ operations: [] })
      } finally {
        await api.close()
      }
    })

    test('with an operation that was cancelled, exits 1', async () => {
      const api = await startFakeApi([answered(write, 'cancelled')])
      try {
        const result = await api.run(run)

        expect(result.exitCodes).toEqual([1])
        expect(errorOf(result.stdout)).toMatchObject({
          code: 'API_OPERATION_CANCELLED'
        })
      } finally {
        await api.close()
      }
    })

    test('with an operation that succeeded, prints it as Photon sent it, as before', async () => {
      const api = await startFakeApi([answered(write, 'succeeded')])
      try {
        const result = await api.run(run)

        expect(result.exitCodes, result.stderr).toEqual([])
        expect(JSON.parse(result.stdout)).toEqual(operation('succeeded'))
        expect(api.requests.map(({ path }) => path)).toEqual([write.path])
      } finally {
        await api.close()
      }
    })
  }
)

describe('a generated write answered 200 with an operation still running', () => {
  const [write] = writes
  const run = [...write.args, ...PROJECT, '--yes', '--json']

  test('follows it through its Location to its end, as a 202', async () => {
    const api = await startFakeApi([
      answered(write, 'running'),
      polled('failed')
    ])
    try {
      const result = await api.run(run)

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({ code: problem.code })
      expect(api.requests.map(({ path }) => path)).toEqual([
        write.path,
        OPERATION
      ])
    } finally {
      await api.close()
    }
  })

  test('with --no-wait, prints it at once', async () => {
    const api = await startFakeApi([answered(write, 'running')])
    try {
      const result = await api.run([...run, '--no-wait'])

      expect(result.exitCodes, result.stderr).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(operation('running'))
      expect(api.requests.map(({ path }) => path)).toEqual([write.path])
    } finally {
      await api.close()
    }
  })
})
