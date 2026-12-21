// The public requests hand-written commands send, other than GETs, and how
// each meets the two rules the generator holds generated writes to: every
// top-level request-body field takes a flag, and a write asks before it's
// sent when its risk marks call for a question (questionReasons in
// scripts/commands/model.ts: open-world, or destructive on anything but
// PATCH or PUT). `pnpm check:commands` reads this table to hold the
// hand-written commands to both.
//
// Keyed by the command's words, then by the operationId of each public
// request it sends: any operation but a GET, so the read-only POSTs a command
// sends with its write, such as an upload session or a preview, count too. A
// request without body fields needs an entry only when its marks call for a
// question.
// - flags: the flags or positional arguments that set a field whose
//   kebab-case name isn't one of the command's, such as --permission for
//   permissions. A nested field whose parts each have a flag names each of
//   them.
// - withoutFlag: a field the command takes no flag for, and why: the command
//   sets it itself, or it can't apply to what the command does.
// - withoutQuestion: why the command sends the request at once, although its
//   marks call for a question.
//
// The flags check lists each field without a flag. It fails on a public
// request with a body that a hand-written file calls and no command here
// sends; on a field that has no flag and no reason here; and on an entry that
// no longer holds: words that name no public hand-written command, a request
// it no longer lists, a field the body doesn't have, a flag the command
// doesn't take, or a reason for a field that has a flag now.
//
// The question check lists each request a command sends without asking, and
// why. It fails on a public request whose marks call for a question that a
// hand-written file calls and no command here sends; on one a command sends
// without asking and without a reason here; and on a reason that no longer
// holds: the request's marks don't call for a question, or the command asks
// now.
//
// It reads the source for the requests it calls, not for which command
// calls them, so it can't tell when a second command starts sending a
// request another one lists: list it under each command that sends it. It
// matches a field to a flag by name, so the command's tests show that the
// flag's value reaches the body. And it counts a command as asking when it
// takes --yes, which confirmRiskyAction reads (src/commands/helpers.ts), so
// the command's tests show that it asks before it sends the request.

export interface HandWrittenWrite {
  readonly flags?: Readonly<Record<string, string | readonly string[]>>
  readonly withoutFlag?: Readonly<Record<string, string>>
  readonly withoutQuestion?: string
}

export type HandWrittenWrites = Readonly<
  Record<string, Readonly<Record<string, HandWrittenWrite>>>
>

const readVersion = (resource: string): string =>
  `The ${resource}'s version, which the command reads just before it writes, so Photon refuses the write if the ${resource} changed since.`

const UPLOAD_ID =
  'The upload the command starts for the file, then commits once the file is sent.'

const CONTENT_TYPE =
  "Detected from the file's first bytes, JPEG, PNG or WebP, so it always matches the file the command uploads."

const PROTOCOL =
  'Only sip is supported: the contract allows no other value, and Photon sets it.'

const SSO_QUOTE =
  'From the SSO price the command reads and shows before it asks, so Photon refuses the subscription if the price changed since.'

const NO_PROMOTION_CODE =
  'Photon redeems a promotion code only with an upgrade or a first plan, which this change never is.'

const PREVIEW_ADDITIONS =
  'Prices fixed charges to add once an upgrade applies, and the command changes the plan alone.'

const PREVIEW_FIXED_CHARGE =
  "The other kind of preview, a fixed charge's change, such as a line; the command previews a plan change."

const CANCEL_PLAN_CODE =
  "The category's default plan, which the command reads from the plan catalog: cancelling moves to it at the end of the billing period."

const SUBSCRIPTION_OF_CATEGORY =
  "The subscription that holds --category, which the command reads from the project's subscriptions."

const PREVIEW_TYPE =
  'Always plan_change: the command previews the plan change it makes.'

const WHATSAPP_SMS_PURCHASE =
  'Only the interactive wizard buys a number, any US number at full price. To pick the area code or use a promotion code, buy it with project platform sms purchase and pass its resource ID with --voip-resource-id.'

