import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// project platform imessage profile-sharing set is generated from the API
// contract, which marks setImessageProfileSharing open-world: it changes
// what the project's dedicated lines share with the people they message. So
// it asks before it writes, and --yes confirms it.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROFILE_SHARING = `/v1/projects/${PROJECT_ID}/platforms/imessage/profile-sharing`
const SET = [
  'project',
  'platform',
  'imessage',
  'profile-sharing',
  'set',
  '--project',
  PROJECT_ID
]
const QUESTION = `Set iMessage profile sharing in project ${PROJECT_ID}?`
const REFUSAL = `This would set iMessage profile sharing in project ${PROJECT_ID}. Confirm it with --yes.`

const set = (automatic: boolean): FakeRoute => ({
  body: { automatic },
  method: 'PUT',
  path: PROFILE_SHARING
})

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('project platform imessage profile-sharing set', () => {
  test('at a terminal, asks before it writes, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([set(true)])
    const questions: string[] = []
    try {
      const declined = await api.run(
        [...SET, '--automatic'],
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )

      expect(questions).toEqual([QUESTION])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test.each([
    ['--automatic', true],
    ['--no-automatic', false]
  ])(
    'at a terminal, %s sends automatic: %s once the answer is yes',
    async (flag, automatic) => {
      const api = await startFakeApi([set(automatic)])
      try {
        const answered = await api.run(
          [...SET, flag],
          undefined,
          async () => await Promise.resolve(true)
        )

        expect(answered.exitCodes).toEqual([])
        expect(answered.stdout).toContain(`Automatic  ${String(automatic)}`)
        expect(api.requests).toEqual([
          { body: { automatic }, method: 'PUT', path: PROFILE_SHARING }
        ])
      } finally {
        await api.close()
      }
    }
  )

  test('--yes confirms it without a question, and --json prints the response', async () => {
    const api = await startFakeApi([set(false)])
    try {
      const result = await api.run([
        ...SET,
        '--no-automatic',
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual({ automatic: false })
      expect(api.requests).toEqual([
        { body: { automatic: false }, method: 'PUT', path: PROFILE_SHARING }
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([set(true)])
    try {
      const text = await api.run([...SET, '--automatic'])
      const json = await api.run([...SET, '--automatic', '--json'])

      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(`Error: ${REFUSAL} (CONFIRMATION_REQUIRED)`)
      expect(text.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} project platform imessage profile-sharing set --automatic --project ${PROJECT_ID} --yes`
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

  test('without --automatic or --no-automatic, names them and sends nothing', async () => {
    const api = await startFakeApi([set(true)])
    try {
      const result = await api.run([...SET, '--yes', '--json'])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: '--automatic is required, or give the whole body with --input.'
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })
})
