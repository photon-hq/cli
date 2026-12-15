import { optionFlags } from '../../src/commands/generated-command.ts'
import type { PlannedOperation } from './model.ts'
import type { NameTable } from './name-table.ts'

// The lock file records each generated command's words and flags as they
// were released, so a regeneration can't take one away from a script that
// uses it. A rename goes through only when the name table records it.

export const LOCK_FILE = 'commands.lock.json'

export interface LockEntry {
  readonly command: readonly string[]
  readonly flags: readonly string[]
}

export type Lock = Readonly<Record<string, LockEntry>>

const PAGING_FLAGS = ['limit', 'page-token']

// The flags a write takes beside its fields (writeArgs in
// src/commands/generated-command.ts).
const writeFlagsOf = ({ write }: PlannedOperation): string[] =>
  write === undefined
    ? []
    : [
        ...(write.body === undefined ? [] : ['input']),
        'yes',
        ...(write.idempotencyKey === undefined &&
        write.ignoredIdempotencyKey === undefined
          ? []
          : ['idempotency-key']),
        ...(write.accepted === undefined ? [] : ['no-wait', 'wait'])
      ]
const BACKTICK = '`'

const quoted = (words: readonly string[]) =>
  `${BACKTICK}${words.join(' ')}${BACKTICK}`

// A boolean option's --no- form and a nullable field's --clear- flag are
// flags of their own, so they're locked too.
const flagsOf = (operation: PlannedOperation): string[] =>
  [
    ...operation.options.flatMap(optionFlags),
    ...(operation.paging === undefined ? [] : PAGING_FLAGS),
    ...writeFlagsOf(operation)
  ].sort()

export const lockOf = (generated: readonly PlannedOperation[]): Lock =>
  Object.fromEntries(
    [...generated]
      .sort((a, b) => a.operationId.localeCompare(b.operationId, 'en'))
      .map((operation) => [
        operation.operationId,
        { command: operation.command, flags: flagsOf(operation) }
      ])
  )

export const renderLock = (lock: Lock): string =>
  `${JSON.stringify(lock, null, 2)}\n`

export const parseLock = (text: string): Lock => {
  const value: unknown = JSON.parse(text)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('The lock file is not a JSON object.')
  }
  return value as Lock
}

const sameWords = (a: readonly string[], b: readonly string[] | undefined) =>
  b !== undefined && a.join(' ') === b.join(' ')

export interface LockChanges {
  /** Unrecorded removals and renames, which stop generation. */
  readonly errors: readonly string[]
  /** Each removal the name table records, for the release notes. */
  readonly removals: readonly string[]
  /** Each rename the name table records, for the release notes. */
  readonly renames: readonly string[]
}

// Compares the generated commands with the lock: every locked command and
// flag must still be there, under its name or a recorded new one, unless the
// name table records why its operation was removed.
export const compareLock = (
  lock: Lock,
  generated: readonly PlannedOperation[],
  nameTable: NameTable
): LockChanges => {
  const errors: string[] = []
  const byId = new Map(
    generated.map((operation) => [operation.operationId, operation])
  )
  for (const [operationId, locked] of Object.entries(lock)) {
    const operation = byId.get(operationId)
    if (operation === undefined && recordedRemoval(nameTable, operationId)) {
      continue
    }
    if (operation === undefined) {
      errors.push(
        `${operationId}: regeneration would remove ${quoted(locked.command)}, which the lock file records. Removing a released command breaks the scripts that run it; if the API removed the operation, say why under removed in the name table.`
      )
      continue
    }
    const renamed = nameTable.operations[operationId]?.renamed
    if (
      !(
        sameWords(operation.command, locked.command) ||
        sameWords(locked.command, renamed?.command)
      )
    ) {
      errors.push(
        `${operationId}: regeneration would rename ${quoted(locked.command)} to ${quoted(operation.command)}; record the old words as renamed.command in the name table.`
      )
    }
    const flags = new Set(flagsOf(operation))
    for (const flag of locked.flags) {
      if (flags.has(flag)) {
        continue
      }
      const option = operation.options.find(({ field, type }) => {
        const old = renamed?.flags?.[field]
        return (
          old !== undefined &&
          (old === flag || (type === 'boolean' && `no-${old}` === flag))
        )
      })
      if (option === undefined) {
        errors.push(
          `${operationId}: regeneration would remove or rename --${flag} of ${quoted(locked.command)}; if its field was renamed, record the old flag under renamed.flags in the name table.`
        )
      }
    }
  }
  return {
    errors,
    removals: Object.entries(nameTable.removed ?? {}).map(
      ([operationId, reason]) => `${operationId}: ${reason}`
    ),
    renames: recordedRenames(generated, nameTable)
  }
}

const recordedRemoval = (nameTable: NameTable, operationId: string) =>
  (nameTable.removed?.[operationId]?.trim() ?? '') !== ''

const recordedRenames = (
  generated: readonly PlannedOperation[],
  nameTable: NameTable
): string[] =>
  generated.flatMap((operation) => {
    const renamed = nameTable.operations[operation.operationId]?.renamed
    const command =
      renamed?.command === undefined
        ? []
        : [`${quoted(renamed.command)} is now ${quoted(operation.command)}`]
    const flags = Object.entries(renamed?.flags ?? {}).flatMap(
      ([field, flag]) => {
        const option = operation.options.find(
          (candidate) => candidate.field === field
        )
        if (option === undefined) {
          return []
        }
        const rename = `${quoted(operation.command)}: --${flag} is now --${option.name}`
        return option.type === 'boolean'
          ? [
              rename,
              `${quoted(operation.command)}: --no-${flag} is now --no-${option.name}`
            ]
          : [rename]
      }
    )
    return [...command, ...flags]
  })
