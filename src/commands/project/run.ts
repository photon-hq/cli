import type { CommandRunner } from 'gunshi'
import type { GetProjectOutput } from '#sdk-operations'
import { detail, inert, presentList, table } from '../../core/presenter.ts'
import { CLI_NAME } from '../../meta.ts'
import { resolveOrganizationId } from '../../organization/command-helpers.ts'
import { validateProjectSlug } from '../../project/api-contract.ts'
import { readRemovalFees } from '../../project/command-helpers.ts'
import type { SavedProjectContext } from '../../project/context-service.ts'
import { projectDeleteRemovalFeeConsequence } from '../../project/removal-fee.ts'
import { isProjectSetupPending } from '../../project/service.ts'
import {
  validatePagination,
  validateProjectChanges,
  validateProjectFilters,
  validateProjectName
} from '../../project/validation.ts'
import { warnIgnoredIdempotencyKey } from '../args.ts'
import { cancelled, confirmRiskyAction } from '../helpers.ts'
import {
  linkProject,
  savedProjectJson,
  savedProjectLines
} from '../link/run.ts'
import { renamedWarning } from '../moved.ts'
import type { PhotonCommandParams } from '../types.ts'
import { unlinkProject } from '../unlink/run.ts'
import type {
  ProjectCountParams,
  ProjectCreateParams,
  ProjectDeleteParams,
  ProjectEditParams,
  ProjectListParams,
  ProjectUseParams
} from './definition.ts'

type ProjectViewParams = PhotonCommandParams
type ProjectCurrentParams = PhotonCommandParams
type ProjectClearParams = PhotonCommandParams

const projectDetails = (
  output: ProjectViewParams['extensions']['photon']['output'],
  project: NonNullable<GetProjectOutput>,
  heading = 'Project'
): string[] =>
  detail(output, heading, [
    { label: 'Name', value: project.name },
    { label: 'ID', value: project.projectId },
    { label: 'Slug', value: project.slug },
    { label: 'Organization', value: project.organizationId },
    { label: 'Billing', value: project.billingInitialization },
    { label: 'Created', value: project.createdAt },
    { label: 'Updated', value: project.updatedAt }
  ])

const filterValues = (values: {
  createdAfter?: string
  createdBefore?: string
  search?: string
}) =>
  validateProjectFilters({
    ...(values.createdAfter === undefined
      ? {}
      : { createdAfter: values.createdAfter }),
    ...(values.createdBefore === undefined
      ? {}
      : { createdBefore: values.createdBefore }),
    ...(values.search === undefined ? {} : { search: values.search })
  })

export const runList: CommandRunner<ProjectListParams> = async (context) => {
  const { photon } = context.extensions
  const pagination = validatePagination(
    context.values.limit,
    context.values.pageToken
  )
  const organizationId = await resolveOrganizationId(photon)
  const result = await photon.projects.list(
    organizationId,
    filterValues(context.values),
    pagination
  )
  const active = await photon.projectContext.resolveOptional()
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No projects found.',
    items: result.projects,
    lines: table(
      photon.output,
      ['NAME', 'ID', 'SLUG', 'ACTIVE', 'UPDATED'],
      result.projects.map((project) => [
        project.name,
        { style: 'cyan', text: project.projectId },
        project.slug,
        active?.projectId === project.projectId
          ? { style: 'yellow', text: '*' }
          : '',
        { style: 'dim', text: project.updatedAt }
      ])
    ),
    page: {
      command: context,
      inDocument: true,
      scope: { org: organizationId },
      token: result.nextPageToken
    }
  })
}

export const runCount: CommandRunner<ProjectCountParams> = async (context) => {
  const { photon } = context.extensions
  const result = await photon.projects.count(
    await resolveOrganizationId(photon),
    filterValues(context.values)
  )
  photon.output.success(
    result,
    `${result.count.toString()} project${result.count === 1 ? '' : 's'}`
  )
}

export const runCreate: CommandRunner<ProjectCreateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const usedOldFlag = context.values.use ?? false
  if (usedOldFlag) {
    photon.output.warning(
      renamedWarning(
        ['project', 'create', '--use'],
        ['project', 'create', '--link']
      )
    )
  }
  const link = (context.values.link ?? false) || usedOldFlag
  const name = validateProjectName(context.values.name)
  const slug = validateProjectSlug(context.values.slug)
  const organizationId = await resolveOrganizationId(photon)
  // The folder is saved before the wait, so a project whose billing setup
  // outlasts the wait, or whose wait Ctrl-C stops, is still linked.
  const {
    result: { project, saved }
  } = await photon.operations.execute(
    {
      activate: link,
      kind: 'project.create',
      name,
      organizationId,
      slug
    },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) => {
      const created = await photon.projects.create(
        organizationId,
        name,
        slug,
        idempotencyKey
      )
      const linked = link
        ? await saveForFolder(photon, created.project)
        : undefined
      if (
        context.values.wait === false ||
        !isProjectSetupPending(created.project)
      ) {
        return { project: created.project, saved: linked }
      }
      photon.output.progress(
        inert(
          `Created project ${created.project.name} (${created.project.projectId}). Waiting for Photon to set up its billing. Press Ctrl-C to stop waiting; the setup continues.`
        )
      )
      const ready = await photon.output.withLoading(
        `Setting up billing for project ${created.project.name}`,
        async () => await photon.projects.waitForBillingSetup(created),
        { nonInteractive: 'silent' }
      )
      return { project: ready, saved: linked }
    }
  )
  photon.output.success(
    link
      ? {
          project,
          ...(saved === undefined ? {} : savedProjectJson(saved))
        }
      : project,
    [
      photon.output.style('green', inert(`Created project ${project.name}.`)),
      ...projectDetails(photon.output, project),
      ...(saved === undefined ? [] : savedProjectLines(photon, saved)),
      ...(isProjectSetupPending(project)
        ? [
            '',
            inert(
              `Photon is still setting up billing for this project. To check it, run "${CLI_NAME} project view --project ${project.projectId}".`
            )
          ]
        : [])
    ]
  )
}

