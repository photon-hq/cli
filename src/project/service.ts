import { randomUUID } from 'node:crypto'
import type { RawResponse, RequestOptions } from '@photon-ai/api'
import { ApiError } from '@photon-ai/api'
import type {
  CancelOperationOutput,
  ChangeProjectSubscriptionPlanOutput,
  CommitWhatsappLineProfilePictureOutput,
  CountProjectsOutput,
  CreateProjectApiKeyOutput,
  CreateProjectOutput,
  CreateSharedLineAssignmentOutput,
  CreateWebhookDestinationInput,
  CreateWebhookDestinationOutput,
  DeleteProjectOutput,
  DeleteWebhookDestinationOutput,
  GetAgentProfileOutput,
  GetOperationOutput,
  GetProjectApiKeyOutput,
  GetProjectBillingOperationOutput,
  GetProjectBillingUsageOutput,
  GetProjectImessagePlatformOutput,
  GetProjectOutput,
  GetResourceOutput,
  GetSharedLineAssignmentOutput,
  GetWebhookDestinationOutput,
  GetWhatsappBusinessAccountOutput,
  ListBillingPlansOutput,
  ListEmailRecommendationsOutput,
  ListOperationsOutput,
  ListOrganizationInvoicesOutput,
  ListProjectApiKeysOutput,
  ListProjectPlatformsOutput,
  ListProjectSubscriptionsOutput,
  ListProjectsOutput,
  ListResourcesOutput,
  ListSharedLineAssignmentsOutput,
  ListWebhookApiVersionsOutput,
  ListWebhookDestinationsOutput,
  ListWebhookEventTypesOutput,
  PhotonNamespaces,
  PhotonRawNamespaces,
  PreviewProjectBillingChangeOutput,
  QueryEventsInput,
  QueryEventsOutput,
  RetryWebhookDeliveryOutput,
  RevokeProjectApiKeyOutput,
  RotateWebhookSigningSecretOutput,
  UpdateAgentProfileOutput,
  UpdateProjectApiKeyOutput,
  UpdateProjectOutput,
  UpdateWebhookDestinationInput,
  UpdateWebhookDestinationOutput,
  UploadAttachmentOutput
} from '#sdk-operations'
import { ListEmailRecommendationsOutputSchema } from '#sdk-operations'
import type { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import { type PollClock, systemPollClock } from '../auth/device-flow.ts'
import {
  type AvatarFile,
  PROFILE_PICTURE_IMAGE,
  prepareAvatarFile,
  uploadAvatarFile
} from '../core/avatar.ts'
import {
  argumentValidationError,
  CliError,
  copyCliError,
  normalizeCliError
} from '../core/errors.ts'
import {
  MAXIMUM_PAGINATION_LIMIT,
  MAXIMUM_PAGINATION_PAGES,
  type Page,
  type PaginatedEnvelope,
  type PaginatedEnvelopeRequest,
  type PaginationOptions,
  type PaginationProtocol,
  paginateEnvelope
} from '../core/pagination.ts'
import { ID_FORMATS } from '../core/photon-id.ts'
import { pollUntilSettled } from '../core/poll.ts'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../core/request.ts'
import {
  apiProtocolError,
  normalizeSdkError,
  responseBody
} from '../core/sdk-error.ts'
import { CLI_NAME } from '../meta.ts'
import {
  type AgentProfileAvatar,
  type ApiKeyPermission,
  agentAvatarResult,
  type SmsPurchaseInput
} from './api-contract.ts'
import {
  type EmailDomainAutomaticSetup,
  type EmailDomainDnsRecord,
  type EmailDomainVerificationSnapshot,
  selectEmailDomainOperationDetail
} from './email-domain.ts'
import {
  selectTelegramProvisionInProgress,
  selectTelegramSetupUrl,
  TELEGRAM_ABILITY,
  TELEGRAM_BOT_RESOURCE_TYPE,
  TELEGRAM_PROVISION_IN_PROGRESS_CODE
} from './telegram.ts'

export type ProjectScope = PhotonNamespaces['projects']
export type EventQuery = QueryEventsInput['body']
export type ProjectRawScope = PhotonRawNamespaces['projects']
/**
 * The operations the service calls through a client that doesn't validate
 * responses strictly, because it reads their responses as a tolerant reader
 * and checks what it reads itself.
 */
export interface ProjectTolerantScope {
  readonly agentProfile: Pick<
    ProjectScope['agentProfile'],
    'commitAvatar' | 'resetAvatar'
  >
  readonly platforms: Pick<
    ProjectScope['platforms'],
    'listEmailRecommendations'
  >
}
// Project collections and project billing mutations live under the project's
// organization.
export type ProjectOrganizationScope = Pick<
  PhotonNamespaces['organizations'],
  'billing' | 'projects'
>
export type ProjectOrganizationRawScope = Pick<
  PhotonRawNamespaces['organizations'],
  'projects'
>

/**
 * A created project, and how long to wait before reading it again while
 * Photon sets up its billing.
 */
export interface CreatedProject {
  readonly project: NonNullable<CreateProjectOutput>
  /** The create's Retry-After in seconds, and at least 1. */
  readonly retryAfterSeconds: number
}

export interface ProjectFilters {
  createdAfter?: string
  createdBefore?: string
  search?: string
}

export interface AgentProfileChanges {
  firstName?: string
  lastName?: null | string
}

export interface ProjectChanges {
  name?: string
  slug?: string
}

export interface ApiKeyChanges {
  name?: string
  permissions?: ApiKeyPermission[]
}

export interface SharedLineAssignmentInput {
  email?: string
  firstName?: string
  lastName?: string
  phoneNumber: string
}

export interface ProjectApiKeyInput {
  expiresAt?: string
  name: string
  permissions: ApiKeyPermission[]
}

export type WebhookDestinationChanges = UpdateWebhookDestinationInput['body']

interface ProjectServiceOptions {
  clock?: PollClock
  fetch?: typeof globalThis.fetch
  organizationRawScope?: ProjectOrganizationRawScope
  organizationScope: ProjectOrganizationScope
  random?: () => number
  rawScope?: ProjectRawScope
  request: AuthenticatedRequest
  scope: ProjectScope
  signal?: AbortSignal
  timeoutMs?: number
  /** The scope's tolerant operations; the scope's own when it's left out. */
  tolerantScope?: ProjectTolerantScope
}

const PROJECT_RESOURCE_PAGE_SIZE_LIMIT = 100
const INVOICE_PAGE_SIZE_LIMIT = 100
const RESOURCE_OPERATION_PAGE_SIZE_LIMIT = 200
const RESOURCE_PAGE_SIZE_LIMIT = 200
const SHARED_LINE_ASSIGNMENT_PAGE_SIZE_LIMIT = 200
const DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS = 5
const WHATSAPP_SENDER_POLL_INTERVAL_MS = 5000
const WHATSAPP_SENDER_WAIT_TIMEOUT_MS = 10 * 60 * 1000
const WHATSAPP_VERIFICATION_DEADLINE_MS = 2 * 60 * 1000
const WHATSAPP_VERIFICATION_DELAYS_MS = [2000, 4000, 8000, 10_000] as const
const E164_PHONE_NUMBER_FORMATTING_PATTERN = /[\s().-]/gu
const E164_PHONE_NUMBER_PATTERN = /^\+[1-9]\d{1,14}$/u
const META_PHONE_NUMBER_ID_PATTERN = /^\d+$/u
const META_WABA_ID_PATTERN = ID_FORMATS.metaWaba.pattern
const EMAIL_DOMAIN_OPERATION_RETRY_AFTER_SECONDS = 10
// The interval the project service sends with a 202, for one that sends none.
const PROJECT_SETUP_RETRY_AFTER_SECONDS = 2
// A Retry-After of 0 would read the project again at once, for two minutes.
const PROJECT_SETUP_MIN_RETRY_AFTER_SECONDS = 1
const PROJECT_SETUP_WAIT_TIMEOUT_MS = 2 * 60 * 1000
// The interval the attachments API sends with ATTACHMENT_NOT_READY, for one
// that sends none, and how long a download waits for the file to be ready.
const ATTACHMENT_READY_RETRY_AFTER_SECONDS = 5
const ATTACHMENT_READY_WAIT_TIMEOUT_MS = 2 * 60 * 1000
const RETRY_AFTER_SECONDS_PATTERN = /^\d+$/u
const WHATSAPP_QUALITY_RATINGS = ['GREEN', 'RED', 'UNKNOWN', 'YELLOW'] as const
const WHATSAPP_QUALITY_RATING_SET: ReadonlySet<string> = new Set(
  WHATSAPP_QUALITY_RATINGS
)

/** An Attachment's bytes, and the media type Photon served them with. */
export interface AttachmentContent {
  readonly bytes: Uint8Array
  readonly contentType: string
}

type AttachmentDownloadAttempt =
  | (AttachmentContent & { readonly ready: true })
  | { readonly ready: false; readonly retryAfterSeconds: number }

export type WhatsappBusinessQualityRating =
  (typeof WHATSAPP_QUALITY_RATINGS)[number]

// A billing operation runs until it succeeds or fails. One that requires
// action waits for a person to confirm its payment, and settles once they do.
export const isBillingOperationInProgress = (status: string): boolean => {
  const normalized = status.toUpperCase()
  return (
    normalized === 'PENDING' ||
    normalized === 'RUNNING' ||
    normalized === 'REQUIRES_ACTION'
  )
}

export type BillingOperation = NonNullable<GetProjectBillingOperationOutput>
type PendingBillingOperation = Extract<
  BillingOperation,
  { status: 'pending' | 'requires_action' }
>
export type SettledBillingOperation = Exclude<
  BillingOperation,
  PendingBillingOperation
>
export type BillingPaymentAction = NonNullable<
  Extract<BillingOperation, { status: 'requires_action' }>['nextAction']
>
export type ProjectSubscription =
  NonNullable<ListProjectSubscriptionsOutput>['subscriptions'][number]
export type BillingPlan = NonNullable<ListBillingPlansOutput>['plans'][number]
export const subscriptionNotFound = (category: string): CliError =>
  new CliError(
    'BILLING_SUBSCRIPTION_NOT_FOUND',
    `The project holds no ${category} subscription.`,
    {
      next: [
        {
          description: "List the project's subscriptions",
          run: `${CLI_NAME} project billing subscription list`
        }
      ]
    }
  )

const isPendingBillingOperation = (
  operation: BillingOperation
): operation is PendingBillingOperation =>
  isBillingOperationInProgress(operation.status)

export interface WhatsappBusinessNumberDetail {
  account: { wabaId: string }
  displayName?: string
  displayNameStatus?: string
  phoneNumber: string
  phoneNumberId: string
  qualityRating: WhatsappBusinessQualityRating
  voipResourceId?: string
}

export interface WhatsappBusinessNumber {
  abilities: string[]
  createdAt: string
  detail: WhatsappBusinessNumberDetail
  id: string
  projectId: string
  retiredAt?: string
  state: string
  type: string
  updatedAt: string
}

export type WhatsappBusinessAccount =
  NonNullable<GetWhatsappBusinessAccountOutput>

export interface WhatsappBusinessAccountList {
  accounts: WhatsappBusinessAccount[]
  nextPageToken?: string
}

// A sender as Photon sends it, and the same sender checked, with its phone
// number normalized, for text.
export interface WhatsappBusinessSender {
  resource: PlatformResource
  sender: WhatsappBusinessNumber
}

// Photon's page of active senders as it sends it, and the same senders
// checked.
export interface WhatsappBusinessNumberList {
  response: NonNullable<ListResourcesOutput>
  senders: WhatsappBusinessSender[]
}

export interface WhatsappBusinessSenderProvisioning {
  response: OperationWithResource
  sender: WhatsappBusinessNumber
}

export interface WhatsappVoipNumber {
  displayPhoneNumber: string
  resource: PlatformResource
}

export interface WhatsappBusinessVerificationCode {
  code: string
  receivedAt: string
}

export interface WhatsappSenderConnectionResult extends WhatsappBusinessSender {
  matchesExpectedNumber: boolean
}

export interface EmailDomainConnection {
  automaticSetup?: EmailDomainAutomaticSetup
  dnsRecords: EmailDomainDnsRecord[]
  response: NonNullable<GetOperationOutput>
}

export type OperationWithResource = NonNullable<GetOperationOutput> & {
  resource: PlatformResource
}

export interface TelegramBotConnection {
  response: NonNullable<GetOperationOutput>
  // True when the project already had an unfinished setup and this call
  // continued it instead of starting another.
  resumed: boolean
  setupUrl?: string
}

export interface EmailDomainDnsInspection {
  automaticSetup?: EmailDomainAutomaticSetup
  dnsRecords: EmailDomainDnsRecord[]
  response: NonNullable<GetOperationOutput>
  verification?: EmailDomainVerificationSnapshot
}

const automaticEmailDomainSetupResult = (
  automaticSetup: EmailDomainAutomaticSetup | undefined
): { automaticSetup?: EmailDomainAutomaticSetup } =>
  automaticSetup === undefined ? {} : { automaticSetup }

export type PlatformAbility =
  | 'email'
  | 'imessage'
  | 'pstn_voice'
  | 'sms'
  | 'telegram'
  | 'whatsapp_business'
export type PlatformResource =
  NonNullable<ListResourcesOutput>['resources'][number]
export type ProvisioningOperation =
  NonNullable<ListOperationsOutput>['operations'][number]
export type ResourceOperation = NonNullable<GetOperationOutput>['operation']

export type PlatformResourceList = NonNullable<ListResourcesOutput> & {
  provisioning: ProvisioningOperation[]
}

export type AcceptedOperationCallback = (operationId: string) => Promise<void>

interface AcceptedOperation {
  operation: ResourceOperation
  retryAfterSeconds: number
  status: number
}

const RESOURCE_OPERATION_PENDING_STATES = new Set(['pending', 'running'])

export const isResourceOperationInProgress = (state: string): boolean =>
  RESOURCE_OPERATION_PENDING_STATES.has(state.toLowerCase())

const telegramBotConnection = (
  result: NonNullable<GetOperationOutput>,
  resumed: boolean
): TelegramBotConnection => {
  const setupUrl = isResourceOperationInProgress(result.operation.state)
    ? selectTelegramSetupUrl(result.operation.detail)
    : undefined
  return {
    response: result,
    resumed,
    ...(setupUrl === undefined ? {} : { setupUrl })
  }
}

const namesAnotherResource = (
  { resource }: NonNullable<GetOperationOutput>,
  projectId: string,
  resourceId: string
): boolean =>
  resource !== undefined &&
  (resource.projectId !== projectId || resource.id !== resourceId)

const validateTelegramBotReleaseOperation = (
  result: NonNullable<GetOperationOutput>,
  projectId: string,
  resourceId: string,
  expectedOperationId = result.operation.operationId
): void => {
  const { operation } = result
  if (
    operation.operationId !== expectedOperationId ||
    operation.projectId !== projectId ||
    operation.resourceId !== resourceId ||
    operation.resourceType !== TELEGRAM_BOT_RESOURCE_TYPE ||
    operation.type !== 'resource.release' ||
    namesAnotherResource(result, projectId, resourceId)
  ) {
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail:
          'The Telegram release operation did not match the requested bot.',
        remoteOperationId: expectedOperationId
      }
    )
  }
}

