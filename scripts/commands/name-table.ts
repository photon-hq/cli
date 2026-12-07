// Which public API operations the CLI generates commands for, and the
// exceptions to the naming rule. `pnpm generate:commands` reads it.
//
// operations, keyed by operationId:
// - kind: 'generated' makes a command from the contract once the operation
//   passes the generator's check; 'hand-written' means a workflow command
//   covers it, and the parity report lists it until one calls it. Without a
//   kind, nothing is generated yet.
// - confirm: the generated write asks before it runs whatever its risk marks
//   say, for an operation that charges money without being destructive or
//   open-world.
// - cost: what a write that charges money costs, as Photon's plans page
//   says it. Its question says it.
// - command: the command's words, where the naming rule's don't fit.
// - line: for a write on one line, the path field holding the line's
//   resource ID. Before it asks, it looks the line up, and its question
//   names the line's phone number.
// - removalFee: for a release that takes iMessage off a dedicated line,
//   which charges the removal fee Photon quotes on the line. Its question
//   names the quote it reads from the line it looks up, so it needs line.
// - flags: a flag name for a contract field, where its kebab-case doesn't fit
//   or would take a reserved name.
// - columns: the fields a list shows in text output, in order.
// - examples: the lines the command's help shows under EXAMPLES. A line that
//   starts with `$ ` is a command, written without the CLI's name.
// - needs: what the command needs that the production test's new project
//   doesn't have, so the production test skips it.
// - ignoredIdempotencyKey: for a write whose contract dropped
//   Idempotency-Key because sending it again has the same effect (ADS-0003:
//   PUT and DELETE never take one), the command keeps --idempotency-key
//   hidden. It still parses, so scripts that pass it keep running; given, it
//   warns and sends no key.
// - renamed: the command's previous words, and each field's previous flag
//   name, as the lock file still has them (a boolean's --no- form follows
//   its flag). Regeneration moves the lock to the new names, and the check
//   prints each rename for the release notes.
//   Remove it once the release that ships the rename is out.
//
// groups, keyed by their words: the description of each command group the
// generated commands need where no hand-written group exists.
//
// withoutCommand, keyed by operationId: why a public operation has no command,
// such as the issue that adds one. pnpm check:commands fails on a public
// operation that has neither a command nor a reason here, so an SDK update
// that brings a new operation needs one or the other before it merges. It
// also fails on a reason for an operation that has a command now, or that
// the contract no longer has.

export interface NameTableEntry {
  /**
   * For a write that sends a message: the body field holding the Space it
   * goes to. Before it asks, it looks the Space up, and the question names
   * the channel and what a send on it costs.
   */
  readonly channel?: string
  readonly columns?: readonly string[]
  readonly command?: readonly string[]
  readonly confirm?: true
  readonly cost?: string
  readonly examples?: readonly string[]
  readonly flags?: Readonly<Record<string, string>>
  readonly ignoredIdempotencyKey?: true
  readonly kind?: 'generated' | 'hand-written'
  readonly line?: string
  readonly needs?: string
  readonly removalFee?: true
  readonly renamed?: {
    readonly command?: readonly string[]
    readonly flags?: Readonly<Record<string, string>>
  }
}

export interface NameTable {
  readonly groups: Readonly<Record<string, string>>
  readonly operations: Readonly<Record<string, NameTableEntry>>
  readonly withoutCommand: Readonly<Record<string, string>>
}

