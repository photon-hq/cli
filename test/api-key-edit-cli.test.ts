import { ApiError } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type { UpdateProjectApiKeyOutput } from '#sdk-operations'
import { IGNORED_IDEMPOTENCY_KEY_WARNING } from '../src/commands/args.ts'
import { CLI_NAME } from '../src/meta.ts'
import type { ProjectScope } from '../src/project/service.ts'
import type { Declared } from './golden/support.ts'
import { photonKey } from './key-support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const API_KEY_ID = photonKey('sk', '01h455vb4pex5vsknk084sn02q')
const FULL_KEY = `${API_KEY_ID}_private-key-material`

const updated = {
  apiKeyId: API_KEY_ID,
  createdAt: '2026-07-31T18:00:00.000Z',
  createdByAccountId: 'pho_acc_00000000000000000000000002',
  expiresAt: null,
  managedBy: null,
  name: 'Deploy key',
  permissions: ['insights:read', 'project:read'],
  permissionsUpdatedAt: '2026-08-01T18:00:00.000Z',
  projectId: PROJECT_ID,
  revokedAt: null
} satisfies Declared<UpdateProjectApiKeyOutput>

const project = () => {
  const updateProjectApiKey = vi.fn<ProjectScope['updateProjectApiKey']>(() =>
    Promise.resolve(updated)
  )
  return { scope: asProjectScope({ updateProjectApiKey }), updateProjectApiKey }
}

const edit = (apiKeyId: string, ...args: string[]) => [
  'project',
  'api-key',
  'edit',
  apiKeyId,
  ...args,
  '--project',
  PROJECT_ID
]

describe('project api-key edit', () => {
  test('sends the complete new list of permissions without asking, since the change is an update and not open-world', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(
      edit(
        API_KEY_ID,
        '--permission',
        'project:read',
        '--permission',
        'insights:read'
      )
    )

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(updated)
    expect(mocks.updateProjectApiKey).toHaveBeenCalledWith(
      {
        body: { permissions: ['insights:read', 'project:read'] },
        path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('still takes --idempotency-key, says on stderr that it is ignored, and sends no key of its own', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(
      edit(
        API_KEY_ID,
        '--permission',
        'project:read',
        '--idempotency-key',
        'api-key-edit-1'
      )
    )

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe(`Warning: ${IGNORED_IDEMPOTENCY_KEY_WARNING}\n`)
    expect(JSON.parse(result.stdout)).toEqual(updated)
    expect(mocks.updateProjectApiKey).toHaveBeenCalledWith(
      {
        body: { permissions: ['project:read'] },
        path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('says which key it changed and the permissions it has now', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const text = await terminalInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID, '--permission', 'project:read'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain(
      `Updated the permissions of API key ${API_KEY_ID}.\n`
    )
    expect(text.stdout).toContain('insights:read, project:read')
  })

  test('renames the key with --name alone, sending only the name', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const text = await terminalInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID, '--name', 'Deploy key'))

    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toContain(`Updated API key ${API_KEY_ID}.\n`)
    expect(mocks.updateProjectApiKey).toHaveBeenCalledWith(
      {
        body: { name: 'Deploy key' },
        path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('sends the name and the new list of permissions in one request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID, '--name', 'Deploy key', '--permission', 'project:read'))

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(updated)
    expect(mocks.updateProjectApiKey).toHaveBeenCalledWith(
      {
        body: { name: 'Deploy key', permissions: ['project:read'] },
        path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
      },
      undefined
    )
  })

  test('asks for --name or --permission before any request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID))

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: 'Pass --name, --permission, or both to edit the API key.'
      }
    })
    expect(mocks.updateProjectApiKey).not.toHaveBeenCalled()
  })

  test('replays a failed rename with the same body', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const updateProjectApiKey = vi
      .fn<ProjectScope['updateProjectApiKey']>()
      .mockRejectedValueOnce(
        new ApiError('service unavailable', {
          body: { code: 'PROJECTS_UNAVAILABLE' },
          headers: new Headers(),
          operationId: 'updateProjectApiKey',
          requestId: 'req_api_key_edit_test',
          status: 503
        })
      )
      .mockResolvedValue(updated)
    const invoke = cliInvoker(
      configDirectory,
      asProjectScope({ updateProjectApiKey })
    )

    const failed = await invoke(edit(API_KEY_ID, '--name', 'Deploy key'))
    const { operationId } = (
      JSON.parse(failed.stdout) as { error: { operationId: string } }
    ).error
    const replayed = await invoke(['operation', 'replay', operationId, '--yes'])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout).result).toEqual(updated)
    expect(updateProjectApiKey.mock.calls).toEqual([
      [
        {
          body: { name: 'Deploy key' },
          path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
        },
        undefined
      ],
      [
        {
          body: { name: 'Deploy key' },
          path: { apiKeyId: API_KEY_ID, projectId: PROJECT_ID }
        },
        undefined
      ]
    ])
  })

  test('refuses a full API key before any request, with the secret left out of its next step', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit(FULL_KEY, '--permission', 'project:read'))

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: 'The value is a full API key. Only its ID is accepted.',
        next: [
          {
            description: 'Change the key by its ID',
            run: `${CLI_NAME} project api-key edit ${API_KEY_ID} --permission project:read --project ${PROJECT_ID} --json`
          },
          {
            description: 'List the API key IDs',
            run: `${CLI_NAME} project api-key list`
          }
        ]
      }
    })
    expect(`${result.stdout}${result.stderr}`).not.toContain(
      'private-key-material'
    )
    expect(mocks.updateProjectApiKey).not.toHaveBeenCalled()
  })

  test('sends a permission the CLI does not know for Photon to judge', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID, '--permission', 'project:everything'))

    expect(result.exitCodes).toEqual([])
    expect(mocks.updateProjectApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { permissions: ['project:everything'] }
      }),
      undefined
    )
  })
})