const validateReleaseOperation = (
  result: NonNullable<GetOperationOutput>,
  expected: {
    detail: string
    operationId?: string
    projectId: string
    resourceId: string
    resourceType?: string
  }
): void => {
  const { operation } = result
  const operationId = expected.operationId ?? operation.operationId
  if (
    operation.operationId !== operationId ||
    operation.projectId !== expected.projectId ||
    operation.resourceId !== expected.resourceId ||
    (expected.resourceType !== undefined &&
      operation.resourceType !== expected.resourceType) ||
    operation.type !== 'resource.release' ||
    namesAnotherResource(result, expected.projectId, expected.resourceId)
  ) {
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail: expected.detail,
        remoteOperationId: operationId
      }
    )
  }
}

const SMS_RELEASE_MISMATCH =
  'The SMS release operation did not match the requested number.'

const EMAIL_DOMAIN_RELEASE_MISMATCH =
  'The email-domain release operation did not match the requested domain.'

const RESOURCE_TYPE_NAMES = new Map([
  ['cosmos_line', 'an iMessage line'],
  ['email_domain', 'an email-domain'],
  [TELEGRAM_BOT_RESOURCE_TYPE, 'a Telegram bot'],
  ['voip_line', 'an SMS number'],
  ['whatsapp_sender', 'a WhatsApp Business number']
])

const notEmailDomainSetupDetail = (
  operation: ResourceOperation
): string | undefined => {
  const name = RESOURCE_TYPE_NAMES.get(operation.resourceType)
  const subject = `Operation ${operation.operationId}`
  if (operation.type === 'resource.release') {
    const removal = name === undefined ? 'a removal' : `${name} removal`
    return `${subject} is ${removal}, not an email-domain setup.`
  }
  if (operation.type !== 'resource.provision') {
    return
  }
  return name === undefined
    ? `${subject} is not an email-domain setup.`
    : `${subject} is ${name} operation, not an email-domain setup.`
}

const telegramProvisionInProgress = (error: unknown): string | undefined =>
  error instanceof CliError &&
  error.code === TELEGRAM_PROVISION_IN_PROGRESS_CODE &&
  error.cause instanceof ApiError
    ? selectTelegramProvisionInProgress(error.cause.body)
    : undefined

const whatsappArgumentError = (detail: string, step: string): CliError =>
  new CliError('ARGUMENT_VALIDATION', 'The command contains invalid input.', {
    detail,
    exitCode: 2,
    next: [{ description: step }]
  })

const whatsappProtocolError = (detail: string): CliError =>
  new CliError(
    'PROJECT_PROTOCOL_ERROR',
    'Photon returned an invalid project response.',
    { detail }
  )

const isWhatsappBusinessQualityRating = (
  value: unknown
): value is WhatsappBusinessQualityRating =>
  typeof value === 'string' && WHATSAPP_QUALITY_RATING_SET.has(value)

const normalizeE164PhoneNumber = (value: unknown): string | undefined => {
  if (typeof value !== 'string') {
    return
  }
  const normalized = value.replace(E164_PHONE_NUMBER_FORMATTING_PATTERN, '')
  return E164_PHONE_NUMBER_PATTERN.test(normalized) ? normalized : undefined
}

const whatsappAccountWabaId = (account: unknown): string | undefined => {
  if (
    typeof account !== 'object' ||
    account === null ||
    !('wabaId' in account)
  ) {
    return
  }
  const { wabaId } = account
  return typeof wabaId === 'string' && META_WABA_ID_PATTERN.test(wabaId)
    ? wabaId
    : undefined
}

interface WhatsappBusinessResourceCandidate {
  abilities: string[]
  createdAt: string
  detail: {
    account?: unknown
    displayName?: unknown
    displayNameStatus?: unknown
    phoneNumber?: unknown
    phoneNumberId?: unknown
    qualityRating?: unknown
    voipResourceId?: unknown
  }
  id: string
  projectId: string
  retiredAt?: string | undefined
  state: string
  type: string
  updatedAt: string
}

const validateWhatsappBusinessNumberResource = (
  resource: WhatsappBusinessResourceCandidate,
  projectId: string,
  options: {
    requireAbility: boolean
    requireActive: boolean
    wrongTypeIsProtocol: boolean
  }
): WhatsappBusinessNumber => {
  if (resource.projectId !== projectId) {
    throw whatsappProtocolError(
      `Resource ${resource.id} belongs to a different project.`
    )
  }
  if (resource.type !== 'whatsapp_sender') {
    if (options.wrongTypeIsProtocol) {
      throw whatsappProtocolError(
        `Resource ${resource.id} is not a WhatsApp sender.`
      )
    }
    throw whatsappArgumentError(
      `Resource ${resource.id} is not a WhatsApp Business sender.`,
      'Pass the resource ID of a WhatsApp Business sender.'
    )
  }
  if (options.requireActive && resource.state.toLowerCase() !== 'active') {
    throw whatsappArgumentError(
      `Resource ${resource.id} is not an active WhatsApp Business sender.`,
      'Pass the resource ID of an active WhatsApp Business sender.'
    )
  }
  if (
    options.requireAbility &&
    !resource.abilities.includes('whatsapp_business')
  ) {
    throw whatsappArgumentError(
      `Resource ${resource.id} does not have the WhatsApp Business ability.`,
      'Pass the resource ID of an active WhatsApp Business sender.'
    )
  }

  const {
    account,
    displayName,
    displayNameStatus,
    phoneNumber,
    phoneNumberId,
    qualityRating,
    voipResourceId
  } = resource.detail
  const normalizedPhoneNumber = normalizeE164PhoneNumber(phoneNumber)
  const wabaId = whatsappAccountWabaId(account)
  const validDisplayName =
    displayName === undefined ||
    (typeof displayName === 'string' && displayName.length > 0)
  const validDisplayNameStatus =
    displayNameStatus === undefined ||
    (typeof displayNameStatus === 'string' && displayNameStatus.length > 0)
  const validVoipResourceId =
    voipResourceId === undefined ||
    (typeof voipResourceId === 'string' && voipResourceId.length > 0)
  if (
    normalizedPhoneNumber === undefined ||
    typeof phoneNumberId !== 'string' ||
    !META_PHONE_NUMBER_ID_PATTERN.test(phoneNumberId) ||
    wabaId === undefined ||
    !isWhatsappBusinessQualityRating(qualityRating) ||
    !validDisplayName ||
    !validDisplayNameStatus ||
    !validVoipResourceId
  ) {
    throw whatsappProtocolError(
      `Resource ${resource.id} has malformed WhatsApp Business detail.`
    )
  }

  return {
    abilities: [...resource.abilities],
    createdAt: resource.createdAt,
    detail: {
      account: { wabaId },
      ...(displayName === undefined ? {} : { displayName }),
      ...(displayNameStatus === undefined ? {} : { displayNameStatus }),
      phoneNumber: normalizedPhoneNumber,
      phoneNumberId,
      qualityRating,
      ...(voipResourceId === undefined ? {} : { voipResourceId })
    },
    id: resource.id,
    projectId: resource.projectId,
    ...(resource.retiredAt === undefined
      ? {}
      : { retiredAt: resource.retiredAt }),
    state: resource.state,
    type: resource.type,
    updatedAt: resource.updatedAt
  }
}

const isRetiredResource = (
  resource: PlatformResource,
  projectId: string
): boolean =>
  resource.projectId === projectId && resource.state.toLowerCase() === 'retired'

const isRetiredWhatsappBusinessNumber = (
  resource: PlatformResource,
  projectId: string
): boolean =>
  resource.type === 'whatsapp_sender' && isRetiredResource(resource, projectId)

const validateWhatsappBusinessReleaseOperation = (
  result: NonNullable<GetOperationOutput>,
  projectId: string,
  resourceId: string,
  expectedOperationId = result.operation.operationId
): void => {
  const { operation } = result
  if (
    operation.operationId !== expectedOperationId ||
    operation.projectId !== projectId ||
    operation.resourceId !== resourceId ||
    operation.resourceType !== 'whatsapp_sender' ||
    operation.type !== 'resource.release' ||
    namesAnotherResource(result, projectId, resourceId)
  ) {
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail:
          'The WhatsApp Business release operation did not match the requested sender.',
        remoteOperationId: expectedOperationId
      }
    )
  }
}

const validateWhatsappBusinessProvisionOperation = (
  operation: ResourceOperation,
  projectId: string,
  expectedOperationId = operation.operationId
): void => {
  if (
    operation.operationId !== expectedOperationId ||
    operation.projectId !== projectId ||
    operation.resourceType !== 'whatsapp_sender' ||
    operation.type !== 'resource.provision'
  ) {
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail:
          'The WhatsApp Business provisioning operation did not match the requested sender.',
        remoteOperationId: expectedOperationId
      }
    )
  }
}

export const validateWhatsappVoipNumber = (
  resource: PlatformResource,
  projectId: string
): WhatsappVoipNumber => {
  if (resource.projectId !== projectId) {
    throw whatsappArgumentError(
      `Resource ${resource.id} belongs to a different project.`,
      'Pass an SMS number from the selected project.'
    )
  }
  if (
    resource.type !== 'voip_line' ||
    resource.state.toLowerCase() !== 'active' ||
    resource.retiredAt !== undefined ||
    !resource.abilities.includes('sms')
  ) {
    throw whatsappArgumentError(
      `Resource ${resource.id} is not an active Photon SMS number.`,
      'Pass the resource ID of an active SMS-capable Photon VoIP line.'
    )
  }
  const { phoneNumber } = resource.detail
  if (
    typeof phoneNumber !== 'string' ||
    !E164_PHONE_NUMBER_PATTERN.test(phoneNumber)
  ) {
    throw whatsappProtocolError(
      `Resource ${resource.id} has a malformed Photon phone number.`
    )
  }
  return { displayPhoneNumber: phoneNumber, resource }
}

