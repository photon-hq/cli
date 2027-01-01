import { defineWithTypes, lazyWithTypes } from 'gunshi'
import { idArgument } from '../../../core/photon-id.ts'
import { CLI_NAME } from '../../../meta.ts'
import {
  handleArgument,
  SEND_COSTS,
  SEND_PLATFORMS
} from '../../../project/message.ts'
import { idempotencyKeyArg, yesArg } from '../../args.ts'
import { beta } from '../../beta.ts'
import { waitArg } from '../../generated-command.ts'
import { skip, tested } from '../../production-test.ts'
import type { PhotonCommandParams } from '../../types.ts'

type MessageParams = PhotonCommandParams

const sendArgs = {
  content: {
    description:
      "What to send, as the API's content JSON, such as an attachment: inline, @path for a file, or @- for standard input. Give this or --text",
    type: 'string'
  },
  email: {
    description:
      'Email options, such as the subject, as JSON: inline, @path for a file, or @- for standard input. No recipients: send sends to --to alone',
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg,
  imessage: {
    description:
      'iMessage options, such as a send effect, as JSON: inline, @path for a file, or @- for standard input. Only with --platform imessage: Photon refuses them on any other platform',
    type: 'string'
  },
  parentMessageId: {
    description:
      'ID of an earlier message in the same space that this one replies to or acts on. For email, the message to reply to',
    parse: idArgument('message', '--parent-message-id'),
    toKebab: true,
    type: 'string'
  },
  platform: {
    description: `Platform to send on, such as ${SEND_PLATFORMS.join(', ')}. Not telegram: Photon can't start a Telegram conversation, so reply in the user's space with ${CLI_NAME} project message create`,
    required: true,
    type: 'string'
  },
  senderId: {
    description: "User ID of the project's agent that sends the message",
    parse: idArgument('user', '--sender-id'),
    required: true,
    toKebab: true,
    type: 'string'
  },
  text: {
    description: 'Text to send. Give this or --content',
    type: 'string'
  },
  to: {
    description:
      'Recipient: an E.164 phone number such as +14155550123, or an email address for email and iMessage',
    parse: handleArgument,
    required: true,
    type: 'string'
  },
  wait: waitArg,
  yes: yesArg
} as const

export type MessageSendParams = PhotonCommandParams<typeof sendArgs>

const sendDefinition = defineWithTypes<MessageSendParams>()({
  args: sendArgs,
  description: 'Send a message to a phone number or email address',
  examples: [
    "# Send a text. It finds or creates the recipient's User and the Space, asks first, then sends and waits until Photon has sent it:",
    `$ ${CLI_NAME} project message send --to +14155550123 --platform sms --sender-id <agent-user-id> --text "Hello"`,
    '# Send any content the API takes, with an email subject:',
    `$ ${CLI_NAME} project message send --to ada@example.com --platform email --sender-id <agent-user-id> --content @message.json --email '{"subject":"Hello"}'`,
    '# Send an iMessage with a full-screen effect:',
    `$ ${CLI_NAME} project message send --to +14155550123 --platform imessage --sender-id <agent-user-id> --text "Happy birthday" --imessage '{"sendEffect":"confetti"}'`,
    '# What a send costs, after any included allowance:',
    ...[SEND_COSTS.sms, SEND_COSTS.email, SEND_COSTS.noUsageFee].map(
      (cost) => `# ${cost}`
    )
  ].join('\n'),
  name: 'send',
  toKebab: true
})

// The list, view, count, create and delete commands are generated from the
// API contract and join this group.
export const messageCommand = defineWithTypes<MessageParams>()({
  description: 'List, read, send and delete messages',
  name: 'message',
  subCommands: {
    send: tested(
      skip('It sends a real message to a person, and it asks before it runs.'),
      beta(
        lazyWithTypes<MessageSendParams>()(
          async () => (await import('./run.ts')).runSend,
          sendDefinition
        )
      )
    )
  }
})
