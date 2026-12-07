import type {
  Photon,
  UploadAttachmentInput,
  UploadAttachmentOutput
} from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type { ApiService } from '../src/api/service.ts'
import { AuthenticatedRequest } from '../src/auth/authenticated-request.ts'
import { generatedCommands } from '../src/commands/generated/index.gen.ts'
import type { GeneratedOperation } from '../src/commands/generated-command.ts'
import { sendWrite } from '../src/commands/generated-run.ts'
import { ProjectService } from '../src/project/service.ts'
import {
  asOrganizationScope,
  asProjectRawScope,
  asProjectScope,
  rawCreated
} from './project-test-support.ts'

// The SDK takes a write's key as the typed idempotencyKey option, and its
// input schemas declare the headers each operation takes. A generated write
// calls the SDK through a cast, so the type check can't see the name its key
// goes under. A key left under another name, such as the raw idempotency-key
// header, fails here, and so does an SDK that declares the key under one.

interface HeadersSchema {
  safeParse: (value: unknown) => { success: boolean }
  shape: Record<string, unknown>
  unwrap?: () => HeadersSchema
}
interface InputSchema {
  shape: { headers?: HeadersSchema }
}

const KEY_HEADER = /^idempotency[-_]?key$/i

const sdkSchemas: Record<string, unknown> = await import(
  '@photon-ai/api/schemas'
)

// An input without headers takes no key, and no headers parse against it.
const NO_HEADERS: HeadersSchema = {
  safeParse: () => ({ success: false }),
  shape: {}
}

const headersSchema = (operationId: string): HeadersSchema => {
  const name = `${operationId.charAt(0).toUpperCase()}${operationId.slice(1)}InputSchema`
  const input = sdkSchemas[name]
  if (input === undefined) {
    throw new Error(`The SDK has no ${name}.`)
  }
  const { headers } = (input as InputSchema).shape
  if (headers === undefined) {
    return NO_HEADERS
  }
  return headers.unwrap === undefined ? headers : headers.unwrap()
}

const keyNames = (operationId: string): string[] =>
  Object.keys(headersSchema(operationId).shape).filter((name) =>
    KEY_HEADER.test(name)
  )

// The name the pinned SDK declares an operation's key under, and whether the
// headers a write sent parse against its input.
const declaration = (operationId: string, sent: unknown) => ({
  names: keyNames(operationId),
  parses: headersSchema(operationId).safeParse(sent).success
})

const declaresKey = { names: ['idempotencyKey'], parses: true }

const sentHeaders = async (
  operation: GeneratedOperation,
  key: string
): Promise<unknown> => {
  const inputs: unknown[] = []
  const node = (): unknown =>
    new Proxy(() => undefined, {
      apply: (_target, _self, args: unknown[]) => {
        inputs.push(args[0])
        return Promise.resolve({
          data: {},
          headers: new Headers(),
          status: 200
        })
      },
      get: (_target, name) => (typeof name === 'string' ? node() : undefined)
    })
  const photon = node() as Photon
  const api = {
    call: (request: (sdk: Photon, options: undefined) => Promise<unknown>) =>
      request(photon, undefined)
  } as unknown as ApiService

  await sendWrite(api, operation, {}, key, false, () => Promise.resolve())
  if (inputs.length !== 1) {
    throw new Error(
      `${operation.operationId} called the SDK ${inputs.length} times.`
    )
  }
  return (inputs[0] as { headers?: unknown } | undefined)?.headers
}

const keyedWrites = generatedCommands
  .map(({ generated }) => generated)
  .filter(({ write }) => write?.idempotencyKey !== undefined)

// The keyed writes whose input in the pinned SDK takes a key. The staging SDK
// can be ahead of the contract the commands are generated from, and takes no
// key for some of them.
const sdkKeyedWrites = keyedWrites.filter(
  ({ operationId }) => keyNames(operationId).length > 0
)

describe('the key of a write', () => {
  test('covers the message and space writes', () => {
    expect(sdkKeyedWrites.map(({ operationId }) => operationId)).toEqual(
      expect.arrayContaining([
        'createOrGetSpace',
        'markMessageRead',
        'sendMessage'
      ])
    )
  })

  test.each(
    keyedWrites.map((operation) => [operation.operationId, operation] as const)
  )('%s sends its key as idempotencyKey', async (operationId, operation) => {
    await expect(sentHeaders(operation, `key-${operationId}`)).resolves.toEqual(
      {
        idempotencyKey: `key-${operationId}`
      }
    )
  })

  test.each(
    sdkKeyedWrites.map(
      (operation) => [operation.operationId, operation] as const
    )
  )(
    '%s: the SDK declares the key as idempotencyKey',
    async (operationId, operation) => {
      const sent = await sentHeaders(operation, `key-${operationId}`)
      expect(declaration(operationId, sent)).toEqual(declaresKey)
    }
  )

  test('an attachment upload sends its key as the idempotencyKey the SDK declares', async () => {
    const uploadAttachment = vi.fn((_input: UploadAttachmentInput) =>
      Promise.resolve(rawCreated({} as UploadAttachmentOutput))
    )
    const service = new ProjectService({
      organizationScope: asOrganizationScope(),
      rawScope: asProjectRawScope({ uploadAttachment }),
      request: new AuthenticatedRequest({
        tokenManager: {
          getAccessToken: () => Promise.resolve('access-token'),
          refreshAfterUnauthorized: () => Promise.resolve('rotated-token')
        }
      }),
      scope: asProjectScope({})
    })

    await service.uploadAttachment(
      'pho_prj_00000000000000000000000001',
      new File(['hello'], 'hello.txt', { type: 'text/plain' }),
      'key-upload'
    )

    const sent = uploadAttachment.mock.calls[0]?.[0].headers
    expect(uploadAttachment).toHaveBeenCalledTimes(1)
    expect(sent).toEqual({ idempotencyKey: 'key-upload' })
    expect(declaration('uploadAttachment', sent)).toEqual(declaresKey)
  })
})
