import { ApiError } from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { UpdateProjectOutput } from '#sdk-operations'
import type { ProjectScope } from '../src/project/service.ts'
import type { Declared } from './golden/support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'

const updated = {
  agentProfile: {
    avatarUrl: 'https://images.example.test/avatar.png',
    firstName: 'Photon',
    lastName: null
  },
  createdAt: '2026-07-31T18:00:00.000Z',
  deletedAt: null,
  managedBy: null,
  name: 'Alpha',
  organizationId: 'pho_org_00000000000000000000000001',
  projectId: PROJECT_ID,
  slug: 'alpha-renamed',
  updatedAt: '2026-08-01T18:00:00.000Z'
} satisfies Declared<UpdateProjectOutput>

const unavailable = (): ApiError =>
  new ApiError('service unavailable', {
    body: {
      code: 'PROJECTS_UNAVAILABLE',
      detail: 'The project service returned a temporary server error.'
    },
    headers: new Headers(),
    operationId: 'updateProject',
    requestId: 'req_project_edit_test',
    status: 503
  })

const project = (
  update = vi.fn<ProjectScope['update']>(() => Promise.resolve(updated))
) => ({
  scope: asProjectScope({ update }),
  update
})

const edit = (...args: string[]) => [
  'project',
  'edit',
  ...args,
  '--project',
  PROJECT_ID
]

afterEach(() => {
  process.exitCode = undefined
})

describe('project edit', () => {
  test('changes the slug alone, sending only the slug', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit('--slug', 'alpha-renamed'))

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(updated)
    expect(mocks.update).toHaveBeenCalledWith(
      { body: { slug: 'alpha-renamed' }, path: { projectId: PROJECT_ID } },
      undefined
    )
  })

  test('changes the name and the slug in one request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const text = await terminalInvoker(
      configDirectory,
      mocks.scope
    )(edit('--name', 'Alpha', '--slug', 'alpha-renamed'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain('Updated project Alpha.\n')
    expect(text.stdout).toContain('alpha-renamed')
    expect(mocks.update).toHaveBeenCalledWith(
      {
        body: { name: 'Alpha', slug: 'alpha-renamed' },
        path: { projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('refuses a slug the contract does not allow before any request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit('--slug', 'Alpha_Renamed'))

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test('asks for --name or --slug before any request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(configDirectory, mocks.scope)(edit())

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: 'Pass --name, --slug, or both to edit the project.'
      }
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  test('replays a failed slug change with the same body and no key', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project(
      vi
        .fn<ProjectScope['update']>()
        .mockRejectedValueOnce(unavailable())
        .mockResolvedValue(updated)
    )
    const invoke = cliInvoker(configDirectory, mocks.scope)

    const failed = await invoke(edit('--slug', 'alpha-renamed'))
    const { operationId } = (
      JSON.parse(failed.stdout) as { error: { operationId: string } }
    ).error
    const replayed = await invoke(['operation', 'replay', operationId, '--yes'])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout).result).toEqual(updated)
    expect(mocks.update).toHaveBeenCalledTimes(2)
    for (const call of mocks.update.mock.calls) {
      expect(call).toEqual([
        { body: { slug: 'alpha-renamed' }, path: { projectId: PROJECT_ID } },
        undefined
      ])
    }
  })
})
