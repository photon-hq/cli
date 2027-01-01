import { z } from 'zod'
import {
  type CancelSsoSubscriptionOutput,
  type CheckOrganizationDeletionOutput,
  type CommitOrganizationAvatarOutput,
  CommitOrganizationAvatarOutputSchema,
  type CreateOrganizationAvatarUploadOutput,
  type CreateOrganizationOutput,
  CreateOrganizationOutputSchema,
  type CreateOrganizationSsoPortalLinkOutput,
  CreateOrganizationSsoPortalLinkOutputSchema,
  type CreateServiceIdentityApiKeyOutput,
  CreateServiceIdentityApiKeyOutputSchema,
  type CreateServiceIdentityM2MClientOutput,
  CreateServiceIdentityM2MClientOutputSchema,
  type CreateServiceIdentityOutput,
  CreateServiceIdentityOutputSchema,
  DisableOrganizationSsoOutputSchema,
  type GetCurrentOrganizationOutput,
  GetCurrentOrganizationOutputSchema,
  type GetOAuthGrantOutput,
  GetOAuthGrantOutputSchema,
  type GetOrganizationConnectionStatusOutput,
  GetOrganizationConnectionStatusOutputSchema,
  type GetOrganizationOutput,
  type GetOrganizationSsoConfigurationOutput,
  GetOrganizationSsoConfigurationOutputSchema,
  type GetServiceIdentityCredentialOutput,
  GetServiceIdentityCredentialOutputSchema,
  GetServiceIdentityOutputSchema,
  type GetSsoSubscriptionOutput,
  GetSsoSubscriptionOutputSchema,
  type ListOrganizationMembersOutput,
  type ListServiceIdentitiesOutput,
  ListServiceIdentitiesOutputSchema,
  type ListServiceIdentityCredentialsOutput,
  ListServiceIdentityCredentialsOutputSchema,
  type ListServiceIdentityPermissionsOutput,
  ListServiceIdentityPermissionsOutputSchema,
  RefreshOrganizationSsoConnectionOutputSchema,
  RemoveOrganizationAvatarOutputSchema,
  type ResendOrganizationInvitationOutput,
  ResendOrganizationInvitationOutputSchema,
  RetryOrganizationConnectionSyncOutputSchema,
  type RevokeServiceIdentityCredentialPreviousSecretOutput,
  RevokeServiceIdentityCredentialPreviousSecretOutputSchema,
  type RotateServiceIdentityCredentialSecretOutput,
  RotateServiceIdentityCredentialSecretOutputSchema,
  type SubscribeSsoOutput,
  type TransferOrganizationOwnershipOutput,
  TransferOrganizationOwnershipOutputSchema,
  UpdateOAuthGrantOutputSchema,
  UpdateOrganizationOutputSchema,
  UpdateOrganizationSsoPolicyOutputSchema,
  UpdateServiceIdentityOutputSchema
} from '#sdk-operations'
import {
  CWD,
  type Declared,
  type GoldenCase,
  printsResponse,
  STORAGE_ORIGIN,
  unmanagedOrganization,
  withNewField
} from './support.ts'

