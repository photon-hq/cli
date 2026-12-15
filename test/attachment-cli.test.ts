import { createHash } from 'node:crypto'
import {
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import {
  createServer,
  type IncomingHttpHeaders,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import type { UploadAttachmentOutput } from '#sdk-operations'
import type { WritableOutput } from '../src/core/output.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  createAuthenticatedConfig,
  instantPollClock,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, link: vi.fn(actual.link), open: vi.fn(actual.open) }
})

const failure = (code: string): Error =>
  Object.assign(new Error(code), { code })

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const ATTACHMENT_ID = 'pho_att_00000000000000000000000001'
const UPLOAD_PATH = `/v1/projects/${PROJECT_ID}/attachments`
const CONTENT_PATH = `${UPLOAD_PATH}/${ATTACHMENT_ID}/content`
// Bytes that aren't UTF-8, so a download that decodes them as text fails.
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a])
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7e]{1,255}$/u

interface CapturedRequest {
  body: Buffer
  headers: IncomingHttpHeaders
  method: string
  path: string
}

interface Answer {
  /** Runs before the answer is sent, as another process would meanwhile. */
  before?: () => Promise<void>
  body?: Buffer | object
  headers?: Record<string, string>
  status: number
}

const attachment = {
  contentType: 'text/plain',
  createdAt: '2026-07-31T18:00:00.000Z',
  filename: 'notes.txt',
  id: ATTACHMENT_ID,
  projectId: PROJECT_ID,
  sizeBytes: 5,
  updatedAt: '2026-07-31T18:00:00.000Z'
} satisfies Declared<UploadAttachmentOutput>

const created: Answer = {
  body: attachment,
  headers: { location: `${UPLOAD_PATH}/${ATTACHMENT_ID}` },
  status: 201
}

const problem = (
  status: number,
  code: string,
  headers: Record<string, string> = {}
): Answer => ({
  body: { code, detail: `Photon answered ${code}.`, status, title: code },
  headers: { 'content-type': 'application/problem+json', ...headers },
  status
})

const notReady = problem(409, 'ATTACHMENT_NOT_READY', { 'retry-after': '5' })
// A failure Photon says a retry can get past, so the journal keeps the upload
// to replay.
const unavailable = problem(500, 'INTERNAL_SERVER_ERROR', {
  'retry-after': '1'
})

const content = (bytes: Buffer, contentType: string): Answer => ({
  body: bytes,
  headers: {
    'content-disposition': 'attachment; filename="image.png"',
    'content-type': contentType
  },
  status: 200
})

const servers: ReturnType<typeof createServer>[] = []
const folders: string[] = []

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve) => {
          server.close(() => resolve())
        })
    )
  )
  await Promise.all(
    folders
      .splice(0)
      .map(async (folder) => await rm(folder, { force: true, recursive: true }))
  )
})

// A stdout that keeps the bytes it is given, as a pipe or a terminal would.
const byteOutput = (
  isTTY: boolean
): WritableOutput & { bytes: () => Buffer } => {
  const chunks: Buffer[] = []
  return {
    bytes: () => Buffer.concat(chunks),
    isTTY,
    write: (chunk, callback) => {
      chunks.push(Buffer.from(chunk))
      callback?.()
    }
  }
}

const answer = (response: ServerResponse, reply: Answer): void => {
  const binary = Buffer.isBuffer(reply.body)
  response.writeHead(reply.status, {
    'content-type': 'application/json',
    'x-request-id': 'request_attachment',
    ...reply.headers
  })
  if (reply.body === undefined) {
    response.end()
    return
  }
  response.end(binary ? reply.body : JSON.stringify(reply.body))
}

interface RunOptions {
  json?: boolean
  stdoutIsTTY?: boolean
}

