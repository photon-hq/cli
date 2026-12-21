import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import type { GetResourceOutput } from '#sdk-operations'
import { CLI_NAME } from '../src/meta.ts'
import {
  type OperationIntent,
  operationDefinition,
  requestFingerprint
} from '../src/operation/types.ts'
import {
  CWD,
  type FakeRoute,
  type JournalRecord,
  startFakeApi
} from './golden/support.ts'
import { TEST_NOW } from './project-test-support.ts'

// What a dedicated WhatsApp line shows people. profile view, profile set,
// picture view and picture remove are generated from the API contract;
// picture set is hand-written, as the avatar uploads are: it checks the file,
// creates the upload, sends the file to it and commits it. The contract marks
// the three writes destructive and open-world, so each asks first, naming the
// line by its phone number, and --yes confirms it. Each checks its values
// against the contract before it asks or sends anything.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const LINE_ID = 'pho_res_01h455vb4pex5vsknk084sn02q'
const UPLOAD_ID = 'pho_upl_01h455vb4pex5vsknk084sn02q'
const PHONE_NUMBER = '+14155550100'
const PLATFORMS = `/v1/projects/${PROJECT_ID}/platforms`
const PROFILE = `${PLATFORMS}/whatsapp/lines/${LINE_ID}/profile`
const PICTURE = `${PROFILE}/profile-picture`
const LOOKUP = `${PLATFORMS}/resources/${LINE_ID}`
const PROJECT = ['--project', PROJECT_ID]
const PROFILE_COMMAND = ['project', 'platform', 'whatsapp', 'line', 'profile']
const SET = [...PROFILE_COMMAND, 'set', LINE_ID, ...PROJECT]
const PICTURE_SET = [...PROFILE_COMMAND, 'picture', 'set', LINE_ID]
const PICTURE_REMOVE = [
  ...PROFILE_COMMAND,
  'picture',
  'remove',
  LINE_ID,
  ...PROJECT
]
const LINE = `${PHONE_NUMBER} (${LINE_ID})`
const CONSEQUENCE =
  'The line takes at most one profile change an hour, and three in 24 hours.'
const PICTURE_URL = 'https://images.example.test/lines/acme-support.png'
const createdAt = '2026-07-31T18:00:00.000Z'

// The first bytes of a PNG file, which are what the CLI checks before it
// uploads one.
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])
const FIVE_MIB = 5 * 1024 * 1024

const line = {
  abilities: ['whatsapp', 'pstn_voice'],
  createdAt,
  detail: { phoneNumber: PHONE_NUMBER },
  id: LINE_ID,
  projectId: PROJECT_ID,
  state: 'active',
  type: 'cosmos_line',
  updatedAt: createdAt
} satisfies GetResourceOutput

const lookup: FakeRoute = { body: line, method: 'GET', path: LOOKUP }

type ProfileBody =
  | { readonly mode: 'none' | 'project' }
  | { readonly mode: 'custom'; readonly name: string }

const profile = (body: ProfileBody): FakeRoute => ({
  body: {
    ...body,
    resolvedProfile: {
      name: body.mode === 'custom' ? body.name : PHONE_NUMBER,
      pictureUrl: null
    }
  },
  method: 'PUT',
  path: PROFILE,
  requestBody: body
})

const pictureRoutes: readonly FakeRoute[] = [
  {
    body: {
      expiresAt: createdAt,
      formFields: { key: `pictures/${UPLOAD_ID}` },
      uploadId: UPLOAD_ID,
      uploadUrl: 'https://storage.golden.test/picture-uploads'
    },
    method: 'POST',
    path: `${PICTURE}/uploads`,
    requestBody: { contentType: 'image/png' },
    status: 201
  },
  { method: 'POST', path: '/picture-uploads', status: 204 },
  {
    body: { url: PICTURE_URL },
    method: 'PUT',
    path: PICTURE,
    requestBody: { uploadId: UPLOAD_ID }
  }
]

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

const answering =
  (answer: boolean, questions: string[]) =>
  async (question: string): Promise<boolean> => {
    questions.push(question)
    return await Promise.resolve(answer)
  }

const NAME_TOO_LONG = 'x'.repeat(26)
// 25 characters, each two UTF-16 code units: WhatsApp counts characters, as
// the contract's maxLength does.
const SATELLITES = '🛰'.repeat(25)
const SHAPES =
  'Give --mode project; or --mode none; or --name (optionally --mode custom). Or give the whole body with --input.'

