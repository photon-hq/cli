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
//   open-world, or an update whose change can't be undone, such as one that
//   replaces values Photon never returns.
// - cost: what a write that charges money costs, as Photon's plans page
//   says it. Its question says it.
// - consequence: for a write that asks first, what follows from it that its
//   question's action doesn't say, such as an address that a release
//   retires for good. Its question says it. A charge says its cost instead.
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
// - secrets: the body fields that hold a secret, such as headers that carry
//   an API key. The command takes each only from a file, or - for standard
//   input, with --<flag>-file, never as a flag's value, which ps and shell
//   history keep (clig.dev: "Do not read secrets directly from flags").
//   Credential redaction covers each value it reads, so an error or --debug
//   output never prints one. The contract has no mark for a secret:
//   writeOnly also marks fields that aren't secret.
// - examples: the lines the command's help shows under EXAMPLES. A line that
//   starts with `$ ` is a command, written without the CLI's name.
// - needs: what the command needs that the production test's new project
//   doesn't have, so the production test skips it.
// - expectError: the problem code Photon answers the command with in the
//   production test, whose new project has what the command acts on only in
//   a state the command can't act on, such as the disabled webhook
//   destination it pings. The test runs it with --yes and expects that
//   refusal, which changes nothing, instead of skipping it.
// - ignoredIdempotencyKey: for a write whose contract dropped
//   Idempotency-Key because sending it again has the same effect (ADS-0003:
//   PUT and DELETE never take one, and an idempotent PATCH shouldn't), the
//   command keeps --idempotency-key
//   hidden. It still parses, so scripts that pass it keep running; given, it
//   warns and sends no key.
// - renamed: the command's previous words, and each field's previous flag
//   name, as the lock file still has them (a boolean's --no- form follows
//   its flag). Regeneration moves the lock to the new names, and the check
//   prints each rename for the release notes.
//   Remove it once the release that ships the rename is out.
// - succeeds: for a write whose response says whether the attempt it made
//   worked, such as a ping: the response values that mean it did, by field.
//   `2XX` matches any HTTP status in that class, as OpenAPI writes response
//   ranges. Any other response prints as usual, and the command exits 1, as
//   ping(8) does without a reply and curl --fail does on an HTTP error.
// - unrecorded: for a write that changes nothing Photon keeps, such as a
//   ping: the command keeps no operation journal record, so a failure leaves
//   nothing to check or replay, and a retryable one is safe to send again.
//   A write that takes Idempotency-Key keeps its record, which holds the key.
// - steps: for a problem code the operation answers with, the steps its error
//   adds, in order. Each is a description and a command written without the
//   CLI's name. `{field}` in a command is that path field's value in the
//   request, and the command gets the --org or --project the write used.
//
// groups, keyed by their words: the description of each command group the
// generated commands need where no hand-written group exists.
//
// removed, keyed by operationId: for an operation the contract no longer has,
// what happens to its released command, as the release notes say it.
// Regeneration drops a command the lock file records only when it's listed
// here, and the check prints each one for the release notes. It fails on an
// entry whose operation the contract still has. Remove it once the release
// that ships the removal is out.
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
  readonly consequence?: string
  readonly cost?: string
  readonly examples?: readonly string[]
  readonly expectError?: string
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
  readonly requireQuery?: {
    readonly field: string
    readonly obsoleteDefault: string
  }
  readonly secrets?: readonly string[]
  readonly steps?: Readonly<Record<string, readonly NameTableStep[]>>
  readonly succeeds?: Readonly<Record<string, boolean | string>>
  readonly unrecorded?: true
}

export interface NameTableStep {
  readonly description: string
  readonly run: string
}

export interface NameTable {
  readonly groups: Readonly<Record<string, string>>
  readonly operations: Readonly<Record<string, NameTableEntry>>
  readonly removed?: Readonly<Record<string, string>>
  readonly withoutCommand: Readonly<Record<string, string>>
}

