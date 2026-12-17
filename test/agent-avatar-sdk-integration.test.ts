import { describe, expect, test } from 'vitest'
import { PROJECT_GOLDENS } from './golden/project.ts'
import { startFakeApi } from './golden/support.ts'

describe.each(['upload', 'reset'])(
  'project agent-profile avatar %s',
  (action) => {
    const golden = PROJECT_GOLDENS.find(
      ({ command }) => command === `project agent-profile avatar ${action}`
    )
    const write = golden?.routes.at(-1)
    if (!(golden && write?.body && 'avatarUrl' in write.body)) {
      throw new Error(`Missing agent avatar ${action} fixture.`)
    }
    const { avatarUrl } = write.body
    const args = [...golden.command.split(' '), ...golden.args, '--json']
    const setup = golden.routes.slice(0, -1)

    test('prints only the avatar URL in text mode', async () => {
      const api = await startFakeApi(golden.routes, golden.files)
      try {
        const result = await api.run([
          ...golden.command.split(' '),
          ...golden.args
        ])
        expect(result.exitCodes).toEqual([])
        expect(result.stdout).toBe(`${avatarUrl}\n`)
        expect(result.stderr).toBe('')
      } finally {
        await api.close()
      }
    })

    test.each([
      {},
      { avatarUrl: null },
      { avatarUrl: 'not a URI' },
      { avatarUrl, unexpected: true }
    ])('rejects an invalid 200 response: %j', async (body) => {
      const api = await startFakeApi(
        [...setup, { ...write, body }],
        golden.files
      )
      try {
        const result = await api.run(args)
        expect(result.exitCodes).toEqual([1])
        expect(JSON.parse(result.stdout)).toMatchObject({
          error: { code: 'API_PROTOCOL_ERROR', replayable: true }
        })
      } finally {
        await api.close()
      }
    })

    test.each(['--json', '--no-color'])(
      'rejects a full profile and replays only the final write with %s',
      async (flag) => {
        const oldBody = { avatarUrl, firstName: 'Ada', lastName: 'Lovelace' }
        const api = await startFakeApi(
          [...setup, { ...write, body: oldBody }, write],
          golden.files
        )
        try {
          const failed = await api.run(args)
          expect(failed.exitCodes).toEqual([1])
          const { error } = JSON.parse(failed.stdout) as {
            error: { operationId: string }
          }
          expect(error).toMatchObject({
            code: 'API_PROTOCOL_ERROR',
            replayable: true
          })
          const { operationId } = error
          const replayed = await api.run([
            'operation',
            'replay',
            operationId,
            '--yes',
            flag
          ])
          expect(replayed.exitCodes).toEqual([])
          expect(replayed.stderr).toBe('')
          if (flag === '--json') {
            expect(JSON.parse(replayed.stdout)).toEqual({
              operation: {
                kind: `agent-avatar.${action}`,
                operationId,
                status: 'resolved'
              },
              result: { avatarUrl }
            })
          } else {
            expect(replayed.stdout).toBe(`${avatarUrl}\n`)
          }
          expect(api.requests).toEqual(
            [...golden.routes, write].map(({ method, path, requestBody }) => ({
              body: requestBody,
              method,
              path
            }))
          )
        } finally {
          await api.close()
        }
      }
    )
  }
)
