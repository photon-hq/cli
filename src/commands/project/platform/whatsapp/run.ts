import type { CommandRunner } from 'gunshi'
import type { PhotonCommandServices } from '../../../../app/services.ts'
import {
  PROFILE_PICTURE_IMAGE,
  prepareAvatarFile
} from '../../../../core/avatar.ts'
import { CliError, copyCliError } from '../../../../core/errors.ts'
import { detail } from '../../../../core/presenter.ts'
import { validateFilePath } from '../../../../core/validation.ts'
import { CLI_NAME } from '../../../../meta.ts'
import { resolveProjectId } from '../../../../project/command-helpers.ts'
import { platformResourcePhoneNumber } from '../../../../project/presenter.ts'
import { cancelled, confirmRiskyAction } from '../../../helpers.ts'
import type { LineProfilePictureSetParams } from './definition.ts'

// What the contract says of every change to a line's profile, which its
// generated set and remove say too.
export const LINE_PROFILE_CONSEQUENCE =
  'The line takes at most one profile change an hour, and three in 24 hours.'

// The line by its phone number, as a generated write on one line names it,
// or by its ID when it has none.
export const namedLine = async (
  photon: PhotonCommandServices,
  projectId: string,
  resourceId: string
): Promise<string> => {
  const phoneNumber = platformResourcePhoneNumber(
    await photon.projects.getResource(projectId, resourceId)
  )
  return phoneNumber === undefined
    ? resourceId
    : `${phoneNumber} (${resourceId})`
}

// Photon makes a picture only for a line that shows its own name, and says
// so only once the file is sent, so the error says how to give it one.
const withNameStep = (
  error: unknown,
  projectId: string,
  resourceId: string
): unknown =>
  error instanceof CliError && error.code === 'WHATSAPP_LINE_PROFILE_NOT_CUSTOM'
    ? copyCliError(error, {
        next: [
          ...(error.next ?? []),
          {
            description: 'Give the line its own name first',
            run: `${CLI_NAME} project platform whatsapp line profile set ${resourceId} --name <name> --project ${projectId}`
          }
        ]
      })
    : error

// Reads and checks the file before any request, then names the line by its
// phone number in the question, as a generated write on one line does. With
// --yes it asks nothing, so it doesn't look the line up.
export const runLineProfilePictureSet: CommandRunner<
  LineProfilePictureSetParams
> = async (context) => {
  const { photon } = context.extensions
  const resourceId = context.values['resource-id']
  const path = validateFilePath(context.values.file, 'Picture file path')
  const file = await prepareAvatarFile(path, PROFILE_PICTURE_IMAGE)
  const projectId = await resolveProjectId(photon)
  const line =
    context.values.yes === true
      ? resourceId
      : await namedLine(photon, projectId, resourceId)
  const confirmed = await confirmRiskyAction(context, {
    action: `set the profile picture of WhatsApp line ${line} to ${path} in project ${projectId}`,
    consequence: LINE_PROFILE_CONSEQUENCE,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result: picture } = await photon.operations
    .executeWhatsappLineProfilePictureUpload(projectId, resourceId, file)
    .catch((error: unknown) => {
      throw withNameStep(error, projectId, resourceId)
    })
  photon.output.success(picture, [
    photon.output.style('green', "Set the line's profile picture."),
    ...detail(photon.output, 'Profile picture', [
      { label: 'URL', value: picture.url }
    ])
  ])
}