export const HAND_WRITTEN_WRITES: HandWrittenWrites = {
  'account avatar reset': { resetAccountProfilePicture: {} },
  'account avatar upload': {
    commitAccountProfilePicture: { withoutFlag: { uploadId: UPLOAD_ID } },
    createAccountProfilePictureUpload: {
      withoutFlag: { contentType: CONTENT_TYPE }
    }
  },
  'account delete': { deleteAccount: {} },
  'account edit': { updateAccount: {} },
  'account oauth connection revoke': { revokeOAuthGrant: {} },
  'account service-key create': { createAccountServiceKey: {} },
  'account service-key revoke': { revokeAccountServiceKey: {} },
  login: {
    deviceToken: {
      withoutFlag: {
        device_code:
          'The device code Photon returns when sign-in starts (OAuth 2.0 device authorization grant, RFC 8628).',
        grant_type:
          'Fixed by the step: the device code grant while signing in, the refresh token grant when a session renews.',
        refresh_token:
          "The stored session's refresh token, sent when the session renews."
      },
      withoutQuestion:
        'It finishes the sign-in the person just approved in the browser, or renews the stored session. Approving in the browser is the question, and gh auth login and gcloud auth login ask nothing more. It is destructive only because it uses up the device code or the old refresh token.'
    }
  },
  'org 10dlc brand create': {
    createTenDlcBrand: { flags: { profile: 'profile-file' } }
  },
  'org 10dlc brand edit': {
    updateTenDlcBrand: { flags: { profile: 'profile-file' } }
  },
  'org 10dlc brand otp send': { triggerTenDlcBrandOtp: {} },
  'org 10dlc brand otp verify': {
    verifyTenDlcBrandOtp: { flags: { otpPin: 'code' } }
  },
  'org 10dlc campaign create': {
    createTenDlcCampaign: {
      flags: {
        description: 'campaign-file',
        embeddedLinkSample: 'campaign-file',
        embeddedLinks: 'campaign-file',
        embeddedPhoneNumbers: 'campaign-file',
        helpKeywords: 'campaign-file',
        helpMessage: 'campaign-file',
        messageFlow: 'campaign-file',
        name: 'campaign-file',
        optInKeywords: 'campaign-file',
        optInMessage: 'campaign-file',
        optOutKeywords: 'campaign-file',
        optOutMessage: 'campaign-file',
        privacyPolicyUrl: 'campaign-file',
        sampleMessages: 'campaign-file',
        subscriberHelp: 'campaign-file',
        subscriberOptIn: 'campaign-file',
        subscriberOptOut: 'campaign-file',
        termsAndConditionsAccepted: 'campaign-file',
        termsAndConditionsUrl: 'campaign-file',
        useCases: 'campaign-file'
      },
      withoutFlag: {
        promotionCode:
          "The campaign file's schema doesn't take it yet, so the command registers a campaign without a promotion code."
      }
    }
  },
  'org 10dlc campaign edit': {
    updateTenDlcCampaign: {
      flags: {
        description: 'update-file',
        embeddedLinkSample: 'update-file',
        embeddedLinks: 'update-file',
        embeddedPhoneNumbers: 'update-file',
        helpKeywords: 'update-file',
        helpMessage: 'update-file',
        messageFlow: 'update-file',
        optInKeywords: 'update-file',
        optInMessage: 'update-file',
        optOutKeywords: 'update-file',
        optOutMessage: 'update-file',
        privacyPolicyUrl: 'update-file',
        sampleMessages: ['sample-message', 'update-file'],
        termsAndConditionsUrl: 'update-file'
      }
    }
  },
  'org 10dlc campaign resubmit': {
    resubmitTenDlcCampaign: { flags: { appealReason: 'resubmit-file' } }
  },
  'org avatar reset': {
    removeOrganizationAvatar: {
      withoutFlag: { expectedVersion: readVersion('organization') }
    }
  },
  'org avatar upload': {
    commitOrganizationAvatar: {
      withoutFlag: {
        expectedVersion: readVersion('organization'),
        uploadId: UPLOAD_ID
      },
      withoutQuestion:
        "It replaces the organization's avatar with the uploaded file and discards the previous one: an update that overwrites, which doesn't ask, as in gh, gcloud and Stripe's CLI, and as account avatar upload's PUT doesn't. The contract sends this one as a POST, so the method alone calls for a question."
    },
    createOrganizationAvatarUpload: {
      withoutFlag: { contentType: CONTENT_TYPE }
    }
  },
  'org billing payment-method setup': {
    createOrganizationPaymentMethodSession: {}
  },
  'org delete': {
    closeOrganization: {
      withoutFlag: { expectedVersion: readVersion('organization') }
    }
  },
  'org invitation accept': {
    acceptOrganizationInvitation: { flags: { token: 'token-file' } }
  },
  'org invitation preview': {
    previewOrganizationInvitation: { flags: { token: 'token-file' } }
  },
  'org invitation revoke': { revokeOrganizationInvitation: {} },
  'org leave': {
    leaveOrganization: {
      withoutFlag: { expectedVersion: readVersion('membership') }
    }
  },
  'org member edit': {
    updateOrganizationMemberRole: {
      withoutFlag: { expectedVersion: readVersion('membership') }
    }
  },
  'org member invite': { createOrganizationInvitation: {} },
  'org member remove': {
    removeOrganizationMember: {
      withoutFlag: { expectedVersion: readVersion('membership') }
    }
  },
  'org oauth-client create': {
    createOrganizationOauthClient: {
      flags: { redirectUris: 'redirect-uri', scopes: 'scope' }
    }
  },
  'org oauth-client delete': { deleteOrganizationOauthClient: {} },
  'org oauth-client secret rotate': {
    rotateOrganizationOauthClientSecret: {}
  },
  'org oauth-client update': {
    updateOrganizationOauthClient: {
      flags: { redirectUris: 'redirect-uri', scopes: 'scope' }
    }
  },
  'org service-identity credential api-key create': {
    createServiceIdentityApiKey: {
      withoutFlag: { expectedIdentityVersion: readVersion('Service Identity') }
    }
  },
  'org service-identity credential m2m-client create': {
    createServiceIdentityM2MClient: {
      withoutFlag: { expectedIdentityVersion: readVersion('Service Identity') }
    }
  },
  'org service-identity credential secret rotate': {
    rotateServiceIdentityCredentialSecret: {}
  },
  'org sso subscribe': {
    subscribeSso: {
      withoutFlag: {
        expectedAmount: SSO_QUOTE,
        expectedCurrency: SSO_QUOTE,
        expectedCurrentPeriodEnd: SSO_QUOTE
      }
    }
  },
  'org sso unsubscribe': { cancelSsoSubscription: {} },
  'org transfer-ownership': {
    transferOrganizationOwnership: {
      flags: { newOwnerAccountId: 'account-id' },
      withoutFlag: { expectedVersion: readVersion('organization') }
    }
  },
  'project agent-profile avatar reset': { resetAgentProfileAvatar: {} },
  'project agent-profile avatar upload': {
    commitAgentProfileAvatar: { withoutFlag: { uploadId: UPLOAD_ID } },
    createAgentProfileAvatarUpload: {
      withoutFlag: { contentType: CONTENT_TYPE }
    }
  },
  'project agent-profile edit': { updateAgentProfile: {} },
  'project api-key create': {
    createProjectApiKey: { flags: { permissions: 'permission' } }
  },
  'project api-key edit': {
    updateProjectApiKey: { flags: { permissions: 'permission' } }
  },
  'project api-key revoke': { revokeProjectApiKey: {} },
  'project billing plan purchase': {
    changeProjectSubscriptionPlan: { flags: { planId: 'plan-code' } },
    previewProjectBillingChange: {
      flags: { planId: 'plan-code' },
      withoutFlag: {
        additions: PREVIEW_ADDITIONS,
        fixedCharge: PREVIEW_FIXED_CHARGE,
        subscriptionId: SUBSCRIPTION_OF_CATEGORY,
        type: PREVIEW_TYPE
      }
    }
  },
  'project billing subscription cancel': {
    changeProjectSubscriptionPlan: {
      withoutFlag: {
        planId: CANCEL_PLAN_CODE,
        promotionCode: NO_PROMOTION_CODE
      }
    },
    previewProjectBillingChange: {
      withoutFlag: {
        additions: PREVIEW_ADDITIONS,
        fixedCharge: PREVIEW_FIXED_CHARGE,
        planId: CANCEL_PLAN_CODE,
        promotionCode: NO_PROMOTION_CODE,
        subscriptionId: SUBSCRIPTION_OF_CATEGORY,
        type: PREVIEW_TYPE
      }
    }
  },
  'project billing subscription resume': {
    changeProjectSubscriptionPlan: {
      withoutFlag: {
        planId:
          "The plan the project holds, which the command reads from the project's subscriptions: keeping it drops the change scheduled for the period end.",
        promotionCode: NO_PROMOTION_CODE
      }
    }
  },
  'project create': { createProject: {} },
  'project delete': { deleteProject: {} },
  'project edit': { updateProject: {} },
  'project events query': {
    queryEvents: { flags: { parameters: 'param' } }
  },
  'project message send': {
    createOrGetSpace: {
      flags: { participantIds: ['sender-id', 'to'] },
      withoutFlag: {
        name: 'A name for a new group Space, and send finds or creates a direct Space with the one recipient --to names, where Photon rejects a name.'
      }
    },
    createOrGetUser: { flags: { handle: 'to' } },
    sendMessage: {
      withoutFlag: {
        spaceId:
          "The recipient's Space on --platform, which the command finds or creates from --to.",
        telegram:
          "Options for a Telegram Space, and send never sends on Telegram: Photon can't start a Telegram conversation, so --platform leaves it out."
      }
    }
  },
  'project platform email connect': { connectEmailDomain: {} },
  'project platform email disconnect': { releaseResource: {} },
  'project platform imessage assignment create': {
    createSharedLineAssignment: { flags: { handle: 'phone-number' } }
  },
  'project platform imessage assignment release': {
    releaseSharedLineAssignment: {}
  },
  'project platform imessage purchase': {
    provisionImessageDedicatedLine: {}
  },
  'project platform operation cancel': { cancelOperation: {} },
  'project platform sms delete': { releaseResource: {} },
  'project platform sms purchase': {
    purchaseSmsNumber: { flags: { countryCode: 'country' } }
  },
  'project platform telegram connect': { connectTelegramBot: {} },
  'project platform telegram disconnect': { releaseResource: {} },
  'project platform voice assignment clear': {
    batchUpdateVoiceLineProfileAssignments: {
      flags: { updates: 'resource-id' }
    },
    unassignVoiceLineProfile: {}
  },
  'project platform voice assignment set': {
    assignVoiceLineProfile: {
      withoutFlag: { expectedVersion: readVersion('line') }
    },
    batchUpdateVoiceLineProfileAssignments: {
      flags: { updates: ['resource-id', 'profile-id'] }
    }
  },
  'project platform voice profile create': {
    createDefaultVoiceProfile: {
      withoutFlag: { protocol: PROTOCOL },
      withoutQuestion:
        "It only creates: Photon makes the project's default Voice profile, with no inbound or outbound delivery, when the project has none, and changes nothing when it has one (200 for the same settings, 409 VOICE_DEFAULT_PROFILE_EXISTS for others). The contract marks it destructive because a default can't be deleted afterwards, not because the request removes or overwrites anything, and voice profile edit default still changes its settings. A create doesn't ask, as voice profile create without --default doesn't, and the same request didn't ask while it was a PUT."
    },
    createVoiceProfile: { withoutFlag: { protocol: PROTOCOL } }
  },
  'project platform voice profile delete': { deleteVoiceProfile: {} },
  'project platform voice profile edit': {
    updateDefaultVoiceProfile: {
      withoutFlag: {
        expectedVersion: readVersion('Voice profile'),
        protocol: PROTOCOL
      }
    },
    updateVoiceProfile: {
      withoutFlag: {
        expectedVersion: readVersion('Voice profile'),
        protocol: PROTOCOL
      }
    }
  },
  'project platform voice profile inbound clear': {
    deleteVoiceProfileInbound: {}
  },
  'project platform voice profile inbound edit': {
    updateVoiceProfileInbound: {
      flags: {
        credentials: [
          'sip-username',
          'sip-password-file',
          'clear-sip-credentials'
        ],
        destinationUri: 'sip-uri'
      },
      withoutFlag: { expectedVersion: readVersion('Voice profile') }
    }
  },
  'project platform voice profile inbound set': {
    updateVoiceProfileInbound: {
      flags: {
        credentials: [
          'sip-username',
          'sip-password-file',
          'clear-sip-credentials'
        ],
        destinationUri: 'sip-uri'
      },
      withoutFlag: { expectedVersion: readVersion('Voice profile') }
    }
  },
  'project platform voice profile outbound edit': {
    updateVoiceProfileOutboundAuthentication: {
      flags: { authentication: 'digest-algorithm' },
      withoutFlag: { expectedVersion: readVersion('Voice profile') }
    }
  },
  'project platform voice profile outbound enable': {
    configureVoiceProfileOutbound: {
      flags: { authentication: 'digest-algorithm' },
      withoutFlag: { expectedVersion: readVersion('Voice profile') }
    }
  },
  'project platform voice profile outbound revoke': {
    deleteVoiceProfileOutbound: {}
  },
  'project platform voice profile outbound rotate': {
    rotateVoiceProfileOutboundCredential: {
      withoutFlag: { expectedVersion: readVersion('Voice profile') }
    }
  },
  'project platform whatsapp line profile picture set': {
    commitWhatsappLineProfilePicture: { withoutFlag: { uploadId: UPLOAD_ID } },
    createWhatsappLineProfilePictureUpload: {
      withoutFlag: { contentType: CONTENT_TYPE }
    }
  },
  'project platform whatsapp-business number add': {
    createWhatsappVoipSender: {},
    purchaseSmsNumber: {
      withoutFlag: {
        areaCode: WHATSAPP_SMS_PURCHASE,
        countryCode: 'Only US is supported.',
        promotionCode: WHATSAPP_SMS_PURCHASE
      }
    }
  },
  'project platform whatsapp-business number delete': {
    releaseResource: {}
  },
  'project telemetry query': {
    queryDeveloperOtel: { flags: { parameters: 'param' } }
  },
  'project webhook create': {
    createWebhookDestination: {
      flags: { enabledEvents: ['event', 'all-events'] }
    }
  },
  'project webhook delete': { deleteWebhookDestination: {} },
  'project webhook edit': {
    updateWebhookDestination: {
      flags: { enabledEvents: ['event', 'all-events'] }
    }
  },
  'project webhook retry': { retryWebhookDelivery: {} },
  'project webhook rotate-secret': { rotateWebhookSigningSecret: {} }
}