// A Photon API on localhost that gives each request the next answer, and a
// signed-in CLI in a temporary folder that calls it.
const startApi = async (answers: Answer[]) => {
  const requests: CapturedRequest[] = []
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk))
    }
    requests.push({
      body: Buffer.concat(chunks),
      headers: request.headers,
      method: request.method ?? 'GET',
      path: request.url ?? '/'
    })
    const next = answers.shift() ?? problem(500, 'UNEXPECTED_REQUEST')
    await next.before?.()
    answer(response, next)
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const { configDirectory } = await createAuthenticatedConfig(
    'user_ada',
    origin
  )
  const folder = await mkdtemp(join(tmpdir(), 'photon-attachment-'))
  folders.push(folder)
  const clock = instantPollClock()
  const run = async (args: string[], options: RunOptions = {}) => {
    const stdout = byteOutput(options.stdoutIsTTY ?? false)
    const stderr = byteOutput(false)
    const exitCodes: number[] = []
    await runCli(
      [
        ...args,
        '--project',
        PROJECT_ID,
        ...(options.json === false ? ['--no-color'] : ['--json'])
      ],
      {
        baseUrl: origin,
        clock,
        configDirectory,
        cwd: folder,
        deviceScope: unusedDeviceScope(),
        env: {},
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      }
    )
    return {
      exitCodes,
      stderr: stderr.bytes().toString('utf8'),
      stdout: stdout.bytes()
    }
  }
  return { clock, folder, requests, run }
}

