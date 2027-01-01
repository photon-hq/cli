import { createHash, randomUUID } from 'node:crypto'
import type { CommandRunner } from 'gunshi'
import type { ApiService } from '../../../api/service.ts'
import type { PhotonCommandServices } from '../../../app/services.ts'
import { detail } from '../../../core/presenter.ts'
import { invalidInput } from '../../../core/validation.ts'
import { CLI_NAME } from '../../../meta.ts'
import type { MessageSendIntent } from '../../../operation/types.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import { sendOn } from '../../../project/message.ts'
import { createOrGetSpace } from '../../generated/create-or-get-space.gen.ts'
import { createOrGetUser } from '../../generated/create-or-get-user.gen.ts'
import { sendMessage } from '../../generated/send-message.gen.ts'
import { fieldLabel } from '../../generated-command.ts'
import {
  jsonValue,
  protocolError,
  type Sources,
  sendWrite
} from '../../generated-run.ts'
import { cancelled, confirmRiskyAction } from '../../helpers.ts'
import type { MessageSendParams } from './definition.ts'

type Fields = Record<string, unknown>

const DISPATCHED = 'dispatched'

// Email options that would add recipients beside --to.
const EMAIL_RECIPIENTS = ['to', 'cc', 'bcc'] as const

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// --content's, --email's or --imessage's JSON, an object as the contract's are.
const jsonObject = async (
  photon: PhotonCommandServices,
  flag: string,
  value: string,
  sources: Sources
): Promise<Fields> => {
  const parsed = await jsonValue(photon, flag, value, sources)
  if (!isFields(parsed)) {
    throw invalidInput(`${flag} must be a JSON object.`)
  }
  return parsed
}

// What to send: exactly one of --text, as a text, and --content.
const contentOf = async (
  photon: PhotonCommandServices,
  text: string | undefined,
  content: string | undefined,
  sources: Sources
): Promise<Fields> => {
  if (text !== undefined && content !== undefined) {
    throw invalidInput('Give the message with --text or --content, not both.')
  }
  if (content !== undefined) {
    return await jsonObject(photon, '--content', content, sources)
  }
  if (text === undefined) {
    throw invalidInput('Give the message to send with --text or --content.')
  }
  if (text.length === 0) {
    throw invalidInput('--text cannot be empty.')
  }
  // The contract requires a text's format and documents no values. "plain"
  // is the one Photon's own API response examples and tests send.
  return { format: 'plain', text, type: 'text' }
}

// The ID of the User or Space Photon found or created.
const idOf = (resource: Fields, name: string): string => {
  if (typeof resource.id !== 'string') {
    throw protocolError(`The ${name} Photon returned has no ID.`)
  }
  return resource.id
}

// createOrGetSpace takes its own idempotency key, and for email a new key
// starts a new conversation. A key derived from the send's keeps a replay, or
// a run with the same --idempotency-key, in the Space the first send used,
// where the send's key sends no second Message.
const spaceKey = (idempotencyKey: string): string =>
  createHash('sha256')
    .update(`createOrGetSpace\0${idempotencyKey}`)
    .digest('hex')

/**
 * Finds or creates the recipient's User, then the Space with the sending
 * Agent, then sends the Message there with the key, and follows its 202
 * unless told not to wait. A replay from the operation journal sends it the
 * same way.
 */
export const sendToHandle = async (
  api: ApiService,
  intent: MessageSendIntent,
  idempotencyKey: string,
  wait: boolean,
  updateRemoteOperationId: (operationId: string) => Promise<void>
): Promise<Fields> => {
  const path = { projectId: intent.projectId }
  const { platform, senderId } = intent
  const user = await sendWrite(
    api,
    createOrGetUser.generated,
    { body: { handle: intent.to, platform }, path },
    undefined,
    false,
    updateRemoteOperationId
  )
  const space = await sendWrite(
    api,
    createOrGetSpace.generated,
    {
      body: { participantIds: [senderId, idOf(user, 'User')], platform },
      path
    },
    spaceKey(idempotencyKey),
    false,
    updateRemoteOperationId
  )
  return await sendWrite(
    api,
    sendMessage.generated,
    {
      body: {
        content: intent.content,
        ...(intent.email === undefined ? {} : { email: intent.email }),
        ...(intent.imessage === undefined ? {} : { imessage: intent.imessage }),
        ...(intent.parentMessageId === undefined
          ? {}
          : { parentMessageId: intent.parentMessageId }),
        senderId,
        spaceId: idOf(space, 'Space')
      },
      path
    },
    idempotencyKey,
    wait,
    updateRemoteOperationId
  )
}

export const runSend: CommandRunner<MessageSendParams> = async (context) => {
  const { photon } = context.extensions
  const {
    content,
    email,
    idempotencyKey,
    imessage,
    parentMessageId,
    platform,
    senderId,
    text,
    to,
    wait
  } = context.values
  // Photon refuses this only as an unavailable operation, without the way out.
  if (platform === 'telegram') {
    throw invalidInput(
      `--platform can't be telegram: Photon can't start a Telegram conversation. Reply in the user's space with ${CLI_NAME} project message create.`
    )
  }
  const sources: Sources = {}
  const message = await contentOf(photon, text, content, sources)
  const emailOptions =
    email === undefined
      ? undefined
      : await jsonObject(photon, '--email', email, sources)
  const recipients = EMAIL_RECIPIENTS.filter(
    (field) => emailOptions?.[field] !== undefined
  )
  if (recipients.length > 0) {
    throw invalidInput(
      `--email can't add recipients (${recipients.join(', ')}): send sends to the one recipient in --to.`
    )
  }
  const imessageOptions =
    imessage === undefined
      ? undefined
      : await jsonObject(photon, '--imessage', imessage, sources)
  const projectId = await resolveProjectId(photon)
  const { channel, cost } = sendOn(platform)
  if (
    !(await confirmRiskyAction(context, {
      action: `send ${channel} to ${to} in project ${projectId}`,
      ...(cost === undefined ? {} : { consequence: cost }),
      scope: { project: projectId }
    }))
  ) {
    cancelled(photon)
    return
  }
  const intent: MessageSendIntent = {
    content: message as MessageSendIntent['content'],
    ...(emailOptions === undefined
      ? {}
      : { email: emailOptions as NonNullable<MessageSendIntent['email']> }),
    ...(imessageOptions === undefined
      ? {}
      : {
          imessage: imessageOptions as NonNullable<
            MessageSendIntent['imessage']
          >
        }),
    kind: 'message.send',
    ...(parentMessageId === undefined ? {} : { parentMessageId }),
    platform,
    projectId,
    senderId,
    to
  }
  const { result } = await photon.operations.execute(
    intent,
    idempotencyKey,
    async (execution) =>
      await photon.output.withLoading(
        `Sending ${channel}…`,
        async () =>
          await sendToHandle(
            photon.api,
            intent,
            execution.idempotencyKey ?? randomUUID(),
            wait !== false,
            execution.updateRemoteOperationId
          ),
        { nonInteractive: 'silent' }
      )
  )
  photon.output.success(result, [
    photon.output.style(
      'green',
      result.status === DISPATCHED
        ? `Queued ${channel} to ${to}.`
        : `Sent ${channel} to ${to}.`
    ),
    ...detail(
      photon.output,
      'Message',
      Object.entries(result).map(([field, value]) => ({
        label: fieldLabel(field),
        value
      }))
    )
  ])
}
