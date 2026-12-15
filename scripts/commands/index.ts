import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isEntryPoint } from '../build-config.mjs'
import {
  type CalledOperations,
  calledOperations,
  calledSdkMethods,
  handWrittenCalls,
  renderSdkMethods,
  SDK_METHODS_FILE,
  staleSdkMethods
} from './called.ts'
import { Contract } from './contract.ts'
import { handWritten, handWrittenInputs } from './hand-written.ts'
import { HAND_WRITTEN_WRITES } from './hand-written-writes.ts'
import {
  compareLock,
  LOCK_FILE,
  type LockChanges,
  lockOf,
  parseLock,
  renderLock
} from './lock.ts'
import { type Plan, plan, RISK_MARK_COUNT } from './model.ts'
import { NAME_TABLE, type NameTable } from './name-table.ts'
import {
  fileNameErrors,
  ROUTES_FILE,
  renderFiles,
  renderRoutes
} from './render.ts'
import { publicSdkFunctions } from './sdk.ts'
import { type WriteFlags, writeFlags } from './write-flags.ts'
import { writeQuestions } from './write-questions.ts'

// pnpm generate:commands writes the generated commands from the contract
// copy, then the list of SDK methods the CLI calls from the source, which
// those commands are part of; pnpm check:commands fails when the committed
// files differ from a fresh run, when a public operation has no command
// and the name table gives no reason, or when a hand-written write's body
// field has no flag, or a hand-written write whose marks call for a question
// is sent without asking, and scripts/commands/hand-written-writes.ts gives
// no reason. Both print the parity report, which counts the generated
// commands and the operations the source's list calls, and lists the
// hand-written writes' fields without a flag and the writes sent without
// asking.

const ROOT = new URL('../../', import.meta.url)
export const CONTRACT_FILE = 'openapi/openapi.json'
export const OUTPUT_DIRECTORY = 'src/commands/generated/'
const HELPER = '../generated-command.ts'
const ROUTE_HELPER = '../api/route.ts'
const GENERATED_FILE = /\.gen\.ts$/u
const NAME_TABLE_FILE = 'scripts/commands/name-table.ts'

export interface Generation {
  readonly contract: Contract
  readonly errors: readonly string[]
  readonly files: ReadonlyMap<string, string>
  readonly lock: LockChanges
  readonly plan: Plan
  readonly sdk: ReadonlyMap<string, readonly string[]>
}

const readLock = async (): Promise<ReturnType<typeof parseLock>> => {
  try {
    return parseLock(
      await readFile(new URL(OUTPUT_DIRECTORY + LOCK_FILE, ROOT), 'utf8')
    )
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {}
    }
    throw error
  }
}

// The operations a generated command or a call in the source covers.
const coveredOperations = (
  result: Plan,
  called: CalledOperations
): Set<string> =>
  new Set([
    ...result.generated.map(({ operationId }) => operationId),
    ...result.operationIds.filter((operationId) =>
      called.operations.has(operationId)
    )
  ])

/**
 * "covered N of M public operations", then one line per gap with the
 * generator's reason, and the name table's reason under it.
 */
export const parityReport = (
  result: Plan,
  called: CalledOperations,
  withoutCommand: NameTable['withoutCommand']
): string[] => {
  const generated = new Set(
    result.generated.map(({ operationId }) => operationId)
  )
  const covered = coveredOperations(result, called)
  return [
    `covered ${covered.size} of ${result.operationIds.length} public operations`,
    ...(called.unknown.length === 0
      ? []
      : [
          `not in the public SDK, so not counted: ${called.unknown.join(', ')} (from ${SDK_METHODS_FILE})`
        ]),
    ...result.operationIds
      .filter((operationId) => !covered.has(operationId))
      .flatMap((operationId) => [
        `gap ${operationId}: ${(result.gaps.get(operationId) ?? ['not generated']).join('; ')}`,
        ...(Object.hasOwn(withoutCommand, operationId)
          ? [`  why: ${withoutCommand[operationId]}`]
          : [])
      ]),
    ...result.unmarked
      .filter(
        ({ operationId }) =>
          generated.has(operationId) || !called.operations.has(operationId)
      )
      .map(({ missing, operationId }) =>
        missing.length === RISK_MARK_COUNT
          ? `warning ${operationId}: no risk marks, so it confirms until its service sets them in x-photon-behavior`
          : `warning ${operationId}: x-photon-behavior has no ${missing.join(', ')}, so MCP's default applies to each until its service sets them`
      )
  ]
}

