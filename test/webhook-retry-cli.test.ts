import { Readable } from 'node:stream'
import { describe, expect, test, vi } from 'vitest'
import type { RetryWebhookDeliveryOutput } from '#sdk-operations'
import type { ReadableInput } from '../src/core/input.ts'
import type { ProjectScope } from '../src/project/service.ts'
import type { Declared } from './golden/support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const DESTINATION_ID = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const EVENT_ID = 'evt_01h455vb4pex5vsknk084sn02q'
const ARGS = [
  'project',
  'webhook',
  'retry',
  DESTINATION_ID,
  '--event-id',
  EVENT_ID,
  '--project',
  PROJECT_ID
]

const retried = {
  destinationId: DESTINATION_ID,
  eventId: EVENT_ID
} satisfies Declared<RetryWebhookDeliveryOutput>

const project = () => {
  const retryWebhookDelivery = vi.fn<ProjectScope['retryWebhookDelivery']>(() =>
    Promise.resolve(retried)
  )
  return {
    retryWebhookDelivery,
    scope: asProjectScope({ retryWebhookDelivery })
  }
}

const terminal = (answer: string): ReadableInput => {
  const stdin = Readable.from([answer]) as ReadableInput
  stdin.isTTY = true
  return stdin
}

const ACTION = `retry the delivery of event ${EVENT_ID} to webhook destination ${DESTINATION_ID} in project ${PROJECT_ID}`
const CONSEQUENCE =
  "Photon sends it to the destination's URL now, ahead of its backoff."

describe('project webhook retry', () => {
  test('without a terminal or --yes fails with CONFIRMATION_REQUIRED and retries nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(configDirectory, mocks.scope)(ARGS)

    expect(result.exitCodes).toEqual([2])
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail: expect.stringContaining(CONSEQUENCE),
        message: `This would ${ACTION}. Confirm it with --yes.`
      }
    })
    expect(mocks.retryWebhookDelivery).not.toHaveBeenCalled()
  })

  test('at a terminal asks first and retries only on yes', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const declinedMocks = project()

    const declined = await terminalInvoker(
      configDirectory,
      declinedMocks.scope,
      {
        stdin: terminal('n\n')
      }
    )(ARGS)

    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toContain(
      `Retry the delivery of event ${EVENT_ID} to webhook destination ${DESTINATION_ID} in project ${PROJECT_ID}? ${CONSEQUENCE} [y/N] Cancelled.\n`
    )
    expect(declinedMocks.retryWebhookDelivery).not.toHaveBeenCalled()

    const acceptedMocks = project()
    const accepted = await terminalInvoker(
      configDirectory,
      acceptedMocks.scope,
      {
        stdin: terminal('y\n')
      }
    )(ARGS)

    expect(accepted.exitCodes).toEqual([])
    expect(accepted.stdout).toBe(
      `Photon is retrying the delivery of event ${EVENT_ID} to webhook destination ${DESTINATION_ID}.\nThis starts the attempt. It doesn't mean the event was delivered.\n`
    )
    expect(acceptedMocks.retryWebhookDelivery).toHaveBeenCalledTimes(1)
  })

  test('with --yes retries, sending no idempotency key', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = project()

    const result = await cliInvoker(
      configDirectory,
      mocks.scope
    )([...ARGS, '--yes'])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(retried)
    expect(mocks.retryWebhookDelivery).toHaveBeenCalledWith(
      {
        body: { eventId: EVENT_ID },
        path: { destinationId: DESTINATION_ID, projectId: PROJECT_ID }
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
    )([...ARGS, '--yes', '--idempotency-key', 'retry-1'])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe(
      'Warning: "--idempotency-key" is ignored: Photon takes no idempotency key for a delivery retry, so a repeat can start another attempt.\n'
    )
    expect(JSON.parse(result.stdout)).toEqual(retried)
    expect(mocks.retryWebhookDelivery).toHaveBeenCalledWith(
      {
        body: { eventId: EVENT_ID },
        path: { destinationId: DESTINATION_ID, projectId: PROJECT_ID }
      },
      undefined
    )
  })
})
