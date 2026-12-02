import { ApiError } from '@photon-ai/api'
import { afterEach, describe, expect, test } from 'vitest'
import { API_ORIGIN } from '../src/auth/constants.ts'
import { AuthRepository } from '../src/auth/storage/repository.ts'
import { CliError } from '../src/core/errors.ts'
import { normalizeSdkError } from '../src/core/sdk-error.ts'
import { CLI_NAME } from '../src/meta.ts'
import { OperationRepository } from '../src/operation/repository.ts'
import { OperationService } from '../src/operation/service.ts'
import type { GeneratedIntent } from '../src/operation/types.ts'
import { createAuthenticatedConfig, TEST_NOW } from './project-test-support.ts'

const projectId = 'pho_prj_00000000000000000000000001'
const destinationId = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const CHECK =
  'Check whether the change took effect before you run the command again'
const VIEW = `${CLI_NAME} project webhook destination view ${destinationId} --project ${projectId}`

const removals: (() => Promise<void>)[] = []

afterEach(async () => {
  await Promise.all(removals.splice(0).map(async (remove) => await remove()))
})

const deleteDestination = (
  replayPolicy: GeneratedIntent['replayPolicy']
): GeneratedIntent => ({
  apiOperation: 'deleteWebhookDestination',
  command: 'project webhook destination delete',
  kind: 'generated',
  projectId,
  replayPolicy,
  request: { path: { destinationId, projectId } }
})

const lostConnection = () =>
  Promise.reject(
    new CliError('API_CONNECTION_ERROR', 'Photon could not be reached.', {
      retryable: true
    })
  )

const REMEDIATION =
  'Read the project until its billingInitialization is completed or unknown, then send the request again.'

const projectInitializing = () =>
  Promise.reject(
    normalizeSdkError(
      new ApiError('HTTP 409', {
        body: {
          code: 'PROJECT_INITIALIZING',
          detail: "the project's billing is still being set up",
          remediation: { action: REMEDIATION },
          status: 409,
          title: 'Project Initializing',
          type: 'https://photon.codes/docs/problems/project-initializing'
        },
        headers: new Headers({ 'retry-after': '5' }),
        operationId: 'deleteWebhookDestination',
        status: 409
      })
    )
  )

const journal = async () => {
  const authenticated = await createAuthenticatedConfig()
  removals.push(authenticated.remove)
  const repository = new OperationRepository({
    apiOrigin: API_ORIGIN,
    authRepository: new AuthRepository({
      configDirectory: authenticated.configDirectory,
      platform: 'linux'
    }),
    now: () => TEST_NOW
  })
  const service = new OperationService({
    ...({} as ConstructorParameters<typeof OperationService>[0]),
    now: () => TEST_NOW,
    repository
  })
  return { repository, service }
}

const failureOf = async (promise: Promise<unknown>): Promise<CliError> => {
  const error: unknown = await promise.then(
    () => undefined,
    (reason: unknown) => reason
  )
  if (!(error instanceof CliError)) {
    throw new Error('The write did not fail with a CliError.')
  }
  return error
}

describe('a write that ends with an unknown outcome', () => {
  test('is checked with the command that shows what it changes when it cannot be replayed', async () => {
    const { repository, service } = await journal()

    const error = await failureOf(
      service.execute(deleteDestination('none'), undefined, lostConnection, {
        check: VIEW
      })
    )
    expect(error).toMatchObject({
      code: 'API_CONNECTION_ERROR',
      next: [{ description: CHECK, run: VIEW }],
      replayable: false
    })
    const record = await repository.get(String(error.operationId))
    expect(record).toMatchObject({
      failure: { remediation: [`${CHECK}: ${VIEW}`] },
      replayable: false,
      status: 'outcome-unknown'
    })
  })

  test('is checked without a command when no command shows what it changes', async () => {
    const { service } = await journal()

    const error = await failureOf(
      service.execute(deleteDestination('none'), undefined, lostConnection)
    )
    expect(error.next).toEqual([{ description: CHECK }])
  })

  test('keeps the replay step when it can be replayed', async () => {
    const { service } = await journal()

    const error = await failureOf(
      service.execute(deleteDestination('natural'), undefined, lostConnection, {
        check: VIEW
      })
    )
    expect(error).toMatchObject({ replayable: true })
    expect(error.next).toEqual([
      {
        description: 'Replay the operation',
        run: `${CLI_NAME} operation replay ${String(error.operationId)}`
      }
    ])
  })
})

describe('a write that Photon refuses while the project is set up', () => {
  test('keeps the remediation, can be replayed, and stays in the journal', async () => {
    const { repository, service } = await journal()

    const error = await failureOf(
      service.execute(
        deleteDestination('natural'),
        undefined,
        projectInitializing
      )
    )
    expect(error).toMatchObject({
      code: 'PROJECT_INITIALIZING',
      replayable: true,
      retryAfterSeconds: 5,
      retryable: true
    })
    expect(error.next).toEqual([
      { description: REMEDIATION },
      {
        description: 'Replay the operation',
        run: `${CLI_NAME} operation replay ${String(error.operationId)}`
      }
    ])
    expect(await repository.get(String(error.operationId))).toMatchObject({
      replayable: true,
      status: 'failed'
    })
  })
})