/**
 * Each public operation that no command covers and the name table gives no
 * reason for, and each reason for an operation that a command covers now or
 * that the contract no longer has.
 */
export const coverageErrors = (
  result: Plan,
  called: CalledOperations,
  withoutCommand: NameTable['withoutCommand']
): string[] => {
  const covered = coveredOperations(result, called)
  const known = new Set(result.operationIds)
  return [
    ...result.operationIds
      .filter(
        (operationId) =>
          !(
            covered.has(operationId) ||
            Object.hasOwn(withoutCommand, operationId)
          )
      )
      .map(
        (operationId) =>
          `${operationId}: no command covers it, and withoutCommand gives no reason. Add it to the name table's operations and run pnpm generate:commands, or say in withoutCommand why it has no command (${NAME_TABLE_FILE}).`
      ),
    ...Object.entries(withoutCommand).flatMap(([operationId, reason]) => {
      if (!known.has(operationId)) {
        return [
          `${operationId}: withoutCommand lists it, but the contract has no such operation. Remove its entry (${NAME_TABLE_FILE}).`
        ]
      }
      if (covered.has(operationId)) {
        return [
          `${operationId}: withoutCommand lists it, but a command covers it now. Remove its entry (${NAME_TABLE_FILE}).`
        ]
      }
      if (reason.trim() === '') {
        return [
          `${operationId}: withoutCommand lists it without a reason (${NAME_TABLE_FILE}).`
        ]
      }
      return []
    })
  ]
}

/**
 * Each removal the name table records for an operation the contract still
 * has, or without a reason.
 */
export const removalErrors = (
  result: Plan,
  removed: NameTable['removed'] = {}
): string[] => {
  const known = new Set(result.operationIds)
  return Object.entries(removed).flatMap(([operationId, reason]) => {
    if (known.has(operationId)) {
      return [
        `${operationId}: removed lists it, but the contract still has it. Remove its entry (${NAME_TABLE_FILE}).`
      ]
    }
    if (reason.trim() === '') {
      return [
        `${operationId}: removed lists it without a reason (${NAME_TABLE_FILE}).`
      ]
    }
    return []
  })
}

export const generation = async (): Promise<Generation> => {
  const contract = new Contract(
    JSON.parse(await readFile(new URL(CONTRACT_FILE, ROOT), 'utf8'))
  )
  const sdk = await publicSdkFunctions()
  const result = plan({
    contract,
    handWritten: handWritten(),
    nameTable: NAME_TABLE,
    sdk
  })
  const lock = compareLock(await readLock(), result.generated, NAME_TABLE)
  const files = renderFiles(result.generated, result.groups, HELPER)
  files.set(LOCK_FILE, renderLock(lockOf(result.generated)))
  files.set(ROUTES_FILE, renderRoutes(result.routes, ROUTE_HELPER))
  return {
    contract,
    errors: [
      ...result.errors,
      ...fileNameErrors(result.generated),
      ...lock.errors
    ],
    files,
    lock,
    plan: result,
    sdk
  }
}

const committedFiles = async (): Promise<Map<string, string>> => {
  const directory = new URL(OUTPUT_DIRECTORY, ROOT)
  const names = (await readdir(directory).catch(() => [])).filter(
    (name) => GENERATED_FILE.test(name) || name === LOCK_FILE
  )
  return new Map(
    await Promise.all(
      names.map(
        async (name) =>
          [name, await readFile(new URL(name, directory), 'utf8')] as const
      )
    )
  )
}

/** The generated files that differ from a fresh run, by name. */
export const staleFiles = (
  committed: ReadonlyMap<string, string>,
  fresh: ReadonlyMap<string, string>
): string[] =>
  [...new Set([...committed.keys(), ...fresh.keys()])]
    .filter((name) => committed.get(name) !== fresh.get(name))
    .sort((a, b) => a.localeCompare(b, 'en'))

