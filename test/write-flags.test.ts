import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Contract } from '../scripts/commands/contract.ts'
import { handWrittenInputs } from '../scripts/commands/hand-written.ts'
import type { HandWrittenWrites } from '../scripts/commands/hand-written-writes.ts'
import { writeFlags } from '../scripts/commands/write-flags.ts'
import { commands, copyOfRepository } from './commands-check-support.ts'

// The check that every request-body field a hand-written command sends has
// a flag, or a reason in scripts/commands/hand-written-writes.ts: on a
// contract of its own, and on a copy of this repository whose command loses a
// flag.

const TABLE = 'scripts/commands/hand-written-writes.ts'
// plan purchase's --promotion-code, in its definition.
const PROMOTION_CODE_ARG =
  /\n {2}promotionCode: \{\n {4}\.\.\.promotionCodeArg,\n[\s\S]*?\n {2}\},/u
const WRITE = { destructive: false, openWorld: false, readOnly: false }

const jsonBody = (properties: Record<string, unknown>) => ({
  content: { 'application/json': { schema: { properties, type: 'object' } } }
})

const contract = new Contract({
  openapi: '3.1.0',
  paths: {
    '/v1/clients': {
      get: { operationId: 'listClients' },
      post: {
        operationId: 'createClient',
        requestBody: jsonBody({ name: { type: 'string' } })
      }
    },
    '/v1/clients/{clientId}': {
      delete: { operationId: 'deleteClient' }
    },
    '/v1/clients/{clientId}/rotate': {
      post: {
        operationId: 'rotateClient',
        requestBody: jsonBody({
          expectedVersion: { type: 'integer' },
          expirePreviousSecretIn: { type: 'integer' },
          rotatedAt: { readOnly: true, type: 'string' },
          scopes: { items: { type: 'string' }, type: 'array' }
        }),
        'x-photon-behavior': WRITE
      }
    },
    '/v1/clients/preview': {
      post: {
        operationId: 'previewClient',
        requestBody: jsonBody({ name: { type: 'string' } }),
        'x-photon-behavior': { ...WRITE, readOnly: true }
      }
    }
  }
})

const COMMANDS: Readonly<Record<string, ReadonlyMap<string, string>>> = {
  'client create': new Map([['name', '--name']]),
  'client rotate': new Map([
    ['client-id', '<client-id>'],
    ['expire-previous-secret-in', '--expire-previous-secret-in'],
    ['scope', '--scope']
  ])
}

const check = (
  table: HandWrittenWrites,
  called: readonly string[] = [
    'createClient',
    'deleteClient',
    'listClients',
    'previewClient',
    'rotateClient'
  ]
) =>
  writeFlags({
    called: new Set(called),
    contract,
    inputs: (words) => COMMANDS[words.join(' ')],
    table
  })

const TABLE_OK: HandWrittenWrites = {
  'client create': { createClient: {}, previewClient: {} },
  'client rotate': {
    rotateClient: {
      flags: { scopes: 'scope' },
      withoutFlag: { expectedVersion: 'Read just before the write.' }
    }
  }
}

describe('the flags of the requests hand-written commands send', () => {
  test("lists each field without a flag and why, and passes when every other field's flag is the command's", () => {
    expect(check(TABLE_OK)).toEqual({
      errors: [],
      report: [
        'hand-written commands: 4 of 5 request-body fields have a flag',
        'without a flag: client rotate: rotateClient expectedVersion',
        '  why: Read just before the write.'
      ]
    })
  })

  test('fails on a field that has neither a flag nor a reason, naming the flag the generator would give it', () => {
    expect(
      check({
        ...TABLE_OK,
        'client rotate': { rotateClient: { flags: { scopes: 'scope' } } }
      }).errors
    ).toEqual([
      `client rotate: rotateClient expectedVersion: no flag sets it. Add --expected-version to the command, or say in withoutFlag why the command takes none (${TABLE}).`
    ])
  })

  test('fails on a public request with a body that a hand-written command sends and no command lists, a read-only one included, but not on a GET or a request without body fields', () => {
    expect(check({ 'client create': { createClient: {} } }).errors).toEqual([
      `rotateClient: a hand-written command sends this public request with a body, but no command lists it. Add it under each command that sends it (${TABLE}).`,
      `previewClient: a hand-written command sends this public request with a body, but no command lists it. Add it under each command that sends it (${TABLE}).`
    ])
    expect(
      check({ 'client create': { createClient: {} } }, ['createClient']).errors
    ).toEqual([])
  })

  test('fails on each entry that no longer holds', () => {
    expect(
      check({
        'client create': {
          createClient: { withoutFlag: { name: 'Set by the command.' } },
          listClients: {},
          previewClient: {}
        },
        'client delete': { deleteClient: {} },
        'client rotate': {
          rotateClient: {
            flags: { scopes: 'scopes', secret: 'secret' },
            withoutFlag: { expectedVersion: ' ' }
          }
        }
      }).errors
    ).toEqual([
      `client create: createClient name: withoutFlag gives a reason, but --name sets it now. Remove its entry (${TABLE}).`,
      `client create: listClients isn't a public request with body fields that a hand-written command sends. Remove its entry (${TABLE}).`,
      `client delete: no public hand-written command has these words. Fix or remove its entry (${TABLE}).`,
      `client rotate: rotateClient has no body field secret. Remove it from the entry (${TABLE}).`,
      `client rotate: rotateClient expectedVersion: withoutFlag lists it without a reason (${TABLE}).`,
      `client rotate: rotateClient scopes: flags names scopes, which the command doesn't take. Fix or remove it (${TABLE}).`
    ])
  })

  test("reads a command's visible flags and arguments by the names its help shows", () => {
    const inputs = handWrittenInputs()
    expect(inputs(['org', 'oauth-client', 'secret', 'rotate'])).toEqual(
      new Map([
        ['client-id', '<client-id>'],
        ['emergency', '--emergency'],
        ['expire-previous-secret-in', '--expire-previous-secret-in'],
        ['idempotency-key', '--idempotency-key'],
        ['yes', '--yes']
      ])
    )
    expect(
      inputs(['org', 'oauth-client', 'create'])?.has('default-redirect-uri')
    ).toBe(false)
    expect(inputs(['org', 'oauth-client'])).toBeUndefined()
    expect(inputs(['project', 'use'])).toBeUndefined()
    expect(inputs(['project', 'nothing'])).toBeUndefined()
  })
})

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true }))
  )
})

test('fails pnpm check:commands when a hand-written command loses the flag for a body field, naming each request that sends it', async () => {
  const root = await copyOfRepository()
  roots.push(root)
  const definition = join(root, 'src/commands/project/billing/definition.ts')
  const source = await readFile(definition, 'utf8')
  const withoutFlag = source.replace(PROMOTION_CODE_ARG, '')
  expect(withoutFlag).not.toBe(source)
  await writeFile(definition, withoutFlag)

  const failed = await commands(root, 'check')

  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toBe(
    [
      `project billing plan purchase: changeProjectSubscriptionPlan promotionCode: no flag sets it. Add --promotion-code to the command, or say in withoutFlag why the command takes none (${TABLE}).`,
      `project billing plan purchase: previewProjectBillingChange promotionCode: no flag sets it. Add --promotion-code to the command, or say in withoutFlag why the command takes none (${TABLE}).`,
      ''
    ].join('\n')
  )
}, 120_000)