// Organization administration: SSO and its subscription, Service Identities
// and their API keys, the organization's own lifecycle (create, edit,
// avatar, delete, ownership), its sign-in sync, and OAuth connections.

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const ORGANIZATION_PATH = `/v1/organizations/${ORGANIZATION_ID}`
const AUTH_ORGANIZATION_PATH = `/v1/auth/organizations/${ORGANIZATION_ID}`
const SSO = `${AUTH_ORGANIZATION_PATH}/sso`
const SUBSCRIPTION = `${ORGANIZATION_PATH}/sso/subscription`
const SERVICE_IDENTITIES = `${ORGANIZATION_PATH}/service-identities`
const SERVICE_IDENTITY_ID = 'pho_si_01h455vb4pex5vsknk084sn02q'
const SERVICE_IDENTITY = `${SERVICE_IDENTITIES}/${SERVICE_IDENTITY_ID}`
const CREDENTIAL_ID = 'pho_scred_01h455vb4pex5vsknk084sn02q'
const ACCOUNT_ID = 'pho_acc_00000000000000000000000002'
const NEW_OWNER_ID = 'pho_acc_00000000000000000000000003'
const INVITATION_ID = 'pho_oinv_00000000000000000000000001'
const GRANT_ID = 'pho_grt_01h455vb4pex5vsknk084sn02q'
const UPLOAD_ID = 'pho_upl_01h455vb4pex5vsknk084sn02r'
const API_KEY = 'golden-service-identity-api-key'
const M2M_CLIENT_ID = 'client_01k9yq3m7d2c8x4v6b5n0p1r2s'
const M2M_CLIENT_SECRET = 'golden-service-identity-m2m-client-secret'
const ROTATED_SECRET = 'golden-service-identity-rotated-secret'
const PORTAL_URL = 'https://sso.example.test/portal/golden-session'
const createdAt = '2026-07-31T18:00:00.000Z'
const updatedAt = '2026-08-01T18:00:00.000Z'
const periodEnd = '2026-09-01T00:00:00.000Z'

// The first bytes of a PNG file, which are what the CLI checks before it
// uploads one.
const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])

const organization = {
  avatarUrl: 'https://images.example.test/organizations/acme.png',
  billingInitialization: 'completed',
  createdAt,
  name: 'Acme',
  organizationId: ORGANIZATION_ID,
  updatedAt,
  version: '7',
  ...unmanagedOrganization
} satisfies Declared<GetOrganizationOutput>

// Staging's OAuth grant clients carry registeredAt, which production doesn't
// serve yet. Spread in, it satisfies both SDKs' types.
const registration = { registeredAt: createdAt }

const grant = {
  client: {
    ...registration,
    id: 'client_123',
    idHost: null,
    name: 'Acme Integration',
    privacyPolicyUrl: null,
    redirectHost: 'acme.example',
    source: 'developer_app',
    termsOfServiceUrl: null,
    verified: false,
    websiteUrl: 'https://acme.example'
  },
  createdAt,
  id: GRANT_ID,
  organizationId: ORGANIZATION_ID,
  projectScope: { mode: 'all' },
  scopes: ['account:read', 'project:read']
} satisfies Declared<GetOAuthGrantOutput>

const connectionStatus = {
  membership: { errorCode: null, retryAt: null, status: 'ready' },
  organization: { errorCode: null, status: 'ready' },
  organizationId: ORGANIZATION_ID,
  synchronized: true
} satisfies Declared<GetOrganizationConnectionStatusOutput>

const ssoConfiguration = {
  connectionChangedAt: createdAt,
  connectionGeneration: '2',
  connectionState: 'ready',
  connectionType: 'OktaSAML',
  desiredSsoEnforced: false,
  domains: [{ domain: 'acme.example', state: 'verified' }],
  organizationId: ORGANIZATION_ID,
  policySyncStatus: 'synced',
  providerAvailable: true,
  ssoEnforced: false,
  ssoJitEnabled: false,
  version: '3'
} satisfies Declared<GetOrganizationSsoConfigurationOutput>

const subscription = (
  fields: Partial<Declared<GetSsoSubscriptionOutput>>
): Declared<GetSsoSubscriptionOutput> => ({
  amount: '220.00',
  canConfigure: false,
  cancelsAt: null,
  currency: 'usd',
  currentPeriodEnd: periodEnd,
  failureCode: null,
  failureDetail: null,
  firstChargeAt: null,
  interval: 'monthly',
  nextRenewalAt: periodEnd,
  operationId: null,
  paymentMethodRequired: false,
  state: 'not_subscribed',
  ...fields
})

