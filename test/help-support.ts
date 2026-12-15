import type { Commandable } from 'gunshi'
import { getCommandSubCommands } from 'gunshi/utils'
import type { PhotonPluginOptions } from '../src/app/plugin.ts'
import { photonCommands } from '../src/commands/registry.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'

// This module runs inside the production and staging bundles that
// test/help.test.ts builds, so it imports nothing from Vitest.

const isActionlessGroup = (command: Commandable): boolean =>
  typeof command === 'object' &&
  command.run === undefined &&
  getCommandSubCommands(command) !== undefined

// The path of every command group without an action, parents first.
export const groupPaths = (
  commands:
    | ReadonlyMap<string, Commandable>
    | undefined = getCommandSubCommands({ subCommands: photonCommands }),
  path: readonly string[] = []
): string[][] =>
  [...(commands ?? [])]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .flatMap(([name, command]) =>
      isActionlessGroup(command)
        ? [
            [...path, name],
            ...groupPaths(getCommandSubCommands(command), [...path, name])
          ]
        : []
    )

// Every command with its path, parents first.
export const allCommands = (
  commands:
    | ReadonlyMap<string, Commandable>
    | undefined = getCommandSubCommands({ subCommands: photonCommands }),
  path: readonly string[] = []
): [string[], Commandable][] =>
  [...(commands ?? [])]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .flatMap(([name, command]): [string[], Commandable][] => [
      [[...path, name], command],
      ...allCommands(getCommandSubCommands(command) ?? new Map(), [
        ...path,
        name
      ])
    ])

// What a run writes to stdout, where the CLI writes help, without the newline
// that ends each write: the text console.log was given when Gunshi printed help.
// It fails when the run also prints through console.log, as Gunshi does
// without usageSilent, so help can't reach stdout twice.
export const printed = async (
  args: string[],
  options: PhotonPluginOptions = {}
): Promise<string> => {
  let text = ''
  let logged = 0
  const { log } = console
  console.log = () => {
    logged += 1
  }
  try {
    await runCli(args, {
      ...options,
      stdout: {
        write: (chunk: string | Uint8Array) => {
          text += chunk.toString()
        }
      }
    })
  } finally {
    console.log = log
  }
  if (logged > 0) {
    throw new Error(`${args.join(' ')} printed through console.log.`)
  }
  return text.endsWith('\n') ? text.slice(0, -1) : text
}

// Commands whose own help says what they cost, or which command to use
// instead, so the snapshot shows it.
const LEAF_HELP = [
  ['api'],
  ['auth', 'status'],
  ['event-type', 'list'],
  ['event-type', 'schema'],
  ['project', 'message', 'create'],
  ['project', 'message', 'send'],
  ['project', 'platform', 'filtered-otp', 'count'],
  ['project', 'platform', 'filtered-otp', 'list'],
  ['project', 'platform', 'resource', 'filtered-otp', 'count'],
  ['project', 'platform', 'resource', 'filtered-otp', 'list'],
  ['project', 'webhook', 'event-type', 'list'],
  ['project', 'webhook', 'event-type', 'schema']
]

// The help of the CLI, of every group, and of the commands in LEAF_HELP, one
// after the other.
export const helpDump = async (): Promise<string> => {
  const sections: string[] = []
  for (const path of [[], ...groupPaths(), ...LEAF_HELP]) {
    const args = [...path, '--help']
    // biome-ignore lint/performance/noAwaitInLoops: the sections stay in the order of the runs.
    sections.push(`$ ${[CLI_NAME, ...args].join(' ')}\n${await printed(args)}`)
  }
  return `${sections.join('\n')}\n`
}
