import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import { type FakeRoute, startFakeApi } from './golden/support.ts'

// project platform imessage fallback-message set is generated from the API
// contract, which marks its PUT destructive. It replaces what every dedicated
// line of the project replies over SMS to the people who text it, and Photon
// keeps no copy of the message it replaces, so the name table marks it
// confirm: it asks before it writes, and --yes confirms it. It checks its
// flags and --input against the contract's schema before it asks or sends
// anything; the rules the schema doesn't hold, such as the message's length,
// are Photon's, which answers 422 VALIDATION_FAILED.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const FALLBACK_MESSAGE = `/v1/projects/${PROJECT_ID}/platforms/imessage/fallback-message`
const SET = [
  'project',
  'platform',
  'imessage',
  'fallback-message',
  'set',
  '--project',
  PROJECT_ID
]
const VIEW = [
  'project',
  'platform',
  'imessage',
  'fallback-message',
  'view',
  '--project',
  PROJECT_ID
]
const MESSAGE =
  "Thanks for your message. We're moving this number and will reply soon."
const UPDATED_AT = '2026-12-20T02:00:00.000Z'
const QUESTION = `Set iMessage fallback message in project ${PROJECT_ID}? Every dedicated line in the project uses it.`
const REFUSAL = `This would set iMessage fallback message in project ${PROJECT_ID}. Confirm it with --yes.`

const setting = (enabled: boolean, message: string | null) => ({
  enabled,
  message,
  updatedAt: UPDATED_AT
})

const put = (enabled: boolean, message: string | null): FakeRoute => ({
  body: setting(enabled, message),
  method: 'PUT',
  path: FALLBACK_MESSAGE
})

const ENABLED_FALSE = /^Enabled\s+false$/m
const ENABLED_TRUE = /^Enabled\s+true$/m

const NOT_AVAILABLE: FakeRoute['body'] = {
  code: 'IMESSAGE_FALLBACK_MESSAGE_NOT_AVAILABLE',
  detail: 'The iMessage fallback message is not available for this project',
  status: 403,
  title: 'iMessage Fallback Message Not Available',
  type: 'https://photon.codes/docs/problems/imessage-fallback-message-not-available'
}

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('project platform imessage fallback-message view', () => {
  test('reads the setting with GET and prints it', async () => {
    const read: FakeRoute = {
      body: setting(false, MESSAGE),
      method: 'GET',
      path: FALLBACK_MESSAGE
    }
    const api = await startFakeApi([read, { ...read }])
    try {
      const text = await api.run(VIEW)
      const json = await api.run([...VIEW, '--json'])

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toMatch(ENABLED_FALSE)
      expect(text.stdout).toContain(MESSAGE)
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual(setting(false, MESSAGE))
      expect(api.requests).toEqual([
        { method: 'GET', path: FALLBACK_MESSAGE },
        { method: 'GET', path: FALLBACK_MESSAGE }
      ])
    } finally {
      await api.close()
    }
  })

  test("an organization Photon doesn't offer the setting to gets Photon's 403 code, exit 1", async () => {
    const api = await startFakeApi([
      {
        body: NOT_AVAILABLE,
        method: 'GET',
        path: FALLBACK_MESSAGE,
        status: 403
      }
    ])
    try {
      const result = await api.run([...VIEW, '--json'])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'IMESSAGE_FALLBACK_MESSAGE_NOT_AVAILABLE',
        message:
          'The iMessage fallback message is not available for this project'
      })
      expect(api.requests).toEqual([{ method: 'GET', path: FALLBACK_MESSAGE }])
    } finally {
      await api.close()
    }
  })
})