const quote = subscription({})
const subscribed = withNewField(
  subscription({
    canConfigure: true,
    firstChargeAt: createdAt,
    state: 'subscribed'
  })
)
const cancelScheduled = withNewField(
  subscription({ cancelsAt: updatedAt, state: 'cancel_scheduled' })
)

// The subscription a wait ends on. The CLI reports success only in the state
// the command asked for, as these schemas pin it.
const SubscribedSchema = GetSsoSubscriptionOutputSchema.extend({
  state: z.literal('subscribed')
})
const CancelScheduledSchema = GetSsoSubscriptionOutputSchema.extend({
  state: z.literal('cancel_scheduled')
})

const serviceIdentity = {
  appInstallationManaged: false,
  createdAt,
  createdByAccountId: ACCOUNT_ID,
  name: 'Deploy bot',
  organizationId: ORGANIZATION_ID,
  permissions: ['organization:read'],
  serviceIdentityId: SERVICE_IDENTITY_ID,
  status: 'active',
  updatedAt,
  updatedByAccountId: ACCOUNT_ID,
  version: '4'
} satisfies Declared<CreateServiceIdentityOutput>

const credential = {
  clientId: null,
  createdAt,
  expiresAt: null,
  id: CREDENTIAL_ID,
  kind: 'api_key',
  label: 'CI',
  previousSecret: null,
  secretHint: 'i-key',
  serviceIdentityId: SERVICE_IDENTITY_ID,
  updatedAt: createdAt
} satisfies Declared<
  ListServiceIdentityCredentialsOutput['credentials'][number]
>

const createdApiKey = withNewField({
  ...credential,
  secret: API_KEY
} satisfies Declared<CreateServiceIdentityApiKeyOutput>)

const m2mClient = {
  ...credential,
  clientId: M2M_CLIENT_ID,
  kind: 'm2m_client',
  label: 'Billing worker',
  previousSecret: { expiresAt: updatedAt, hint: 'ecret' },
  secretHint: 'ecret'
} satisfies Declared<GetServiceIdentityCredentialOutput>

const createdM2MClient = withNewField({
  ...m2mClient,
  previousSecret: null,
  secret: M2M_CLIENT_SECRET
} satisfies Declared<CreateServiceIdentityM2MClientOutput>)

const rotatedSecret = withNewField({
  secret: ROTATED_SECRET
} satisfies Declared<RotateServiceIdentityCredentialSecretOutput>)

// A generated write whose answer has no body prints an empty object.
const NoContentSchema = z.strictObject({})

const member = (
  accountId: string,
  role: 'member' | 'owner',
  email: string
) => ({
  account: {
    displayName: null,
    email,
    firstName: null,
    lastName: null,
    pictureUrl: 'https://images.example.test/accounts/default.png'
  },
  accountId,
  createdAt,
  joinedVia: 'invitation',
  organizationId: ORGANIZATION_ID,
  removedAt: null,
  role,
  roleManagedAt: null,
  status: 'active',
  updatedAt,
  version: '2'
})

const members = {
  members: [
    member(ACCOUNT_ID, 'owner', 'ada@example.test'),
    member(NEW_OWNER_ID, 'member', 'grace@example.test')
  ]
} satisfies Declared<ListOrganizationMembersOutput>

const transferred = withNewField({
  newOwner: member(NEW_OWNER_ID, 'owner', 'grace@example.test'),
  organizationVersion: '8',
  previousOwner: member(ACCOUNT_ID, 'member', 'ada@example.test')
} satisfies Declared<TransferOrganizationOwnershipOutput>)

const avatarUpload = withNewField({
  expiresAt: updatedAt,
  formFields: { key: `avatars/${UPLOAD_ID}`, policy: 'golden-policy' },
  uploadId: UPLOAD_ID,
  uploadUrl: `${STORAGE_ORIGIN}/avatar-uploads`
} satisfies Declared<CreateOrganizationAvatarUploadOutput>)

const uploadedOrganization = withNewField(
  organization satisfies Declared<CommitOrganizationAvatarOutput>
)
const resetOrganization = withNewField({
  ...organization,
  avatarUrl: null,
  version: '8'
})