const print = (lines: readonly string[]) => {
  for (const line of lines) {
    process.stdout.write(`${line}\n`)
  }
}

const fail = (lines: readonly string[]): never => {
  for (const line of lines) {
    process.stderr.write(`${line}\n`)
  }
  process.exit(1)
}

const releaseNoteLines = ({ removals, renames }: LockChanges) => [
  ...removals.map((removal) => `removed: ${removal}`),
  ...renames.map((rename) => `renamed: ${rename}`)
]

// The flags and the questions of the public requests other than a GET that
// the hand-written source sends: the source outside the generated commands,
// which take every field as a flag and ask as their marks say, through an
// SDK method or a generated command's definition.
const handWrittenWriteChecks = async (
  contract: Contract,
  result: Plan,
  sdk: ReadonlyMap<string, readonly string[]>
): Promise<WriteFlags> => {
  const { generatedImports, methods } = await handWrittenCalls(
    ROOT.href,
    OUTPUT_DIRECTORY
  )
  const generated = new Set(
    result.generated.map(({ operationId }) => operationId)
  )
  const called = new Set([
    ...calledOperations(methods, sdk).operations,
    ...generatedImports.filter((name) => generated.has(name))
  ])
  const inputs = handWrittenInputs()
  const flags = writeFlags({
    called,
    contract,
    inputs,
    table: HAND_WRITTEN_WRITES
  })
  const questions = writeQuestions({
    called,
    contract,
    inputs,
    nameTable: NAME_TABLE.operations,
    table: HAND_WRITTEN_WRITES
  })
  return {
    errors: [...flags.errors, ...questions.errors],
    report: [...flags.report, ...questions.report]
  }
}

const generate = async () => {
  const {
    contract,
    errors,
    files,
    lock,
    plan: result,
    sdk
  } = await generation()
  if (errors.length > 0) {
    fail(errors)
  }
  const directory = new URL(OUTPUT_DIRECTORY, ROOT)
  await mkdir(directory, { recursive: true })
  const stale = [...(await committedFiles()).keys()].filter(
    (name) => !files.has(name)
  )
  await Promise.all(stale.map((name) => rm(new URL(name, directory))))
  await Promise.all(
    [...files].map(([name, text]) => writeFile(new URL(name, directory), text))
  )
  const called = await calledSdkMethods(ROOT.href)
  await writeFile(new URL(SDK_METHODS_FILE, ROOT), renderSdkMethods(called))
  print([
    ...releaseNoteLines(lock),
    ...parityReport(
      result,
      calledOperations(called, sdk),
      NAME_TABLE.withoutCommand
    ),
    ...(await handWrittenWriteChecks(contract, result, sdk)).report
  ])
}

const check = async () => {
  const {
    contract,
    errors,
    files,
    lock,
    plan: result,
    sdk
  } = await generation()
  const [called, flags] = await Promise.all([
    calledSdkMethods(ROOT.href),
    handWrittenWriteChecks(contract, result, sdk)
  ])
  const calls = calledOperations(called, sdk)
  print([
    ...releaseNoteLines(lock),
    ...parityReport(result, calls, NAME_TABLE.withoutCommand),
    ...flags.report
  ])
  const problems = [
    ...errors,
    ...staleFiles(await committedFiles(), files).map(
      (name) =>
        `${OUTPUT_DIRECTORY}${name} differs from a fresh run of pnpm generate:commands; run it and commit the result.`
    ),
    ...coverageErrors(result, calls, NAME_TABLE.withoutCommand),
    ...flags.errors,
    ...removalErrors(result, NAME_TABLE.removed),
    ...(await staleSdkMethods(ROOT.href, called))
  ]
  if (problems.length > 0) {
    fail(problems)
  }
}

if (isEntryPoint(import.meta.url)) {
  const [command] = process.argv.slice(2)
  if (command === 'generate') {
    await generate()
  } else if (command === 'check') {
    await check()
  } else {
    fail(['Usage: tsx scripts/commands/index.ts generate|check'])
  }
}