const multipartBody = (
  bytes: Buffer,
  metadata: object,
  contentType: string
): { body: Buffer; boundary: string } => {
  const boundary = `photon-${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}`
  return {
    body: Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`
      ),
      bytes,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]),
    boundary
  }
}

const json = (bytes: Buffer): Record<string, unknown> =>
  JSON.parse(bytes.toString('utf8')) as Record<string, unknown>

// The error document a --json run printed, on stdout since it printed no
// other document.
const errorOf = (result: { stdout: Buffer }): Record<string, unknown> =>
  json(result.stdout).error as Record<string, unknown>

describe('project attachment upload', () => {
  test('sends the file as multipart/related with its idempotency key', async () => {
    const api = await startApi([created])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')

    const result = await api.run([
      'project',
      'attachment',
      'upload',
      file,
      '--idempotency-key',
      'attachment-upload-1'
    ])

    expect(result.exitCodes).toEqual([])
    expect(json(result.stdout)).toEqual(attachment)
    const expected = multipartBody(
      Buffer.from('hello'),
      { contentType: 'text/plain', filename: 'notes.txt', sizeBytes: 5 },
      'text/plain'
    )
    expect(api.requests).toHaveLength(1)
    const [request] = api.requests
    expect(request?.method).toBe('POST')
    expect(request?.path).toBe(UPLOAD_PATH)
    expect(request?.headers['content-type']).toBe(
      `multipart/related; boundary=${expected.boundary}`
    )
    expect(request?.headers['content-length']).toBe(
      expected.body.length.toString()
    )
    expect(request?.headers['idempotency-key']).toBe('attachment-upload-1')
    expect(request?.body.equals(expected.body)).toBe(true)
    expect(await api.run(['operation', 'list'])).toMatchObject({
      exitCodes: []
    })
  })

  test("sends the file's media type as chosen where the runtime's File adds parameters to it, as Bun's does", async () => {
    const blobType = Object.getOwnPropertyDescriptor(
      Blob.prototype,
      'type'
    )?.get
    class ParameterizedFile extends File {}
    Object.defineProperty(ParameterizedFile.prototype, 'type', {
      get(this: File): string {
        return `${String(blobType?.call(this))};charset=utf-8`
      }
    })
    vi.stubGlobal('File', ParameterizedFile)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const api = await startApi([created])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')

    const result = await api.run(['project', 'attachment', 'upload', file])

    expect(result.exitCodes).toEqual([])
    const [request] = api.requests
    expect(request?.body.toString('utf8')).toContain(
      `${JSON.stringify({ contentType: 'text/plain', filename: 'notes.txt', sizeBytes: 5 })}\r\n`
    )
    expect(request?.body.toString('utf8')).toContain(
      '\r\nContent-Type: text/plain\r\n\r\nhello\r\n'
    )
  })

  test('prints the attachment in text', async () => {
    const api = await startApi([created])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')

    const result = await api.run(['project', 'attachment', 'upload', file], {
      json: false
    })

    expect(result.exitCodes).toEqual([])
    const text = result.stdout.toString('utf8')
    expect(text).toContain('Uploaded the attachment.')
    expect(text).toContain(ATTACHMENT_ID)
    expect(text).toContain('notes.txt')
  })

  test.each([
    ['photo.PNG', [], 'image/png', 'photo.PNG'],
    ['card.vcf', [], 'text/vcard', 'card.vcf'],
    ['data.bin', [], 'application/octet-stream', 'data.bin'],
    [
      'upload.tmp',
      ['--filename', 'Report.pdf'],
      'application/pdf',
      'Report.pdf'
    ],
    [
      'photo.png',
      ['--content-type', 'Image/WebP', '--filename', 'Ünïcode name.webp'],
      'image/webp',
      'Ünïcode name.webp'
    ]
  ])(
    'sends %s with flags %j as %s named %s',
    async (name, flags, contentType, filename) => {
      const api = await startApi([created])
      const file = join(api.folder, name)
      await writeFile(file, BINARY)

      const result = await api.run([
        'project',
        'attachment',
        'upload',
        file,
        ...flags
      ])

      expect(result.exitCodes).toEqual([])
      const expected = multipartBody(
        BINARY,
        { contentType, filename, sizeBytes: BINARY.length },
        contentType
      )
      expect(api.requests[0]?.body.equals(expected.body)).toBe(true)
      expect(api.requests[0]?.headers['idempotency-key']).toMatch(
        IDEMPOTENCY_KEY_PATTERN
      )
    }
  )

  test.each([
    ['a missing file', 'missing.txt', [], 'ATTACHMENT_FILE_INVALID'],
    ['a folder', 'folder', [], 'ATTACHMENT_FILE_INVALID'],
    ['an empty file', 'empty.txt', [], 'ATTACHMENT_FILE_INVALID'],
    [
      'a type with parameters',
      'notes.txt',
      ['--content-type', 'text/plain; charset=utf-8'],
      'ARGUMENT_VALIDATION'
    ],
    [
      'a type without a subtype',
      'notes.txt',
      ['--content-type', 'text'],
      'ARGUMENT_VALIDATION'
    ],
    [
      'a file name with a slash',
      'notes.txt',
      ['--filename', 'a/b.txt'],
      'ARGUMENT_VALIDATION'
    ],
    [
      'a file name of ..',
      'notes.txt',
      ['--filename', '..'],
      'ARGUMENT_VALIDATION'
    ],
    [
      'a file name with a control character',
      'notes.txt',
      ['--filename', 'a\u0007.txt'],
      'ARGUMENT_VALIDATION'
    ],
    [
      'a file name with a right-to-left override',
      'notes.txt',
      ['--filename', 'invoice\u202Efdp.exe'],
      'ARGUMENT_VALIDATION'
    ]
  ])(
    'refuses %s with exit code 2 before any request',
    async (_case, name, flags, code) => {
      const api = await startApi([])
      await writeFile(join(api.folder, 'notes.txt'), 'hello')
      await writeFile(join(api.folder, 'empty.txt'), '')
      await mkdir(join(api.folder, 'folder'))

      const result = await api.run([
        'project',
        'attachment',
        'upload',
        join(api.folder, name),
        ...flags
      ])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result)).toMatchObject({ code })
      expect(api.requests).toEqual([])
    }
  )

  test('records the file, not its bytes, and a replay sends the same request', async () => {
    const api = await startApi([unavailable, created])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')

    const failed = await api.run([
      'project',
      'attachment',
      'upload',
      file,
      '--idempotency-key',
      'attachment-upload-2'
    ])
    expect(failed.exitCodes).toEqual([1])
    const { operationId } = errorOf(failed) as {
      operationId: string
    }
    const viewed = json(
      (await api.run(['operation', 'view', operationId])).stdout
    ).operation
    expect(viewed).toMatchObject({
      command: 'project attachment upload',
      idempotencyKey: 'attachment-upload-2',
      input: {
        contentType: 'text/plain',
        filename: 'notes.txt',
        path: file,
        projectId: PROJECT_ID,
        sha256: createHash('sha256').update('hello').digest('hex'),
        sizeBytes: 5
      },
      kind: 'attachment.upload',
      replayable: true
    })

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([])
    expect(json(replayed.stdout)).toMatchObject({ result: attachment })
    const [first, second] = api.requests
    expect(second?.headers['idempotency-key']).toBe('attachment-upload-2')
    expect(second?.headers['content-type']).toBe(first?.headers['content-type'])
    expect(second?.body.equals(first?.body ?? Buffer.alloc(0))).toBe(true)
    const journal = await readdir(api.folder)
    expect(journal).toEqual(['notes.txt'])
  })

  test('refuses to replay an upload whose file changed, and keeps its record', async () => {
    const api = await startApi([unavailable])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')
    const failed = await api.run(['project', 'attachment', 'upload', file])
    const { operationId } = errorOf(failed) as {
      operationId: string
    }
    await writeFile(file, 'hello, changed')

    const replayed = await api.run([
      'operation',
      'replay',
      operationId,
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([1])
    expect(errorOf(replayed)).toMatchObject({
      code: 'ATTACHMENT_FILE_CHANGED',
      next: [
        { run: `${CLI_NAME} operation replay ${operationId}` },
        { run: `${CLI_NAME} project attachment list --project ${PROJECT_ID}` },
        {
          run: `${CLI_NAME} project attachment upload ${file} --project ${PROJECT_ID}`
        }
      ]
    })
    expect(api.requests).toHaveLength(1)
    const viewed = json(
      (await api.run(['operation', 'view', operationId])).stdout
    ).operation
    expect(viewed).toMatchObject({ attemptCount: 1, replayable: true })
  })

  test('refuses an idempotency key reused for a changed file', async () => {
    const api = await startApi([unavailable])
    const file = join(api.folder, 'notes.txt')
    await writeFile(file, 'hello')
    const upload = ['project', 'attachment', 'upload', file]
    await api.run([...upload, '--idempotency-key', 'attachment-upload-3'])
    await writeFile(file, 'hello, changed')

    const reused = await api.run([
      ...upload,
      '--idempotency-key',
      'attachment-upload-3'
    ])

    expect(errorOf(reused)).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED'
    })
    expect(api.requests).toHaveLength(1)
  })
})

describe('project attachment download', () => {
  const download = ['project', 'attachment', 'download', ATTACHMENT_ID]

  test('writes the exact bytes to standard output with --output -', async () => {
    const api = await startApi([content(BINARY, 'image/png')])

    const result = await api.run([...download, '--output', '-'], {
      json: false,
      stdoutIsTTY: true
    })

    expect(result.exitCodes).toEqual([])
    expect(result.stdout.equals(BINARY)).toBe(true)
    expect(api.requests).toMatchObject([{ method: 'GET', path: CONTENT_PATH }])
  })

  test('writes the bytes to standard output when it is a pipe', async () => {
    const api = await startApi([content(BINARY, 'image/png')])

    const result = await api.run(download, { json: false })

    expect(result.exitCodes).toEqual([])
    expect(result.stdout.equals(BINARY)).toBe(true)
  })

  test('refuses a terminal standard output without --output', async () => {
    const api = await startApi([])

    const result = await api.run(download, { json: false, stdoutIsTTY: true })

    expect(result.exitCodes).toEqual([2])
    expect(result.stderr).toContain('--output')
    expect(result.stderr).toContain(
      `${CLI_NAME} project attachment download ${ATTACHMENT_ID} --output <file>`
    )
    expect(result.stdout.length).toBe(0)
    expect(api.requests).toEqual([])
  })

  test.each([[[]], [['--output', '-']]])(
    'refuses --json with the bytes on standard output (%j)',
    async (flags) => {
      const api = await startApi([])

      const result = await api.run([...download, ...flags])

      expect(result.exitCodes).toEqual([2])
      expect(errorOf(result)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        detail: expect.stringContaining('--output')
      })
      expect(api.requests).toEqual([])
    }
  )

  test('saves the file and describes it with --json', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const target = join(api.folder, 'image.png')

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([])
    expect(json(result.stdout)).toEqual({
      attachmentId: ATTACHMENT_ID,
      bytes: BINARY.length,
      contentType: 'image/png',
      path: target
    })
    expect((await readFile(target)).equals(BINARY)).toBe(true)
    expect(await readdir(api.folder)).toEqual(['image.png'])
  })

  test('saves to a relative path, resolved to an absolute one', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const previous = process.cwd()
    process.chdir(dirname(api.folder))

    const result = await api
      .run([...download, '-o', join(basename(api.folder), 'relative.png')])
      .finally(() => process.chdir(previous))

    expect(json(result.stdout)).toMatchObject({
      path: join(api.folder, 'relative.png')
    })
  })

  // A shell or an agent can stay in a folder that was deleted: resolving a
  // relative --output then throws ENOENT from uv_cwd.
  test('names the removed folder for a relative path, before any request', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const cwd = vi.spyOn(process, 'cwd').mockImplementation(() => {
      throw Object.assign(
        new Error(
          'ENOENT: process.cwd failed with error no such file or directory, the current working directory was likely removed without changing the working directory, uv_cwd'
        ),
        { code: 'ENOENT', errno: -2, syscall: 'uv_cwd' }
      )
    })

    const result = await api
      .run([...download, '--output', './out.png'])
      .finally(() => cwd.mockRestore())

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result)).toMatchObject({
      code: 'WORKING_DIRECTORY_UNAVAILABLE',
      message: 'The folder this command runs in no longer exists.'
    })
    expect(api.requests).toEqual([])
  })

  test('prints what it saved in text', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const target = join(api.folder, 'image.png')

    const result = await api.run([...download, '--output', target], {
      json: false
    })

    const text = result.stdout.toString('utf8')
    expect(text).toContain('Downloaded the attachment.')
    expect(text).toContain(target)
    expect(text).toContain(`${BINARY.length.toString()} bytes`)
  })

  test('keeps an existing file without --clobber, and replaces it with it', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const target = join(api.folder, 'image.png')
    await writeFile(target, 'keep me')

    const kept = await api.run([...download, '--output', target])

    expect(kept.exitCodes).toEqual([2])
    expect(errorOf(kept)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: `${target} already exists. Pass --clobber to replace it.`,
      next: [
        {
          run: `${CLI_NAME} project attachment download ${ATTACHMENT_ID} --output ${target} --clobber`
        }
      ]
    })
    expect(await readFile(target, 'utf8')).toBe('keep me')
    expect(api.requests).toEqual([])

    const replaced = await api.run([
      ...download,
      '--output',
      target,
      '--clobber'
    ])

    expect(replaced.exitCodes).toEqual([])
    expect((await readFile(target)).equals(BINARY)).toBe(true)
    expect(await readdir(api.folder)).toEqual(['image.png'])
  })

  test('keeps a file that appears at --output during the download', async () => {
    const answers: Answer[] = []
    const api = await startApi(answers)
    const target = join(api.folder, 'image.png')
    answers.push({
      ...content(BINARY, 'image/png'),
      before: () => writeFile(target, 'arrived first')
    })

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result)).toMatchObject({
      code: 'ARGUMENT_VALIDATION',
      detail: `${target} already exists. Pass --clobber to replace it.`
    })
    expect(await readFile(target, 'utf8')).toBe('arrived first')
    expect(await readdir(api.folder)).toEqual(['image.png'])
  })

  test('saves in place where the filesystem has no hard links', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const target = join(api.folder, 'image.png')
    vi.mocked(link).mockRejectedValueOnce(failure('EPERM'))

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([])
    expect((await readFile(target)).equals(BINARY)).toBe(true)
    expect(await readdir(api.folder)).toEqual(['image.png'])
  })

  test('removes the file it created when writing in place fails', async () => {
    const api = await startApi([content(BINARY, 'image/png')])
    const target = join(api.folder, 'image.png')
    vi.mocked(link).mockRejectedValueOnce(failure('EPERM'))
    const actualOpen =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises'
      )
    vi.mocked(open).mockImplementation(async (path, flags, mode) => {
      const handle = await actualOpen.open(path, flags, mode)
      if (path === target) {
        handle.writeFile = () => Promise.reject(failure('ENOSPC'))
      }
      return handle
    })
    onTestFinished(() => {
      vi.mocked(open).mockImplementation(actualOpen.open)
    })

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).not.toEqual([])
    expect(errorOf(result)).toMatchObject({ code: 'ATTACHMENT_SAVE_FAILED' })
    expect(await readdir(api.folder)).toEqual([])
  })

  test.each([
    ['a folder', (folder: string) => folder],
    [
      'a file in a missing folder',
      (folder: string) => join(folder, 'missing', 'image.png')
    ]
  ])('refuses --output naming %s', async (_case, target) => {
    const api = await startApi([])

    const result = await api.run([...download, '--output', target(api.folder)])

    expect(result.exitCodes).toEqual([2])
    expect(errorOf(result)).toMatchObject({
      code: 'ARGUMENT_VALIDATION'
    })
    expect(api.requests).toEqual([])
  })

  test('refuses an attachment ID that is not one before any request', async () => {
    const api = await startApi([])

    const result = await api.run([
      'project',
      'attachment',
      'download',
      'pho_prj_00000000000000000000000001',
      '--output',
      join(api.folder, 'image.png')
    ])

    expect(result.exitCodes).toEqual([2])
    expect(api.requests).toEqual([])
  })

  test('waits out ATTACHMENT_NOT_READY for each Retry-After', async () => {
    const api = await startApi([
      notReady,
      notReady,
      content(BINARY, 'image/png')
    ])
    const target = join(api.folder, 'image.png')

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([])
    expect(api.requests).toHaveLength(3)
    expect(api.clock.sleeps).toEqual([5000, 5000])
    expect((await readFile(target)).equals(BINARY)).toBe(true)
  })

  test('gives up after two minutes of ATTACHMENT_NOT_READY', async () => {
    const api = await startApi(Array.from({ length: 30 }, () => notReady))
    const target = join(api.folder, 'image.png')

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result)).toMatchObject({
      code: 'ATTACHMENT_NOT_READY',
      retryAfterSeconds: 5
    })
    expect(api.requests).toHaveLength(24)
    expect(api.clock.sleeps.reduce((total, sleep) => total + sleep, 0)).toBe(
      115_000
    )
    expect(await readdir(api.folder)).toEqual([])
  })

  test('saves nothing when Photon refuses the download', async () => {
    const api = await startApi([problem(404, 'ATTACHMENT_NOT_FOUND')])
    const target = join(api.folder, 'image.png')

    const result = await api.run([...download, '--output', target])

    expect(result.exitCodes).toEqual([1])
    expect(errorOf(result)).toMatchObject({
      code: 'ATTACHMENT_NOT_FOUND'
    })
    expect(await readdir(api.folder)).toEqual([])
  })
})