const provisioningResourceType = (
  ability: PlatformAbility
): string | undefined => {
  if (ability === 'sms') {
    return 'voip_line'
  }
  if (ability === 'imessage') {
    return 'cosmos_line'
  }
  if (ability === 'email') {
    return 'email_domain'
  }
  if (ability === 'whatsapp_business') {
    return 'whatsapp_sender'
  }
  if (ability === TELEGRAM_ABILITY) {
    return TELEGRAM_BOT_RESOURCE_TYPE
  }
}

const retryAfterSeconds = (
  headers: Headers,
  fallbackSeconds = DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS
): number => {
  const value = headers.get('retry-after')
  if (value === null || !RETRY_AFTER_SECONDS_PATTERN.test(value)) {
    return fallbackSeconds
  }
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : fallbackSeconds
}

// The billingInitialization values that keep a new project's create waiting.
// Every other value, or none, means billing needs nothing more.
export const isProjectSetupPending = (
  project: NonNullable<GetProjectOutput>
): boolean =>
  project.billingInitialization === 'pending' ||
  project.billingInitialization === 'retry_required'

const projectSetupTimeout = (
  project: NonNullable<GetProjectOutput>,
  intervalSeconds: number
): CliError =>
  new CliError(
    'PROJECT_BILLING_SETUP_TIMEOUT',
    `Photon is still setting up billing for project ${project.name} (${project.projectId}).`,
    {
      detail: `The project was created, and its billingInitialization was still ${String(project.billingInitialization)} after ${(PROJECT_SETUP_WAIT_TIMEOUT_MS / 60_000).toString()} minutes. Photon keeps setting it up.`,
      next: [
        {
          description:
            'Read the project until its billingInitialization is completed',
          run: `${CLI_NAME} project view --project ${project.projectId} --json`
        }
      ],
      retryAfterSeconds: intervalSeconds,
      retryable: true
    }
  )

const normalizeWhatsappVerificationError = (
  error: unknown,
  signal: AbortSignal | undefined
): CliError =>
  normalizeCliError(
    normalizeSdkError(error, {
      // A newer code can still arrive, so the same request can succeed later.
      override: (mapped) =>
        mapped.code === 'WHATSAPP_VERIFICATION_CODE_NOT_FOUND'
          ? copyCliError(mapped, { retryable: true })
          : mapped,
      sensitive: true,
      ...(signal === undefined ? {} : { signal })
    })
  )

export type WebhookApiVersionCatalog = NonNullable<ListWebhookApiVersionsOutput>
export type WebhookEventCatalog = NonNullable<ListWebhookEventTypesOutput>

// A 304 is only returned for a conditional request, which this CLI never sends.
const notModifiedUnexpected = <Result>(result: Result | undefined): Result => {
  if (result === undefined) {
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail: 'Photon answered Not Modified to an unconditional request.'
      }
    )
  }
  return result
}

/**
 * A page of email recommendations as Photon may serve it, each member read
 * as unknown: the next-page token at the top level beside
 * `domainObservations`, where its absence ends the list, or in `domainPage`
 * beside `hasMore`, where the public contract the pinned SDK was built from
 * has it.
 */
interface ServedEmailRecommendationPage {
  readonly domainObservations?: unknown
  readonly domainPage?: unknown
  readonly nextPageToken?: unknown
  readonly recommendations?: unknown
}

/** A page of email recommendations, read from either shape. */
export interface EmailRecommendationPage {
  /** The page as Photon served it. */
  readonly document: object
  readonly recommendations: NonNullable<ListEmailRecommendationsOutput>['recommendations']
  /** The token for the next page; undefined on the last page. */
  readonly token: string | undefined
}

const pageTokenValue = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

/**
 * The page's next-page token: the top-level one when the page has the
 * top-level shape, or else `domainPage`'s while its `hasMore` is true.
 * Undefined on the last page, and on a page with neither shape.
 */
const emailRecommendationPageToken = (
  page: ServedEmailRecommendationPage
): string | undefined => {
  if ('domainObservations' in page || 'nextPageToken' in page) {
    return pageTokenValue(page.nextPageToken)
  }
  const { domainPage } = page
  return typeof domainPage === 'object' &&
    domainPage !== null &&
    'hasMore' in domainPage &&
    domainPage.hasMore === true &&
    'nextPageToken' in domainPage
    ? pageTokenValue(domainPage.nextPageToken)
    : undefined
}

const paginationError = (message: string): CliError =>
  new CliError('PROJECT_PROTOCOL_ERROR', message)

const PROJECT_PAGINATION: PaginationProtocol = {
  error: paginationError,
  subject: 'project'
}

export class ProjectService {
  readonly #clock: PollClock
  readonly #fetch: typeof globalThis.fetch
  readonly #loaded = new Map<string, NonNullable<GetProjectOutput>>()
  readonly #organizationRawScope: ProjectOrganizationRawScope | undefined
  readonly #organizationScope: ProjectOrganizationScope
  readonly #rawScope: ProjectRawScope | undefined
  readonly #random: () => number
  readonly #request: AuthenticatedRequest
  readonly #scope: ProjectScope
  readonly #signal: AbortSignal | undefined
  readonly #timeoutMs: number
  readonly #tolerantScope: ProjectTolerantScope

  constructor(options: ProjectServiceOptions) {
    this.#clock = options.clock ?? systemPollClock
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#organizationRawScope = options.organizationRawScope
    this.#organizationScope = options.organizationScope
    this.#rawScope = options.rawScope
    this.#random = options.random ?? Math.random
    this.#request = options.request
    this.#scope = options.scope
    this.#signal = options.signal
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.#tolerantScope = options.tolerantScope ?? options.scope
  }

