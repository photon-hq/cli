import { ACCOUNT_GOLDENS } from './account.ts'
import { BILLING_GOLDENS } from './billing.ts'
import { DEVELOPER_TELEMETRY_GOLDENS } from './developer-telemetry.ts'
import { EMAIL_INBOX_GOLDENS } from './email-inboxes.ts'
import { EMAIL_INSIGHT_GOLDENS } from './email-insights.ts'
import { EVENTS_GOLDENS } from './events.ts'
import { MESSAGE_SEND_GOLDENS } from './message-send.ts'
import { MESSAGE_GOLDENS } from './messages.ts'
import { OAUTH_GOLDENS } from './oauth.ts'
import { OPERATION_REPLAY_GOLDENS } from './operation-replay.ts'
import { ORG_GOLDENS } from './org.ts'
import { ORGANIZATION_ADMIN_GOLDENS } from './organization-admin.ts'
import { PLATFORM_GOLDENS } from './platform.ts'
import { PLATFORM_LINE_GOLDENS } from './platform-lines.ts'
import { PLATFORM_OPERATION_GOLDENS } from './platform-operations.ts'
import { PROJECT_GOLDENS } from './project.ts'
import { SESSION_GOLDENS } from './session.ts'
import { SPACE_USER_GOLDENS } from './spaces-users.ts'
import type { GoldenCase } from './support.ts'
import { TELEMETRY_GOLDENS } from './telemetry.ts'
import { TEN_DLC_BRAND_GOLDENS } from './ten-dlc-brand.ts'
import { TEN_DLC_CAMPAIGN_GOLDENS } from './ten-dlc-campaign.ts'
import { TEN_DLC_OTP_GOLDENS } from './ten-dlc-otp.ts'
import { VOICE_GOLDENS } from './voice.ts'
import { WEBHOOK_GOLDENS } from './webhook.ts'
import { WHATSAPP_BUSINESS_GOLDENS } from './whatsapp-business.ts'

/** Every golden test, one per command. */
export const GOLDEN_CASES: readonly GoldenCase[] = [
  ...ACCOUNT_GOLDENS,
  ...BILLING_GOLDENS,
  ...DEVELOPER_TELEMETRY_GOLDENS,
  ...EMAIL_INBOX_GOLDENS,
  ...EMAIL_INSIGHT_GOLDENS,
  ...MESSAGE_SEND_GOLDENS,
  ...MESSAGE_GOLDENS,
  ...EVENTS_GOLDENS,
  ...OAUTH_GOLDENS,
  ...OPERATION_REPLAY_GOLDENS,
  ...ORG_GOLDENS,
  ...ORGANIZATION_ADMIN_GOLDENS,
  ...PLATFORM_GOLDENS,
  ...PLATFORM_LINE_GOLDENS,
  ...PLATFORM_OPERATION_GOLDENS,
  ...PROJECT_GOLDENS,
  ...SESSION_GOLDENS,
  ...SPACE_USER_GOLDENS,
  ...TELEMETRY_GOLDENS,
  ...TEN_DLC_BRAND_GOLDENS,
  ...TEN_DLC_CAMPAIGN_GOLDENS,
  ...TEN_DLC_OTP_GOLDENS,
  ...VOICE_GOLDENS,
  ...WEBHOOK_GOLDENS,
  ...WHATSAPP_BUSINESS_GOLDENS
]
