import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../core/photon-id.ts'
import { idempotencyKeyArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { runs, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type AttachmentParams = PhotonCommandParams

const uploadArgs = {
  contentType: {
    description:
      'Media type of the file, such as image/png (default: from the file name)',
    toKebab: true,
    type: 'string'
  },
  file: {
    description: 'File to upload',
    type: 'positional'
  },
  filename: {
    description: "File name to store (default: the file's own name)",
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg
} as const

const downloadArgs = {
  'attachment-id': {
    description: 'Attachment ID',
    parse: idArgument('attachment', 'Attachment ID'),
    type: 'positional'
  },
  clobber: {
    default: false,
    description: 'Replace the --output file if it exists',
    type: 'boolean'
  },
  output: {
    description: 'File to save the attachment to, or - for standard output',
    short: 'o',
    type: 'string'
  }
} as const

export type AttachmentUploadParams = PhotonCommandParams<typeof uploadArgs>
export type AttachmentDownloadParams = PhotonCommandParams<typeof downloadArgs>

const uploadDefinition = defineWithTypes<AttachmentUploadParams>()({
  args: uploadArgs,
  description: 'Upload a file as an attachment',
  name: 'upload',
  toKebab: true
})

const downloadDefinition = defineWithTypes<AttachmentDownloadParams>()({
  args: downloadArgs,
  description: "Download an attachment's file",
  name: 'download'
})

// The list and view commands are generated from the API contract and join
// this group.
export const attachmentCommand = defineWithTypes<AttachmentParams>()({
  description: 'Upload, inspect and download attachments',
  name: 'attachment',
  subCommands: {
    download: tested(
      runs,
      beta(
        lazyWithTypes<AttachmentDownloadParams>()(
          async () => (await import('./run.ts')).runDownload,
          downloadDefinition
        )
      )
    ),
    upload: tested(
      runs,
      beta(
        lazyWithTypes<AttachmentUploadParams>()(
          async () => (await import('./run.ts')).runUpload,
          uploadDefinition
        )
      )
    )
  }
})
