import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isEntryPoint } from '../build-config.mjs'
import {
  type CalledOperations,
  calledOperations,
  calledSdkMethods,
  renderSdkMethods,
  SDK_METHODS_FILE,
  staleSdkMethods
} from './called.ts'
import { Contract } from './contract.ts'
import { handWritten } from './hand-written.ts'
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

// pnpm generate:commands writes the generated commands from the contract
// copy, then the list of SDK methods the CLI calls from the source, which
// those commands are part of; pnpm check:commands fails when the committed
// files differ from a fresh run, or when a public operation has no command
// and the name table gives no reason. Both print the parity report, which
// counts the generated commands and the operations the source's list calls.

const ROOT = new URL('../../', import.meta.url)
export const CONTRACT_FILE = 'openapi/openapi.json'
export const OUTPUT_DIRECTORY = 'src/commands/generated/'
const HELPER = '../generated-command.ts'
const ROUTE_HELPER = '../api/route.ts'
const GENERATED_FILE = /\.gen\.ts$/u
const NAME_TABLE_FILE = 'scripts/commands/name-table.ts'

export interface Generation {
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

const renameLines = (renames: readonly string[]) =>
  renames.map((rename) => `renamed: ${rename}`)

const generate = async () => {
  const { errors, files, lock, plan: result, sdk } = await generation()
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
    ...renameLines(lock.renames),
    ...parityReport(
      result,
      calledOperations(called, sdk),
      NAME_TABLE.withoutCommand
    )
  ])
}

const check = async () => {
  const { errors, files, lock, plan: result, sdk } = await generation()
  const called = await calledSdkMethods(ROOT.href)
  const calls = calledOperations(called, sdk)
  print([
    ...renameLines(lock.renames),
    ...parityReport(result, calls, NAME_TABLE.withoutCommand)
  ])
  const problems = [
    ...errors,
    ...staleFiles(await committedFiles(), files).map(
      (name) =>
        `${OUTPUT_DIRECTORY}${name} differs from a fresh run of pnpm generate:commands; run it and commit the result.`
    ),
    ...coverageErrors(result, calls, NAME_TABLE.withoutCommand),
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