  async cancelOperation(
    projectId: string,
    operationId: string
  ): Promise<CancelOperationOutput> {
    return await this.#execute((options) =>
      this.#scope.platforms.cancelOperation(
        { path: { operationId, projectId } },
        options
      )
    )
  }

  async commitAgentAvatar(
    projectId: string,
    uploadId: string
  ): Promise<AgentProfileAvatar> {
    const avatar = await this.#execute((options) =>
      this.#tolerantScope.agentProfile.commitAvatar(
        { body: { uploadId }, path: { projectId } },
        options
      )
    )
    return agentAvatarResult(avatar)
  }

  async commitWhatsappLineProfilePicture(
    projectId: string,
    resourceId: string,
    uploadId: string
  ): Promise<CommitWhatsappLineProfilePictureOutput> {
    return await this.#execute((options) =>
      this.#scope.platforms.commitWhatsappLineProfilePicture(
        { body: { uploadId }, path: { projectId, resourceId } },
        options
      )
    )
  }

  async count(
    organizationId: string,
    filters: ProjectFilters
  ): Promise<NonNullable<CountProjectsOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#organizationScope.projects.count(
          {
            path: { organizationId },
            query: this.#projectFilterQuery(filters)
          },
          options
        )
      )
    )
  }

  async create(
    organizationId: string,
    name: string,
    slug: string,
    idempotencyKey: string = randomUUID()
  ): Promise<CreatedProject> {
    const response = await this.#execute((options) =>
      this.#organizationRawScopeOrThrow().projects.create(
        {
          body: { name, slug },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
    return {
      project: responseBody(response.data),
      retryAfterSeconds: Math.max(
        retryAfterSeconds(response.headers, PROJECT_SETUP_RETRY_AFTER_SECONDS),
        PROJECT_SETUP_MIN_RETRY_AFTER_SECONDS
      )
    }
  }

  /**
   * Reads a created project after each Retry-After interval while its
   * billingInitialization is pending or retry_required, as it is when the
   * create answered 202. Gives up after two minutes; the project stays created.
   */
  async waitForBillingSetup(
    created: CreatedProject
  ): Promise<NonNullable<GetProjectOutput>> {
    const { projectId } = created.project
    const deadline = this.#clock.now() + PROJECT_SETUP_WAIT_TIMEOUT_MS
    const intervalMs = created.retryAfterSeconds * 1000
    let project: NonNullable<GetProjectOutput> = created.project
    while (isProjectSetupPending(project)) {
      const remainingMs = deadline - this.#clock.now()
      if (remainingMs <= 0) {
        throw projectSetupTimeout(project, created.retryAfterSeconds)
      }
      // biome-ignore lint/performance/noAwaitInLoops: the project is read again only after each interval.
      await this.#clock.sleep(Math.min(intervalMs, remainingMs), this.#signal)
      project = await this.get(projectId)
    }
    return project
  }

  async createApiKey(
    projectId: string,
    input: ProjectApiKeyInput,
    idempotencyKey: string = randomUUID()
  ): Promise<CreateProjectApiKeyOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.createProjectApiKey(
          {
            body: {
              name: input.name,
              permissions: input.permissions,
              ...(input.expiresAt === undefined
                ? {}
                : { expiresAt: input.expiresAt })
            },
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      true
    )
  }

  async createWebhookDestination(
    projectId: string,
    input: CreateWebhookDestinationInput['body'],
    idempotencyKey: string = randomUUID()
  ): Promise<CreateWebhookDestinationOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.createWebhookDestination(
          {
            body: input,
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      true
    )
  }

  async createSharedLineAssignment(
    projectId: string,
    input: SharedLineAssignmentInput,
    idempotencyKey: string = randomUUID()
  ): Promise<CreateSharedLineAssignmentOutput> {
    return await this.#execute((options) =>
      this.#scope.platforms.imessage.assignments.create(
        {
          body: {
            handle: input.phoneNumber,
            ...(input.email === undefined ? {} : { email: input.email }),
            ...(input.firstName === undefined
              ? {}
              : { firstName: input.firstName }),
            ...(input.lastName === undefined
              ? {}
              : { lastName: input.lastName })
          },
          headers: { idempotencyKey },
          path: { projectId }
        },
        options
      )
    )
  }

  async connectEmailDomain(
    projectId: string,
    domain: string,
    idempotencyKey: string = randomUUID(),
    accepted?: AcceptedOperationCallback
  ): Promise<EmailDomainConnection> {
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.connectEmailDomain(
          {
            body: { domain },
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      accepted
    )
    return await this.#waitForEmailDomainConnection(
      projectId,
      { operation: initial.operation },
      initial.retryAfterSeconds
    )
  }

  async connectTelegramBot(
    projectId: string,
    idempotencyKey: string = randomUUID(),
    accepted?: AcceptedOperationCallback
  ): Promise<TelegramBotConnection> {
    try {
      return await this.#startTelegramBotConnection(
        projectId,
        idempotencyKey,
        accepted
      )
    } catch (error) {
      const operationId = telegramProvisionInProgress(error)
      if (operationId === undefined) {
        throw error
      }
      // A project holds one unfinished Telegram setup, and its link stays
      // usable until it finishes, so that setup is continued.
      const unfinished = await this.#telegramBotConnection(
        projectId,
        operationId,
        true
      )
      if (isResourceOperationInProgress(unfinished.response.operation.state)) {
        try {
          await accepted?.(operationId)
        } catch (acceptedError) {
          throw copyCliError(normalizeCliError(acceptedError), {
            remoteOperationId: operationId
          })
        }
        return unfinished
      }
    }
    // The setup that held the slot finished between the refusal and the read.
    return await this.#startTelegramBotConnection(
      projectId,
      idempotencyKey,
      accepted
    )
  }

  async resumeTelegramBotConnection(
    projectId: string,
    operationId: string
  ): Promise<TelegramBotConnection> {
    return await this.#telegramBotConnection(projectId, operationId, false)
  }

  async waitForTelegramBotConnection(
    projectId: string,
    operationId: string
  ): Promise<OperationWithResource> {
    const initial = await this.#refreshOperation(projectId, operationId)
    this.#assertTelegramBotConnectionOperation(initial.operation, projectId)
    let terminal = await this.#waitForResourceOperation(
      projectId,
      initial,
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS
    )
    if (terminal.resource === undefined) {
      terminal = await this.#refreshOperation(projectId, operationId)
    }
    const { resource } = terminal
    if (resource?.type !== TELEGRAM_BOT_RESOURCE_TYPE) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid Telegram bot connection response.',
        {
          detail:
            'A successful Telegram bot operation did not include its bot.',
          remoteOperationId: operationId
        }
      )
    }
    return { ...terminal, resource }
  }

  async delete(projectId: string): Promise<DeleteProjectOutput> {
    return await this.#execute((options) =>
      this.#scope.delete({ path: { projectId } }, options)
    )
  }

  async deleteWebhookDestination(
    projectId: string,
    destinationId: string
  ): Promise<DeleteWebhookDestinationOutput> {
    return await this.#execute((options) =>
      this.#scope.deleteWebhookDestination(
        { path: { destinationId, projectId } },
        options
      )
    )
  }

  /**
   * Downloads an Attachment's bytes. While Photon answers ATTACHMENT_NOT_READY,
   * asks again after each Retry-After, for up to two minutes.
   */
  async downloadAttachment(
    projectId: string,
    attachmentId: string
  ): Promise<AttachmentContent> {
    const deadline = this.#clock.now() + ATTACHMENT_READY_WAIT_TIMEOUT_MS
    const attempt = async (): Promise<AttachmentDownloadAttempt> => {
      try {
        const response = await this.#execute((options) =>
          this.#resourceRawScope().downloadAttachment(
            { path: { attachmentId, projectId } },
            options
          )
        )
        return {
          bytes: new Uint8Array(await response.data.arrayBuffer()),
          contentType:
            response.headers.get('content-type') ??
            (response.data.type || 'application/octet-stream'),
          ready: true
        }
      } catch (error) {
        if (
          !(error instanceof CliError) ||
          error.code !== 'ATTACHMENT_NOT_READY'
        ) {
          throw error
        }
        const delaySeconds = Math.max(
          1,
          error.retryAfterSeconds ?? ATTACHMENT_READY_RETRY_AFTER_SECONDS
        )
        if (this.#clock.now() + delaySeconds * 1000 >= deadline) {
          throw error
        }
        return { ready: false, retryAfterSeconds: delaySeconds }
      }
    }
    const { bytes, contentType } = await pollUntilSettled({
      clock: this.#clock,
      initial: await attempt(),
      isPending: (
        result
      ): result is Extract<AttachmentDownloadAttempt, { ready: false }> =>
        !result.ready,
      poll: attempt,
      retryAfterSeconds: (result) =>
        result.ready ? undefined : result.retryAfterSeconds,
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
    return { bytes, contentType }
  }

  async get(projectId: string): Promise<NonNullable<GetProjectOutput>> {
    const project = responseBody(
      await this.#execute((options) =>
        this.#scope.get({ path: { projectId } }, options)
      )
    )
    this.#loaded.set(projectId, project)
    return project
  }

  // A project this command already read, so naming it costs no request.
  loaded(projectId: string): NonNullable<GetProjectOutput> | undefined {
    return this.#loaded.get(projectId)
  }

  async organizationIdOf(projectId: string): Promise<string> {
    return (await this.get(projectId)).organizationId
  }

  async getApiKey(
    projectId: string,
    apiKeyId: string
  ): Promise<NonNullable<GetProjectApiKeyOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getProjectApiKey({ path: { apiKeyId, projectId } }, options)
      )
    )
  }

  async getWebhookDestination(
    projectId: string,
    destinationId: string
  ): Promise<NonNullable<GetWebhookDestinationOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getWebhookDestination(
          { path: { destinationId, projectId } },
          options
        )
      )
    )
  }

  async getAgentProfile(
    projectId: string
  ): Promise<NonNullable<GetAgentProfileOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.agentProfile.get({ path: { projectId } }, options)
      )
    )
  }

  async getBillingOperation(
    projectId: string,
    operationId: string
  ): Promise<BillingOperation> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.billing.getProjectBillingOperation(
          { path: { operationId, projectId } },
          options
        )
      )
    )
  }

  async getOperation(
    projectId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.getOperation(
          { path: { operationId, projectId } },
          options
        )
      )
    )
  }

  async getEmailDomainDnsRecords(
    projectId: string,
    operationId: string
  ): Promise<EmailDomainDnsInspection> {
    const response = await this.getOperation(projectId, operationId)
    const { operation } = response
    this.#assertEmailDomainConnectionOperation(operation, projectId, 'person')
    const selection = selectEmailDomainOperationDetail(operation.detail)
    if (selection.status === 'invalid') {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned invalid email-domain setup instructions.',
        {
          next: [
            {
              description:
                'Contact Photon support if the response remains invalid.'
            }
          ],
          remoteOperationId: operation.operationId
        }
      )
    }
    return {
      ...(selection.status === 'present' &&
      selection.automaticSetup !== undefined
        ? { automaticSetup: selection.automaticSetup }
        : {}),
      dnsRecords: selection.status === 'present' ? selection.records : [],
      response,
      ...(selection.status === 'present' && selection.verification !== undefined
        ? { verification: selection.verification }
        : {})
    }
  }

  async getResource(
    projectId: string,
    resourceId: string
  ): Promise<NonNullable<GetResourceOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.getResource(
          { path: { projectId, resourceId } },
          options
        )
      )
    )
  }

  /**
   * One page of email recommendations. Its contract pages the domain
   * observations, so pageSize counts domains, and the project and
   * organization recommendations come on every page. The page is read as a
   * tolerant reader, because the contract is moving its next-page token:
   * the token from either place, and the recommendations, which the CLI
   * shows, checked against the SDK's schema.
   */
  async listEmailRecommendations(
    projectId: string,
    pagination: { limit: number; pageToken?: string }
  ): Promise<EmailRecommendationPage> {
    const body = responseBody(
      await this.#execute((options) =>
        this.#tolerantScope.platforms.listEmailRecommendations(
          {
            path: { projectId },
            query: {
              pageSize: pagination.limit,
              ...(pagination.pageToken === undefined
                ? {}
                : { pageToken: pagination.pageToken })
            }
          },
          options
        )
      )
    )
    if (typeof body !== 'object' || body === null) {
      throw apiProtocolError({ detail: 'The response was not a JSON object.' })
    }
    const page: ServedEmailRecommendationPage = body
    const recommendations =
      ListEmailRecommendationsOutputSchema.shape.recommendations.safeParse(
        page.recommendations
      )
    if (!recommendations.success) {
      throw apiProtocolError({ cause: recommendations.error })
    }
    return {
      document: page,
      recommendations: recommendations.data,
      token: emailRecommendationPageToken(page)
    }
  }

  async getWhatsappBusinessNumber(
    projectId: string,
    resourceId: string
  ): Promise<WhatsappBusinessSender> {
    const resource = await this.getResource(projectId, resourceId)
    return {
      resource,
      sender: validateWhatsappBusinessNumberResource(resource, projectId, {
        requireAbility: false,
        requireActive: false,
        wrongTypeIsProtocol: false
      })
    }
  }

  async getActiveWhatsappBusinessNumber(
    projectId: string,
    resourceId: string
  ): Promise<WhatsappBusinessNumber> {
    return validateWhatsappBusinessNumberResource(
      await this.getResource(projectId, resourceId),
      projectId,
      {
        requireAbility: true,
        requireActive: true,
        wrongTypeIsProtocol: false
      }
    )
  }

  async getWhatsappVoipNumber(
    projectId: string,
    resourceId: string
  ): Promise<WhatsappVoipNumber> {
    return validateWhatsappVoipNumber(
      await this.getResource(projectId, resourceId),
      projectId
    )
  }

  async getAvailableWhatsappVoipNumber(
    projectId: string,
    resourceId: string
  ): Promise<WhatsappVoipNumber> {
    const number = await this.getWhatsappVoipNumber(projectId, resourceId)
    const { senders } = await this.listWhatsappBusinessNumbers(projectId, {
      limit: MAXIMUM_PAGINATION_LIMIT
    })
    const linkedSender = senders.find(
      ({ sender }) =>
        sender.detail.voipResourceId === resourceId ||
        sender.detail.phoneNumber === number.displayPhoneNumber
    )?.sender
    if (linkedSender !== undefined) {
      throw new CliError(
        'WHATSAPP_NUMBER_ALREADY_CONNECTED',
        'The selected Photon number is already connected to WhatsApp Business.',
        {
          detail: `${number.displayPhoneNumber} is linked to sender ${linkedSender.id}.`,
          next: [
            { description: 'Choose another active Photon SMS number.' },
            {
              description: 'Or inspect the existing sender',
              run: `${CLI_NAME} project platform whatsapp-business number view ${linkedSender.id}`
            }
          ]
        }
      )
    }
    return number
  }

  async listEligibleWhatsappVoipNumbers(
    projectId: string
  ): Promise<WhatsappVoipNumber[]> {
    const [smsResources, { senders }] = await Promise.all([
      this.#paginateEnvelope<'resources', PlatformResource>({
        itemKey: 'resources',
        limit: MAXIMUM_PAGINATION_LIMIT,
        maximumPageSize: RESOURCE_PAGE_SIZE_LIMIT,
        request: async (pageSize, pageToken) =>
          responseBody(
            await this.#execute((options) =>
              this.#scope.platforms.listResources(
                {
                  path: { projectId },
                  query: {
                    ability: 'sms',
                    pageSize,
                    ...(pageToken === undefined ? {} : { pageToken })
                  }
                },
                options
              )
            )
          )
      }),
      this.listWhatsappBusinessNumbers(projectId, {
        limit: MAXIMUM_PAGINATION_LIMIT
      })
    ])
    const linkedResourceIds = new Set(
      senders.flatMap(({ sender }) =>
        sender.detail.voipResourceId === undefined
          ? []
          : [sender.detail.voipResourceId]
      )
    )
    const linkedPhoneNumbers = new Set(
      senders.map(({ sender }) => sender.detail.phoneNumber)
    )
    const eligible: WhatsappVoipNumber[] = []
    for (const resource of smsResources.resources) {
      if (
        resource.type !== 'voip_line' ||
        resource.state.toLowerCase() !== 'active' ||
        resource.retiredAt !== undefined ||
        !resource.abilities.includes('sms')
      ) {
        continue
      }
      let number: WhatsappVoipNumber
      try {
        number = validateWhatsappVoipNumber(resource, projectId)
      } catch (error) {
        if (
          error instanceof CliError &&
          error.code === 'PROJECT_PROTOCOL_ERROR'
        ) {
          continue
        }
        throw error
      }
      if (
        linkedResourceIds.has(resource.id) ||
        linkedPhoneNumbers.has(number.displayPhoneNumber)
      ) {
        continue
      }
      eligible.push(number)
    }
    return eligible
  }

  async assertWhatsappBusinessAccountConnected(
    projectId: string,
    wabaId: string
  ): Promise<void> {
    const result = await this.listWhatsappBusinessAccounts(projectId, {
      limit: MAXIMUM_PAGINATION_LIMIT
    })
    if (result.accounts.some((account) => account.wabaId === wabaId)) {
      return
    }
    throw new CliError(
      'WHATSAPP_WABA_NOT_CONNECTED',
      'The requested WhatsApp Business Account is not connected to this project.',
      {
        next: [
          {
            description:
              'Use --new-waba to continue through the Photon dashboard.'
          },
          {
            description:
              'Or run number add interactively and choose Connect another WABA.'
          }
        ]
      }
    )
  }

  async createWhatsappVoipSender(
    projectId: string,
    wabaId: string,
    input: { displayName?: string; voipResourceId: string },
    idempotencyKey: string,
    accepted?: AcceptedOperationCallback
  ): Promise<WhatsappBusinessSenderProvisioning> {
    await this.assertWhatsappBusinessAccountConnected(projectId, wabaId)
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.createWhatsappVoipSender(
          {
            body: {
              ...(input.displayName === undefined
                ? {}
                : { displayName: input.displayName }),
              voipResourceId: input.voipResourceId
            },
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      accepted
    )
    validateWhatsappBusinessProvisionOperation(initial.operation, projectId)
    if (initial.status !== 202) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail: `WhatsApp Business provisioning returned unexpected HTTP status ${initial.status.toString()}.`,
          next: [{ description: 'Retry with the same idempotency key.' }],
          remoteOperationId: initial.operation.operationId
        }
      )
    }
    const response = await this.#waitForProvisionedResource(
      projectId,
      { operation: initial.operation },
      'whatsapp_business',
      initial.retryAfterSeconds
    )
    return {
      response,
      sender: validateWhatsappBusinessNumberResource(
        response.resource,
        projectId,
        {
          requireAbility: true,
          requireActive: true,
          wrongTypeIsProtocol: true
        }
      )
    }
  }

  async resumeWhatsappVoipSenderProvisioning(
    projectId: string,
    operationId: string
  ): Promise<WhatsappBusinessSenderProvisioning> {
    const result = await this.getOperation(projectId, operationId)
    validateWhatsappBusinessProvisionOperation(
      result.operation,
      projectId,
      operationId
    )
    const response = await this.#waitForProvisionedResource(
      projectId,
      result,
      'whatsapp_business',
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS
    )
    return {
      response,
      sender: validateWhatsappBusinessNumberResource(
        response.resource,
        projectId,
        {
          requireAbility: true,
          requireActive: true,
          wrongTypeIsProtocol: true
        }
      )
    }
  }

  async getWhatsappBusinessVerificationCode(
    projectId: string,
    resourceId: string,
    receivedAfter: string
  ): Promise<WhatsappBusinessVerificationCode> {
    try {
      return responseBody(
        await this.#request.run((options) =>
          this.#scope.platforms.getWhatsappBusinessVerificationCode(
            {
              path: { projectId, resourceId },
              query: { receivedAfter }
            },
            options
          )
        )
      )
    } catch (error) {
      throw normalizeWhatsappVerificationError(error, this.#signal)
    }
  }

  async waitForWhatsappBusinessVerificationCode(
    projectId: string,
    resourceId: string,
    receivedAfter: string
  ): Promise<WhatsappBusinessVerificationCode> {
    const startedAt = this.#clock.now()
    const deadline = startedAt + WHATSAPP_VERIFICATION_DEADLINE_MS
    let retryAfterMs = 0
    for (let attempt = 0; this.#clock.now() < deadline; attempt += 1) {
      const baseDelay =
        WHATSAPP_VERIFICATION_DELAYS_MS[
          Math.min(attempt, WHATSAPP_VERIFICATION_DELAYS_MS.length - 1)
        ] ??
        WHATSAPP_VERIFICATION_DELAYS_MS.at(-1) ??
        10_000
      const boundedRandom = Math.min(1, Math.max(0, this.#random()))
      const jitteredDelay = Math.round(baseDelay * (0.8 + boundedRandom * 0.4))
      const delay = Math.max(jitteredDelay, retryAfterMs)
      if (this.#clock.now() + delay >= deadline) {
        break
      }
      // biome-ignore lint/performance/noAwaitInLoops: OTP polling is intentionally sequential.
      await this.#clock.sleep(delay, this.#signal)
      try {
        return await this.getWhatsappBusinessVerificationCode(
          projectId,
          resourceId,
          receivedAfter
        )
      } catch (error) {
        const normalized = normalizeCliError(error)
        const retryablePoll =
          normalized.code === 'WHATSAPP_VERIFICATION_CODE_NOT_FOUND' ||
          normalized.httpStatus === 429
        if (!retryablePoll) {
          throw normalized
        }
        retryAfterMs = (normalized.retryAfterSeconds ?? 0) * 1000
      }
    }
    throw new CliError(
      'WHATSAPP_VERIFICATION_CODE_TIMEOUT',
      'Photon did not receive a WhatsApp verification code in time.',
      {
        next: [
          {
            description:
              'Return to the readiness step and request a new code from Meta.'
          }
        ],
        retryable: true
      }
    )
  }

  async waitForWhatsappBusinessSender(
    projectId: string,
    voipResourceId: string,
    displayPhoneNumber: string,
    knownSenderIds: ReadonlySet<string>
  ): Promise<WhatsappSenderConnectionResult> {
    const deadline = this.#clock.now() + WHATSAPP_SENDER_WAIT_TIMEOUT_MS
    while (this.#clock.now() < deadline) {
      // biome-ignore lint/performance/noAwaitInLoops: sender completion polling is sequential.
      const { senders } = await this.listWhatsappBusinessNumbers(projectId, {
        limit: MAXIMUM_PAGINATION_LIMIT
      })
      const expected = senders.find(
        ({ sender }) =>
          sender.detail.voipResourceId === voipResourceId ||
          sender.detail.phoneNumber === displayPhoneNumber
      )
      if (expected !== undefined) {
        return { ...expected, matchesExpectedNumber: true }
      }
      const unexpected = senders.find(
        ({ sender }) => !knownSenderIds.has(sender.id)
      )
      if (unexpected !== undefined) {
        return { ...unexpected, matchesExpectedNumber: false }
      }
      if (this.#clock.now() + WHATSAPP_SENDER_POLL_INTERVAL_MS >= deadline) {
        break
      }
      await this.#clock.sleep(WHATSAPP_SENDER_POLL_INTERVAL_MS, this.#signal)
    }
    throw new CliError(
      'WHATSAPP_SENDER_CONNECTION_TIMEOUT',
      'Photon did not observe the connected WhatsApp sender in time.',
      {
        next: [
          {
            description:
              'Check the Photon dashboard for the final onboarding status.'
          },
          {
            description: 'Inspect connected senders',
            run: `${CLI_NAME} project platform whatsapp-business number list`
          }
        ],
        retryable: true
      }
    )
  }

  // Polls until the operation succeeds or fails. onPaymentAction hears once
  // when it starts to wait for a person to confirm its payment.
  async pollBillingOperation(
    projectId: string,
    initial: BillingOperation,
    onPaymentAction?: (action: BillingPaymentAction) => void
  ): Promise<SettledBillingOperation> {
    let told = false
    const tell = (operation: BillingOperation): void => {
      if (
        !told &&
        operation.status === 'requires_action' &&
        operation.nextAction !== null
      ) {
        told = true
        onPaymentAction?.(operation.nextAction)
      }
    }
    tell(initial)
    return await pollUntilSettled({
      clock: this.#clock,
      initial,
      isPending: isPendingBillingOperation,
      poll: async (operation) => {
        const next = await this.getBillingOperation(projectId, operation.id)
        tell(next)
        return next
      },
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
  }

  async listSubscriptions(
    projectId: string
  ): Promise<NonNullable<ListProjectSubscriptionsOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.billing.listProjectSubscriptions(
          { path: { projectId } },
          options
        )
      )
    )
  }

  // The subscription that holds the category: a project holds at most one
  // in each category.
  async subscriptionFor(
    projectId: string,
    category: string
  ): Promise<ProjectSubscription | undefined> {
    const { subscriptions } = await this.listSubscriptions(projectId)
    return subscriptions.find((entry) => entry.category === category)
  }

  async getBillingUsage(
    projectId: string
  ): Promise<NonNullable<GetProjectBillingUsageOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.billing.getProjectBillingUsage(
          { path: { projectId } },
          options
        )
      )
    )
  }

  async listBillingPlans(
    category: string
  ): Promise<NonNullable<ListBillingPlansOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.billing.listBillingPlans({ query: { category } }, options)
      )
    )
  }

  async getImessagePlatform(
    projectId: string
  ): Promise<NonNullable<GetProjectImessagePlatformOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.getImessage({ path: { projectId } }, options)
      )
    )
  }

  async listProjectPlatforms(
    projectId: string
  ): Promise<NonNullable<ListProjectPlatformsOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.listProjectPlatforms(
          { path: { projectId } },
          options
        )
      )
    )
  }

  async getSharedLineAssignment(
    projectId: string,
    assignmentId: string
  ): Promise<NonNullable<GetSharedLineAssignmentOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.imessage.assignments.get(
          { path: { assignmentId, projectId } },
          options
        )
      )
    )
  }

  async list(
    organizationId: string,
    filters: ProjectFilters,
    pagination: PaginationOptions
  ): Promise<NonNullable<ListProjectsOutput>> {
    return await this.#paginateEnvelope<
      'projects',
      NonNullable<ListProjectsOutput>['projects'][number]
    >({
      ...pagination,
      itemKey: 'projects',
      maximumPageSize: PROJECT_RESOURCE_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#organizationScope.projects.list(
              {
                path: { organizationId },
                query: {
                  ...this.#projectFilterQuery(filters),
                  pageSize,
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
  }

  async listApiKeys(
    projectId: string
  ): Promise<NonNullable<ListProjectApiKeysOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.listProjectApiKeys({ path: { projectId } }, options)
      )
    )
  }

  async listWebhookApiVersions(
    projectId: string
  ): Promise<WebhookApiVersionCatalog> {
    return notModifiedUnexpected(
      await this.#execute((options) =>
        this.#scope.listWebhookApiVersions({ path: { projectId } }, options)
      )
    )
  }

  async listWebhookDestinations(
    projectId: string,
    pagination: PaginationOptions
  ): Promise<NonNullable<ListWebhookDestinationsOutput>> {
    return await this.#paginateEnvelope<
      'destinations',
      NonNullable<ListWebhookDestinationsOutput>['destinations'][number]
    >({
      ...pagination,
      itemKey: 'destinations',
      maximumPageSize: PROJECT_RESOURCE_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#scope.listWebhookDestinations(
              {
                path: { projectId },
                query: {
                  pageSize,
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
  }

  async listWebhookEventTypes(
    projectId: string,
    apiVersion: string
  ): Promise<WebhookEventCatalog> {
    return notModifiedUnexpected(
      await this.#execute((options) =>
        this.#scope.listWebhookEventTypes(
          { path: { projectId }, query: { apiVersion } },
          options
        )
      )
    )
  }

  async queryEvents(
    projectId: string,
    query: EventQuery
  ): Promise<QueryEventsOutput> {
    return await this.#execute((options) =>
      this.#scope.queryEvents({ body: query, path: { projectId } }, options)
    )
  }

  // Invoices belong to the project's organization.
  async listInvoices(
    projectId: string,
    pagination: PaginationOptions
  ): Promise<
    PaginatedEnvelope<
      'invoices',
      NonNullable<ListOrganizationInvoicesOutput>['invoices'][number]
    >
  > {
    const organizationId = await this.organizationIdOf(projectId)
    return await this.#paginateEnvelope<
      'invoices',
      NonNullable<ListOrganizationInvoicesOutput>['invoices'][number]
    >({
      ...pagination,
      itemKey: 'invoices',
      maximumPageSize: INVOICE_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#organizationScope.billing.listOrganizationInvoices(
              {
                path: { organizationId },
                query: {
                  pageSize,
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
  }

  async listSharedLineAssignments(
    projectId: string,
    pagination: PaginationOptions,
    includeReleased: boolean
  ): Promise<NonNullable<ListSharedLineAssignmentsOutput>> {
    return await this.#paginateEnvelope<
      'assignments',
      NonNullable<ListSharedLineAssignmentsOutput>['assignments'][number]
    >({
      ...pagination,
      itemKey: 'assignments',
      maximumPageSize: SHARED_LINE_ASSIGNMENT_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#scope.platforms.imessage.assignments.list(
              {
                path: { projectId },
                query: {
                  pageSize,
                  ...(includeReleased ? { includeReleased: 'true' } : {}),
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
  }

  async listWhatsappBusinessAccounts(
    projectId: string,
    pagination: PaginationOptions
  ): Promise<WhatsappBusinessAccountList> {
    if (pagination.pageToken !== undefined) {
      throw new CliError(
        'INVALID_ARGUMENT',
        'WhatsApp accounts no longer support pagination. Each project has one connected account.'
      )
    }
    try {
      const account = responseBody(
        await this.#execute((options) =>
          this.#scope.platforms.getWhatsappBusinessAccount(
            { path: { projectId } },
            options
          )
        )
      )
      return { accounts: [account] }
    } catch (error) {
      if (
        error instanceof CliError &&
        error.code === 'WHATSAPP_WABA_NOT_CONNECTED'
      ) {
        return { accounts: [] }
      }
      throw error
    }
  }

  async listWhatsappBusinessNumbers(
    projectId: string,
    pagination: PaginationOptions
  ): Promise<WhatsappBusinessNumberList> {
    const page = await this.#paginateEnvelope<'resources', PlatformResource>({
      ...pagination,
      itemKey: 'resources',
      maximumPageSize: RESOURCE_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#scope.platforms.listResources(
              {
                path: { projectId },
                query: {
                  ability: 'whatsapp_business',
                  pageSize,
                  state: 'active',
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
    const senders = page.resources.map((resource) => {
      if (resource.state.toLowerCase() !== 'active') {
        throw whatsappProtocolError(
          `Photon listed resource ${resource.id}, which is not active, when asked for active senders only.`
        )
      }
      return {
        resource,
        sender: validateWhatsappBusinessNumberResource(resource, projectId, {
          requireAbility: true,
          requireActive: false,
          wrongTypeIsProtocol: true
        })
      }
    })
    return {
      response: { ...page, resources: senders.map(({ resource }) => resource) },
      senders
    }
  }

  async listDedicatedImessageLines(
    projectId: string
  ): Promise<PlatformResource[]> {
    const resources = await this.#paginateAll<PlatformResource>({
      errors: {
        overflow: 'Photon returned more resources than requested.',
        repeatedToken: 'Photon returned a repeated resource pagination token.',
        tooManyPages: 'Photon returned too many resource pagination pages.'
      },
      maximumPageSize: RESOURCE_PAGE_SIZE_LIMIT,
      request: async (pageToken) => {
        const page = responseBody(
          await this.#execute((options) =>
            this.#scope.platforms.listResources(
              {
                path: { projectId },
                query: {
                  ability: 'imessage',
                  pageSize: RESOURCE_PAGE_SIZE_LIMIT,
                  ...(pageToken === undefined ? {} : { pageToken }),
                  state: 'active',
                  type: 'cosmos_line'
                }
              },
              options
            )
          )
        )
        return {
          items: page.resources,
          ...(page.nextPageToken === undefined
            ? {}
            : { nextPageToken: page.nextPageToken })
        }
      }
    })
    return resources.filter(
      (resource) =>
        resource.type === 'cosmos_line' &&
        resource.state.toLowerCase() === 'active' &&
        resource.abilities.includes('imessage')
    )
  }

  async listResources(
    projectId: string,
    ability: PlatformAbility,
    pagination: PaginationOptions
  ): Promise<NonNullable<ListResourcesOutput>> {
    return await this.#paginateEnvelope<'resources', PlatformResource>({
      ...pagination,
      itemKey: 'resources',
      maximumPageSize: RESOURCE_PAGE_SIZE_LIMIT,
      request: async (pageSize, pageToken) =>
        responseBody(
          await this.#execute((options) =>
            this.#scope.platforms.listResources(
              {
                path: { projectId },
                query: {
                  ...(ability === 'telegram'
                    ? {
                        state: 'unallocated,active',
                        type: TELEGRAM_BOT_RESOURCE_TYPE
                      }
                    : { ability }),
                  pageSize,
                  ...(pageToken === undefined ? {} : { pageToken })
                }
              },
              options
            )
          )
        )
    })
  }

  async listPlatformResources(
    projectId: string,
    ability: PlatformAbility,
    pagination: PaginationOptions
  ): Promise<PlatformResourceList> {
    const resourceType = provisioningResourceType(ability)
    const resourcesPromise = this.listResources(projectId, ability, pagination)
    const provisioningPromise =
      resourceType === undefined
        ? Promise.resolve([])
        : this.#listProvisioningOperations(projectId, resourceType)
    const [resourcePage, provisioning] = await Promise.all([
      resourcesPromise,
      provisioningPromise
    ])
    if (ability === 'telegram' && resourcePage.resources.length > 1) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned multiple current Telegram bots for this project.'
      )
    }
    return { ...resourcePage, provisioning }
  }

  async previewPlanChange(
    projectId: string,
    subscriptionId: string,
    planId: string,
    promotionCode?: string
  ): Promise<NonNullable<PreviewProjectBillingChangeOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.billing.previewProjectBillingChange(
          {
            body: {
              planId,
              subscriptionId,
              type: 'plan_change',
              ...(promotionCode === undefined ? {} : { promotionCode })
            },
            path: { projectId }
          },
          options
        )
      )
    )
  }

  // Changes the plan of the subscription that holds the category, and waits
  // until the change succeeds or fails. The API opens no subscription, so a
  // category the project holds none in has nothing to change.
  async purchasePlan(
    projectId: string,
    category: string,
    planId: string,
    idempotencyKey: string = randomUUID(),
    promotionCode?: string,
    onPaymentAction?: (action: BillingPaymentAction) => void
  ): Promise<SettledBillingOperation> {
    const subscription = await this.subscriptionFor(projectId, category)
    if (subscription === undefined) {
      throw subscriptionNotFound(category)
    }
    const initial: ChangeProjectSubscriptionPlanOutput = await this.#execute(
      (options) =>
        this.#scope.billing.changeProjectSubscriptionPlan(
          {
            body: {
              planId,
              ...(promotionCode === undefined ? {} : { promotionCode })
            },
            headers: { idempotencyKey },
            path: { projectId, subscriptionId: subscription.id }
          },
          options
        )
    )
    return await this.pollBillingOperation(
      projectId,
      responseBody(initial),
      onPaymentAction
    )
  }

  async provisionImessageDedicatedLine(
    projectId: string,
    input: { readonly promotionCode?: string } = {},
    idempotencyKey: string = randomUUID(),
    accepted?: AcceptedOperationCallback
  ): Promise<OperationWithResource> {
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.provisionImessageDedicatedLine(
          {
            body:
              input.promotionCode === undefined
                ? {}
                : { promotionCode: input.promotionCode },
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      accepted
    )
    return await this.#waitForProvisionedResource(
      projectId,
      { operation: initial.operation },
      'imessage',
      initial.retryAfterSeconds
    )
  }

  async purchaseSmsNumber(
    projectId: string,
    input: SmsPurchaseInput,
    idempotencyKey: string = randomUUID(),
    accepted?: AcceptedOperationCallback
  ): Promise<OperationWithResource> {
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.purchaseSmsNumber(
          {
            body: {
              countryCode: input.countryCode,
              ...(input.areaCode === undefined
                ? {}
                : { areaCode: input.areaCode }),
              ...(input.promotionCode === undefined
                ? {}
                : { promotionCode: input.promotionCode })
            },
            headers: { idempotencyKey },
            path: { projectId }
          },
          options
        ),
      accepted
    )
    return await this.#waitForProvisionedResource(
      projectId,
      { operation: initial.operation },
      'sms',
      initial.retryAfterSeconds
    )
  }

  async resumeResourceProvisioning(
    projectId: string,
    operationId: string,
    ability: Extract<PlatformAbility, 'imessage' | 'sms' | 'whatsapp_business'>
  ): Promise<OperationWithResource> {
    return await this.#waitForProvisionedResource(
      projectId,
      await this.#refreshOperation(projectId, operationId),
      ability,
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS
    )
  }

  async resumeEmailDomainConnection(
    projectId: string,
    operationId: string
  ): Promise<EmailDomainConnection> {
    return await this.#waitForEmailDomainConnection(
      projectId,
      await this.#refreshOperation(projectId, operationId),
      EMAIL_DOMAIN_OPERATION_RETRY_AFTER_SECONDS
    )
  }

  async waitForEmailDomainVerification(
    projectId: string,
    operationId: string
  ): Promise<EmailDomainConnection> {
    return await this.#waitForEmailDomainConnection(
      projectId,
      await this.#refreshOperation(projectId, operationId),
      EMAIL_DOMAIN_OPERATION_RETRY_AFTER_SECONDS,
      false
    )
  }

  async releaseSharedLineAssignment(projectId: string, assignmentId: string) {
    return await this.#execute((options) =>
      this.#scope.platforms.imessage.assignments.release(
        { path: { assignmentId, projectId } },
        options
      )
    )
  }

  async disconnectEmailDomain(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback
  ): Promise<NonNullable<GetOperationOutput>> {
    const resource = await this.getResource(projectId, resourceId)
    if (resource.type !== 'email_domain') {
      throw new CliError(
        'ARGUMENT_VALIDATION',
        'The command contains invalid input.',
        {
          detail: `Resource ${resourceId} is not an email domain.`,
          exitCode: 2,
          next: [{ description: 'Pass the resource ID of an email domain.' }]
        }
      )
    }
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.releaseResource(
          { path: { projectId, resourceId } },
          options
        ),
      accepted,
      (result) =>
        validateReleaseOperation(result, {
          detail: EMAIL_DOMAIN_RELEASE_MISMATCH,
          projectId,
          resourceId,
          resourceType: 'email_domain'
        })
    )
    return await this.#waitForRelease(
      projectId,
      { operation: initial.operation },
      initial.retryAfterSeconds,
      {
        detail: EMAIL_DOMAIN_RELEASE_MISMATCH,
        operationId: initial.operation.operationId,
        resourceId,
        resourceType: 'email_domain'
      }
    )
  }

  async resumeEmailDomainDisconnection(
    projectId: string,
    resourceId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    return await this.#waitForRelease(
      projectId,
      await this.getOperation(projectId, operationId),
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS,
      {
        detail: EMAIL_DOMAIN_RELEASE_MISMATCH,
        operationId,
        resourceId,
        resourceType: 'email_domain'
      }
    )
  }

  async getCurrentTelegramBot(projectId: string): Promise<PlatformResource> {
    const page = responseBody(
      await this.#execute((options) =>
        this.#scope.platforms.listResources(
          {
            path: { projectId },
            query: {
              pageSize: 2,
              state: 'active',
              type: TELEGRAM_BOT_RESOURCE_TYPE
            }
          },
          options
        )
      )
    )
    const [resource] = page.resources
    if (
      page.resources.length > 1 ||
      page.nextPageToken !== undefined ||
      (resource !== undefined &&
        (resource.type !== TELEGRAM_BOT_RESOURCE_TYPE ||
          resource.projectId !== projectId ||
          resource.state !== 'active' ||
          resource.retiredAt !== undefined))
    ) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid current Telegram bot.'
      )
    }
    if (resource === undefined) {
      throw new CliError(
        'TELEGRAM_BOT_NOT_CONNECTED',
        'This project has no connected Telegram bot.',
        {
          next: [
            {
              description: 'Connect a bot or continue a setup',
              run: `${CLI_NAME} project platform telegram connect --project ${projectId}`
            },
            {
              description: 'List the bot and setups in progress',
              run: `${CLI_NAME} project platform telegram list --project ${projectId}`
            }
          ]
        }
      )
    }
    return resource
  }

  async getTelegramBot(
    projectId: string,
    resourceId: string
  ): Promise<PlatformResource> {
    const resource = await this.getResource(projectId, resourceId)
    if (resource.type !== TELEGRAM_BOT_RESOURCE_TYPE) {
      throw new CliError(
        'ARGUMENT_VALIDATION',
        'The command contains invalid input.',
        {
          detail: `Resource ${resourceId} is not a Telegram bot.`,
          exitCode: 2,
          next: [{ description: 'Pass the resource ID of a Telegram bot.' }]
        }
      )
    }
    return resource
  }

  async disconnectTelegramBot(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback
  ): Promise<NonNullable<GetOperationOutput>> {
    await this.getTelegramBot(projectId, resourceId)
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.releaseResource(
          { path: { projectId, resourceId } },
          options
        ),
      accepted,
      (result) =>
        validateTelegramBotReleaseOperation(result, projectId, resourceId)
    )
    return await this.#waitForTelegramBotRelease(
      projectId,
      resourceId,
      { operation: initial.operation },
      initial.retryAfterSeconds
    )
  }

  async resumeTelegramBotDisconnection(
    projectId: string,
    resourceId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    return await this.#waitForTelegramBotRelease(
      projectId,
      resourceId,
      await this.getOperation(projectId, operationId),
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS,
      operationId
    )
  }

  // The operation is checked before the wait and at every poll. A stored
  // operation ID that names other work must not be reported as this bot's
  // disconnection.
  async #waitForTelegramBotRelease(
    projectId: string,
    resourceId: string,
    initial: NonNullable<GetOperationOutput>,
    operationRetryAfterSeconds: number,
    operationId = initial.operation.operationId
  ): Promise<NonNullable<GetOperationOutput>> {
    const check = (result: NonNullable<GetOperationOutput>) =>
      validateTelegramBotReleaseOperation(
        result,
        projectId,
        resourceId,
        operationId
      )
    check(initial)
    return await this.#waitForResourceOperation(
      projectId,
      initial,
      operationRetryAfterSeconds,
      check
    )
  }

  async releaseSmsNumber(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback,
    knownResource?: PlatformResource
  ): Promise<NonNullable<GetOperationOutput>> {
    const resource =
      knownResource ?? (await this.getResource(projectId, resourceId))
    if (!resource.abilities.includes('sms')) {
      throw new CliError(
        'ARGUMENT_VALIDATION',
        'The command contains invalid input.',
        {
          detail: `Resource ${resourceId} does not have the SMS ability.`,
          exitCode: 2,
          next: [
            { description: 'Pass the resource ID of an SMS-capable resource.' }
          ]
        }
      )
    }
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.releaseResource(
          { path: { projectId, resourceId } },
          options
        ),
      accepted,
      (result) =>
        validateReleaseOperation(result, {
          detail: SMS_RELEASE_MISMATCH,
          projectId,
          resourceId
        })
    )
    return await this.#waitForRelease(
      projectId,
      { operation: initial.operation },
      initial.retryAfterSeconds,
      {
        detail: SMS_RELEASE_MISMATCH,
        operationId: initial.operation.operationId,
        resourceId
      }
    )
  }

  // A number the replay finds already released has no operation to read, so
  // the replay gives the resource as Photon sends it.
  async replaySmsNumberRelease(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback
  ): Promise<NonNullable<GetOperationOutput> | { resource: PlatformResource }> {
    const resource = await this.getResource(projectId, resourceId)
    if (isRetiredResource(resource, projectId)) {
      return { resource }
    }
    return await this.releaseSmsNumber(
      projectId,
      resourceId,
      accepted,
      resource
    )
  }

  async resumeSmsNumberRelease(
    projectId: string,
    resourceId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    return await this.#waitForRelease(
      projectId,
      await this.getOperation(projectId, operationId),
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS,
      { detail: SMS_RELEASE_MISMATCH, operationId, resourceId }
    )
  }

  async releaseWhatsappBusinessNumber(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback,
    validatedResource?: WhatsappBusinessNumber
  ): Promise<NonNullable<GetOperationOutput>> {
    const resource = validateWhatsappBusinessNumberResource(
      validatedResource ?? (await this.getResource(projectId, resourceId)),
      projectId,
      {
        requireAbility: true,
        requireActive: true,
        wrongTypeIsProtocol: false
      }
    )
    if (resource.projectId !== projectId || resource.id !== resourceId) {
      throw whatsappArgumentError(
        `Resource ${resourceId} does not match the validated WhatsApp Business sender.`,
        'Run the delete command again and confirm the displayed phone number.'
      )
    }
    return await this.#releaseWhatsappBusinessNumber(
      projectId,
      resourceId,
      accepted
    )
  }

  // A sender the replay finds already retired has no operation to read, so
  // the replay gives the sender as Photon sends it.
  async replayWhatsappBusinessNumberRelease(
    projectId: string,
    resourceId: string,
    accepted?: AcceptedOperationCallback
  ): Promise<NonNullable<GetOperationOutput> | { resource: PlatformResource }> {
    const resource = await this.getResource(projectId, resourceId)
    if (isRetiredWhatsappBusinessNumber(resource, projectId)) {
      return { resource }
    }
    validateWhatsappBusinessNumberResource(resource, projectId, {
      requireAbility: true,
      requireActive: true,
      wrongTypeIsProtocol: false
    })
    return await this.#releaseWhatsappBusinessNumber(
      projectId,
      resourceId,
      accepted
    )
  }

  async resumeWhatsappBusinessNumberRelease(
    projectId: string,
    resourceId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    const check = (result: NonNullable<GetOperationOutput>) =>
      validateWhatsappBusinessReleaseOperation(
        result,
        projectId,
        resourceId,
        operationId
      )
    const initial = await this.getOperation(projectId, operationId)
    check(initial)
    return await this.#waitForResourceOperation(
      projectId,
      initial,
      DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS,
      check
    )
  }

  async isEmailDomainDisconnected(
    projectId: string,
    resourceId: string
  ): Promise<boolean> {
    return await this.#isReleased(projectId, resourceId, isRetiredResource)
  }

  async isSmsNumberReleased(
    projectId: string,
    resourceId: string
  ): Promise<boolean> {
    return await this.#isReleased(projectId, resourceId, isRetiredResource)
  }

  async isTelegramBotDisconnected(
    projectId: string,
    resourceId: string
  ): Promise<boolean> {
    return await this.#isReleased(projectId, resourceId, () => false)
  }

  async isWhatsappBusinessNumberReleased(
    projectId: string,
    resourceId: string
  ): Promise<boolean> {
    return await this.#isReleased(
      projectId,
      resourceId,
      isRetiredWhatsappBusinessNumber
    )
  }

  async resetAgentAvatar(projectId: string): Promise<AgentProfileAvatar> {
    const avatar = await this.#execute((options) =>
      this.#tolerantScope.agentProfile.resetAvatar(
        { path: { projectId } },
        options
      )
    )
    return agentAvatarResult(avatar)
  }

  async updateApiKey(
    projectId: string,
    apiKeyId: string,
    changes: ApiKeyChanges
  ): Promise<UpdateProjectApiKeyOutput> {
    return await this.#execute((options) =>
      this.#scope.updateProjectApiKey(
        { body: changes, path: { apiKeyId, projectId } },
        options
      )
    )
  }

  async revokeApiKey(
    projectId: string,
    apiKeyId: string
  ): Promise<RevokeProjectApiKeyOutput> {
    return await this.#execute((options) =>
      this.#scope.revokeProjectApiKey(
        { path: { apiKeyId, projectId } },
        options
      )
    )
  }

  async retryWebhookDelivery(
    projectId: string,
    destinationId: string,
    eventId: string
  ): Promise<RetryWebhookDeliveryOutput> {
    return await this.#execute((options) =>
      this.#scope.retryWebhookDelivery(
        { body: { eventId }, path: { destinationId, projectId } },
        options
      )
    )
  }

  async rotateWebhookSigningSecret(
    projectId: string,
    destinationId: string,
    overlapSeconds: number,
    idempotencyKey: string = randomUUID()
  ): Promise<RotateWebhookSigningSecretOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.rotateWebhookSigningSecret(
          {
            body: { overlapSeconds },
            headers: { idempotencyKey },
            path: { destinationId, projectId }
          },
          options
        ),
      true
    )
  }

  async update(
    projectId: string,
    changes: ProjectChanges
  ): Promise<UpdateProjectOutput> {
    return await this.#execute((options) =>
      this.#scope.update({ body: changes, path: { projectId } }, options)
    )
  }

  async updateWebhookDestination(
    projectId: string,
    destinationId: string,
    changes: WebhookDestinationChanges
  ): Promise<UpdateWebhookDestinationOutput> {
    return await this.#execute((options) =>
      this.#scope.updateWebhookDestination(
        { body: changes, path: { destinationId, projectId } },
        options
      )
    )
  }

  async updateAgentProfile(
    projectId: string,
    changes: AgentProfileChanges
  ): Promise<UpdateAgentProfileOutput> {
    return await this.#execute((options) =>
      this.#scope.agentProfile.update(
        { body: changes, path: { projectId } },
        options
      )
    )
  }

  async uploadAgentAvatar(
    projectId: string,
    fileOrPath: AvatarFile | string,
    beforeCommit?: (uploadId: string) => Promise<void>
  ): Promise<AgentProfileAvatar> {
    const file =
      typeof fileOrPath === 'string'
        ? await prepareAvatarFile(fileOrPath)
        : fileOrPath
    const upload = await this.#execute((options) =>
      this.#scope.agentProfile.createAvatarUpload(
        {
          body: { contentType: file.contentType },
          path: { projectId }
        },
        options
      )
    )
    await uploadAvatarFile(upload, file, {
      fetch: this.#fetch,
      protocolErrorCode: 'PROJECT_PROTOCOL_ERROR',
      ...(this.#signal === undefined ? {} : { signal: this.#signal }),
      timeoutMs: this.#timeoutMs
    })

    await beforeCommit?.(upload.uploadId)
    return await this.commitAgentAvatar(projectId, upload.uploadId)
  }

  async uploadWhatsappLineProfilePicture(
    projectId: string,
    resourceId: string,
    file: AvatarFile,
    beforeCommit?: (uploadId: string) => Promise<void>
  ): Promise<CommitWhatsappLineProfilePictureOutput> {
    const upload = await this.#execute((options) =>
      this.#scope.platforms.createWhatsappLineProfilePictureUpload(
        {
          body: { contentType: file.contentType },
          path: { projectId, resourceId }
        },
        options
      )
    )
    await uploadAvatarFile(upload, file, {
      fetch: this.#fetch,
      image: PROFILE_PICTURE_IMAGE,
      protocolErrorCode: 'PROJECT_PROTOCOL_ERROR',
      ...(this.#signal === undefined ? {} : { signal: this.#signal }),
      timeoutMs: this.#timeoutMs
    })
    await beforeCommit?.(upload.uploadId)
    return await this.commitWhatsappLineProfilePicture(
      projectId,
      resourceId,
      upload.uploadId
    )
  }

  async uploadAttachment(
    projectId: string,
    file: File,
    idempotencyKey: string = randomUUID()
  ): Promise<UploadAttachmentOutput> {
    const response = await this.#execute((options) =>
      this.#resourceRawScope().uploadAttachment(
        {
          body: file,
          headers: { idempotencyKey },
          path: { projectId }
        },
        options
      )
    )
    return response.data
  }

  async #releaseWhatsappBusinessNumber(
    projectId: string,
    resourceId: string,
    accepted: AcceptedOperationCallback | undefined
  ): Promise<NonNullable<GetOperationOutput>> {
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.releaseResource(
          { path: { projectId, resourceId } },
          options
        ),
      accepted,
      (result) =>
        validateWhatsappBusinessReleaseOperation(result, projectId, resourceId)
    )
    if (initial.status !== 200 && initial.status !== 202) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail: `The resource release returned unexpected HTTP status ${initial.status.toString()}.`,
          remoteOperationId: initial.operation.operationId
        }
      )
    }
    if (
      initial.status === 200 &&
      isResourceOperationInProgress(initial.operation.state)
    ) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail: 'A synchronous resource release was not terminal.',
          remoteOperationId: initial.operation.operationId
        }
      )
    }
    return await this.#waitForResourceOperation(
      projectId,
      { operation: initial.operation },
      initial.retryAfterSeconds,
      (result) =>
        validateWhatsappBusinessReleaseOperation(
          result,
          projectId,
          resourceId,
          initial.operation.operationId
        )
    )
  }

  async #isReleased(
    projectId: string,
    resourceId: string,
    isFinal: (resource: PlatformResource, projectId: string) => boolean
  ): Promise<boolean> {
    try {
      return isFinal(await this.getResource(projectId, resourceId), projectId)
    } catch (error) {
      if (error instanceof CliError && error.httpStatus === 404) {
        return true
      }
      throw error
    }
  }

  #organizationRawScopeOrThrow(): ProjectOrganizationRawScope {
    if (this.#organizationRawScope === undefined) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon could not access the raw organization API client.',
        {}
      )
    }
    return this.#organizationRawScope
  }

  #resourceRawScope(): ProjectRawScope {
    if (this.#rawScope === undefined) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon could not access the raw project API client.',
        {}
      )
    }
    return this.#rawScope
  }

  async #acceptResourceOperation(
    request: (
      options?: RequestOptions
    ) => Promise<RawResponse<ResourceOperation>>,
    accepted: AcceptedOperationCallback | undefined,
    check?: (result: NonNullable<GetOperationOutput>) => void
  ): Promise<AcceptedOperation> {
    const response = await this.#execute(request)
    check?.({ operation: response.data })
    try {
      await accepted?.(response.data.operationId)
    } catch (error) {
      throw copyCliError(normalizeCliError(error), {
        remoteOperationId: response.data.operationId
      })
    }
    const isEmailDomain = response.data.resourceType === 'email_domain'
    const requestedRetryAfterSeconds = retryAfterSeconds(
      response.headers,
      isEmailDomain
        ? EMAIL_DOMAIN_OPERATION_RETRY_AFTER_SECONDS
        : DEFAULT_RESOURCE_OPERATION_RETRY_AFTER_SECONDS
    )
    return {
      operation: response.data,
      retryAfterSeconds: isEmailDomain
        ? Math.min(
            requestedRetryAfterSeconds,
            EMAIL_DOMAIN_OPERATION_RETRY_AFTER_SECONDS
          )
        : requestedRetryAfterSeconds,
      status: response.status
    }
  }

  async #listProvisioningOperations(
    projectId: string,
    resourceType: string
  ): Promise<ProvisioningOperation[]> {
    const operations = await this.#paginateAll<ProvisioningOperation>({
      errors: {
        overflow: 'Photon returned more operations than requested.',
        repeatedToken: 'Photon returned a repeated operation pagination token.',
        tooManyPages: 'Photon returned too many operation pagination pages.'
      },
      maximumPageSize: RESOURCE_OPERATION_PAGE_SIZE_LIMIT,
      request: async (pageToken) => {
        const page = responseBody(
          await this.#execute((options) =>
            this.#scope.platforms.listOperations(
              {
                path: { projectId },
                query: {
                  pageSize: RESOURCE_OPERATION_PAGE_SIZE_LIMIT,
                  ...(pageToken === undefined ? {} : { pageToken }),
                  state: 'pending,running',
                  type: 'resource.provision'
                }
              },
              options
            )
          )
        )
        return {
          items: page.operations,
          ...(page.nextPageToken === undefined
            ? {}
            : { nextPageToken: page.nextPageToken })
        }
      }
    })
    return operations.filter(
      (operation) =>
        operation.resourceType === resourceType &&
        operation.type === 'resource.provision' &&
        isResourceOperationInProgress(operation.state)
    )
  }

  async #paginateAll<Result>(options: {
    errors: {
      overflow: string
      repeatedToken: string
      tooManyPages: string
    }
    maximumPageSize: number
    request: (pageToken: string | undefined) => Promise<Page<Result>>
  }): Promise<Result[]> {
    const items: Result[] = []
    const seenTokens = new Set<string>()
    let pageToken: string | undefined
    let pagesFetched = 0

    while (pagesFetched < MAXIMUM_PAGINATION_PAGES) {
      if (pageToken !== undefined) {
        if (seenTokens.has(pageToken)) {
          throw paginationError(options.errors.repeatedToken)
        }
        seenTokens.add(pageToken)
      }
      // biome-ignore lint/performance/noAwaitInLoops: pagination requests are sequential by protocol.
      const page = await options.request(pageToken)
      pagesFetched += 1
      if (page.items.length > options.maximumPageSize) {
        throw paginationError(options.errors.overflow)
      }
      items.push(...page.items)
      if (page.nextPageToken === undefined) {
        return items
      }
      pageToken = page.nextPageToken
    }
    throw paginationError(options.errors.tooManyPages)
  }

  async #waitForProvisionedResource(
    projectId: string,
    initial: NonNullable<GetOperationOutput>,
    ability: Extract<PlatformAbility, 'imessage' | 'sms' | 'whatsapp_business'>,
    operationRetryAfterSeconds: number
  ): Promise<OperationWithResource> {
    let result = await this.#waitForResourceOperation(
      projectId,
      initial,
      operationRetryAfterSeconds
    )
    if (result.resource === undefined) {
      result = await this.#waitForResourceOperation(
        projectId,
        await this.#refreshOperation(projectId, result.operation.operationId),
        operationRetryAfterSeconds
      )
    }
    const { resource } = result
    if (resource === undefined) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail:
            'A successful resource provisioning operation did not include its resource.',
          remoteOperationId: result.operation.operationId
        }
      )
    }
    if (!resource.abilities.includes(ability)) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail: `The provisioned resource does not have the requested ${ability} ability.`,
          next: [
            { description: 'Contact Photon support before provisioning again.' }
          ],
          remoteOperationId: result.operation.operationId
        }
      )
    }
    return { ...result, resource }
  }

  async #waitForEmailDomainConnection(
    projectId: string,
    initial: NonNullable<GetOperationOutput>,
    operationRetryAfterSeconds: number,
    returnWhenDnsRecordsReady = true
  ): Promise<EmailDomainConnection> {
    let result = initial
    this.#assertEmailDomainConnectionOperation(result.operation, projectId)
    while (isResourceOperationInProgress(result.operation.state)) {
      const selection = selectEmailDomainOperationDetail(
        result.operation.detail
      )
      if (selection.status === 'present' && returnWhenDnsRecordsReady) {
        return {
          ...automaticEmailDomainSetupResult(selection.automaticSetup),
          dnsRecords: selection.records,
          response: result
        }
      }
      if (selection.status === 'invalid') {
        throw new CliError(
          'PROJECT_PROTOCOL_ERROR',
          'Photon returned invalid email-domain setup instructions.',
          {
            remoteOperationId: result.operation.operationId
          }
        )
      }
      try {
        // biome-ignore lint/performance/noAwaitInLoops: remote operations are polled serially.
        await this.#clock.sleep(operationRetryAfterSeconds * 1000, this.#signal)
        const next = await this.getOperation(
          projectId,
          result.operation.operationId
        )
        if (next.operation.operationId !== initial.operation.operationId) {
          throw new CliError(
            'PROJECT_PROTOCOL_ERROR',
            'Photon returned an invalid project response.',
            {
              detail: 'The operation poll returned a different operation ID.',
              remoteOperationId: initial.operation.operationId
            }
          )
        }
        result = next
        this.#assertEmailDomainConnectionOperation(result.operation, projectId)
      } catch (error) {
        throw copyCliError(normalizeCliError(error), {
          remoteOperationId: initial.operation.operationId
        })
      }
    }

    let terminal = await this.#waitForResourceOperation(
      projectId,
      result,
      operationRetryAfterSeconds
    )
    if (terminal.resource === undefined) {
      const refreshed = await this.getOperation(
        projectId,
        terminal.operation.operationId
      )
      this.#assertEmailDomainConnectionOperation(refreshed.operation, projectId)
      if (refreshed.operation.operationId !== initial.operation.operationId) {
        throw new CliError(
          'PROJECT_PROTOCOL_ERROR',
          'Photon returned an invalid project response.',
          {
            detail: 'The operation refresh returned a different operation ID.',
            remoteOperationId: initial.operation.operationId
          }
        )
      }
      terminal = await this.#waitForResourceOperation(
        projectId,
        refreshed,
        operationRetryAfterSeconds
      )
    }
    const selection = selectEmailDomainOperationDetail(
      terminal.operation.detail
    )
    if (selection.status !== 'present' || terminal.resource === undefined) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid email-domain connection response.',
        {
          detail:
            'A successful email-domain operation did not include its DNS instructions and resource.',
          remoteOperationId: terminal.operation.operationId
        }
      )
    }
    if (
      terminal.resource.type !== 'email_domain' ||
      !terminal.resource.abilities.includes('email')
    ) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid email-domain resource.',
        {
          next: [
            { description: 'Contact Photon support before connecting again.' }
          ],
          remoteOperationId: terminal.operation.operationId
        }
      )
    }
    return {
      ...automaticEmailDomainSetupResult(selection.automaticSetup),
      dnsRecords: selection.records,
      response: terminal
    }
  }

  async #startTelegramBotConnection(
    projectId: string,
    idempotencyKey: string,
    accepted: AcceptedOperationCallback | undefined
  ): Promise<TelegramBotConnection> {
    const initial = await this.#acceptResourceOperation(
      (options) =>
        this.#resourceRawScope().platforms.connectTelegramBot(
          { body: {}, headers: { idempotencyKey }, path: { projectId } },
          options
        ),
      accepted
    )
    this.#assertTelegramBotConnectionOperation(initial.operation, projectId)
    return telegramBotConnection({ operation: initial.operation }, false)
  }

  async #telegramBotConnection(
    projectId: string,
    operationId: string,
    resumed: boolean
  ): Promise<TelegramBotConnection> {
    const result = await this.#refreshOperation(projectId, operationId)
    this.#assertTelegramBotConnectionOperation(result.operation, projectId)
    return telegramBotConnection(result, resumed)
  }

  #assertTelegramBotConnectionOperation(
    operation: ResourceOperation,
    projectId: string
  ): void {
    if (
      operation.projectId === projectId &&
      operation.resourceType === TELEGRAM_BOT_RESOURCE_TYPE &&
      operation.type === 'resource.provision'
    ) {
      return
    }
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid Telegram bot operation.',
      {
        remoteOperationId: operation.operationId
      }
    )
  }

  #assertEmailDomainConnectionOperation(
    operation: ResourceOperation,
    projectId: string,
    idFrom: 'person' | 'photon' = 'photon'
  ): void {
    if (operation.projectId === projectId) {
      if (
        operation.type === 'resource.provision' &&
        operation.resourceType === 'email_domain'
      ) {
        return
      }
      const detail =
        idFrom === 'person' ? notEmailDomainSetupDetail(operation) : undefined
      if (detail !== undefined) {
        throw argumentValidationError(detail, {
          next: [
            { description: 'Pass the operation ID of an email-domain setup.' }
          ]
        })
      }
    }
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid email-domain operation.',
      {
        remoteOperationId: operation.operationId
      }
    )
  }

  async #waitForRelease(
    projectId: string,
    initial: NonNullable<GetOperationOutput>,
    operationRetryAfterSeconds: number,
    release: {
      detail: string
      operationId: string
      resourceId: string
      resourceType?: string
    }
  ): Promise<NonNullable<GetOperationOutput>> {
    const expected = { ...release, projectId }
    const check = (result: NonNullable<GetOperationOutput>) =>
      validateReleaseOperation(result, expected)
    check(initial)
    return await this.#waitForResourceOperation(
      projectId,
      initial,
      operationRetryAfterSeconds,
      check
    )
  }

  async #refreshOperation(
    projectId: string,
    operationId: string
  ): Promise<NonNullable<GetOperationOutput>> {
    const refreshed = await this.getOperation(projectId, operationId)
    if (refreshed.operation.operationId !== operationId) {
      throw new CliError(
        'PROJECT_PROTOCOL_ERROR',
        'Photon returned an invalid project response.',
        {
          detail: 'The operation refresh returned a different operation ID.',
          remoteOperationId: operationId
        }
      )
    }
    return refreshed
  }

  // The operation is given and returned as the response that holds it: an
  // operation read, or a mutation's answer wrapped as { operation }.
  async #waitForResourceOperation(
    projectId: string,
    initial: NonNullable<GetOperationOutput>,
    operationRetryAfterSeconds: number,
    check?: (result: NonNullable<GetOperationOutput>) => void
  ): Promise<NonNullable<GetOperationOutput>> {
    let result = initial
    try {
      while (isResourceOperationInProgress(result.operation.state)) {
        // biome-ignore lint/performance/noAwaitInLoops: remote operations are polled serially.
        await this.#clock.sleep(operationRetryAfterSeconds * 1000, this.#signal)
        const next = await this.getOperation(
          projectId,
          result.operation.operationId
        )
        if (next.operation.operationId !== initial.operation.operationId) {
          throw new CliError(
            'PROJECT_PROTOCOL_ERROR',
            'Photon returned an invalid project response.',
            {
              detail: 'The operation poll returned a different operation ID.',
              remoteOperationId: initial.operation.operationId
            }
          )
        }
        check?.(next)
        result = next
      }
    } catch (error) {
      throw copyCliError(normalizeCliError(error), {
        remoteOperationId: initial.operation.operationId
      })
    }

    const state = result.operation.state.toLowerCase()
    if (state === 'succeeded') {
      return result
    }
    if (state === 'failed') {
      throw new CliError(
        result.operation.error?.code ?? 'PROJECT_OPERATION_FAILED',
        'Photon could not complete the resource operation.',
        {
          detail:
            result.operation.error?.detail ??
            'The remote operation failed without additional detail.',
          next: [
            {
              description:
                'Review the failure detail before starting another resource operation.'
            }
          ],
          reason: result.operation.error?.code ?? 'failed',
          remoteOperationId: result.operation.operationId
        }
      )
    }
    if (state === 'cancelled') {
      throw new CliError(
        'PROJECT_OPERATION_CANCELLED',
        'The resource operation was cancelled.',
        {
          detail:
            result.operation.error?.detail ??
            'Photon cancelled the remote operation before it completed.',
          next: [
            {
              description:
                'Start a new resource operation if it is still needed.'
            }
          ],
          reason: result.operation.error?.code ?? 'cancelled',
          remoteOperationId: result.operation.operationId
        }
      )
    }
    throw new CliError(
      'PROJECT_PROTOCOL_ERROR',
      'Photon returned an invalid project response.',
      {
        detail: `The resource operation returned unknown state "${result.operation.state}".`,
        remoteOperationId: result.operation.operationId
      }
    )
  }

  async #execute<Result>(
    request: (options?: RequestOptions) => Promise<Result>,
    sensitive = false
  ): Promise<Result> {
    try {
      return await this.#request.run(request)
    } catch (error) {
      throw normalizeSdkError(error, {
        sensitive,
        ...(this.#signal === undefined ? {} : { signal: this.#signal })
      })
    }
  }

  async #paginateEnvelope<ItemKey extends string, Result>(
    options: PaginatedEnvelopeRequest<ItemKey, Result>
  ): Promise<PaginatedEnvelope<ItemKey, Result>> {
    return await paginateEnvelope(options, PROJECT_PAGINATION)
  }

  #projectFilterQuery(filters: ProjectFilters): {
    createdAfter?: string
    createdBefore?: string
    query?: string
  } {
    return {
      ...(filters.createdAfter === undefined
        ? {}
        : { createdAfter: filters.createdAfter }),
      ...(filters.createdBefore === undefined
        ? {}
        : { createdBefore: filters.createdBefore }),
      ...(filters.search === undefined ? {} : { query: filters.search })
    }
  }
}
