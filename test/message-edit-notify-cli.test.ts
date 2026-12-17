import { describe, expect, test } from 'vitest'
import { shellArgument } from '../src/core/presenter.ts'
import { CLI_NAME } from '../src/meta.ts'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// project message edit and project message notify are generated from the
// API contract, which marks updateMessage and notifyMessage destructive and
// open-world: an edit changes what the recipient sees, and a notify alerts a
// person who silenced notifications. So both ask before they send, and --yes
// confirms them. Each takes an Idempotency-Key, which the operation journal
// keeps, so a replay sends the same request with the same key. Photon
// answers an empty 202 and reports the outcome in events.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const MESSAGE_ID = 'pho_msg_00000000000000000000000001'
const MESSAGE = `/v1/projects/${PROJECT_ID}/messages/${MESSAGE_ID}`
const CONTENT = {
  format: 'plain',
  text: 'It ships tomorrow.',
  type: 'text'
} as const
const KEY = 'message-write-1'

interface Write {
  /** What the command prints once Photon accepts it. */
  readonly accepted: string
  readonly args: readonly string[]
  readonly body?: object
  readonly command: string
  readonly method: 'PATCH' | 'POST'
  readonly path: string
  readonly question: string
  readonly refusal: string
}

const WRITES: readonly Write[] = [
  {
    accepted:
      'Photon accepted the request and finishes it in the background. A message.updated or message.update.failed event reports the outcome.',
    args: [
      'project',
      'message',
      'edit',
      MESSAGE_ID,
      '--content',
      JSON.stringify(CONTENT),
      '--project',
      PROJECT_ID
    ],
    body: { content: CONTENT },
    command: 'project message edit',
    method: 'PATCH',
    path: MESSAGE,
    question: `Update a Message ${MESSAGE_ID} in project ${PROJECT_ID}?`,
    refusal: `This would update a Message ${MESSAGE_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
  },
  {
    accepted:
      'Photon accepted the request and finishes it in the background. A message.notified or message.notify.failed event reports the outcome.',
    args: ['project', 'message', 'notify', MESSAGE_ID, '--project', PROJECT_ID],
    command: 'project message notify',
    method: 'POST',
    path: `${MESSAGE}/notify`,
    question: `Notify recipient of a Message ${MESSAGE_ID} in project ${PROJECT_ID}?`,
    refusal: `This would notify recipient of a Message ${MESSAGE_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
  }
]

// Photon accepts the write, but only with the Idempotency-Key the test
// gives: a request without it gets a 404.
const accepted = ({ method, path }: Write): FakeRoute => ({
  method,
  path,
  requestHeaders: { 'idempotency-key': KEY },
  status: 202
})

// A first attempt whose outcome the CLI can't know: Photon is unavailable
// for longer than the CLI waits.
const unavailable = ({ method, path }: Write): FakeRoute => ({
  body: {
    code: 'SERVICE_UNAVAILABLE',
    status: 503,
    title: 'Service Unavailable'
  },
  headers: { 'retry-after': '3600' },
  method,
  path,
  requestHeaders: { 'idempotency-key': KEY },
  status: 503
})

const sent = ({ body, method, path }: Write) => ({ body, method, path })

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe.each(WRITES)('$command', (write) => {
  const withKey = [...write.args, '--idempotency-key', KEY]

  test('at a terminal, asks first, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([accepted(write)])
    const questions: string[] = []
    try {
      const declined = await api.run(withKey, undefined, async (question) => {
        questions.push(question)
        return await Promise.resolve(false)
      })

      expect(questions).toEqual([write.question])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('at a terminal, sends one request with its Idempotency-Key once the answer is yes, and names the events that report the outcome', async () => {
    const api = await startFakeApi([accepted(write)])
    try {
      const answered = await api.run(
        withKey,
        undefined,
        async () => await Promise.resolve(true)
      )

      expect(answered.exitCodes).toEqual([])
      expect(answered.stdout).toBe(`${write.accepted}\n`)
      expect(api.requests).toEqual([sent(write)])
    } finally {
      await api.close()
    }
  })

  test('--yes confirms it without a question, and --json prints the empty 202 as {}', async () => {
    const api = await startFakeApi([accepted(write)])
    try {
      const result = await api.run([...withKey, '--yes', '--json'])

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual({})
      expect(api.requests).toEqual([sent(write)])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([accepted(write)])
    try {
      const text = await api.run(write.args)
      const json = await api.run([...write.args, '--json'])

      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(
        `Error: ${write.refusal} (CONFIRMATION_REQUIRED)`
      )
      expect(text.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} ${write.args.map(shellArgument).join(' ')} --yes`
      )
      expect(json.exitCodes).toEqual([2])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        message: write.refusal
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('a write whose outcome is unknown keeps its key in the journal, and a replay sends the same request with the same key', async () => {
    const api = await startFakeApi([unavailable(write), accepted(write)])
    try {
      const failed = await api.run([...withKey, '--yes', '--json'])
      expect(failed.exitCodes).toEqual([1])
      const { idempotencyKey, operationId, replayable } = errorOf(failed.stdout)
      expect({ idempotencyKey, replayable }).toEqual({
        idempotencyKey: KEY,
        replayable: true
      })

      const viewed = await api.run([
        'operation',
        'view',
        String(operationId),
        '--json'
      ])
      expect(JSON.parse(viewed.stdout)).toMatchObject({
        operation: {
          command: write.command,
          idempotencyKey: KEY,
          kind: 'generated',
          replayable: true
        }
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
      expect(api.requests).toEqual([sent(write), sent(write)])
      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })
    } finally {
      await api.close()
    }
  })
})
