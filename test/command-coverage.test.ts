import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { commands, copyOfRepository } from './commands-check-support.ts'

// The coverage check on a copy of this repository: a public operation the
// contract gains fails pnpm check:commands until the name table gives it a
// command or says why it has none. An SDK update brings the operation in both
// the contract and the SDK, and the check also fails when those two differ, so
// the copy drops an existing operation's command instead: countSpaces leaves
// the name table and the lock file, and the commands are generated again.

const NAME_TABLE_FILE = 'scripts/commands/name-table.ts'
const LOCK_FILE = 'src/commands/generated/commands.lock.json'
// The opening line of the name table's withoutCommand: `{`, or `{}` when no
// public operation lacks a command.
const WITHOUT_COMMAND = /^ {2}withoutCommand: \{(\}?)$/mu
const COUNT_SPACES = "    countSpaces: { kind: 'generated' },\n"

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true }))
  )
})

test('fails pnpm check:commands on a new public operation, until the name table says why it has no command', async () => {
  const root = await copyOfRepository()
  roots.push(root)
  const nameTableFile = join(root, NAME_TABLE_FILE)
  const withCommand = await readFile(nameTableFile, 'utf8')
  expect(withCommand).toContain(COUNT_SPACES)
  await writeFile(nameTableFile, withCommand.replace(COUNT_SPACES, ''))
  const lockFile = join(root, LOCK_FILE)
  const { countSpaces, ...lock } = JSON.parse(await readFile(lockFile, 'utf8'))
  expect(countSpaces).toBeDefined()
  await writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`)
  expect(await commands(root, 'generate')).toMatchObject({ exitCode: 0 })

  const failed = await commands(root, 'check')
  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toBe(
    "countSpaces: no command covers it, and withoutCommand gives no reason. Add it to the name table's operations and run pnpm generate:commands, or say in withoutCommand why it has no command (scripts/commands/name-table.ts).\n"
  )
  expect(failed.stdout).toContain('gap countSpaces: not in the name table\n')

  const nameTable = await readFile(nameTableFile, 'utf8')
  expect(nameTable).toMatch(WITHOUT_COMMAND)
  await writeFile(
    nameTableFile,
    nameTable.replace(
      WITHOUT_COMMAND,
      (_line, close: string) =>
        `  withoutCommand: {\n    countSpaces: 'Its service removes it next month.',${close === '' ? '' : '\n  }'}`
    )
  )
  const passed = await commands(root, 'check')
  expect(passed).toMatchObject({ exitCode: 0, stderr: '' })
  expect(passed.stdout).toContain(
    'gap countSpaces: not in the name table\n  why: Its service removes it next month.\n'
  )
}, 120_000)
