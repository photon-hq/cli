import { Readable } from 'node:stream'
import { TransportError } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type { DeleteAccountOutput, GetAccountOutput } from '#sdk-operations'
import type { AccountScope } from '../src/account/service.ts'
import type { ReadableInput } from '../src/core/input.ts'
import type { Declared } from './golden/support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const ACCOUNT_ID = 'pho_acc_00000000000000000000000001'
const EMAIL = 'ada@example.test'

const account = {
  accountId: ACCOUNT_ID,
  createdAt: '2026-07-01T00:00:00.000Z',
  deletedAt: null,
  email: EMAIL,
  firstName: 'Ada',
  lastName: 'Lovelace',
  phoneNumber: null,
  phoneVerifiedAt: null,
  pictureUrl: 'https://images.example.test/accounts/ada.png',
  updatedAt: '2026-07-01T00:00:00.000Z'
} satisfies Declared<GetAccountOutput>

const deleted = {
  ...account,
  deletedAt: '2026-07-04T00:00:00.000Z'
} satisfies Declared<DeleteAccountOutput>

const accountScope = () => {
  const get = vi.fn<AccountScope['get']>(() => Promise.resolve(account))
  const remove = vi.fn<AccountScope['delete']>(() => Promise.resolve(deleted))
  const unused = () => Promise.reject(new Error('not used'))
  return {
    get,
    remove,
    scope: {
      commitProfilePicture: unused,
      createProfilePictureUpload: unused,
      delete: remove,
      get,
      resetProfilePicture: unused,
      update: unused
    } satisfies AccountScope
  }
}

const terminal = (answer: string): ReadableInput => {
  const stdin = Readable.from([answer]) as ReadableInput
  stdin.isTTY = true
  return stdin
}

const QUESTION = `Delete account ${EMAIL} (${ACCOUNT_ID})? This can't be undone.\nType ${EMAIL} to confirm: `

const CANT_BE_UNDONE = /^This can't be undone\. /u

describe('account delete', () => {
  test('without a terminal or --yes fails with CONFIRMATION_REQUIRED, names the account and deletes nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = accountScope()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope
    })(['account', 'delete'])

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: expect.stringMatching(CANT_BE_UNDONE),
        message: `This would delete account ${EMAIL} (${ACCOUNT_ID}). Confirm it with --yes.`
      }
    })
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  test("at a terminal deletes only when the typed email matches, and says it can't be undone", async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = accountScope()

    const matched = await terminalInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope,
      stdin: terminal(`${EMAIL}\n`)
    })(['account', 'delete'])

    expect(matched.exitCodes).toEqual([])
    expect(matched.stderr).toBe(`${QUESTION}Local credentials were removed.\n`)
    expect(matched.stdout).toBe(`Deleted account ${EMAIL}.\n`)
    expect(mocks.remove).toHaveBeenCalledTimes(1)

    for (const answer of ['ADA@example.test\n', 'y\n', '\n']) {
      const declinedMocks = accountScope()
      // biome-ignore lint/performance/noAwaitInLoops: one run per answer.
      const declined = await terminalInvoker(
        (await createAuthenticatedConfig()).configDirectory,
        asProjectScope({}),
        { accountScope: declinedMocks.scope, stdin: terminal(answer) }
      )(['account', 'delete'])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stdout).toBe('')
      expect(declined.stderr).toBe(`${QUESTION}Cancelled.\n`)
      expect(declinedMocks.remove).not.toHaveBeenCalled()
    }
  })

  test('with --yes deletes without looking the account up, and removes the local session', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = accountScope()
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope
    })

    const result = await invoke(['account', 'delete', '--yes'])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(deleted)
    expect(mocks.get).not.toHaveBeenCalled()
    expect(mocks.remove).toHaveBeenCalledTimes(1)

    const after = await invoke(['account', 'view'])
    expect(after.exitCodes).toEqual([4])
    expect(JSON.parse(after.stdout)).toMatchObject({
      error: { code: 'NOT_AUTHENTICATED' }
    })
  })

  test('a replay that deletes the account removes the local session too', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = accountScope()
    mocks.remove.mockRejectedValueOnce(new TransportError('offline'))
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope
    })

    const failed = await invoke(['account', 'delete', '--yes'])
    const failure = JSON.parse(failed.stdout) as {
      error: { operationId: string }
    }
    expect(failure).toMatchObject({
      error: { code: 'API_CONNECTION_ERROR', replayable: true }
    })
    expect((await invoke(['account', 'view'])).exitCodes).toEqual([])

    const replayed = await invoke([
      'operation',
      'replay',
      failure.error.operationId,
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      operation: { kind: 'account.delete', status: 'resolved' },
      result: deleted
    })
    expect(mocks.remove).toHaveBeenCalledTimes(2)
    const after = await invoke(['account', 'view'])
    expect(after.exitCodes).toEqual([4])
    expect(JSON.parse(after.stdout)).toMatchObject({
      error: { code: 'NOT_AUTHENTICATED' }
    })
  })

  test('a replay of a delete names the account and asks for its email, as account delete does', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = accountScope()
    mocks.remove.mockRejectedValueOnce(new TransportError('offline'))
    const failed = await cliInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope
    })(['account', 'delete', '--yes'])
    const { operationId } = (
      JSON.parse(failed.stdout) as { error: { operationId: string } }
    ).error
    const replay = ['operation', 'replay', operationId]

    const blocked = await cliInvoker(configDirectory, asProjectScope({}), {
      accountScope: mocks.scope
    })(replay)
    expect(blocked.exitCodes).toEqual([2])
    expect(JSON.parse(blocked.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: expect.stringMatching(CANT_BE_UNDONE),
        message: `This would replay account delete, which deletes account ${EMAIL} (${ACCOUNT_ID}). Confirm it with --yes.`
      }
    })

    const declined = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      { accountScope: mocks.scope, stdin: terminal('y\n') }
    )(replay)
    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toBe(
      `Replay account delete, which deletes account ${EMAIL} (${ACCOUNT_ID})? This can't be undone.\nType ${EMAIL} to confirm: Cancelled.\n`
    )
    expect(mocks.remove).toHaveBeenCalledTimes(1)

    const confirmed = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      { accountScope: mocks.scope, stdin: terminal(`${EMAIL}\n`) }
    )(replay)
    expect(confirmed.exitCodes).toEqual([])
    expect(mocks.remove).toHaveBeenCalledTimes(2)
  })
})
