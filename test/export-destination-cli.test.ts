import { describe, expect, test } from 'vitest'
import { CLI_NAME } from '../src/meta.ts'
import {
  type GeneratedIntent,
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

// The project telemetry export-destination commands are generated from the
// API contract. A destination's headers carry the credentials its endpoint
// takes, so create and edit read them only from a file or standard input,
// never from a flag's value, and never print them (clig.dev: "Do not read
// secrets directly from flags"). Edit reads the destination just before it
// writes and sends its entity tag in If-Match. Edit, delete and test ask
// first, and test exits 1 when the destination doesn't confirm the span.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const DESTINATION_ID = 'pho_oed_00000000000000000000000001'
const COLLECTION = `/v1/projects/${PROJECT_ID}/developer/otel/export-destinations`
const DESTINATION = `${COLLECTION}/${DESTINATION_ID}`
const ENDPOINT = 'https://otlp.example.com'
const SECRET = 'export-header-secret-7f3a9c'
const SHORT_SECRET = 'k3y'
const HEADERS = { authorization: SHORT_SECRET, 'x-api-key': SECRET }
const ETAG = '"pIwnRYfTl2K7sYk7v9Gb1ehGnLgkQJecmHKBXSQ4Rps"'
const COMMAND = ['project', 'telemetry', 'export-destination']

const destination = {
  contentMode: 'metadata_only',
  createdAt: '2026-08-24T01:02:03.004Z',
  enabled: true,
  endpoint: ENDPOINT,
  etag: ETAG,
  headerNames: ['authorization', 'x-api-key'],
  health: {
    disabledAt: null,
    disabledReason: null,
    failedBatches: 0,
    failingSince: null,
    lastStatus: null,
    lastSuccessAt: null,
    status: 'active'
  },
  id: DESTINATION_ID,
  name: 'collector',
  projectId: PROJECT_ID,
  updatedAt: '2026-08-24T01:02:03.004Z'
}

const created: FakeRoute = {
  body: destination,
  method: 'POST',
  path: COLLECTION,
  requestBody: { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' },
  status: 201
}

const createArgs = (headersFile: string) => [
  ...COMMAND,
  'create',
  '--name',
  'collector',
  '--endpoint',
  ENDPOINT,
  '--headers-file',
  headersFile,
  ...PROJECT
]

const read: FakeRoute = { body: destination, method: 'GET', path: DESTINATION }

const edited = (status = 200): FakeRoute => ({
  body:
    status === 200
      ? { ...destination, name: 'collector-eu' }
      : {
          code: 'PRECONDITION_FAILED',
          detail: 'The export destination changed.',
          status,
          title: 'Precondition Failed'
        },
  method: 'PATCH',
  path: DESTINATION,
  requestBody: { name: 'collector-eu' },
  requestHeaders: { 'if-match': ETAG },
  status
})

const editArgs = [...COMMAND, 'edit', DESTINATION_ID, '--name', 'collector-eu']

const tested = (success: boolean): FakeRoute => ({
  body: success
    ? { durationMs: 91, failure: null, statusCode: 200, success }
    : { durationMs: 91, failure: 'rejected', statusCode: 405, success },
  method: 'POST',
  path: `${DESTINATION}/test`
})

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

// A write the journal holds after Photon answered it with a 503, as a
// fresh run that never sent it finds it.
const unavailableRecord = (
  intent: GeneratedIntent,
  operationId: string
): JournalRecord => {
  const at = new Date(TEST_NOW).toISOString()
  return {
    attemptCount: 1,
    createdAt: at,
    expiresAt: new Date(TEST_NOW + 86_400_000).toISOString(),
    failure: {
      code: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      message: 'Photon is unavailable.',
      remediation: ['Retry the operation.'],
      requestId: 'req_golden',
      retryable: true
    },
    intent,
    operationId,
    replayable: true,
    replayPolicy: operationDefinition(intent).replayPolicy,
    requestFingerprint: requestFingerprint(intent),
    status: 'failed',
    updatedAt: at
  } as JournalRecord
}

const REPLAYED_ID = 'op_00000000-0000-4000-8000-000000000002'

// An edit as the journal holds it, with the entity tag it sent. Edit itself
// is never replayed, since its PATCH takes no Idempotency-Key, so these
// records stand for a generated update that is.
const editIntent = (ifMatch?: string) =>
  ({
    apiOperation: 'updateDeveloperOtelExportDestination',
    command: 'project telemetry export-destination edit',
    ...(ifMatch === undefined ? {} : { ifMatch }),
    kind: 'generated',
    projectId: PROJECT_ID,
    replayPolicy: 'natural',
    request: {
      body: { name: 'collector-eu' },
      path: { exportDestinationId: DESTINATION_ID, projectId: PROJECT_ID }
    }
  }) satisfies GeneratedIntent

describe('project telemetry export-destination create', () => {
  test.each([
    ['text', []],
    ['--json', ['--json']],
    ['--debug', ['--debug']]
  ])(
    'sends the headers it reads from a file, and never prints their values (%s)',
    async (_, flags) => {
      const api = await startFakeApi([created], {
        'headers.json': JSON.stringify(HEADERS)
      })
      try {
        const result = await api.run([
          ...createArgs(`${CWD}/headers.json`),
          ...flags
        ])

        expect(result.exitCodes, result.stderr).toEqual([])
        expect(api.requests).toEqual([
          {
            body: { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' },
            method: 'POST',
            path: COLLECTION
          }
        ])
        expect(result.stdout + result.stderr).not.toContain(SECRET)
        expect(result.stdout + result.stderr).not.toContain(
          JSON.stringify(SHORT_SECRET)
        )
      } finally {
        await api.close()
      }
    }
  )

  test('with --debug, shows the request body as redacted', async () => {
    const api = await startFakeApi([created], {
      'headers.json': JSON.stringify(HEADERS)
    })
    try {
      const result = await api.run([
        ...createArgs(`${CWD}/headers.json`),
        '--debug'
      ])

      expect(result.exitCodes).toEqual([])
      expect(result.stderr).toContain('Request body: "[REDACTED]"')
    } finally {
      await api.close()
    }
  })

  test('reads the headers from standard input for -', async () => {
    const api = await startFakeApi([created])
    try {
      const result = await api.run(createArgs('-'), JSON.stringify(HEADERS))

      expect(result.exitCodes).toEqual([])
      expect(api.requests.map(({ body }) => body)).toEqual([
        { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' }
      ])
    } finally {
      await api.close()
    }
  })

  test('takes no headers from a flag value', async () => {
    const api = await startFakeApi([created])
    try {
      const result = await api.run([
        ...COMMAND,
        'create',
        '--name',
        'collector',
        '--endpoint',
        ENDPOINT,
        '--headers',
        JSON.stringify(HEADERS),
        ...PROJECT
      ])

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain('Unknown option: --headers')
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test("when the outcome is unknown, keeps its key in the journal, shows the headers' field name there but never their values, and a replay sends the same request", async () => {
    const key = 'export-destination-create-1'
    const keyed = { ...created, requestHeaders: { 'idempotency-key': key } }
    const api = await startFakeApi(
      [
        {
          ...keyed,
          body: {
            code: 'SERVICE_UNAVAILABLE',
            status: 503,
            title: 'Service Unavailable'
          },
          headers: { 'retry-after': '3600' },
          status: 503
        },
        keyed
      ],
      { 'headers.json': JSON.stringify(HEADERS) }
    )
    try {
      const failed = await api.run([
        ...createArgs(`${CWD}/headers.json`),
        '--idempotency-key',
        key,
        '--json'
      ])
      expect(failed.exitCodes).toEqual([1])
      const { idempotencyKey, operationId, replayable } = errorOf(failed.stdout)
      expect({ idempotencyKey, replayable }).toEqual({
        idempotencyKey: key,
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
          input: { bodyFields: ['endpoint', 'headers', 'name'] },
          kind: 'generated'
        }
      })
      const replayed = await api.run([
        'operation',
        'replay',
        String(operationId),
        '--yes',
        '--json'
      ])
      expect(replayed.exitCodes, replayed.stderr).toEqual([])
      expect(api.requests.map(({ body }) => body)).toEqual([
        { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' },
        { endpoint: ENDPOINT, headers: HEADERS, name: 'collector' }
      ])
      for (const result of [failed, viewed, replayed]) {
        expect(result.stdout + result.stderr).not.toContain(SECRET)
        expect(result.stdout + result.stderr).not.toContain(
          JSON.stringify(SHORT_SECRET)
        )
      }
    } finally {
      await api.close()
    }
  })

  test('a replay in a fresh run, which never read the headers, never prints one Photon echoes in an error', async () => {
    const journaled = 'journaled-header-secret-5d1e8b'
    const body = {
      endpoint: ENDPOINT,
      headers: { 'x-api-key': journaled },
      name: 'collector'
    }
    const intent = {
      apiOperation: 'createDeveloperOtelExportDestination',
      command: 'project telemetry export-destination create',
      kind: 'generated',
      projectId: PROJECT_ID,
      replayPolicy: 'keyed',
      request: { body, path: { projectId: PROJECT_ID } }
    } satisfies GeneratedIntent
    const record = {
      ...unavailableRecord(intent, 'op_00000000-0000-4000-8000-000000000001'),
      idempotencyKey: 'export-destination-create-2'
    }
    const api = await startFakeApi(
      [
        {
          body: {
            code: 'VALIDATION_FAILED',
            detail: `The header value ${journaled} is not allowed.`,
            status: 422,
            title: 'Validation Failed'
          },
          method: 'POST',
          path: COLLECTION,
          requestBody: body,
          status: 422
        }
      ],
      {},
      [record]
    )
    try {
      const replayed = await api.run([
        'operation',
        'replay',
        record.operationId,
        '--yes'
      ])

      expect(replayed.exitCodes).toEqual([1])
      expect(replayed.stderr).toContain('(VALIDATION_FAILED)')
      expect(replayed.stdout + replayed.stderr).not.toContain(journaled)
    } finally {
      await api.close()
    }
  })

  test("fails on a headers file that isn't JSON without quoting it, exits 2, and sends nothing", async () => {
    const api = await startFakeApi([created], {
      'headers.json': `x-api-key: ${SECRET}`
    })
    try {
      const result = await api.run([
        ...createArgs(`${CWD}/headers.json`),
        '--json'
      ])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: "The --headers-file file isn't valid JSON."
      })
      expect(result.stdout + result.stderr).not.toContain(SECRET)
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })
})

describe('project telemetry export-destination edit', () => {
  test('at a terminal, asks first, and sends nothing when the answer is no', async () => {
    const api = await startFakeApi([read, edited()])
    const questions: string[] = []
    try {
      const declined = await api.run(
        [...editArgs, ...PROJECT],
        undefined,
        async (question) => {
          questions.push(question)
          return await Promise.resolve(false)
        }
      )

      expect(questions).toEqual([
        `Update trace export destination ${DESTINATION_ID} in project ${PROJECT_ID}?`
      ])
      expect(declined.exitCodes).toEqual([1])
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([read, edited()])
    try {
      const result = await api.run([...editArgs, ...PROJECT, '--json'])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result.stdout)).toMatchObject({
        code: 'CONFIRMATION_REQUIRED',
        message: `This would update trace export destination ${DESTINATION_ID} in project ${PROJECT_ID}. Confirm it with --yes.`
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('reads the destination just before it writes, and sends the entity tag it read in If-Match', async () => {
    const api = await startFakeApi([read, edited()])
    try {
      const result = await api.run([...editArgs, '--yes', ...PROJECT])

      expect(result.exitCodes, result.stderr).toEqual([])
      expect(result.stdout).toContain('collector-eu')
      expect(api.requests).toEqual([
        { body: undefined, method: 'GET', path: DESTINATION },
        { body: { name: 'collector-eu' }, method: 'PATCH', path: DESTINATION }
      ])
    } finally {
      await api.close()
    }
  })

  test('when the destination changed after the read, exits 1 with the step to see its current settings', async () => {
    const api = await startFakeApi([read, edited(412)])
    try {
      const result = await api.run([...editArgs, '--yes', ...PROJECT])

      expect(result.exitCodes).toEqual([1])
      expect(result.stderr).toContain('(PRECONDITION_FAILED)')
      expect(result.stderr).toContain(
        `It changed after the CLI read it. See its current settings, then edit it again: ${CLI_NAME} project telemetry export-destination view ${DESTINATION_ID} --project ${PROJECT_ID}`
      )
    } finally {
      await api.close()
    }
  })

  test('a replay of an update sends the entity tag its first run sent, and reads nothing again', async () => {
    const changed: FakeRoute = {
      ...read,
      body: { ...destination, etag: '"changed-since-the-first-read"' }
    }
    const record = unavailableRecord(editIntent(ETAG), REPLAYED_ID)
    const api = await startFakeApi([changed, edited()], {}, [record])
    try {
      const replayed = await api.run([
        'operation',
        'replay',
        REPLAYED_ID,
        '--yes',
        '--json'
      ])

      expect(replayed.exitCodes, replayed.stderr).toEqual([])
      expect(api.requests).toEqual([
        { body: { name: 'collector-eu' }, method: 'PATCH', path: DESTINATION }
      ])
    } finally {
      await api.close()
    }
  })

  test('a replay of an update whose journal record has no entity tag sends nothing', async () => {
    const record = unavailableRecord(editIntent(), REPLAYED_ID)
    const api = await startFakeApi([read, edited()], {}, [record])
    try {
      const replayed = await api.run([
        'operation',
        'replay',
        REPLAYED_ID,
        '--yes',
        '--json'
      ])

      expect(replayed.exitCodes).toEqual([1])
      expect(errorOf(replayed.stdout)).toMatchObject({
        code: 'OPERATION_NOT_REPLAYABLE',
        message:
          'The journal has no entity tag for this update, so a replay could overwrite a later change.'
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test.each([
    [
      'the destination is gone',
      {
        body: {
          code: 'EXPORT_DESTINATION_NOT_FOUND',
          status: 404,
          title: 'Not Found'
        },
        status: 404
      },
      'EXPORT_DESTINATION_NOT_FOUND'
    ],
    [
      'the read has no entity tag',
      { body: { ...destination, etag: undefined } },
      'API_PROTOCOL_ERROR'
    ]
  ])(
    'when the read fails because %s, exits 1, sends no update, and keeps no journal record',
    async (_, answer, code) => {
      const api = await startFakeApi([{ ...read, ...answer }, edited()])
      try {
        const result = await api.run([
          ...editArgs,
          '--yes',
          ...PROJECT,
          '--json'
        ])

        expect(result.exitCodes).toEqual([1])
        expect(errorOf(result.stdout)).toMatchObject({ code })
        expect(api.requests.map(({ method }) => method)).toEqual(['GET'])
        expect(
          JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
        ).toEqual({ operations: [] })
      } finally {
        await api.close()
      }
    }
  )

  test('replaces the headers from a file, and {} from standard input removes them all', async () => {
    const api = await startFakeApi(
      [
        { ...read },
        { ...edited(), requestBody: { headers: HEADERS } },
        { ...read },
        { ...edited(), requestBody: { headers: {} } }
      ],
      { 'headers.json': JSON.stringify(HEADERS) }
    )
    try {
      const replaced = await api.run([
        ...COMMAND,
        'edit',
        DESTINATION_ID,
        '--headers-file',
        `${CWD}/headers.json`,
        '--yes',
        ...PROJECT
      ])
      const cleared = await api.run(
        [
          ...COMMAND,
          'edit',
          DESTINATION_ID,
          '--headers-file',
          '-',
          '--yes',
          ...PROJECT
        ],
        '{}'
      )

      expect(replaced.exitCodes, replaced.stderr).toEqual([])
      expect(cleared.exitCodes, cleared.stderr).toEqual([])
      expect(replaced.stdout + replaced.stderr).not.toContain(SECRET)
      expect(
        api.requests
          .filter(({ method }) => method === 'PATCH')
          .map(({ body }) => body)
      ).toEqual([{ headers: HEADERS }, { headers: {} }])
    } finally {
      await api.close()
    }
  })
})

describe('project telemetry export-destination test', () => {
  const args = [...COMMAND, 'test', DESTINATION_ID, ...PROJECT]

  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, and sends nothing', async () => {
    const api = await startFakeApi([tested(true)])
    try {
      const result = await api.run(args)

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain(
        `Error: This would test trace export destination ${DESTINATION_ID} in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })

  test('prints the result, and exits 0 when the destination confirmed the span', async () => {
    const api = await startFakeApi([tested(true)])
    try {
      const result = await api.run([...args, '--yes', '--json'])

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual({
        durationMs: 91,
        failure: null,
        statusCode: 200,
        success: true
      })
    } finally {
      await api.close()
    }
  })

  test("prints the result, exits 1 when the destination didn't confirm the span, and keeps no journal record", async () => {
    const api = await startFakeApi([tested(false), tested(false)])
    try {
      const text = await api.run([...args, '--yes'])
      const json = await api.run([...args, '--yes', '--json'])

      expect(text.exitCodes).toEqual([1])
      expect(text.stdout).toBe(
        [
          'Test trace export destination',
          'Duration ms  91',
          'Failure      rejected',
          'Status code  405',
          'Success      false',
          ''
        ].join('\n')
      )
      expect(json.exitCodes).toEqual([1])
      expect(JSON.parse(json.stdout)).toEqual({
        durationMs: 91,
        failure: 'rejected',
        statusCode: 405,
        success: false
      })
      expect(
        JSON.parse((await api.run(['operation', 'list', '--json'])).stdout)
      ).toEqual({ operations: [] })
    } finally {
      await api.close()
    }
  })
})

describe('project telemetry export-destination delete', () => {
  test('without a terminal or --yes, fails with CONFIRMATION_REQUIRED naming --yes, and sends nothing', async () => {
    const api = await startFakeApi([
      { method: 'DELETE', path: DESTINATION, status: 204 }
    ])
    try {
      const result = await api.run([
        ...COMMAND,
        'delete',
        DESTINATION_ID,
        ...PROJECT
      ])

      expect(result.exitCodes).toEqual([2])
      expect(result.stderr).toContain(
        `Error: This would delete trace export destination ${DESTINATION_ID} in project ${PROJECT_ID}. Confirm it with --yes. (CONFIRMATION_REQUIRED)`
      )
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })
})
