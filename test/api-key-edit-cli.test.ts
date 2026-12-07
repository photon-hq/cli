import type { UpdateProjectApiKeyOutput } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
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
  apiKey: {
    apiKeyId: API_KEY_ID,
    createdAt: '2026-07-31T18:00:00.000Z',
    createdByAccountId: 'pho_acc_00000000000000000000000002',
    expiresAt: null,
    name: 'Deploy key',
    permissions: ['insights:read', 'project:read'],
    permissionsUpdatedAt: '2026-08-01T18:00:00.000Z',
    projectId: PROJECT_ID,
    revokedAt: null
  }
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
  test('sends the complete new list of permissions without asking, since the change is neither destructive nor open-world', async () => {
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

  test('rejects a permission the CLI does not know before any request', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )(edit(API_KEY_ID, '--permission', 'project:everything'))

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(mocks.updateProjectApiKey).not.toHaveBeenCalled()
  })
})
