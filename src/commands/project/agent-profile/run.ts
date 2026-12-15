import type { CommandRunner } from 'gunshi'
import type { GetAgentProfileOutput } from '#sdk-operations'
import { detail } from '../../../core/presenter.ts'
import { validateFilePath } from '../../../core/validation.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import { validateAgentProfileChanges } from '../../../project/validation.ts'
import { warnIgnoredIdempotencyKey } from '../../args.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type { PhotonCommandParams } from '../../types.ts'
import type {
  AgentProfileEditParams,
  AvatarResetParams,
  AvatarUploadParams
} from './definition.ts'

type AgentProfileViewParams = PhotonCommandParams

// The agent profile is what the people the project messages see, so a
// change to it asks first.
const AGENT_PROFILE_CONSEQUENCE =
  'The people your project messages see the change.'

const profileDetails = (
  output: AgentProfileViewParams['extensions']['photon']['output'],
  profile: NonNullable<GetAgentProfileOutput>
): string[] =>
  detail(output, 'Agent profile', [
    { label: 'First name', value: profile.firstName },
    { label: 'Last name', value: profile.lastName },
    { label: 'Avatar', value: profile.avatarUrl }
  ])

export const runView: CommandRunner<AgentProfileViewParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const agentProfile = await photon.projects.getAgentProfile(projectId)
  photon.output.success(
    agentProfile,
    profileDetails(photon.output, agentProfile)
  )
}

export const runEdit: CommandRunner<AgentProfileEditParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const changes = validateAgentProfileChanges({
    clearLastName: context.values.clearLastName ?? false,
    ...(context.values.firstName === undefined
      ? {}
      : { firstName: context.values.firstName }),
    ...(context.values.lastName === undefined
      ? {}
      : { lastName: context.values.lastName })
  })
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `change the agent profile of project ${projectId}`,
    consequence: AGENT_PROFILE_CONSEQUENCE,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result: agentProfile } = await photon.operations.execute(
    { changes, kind: 'agent-profile.update', projectId },
    undefined,
    async () => await photon.projects.updateAgentProfile(projectId, changes)
  )
  photon.output.success(agentProfile, [
    photon.output.style('green', 'Updated the agent profile.'),
    ...profileDetails(photon.output, agentProfile)
  ])
}

export const runAvatarUpload: CommandRunner<AvatarUploadParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const file = validateFilePath(context.values.file, 'Avatar file path')
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `replace the agent avatar of project ${projectId} with ${file}`,
    consequence: AGENT_PROFILE_CONSEQUENCE,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result: agentProfile } = await photon.operations.executeAvatarUpload(
    projectId,
    file
  )
  photon.output.success(agentProfile, [
    photon.output.style('green', 'Uploaded the agent avatar.'),
    ...profileDetails(photon.output, agentProfile)
  ])
}

export const runAvatarReset: CommandRunner<AvatarResetParams> = async (
  context
) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `reset the agent avatar for project ${projectId}`,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result } = await photon.operations.execute(
    { kind: 'agent-avatar.reset', projectId },
    undefined,
    async () => await photon.projects.resetAgentAvatar(projectId)
  )
  photon.output.success(
    result,
    photon.output.style('green', 'Reset the agent avatar.')
  )
}
