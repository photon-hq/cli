import type { Contract, ContractOperation } from './contract.ts'
import type {
  HandWrittenWrite,
  HandWrittenWrites
} from './hand-written-writes.ts'
import { bodyFields, kebab } from './model.ts'

// The flag each request-body field a hand-written command sends takes,
// held to scripts/commands/hand-written-writes.ts: pnpm check:commands lists
// the fields without one, and fails where the table gives no reason or no
// longer holds.

const TABLE_FILE = 'scripts/commands/hand-written-writes.ts'

export interface WriteFlagsInput {
  /** The public operations the hand-written source calls. */
  readonly called: ReadonlySet<string>
  readonly contract: Contract
  /**
   * A public hand-written command's flags and arguments, by name, each as
   * the command line writes it.
   */
  readonly inputs: (
    words: readonly string[]
  ) => ReadonlyMap<string, string> | undefined
  readonly table: HandWrittenWrites
}

export interface WriteFlags {
  readonly errors: readonly string[]
  readonly report: readonly string[]
}

interface Tally {
  readonly errors: string[]
  fields: number
  flagged: number
  readonly report: string[]
}

// Every request but a GET can carry a body: the writes, and the read-only
// POSTs a command sends with them, such as an upload session or a preview.
const takesBody = (operation: ContractOperation): boolean =>
  operation.method !== 'get'

const listed = (
  flags: string | readonly string[] | undefined
): readonly string[] => {
  if (flags === undefined) {
    return []
  }
  return typeof flags === 'string' ? [flags] : flags
}

// The public requests other than a GET that the hand-written source calls,
// with their body fields, if any. The table lists a request without body
// fields when its marks call for a question (write-questions.ts).
const calledRequests = (
  contract: Contract,
  called: ReadonlySet<string>
): Map<string, readonly string[]> =>
  new Map(
    contract
      .operations()
      .filter(
        (operation) => called.has(operation.operationId) && takesBody(operation)
      )
      .map(
        (operation) =>
          [
            operation.operationId,
            Object.keys(bodyFields(contract, operation))
          ] as const
      )
  )

interface Field {
  /** "command: operationId field", as errors and the report name it. */
  readonly at: string
  readonly field: string
  readonly flags: readonly string[]
  readonly inputs: ReadonlyMap<string, string>
  readonly reason: string | undefined
}

// A field the table names flags for: each must be one the command takes.
const namedFlagErrors = ({ at, flags, inputs, reason }: Field): string[] => {
  const missing = flags.filter((name) => !inputs.has(name))
  if (missing.length > 0) {
    return missing.map(
      (name) =>
        `${at}: flags names ${name}, which the command doesn't take. Fix or remove it (${TABLE_FILE}).`
    )
  }
  return reason === undefined
    ? []
    : [
        `${at}: withoutFlag gives a reason, but flags names what sets it. Remove one (${TABLE_FILE}).`
      ]
}

// One field: the flag that sets it, or the reason it has none.
const tallyField = (field: Field, tally: Tally): void => {
  tally.fields += 1
  if (field.flags.length > 0) {
    const errors = namedFlagErrors(field)
    tally.errors.push(...errors)
    tally.flagged += errors.length === 0 ? 1 : 0
    return
  }
  const { at, inputs, reason } = field
  const flag = inputs.get(kebab(field.field))
  if (flag !== undefined) {
    tally.flagged += 1
    if (reason !== undefined) {
      tally.errors.push(
        `${at}: withoutFlag gives a reason, but ${flag} sets it now. Remove its entry (${TABLE_FILE}).`
      )
    }
    return
  }
  if (reason === undefined) {
    tally.errors.push(
      `${at}: no flag sets it. Add --${kebab(field.field)} to the command, or say in withoutFlag why the command takes none (${TABLE_FILE}).`
    )
  } else if (reason.trim() === '') {
    tally.errors.push(
      `${at}: withoutFlag lists it without a reason (${TABLE_FILE}).`
    )
  } else {
    tally.report.push(`without a flag: ${at}`, `  why: ${reason}`)
  }
}

// One request a command sends: each of its body fields, and each field the
// entry names that the body doesn't have.
const tallyRequest = (
  write: {
    readonly command: string
    readonly entry: HandWrittenWrite
    readonly fields: readonly string[]
    readonly inputs: ReadonlyMap<string, string>
    readonly operationId: string
  },
  tally: Tally
): void => {
  const { command, entry, fields, inputs, operationId } = write
  const flags = entry.flags ?? {}
  const withoutFlag = entry.withoutFlag ?? {}
  for (const field of new Set([
    ...Object.keys(flags),
    ...Object.keys(withoutFlag)
  ])) {
    if (!fields.includes(field)) {
      tally.errors.push(
        `${command}: ${operationId} has no body field ${field}. Remove it from the entry (${TABLE_FILE}).`
      )
    }
  }
  for (const field of fields) {
    tallyField(
      {
        at: `${command}: ${operationId} ${field}`,
        field,
        flags: listed(flags[field]),
        inputs,
        reason: withoutFlag[field]
      },
      tally
    )
  }
}

/**
 * "hand-written commands: N of M request-body fields have a flag", then each
 * field without one and why; and the errors: a field with neither, a request
 * no command lists, and each entry that no longer holds.
 */
export const writeFlags = ({
  called,
  contract,
  inputs,
  table
}: WriteFlagsInput): WriteFlags => {
  const requests = calledRequests(contract, called)
  const tally: Tally = { errors: [], fields: 0, flagged: 0, report: [] }
  const listedRequests = new Set<string>()
  for (const [command, operations] of Object.entries(table)) {
    const taken = inputs(command.split(' '))
    if (taken === undefined) {
      tally.errors.push(
        `${command}: no public hand-written command has these words. Fix or remove its entry (${TABLE_FILE}).`
      )
      continue
    }
    for (const [operationId, entry] of Object.entries(operations)) {
      const fields = requests.get(operationId)
      if (fields === undefined) {
        tally.errors.push(
          `${command}: ${operationId} isn't a public request other than a GET that a hand-written command sends. Remove its entry (${TABLE_FILE}).`
        )
        continue
      }
      listedRequests.add(operationId)
      tallyRequest(
        { command, entry, fields, inputs: taken, operationId },
        tally
      )
    }
  }
  for (const [operationId, fields] of requests) {
    if (fields.length > 0 && !listedRequests.has(operationId)) {
      tally.errors.push(
        `${operationId}: a hand-written command sends this public request with a body, but no command lists it. Add it under each command that sends it (${TABLE_FILE}).`
      )
    }
  }
  return {
    errors: tally.errors,
    report: [
      `hand-written commands: ${tally.flagged.toString()} of ${tally.fields.toString()} request-body fields have a flag`,
      ...tally.report
    ]
  }
}
