import { randomUUID } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'
import {
  link,
  lstat,
  open,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CommandRunner } from 'gunshi'
import { argumentValidationError, CliError } from '../../../core/errors.ts'
import { detail, shellArgument } from '../../../core/presenter.ts'
import { validateFilePath } from '../../../core/validation.ts'
import { resolveFromWorkingDirectory } from '../../../core/working-directory.ts'
import { CLI_NAME } from '../../../meta.ts'
import {
  readAttachmentFile,
  validateAttachmentContentType,
  validateAttachmentFilename
} from '../../../project/attachment.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import { fieldLabel } from '../../generated-command.ts'
import type {
  AttachmentDownloadParams,
  AttachmentUploadParams
} from './definition.ts'

export const runUpload: CommandRunner<AttachmentUploadParams> = async (
  context
) => {
  const { photon } = context.extensions
  const { contentType, filename, idempotencyKey } = context.values
  const path = validateFilePath(context.values.file, 'File path')
  const attachment = await readAttachmentFile(path, {
    contentType:
      contentType === undefined
        ? undefined
        : validateAttachmentContentType(contentType),
    filename:
      filename === undefined ? undefined : validateAttachmentFilename(filename)
  })
  const projectId = await resolveProjectId(photon)
  const { result } = await photon.operations.execute(
    {
      contentType: attachment.contentType,
      filename: attachment.filename,
      kind: 'attachment.upload',
      path: attachment.path,
      projectId,
      sha256: attachment.sha256,
      sizeBytes: attachment.sizeBytes
    },
    idempotencyKey,
    async (execution) =>
      await photon.output.withLoading(
        'Uploading the attachment…',
        async () =>
          await photon.projects.uploadAttachment(
            projectId,
            attachment.file,
            execution.idempotencyKey
          ),
        { nonInteractive: 'silent' }
      )
  )
  photon.output.success(result, [
    photon.output.style('green', 'Uploaded the attachment.'),
    ...detail(
      photon.output,
      'Attachment',
      Object.entries(result).map(([field, value]) => ({
        label: fieldLabel(field),
        value
      }))
    )
  ])
}

const downloadCommand = (attachmentId: string, flags: string): string =>
  `${CLI_NAME} project attachment download ${attachmentId} ${flags}`

const existingFile = async (path: string) => {
  try {
    return await lstat(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
}

const fileExistsError = (output: string, attachmentId: string): CliError =>
  argumentValidationError(
    `${output} already exists. Pass --clobber to replace it.`,
    {
      next: [
        {
          description: 'Replace the file',
          run: downloadCommand(
            attachmentId,
            `--output ${shellArgument(output)} --clobber`
          )
        }
      ]
    }
  )

// The absolute path to save to, checked before anything is downloaded: a
// file there is replaced only with --clobber, as gh release download does.
const outputPath = async (
  output: string,
  clobber: boolean,
  attachmentId: string
): Promise<string> => {
  const path = resolveFromWorkingDirectory(validateFilePath(output, '--output'))
  const existing = await existingFile(path)
  if (existing?.isDirectory()) {
    throw argumentValidationError(
      `--output ${output} is a folder. Give the path of the file to save the attachment as.`
    )
  }
  if (existing !== undefined && !clobber) {
    throw fileExistsError(output, attachmentId)
  }
  const folder = await stat(dirname(path)).catch(() => undefined)
  if (folder?.isDirectory() !== true) {
    throw argumentValidationError(
      `The folder to save --output in, ${dirname(path)}, doesn't exist.`
    )
  }
  return path
}

// Error codes for a filesystem that has no hard links, such as FAT.
const NO_HARD_LINKS = new Set(['ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EPERM'])

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined

// Without --clobber, the file must not replace one that appeared after
// outputPath's check, and checking again before a rename leaves a gap. link()
// refuses an existing path in the same step that creates it. Where the
// filesystem has no hard links, the file is created exclusively and written in
// place instead, and removed again if the write fails.
const saveNewFile = async (
  temporary: string,
  path: string,
  bytes: Uint8Array
): Promise<'exists' | 'saved'> => {
  try {
    await link(temporary, path)
    return 'saved'
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return 'exists'
    }
    if (!NO_HARD_LINKS.has(errorCode(error) ?? '')) {
      throw error
    }
  }
  let handle: FileHandle
  try {
    handle = await open(path, 'wx')
  } catch (error) {
    if (errorCode(error) === 'EEXIST') {
      return 'exists'
    }
    throw error
  }
  try {
    await handle.writeFile(bytes)
  } catch (error) {
    await handle.close()
    await rm(path, { force: true })
    throw error
  }
  await handle.close()
  return 'saved'
}

// Writes the bytes to a new file beside the target and moves it into place,
// so the target is never left half written.
const saveFile = async (
  path: string,
  bytes: Uint8Array,
  clobber: boolean,
  output: string,
  attachmentId: string
): Promise<void> => {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.download`
  )
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    if (clobber) {
      await rename(temporary, path)
      return
    }
    if ((await saveNewFile(temporary, path, bytes)) === 'exists') {
      throw fileExistsError(output, attachmentId)
    }
    await rm(temporary, { force: true })
  } catch (error) {
    await rm(temporary, { force: true })
    if (error instanceof CliError) {
      throw error
    }
    // biome-ignore lint/style/useErrorCause: CliError forwards this cause through its options object.
    throw new CliError(
      'ATTACHMENT_SAVE_FAILED',
      `The attachment could not be saved to ${path}.`,
      { cause: error }
    )
  }
}

export const runDownload: CommandRunner<AttachmentDownloadParams> = async (
  context
) => {
  const { photon } = context.extensions
  const attachmentId = context.values['attachment-id']
  const { clobber, output } = context.values
  const toStdout = output === undefined || output === '-'
  if (toStdout && photon.output.json) {
    throw argumentValidationError(
      "--json prints a JSON document on standard output, where the attachment's bytes would go. Save them to a file with --output.",
      {
        next: [
          {
            description:
              'Save the attachment to a file and describe it in JSON',
            run: downloadCommand(attachmentId, '--output <file> --json')
          }
        ]
      }
    )
  }
  if (output === undefined && photon.output.stdoutIsTerminal) {
    throw argumentValidationError(
      "Standard output is a terminal, which the attachment's bytes could garble. Save them to a file with --output.",
      {
        next: [
          {
            description: 'Save the attachment to a file',
            run: downloadCommand(attachmentId, '--output <file>')
          },
          {
            description: 'Write it to the terminal anyway',
            run: downloadCommand(attachmentId, '--output -')
          }
        ]
      }
    )
  }
  const path = toStdout
    ? undefined
    : await outputPath(output, clobber, attachmentId)
  const projectId = await resolveProjectId(photon)
  const content = await photon.output.withLoading(
    'Downloading the attachment…',
    async () =>
      await photon.projects.downloadAttachment(projectId, attachmentId),
    { nonInteractive: 'silent' }
  )
  if (path === undefined) {
    photon.output.raw(content.bytes)
    return
  }
  await saveFile(path, content.bytes, clobber, output ?? path, attachmentId)
  const saved = {
    attachmentId,
    bytes: content.bytes.byteLength,
    contentType: content.contentType,
    path
  }
  photon.output.success(saved, [
    photon.output.style('green', 'Downloaded the attachment.'),
    ...detail(photon.output, 'Saved file', [
      { label: 'Path', value: path },
      { label: 'Attachment ID', value: attachmentId },
      { label: 'Content type', value: content.contentType },
      { label: 'Size', value: `${saved.bytes.toString()} bytes` }
    ])
  ])
}
