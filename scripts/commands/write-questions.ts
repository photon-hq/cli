import type { Contract } from './contract.ts'
import type { HandWrittenWrites } from './hand-written-writes.ts'
import { questionReasons } from './model.ts'
import type { NameTableEntry } from './name-table.ts'

// Whether each hand-written command asks before it sends a write whose risk
// marks call for a question, as a generated write does, held to
// scripts/commands/hand-written-writes.ts: pnpm check:commands lists the
// requests sent without asking, and fails where the table gives no reason or
// no longer holds.

const TABLE_FILE = 'scripts/commands/hand-written-writes.ts'

// A command that asks takes --yes (src/commands/args.ts). The inputs leave
// out hidden flags, so a hidden --yes, which only keeps old scripts parsing,
// doesn't count.
const YES = 'yes'

export interface WriteQuestionsInput {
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
  /** The name table's entry for an operation, which can mark a charge. */
  readonly nameTable: Readonly<Record<string, NameTableEntry>>
  readonly table: HandWrittenWrites
}

export interface WriteQuestions {
  readonly errors: readonly string[]
  readonly report: readonly string[]
}

interface Tally {
  asked: number
  readonly errors: string[]
  readonly report: string[]
  writes: number
}

// The public writes the hand-written source calls whose marks call for a
// question, each with why.
const questionedRequests = (
  contract: Contract,
  called: ReadonlySet<string>,
  nameTable: WriteQuestionsInput['nameTable']
): Map<string, readonly string[]> =>
  new Map(
    contract
      .operations()
      .filter(
        ({ method, operationId }) => called.has(operationId) && method !== 'get'
      )
      .map(
        (operation) =>
          [
            operation.operationId,
            questionReasons(operation, nameTable[operation.operationId])
          ] as const
      )
      .filter(([, reasons]) => reasons.length > 0)
  )

// One request a command sends: asked, sent at once with a reason, or an
// error.
const tallyRequest = (
  request: {
    readonly asks: boolean
    readonly at: string
    readonly reason: string | undefined
    readonly reasons: readonly string[] | undefined
  },
  tally: Tally
): void => {
  const { asks, at, reason, reasons } = request
  if (reasons === undefined) {
    if (reason !== undefined) {
      tally.errors.push(
        `${at}: withoutQuestion gives a reason, but its marks don't call for a question. Remove it (${TABLE_FILE}).`
      )
    }
    return
  }
  tally.writes += 1
  const why = reasons.join(' and ')
  if (asks) {
    tally.asked += 1
    if (reason !== undefined) {
      tally.errors.push(
        `${at}: withoutQuestion gives a reason, but the command takes --yes, so it asks now. Remove it (${TABLE_FILE}).`
      )
    }
    return
  }
  if (reason === undefined) {
    tally.errors.push(
      `${at}: it's ${why}, so the command asks before it sends it, as a generated write does. Give the command --yes and ask with confirmRiskyAction, or say in withoutQuestion why it sends it at once (${TABLE_FILE}).`
    )
  } else if (reason.trim() === '') {
    tally.errors.push(
      `${at}: withoutQuestion is given without a reason (${TABLE_FILE}).`
    )
  } else {
    tally.report.push(`sent without asking: ${at} (${why})`, `  why: ${reason}`)
  }
}

/**
 * "hand-written commands: N of M writes whose marks call for a question
 * ask first", then each one sent without asking and why; and the errors: a
 * write that doesn't ask and has no reason, a write no command lists, and
 * each reason that no longer holds. Entries whose words or request the
 * flags check rejects are left to it.
 */
export const writeQuestions = ({
  called,
  contract,
  inputs,
  nameTable,
  table
}: WriteQuestionsInput): WriteQuestions => {
  const questioned = questionedRequests(contract, called, nameTable)
  const tally: Tally = { asked: 0, errors: [], report: [], writes: 0 }
  const listedRequests = new Set<string>()
  for (const [command, operations] of Object.entries(table)) {
    const taken = inputs(command.split(' '))
    if (taken === undefined) {
      continue
    }
    for (const [operationId, entry] of Object.entries(operations)) {
      listedRequests.add(operationId)
      tallyRequest(
        {
          asks: taken.has(YES),
          at: `${command}: ${operationId}`,
          reason: entry.withoutQuestion,
          reasons: questioned.get(operationId)
        },
        tally
      )
    }
  }
  for (const [operationId, reasons] of questioned) {
    if (!listedRequests.has(operationId)) {
      tally.errors.push(
        `${operationId}: a hand-written command sends this public request, which is ${reasons.join(' and ')}, but no command lists it. Add it under each command that sends it (${TABLE_FILE}).`
      )
    }
  }
  return {
    errors: tally.errors,
    report: [
      `hand-written commands: ${tally.asked.toString()} of ${tally.writes.toString()} writes whose marks call for a question ask first`,
      ...tally.report
    ]
  }
}
