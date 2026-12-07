import { boundedText } from '../core/validation.ts'

/** The platforms a message goes out on: the contract's Platform enum. */
export const MESSAGE_PLATFORMS = [
  'sms',
  'email',
  'whatsapp',
  'whatsapp_business',
  'imessage',
  'telegram'
] as const

export type MessagePlatform = (typeof MESSAGE_PLATFORMS)[number]

/**
 * The platforms send can start a conversation on. Telegram Users come only
 * from messages they send, so createOrGetUser refuses a Telegram handle with
 * OPERATION_UNAVAILABLE. A reply to one goes to their Space with message
 * create.
 */
export const SEND_PLATFORMS: readonly MessagePlatform[] =
  MESSAGE_PLATFORMS.filter((platform) => platform !== 'telegram')

/** The most characters a User's handle takes, as createOrGetUser says. */
export const MAXIMUM_HANDLE_LENGTH = 512

/** What a send on each platform is, as a confirmation names it. */
export const CHANNELS: Readonly<Record<MessagePlatform, string>> = {
  email: 'an email',
  imessage: 'an iMessage',
  sms: 'an SMS',
  telegram: 'a Telegram message',
  whatsapp: 'a WhatsApp message',
  whatsapp_business: 'a WhatsApp Business message'
}

// What a send costs, with the usage rates of the Free, Pro and Business plans
// as https://photon.codes/docs/beta/plans-and-billing/plans gives them. Send's
// help and its confirmation both say it from here.
export const SEND_COSTS = {
  email:
    'Email costs $0.001, $0.0009 or $0.0008 on the Free, Pro and Business plans.',
  noUsageFee:
    'Photon does not charge per-message usage fees for iMessage, WhatsApp, or Telegram sends.',
  sms: 'SMS costs $0.01, $0.008 or $0.007 per part, and MMS $0.02, $0.02 or $0.018 per message, on the Free, Pro and Business plans (US/Canada), plus SMS and MMS carrier fees at cost.'
} as const

/**
 * What a send on each platform costs. The pricing page gives no rate for
 * whatsapp_business, so neither does the CLI.
 */
export const PLATFORM_COSTS: Readonly<
  Partial<Record<MessagePlatform, string>>
> = {
  email: SEND_COSTS.email,
  imessage: SEND_COSTS.noUsageFee,
  sms: SEND_COSTS.sms,
  telegram: SEND_COSTS.noUsageFee,
  whatsapp: SEND_COSTS.noUsageFee
}

/**
 * What a send on a platform is and what it costs, as a confirmation says
 * them. A platform the CLI doesn't know yet is named as Photon names it.
 */
export const sendOn = (
  platform: string
): { readonly channel: string; readonly cost?: string } => {
  const known = MESSAGE_PLATFORMS.find((name) => name === platform)
  if (known === undefined) {
    return { channel: `a ${platform} message` }
  }
  const cost = PLATFORM_COSTS[known]
  return cost === undefined
    ? { channel: CHANNELS[known] }
    : { channel: CHANNELS[known], cost }
}

/** The --to option's parse function: a handle as createOrGetUser takes one. */
export const handleArgument = (value: string): string =>
  boundedText(value, '--to', MAXIMUM_HANDLE_LENGTH)