describe('project platform imessage fallback-message set', () => {
  test('at a terminal, asks before it writes, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([put(false, MESSAGE)])
    const questions: string[] = []
    try {
      const declined = await api.run(
        [...SET, '--no-enabled', '--message', MESSAGE],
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
    [['--enabled', '--message', MESSAGE], { enabled: true, message: MESSAGE }],
    [
      ['--no-enabled', '--message', MESSAGE],
      { enabled: false, message: MESSAGE }
    ],
    [['--no-enabled', '--clear-message'], { enabled: false, message: null }]
  ])(
    'at a terminal, %j sends %j as the body once the answer is yes',
    async (flags, body) => {
      const api = await startFakeApi([put(body.enabled, body.message)])
      try {
        const answered = await api.run(
          [...SET, ...flags],
          undefined,
          async () => await Promise.resolve(true)
        )

        expect(answered.exitCodes).toEqual([])
        expect(answered.stdout).toMatch(
          body.enabled ? ENABLED_TRUE : ENABLED_FALSE
        )
        expect(api.requests).toEqual([
          { body, method: 'PUT', path: FALLBACK_MESSAGE }
        ])
      } finally {
        await api.close()
      }
    }
  )

  test('--yes confirms it without a question, and --json prints the response', async () => {
    const api = await startFakeApi([put(false, MESSAGE)])
    try {
      const result = await api.run([
        ...SET,
        '--no-enabled',
        '--message',
        MESSAGE,
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(setting(false, MESSAGE))
      expect(api.requests).toEqual([
        {
          body: { enabled: false, message: MESSAGE },
          method: 'PUT',
          path: FALLBACK_MESSAGE
        }
      ])
    } finally {
      await api.close()
    }
  })

  test('--input gives the whole body', async () => {
    const api = await startFakeApi([put(false, null)])
    try {
      const result = await api.run(
        [...SET, '--input', '-', '--yes', '--json'],
        JSON.stringify({ enabled: false, message: null })
      )

      expect(result.exitCodes).toEqual([])
      expect(api.requests).toEqual([
        {
          body: { enabled: false, message: null },
          method: 'PUT',
          path: FALLBACK_MESSAGE
        }
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([put(false, MESSAGE)])
    try {
      const flags = ['--no-enabled', '--message', 'Moving numbers']
      const text = await api.run([...SET, ...flags])
      const json = await api.run([...SET, ...flags, '--json'])

      expect(text.exitCodes).toEqual([2])
      expect(text.stderr).toContain(`Error: ${REFUSAL} (CONFIRMATION_REQUIRED)`)
      expect(text.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} project platform imessage fallback-message set --no-enabled --message 'Moving numbers' --project ${PROJECT_ID} --yes`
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

  test("an organization Photon doesn't offer the setting to gets Photon's 403 code, exit 1", async () => {
    const api = await startFakeApi([
      {
        body: NOT_AVAILABLE,
        method: 'PUT',
        path: FALLBACK_MESSAGE,
        status: 403
      }
    ])
    try {
      const result = await api.run([
        ...SET,
        '--no-enabled',
        '--clear-message',
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'IMESSAGE_FALLBACK_MESSAGE_NOT_AVAILABLE'
      })
    } finally {
      await api.close()
    }
  })

  test("a message the schema allows but Photon refuses, such as an empty one, gets Photon's 422", async () => {
    const api = await startFakeApi([
      {
        body: {
          code: 'VALIDATION_FAILED',
          detail: 'message must be 1 to 320 characters after trimming',
          status: 422,
          title: 'Request Validation Failed',
          type: 'https://photon.codes/docs/problems/validation-failed'
        },
        method: 'PUT',
        path: FALLBACK_MESSAGE,
        status: 422
      }
    ])
    try {
      const result = await api.run([
        ...SET,
        '--no-enabled',
        '--message',
        '',
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'VALIDATION_FAILED'
      })
      expect(api.requests).toEqual([
        {
          body: { enabled: false, message: '' },
          method: 'PUT',
          path: FALLBACK_MESSAGE
        }
      ])
    } finally {
      await api.close()
    }
  })

  test.each([
    [
      'without --enabled or --no-enabled',
      ['--message', MESSAGE],
      undefined,
      '--enabled is required, or give the whole body with --input.'
    ],
    [
      'without --message or --clear-message',
      ['--enabled'],
      undefined,
      '--message is required, or give the whole body with --input.'
    ],
    [
      'with both --message and --clear-message',
      ['--no-enabled', '--message', MESSAGE, '--clear-message'],
      undefined,
      { issues: [{ message: "'--message' conflicts with '--clear-message'" }] }
    ],
    [
      'with an --input enabled that is not a boolean',
      ['--input', '-'],
      JSON.stringify({ enabled: 'yes', message: MESSAGE }),
      "The --input body's enabled must be true or false."
    ],
    [
      'with an --input message that is not a string or null',
      ['--input', '-'],
      JSON.stringify({ enabled: false, message: 320 }),
      "The --input body's message must be a string or null."
    ],
    [
      'with an --input body that has no message',
      ['--input', '-'],
      JSON.stringify({ enabled: false }),
      'The --input body has no message, which is required.'
    ]
  ])(
    '%s, fails with a usage error naming it before it asks or sends anything',
    async (_case, flags, stdin, expected) => {
      const api = await startFakeApi([put(false, MESSAGE)])
      const questions: string[] = []
      try {
        const asked = await api.run(
          [...SET, ...flags],
          stdin,
          async (question) => {
            questions.push(question)
            return await Promise.resolve(true)
          }
        )
        const json = await api.run([...SET, ...flags, '--yes', '--json'], stdin)

        expect(asked.exitCodes).toEqual([2])
        expect(questions).toEqual([])
        expect(json.exitCodes).toEqual([2])
        expect(errorOf(json.stdout)).toMatchObject({
          code: 'ARGUMENT_VALIDATION',
          ...(typeof expected === 'string' ? { detail: expected } : expected)
        })
        expect(api.requests).toEqual([])
      } finally {
        await api.close()
      }
    }
  )
})
