import type { ArgSchema, Commandable } from 'gunshi'
import { getCommandSubCommands, kebabnize } from 'gunshi/utils'
import { PHOTON_GLOBAL_OPTIONS } from '../app/global-options.ts'
import { helpCommandArguments } from '../commands/help.ts'
import { commandWords, isOptionValue } from '../commands/moved.ts'

/** What an event sends in place of a word or flag the CLI doesn't define. */
export const UNKNOWN = '(unknown)'

// Commands that a Gunshi plugin adds, which the command tree doesn't hold.
// The shell runs completion's hidden "complete" at every Tab press, so it
// sends nothing.
const PLUGIN_COMMANDS: ReadonlySet<string> = new Set(['completion'])
const SILENT_COMMANDS: ReadonlySet<string> = new Set(['complete'])

// Gunshi's own options, which every command accepts.
const BUILT_IN_OPTIONS: Readonly<Record<string, ArgSchema>> = {
  help: { short: 'h', type: 'boolean' },
  version: { short: 'v', type: 'boolean' }
}

export interface CommandLineFacts {
  /** The command path, such as `project api-key create`. */
  command: string
  /** The names of the options given, without their values. */
  flags: string[]
}

interface CommandNode {
  args: Readonly<Record<string, ArgSchema>>
  toKebab: boolean
}

const nodeOf = (command: Commandable | undefined): CommandNode => ({
  args:
    command !== undefined && 'args' in command && command.args !== undefined
      ? command.args
      : {},
  toKebab:
    command !== undefined && 'toKebab' in command && command.toKebab === true
})

const isActionlessGroup = (command: Commandable): boolean =>
  typeof command === 'object' &&
  command.run === undefined &&
  getCommandSubCommands(command) !== undefined

const commandPath = (
  words: readonly string[],
  commands: ReadonlyMap<string, Commandable>
): { node: CommandNode; path: string[] } => {
  const path: string[] = []
  let subCommands: ReadonlyMap<string, Commandable> | undefined = commands
  let current: Commandable | undefined
  for (const word of words) {
    const next = subCommands?.get(word)
    if (next !== undefined) {
      path.push(word)
      current = next
      subCommands = getCommandSubCommands(next)
      continue
    }
    if (current === undefined && PLUGIN_COMMANDS.has(word)) {
      path.push(word)
      return { node: nodeOf(undefined), path }
    }
    if (current === undefined || isActionlessGroup(current)) {
      path.push(UNKNOWN)
    }
    break
  }
  return { node: nodeOf(current), path }
}

interface OptionSpelling {
  name: string
  takesValue: boolean
}

// Every spelling the parser accepts for the command's options and the global
// ones, mapped to the option's name as help prints it.
const optionSpellings = (node: CommandNode): Map<string, OptionSpelling> => {
  const spellings = new Map<string, OptionSpelling>()
  const options = {
    ...BUILT_IN_OPTIONS,
    ...PHOTON_GLOBAL_OPTIONS,
    ...node.args
  } as Readonly<Record<string, ArgSchema>>
  for (const [key, schema] of Object.entries(options)) {
    if (schema.type === 'positional') {
      continue
    }
    const kebab = node.toKebab || schema.toKebab === true
    const name = kebab ? kebabnize(key) : key
    const option = { name, takesValue: schema.type !== 'boolean' }
    spellings.set(`--${name}`, option)
    spellings.set(`--${key}`, option)
    if (schema.type === 'boolean' && schema.negatable === true) {
      spellings.set(`--no-${name}`, option)
    }
    if (schema.short !== undefined) {
      spellings.set(`-${schema.short}`, option)
    }
  }
  return spellings
}

const optionFlags = (
  args: readonly string[],
  spellings: ReadonlyMap<string, OptionSpelling>
): string[] => {
  const flags = new Set<string>()
  let skipValue = false
  for (const [position, arg] of args.entries()) {
    if (skipValue) {
      skipValue = false
      continue
    }
    if (arg === '--') {
      break
    }
    if (!arg.startsWith('-') || arg === '-') {
      continue
    }
    const [spelling = arg, assigned] = arg.split('=', 2)
    const known = spellings.get(spelling)
    if (known !== undefined) {
      flags.add(known.name)
      skipValue =
        known.takesValue &&
        assigned === undefined &&
        isOptionValue(args[position + 1])
      continue
    }
    if (!spelling.startsWith('--') && spelling.length > 2) {
      const letters = [...spelling.slice(1)].map((letter) =>
        spellings.get(`-${letter}`)
      )
      for (const letter of letters) {
        flags.add(letter?.name ?? UNKNOWN)
      }
      continue
    }
    flags.add(UNKNOWN)
  }
  return [...flags].sort()
}

/**
 * The command path and option names of a command line, or `undefined` for
 * a run that sends nothing. Only names the CLI defines leave the machine: a
 * word that names no command, and an option no command defines, become
 * `(unknown)`, and no argument or option value is ever read into the result.
 */
export const commandLineFacts = (
  rawArgs: readonly string[],
  commands: ReadonlyMap<string, Commandable>
): CommandLineFacts | undefined => {
  const args = helpCommandArguments(rawArgs)
  const words = commandWords(args)
  if (words[0] !== undefined && SILENT_COMMANDS.has(words[0])) {
    return
  }
  const { node, path } = commandPath(words, commands)
  return {
    command: path.join(' '),
    flags: optionFlags(args, optionSpellings(node))
  }
}
