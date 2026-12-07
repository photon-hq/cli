import { createHash } from 'node:crypto'
import { openAsBlob, type Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { CliError } from '../core/errors.ts'
import { shellArgument } from '../core/presenter.ts'
import { invalidInput } from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'

// A media type with no parameters, as RFC 6838 names one: Photon stores the
// type an upload declares and serves the file with it.
export const ATTACHMENT_CONTENT_TYPE_PATTERN =
  /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u
export const MAXIMUM_ATTACHMENT_CONTENT_TYPE_LENGTH = 255
const MAXIMUM_FILENAME_BYTES = 1024
const FALLBACK_CONTENT_TYPE = 'application/octet-stream'

// The media types upload guesses from a file name's extension: the kinds of
// file people send in messages. --content-type sets any other.
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.aac': 'audio/aac',
  '.csv': 'text/csv',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
  '.m4a': 'audio/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.txt': 'text/plain',
  '.vcf': 'text/vcard',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp'
}

/** A local file as an upload sends it, and what the journal records of it. */
export interface AttachmentFile {
  readonly contentType: string
  readonly file: File
  readonly filename: string
  /** The file's absolute path. */
  readonly path: string
  readonly sha256: string
  readonly sizeBytes: number
}

export interface AttachmentFileChoices {
  readonly contentType?: string | undefined
  readonly filename?: string | undefined
}

// The characters Photon refuses in a file name: path separators, C0 controls
// and DEL, and the bidirectional controls that can disguise an extension.
const isUnsafeFilenameCharacter = (character: string): boolean => {
  const codePoint = character.codePointAt(0) ?? 0
  return (
    character === '/' ||
    character === '\\' ||
    codePoint <= 0x1f ||
    codePoint === 0x7f ||
    codePoint === 0x06_1c ||
    codePoint === 0x20_0e ||
    codePoint === 0x20_0f ||
    (codePoint >= 0x20_2a && codePoint <= 0x20_2e) ||
    (codePoint >= 0x20_66 && codePoint <= 0x20_6f)
  )
}

/** Whether Photon stores the value as an attachment's file name. */
export const isAttachmentFilename = (value: string): boolean =>
  value.trim().length > 0 &&
  value !== '.' &&
  value !== '..' &&
  Buffer.byteLength(value, 'utf8') <= MAXIMUM_FILENAME_BYTES &&
  ![...value].some(isUnsafeFilenameCharacter)

const FILENAME_RULE = `1 to ${MAXIMUM_FILENAME_BYTES.toString()} bytes, not . or .., with no slash, backslash or control character`

export const validateAttachmentFilename = (value: string): string => {
  if (!isAttachmentFilename(value)) {
    throw invalidInput(`--filename must be ${FILENAME_RULE}.`)
  }
  return value
}

/** The media type, lowercased as a Blob's type is. */
export const validateAttachmentContentType = (value: string): string => {
  if (
    value.length > MAXIMUM_ATTACHMENT_CONTENT_TYPE_LENGTH ||
    !ATTACHMENT_CONTENT_TYPE_PATTERN.test(value)
  ) {
    throw invalidInput(
      '--content-type must be a media type with no parameters, such as image/png.'
    )
  }
  return value.toLowerCase()
}

export const guessContentType = (filename: string): string =>
  CONTENT_TYPES[extname(filename).toLowerCase()] ?? FALLBACK_CONTENT_TYPE

const fileError = (path: string, problem: string, cause?: unknown): CliError =>
  new CliError('ATTACHMENT_FILE_INVALID', `${path} ${problem}`, {
    cause,
    exitCode: 2
  })

const fileStats = async (path: string): Promise<Stats> => {
  try {
    return await stat(path)
  } catch (error) {
    throw fileError(path, 'could not be read.', error)
  }
}

/**
 * Opens a local file to upload and reads it once for its SHA-256. The File
 * reads the same bytes when it is sent, and fails to read if the file
 * changes after it was opened.
 */
export const readAttachmentFile = async (
  path: string,
  choices: AttachmentFileChoices = {}
): Promise<AttachmentFile> => {
  const stats = await fileStats(path)
  if (stats.isDirectory()) {
    throw fileError(path, 'is a folder. Give the path of a file.')
  }
  if (!stats.isFile()) {
    throw fileError(path, 'is not a regular file.')
  }
  if (stats.size === 0) {
    throw fileError(path, 'is empty. Photon stores no empty attachment.')
  }
  const filename = choices.filename ?? basename(path)
  if (!isAttachmentFilename(filename)) {
    throw invalidInput(
      `The file's name can't be an attachment's file name, which must be ${FILENAME_RULE}. Give another with --filename.`
    )
  }
  const contentType = choices.contentType ?? guessContentType(filename)
  const absolute = resolve(path)
  try {
    const file = new File(
      [await openAsBlob(absolute, { type: contentType })],
      filename,
      { type: contentType }
    )
    // The SDK sends a file's type as its media type, and Bun's File adds
    // `;charset=utf-8` to some text types, which Photon refuses.
    Object.defineProperty(file, 'type', { value: contentType })
    const hash = createHash('sha256')
    for await (const chunk of file.stream()) {
      hash.update(chunk)
    }
    return {
      contentType,
      file,
      filename,
      path: absolute,
      sha256: hash.digest('hex'),
      sizeBytes: file.size
    }
  } catch (error) {
    throw fileError(path, 'could not be read.', error)
  }
}

export interface RecordedAttachmentUpload {
  readonly contentType: string
  readonly filename: string
  readonly path: string
  readonly projectId: string
  readonly sha256: string
  readonly sizeBytes: number
}

/**
 * The recorded file, read again for a replay. A file that changed since would
 * send other bytes with the same idempotency key, so it fails instead.
 */
export const readRecordedAttachmentFile = async (
  recorded: RecordedAttachmentUpload,
  operationId: string
): Promise<File> => {
  const current = await readAttachmentFile(recorded.path, recorded)
  if (
    current.sha256 === recorded.sha256 &&
    current.sizeBytes === recorded.sizeBytes
  ) {
    return current.file
  }
  throw new CliError(
    'ATTACHMENT_FILE_CHANGED',
    `${recorded.path} changed after this upload was recorded.`,
    {
      detail:
        'Sending it again with the same idempotency key would send other bytes, so nothing was sent.',
      next: [
        {
          description: 'Put the file back as it was, then replay the upload',
          run: `${CLI_NAME} operation replay ${operationId}`
        },
        {
          description: 'Check whether the first upload reached Photon',
          run: `${CLI_NAME} project attachment list --project ${recorded.projectId}`
        },
        {
          description: 'Or upload the file as it is now, as a new request',
          run: `${CLI_NAME} project attachment upload ${shellArgument(recorded.path)} --project ${recorded.projectId}`
        }
      ]
    }
  )
}