export const NAME_TABLE: NameTable = {
  groups: {
    'event-type': 'Inspect the event types Photon sends',
    'org 10dlc campaign fees': 'View the fees for registering 10DLC campaigns',
    'org 10dlc campaign review-history':
      "Inspect the registry's reviews of a 10DLC campaign",
    'org billing account': "View the organization's billing account",
    'org billing contact': 'View and set who receives billing email',
    'org billing credit':
      "View the organization's credit balance and how it changed",
    'org billing credit activity':
      "List how the organization's credit balance changed",
    'org billing current-period': "View the organization's open billing period",
    'org billing details': 'View and edit what invoices print under Bill to',
    'org billing invoice': "Inspect and pay the organization's invoices",
    'org billing invoice payment-session':
      'Get a page where a person pays an invoice',
    'org billing operation': 'Inspect organization billing operations',
    'org billing payment-action': 'List payments waiting on authentication',
    'org billing subscription': "View the organization's own subscription",
    'org connection': "Check the organization's sync with Photon sign-in",
    'org service-identity permission':
      'List the permissions a Service Identity can have',
    'project billing usage': "View the project's metered usage this period",
    'project closure': "Check a deleted project's cleanup",
    'project platform email inbox':
      'Create, view and delete hosted email inboxes',
    'project platform email metrics': 'View email delivery metrics',
    'project platform email operation':
      'Follow the creation and release of hosted email inboxes',
    'project platform email reputation':
      'View bounce and complaint rates and whether they paused sending',
    'project platform email sending-policy':
      'View email sending limits and pauses',
    'project platform filtered-otp':
      'See the verification codes Photon kept from dedicated lines',
    'project platform imessage fallback-message':
      "View and set the SMS reply for when a line can't use iMessage",
    'project platform imessage profile-sharing':
      'View and set automatic iMessage contact profile sharing',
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
    'project platform whatsapp assignment':
      'Manage WhatsApp shared-line assignments',
    'project platform whatsapp-business account phone-number':
      'List the phone numbers on the connected WhatsApp Business account',
    'project space': 'Find, create, edit and inspect spaces',
    'project space location':
      "See the live locations a space's participants share",
    'project space participant':
      "Add, remove and inspect a space's participants",
    'project telemetry export-destination':
      "Manage where Photon forwards the project's traces",
    'project user': 'Find, create and inspect users',
    'project user location': 'See the live location a user shares',
    'project user notification-status':
      'Check whether a user silenced notifications',
    'project webhook egress-address':
      'List the addresses webhooks are sent from'
  },
  operations: {
    // Adding and removing a participant change who is in a Space and leave
    // the User as it is, so they take membership's verbs, add and remove, as
    // org member remove does, in place of the rule's create and delete.
    addSpaceParticipant: {
      command: ['project', 'space', 'participant', 'add'],
      kind: 'generated'
    },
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
    // project billing plan purchase, subscription cancel and subscription
    // resume change the plan of the subscription that holds the category,
    // and wait for the billing operation.
    changeProjectSubscriptionPlan: { kind: 'hand-written' },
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
    // project platform whatsapp line profile picture set creates the upload,
    // sends the file to its upload URL and commits it, as project
    // agent-profile avatar upload does. It asks first, as the commit's marks
    // say, and names the line's phone number.
    commitWhatsappLineProfilePicture: { kind: 'hand-written' },
    countFilteredVerificationCodes: { kind: 'generated' },
    countMessages: { kind: 'generated' },
    countResourceFilteredVerificationCodes: {
      kind: 'generated',
      needs: 'a dedicated line'
    },
    countSpaces: { kind: 'generated' },
    countUsers: { kind: 'generated' },
    // The production test can't delete a destination it creates: delete
    // asks first, so the test skips it.
    createDeveloperOtelExportDestination: {
      command: ['project', 'telemetry', 'export-destination', 'create'],
      examples: [
        '$ project telemetry export-destination create --name collector --endpoint https://otlp.example.com --headers-file headers.json'
      ],
      kind: 'generated',
      needs: 'a way to delete the destination it creates',
      secrets: ['headers']
    },
    createEmailInbox: {
      examples: [
        '$ project platform email inbox create --domain bots.love --local-part concierge',
        '$ project platform email inbox create --domain bots.love --no-wait'
      ],
      kind: 'generated',
      needs:
        'an address it can claim for good, since one released is never assigned again'
    },
    createOrGetSpace: { kind: 'generated' },
    createOrGetUser: { kind: 'generated' },
    createOrganization: {
      kind: 'generated',
      needs: 'a throwaway organization, and each one sets up billing'
    },
    createOrganizationAvatarUpload: { kind: 'hand-written' },
    createOrganizationInvoicePaymentSession: { kind: 'generated' },
    // org billing payment-method setup opens the session's page in a browser.
    createOrganizationPaymentMethodSession: { kind: 'hand-written' },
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
    createTenDlcBrand: { kind: 'hand-written' },
    createTenDlcCampaign: { kind: 'hand-written' },
    createWhatsappLineProfilePictureUpload: { kind: 'hand-written' },
    createWhatsappSharedLineAssignment: { kind: 'generated' },
    // account delete names the account and asks for its email.
    deleteAccount: { kind: 'hand-written' },
    deleteDeveloperOtelExportDestination: {
      command: ['project', 'telemetry', 'export-destination', 'delete'],
      kind: 'generated'
    },
    deleteEmailInbox: {
      consequence: 'Its address is never assigned again.',
      kind: 'generated',
      needs: 'an Email inbox'
    },
    deleteMessage: { kind: 'generated' },
    deleteServiceIdentityCredential: {
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    deleteTenDlcBrand: {
      command: ['org', '10dlc', 'brand', 'delete'],
      kind: 'generated',
      needs:
        "a 10DLC brand that was never verified, and registering one takes one of the test organization's registration slots, which deleting it doesn't give back"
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
    // Under project billing plan, beside purchase, which takes a plan's ID:
    // the top-level billing points Photon CLI 1.0's billing commands to 1.0.
    getBillingPlan: {
      command: ['project', 'billing', 'plan', 'view'],
      kind: 'generated'
    },
    // Only an OAuth grant or a Service Identity is bound to one organization,
    // so this reads the credential, as auth status does.
    getCurrentOrganization: {
      command: ['auth', 'org'],
      kind: 'generated',
      needs:
        'an OAuth grant or a Service Identity credential, and the test signs in as a person'
    },
    getDeveloperOtelExportDestination: {
      command: ['project', 'telemetry', 'export-destination', 'view'],
      kind: 'generated',
      needs: 'a trace export destination'
    },
    getDeveloperOtelQuerySchema: {
      command: ['project', 'telemetry', 'schema'],
      kind: 'generated'
    },
    getDeveloperTrace: { kind: 'hand-written' },
    getEmailDeliveryMetrics: { kind: 'generated' },
    getEmailInbox: { kind: 'generated', needs: 'an Email inbox' },
    getEmailInboxOperation: {
      kind: 'generated',
      needs: 'an Email inbox operation'
    },
    getEmailReputation: { kind: 'generated' },
    getEmailSendingPolicies: { kind: 'generated' },
    getEventQuerySchema: {
      command: ['project', 'events', 'schema'],
      kind: 'generated'
    },
    getEventTypeSchema: {
      command: ['event-type', 'schema'],
      kind: 'generated'
    },
    // Photon answers only for organizations it offers the setting to, and
    // the production test's organization may not be one.
    getImessageFallbackMessage: {
      kind: 'generated',
      needs: 'an organization Photon offers the iMessage fallback message to'
    },
    getImessageProfileSharing: { kind: 'generated' },
    getMessage: {
      kind: 'generated',
      needs: 'a Message, and project message send asks before it runs'
    },
    getOAuthGrant: {
      command: ['account', 'oauth', 'connection', 'view'],
      kind: 'generated',
      needs: 'an OAuth connection, which a person approves in a browser'
    },
    getOrganizationBillingAccount: { kind: 'generated' },
    getOrganizationBillingContact: { kind: 'generated' },
    getOrganizationBillingCurrentPeriod: {
      kind: 'generated',
      needs:
        'an organization billed by invoice; one that pays by card, as the test organization does, has no open billing period'
    },
    getOrganizationBillingDetails: {
      command: ['org', 'billing', 'details', 'view'],
      kind: 'generated'
    },
    getOrganizationBillingOperation: {
      kind: 'generated',
      needs:
        'an organization billing operation: a one-off invoice or an organization fixed-charge purchase starts one, and the test buys nothing'
    },
    getOrganizationConnectionStatus: {
      command: ['org', 'connection', 'view'],
      kind: 'generated'
    },
    getOrganizationCredit: { kind: 'generated' },
    getOrganizationInvoice: {
      kind: 'generated',
      needs:
        "an invoice, which the test organization's free plans don't reliably have"
    },
    getOrganizationSsoConfiguration: {
      command: ['org', 'sso', 'view'],
      kind: 'generated'
    },
    getOrganizationSubscription: { kind: 'generated' },
    // api-key view takes the key's ID as its argument and refuses a full key,
    // as revoke does.
    getProjectApiKey: { kind: 'hand-written' },
    // project billing operation view waits until the operation settles.
    getProjectBillingOperation: { kind: 'hand-written' },
    // Its response is one array, the usage of each subscription, so it's a
    // list: text shows a row per subscription, where a view would print the
    // array as JSON.
    getProjectBillingUsage: {
      columns: [
        'category',
        'usageCents',
        'currency',
        'currentPeriodStart',
        'currentPeriodEnd'
      ],
      command: ['project', 'billing', 'usage', 'list'],
      kind: 'generated'
    },
    getProjectClosureStatus: {
      command: ['project', 'closure', 'view'],
      kind: 'generated'
    },
    getProjectEmailPlatform: { kind: 'generated' },
    getProjectSubscription: { kind: 'generated' },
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
    getSpaceParticipant: {
      kind: 'generated',
      needs:
        'a Space and one of its participants, and project space create asks before it runs'
    },
    getSsoSubscription: {
      command: ['org', 'sso', 'subscription'],
      kind: 'generated'
    },
    getTenDlcBrand: { kind: 'hand-written' },
    getTenDlcBrandOtp: {
      command: ['org', '10dlc', 'brand', 'otp', 'view'],
      kind: 'generated',
      needs: 'a sole-proprietor 10DLC brand'
    },
    getTenDlcCampaign: { kind: 'hand-written' },
    getTenDlcCampaignFees: {
      command: ['org', '10dlc', 'campaign', 'fees', 'view'],
      kind: 'generated'
    },
    getUser: {
      kind: 'generated',
      needs: 'a User, and project user create asks before it runs'
    },
    // The User's platform answers live, asked through one of the project's
    // agent lines, which the production test's new project doesn't have.
    getUserLocation: {
      kind: 'generated',
      needs: "a User and one of the project's agent lines"
    },
    getUserNotificationStatus: {
      kind: 'generated',
      needs: "a User and one of the project's agent lines"
    },
    getWebhookEventSchema: {
      command: ['project', 'webhook', 'event-type', 'schema'],
      kind: 'generated'
    },
    getWhatsappLineProfile: {
      kind: 'generated',
      needs: 'a dedicated WhatsApp line'
    },
    // A line's custom picture is its profile's, so its commands go under
    // profile, with the picture words the contract's summaries use.
    getWhatsappLineProfilePicture: {
      command: [
        'project',
        'platform',
        'whatsapp',
        'line',
        'profile',
        'picture',
        'view'
      ],
      kind: 'generated',
      needs: 'a dedicated WhatsApp line with a custom picture'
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
    listBillingPlans: {
      command: ['project', 'billing', 'plan', 'list'],
      kind: 'generated'
    },
    listDeveloperOtelExportDestinations: {
      columns: [
        'id',
        'name',
        'endpoint',
        'enabled',
        'contentMode',
        'headerNames'
      ],
      command: ['project', 'telemetry', 'export-destination', 'list'],
      kind: 'generated'
    },
    // Hand-written for the --from and --to range and filters they check
    // before they send, and for their OTLP tables.
    listDeveloperOtelLogs: { kind: 'hand-written' },
    listDeveloperTraces: { kind: 'hand-written' },
    // Its contract pages the domain observations with domainPage.nextPageToken,
    // and the generator pages only a list with nextPageToken at the top.
    listEmailRecommendations: { kind: 'hand-written' },
    listEventTypes: {
      columns: ['type', 'audience', 'description'],
      kind: 'generated'
    },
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
    // It keeps the name it had when the operation was listCreditActivity:
    // the command still lists how the credit balance changed.
    listOrganizationCreditTransactions: {
      columns: [
        'occurredAt',
        'kind',
        'amountCents',
        'currency',
        'balanceAfterCents'
      ],
      command: ['org', 'billing', 'credit', 'activity', 'list'],
      kind: 'generated'
    },
    listOrganizationInvoices: {
      columns: ['number', 'id', 'status', 'totalCents', 'currency', 'issuedAt'],
      kind: 'generated'
    },
    listOrganizationPaymentActions: { kind: 'generated' },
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
    // Every field in the table, where the default columns would leave out
    // the nullable ones. Coordinates print as JSON, as a view prints an
    // object.
    listSpaceLocations: {
      columns: ['userId', 'address', 'coordinates', 'locatedAt'],
      kind: 'generated',
      needs: "a Space with one of the project's agent lines in it"
    },
    listSpaces: {
      columns: ['id', 'platform', 'kind', 'createdAt', 'updatedAt'],
      kind: 'generated'
    },
    listTenDlcBrands: { kind: 'hand-written' },
    listTenDlcCampaignReviewHistory: {
      command: ['org', '10dlc', 'campaign', 'review-history', 'list'],
      kind: 'generated',
      needs: 'a 10DLC campaign'
    },
    listTenDlcCampaigns: { kind: 'hand-written' },
    listTenDlcCampaignUseCases: { kind: 'hand-written' },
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
    // project message mark-read's replacement: Photon marks a whole Space
    // read now, not one Message.
    markSpaceRead: {
      command: ['project', 'space', 'mark-read'],
      kind: 'generated',
      needs: 'a Space, and project space create asks before it runs'
    },
    notifyMessage: { kind: 'generated' },
    // Photon counts a delivery only when the endpoint answers with a 2xx
    // status, so only such an answer is a ping that worked. The production
    // test pings the destination it keeps disabled, which Photon refuses.
    pingWebhookDestination: {
      command: ['project', 'webhook', 'ping'],
      expectError: 'WEBHOOK_DESTINATION_DISABLED',
      kind: 'generated',
      steps: {
        WEBHOOK_DESTINATION_DISABLED: [
          {
            description: 'Enable the destination',
            run: 'project webhook edit {destinationId} --status enabled'
          },
          {
            description: 'Ping it again',
            run: 'project webhook ping {destinationId}'
          }
        ]
      },
      succeeds: { outcome: 'answered', statusCode: '2XX' },
      unrecorded: true
    },
    previewOrganizationBillingChange: { kind: 'generated' },
    // --plan-code, as project billing plan purchase names the plan.
    previewProjectBillingChange: {
      command: ['project', 'billing', 'preview'],
      flags: { planId: 'plan-code' },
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
    // Hand-written for --param name=value and its table of rows, as project
    // events query has them.
    queryDeveloperOtel: { kind: 'hand-written' },
    // Hand-written for --param name=value, one flag per SQL placeholder, as
    // 3.5.0 released it on project metrics query, and for its table of rows.
    queryEvents: { kind: 'hand-written' },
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
    removeSpaceParticipant: {
      command: ['project', 'space', 'participant', 'remove'],
      kind: 'generated'
    },
    removeWhatsappLineProfilePicture: {
      command: [
        'project',
        'platform',
        'whatsapp',
        'line',
        'profile',
        'picture',
        'remove'
      ],
      consequence:
        'The line takes at most one profile change an hour, and three in 24 hours.',
      examples: [
        '# The line keeps its name and shows no picture:',
        '$ project platform whatsapp line profile picture remove <resource-id>'
      ],
      kind: 'generated',
      line: 'resourceId'
    },
    resendOrganizationInvitation: { kind: 'generated' },
    resubmitTenDlcCampaign: { kind: 'hand-written' },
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
    // A PUT asks only when the name table marks it. This one replaces what
    // every dedicated line of the project replies over SMS to the people who
    // text it, and Photon keeps no copy of the message it replaces, so that
    // message can't be put back: it asks first, as the contract marks it
    // destructive.
    setImessageFallbackMessage: {
      command: ['project', 'platform', 'imessage', 'fallback-message', 'set'],
      confirm: true,
      consequence: 'Every dedicated line in the project uses it.',
      examples: [
        "# The project's dedicated lines reply over SMS while their number can't use iMessage:",
        '$ project platform imessage fallback-message set --enabled --message "Thanks for your message. We\'re moving this number and will reply soon."',
        '# They stop replying, and keep the message, which set sends again:',
        '$ project platform imessage fallback-message set --no-enabled --message "Thanks for your message. We\'re moving this number and will reply soon."',
        '# They stop replying, and the message is removed:',
        '$ project platform imessage fallback-message set --no-enabled --clear-message'
      ],
      kind: 'generated'
    },
    // The setting is turned on and off with --automatic and --no-automatic,
    // as org billing contact set sets the contact.
    setImessageProfileSharing: {
      command: ['project', 'platform', 'imessage', 'profile-sharing', 'set'],
      examples: [
        "# The project's dedicated lines share their contact profile automatically:",
        '$ project platform imessage profile-sharing set --automatic',
        '# They stop sharing it automatically:',
        '$ project platform imessage profile-sharing set --no-automatic'
      ],
      kind: 'generated'
    },
    setOrganizationBillingContact: {
      command: ['org', 'billing', 'contact', 'set'],
      kind: 'generated'
    },
    // The body's mode names its shape, so --name alone sets custom mode.
    setWhatsappLineProfile: {
      command: ['project', 'platform', 'whatsapp', 'line', 'profile', 'set'],
      consequence:
        'The line takes at most one profile change an hour, and three in 24 hours.',
      examples: [
        '# The line shows its own name, and a picture once picture set gives it one:',
        '$ project platform whatsapp line profile set <resource-id> --name "Acme Support"',
        "# The line shows the project's agent profile, and drops its own name and picture:",
        '$ project platform whatsapp line profile set <resource-id> --mode project',
        '# The line shows its phone number and no picture:',
        '$ project platform whatsapp line profile set <resource-id> --mode none'
      ],
      kind: 'generated',
      line: 'resourceId'
    },
    // org sso subscribe reads the quote, shows it in its question and sends
    // it back. Its 202 leads to the subscription, whose subscribing state
    // the generated poller doesn't know.
    subscribeSso: { confirm: true, kind: 'hand-written' },
    // The destination confirms it accepted the span only with success, and
    // any other answer exits 1, as project webhook ping does. The production
    // test has no destination to test.
    testDeveloperOtelExportDestination: {
      command: ['project', 'telemetry', 'export-destination', 'test'],
      kind: 'generated',
      needs: 'a trace export destination whose endpoint accepts OTLP spans',
      succeeds: { success: true },
      unrecorded: true
    },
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
    // An edit can replace the stored headers, whose values Photon never
    // returns, so the old ones can't be read back or put back: it asks first,
    // as the contract marks it destructive.
    updateDeveloperOtelExportDestination: {
      command: ['project', 'telemetry', 'export-destination', 'edit'],
      confirm: true,
      kind: 'generated',
      secrets: ['headers'],
      steps: {
        PRECONDITION_FAILED: [
          {
            description:
              'It changed after the CLI read it. See its current settings, then edit it again',
            run: 'project telemetry export-destination view {exportDestinationId}'
          }
        ]
      }
    },
    updateMessage: {
      examples: [
        '$ project message edit <message-id> --content \'{"type":"text","format":"plain","text":"It ships tomorrow."}\''
      ],
      kind: 'generated'
    },
    updateOAuthGrant: {
      command: ['account', 'oauth', 'connection', 'edit'],
      kind: 'generated',
      needs: 'an OAuth connection, which a person approves in a browser'
    },
    updateOrganization: { ignoredIdempotencyKey: true, kind: 'generated' },
    updateOrganizationBillingDetails: {
      command: ['org', 'billing', 'details', 'edit'],
      kind: 'generated'
    },
    updateOrganizationSsoPolicy: {
      command: ['org', 'sso', 'edit'],
      flags: { ssoJitEnabled: 'jit' },
      kind: 'generated'
    },
    // api-key edit takes the key's ID as its argument and refuses a full key,
    // as revoke does.
    updateProjectApiKey: { kind: 'hand-written' },
    updateServiceIdentity: {
      ignoredIdempotencyKey: true,
      kind: 'generated',
      needs:
        'a Service Identity, and the API has no way to remove one the test creates'
    },
    // --name null would name the Space "null", so the help shows the flag
    // that sends the null that clears the name.
    updateSpace: {
      examples: [
        '$ project space edit <space-id> --name "Order 1042"',
        '$ project space edit <space-id> --avatar \'{"attachmentId":"<attachment-id>"}\'',
        '# --background takes {"type":"preset","preset":"<preset>"}, or an image:',
        '$ project space edit <space-id> --background \'{"type":"image","attachmentId":"<attachment-id>"}\'',
        '# null clears the avatar or the background:',
        '$ project space edit <space-id> --background null',
        '# --clear-name sends null, which clears the name:',
        '$ project space edit <space-id> --clear-name'
      ],
      kind: 'generated'
    },
    updateTenDlcBrand: { kind: 'hand-written' },
    updateTenDlcCampaign: { kind: 'hand-written' },
    uploadAttachment: { kind: 'hand-written' },
    // otp verify reads the code without echo and keeps it out of the
    // operation journal: a replay would spend an attempt on an expired code.
    verifyTenDlcBrandOtp: { kind: 'hand-written' }
  },
  removed: {
    getMessageMetricsBackfill:
      '`project metrics backfill view` goes, with no replacement: the Events API has no backfill status. The old words say so and exit 2.',
    getMessageMetricsSqlSchema:
      "`project metrics schema` is now `project events schema`, on the Events API's getEventQuerySchema. The old words point to it and exit 2.",
    getOrganizationBillingOverview:
      'billing-v2 removed it. org billing overview points to org billing subscription view, and the open billing period is org billing current-period view.',
    getOrganizationTerms:
      'billing-v2 removed it. org billing terms view points to org billing subscription view, which shows the plan, overrides, held fixed charges and coupons.',
    listCreditActivity:
      'billing-v2 renamed it listOrganizationCreditTransactions. org billing credit activity list runs that operation now; its transactions replace entries.',
    markMessageRead:
      'The Messages API replaced it with markSpaceRead, which marks a whole Space read. `project message mark-read` goes, and its old words point to `project space mark-read <space-id>` and exit 2.',
    previewOrganizationChange:
      'billing-v2 renamed it previewOrganizationBillingChange. org billing preview runs that operation now.',
    previewProjectChange:
      'billing-v2 moved it to previewProjectBillingChange, under the project. project billing preview runs that operation now and names the subscription with --subscription-id in place of --category.',
    setSpaceTyping:
      'The Messages API replaced it with typing content on sendMessage. `project space typing` goes: send typing with `project message create --content \'{"type":"typing","active":true}\'`. The old words say so and exit 2.',
    shareSpaceProfile:
      'The Messages API replaced it with profile content on sendMessage. `project space profile share` goes: share the line\'s profile with `project message create --content \'{"type":"profile"}\'`. The old words say so and exit 2.'
  },
  withoutCommand: {}
}