export const NAME_TABLE: NameTable = {
  groups: {
    'org billing credit':
      "View the organization's credit balance and how it changed",
    'org billing credit activity':
      "List how the organization's credit balance changed",
    'org billing terms': 'View what the organization is billed on',
    'org connection': "Check the organization's sync with Photon sign-in",
    'org service-identity permission':
      'List the permissions a Service Identity can have',
    'project closure': "Check a deleted project's cleanup",
    'project metrics backfill': 'Check the update of historical metrics',
    'project platform email metrics': 'View email delivery metrics',
    'project platform email sending-policy':
      'View email sending limits and pauses',
    'project platform filtered-otp':
      'See the verification codes Photon kept from dedicated lines',
    'project platform resource': 'Inspect one platform resource',
    'project platform resource filtered-otp':
      'See the verification codes Photon kept from one line',
    'project platform sms line': 'Manage one SMS number',
    'project platform sms line campaign':
      "Manage an SMS number's 10DLC campaign",
    'project platform sms number': 'Find SMS numbers to purchase',
    'project platform sms number area-code':
      'List the area codes to purchase in',
    'project platform sms number country': 'List the countries to purchase in',
    'project platform whatsapp': 'Inspect and manage project WhatsApp',
    'project platform whatsapp assignment':
      'Manage WhatsApp shared-line assignments',
    'project platform whatsapp-business account phone-number':
      'List the phone numbers on the connected WhatsApp Business account',
    'project space': 'Find, create and inspect spaces',
    'project space profile': "Share a line's profile in a space",
    'project user': 'Find, create and inspect users',
    'project webhook egress-address':
      'List the addresses webhooks are sent from'
  },
  operations: {
    // A line's campaign is set and cleared, as a line's Voice profile is.
    // The question names the number, since the argument is the line's.
    assignSmsLineCampaign: {
      command: ['project', 'platform', 'sms', 'line', 'campaign', 'set'],
      ignoredIdempotencyKey: true,
      kind: 'generated',
      line: 'resourceId'
    },
    // org sso unsubscribe waits on the subscription as subscribe does.
    cancelSsoSubscription: { kind: 'hand-written' },
    // org delete runs the deletion check first: it names the blockers, or
    // the organization it would delete, and sends the check's version.
    checkOrganizationDeletion: { kind: 'hand-written' },
    // Named as az storage account check-name and aws route53domains
    // check-domain-availability name the same check.
    checkProjectSlugAvailability: {
      command: ['project', 'check-slug'],
      examples: ['$ project check-slug --slug support-bot'],
      kind: 'generated'
    },
    closeOrganization: { kind: 'hand-written' },
    // org avatar upload sends the image to the upload URL between the two
    // calls, as account avatar upload does, and commits it at the
    // organization's current version.
    commitOrganizationAvatar: { kind: 'hand-written' },
    countFilteredVerificationCodes: { kind: 'generated' },
    countMessages: { kind: 'generated' },
    countResourceFilteredVerificationCodes: {
      kind: 'generated',
      needs: 'a dedicated line'
    },
    countSpaces: { kind: 'generated' },
    countUsers: { kind: 'generated' },
    createOrGetSpace: { kind: 'generated' },
    createOrGetUser: { kind: 'generated' },
    createOrganization: {
      kind: 'generated',
      needs: 'a throwaway organization, and each one sets up billing'
    },
    createOrganizationAvatarUpload: { kind: 'hand-written' },
    createOrganizationSsoPortalLink: {
      command: ['org', 'sso', 'portal'],
      kind: 'generated',
      needs: 'an organization subscribed to SSO'
    },
    createServiceIdentity: {
      kind: 'generated',
      needs:
        'a way to remove the Service Identity it creates, which the API lacks'
    },
    // credential api-key create prints the key once and keeps it out of the
    // operation journal, as project api-key create does.
    createServiceIdentityApiKey: { kind: 'hand-written' },
    // credential m2m-client create prints the secret once and keeps it out of
    // the operation journal, as credential api-key create does.
    createServiceIdentityM2MClient: { kind: 'hand-written' },
    createWhatsappSharedLineAssignment: { kind: 'generated' },
    // account delete names the account and asks for its email.
    deleteAccount: { kind: 'hand-written' },
    deleteServiceIdentityCredential: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    disableOrganizationSso: {
      command: ['org', 'sso', 'disable'],
      kind: 'generated'
    },
    // Disconnect, as for an email domain or a Telegram bot.
    disconnectWhatsappBusinessAccount: {
      command: [
        'project',
        'platform',
        'whatsapp-business',
        'account',
        'disconnect'
      ],
      ignoredIdempotencyKey: true,
      kind: 'generated'
    },
    downloadAttachment: { kind: 'hand-written' },
    getAttachment: { kind: 'generated' },
    // Only an OAuth grant or a Service Identity is bound to one organization,
    // so this reads the credential, as auth status does.
    getCurrentOrganization: {
      command: ['auth', 'org'],
      kind: 'generated',
      needs:
        'an OAuth grant or a Service Identity credential, and the test signs in as a person'
    },
    getEmailDeliveryMetrics: { kind: 'generated' },
    getEmailSendingPolicies: { kind: 'generated' },
    getMessage: {
      kind: 'generated',
      needs: 'a Message, and project message send asks before it runs'
    },
    getMessageMetricsBackfill: { kind: 'generated' },
    getMessageMetricsSqlSchema: {
      command: ['project', 'metrics', 'schema'],
      kind: 'generated'
    },
    getOAuthGrant: {
      command: ['account', 'oauth', 'connection', 'view'],
      kind: 'generated',
      needs: 'an OAuth connection, which a person approves in a browser'
    },
    getOrganizationBillingOverview: {
      command: ['org', 'billing', 'overview'],
      kind: 'generated'
    },
    getOrganizationConnectionStatus: {
      command: ['org', 'connection', 'view'],
      kind: 'generated'
    },
    getOrganizationCredit: { kind: 'generated' },
    getOrganizationSsoConfiguration: {
      command: ['org', 'sso', 'view'],
      kind: 'generated'
    },
    getOrganizationTerms: {
      command: ['org', 'billing', 'terms', 'view'],
      kind: 'generated'
    },
    getProjectClosureStatus: {
      command: ['project', 'closure', 'view'],
      kind: 'generated'
    },
    getProjectWhatsappPlatform: { kind: 'generated' },
    getServiceIdentity: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    getServiceIdentityCredential: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    getSmsLineCampaignAssignment: {
      kind: 'generated',
      needs: 'an SMS number'
    },
    getSpace: {
      kind: 'generated',
      needs: 'a Space, and project space create asks before it runs'
    },
    getSsoSubscription: {
      command: ['org', 'sso', 'subscription'],
      kind: 'generated'
    },
    getTenDlcBrandOtp: {
      command: ['org', '10dlc', 'brand', 'otp', 'view'],
      kind: 'generated',
      needs: 'a sole-proprietor 10DLC brand'
    },
    getUser: {
      kind: 'generated',
      needs: 'a User, and project user create asks before it runs'
    },
    getWebhookEventSchema: {
      command: ['project', 'webhook', 'event-type', 'schema'],
      kind: 'generated'
    },
    getWhatsappSharedLineAssignment: {
      kind: 'generated',
      needs:
        'a WhatsApp shared-line assignment, and creating one invites a person'
    },
    listAttachments: {
      columns: ['id', 'filename', 'contentType', 'sizeBytes', 'createdAt'],
      kind: 'generated'
    },
    listCreditActivity: {
      columns: [
        'occurredAt',
        'kind',
        'amountCents',
        'currency',
        'balanceAfterCents'
      ],
      kind: 'generated'
    },
    // Its contract pages the domain observations with domainPage.nextPageToken,
    // and the generator pages only a list with nextPageToken at the top.
    listEmailRecommendations: { kind: 'hand-written' },
    listFilteredVerificationCodes: { kind: 'generated' },
    listMessages: {
      columns: ['id', 'platform', 'status', 'createdAt'],
      kind: 'generated'
    },
    listNumberAreaCodes: { kind: 'generated' },
    listNumberCountries: { kind: 'generated' },
    // account oauth scope list reads it.
    listOAuthScopes: { kind: 'hand-written' },
    // imessage, sms, email and telegram list merge the resources with the
    // operations still provisioning them, so neither operation gets a
    // generated command beside them.
    listOperations: { kind: 'hand-written' },
    listProjectSubscriptions: { kind: 'generated' },
    listResourceFilteredVerificationCodes: {
      kind: 'generated',
      needs: 'a dedicated line'
    },
    listResources: { kind: 'hand-written' },
    listServiceIdentities: { kind: 'generated' },
    listServiceIdentityCredentials: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    listServiceIdentityPermissions: { kind: 'generated' },
    listSpaces: {
      columns: ['id', 'platform', 'kind', 'createdAt', 'updatedAt'],
      kind: 'generated'
    },
    listUsers: {
      columns: ['id', 'platform', 'handle', 'kind', 'createdAt'],
      kind: 'generated'
    },
    listWebhookEgressAddresses: { kind: 'generated' },
    listWhatsappAccountPhoneNumbers: {
      kind: 'generated',
      needs: 'a connected WhatsApp Business account'
    },
    listWhatsappSharedLineAssignments: {
      columns: ['id', 'handle', 'assignedPhoneNumber', 'email', 'releasedAt'],
      kind: 'generated'
    },
    markMessageRead: {
      command: ['project', 'message', 'mark-read'],
      kind: 'generated'
    },
    previewOrganizationChange: { kind: 'generated' },
    previewProjectChange: {
      command: ['project', 'billing', 'preview'],
      kind: 'generated'
    },
    // A dedicated iMessage line charges $250 a month, and its risk marks
    // say neither destructive nor open-world.
    provisionImessageDedicatedLine: { confirm: true },
    // Purchase, as for a dedicated iMessage line and an SMS number. The
    // cost is the plans page's, for the Business plan.
    provisionWhatsappDedicatedLine: {
      command: ['project', 'platform', 'whatsapp', 'purchase'],
      confirm: true,
      cost: 'A dedicated WhatsApp line costs $250 / line / month, on the Business plan.',
      kind: 'generated'
    },
    // A POST that only reads. Its contract doesn't mark it read-only, so a
    // generated command would ask before it runs.
    queryMessageMetrics: { kind: 'hand-written' },
    refreshOrganizationSsoConnection: {
      command: ['org', 'sso', 'refresh'],
      kind: 'generated'
    },
    // Release, beside imessage purchase. It removes only iMessage from the
    // line, so delete would say too much.
    releaseImessageDedicatedLine: {
      command: ['project', 'platform', 'imessage', 'release'],
      kind: 'generated',
      line: 'resourceId',
      removalFee: true
    },
    releaseWhatsappDedicatedLine: {
      command: ['project', 'platform', 'whatsapp', 'release'],
      kind: 'generated',
      line: 'resourceId'
    },
    // Release, as for an iMessage shared-line assignment.
    releaseWhatsappSharedLineAssignment: {
      command: ['project', 'platform', 'whatsapp', 'assignment', 'release'],
      kind: 'generated'
    },
    // org avatar reset reads the organization's version first, as upload does.
    removeOrganizationAvatar: { kind: 'hand-written' },
    resendOrganizationInvitation: { kind: 'generated' },
    retryOrganizationConnectionSync: {
      command: ['org', 'connection', 'sync'],
      kind: 'generated'
    },
    // Its 202 has no Location to follow, so the command says the attempt
    // started.
    retryWebhookDelivery: { kind: 'hand-written' },
    // The previous secret's end joins secret rotate, which made it.
    revokeOrganizationOauthClientPreviousSecret: {
      command: ['org', 'oauth-client', 'secret', 'revoke-previous'],
      kind: 'generated'
    },
    revokeServiceIdentityCredentialPreviousSecret: {
      command: [
        'org',
        'service-identity',
        'credential',
        'secret',
        'revoke-previous'
      ],
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    // credential secret rotate asks first, prints the new secret once and
    // keeps it out of the operation journal, as webhook rotate-secret does.
    rotateServiceIdentityCredentialSecret: { kind: 'hand-written' },
    // The raw send, in a Space you already have. `project message send`
    // sends to a handle.
    sendMessage: {
      channel: 'spaceId',
      command: ['project', 'message', 'create'],
      examples: [
        '# To send to a phone number or an email address, use send. It finds or creates the User and the Space, then sends:',
        '$ project message send --to +14155550123 --platform sms --sender-id <agent-user-id> --text "Hello"',
        "# What each channel costs is in send's help:",
        '$ project message send --help'
      ],
      kind: 'generated'
    },
    setSpaceTyping: { kind: 'generated' },
    shareSpaceProfile: { kind: 'generated' },
    // org sso subscribe reads the quote, shows it in its question and sends
    // it back. Its 202 leads to the subscription, whose subscribing state
    // the generated poller doesn't know.
    subscribeSso: { confirm: true, kind: 'hand-written' },
    // org transfer-ownership names the organization and the new Owner in its
    // question and sends the organization's current version.
    transferOrganizationOwnership: { kind: 'hand-written' },
    // otp send names the phone it texts in its question.
    triggerTenDlcBrandOtp: { kind: 'hand-written' },
    // Clear, as for a line's Voice profile. It detaches the campaign and
    // deletes nothing.
    unassignSmsLineCampaign: {
      command: ['project', 'platform', 'sms', 'line', 'campaign', 'clear'],
      ignoredIdempotencyKey: true,
      kind: 'generated',
      line: 'resourceId'
    },
    updateOAuthGrant: {
      command: ['account', 'oauth', 'connection', 'edit'],
      kind: 'generated',
      needs: 'an OAuth connection, which a person approves in a browser'
    },
    updateOrganization: { kind: 'generated' },
    updateOrganizationSsoPolicy: {
      command: ['org', 'sso', 'edit'],
      flags: { ssoJitEnabled: 'jit' },
      kind: 'generated'
    },
    // api-key edit takes the key's ID as its argument and refuses a full key,
    // as revoke does.
    updateProjectApiKey: { kind: 'hand-written' },
    updateServiceIdentity: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    uploadAttachment: { kind: 'hand-written' },
    // otp verify reads the code without echo and keeps it out of the
    // operation journal: a replay would spend an attempt on an expired code.
    verifyTenDlcBrandOtp: { kind: 'hand-written' }
  },
  withoutCommand: {
    createTenDlcBrand:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    createTenDlcCampaign:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    getDeveloperOtelQuerySchema:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    getDeveloperTrace:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    getTenDlcBrand:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    getTenDlcCampaign:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listDeveloperOtelLogs:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listDeveloperTraces:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listTenDlcBrands:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listTenDlcCampaignReviewHistory:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listTenDlcCampaigns:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    listTenDlcCampaignUseCases:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    resubmitTenDlcCampaign:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    updateTenDlcBrand:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.',
    updateTenDlcCampaign:
      'New in public SDK 0.10.0. No CLI issue covers its command yet.'
  }
}
