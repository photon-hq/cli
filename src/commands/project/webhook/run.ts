import type { CommandRunner } from 'gunshi'
import { nextStepLines } from '../../../core/output.ts'
import { inert, presentList, table } from '../../../core/presenter.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import {
  WEBHOOK_SIGNING_SECRET_WARNING,
  webhookDestinationCreationDetails,
  webhookDestinationDetails,
  webhookSigningSecretRotationDetails,
  withSafeWebhookSigningSecret
} from '../../../project/presenter.ts'
import type { WebhookDestinationChanges } from '../../../project/service.ts'
import {
  validatePagination,
  validateWebhookDestinationChanges,
  validateWebhookDestinationCreateInput,
  validateWebhookOverlapSeconds
} from '../../../project/validation.ts'
import {
  IGNORED_RETRY_IDEMPOTENCY_KEY_WARNING,
  warnIgnoredIdempotencyKey
} from '../../args.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type {
  WebhookApiVersionListParams,
  WebhookCreateParams,
  WebhookDeleteParams,
  WebhookEditParams,
  WebhookEventTypeListParams,
  WebhookListParams,
  WebhookRetryParams,
  WebhookRotateSecretParams,
  WebhookViewParams
} from './definition.ts'
import { resumeDeliveriesStep, webhookEditRefusal } from './edit-steps.ts'

export const runList: CommandRunner<WebhookListParams> = async (context) => {
  const { photon } = context.extensions
  const projectId = await resolveProjectId(photon)
  const result = await photon.projects.listWebhookDestinations(
    projectId,
    validatePagination(context.values.limit, context.values.pageToken)
  )
  presentList(photon.output, {
    document: result,
    emptyMessage: 'No webhook destinations found.',
    items: result.destinations,
    lines: table(
      photon.output,
      ['NAME', 'DESTINATION ID', 'STATUS', 'API VERSION', 'URL', 'UPDATED'],
      result.destinations.map((destination) => [
        destination.name,
        { style: 'cyan', text: destination.id },
        destination.status,
        destination.apiVersion,
        destination.url,
        { style: 'dim', text: destination.updatedAt }
      ])
    ),
    page: {
      command: context,
      inDocument: true,
      scope: { project: projectId },
      token: result.nextPageToken
    }
  })
}

export const runView: CommandRunner<WebhookViewParams> = async (context) => {
  const { photon } = context.extensions
  const destination = await photon.projects.getWebhookDestination(
    await resolveProjectId(photon),
    context.values['destination-id']
  )
  photon.output.success(
    destination,
    webhookDestinationDetails(photon.output, destination)
  )
}

export const runCreate: CommandRunner<WebhookCreateParams> = async (
  context
) => {
  const { photon } = context.extensions
  const input = validateWebhookDestinationCreateInput({
    allEvents: context.values.allEvents ?? false,
    apiVersion: context.values.apiVersion,
    ...(context.values.description === undefined
      ? {}
      : { description: context.values.description }),
    ...(context.values.event === undefined
      ? {}
      : { events: context.values.event }),
    name: context.values.name,
    status: context.values.status ?? 'enabled',
    url: context.values.url
  })
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `create webhook destination ${input.name} for ${input.url} in project ${projectId}`,
    ...(input.status === 'enabled'
      ? {
          consequence: 'Photon starts sending the selected events to that URL.'
        }
      : {}),
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { operationId, result } = await photon.operations.executeAwaitingOutput(
    {
      apiVersion: input.apiVersion,
      ...(input.description === undefined
        ? {}
        : { description: input.description }),
      enabledEvents: input.enabledEvents,
      kind: 'webhook-destination.create',
      name: input.name,
      projectId,
      status: input.status,
      url: input.url
    },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) => {
      const created = await photon.projects.createWebhookDestination(
        projectId,
        input,
        idempotencyKey
      )
      return withSafeWebhookSigningSecret('created', created)
    }
  )
  const human = webhookDestinationCreationDetails(photon.output, result)
  photon.output.warning(WEBHOOK_SIGNING_SECRET_WARNING)
  await photon.operations.deliverOutput(operationId, () =>
    photon.output.successAndFlush(result, human)
  )
}

// What an edit changes about deliveries. A disable says it in the words the
// webhooks contract gives `status: disabled`.
const editConsequence = (
  changes: WebhookDestinationChanges
): string | undefined => {
  if (changes.status === 'disabled') {
    return 'Disabling it stops deliveries; events produced while it is disabled are not delivered later.'
  }
  if (changes.url === undefined) {
    return
  }
  return changes.status === 'enabled'
    ? `Photon sends its events to ${changes.url} from now on.`
    : `While the destination is enabled, Photon sends its events to ${changes.url} from now on.`
}

export const runEdit: CommandRunner<WebhookEditParams> = async (context) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(photon.output, context.values.idempotencyKey)
  const destinationId = context.values['destination-id']
  const changes = validateWebhookDestinationChanges({
    allEvents: context.values.allEvents ?? false,
    ...(context.values.apiVersion === undefined
      ? {}
      : { apiVersion: context.values.apiVersion }),
    clearDescription: context.values.clearDescription ?? false,
    ...(context.values.description === undefined
      ? {}
      : { description: context.values.description }),
    ...(context.values.event === undefined
      ? {}
      : { events: context.values.event }),
    ...(context.values.name === undefined ? {} : { name: context.values.name }),
    ...(context.values.status === undefined
      ? {}
      : { status: context.values.status }),
    ...(context.values.url === undefined ? {} : { url: context.values.url })
  })
  const projectId = await resolveProjectId(photon)
  const consequence = editConsequence(changes)
  const confirmed = await confirmRiskyAction(context, {
    action: `update webhook destination ${destinationId} in project ${projectId}`,
    ...(consequence === undefined ? {} : { consequence }),
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result } = await photon.operations.execute(
    {
      changes,
      destinationId,
      kind: 'webhook-destination.update',
      projectId
    },
    undefined,
    async () => {
      try {
        return await photon.projects.updateWebhookDestination(
          projectId,
          destinationId,
          changes
        )
      } catch (error) {
        throw webhookEditRefusal({ changes, destinationId, projectId }, error)
      }
    }
  )
  photon.output.success(
    result,
    webhookDestinationDetails(
      photon.output,
      result,
      'Updated webhook destination'
    )
  )
  // A hint, so on stderr in both modes: the JSON document stays the API's.
  if (changes.status === 'disabled') {
    for (const line of nextStepLines([
      resumeDeliveriesStep(destinationId, projectId)
    ])) {
      photon.output.progress(inert(line))
    }
  }
}