const saveForFolder = async (
  photon: ProjectCreateParams['extensions']['photon'],
  project: { organizationId: string; projectId: string }
): Promise<SavedProjectContext | undefined> => {
  try {
    return await photon.projectContext.activate(project)
  } catch {
    photon.output.warning(
      'The project was created, but Photon could not save it for this folder.'
    )
  }
}

export const runView: CommandRunner<ProjectViewParams> = async (context) => {
  const { photon } = context.extensions
  const selected = await photon.projectContext.resolve()
  const project = await photon.projects.get(selected.projectId)
  photon.output.success(project, projectDetails(photon.output, project))
}

export const runEdit: CommandRunner<ProjectEditParams> = async (context) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const changes = validateProjectChanges({
    ...(context.values.name === undefined ? {} : { name: context.values.name }),
    ...(context.values.slug === undefined ? {} : { slug: context.values.slug })
  })
  const selected = await photon.projectContext.resolve()
  const { result: project } = await photon.operations.execute(
    { kind: 'project.update', ...changes, projectId: selected.projectId },
    undefined,
    async () => await photon.projects.update(selected.projectId, changes)
  )
  photon.output.success(project, [
    photon.output.style('green', inert(`Updated project ${project.name}.`)),
    ...projectDetails(photon.output, project)
  ])
}

export const runDelete: CommandRunner<ProjectDeleteParams> = async (
  context
) => {
  const { photon } = context.extensions
  const projectId = context.values['project-id']
  const projectBeforeDelete = await photon.projects.get(projectId)
  // Deleting a project releases its dedicated iMessage lines. With --yes there
  // is no confirmation step, so the lines aren't read; otherwise a failed read
  // stops before confirming so the prompt can't hide a removal fee.
  const removalFees =
    context.values.yes === true
      ? undefined
      : await readRemovalFees(context, projectId)
  const confirmed = await confirmRiskyAction(context, {
    action: `delete project "${projectBeforeDelete.name}" (${projectId})`,
    ...(removalFees === undefined
      ? {}
      : { consequence: projectDeleteRemovalFeeConsequence(removalFees) }),
    typed: projectBeforeDelete.name
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  // DELETE answers 204 with no body (ENG-6328), so the result is the same
  // { deleted, projectId } a replay prints, and the name comes from the read
  // before the delete.
  const { result } = await photon.operations.execute(
    { kind: 'project.delete', projectId },
    undefined,
    async () => {
      await photon.projects.delete(projectId)
      return { deleted: true, projectId }
    }
  )
  try {
    await photon.projectContext.clearIfActive(projectId)
  } catch {
    photon.output.warning(
      'The project was deleted, but Photon could not remove the .photon/project.json that names it.'
    )
  }
  photon.output.success(
    result,
    photon.output.style(
      'green',
      inert(`Deleted project ${projectBeforeDelete.name}.`)
    )
  )
}

export const runCurrent: CommandRunner<ProjectCurrentParams> = async (
  context
) => {
  const { photon } = context.extensions
  const selected = await photon.projectContext.resolve()
  const project = await photon.projects.get(selected.projectId)
  photon.output.success(
    {
      project,
      source: selected.source,
      ...(selected.source === 'folder' ? { path: selected.path } : {})
    },
    [
      ...projectDetails(photon.output, project, 'Current project'),
      ...detail(photon.output, 'Selection', [
        { label: 'Source', value: selected.source },
        ...(selected.source === 'folder'
          ? [{ label: 'File', value: selected.path }]
          : [])
      ]).slice(1)
    ]
  )
}

export const runUse: CommandRunner<ProjectUseParams> = async (context) => {
  const { photon } = context.extensions
  const projectId = context.values['project-id']
  photon.output.warning(
    renamedWarning(['project', 'use'], ['link', '--project', projectId])
  )
  await linkProject(photon, projectId, context)
}

export const runClear: CommandRunner<ProjectClearParams> = async (context) => {
  const { photon } = context.extensions
  photon.output.warning(renamedWarning(['project', 'clear'], ['unlink']))
  await unlinkProject(photon)
}