// What org delete prints. The API answers 204 with no body.
const DeletedOrganizationSchema = z.strictObject({
  deleted: z.literal(true),
  organizationId: z.string()
})

/** Golden tests for organization administration. */
export const ORGANIZATION_ADMIN_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: [GRANT_ID],
    command: 'account oauth connection view',
    route: {
      body: withNewField(grant),
      method: 'GET',
      path: `/v1/account/oauth/grants/${GRANT_ID}`
    },
    schema: GetOAuthGrantOutputSchema,
    shows: 'Acme Integration'
  }),
  printsResponse({
    args: [GRANT_ID, '--project-scope', '{"mode":"all"}', '--yes'],
    command: 'account oauth connection edit',
    route: {
      body: withNewField(grant),
      method: 'PATCH',
      path: `/v1/account/oauth/grants/${GRANT_ID}`,
      requestBody: { projectScope: { mode: 'all' } }
    },
    schema: UpdateOAuthGrantOutputSchema,
    shows: 'Acme Integration'
  }),
  printsResponse({
    args: [],
    command: 'auth org',
    route: {
      body: withNewField(
        organization satisfies Declared<GetCurrentOrganizationOutput>
      ),
      method: 'GET',
      path: '/v1/organizations/current'
    },
    schema: GetCurrentOrganizationOutputSchema,
    shows: 'Acme'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org connection view',
    route: {
      body: withNewField(connectionStatus),
      method: 'GET',
      path: `${AUTH_ORGANIZATION_PATH}/connection-status`
    },
    schema: GetOrganizationConnectionStatusOutputSchema,
    shows: 'ready'
  }),
  printsResponse({
    args: [...ORGANIZATION, '--yes'],
    command: 'org connection sync',
    route: {
      body: withNewField(connectionStatus),
      method: 'POST',
      path: `${AUTH_ORGANIZATION_PATH}/connection-sync/retry`
    },
    schema: RetryOrganizationConnectionSyncOutputSchema,
    shows: 'ready'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org sso view',
    route: { body: withNewField(ssoConfiguration), method: 'GET', path: SSO },
    schema: GetOrganizationSsoConfigurationOutputSchema,
    shows: 'OktaSAML'
  }),
  printsResponse({
    args: [...ORGANIZATION, '--expected-version', '3', '--jit', '--yes'],
    command: 'org sso edit',
    route: {
      body: withNewField({
        ...ssoConfiguration,
        ssoJitEnabled: true,
        version: '4'
      }),
      method: 'PATCH',
      path: SSO,
      requestBody: { expectedVersion: '3', ssoJitEnabled: true }
    },
    schema: UpdateOrganizationSsoPolicyOutputSchema,
    shows: 'OktaSAML'
  }),
  printsResponse({
    args: [
      ...ORGANIZATION,
      '--expected-version',
      '3',
      '--yes',
      '--idempotency-key',
      'golden-sso-disable'
    ],
    command: 'org sso disable',
    route: {
      body: withNewField({
        ...ssoConfiguration,
        connectionState: 'not_configured',
        version: '4'
      }),
      method: 'POST',
      path: `${SSO}/disable`,
      requestBody: { expectedVersion: '3' }
    },
    schema: DisableOrganizationSsoOutputSchema,
    shows: 'not_configured'
  }),
  // The person opens the link and sets SSO up in the portal.
  printsResponse({
    args: [
      ...ORGANIZATION,
      '--return-to',
      'https://app.photon.codes/settings/sso',
      '--yes'
    ],
    command: 'org sso portal',
    route: {
      body: withNewField({
        url: PORTAL_URL
      } satisfies Declared<CreateOrganizationSsoPortalLinkOutput>),
      method: 'POST',
      path: `${SSO}/portal`,
      requestBody: { returnTo: 'https://app.photon.codes/settings/sso' }
    },
    schema: CreateOrganizationSsoPortalLinkOutputSchema,
    shows: PORTAL_URL
  }),
  printsResponse({
    args: [...ORGANIZATION, '--yes'],
    command: 'org sso refresh',
    route: {
      body: withNewField(ssoConfiguration),
      method: 'POST',
      path: `${SSO}/refresh`
    },
    schema: RefreshOrganizationSsoConnectionOutputSchema,
    shows: 'OktaSAML'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org sso subscription',
    route: { body: withNewField(quote), method: 'GET', path: SUBSCRIPTION },
    schema: GetSsoSubscriptionOutputSchema,
    shows: '220.00'
  }),
  // The quote from the first read goes back with the request. The CLI reads
  // the organization for its question, and the subscription until Photon has
  // charged it.
  {
    args: [
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-sso-subscribe'
    ],
    command: 'org sso subscribe',
    document: subscribed,
    routes: [
      { body: quote, method: 'GET', path: SUBSCRIPTION, unshown: true },
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: { accepted: true } satisfies Declared<SubscribeSsoOutput>,
        headers: { location: SUBSCRIPTION },
        method: 'POST',
        path: SUBSCRIPTION,
        requestBody: {
          expectedAmount: '220.00',
          expectedCurrency: 'usd',
          expectedCurrentPeriodEnd: periodEnd
        },
        status: 202,
        unshown: true
      },
      { body: subscribed, method: 'GET', path: SUBSCRIPTION }
    ],
    schema: SubscribedSchema,
    shows: 'Subscribed the organization to SSO.'
  },
  // --promotion-code goes into the body beside the quote, as the contract
  // names it.
  {
    args: [
      ...ORGANIZATION,
      '--promotion-code',
      'SSO-SPRING',
      '--yes',
      '--idempotency-key',
      'golden-sso-subscribe-promotion'
    ],
    command: 'org sso subscribe',
    document: subscribed,
    routes: [
      { body: quote, method: 'GET', path: SUBSCRIPTION, unshown: true },
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: { accepted: true } satisfies Declared<SubscribeSsoOutput>,
        headers: { location: SUBSCRIPTION },
        method: 'POST',
        path: SUBSCRIPTION,
        requestBody: {
          expectedAmount: '220.00',
          expectedCurrency: 'usd',
          expectedCurrentPeriodEnd: periodEnd,
          promotionCode: 'SSO-SPRING'
        },
        status: 202,
        unshown: true
      },
      { body: subscribed, method: 'GET', path: SUBSCRIPTION }
    ],
    schema: SubscribedSchema,
    shows: 'Subscribed the organization to SSO.'
  },
  {
    args: [
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-sso-unsubscribe'
    ],
    command: 'org sso unsubscribe',
    document: cancelScheduled,
    routes: [
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: {
          accepted: true
        } satisfies Declared<CancelSsoSubscriptionOutput>,
        headers: { location: SUBSCRIPTION },
        method: 'POST',
        path: `${SUBSCRIPTION}/cancel`,
        status: 202,
        unshown: true
      },
      { body: cancelScheduled, method: 'GET', path: SUBSCRIPTION }
    ],
    schema: CancelScheduledSchema,
    shows: "Cancelled the organization's SSO subscription."
  },
  printsResponse({
    args: ['--name', 'Acme', '--yes', '--idempotency-key', 'golden-org-create'],
    command: 'org create',
    route: {
      body: withNewField(
        organization satisfies Declared<CreateOrganizationOutput>
      ),
      method: 'POST',
      path: '/v1/organizations',
      requestBody: { name: 'Acme' },
      status: 201
    },
    schema: CreateOrganizationOutputSchema,
    shows: 'Acme'
  }),
  printsResponse({
    args: [
      ...ORGANIZATION,
      '--expected-version',
      '7',
      '--name',
      'Acme Corp',
      '--yes',
      '--idempotency-key',
      'golden-org-edit'
    ],
    command: 'org edit',
    route: {
      body: withNewField({ ...organization, name: 'Acme Corp', version: '8' }),
      method: 'PATCH',
      path: ORGANIZATION_PATH,
      requestBody: { expectedVersion: '7', name: 'Acme Corp' }
    },
    schema: UpdateOrganizationOutputSchema,
    shows: 'Acme Corp'
  }),
  printsResponse({
    args: [
      INVITATION_ID,
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-invitation-resend'
    ],
    command: 'org invitation resend',
    route: {
      body: withNewField({
        acceptedAt: null,
        acceptedByAccountId: null,
        allProjects: true,
        createdAt,
        email: 'grace@example.test',
        expiresAt: periodEnd,
        invitationId: INVITATION_ID,
        invitedByAccountId: ACCOUNT_ID,
        organizationId: ORGANIZATION_ID,
        role: 'member',
        status: 'pending',
        updatedAt
      } satisfies Declared<ResendOrganizationInvitationOutput>),
      method: 'POST',
      path: `${ORGANIZATION_PATH}/invitations/${INVITATION_ID}/resend`
    },
    schema: ResendOrganizationInvitationOutputSchema,
    shows: 'grace@example.test'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org service-identity list',
    route: {
      body: withNewField({
        serviceIdentities: [withNewField(serviceIdentity)]
      } satisfies Declared<ListServiceIdentitiesOutput>),
      method: 'GET',
      path: `${SERVICE_IDENTITIES}?pageSize=30`
    },
    schema: ListServiceIdentitiesOutputSchema,
    shows: 'Deploy bot'
  }),
  printsResponse({
    args: [
      ...ORGANIZATION,
      '--name',
      'Deploy bot',
      '--permissions',
      '["organization:read"]',
      '--yes',
      '--idempotency-key',
      'golden-service-identity-create'
    ],
    command: 'org service-identity create',
    route: {
      body: withNewField(serviceIdentity),
      method: 'POST',
      path: SERVICE_IDENTITIES,
      requestBody: { name: 'Deploy bot', permissions: ['organization:read'] }
    },
    schema: CreateServiceIdentityOutputSchema,
    shows: 'Deploy bot'
  }),
  printsResponse({
    args: [SERVICE_IDENTITY_ID, ...ORGANIZATION],
    command: 'org service-identity view',
    route: {
      body: withNewField(serviceIdentity),
      method: 'GET',
      path: SERVICE_IDENTITY
    },
    schema: GetServiceIdentityOutputSchema,
    shows: 'Deploy bot'
  }),
  printsResponse({
    args: [
      SERVICE_IDENTITY_ID,
      ...ORGANIZATION,
      '--expected-version',
      '4',
      '--status',
      'disabled',
      '--yes',
      '--idempotency-key',
      'golden-service-identity-edit'
    ],
    command: 'org service-identity edit',
    route: {
      body: withNewField({
        ...serviceIdentity,
        status: 'disabled',
        version: '5'
      }),
      method: 'PATCH',
      path: SERVICE_IDENTITY,
      requestBody: { expectedVersion: '4', status: 'disabled' }
    },
    schema: UpdateServiceIdentityOutputSchema,
    shows: 'Deploy bot'
  }),
  printsResponse({
    args: ORGANIZATION,
    command: 'org service-identity permission list',
    route: {
      body: withNewField({
        permissions: ['organization:read', 'project:read']
      } satisfies Declared<ListServiceIdentityPermissionsOutput>),
      method: 'GET',
      path: `${SERVICE_IDENTITIES}/permissions`
    },
    schema: ListServiceIdentityPermissionsOutputSchema,
    shows: 'project:read'
  }),
  printsResponse({
    args: [SERVICE_IDENTITY_ID, ...ORGANIZATION],
    command: 'org service-identity credential list',
    route: {
      body: withNewField({
        credentials: [withNewField(credential)]
      } satisfies Declared<ListServiceIdentityCredentialsOutput>),
      method: 'GET',
      path: `${SERVICE_IDENTITY}/credentials`
    },
    schema: ListServiceIdentityCredentialsOutputSchema,
    shows: 'CI'
  }),
  // The identity's version from the first read goes with the request. The
  // key is printed once, and the journal never holds it.
  {
    args: [
      SERVICE_IDENTITY_ID,
      '--label',
      'CI',
      ...ORGANIZATION,
      '--idempotency-key',
      'golden-service-identity-api-key'
    ],
    checkedSecret: 'secret',
    command: 'org service-identity credential api-key create',
    document: createdApiKey,
    routes: [
      {
        body: serviceIdentity,
        method: 'GET',
        path: SERVICE_IDENTITY,
        unshown: true
      },
      {
        body: createdApiKey,
        headers: {
          location: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}`
        },
        method: 'POST',
        path: `${SERVICE_IDENTITY}/credentials/api-keys`,
        requestBody: { expectedIdentityVersion: '4', label: 'CI' },
        status: 201
      }
    ],
    schema: CreateServiceIdentityApiKeyOutputSchema,
    shows: API_KEY
  },
  printsResponse({
    args: [SERVICE_IDENTITY_ID, CREDENTIAL_ID, ...ORGANIZATION],
    command: 'org service-identity credential view',
    route: {
      body: withNewField({
        ...m2mClient,
        previousSecret: withNewField(m2mClient.previousSecret)
      }),
      method: 'GET',
      path: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}`
    },
    schema: GetServiceIdentityCredentialOutputSchema,
    shows: M2M_CLIENT_ID
  }),
  {
    args: [SERVICE_IDENTITY_ID, CREDENTIAL_ID, ...ORGANIZATION, '--yes'],
    command: 'org service-identity credential delete',
    document: {},
    routes: [
      {
        method: 'DELETE',
        path: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}`,
        status: 204
      }
    ],
    schema: NoContentSchema,
    shows: 'Delete a Service Identity credential',
    showsNoApiText: true
  },
  // The identity's version from the first read goes with the request. The
  // secret is printed once, and the journal never holds it.
  {
    args: [
      SERVICE_IDENTITY_ID,
      '--label',
      'Billing worker',
      ...ORGANIZATION,
      '--idempotency-key',
      'golden-service-identity-m2m-client'
    ],
    checkedSecret: 'secret',
    command: 'org service-identity credential m2m-client create',
    document: createdM2MClient,
    routes: [
      {
        body: serviceIdentity,
        method: 'GET',
        path: SERVICE_IDENTITY,
        unshown: true
      },
      {
        body: createdM2MClient,
        headers: {
          location: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}`
        },
        method: 'POST',
        path: `${SERVICE_IDENTITY}/credentials/m2m-clients`,
        requestBody: {
          expectedIdentityVersion: '4',
          label: 'Billing worker'
        },
        status: 201
      }
    ],
    schema: CreateServiceIdentityM2MClientOutputSchema,
    shows: M2M_CLIENT_SECRET
  },
  printsResponse({
    args: [
      SERVICE_IDENTITY_ID,
      CREDENTIAL_ID,
      ...ORGANIZATION,
      '--idempotency-key',
      'golden-service-identity-secret-rotate',
      '--yes'
    ],
    checkedSecret: 'secret',
    command: 'org service-identity credential secret rotate',
    route: {
      body: rotatedSecret,
      method: 'POST',
      path: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}/rotate-secret`,
      requestBody: { expirePreviousSecretIn: 3600 }
    },
    schema: RotateServiceIdentityCredentialSecretOutputSchema,
    shows: ROTATED_SECRET,
    showsNoApiText: true
  }),
  // The previous secret ends now; the credential comes back without it.
  printsResponse({
    args: [SERVICE_IDENTITY_ID, CREDENTIAL_ID, ...ORGANIZATION, '--yes'],
    command: 'org service-identity credential secret revoke-previous',
    route: {
      body: withNewField({
        ...m2mClient,
        previousSecret: null
      } satisfies Declared<RevokeServiceIdentityCredentialPreviousSecretOutput>),
      method: 'POST',
      path: `${SERVICE_IDENTITY}/credentials/${CREDENTIAL_ID}/revoke-previous-secret`
    },
    schema: RevokeServiceIdentityCredentialPreviousSecretOutputSchema,
    shows: M2M_CLIENT_ID
  }),
  {
    args: [
      `${CWD}/avatar.png`,
      ...ORGANIZATION,
      '--idempotency-key',
      'golden-org-avatar-upload'
    ],
    command: 'org avatar upload',
    document: uploadedOrganization,
    files: { 'avatar.png': PNG },
    routes: [
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: avatarUpload,
        method: 'POST',
        path: `${ORGANIZATION_PATH}/avatar/uploads`,
        requestBody: { contentType: 'image/png' },
        status: 201
      },
      {
        method: 'POST',
        path: '/avatar-uploads',
        requestBody: { ...avatarUpload.formFields, file: 'avatar.png' },
        status: 204
      },
      {
        body: uploadedOrganization,
        method: 'POST',
        path: `${ORGANIZATION_PATH}/avatar/commit`,
        requestBody: { expectedVersion: '7', uploadId: UPLOAD_ID }
      }
    ],
    schema: CommitOrganizationAvatarOutputSchema,
    shows: 'Uploaded the organization avatar.'
  },
  {
    args: [
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-org-avatar-reset'
    ],
    command: 'org avatar reset',
    document: resetOrganization,
    routes: [
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: resetOrganization,
        method: 'DELETE',
        path: `${ORGANIZATION_PATH}/avatar`,
        requestBody: { expectedVersion: '7' }
      }
    ],
    schema: RemoveOrganizationAvatarOutputSchema,
    shows: 'Reset the organization avatar.'
  },
  // The deletion check gives the version the delete sends.
  {
    args: [...ORGANIZATION, '--yes', '--idempotency-key', 'golden-org-delete'],
    command: 'org delete',
    document: { deleted: true, organizationId: ORGANIZATION_ID },
    routes: [
      {
        body: withNewField({
          blockers: [],
          canDelete: true,
          organizationId: ORGANIZATION_ID,
          version: '7'
        } satisfies Declared<CheckOrganizationDeletionOutput>),
        method: 'GET',
        path: `${ORGANIZATION_PATH}/deletion-check`,
        unshown: true
      },
      {
        method: 'DELETE',
        path: ORGANIZATION_PATH,
        requestBody: { expectedVersion: '7' },
        status: 204
      }
    ],
    schema: DeletedOrganizationSchema,
    shows: `Deleted organization ${ORGANIZATION_ID}.`,
    showsNoApiText: true
  },
  // It reads the organization and its members at once, for its question
  // and the organization's version.
  {
    args: [
      NEW_OWNER_ID,
      ...ORGANIZATION,
      '--yes',
      '--idempotency-key',
      'golden-org-transfer-ownership'
    ],
    command: 'org transfer-ownership',
    concurrent: 2,
    document: transferred,
    routes: [
      {
        body: organization,
        method: 'GET',
        path: ORGANIZATION_PATH,
        unshown: true
      },
      {
        body: members,
        method: 'GET',
        path: `${ORGANIZATION_PATH}/members?pageSize=100`,
        unshown: true
      },
      {
        body: transferred,
        method: 'POST',
        path: `${ORGANIZATION_PATH}/transfer-ownership`,
        requestBody: { expectedVersion: '7', newOwnerAccountId: NEW_OWNER_ID }
      }
    ],
    schema: TransferOrganizationOwnershipOutputSchema,
    shows: `Made account ${NEW_OWNER_ID} the Owner of organization ${ORGANIZATION_ID}.`,
    showsNoApiText: true
  }
]
