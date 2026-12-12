import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { Contract } from '../scripts/commands/contract.ts'
import type { HandWrittenWrites } from '../scripts/commands/hand-written-writes.ts'
import { writeQuestions } from '../scripts/commands/write-questions.ts'
import { commands, copyOfRepository } from './commands-check-support.ts'

// The check that every hand-written command asks before it sends a write
// whose risk marks call for a question, as a generated write does, or that
// scripts/commands/hand-written-writes.ts says why it doesn't: on a contract
// of its own, and on a copy of this repository whose command loses --yes.

const TABLE = 'scripts/commands/hand-written-writes.ts'
// webhook create's --yes, in its definition.
const CREATE_YES = /(const createArgs = \{[\s\S]*?),\n {2}yes: yesArg\n\}/u

const marks = (
  marked: Partial<Record<'destructive' | 'openWorld' | 'readOnly', boolean>>
) => ({
  destructive: false,
  idempotent: false,
  openWorld: false,
  readOnly: false,
  ...marked
})

const contract = new Contract({
  openapi: '3.1.0',
  paths: {
    '/v1/clients': {
      get: {
        operationId: 'listClients',
        'x-photon-behavior': marks({ openWorld: true, readOnly: true })
      },
      post: {
        operationId: 'createClient',
        'x-photon-behavior': marks({ openWorld: true })
      }
    },
    '/v1/clients/{clientId}': {
      delete: {
        operationId: 'deleteClient',
        'x-photon-behavior': marks({ destructive: true })
      },
      patch: {
        operationId: 'updateClient',
        'x-photon-behavior': marks({ destructive: true })
      }
    },
    '/v1/clients/{clientId}/charge': {
      post: { operationId: 'chargeClient', 'x-photon-behavior': marks({}) }
    },
    '/v1/clients/{clientId}/rotate': {
      post: {
        operationId: 'rotateClient',
        'x-photon-behavior': marks({ destructive: true, openWorld: true })
      }
    },
    '/v1/clients/preview': {
      post: {
        operationId: 'previewClient',
        'x-photon-behavior': marks({ openWorld: true, readOnly: true })
      }
    }
  }
})

const COMMANDS: Readonly<Record<string, ReadonlyMap<string, string>>> = {
  'client charge': new Map([['client-id', '<client-id>']]),
  'client create': new Map([['yes', '--yes']]),
  'client delete': new Map([
    ['client-id', '<client-id>'],
    ['yes', '--yes']
  ]),
  'client edit': new Map([['client-id', '<client-id>']]),
  'client rotate': new Map([['client-id', '<client-id>']])
}

const ALL_CALLED = [
  'chargeClient',
  'createClient',
  'deleteClient',
  'listClients',
  'previewClient',
  'rotateClient',
  'updateClient'
]

const check = (
  table: HandWrittenWrites,
  called: readonly string[] = ALL_CALLED
) =>
  writeQuestions({
    called: new Set(called),
    contract,
    inputs: (words) => COMMANDS[words.join(' ')],
    nameTable: { chargeClient: { confirm: true } },
    table
  })

const TABLE_OK: HandWrittenWrites = {
  'client charge': {
    chargeClient: { withoutQuestion: 'The person approves it in a browser.' }
  },
  'client create': { createClient: {}, previewClient: {} },
  'client delete': { deleteClient: {} },
  'client edit': { updateClient: {} },
  'client rotate': {
    rotateClient: { withoutQuestion: 'The old secret keeps working a day.' }
  }
}

describe('the questions of the requests hand-written commands send', () => {
  test('counts the writes whose marks call for a question, and lists each one sent without asking and why', () => {
    expect(check(TABLE_OK)).toEqual({
      errors: [],
      report: [
        'hand-written commands: 2 of 4 writes whose marks call for a question ask first',
        'sent without asking: client charge: chargeClient (a charge the name table marks)',
        '  why: The person approves it in a browser.',
        'sent without asking: client rotate: rotateClient (open-world and destructive on POST)',
        '  why: The old secret keeps working a day.'
      ]
    })
  })

  test('fails on a write whose marks call for a question when its command takes no --yes and the table gives no reason', () => {
    expect(
      check({
        ...TABLE_OK,
        'client rotate': { rotateClient: {} }
      }).errors
    ).toEqual([
      `client rotate: rotateClient: it's open-world and destructive on POST, so the command asks before it sends it, as a generated write does. Give the command --yes and ask with confirmRiskyAction, or say in withoutQuestion why it sends it at once (${TABLE}).`
    ])
    expect(
      check({
        ...TABLE_OK,
        'client rotate': { rotateClient: { withoutQuestion: ' ' } }
      }).errors
    ).toEqual([
      `client rotate: rotateClient: withoutQuestion is given without a reason (${TABLE}).`
    ])
  })

  test('fails on a write whose marks call for a question that no command lists, but not on a GET, a read-only write, or an update that is only destructive', () => {
    expect(check({ 'client create': { createClient: {} } }).errors).toEqual([
      `deleteClient: a hand-written command sends this public request, which is destructive on DELETE, but no command lists it. Add it under each command that sends it (${TABLE}).`,
      `chargeClient: a hand-written command sends this public request, which is a charge the name table marks, but no command lists it. Add it under each command that sends it (${TABLE}).`,
      `rotateClient: a hand-written command sends this public request, which is open-world and destructive on POST, but no command lists it. Add it under each command that sends it (${TABLE}).`
    ])
    expect(
      check({ 'client create': { createClient: {} } }, [
        'createClient',
        'listClients',
        'previewClient',
        'updateClient'
      ]).errors
    ).toEqual([])
  })

  test('fails on a reason that no longer holds', () => {
    expect(
      check({
        ...TABLE_OK,
        'client create': {
          createClient: { withoutQuestion: 'Nothing to ask.' },
          previewClient: { withoutQuestion: 'A preview.' }
        },
        'client edit': {
          updateClient: { withoutQuestion: 'An update.' }
        }
      }).errors
    ).toEqual([
      `client create: createClient: withoutQuestion gives a reason, but the command takes --yes, so it asks now. Remove it (${TABLE}).`,
      `client create: previewClient: withoutQuestion gives a reason, but its marks don't call for a question. Remove it (${TABLE}).`,
      `client edit: updateClient: withoutQuestion gives a reason, but its marks don't call for a question. Remove it (${TABLE}).`
    ])
  })
})

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true }))
  )
})

test('fails pnpm check:commands when a hand-written command whose write calls for a question loses --yes', async () => {
  const root = await copyOfRepository()
  roots.push(root)
  const definition = join(root, 'src/commands/project/webhook/definition.ts')
  const source = await readFile(definition, 'utf8')
  const withoutYes = source.replace(CREATE_YES, '$1\n}')
  expect(withoutYes).not.toBe(source)
  await writeFile(definition, withoutYes)

  const failed = await commands(root, 'check')

  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toBe(
    [
      `project webhook create: createWebhookDestination: it's open-world, so the command asks before it sends it, as a generated write does. Give the command --yes and ask with confirmRiskyAction, or say in withoutQuestion why it sends it at once (${TABLE}).`,
      ''
    ].join('\n')
  )
}, 120_000)
