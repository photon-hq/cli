import { randomUUID } from 'node:crypto'
import type {
  AcceptOrganizationInvitationOutput,
  CancelSsoSubscriptionOutput,
  CheckOrganizationDeletionOutput,
  CloseOrganizationOutput,
  CommitOrganizationAvatarOutput,
  CreateOrganizationAvatarUploadOutput,
  CreateOrganizationInvitationInput,
  CreateOrganizationInvitationOutput,
  CreateOrganizationPaymentMethodCheckoutOutput,
  CreateServiceIdentityApiKeyOutput,
  CreateServiceIdentityM2MClientOutput,
  GetOrganizationOutput,
  GetOrganizationPaymentMethodOutput,
  GetServiceIdentityOutput,
  GetSsoSubscriptionOutput,
  GetTenDlcBrandOtpOutput,
  LeaveOrganizationOutput,
  ListOrganizationInvitationsOutput,
  ListOrganizationMembersOutput,
  ListOrganizationsOutput,
  PhotonNamespaces,
  PreviewOrganizationInvitationOutput,
  RemoveOrganizationAvatarOutput,
  RemoveOrganizationMemberOutput,
  RequestOptions,
  RevokeOrganizationInvitationOutput,
  RotateServiceIdentityCredentialSecretOutput,
  SubscribeSsoOutput,
  TransferOrganizationOwnershipOutput,
  TriggerTenDlcBrandOtpOutput,
  UpdateOrganizationMemberRoleInput,
  UpdateOrganizationMemberRoleOutput,
  VerifyTenDlcBrandOtpOutput
} from '@photon-ai/api'
import type { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import { type AvatarFile, uploadAvatarFile } from '../core/avatar.ts'
import { CliError } from '../core/errors.ts'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '../core/request.ts'
import { normalizeSdkError, responseBody } from '../core/sdk-error.ts'
import type { KnownEnumValue } from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'

export type OrganizationScope = PhotonNamespaces['organizations']

export type OrganizationMember =
  NonNullable<ListOrganizationMembersOutput>['members'][number]
export type OrganizationInvitationRole = KnownEnumValue<
  CreateOrganizationInvitationInput['body']['role']
>
export type AssignableOrganizationRole = KnownEnumValue<
  UpdateOrganizationMemberRoleInput['body']['role']
>

type RpcPaymentMethod = NonNullable<
  NonNullable<GetOrganizationPaymentMethodOutput>['paymentMethod']
>

type PaymentMethodField = 'brand' | 'expiresMonth' | 'expiresYear' | 'last4'

export type OrganizationPaymentMethod = {
  [Field in PaymentMethodField]: NonNullable<RpcPaymentMethod[Field]>
}

export interface OrganizationPaymentStatus {
  cardOnFile: boolean
  paymentMethod: OrganizationPaymentMethod | null
  response: NonNullable<GetOrganizationPaymentMethodOutput>
}

export type SsoSubscription = NonNullable<GetSsoSubscriptionOutput>

/** The price getSsoSubscription quoted, which subscribeSso sends back. */
export interface SsoQuote {
  expectedAmount: string
  expectedCurrency: string
  expectedCurrentPeriodEnd: string
}

interface OrganizationServiceOptions {
  fetch?: typeof globalThis.fetch
  request: AuthenticatedRequest
  scope: OrganizationScope
  signal?: AbortSignal
  timeoutMs?: number
}

type OrganizationRequest<Result> = (options?: RequestOptions) => Promise<Result>

const PAYMENT_BRAND_PATTERN = /^[a-z0-9][a-z0-9 _-]{0,31}$/iu
const PAYMENT_LAST_FOUR_PATTERN = /^\d{4}$/u
const MINIMUM_EXPIRATION_YEAR = 2000
const MAXIMUM_EXPIRATION_YEAR = 9999

const checkoutUrl = (value: string): string => {
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:' &&
      url.username.length === 0 &&
      url.password.length === 0
    ) {
      return value
    }
  } catch {
    // The stable protocol error below intentionally omits the capability URL.
  }
  throw new CliError(
    'ORGANIZATION_PROTOCOL_ERROR',
    'Photon returned an invalid payment checkout URL.',
    {
      debugSafe: false,
      retryable: true
    }
  )
}

const paymentProtocolError = (): CliError =>
  new CliError(
    'ORGANIZATION_PROTOCOL_ERROR',
    'Photon returned invalid payment-method details.',
    {
      debugSafe: false,
      detail:
        'The response did not match the expected safe payment display schema.',
      retryable: true
    }
  )

