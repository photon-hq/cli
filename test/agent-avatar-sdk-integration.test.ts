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
    if (!(golden && write)) {
      throw new Error(`Missing agent avatar ${action} fixture.`)
    }
    const args = [...golden.command.split(' '), ...golden.args]
    const setup = golden.routes.slice(0, -1)
    const withResponses = (...bodies: object[]) =>
      startFakeApi(
        [...setup, ...bodies.map((body) => ({ ...write, body }))],
        golden.files
      )
    const avatarUrl = `https://images.example.test/${action}.png`
    const responses = [
      { avatarUrl },
      { avatarUrl, firstName: 'Ada', lastName: 'Lovelace' },
      { avatarUrl, unexpected: true },
      { avatarUrl: 'opaque-avatar-reference' }
    ]

    test.each([
      {},
      { firstName: 'Ada', lastName: 'Lovelace' },
      { avatarUrl: null },
      { avatarUrl: 42 }
    ])('rejects a 200 without a string avatarUrl: %j', async (body) => {
      const api = await withResponses(body)
      try {
        const result = await api.run([...args, '--json'])
        expect(result.exitCodes).toEqual([1])
        expect(JSON.parse(result.stdout)).toMatchObject({
          error: { code: 'API_PROTOCOL_ERROR', replayable: true }
        })
      } finally {
        await api.close()
      }
    })

    describe.each(['--json', '--no-color'])('%s', (flag) => {
      test.each(responses)('prints only avatarUrl from %j', async (body) => {
        const api = await withResponses(body)
        try {
          const result = await api.run([...args, flag])
          expect(result.exitCodes).toEqual([])
          expect(result.stderr).toBe('')
          if (flag === '--json') {
            expect(JSON.parse(result.stdout)).toEqual({
              avatarUrl: body.avatarUrl
            })
          } else {
            expect(result.stdout).toBe(`${body.avatarUrl}\n`)
          }
        } finally {
          await api.close()
        }
      })

      test.each(responses)(
        'replays only the final write and prints only avatarUrl from %j',
        async (body) => {
          const api = await withResponses({}, body)
          try {
            const failed = await api.run([...args, '--json'])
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
                result: { avatarUrl: body.avatarUrl }
              })
            } else {
              expect(replayed.stdout).toBe(`${body.avatarUrl}\n`)
            }
            expect(api.requests).toEqual(
              [...golden.routes, write].map(
                ({ method, path, requestBody }) => ({
                  body: requestBody,
                  method,
                  path
                })
              )
            )
          } finally {
            await api.close()
          }
        }
      )
    })
  }
)