export const runDelete: CommandRunner<WebhookDeleteParams> = async (
  context
) => {
  const { photon } = context.extensions
  const destinationId = context.values['destination-id']
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `delete webhook destination ${destinationId} from project ${projectId}`,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result } = await photon.operations.execute(
    { destinationId, kind: 'webhook-destination.delete', projectId },
    undefined,
    async () =>
      await photon.projects.deleteWebhookDestination(projectId, destinationId)
  )
  photon.output.success(result, [
    photon.output.style(
      'green',
      `Deleted webhook destination ${destinationId}.`
    ),
    ...webhookDestinationDetails(
      photon.output,
      result,
      'Deleted webhook destination'
    )
  ])
}

export const runRotateSecret: CommandRunner<WebhookRotateSecretParams> = async (
  context
) => {
  const { photon } = context.extensions
  const destinationId = context.values['destination-id']
  const overlapSeconds = validateWebhookOverlapSeconds(
    context.values.overlapSeconds
  )
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `rotate the signing secret for webhook destination ${destinationId}`,
    consequence: `The previous secret will remain valid for ${overlapSeconds.toString()} seconds.`,
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { operationId, result } = await photon.operations.executeAwaitingOutput(
    {
      destinationId,
      kind: 'webhook-signing-secret.rotate',
      overlapSeconds,
      projectId
    },
    context.values.idempotencyKey,
    async ({ idempotencyKey }) =>
      withSafeWebhookSigningSecret(
        'rotated',
        await photon.projects.rotateWebhookSigningSecret(
          projectId,
          destinationId,
          overlapSeconds,
          idempotencyKey
        ),
        { destinationId, projectId }
      )
  )
  const human = webhookSigningSecretRotationDetails(
    photon.output,
    destinationId,
    result
  )
  photon.output.warning(WEBHOOK_SIGNING_SECRET_WARNING)
  await photon.operations.deliverOutput(operationId, () =>
    photon.output.successAndFlush(result, human)
  )
}

export const runApiVersionList: CommandRunner<
  WebhookApiVersionListParams
> = async (context) => {
  const { photon } = context.extensions
  const catalog = await photon.projects.listWebhookApiVersions(
    await resolveProjectId(photon)
  )
  presentList(photon.output, {
    document: catalog,
    emptyMessage: 'No webhook API versions found.',
    items: catalog.apiVersions,
    lines: table(
      photon.output,
      ['VERSION', 'STATUS', 'SELECTABLE'],
      catalog.apiVersions.map((apiVersion) => [
        { style: 'cyan', text: apiVersion.apiVersion },
        apiVersion.status,
        apiVersion.selectable ? 'yes' : 'no'
      ])
    )
  })
}

export const runEventTypeList: CommandRunner<
  WebhookEventTypeListParams
> = async (context) => {
  const { photon } = context.extensions
  const catalog = await photon.projects.listWebhookEventTypes(
    await resolveProjectId(photon),
    context.values['api-version']
  )
  presentList(photon.output, {
    document: catalog,
    emptyMessage: 'No webhook event types found.',
    items: catalog.events,
    lines: table(
      photon.output,
      ['TYPE', 'AUDIENCE', 'DESCRIPTION', 'SCHEMA'],
      catalog.events.map((event) => [
        { style: 'cyan', text: event.type },
        event.audience,
        event.description,
        event.schemaUrl
      ])
    )
  })
}

export const runRetry: CommandRunner<WebhookRetryParams> = async (context) => {
  const { photon } = context.extensions
  warnIgnoredIdempotencyKey(
    photon.output,
    context.values.idempotencyKey,
    IGNORED_RETRY_IDEMPOTENCY_KEY_WARNING
  )
  const destinationId = context.values['destination-id']
  const { eventId } = context.values
  const projectId = await resolveProjectId(photon)
  const confirmed = await confirmRiskyAction(context, {
    action: `retry the delivery of event ${eventId} to webhook destination ${destinationId} in project ${projectId}`,
    consequence:
      "Photon sends it to the destination's URL now, ahead of its backoff.",
    scope: { project: projectId }
  })
  if (!confirmed) {
    cancelled(photon)
    return
  }
  const { result } = await photon.operations.execute(
    { destinationId, eventId, kind: 'webhook-delivery.retry', projectId },
    undefined,
    async () =>
      await photon.projects.retryWebhookDelivery(
        projectId,
        destinationId,
        eventId
      )
  )
  photon.output.success(result, [
    photon.output.style(
      'green',
      inert(
        `Photon is retrying the delivery of event ${eventId} to webhook destination ${destinationId}.`
      )
    ),
    photon.output.style(
      'dim',
      "This starts the attempt. It doesn't mean the event was delivered."
    )
  ])
}