const selectPaymentMethod = (
  paymentMethod: NonNullable<GetOrganizationPaymentMethodOutput>['paymentMethod']
): OrganizationPaymentMethod | null => {
  if (paymentMethod === null) {
    return null
  }

  const { brand, expiresMonth, expiresYear, last4 } = paymentMethod
  const validBrand = brand !== null && PAYMENT_BRAND_PATTERN.test(brand)
  const validLastFour = last4 !== null && PAYMENT_LAST_FOUR_PATTERN.test(last4)
  const validExpirationMonth =
    expiresMonth !== null &&
    Number.isInteger(expiresMonth) &&
    expiresMonth >= 1 &&
    expiresMonth <= 12
  const validExpirationYear =
    expiresYear !== null &&
    Number.isInteger(expiresYear) &&
    expiresYear >= MINIMUM_EXPIRATION_YEAR &&
    expiresYear <= MAXIMUM_EXPIRATION_YEAR

  if (
    !(
      validBrand &&
      validLastFour &&
      validExpirationMonth &&
      validExpirationYear
    )
  ) {
    throw paymentProtocolError()
  }

  return { brand, expiresMonth, expiresYear, last4 }
}

const selectPaymentStatus = (
  result: NonNullable<GetOrganizationPaymentMethodOutput>
): OrganizationPaymentStatus => ({
  cardOnFile: result.cardOnFile,
  paymentMethod: result.cardOnFile
    ? selectPaymentMethod(result.paymentMethod)
    : null,
  response: result
})

const memberNotFound = (organizationId: string, accountId: string): CliError =>
  new CliError(
    'ORGANIZATION_MEMBER_NOT_FOUND',
    `Account ${accountId} is not an active member of organization ${organizationId}.`,
    {
      exitCode: 2,
      next: [
        {
          description: 'List active members',
          run: `${CLI_NAME} org member list`
        }
      ]
    }
  )

export class OrganizationService {
  readonly #fetch: typeof globalThis.fetch | undefined
  readonly #request: AuthenticatedRequest
  readonly #scope: OrganizationScope
  readonly #signal: AbortSignal | undefined
  readonly #timeoutMs: number

