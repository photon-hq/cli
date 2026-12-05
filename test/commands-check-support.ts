import { execFile } from 'node:child_process'
import { cp, mkdtemp, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// pnpm check:commands and pnpm generate:commands on a copy of this
// repository, for tests that change what they read.

export const REPOSITORY = fileURLToPath(new URL('..', import.meta.url))
// What pnpm check:commands reads, from scripts/commands/index.ts down.
const CHECKED_PATHS = [
  'config',
  'openapi',
  'package.json',
  'scripts',
  'src',
  'tsconfig.json',
  'tsconfig.public.json'
]

/** A temporary copy of what the check reads, sharing this node_modules. */
export const copyOfRepository = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'photon-commands-repository-'))
  await Promise.all(
    CHECKED_PATHS.map((path) =>
      cp(join(REPOSITORY, path), join(root, path), { recursive: true })
    )
  )
  await symlink(join(REPOSITORY, 'node_modules'), join(root, 'node_modules'))
  return root
}

/** scripts/commands/index.ts as pnpm runs it, in the copy. */
export const commands = (
  root: string,
  command: 'check' | 'generate'
): Promise<{ exitCode: number; stderr: string; stdout: string }> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'scripts/commands/index.ts', command],
      { cwd: root },
      (error, stdout, stderr) => {
        resolve({ exitCode: Number(error?.code ?? 0), stderr, stdout })
      }
    )
  })