describe('project platform whatsapp line profile set', () => {
  test.each([
    [['--mode', 'project'], { mode: 'project' }],
    [['--mode', 'none'], { mode: 'none' }],
    [
      ['--mode', 'custom', '--name', 'Acme Support'],
      { mode: 'custom', name: 'Acme Support' }
    ],
    [['--name', SATELLITES], { mode: 'custom', name: SATELLITES }],
    // Photon trims the name before it counts it.
    [
      ['--name', ` ${'x'.repeat(25)} `],
      { mode: 'custom', name: ` ${'x'.repeat(25)} ` }
    ]
  ] satisfies [string[], ProfileBody][])(
    '%j sends %j with --yes',
    async (flags, body) => {
      const api = await startFakeApi([profile(body)])
      try {
        const result = await api.run([...SET, ...flags, '--yes', '--json'])

        expect(result.exitCodes).toEqual([])
        expect(api.requests).toEqual([{ body, method: 'PUT', path: PROFILE }])
      } finally {
        await api.close()
      }
    }
  )

  test('at a terminal, names the line by its phone number, asks, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([lookup, profile({ mode: 'project' })])
    const questions: string[] = []
    try {
      const declined = await api.run(
        [...SET, '--mode', 'project'],
        undefined,
        answering(false, questions)
      )

      expect(questions).toEqual([
        `Set WhatsApp line profile ${LINE} in project ${PROJECT_ID}? ${CONSEQUENCE}`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([lookup, profile({ mode: 'none' })])
    try {
      const result = await api.run([...SET, '--mode', 'none'])

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain(
        `Error: This would set WhatsApp line profile ${LINE} in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(result.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} project platform whatsapp line profile set ${LINE_ID} --mode none --project ${PROJECT_ID} --yes`
      )
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test.each([
    [
      'a --mode the contract does not have',
      ['--mode', 'neutral'],
      undefined,
      {
        issues: [
          {
            message:
              'Invalid value for \'--mode\': expected one of "project", "none", "custom"'
          }
        ]
      }
    ],
    [
      'a --name longer than 25 characters',
      ['--name', NAME_TOO_LONG],
      undefined,
      { detail: '--name cannot exceed 25 characters.' }
    ],
    [
      'an empty --name',
      ['--name', ''],
      undefined,
      { detail: '--name cannot be empty.' }
    ],
    [
      'a --name with --mode none',
      ['--mode', 'none', '--name', 'Acme Support'],
      undefined,
      { detail: SHAPES }
    ],
    ['no flags', [], undefined, { detail: SHAPES }],
    [
      'an --input name longer than 25 characters',
      ['--input', '-'],
      JSON.stringify({ mode: 'custom', name: NAME_TOO_LONG }),
      { detail: "The --input body's name cannot exceed 25 characters." }
    ]
  ])(
    '%s, fails with a usage error naming it before it asks or sends anything',
    async (_case, flags, stdin, expected) => {
      const api = await startFakeApi([lookup, profile({ mode: 'project' })])
      const questions: string[] = []
      try {
        const asked = await api.run(
          [...SET, ...flags],
          stdin,
          answering(true, questions)
        )
        const json = await api.run([...SET, ...flags, '--yes', '--json'], stdin)

        expect(asked.exitCodes).toEqual([2])
        expect(questions).toEqual([])
        expect(json.exitCodes).toEqual([2])
        expect(errorOf(json.stdout)).toMatchObject({
          code: 'ARGUMENT_VALIDATION',
          ...expected
        })
        expect(api.requests).toEqual([])
      } finally {
        await api.close()
      }
    }
  )
})

describe('project platform whatsapp line profile picture set', () => {
  test('at a terminal, names the line by its phone number and the file, asks, and uploads nothing when the answer is no', async () => {
    const api = await startFakeApi([lookup, ...pictureRoutes], {
      'logo.png': PNG
    })
    const questions: string[] = []
    try {
      const declined = await api.run(
        [...PICTURE_SET, `${CWD}/logo.png`, ...PROJECT],
        undefined,
        answering(false, questions)
      )

      expect(questions).toEqual([
        `Set the profile picture of WhatsApp line ${LINE} to ${CWD}/logo.png in project ${PROJECT_ID}? ${CONSEQUENCE}`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(declined.stderr).toContain('Cancelled.')
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test('at a terminal, once the answer is yes, creates the upload, sends the file and commits it', async () => {
    const api = await startFakeApi([lookup, ...pictureRoutes], {
      'logo.png': PNG
    })
    try {
      const answered = await api.run(
        [...PICTURE_SET, `${CWD}/logo.png`, ...PROJECT],
        undefined,
        async () => await Promise.resolve(true)
      )

      expect(answered.exitCodes).toEqual([])
      expect(answered.stdout).toContain("Set the line's profile picture.")
      expect(answered.stdout).toContain(PICTURE_URL)
      expect(
        api.requests.map(({ method, path }) => `${method} ${path}`)
      ).toEqual([
        `GET ${LOOKUP}`,
        `POST ${PICTURE}/uploads`,
        'POST /picture-uploads',
        `PUT ${PICTURE}`
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and uploads nothing', async () => {
    const api = await startFakeApi([lookup, ...pictureRoutes], {
      'logo.png': PNG
    })
    try {
      const result = await api.run([
        ...PICTURE_SET,
        `${CWD}/logo.png`,
        ...PROJECT
      ])

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain(
        `Error: This would set the profile picture of WhatsApp line ${LINE} to ${CWD}/logo.png in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(result.stderr).toContain(`Detail: ${CONSEQUENCE}`)
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test.each([
    [
      'a file that is not a JPEG, PNG or WebP image',
      'notes.txt',
      'Picture must be a JPEG, PNG, or WebP image.'
    ],
    ['a file over 5 MiB', 'large.png', 'Picture file cannot exceed 5 MiB.'],
    ['a directory', 'pictures', 'Picture path must reference a regular file.'],
    [
      'a file that does not exist',
      'missing.png',
      'Could not read the picture file.'
    ]
  ])(
    'fails on %s with PICTURE_FILE_INVALID, exit 2, before it asks or sends anything',
    async (_case, name, message) => {
      const large = new Uint8Array(FIVE_MIB + 1)
      large.set(PNG)
      const api = await startFakeApi([lookup, ...pictureRoutes], {
        'large.png': large,
        'notes.txt': 'not a picture\n',
        'pictures/.keep': ''
      })
      const questions: string[] = []
      try {
        const asked = await api.run(
          [...PICTURE_SET, `${CWD}/${name}`, ...PROJECT],
          undefined,
          answering(true, questions)
        )
        const json = await api.run([
          ...PICTURE_SET,
          `${CWD}/${name}`,
          ...PROJECT,
          '--yes',
          '--json'
        ])

        expect(asked.exitCodes).toEqual([2])
        expect(questions).toEqual([])
        expect(json.exitCodes).toEqual([2])
        expect(errorOf(json.stdout)).toMatchObject({
          code: 'PICTURE_FILE_INVALID',
          message
        })
        expect(api.requests).toEqual([])
      } finally {
        await api.close()
      }
    }
  )

  test('fails on a line ID that is not a resource ID with a usage error, before it reads the file or sends anything', async () => {
    const api = await startFakeApi([lookup, ...pictureRoutes], {
      'logo.png': PNG
    })
    try {
      const result = await api.run([
        ...PROFILE_COMMAND,
        'picture',
        'set',
        PROJECT_ID,
        `${CWD}/logo.png`,
        ...PROJECT,
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION'
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test("a line that isn't in custom mode gets Photon's 409 code, exit 1, at the commit", async () => {
    const api = await startFakeApi(
      [
        ...pictureRoutes.slice(0, 2),
        {
          body: {
            code: 'WHATSAPP_LINE_PROFILE_NOT_CUSTOM',
            detail: "The line's profile is not in custom mode",
            status: 409,
            title: 'WhatsApp Line Profile Not Custom',
            type: 'https://photon.codes/docs/problems/whatsapp-line-profile-not-custom'
          },
          method: 'PUT',
          path: PICTURE,
          status: 409
        }
      ],
      { 'logo.png': PNG }
    )
    try {
      const result = await api.run([
        ...PICTURE_SET,
        `${CWD}/logo.png`,
        ...PROJECT,
        '--yes',
        '--json'
      ])

      expect(result.exitCodes).toEqual([1])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'WHATSAPP_LINE_PROFILE_NOT_CUSTOM',
        message: "The line's profile is not in custom mode",
        next: [
          {
            description: 'Give the line its own name first',
            run: `${CLI_NAME} project platform whatsapp line profile set ${LINE_ID} --name <name> --project ${PROJECT_ID}`
          }
        ]
      })
      expect(
        api.requests.map(({ method, path }) => `${method} ${path}`)
      ).toEqual([
        `POST ${PICTURE}/uploads`,
        'POST /picture-uploads',
        `PUT ${PICTURE}`
      ])
    } finally {
      await api.close()
    }
  })
})

describe('project platform whatsapp line profile picture remove', () => {
  test('at a terminal, names the line by its phone number, asks, and removes nothing when the answer is no', async () => {
    const api = await startFakeApi([
      lookup,
      { method: 'DELETE', path: PICTURE, status: 204 }
    ])
    const questions: string[] = []
    try {
      const declined = await api.run(
        PICTURE_REMOVE,
        undefined,
        answering(false, questions)
      )

      expect(questions).toEqual([
        `Remove WhatsApp line profile picture ${LINE} in project ${PROJECT_ID}? ${CONSEQUENCE}`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and removes nothing', async () => {
    const api = await startFakeApi([
      lookup,
      { method: 'DELETE', path: PICTURE, status: 204 }
    ])
    try {
      const result = await api.run(PICTURE_REMOVE)

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain(
        `Error: This would remove WhatsApp line profile picture ${LINE} in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(result.stderr).toContain(
        `Next: Run it again with --yes: ${CLI_NAME} project platform whatsapp line profile picture remove ${LINE_ID} --project ${PROJECT_ID} --yes`
      )
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })
})

describe('operation replay of a picture set', () => {
  const OPERATION_ID = 'op_00000000-0000-4000-8000-000000000001'
  const intent: OperationIntent = {
    contentType: 'image/png',
    fileDigest: createHash('sha256').update(PNG).digest('hex'),
    fileName: 'logo.png',
    kind: 'whatsapp-line-profile-picture.set',
    phase: 'commit',
    projectId: PROJECT_ID,
    resourceId: LINE_ID,
    uploadId: UPLOAD_ID
  }
  // A commit whose answer was lost, as the journal keeps it.
  const record = {
    attemptCount: 1,
    createdAt: new Date(TEST_NOW).toISOString(),
    expiresAt: new Date(TEST_NOW + 24 * 60 * 60 * 1000).toISOString(),
    failure: {
      code: 'API_CONNECTION_ERROR',
      message: 'Photon could not be reached.',
      remediation: ['Retry the operation.'],
      retryable: true
    },
    intent,
    operationId: OPERATION_ID,
    replayable: true,
    replayPolicy: operationDefinition(intent).replayPolicy,
    requestFingerprint: requestFingerprint(intent),
    status: 'outcome-unknown',
    updatedAt: new Date(TEST_NOW).toISOString()
  } as JournalRecord
  const commit = pictureRoutes[2] as FakeRoute

  test("at a terminal, names the line by its phone number and the line's limit, and commits nothing when the answer is no", async () => {
    const api = await startFakeApi([lookup, commit], {}, [record])
    const questions: string[] = []
    try {
      const declined = await api.run(
        ['operation', 'replay', OPERATION_ID],
        undefined,
        answering(false, questions)
      )

      expect(questions).toEqual([
        `Replay project platform whatsapp line profile picture set for line ${LINE}? ${CONSEQUENCE}`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: LOOKUP }
      ])
    } finally {
      await api.close()
    }
  })

  test('with --yes commits the recorded upload without sending the file again', async () => {
    const api = await startFakeApi([lookup, commit], {}, [record])
    try {
      const replayed = await api.run([
        'operation',
        'replay',
        OPERATION_ID,
        '--yes',
        '--json'
      ])

      expect(replayed.exitCodes).toEqual([])
      expect(JSON.parse(replayed.stdout)).toEqual({
        operation: {
          kind: 'whatsapp-line-profile-picture.set',
          operationId: OPERATION_ID,
          status: 'resolved'
        },
        result: { url: PICTURE_URL }
      })
      expect(api.requests).toEqual([
        { body: { uploadId: UPLOAD_ID }, method: 'PUT', path: PICTURE }
      ])
    } finally {
      await api.close()
    }
  })
})