  constructor(options: OrganizationServiceOptions) {
    this.#fetch = options.fetch
    this.#request = options.request
    this.#scope = options.scope
    this.#signal = options.signal
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  async list(): Promise<NonNullable<ListOrganizationsOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.listOrganizations({}, options)
      )
    )
  }

  async get(
    organizationId: string
  ): Promise<NonNullable<GetOrganizationOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getOrganization({ path: { organizationId } }, options)
      )
    )
  }

  async checkDeletion(
    organizationId: string
  ): Promise<NonNullable<CheckOrganizationDeletionOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.checkOrganizationDeletion(
          { path: { organizationId } },
          options
        )
      )
    )
  }

  async close(
    organizationId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<CloseOrganizationOutput> {
    return await this.#execute((options) =>
      this.#scope.closeOrganization(
        {
          body: { expectedVersion },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async transferOwnership(
    organizationId: string,
    newOwnerAccountId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<TransferOrganizationOwnershipOutput> {
    return await this.#execute((options) =>
      this.#scope.transferOrganizationOwnership(
        {
          body: { expectedVersion, newOwnerAccountId },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async commitAvatar(
    organizationId: string,
    uploadId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<CommitOrganizationAvatarOutput> {
    return await this.#execute((options) =>
      this.#scope.commitOrganizationAvatar(
        {
          body: { expectedVersion, uploadId },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async removeAvatar(
    organizationId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<RemoveOrganizationAvatarOutput> {
    return await this.#execute((options) =>
      this.#scope.removeOrganizationAvatar(
        {
          body: { expectedVersion },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  // Asks for an upload, sends the image to it, and commits it at the
  // organization's version. beforeCommit records the upload first, so a
  // replay commits it instead of uploading again.
  async uploadAvatar(
    organizationId: string,
    file: AvatarFile,
    expectedVersion: string,
    idempotencyKey: string = randomUUID(),
    beforeCommit?: (uploadId: string) => Promise<void>
  ): Promise<CommitOrganizationAvatarOutput> {
    const upload: CreateOrganizationAvatarUploadOutput = await this.#execute(
      (options) =>
        this.#scope.createOrganizationAvatarUpload(
          { body: { contentType: file.contentType }, path: { organizationId } },
          options
        )
    )
    await uploadAvatarFile(upload, file, {
      ...(this.#fetch === undefined ? {} : { fetch: this.#fetch }),
      protocolErrorCode: 'ORGANIZATION_PROTOCOL_ERROR',
      ...(this.#signal === undefined ? {} : { signal: this.#signal }),
      timeoutMs: this.#timeoutMs
    })
    await beforeCommit?.(upload.uploadId)
    return await this.commitAvatar(
      organizationId,
      upload.uploadId,
      expectedVersion,
      idempotencyKey
    )
  }

  async getSsoSubscription(organizationId: string): Promise<SsoSubscription> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getSsoSubscription({ path: { organizationId } }, options)
      )
    )
  }

  async subscribeSso(
    organizationId: string,
    quote: SsoQuote,
    idempotencyKey: string = randomUUID()
  ): Promise<SubscribeSsoOutput> {
    return await this.#execute((options) =>
      this.#scope.subscribeSso(
        {
          body: quote,
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async cancelSsoSubscription(
    organizationId: string,
    idempotencyKey: string = randomUUID()
  ): Promise<CancelSsoSubscriptionOutput> {
    return await this.#execute((options) =>
      this.#scope.cancelSsoSubscription(
        { headers: { idempotencyKey }, path: { organizationId } },
        options
      )
    )
  }

  async getServiceIdentity(
    organizationId: string,
    serviceIdentityId: string
  ): Promise<NonNullable<GetServiceIdentityOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getServiceIdentity(
          { path: { organizationId, serviceIdentityId } },
          options
        )
      )
    )
  }

  // The 201 holds the key, and the request's key, a UUID, lets a retry
  // answer 200 without it. Errors leave the API's wording out of
  // diagnostics.
  async createServiceIdentityApiKey(
    organizationId: string,
    serviceIdentityId: string,
    body: { expectedIdentityVersion: string; label: string },
    idempotencyKey: string = randomUUID()
  ): Promise<NonNullable<CreateServiceIdentityApiKeyOutput>> {
    return responseBody(
      await this.#execute(
        (options) =>
          this.#scope.createServiceIdentityApiKey(
            {
              body,
              headers: { idempotencyKey },
              path: { organizationId, serviceIdentityId }
            },
            options
          ),
        true
      )
    )
  }

  // The 201 holds the M2M client's secret, and the request's key, a UUID,
  // lets a retry answer 200 without it. Errors leave the API's wording out of
  // diagnostics.
  async createServiceIdentityM2MClient(
    organizationId: string,
    serviceIdentityId: string,
    body: { expectedIdentityVersion: string; label: string },
    idempotencyKey: string = randomUUID()
  ): Promise<NonNullable<CreateServiceIdentityM2MClientOutput>> {
    return responseBody(
      await this.#execute(
        (options) =>
          this.#scope.createServiceIdentityM2MClient(
            {
              body,
              headers: { idempotencyKey },
              path: { organizationId, serviceIdentityId }
            },
            options
          ),
        true
      )
    )
  }

  // The replaced secret keeps working for expirePreviousSecretIn seconds; 0
  // stops it now. A retry with the same key answers secret null, and a new
  // key rotates again.
  async rotateServiceIdentityCredentialSecret(
    organizationId: string,
    serviceIdentityId: string,
    credentialId: string,
    expirePreviousSecretIn: number,
    idempotencyKey: string = randomUUID()
  ): Promise<NonNullable<RotateServiceIdentityCredentialSecretOutput>> {
    return responseBody(
      await this.#execute(
        (options) =>
          this.#scope.rotateServiceIdentityCredentialSecret(
            {
              body: { expirePreviousSecretIn },
              headers: { idempotencyKey },
              path: { credentialId, organizationId, serviceIdentityId }
            },
            options
          ),
        true
      )
    )
  }

  async listMembers(
    organizationId: string
  ): Promise<NonNullable<ListOrganizationMembersOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.listOrganizationMembers(
          { path: { organizationId } },
          options
        )
      )
    )
  }

  // Membership changes are guarded by the member's version, so read the
  // current active membership before changing it.
  async getActiveMember(
    organizationId: string,
    accountId: string
  ): Promise<OrganizationMember> {
    const { members } = await this.listMembers(organizationId)
    const member = members.find(
      (candidate) =>
        candidate.accountId === accountId && candidate.status === 'active'
    )
    if (member === undefined) {
      throw memberNotFound(organizationId, accountId)
    }
    return member
  }

  async updateMemberRole(
    organizationId: string,
    accountId: string,
    role: AssignableOrganizationRole,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<UpdateOrganizationMemberRoleOutput> {
    return await this.#execute((options) =>
      this.#scope.updateOrganizationMemberRole(
        {
          body: { expectedVersion, role },
          headers: { idempotencyKey },
          path: { memberAccountId: accountId, organizationId }
        },
        options
      )
    )
  }

  async getTenDlcBrandOtp(
    organizationId: string,
    brandId: string
  ): Promise<NonNullable<GetTenDlcBrandOtpOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.getTenDlcBrandOtp(
          { path: { brandId, organization_id: organizationId } },
          options
        )
      )
    )
  }

  async triggerTenDlcBrandOtp(
    organizationId: string,
    brandId: string,
    idempotencyKey: string = randomUUID()
  ): Promise<TriggerTenDlcBrandOtpOutput> {
    return await this.#execute((options) =>
      this.#scope.triggerTenDlcBrandOtp(
        {
          headers: { idempotencyKey },
          path: { brandId, organization_id: organizationId }
        },
        options
      )
    )
  }

  // The code is a secret, so an error leaves the API's wording out of
  // diagnostics.
  async verifyTenDlcBrandOtp(
    organizationId: string,
    brandId: string,
    otpPin: string,
    idempotencyKey: string = randomUUID()
  ): Promise<VerifyTenDlcBrandOtpOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.verifyTenDlcBrandOtp(
          {
            body: { otpPin },
            headers: { idempotencyKey },
            path: { brandId, organization_id: organizationId }
          },
          options
        ),
      true
    )
  }

  async removeMember(
    organizationId: string,
    accountId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<RemoveOrganizationMemberOutput> {
    return await this.#execute((options) =>
      this.#scope.removeOrganizationMember(
        {
          body: { expectedVersion },
          headers: { idempotencyKey },
          path: { memberAccountId: accountId, organizationId }
        },
        options
      )
    )
  }

  async leave(
    organizationId: string,
    expectedVersion: string,
    idempotencyKey: string = randomUUID()
  ): Promise<LeaveOrganizationOutput> {
    return await this.#execute((options) =>
      this.#scope.leaveOrganization(
        {
          body: { expectedVersion },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async createInvitation(
    organizationId: string,
    email: string,
    role: OrganizationInvitationRole,
    idempotencyKey: string = randomUUID()
  ): Promise<CreateOrganizationInvitationOutput> {
    return await this.#execute((options) =>
      this.#scope.createOrganizationInvitation(
        {
          body: { email, role },
          headers: { idempotencyKey },
          path: { organizationId }
        },
        options
      )
    )
  }

  async listInvitations(
    organizationId: string
  ): Promise<NonNullable<ListOrganizationInvitationsOutput>> {
    return responseBody(
      await this.#execute((options) =>
        this.#scope.listOrganizationInvitations(
          { path: { organizationId } },
          options
        )
      )
    )
  }

  async previewInvitation(
    token: string
  ): Promise<PreviewOrganizationInvitationOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.previewOrganizationInvitation({ body: { token } }, options),
      true
    )
  }

  async acceptInvitation(
    token: string,
    idempotencyKey: string = randomUUID()
  ): Promise<AcceptOrganizationInvitationOutput> {
    return await this.#execute(
      (options) =>
        this.#scope.acceptOrganizationInvitation(
          { body: { token }, headers: { idempotencyKey } },
          options
        ),
      true
    )
  }

  async revokeInvitation(
    organizationId: string,
    invitationId: string,
    idempotencyKey: string = randomUUID()
  ): Promise<RevokeOrganizationInvitationOutput> {
    return await this.#execute((options) =>
      this.#scope.revokeOrganizationInvitation(
        {
          headers: { idempotencyKey },
          path: { invitationId, organizationId }
        },
        options
      )
    )
  }

  async getPaymentStatus(
    organizationId: string
  ): Promise<OrganizationPaymentStatus> {
    const result = responseBody(
      await this.#execute((options) =>
        this.#scope.billing.getOrganizationPaymentMethod(
          { path: { organizationId } },
          options
        )
      )
    )
    return selectPaymentStatus(result)
  }

  async createPaymentCheckout(
    organizationId: string
  ): Promise<CreateOrganizationPaymentMethodCheckoutOutput> {
    const result = await this.#execute((options) =>
      this.#scope.billing.createOrganizationPaymentMethodCheckout(
        { path: { organizationId } },
        options
      )
    )
    return { ...result, checkoutUrl: checkoutUrl(result.checkoutUrl) }
  }

  async #execute<Result>(
    request: OrganizationRequest<Result>,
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
}
