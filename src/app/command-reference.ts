import type { ArgSchema, Commandable, CommandContext } from 'gunshi'
import { getCommandSubCommands, kebabnize } from 'gunshi/utils'
import { isBeta } from '../commands/beta.ts'
import { CLI_NAME } from '../meta.ts'

export interface CommandReference {
  beta?: true
  description: string
  options: (ArgSchema & { global: boolean; name: string })[]
  path: string[]
}

export interface CommandTree {
  globals: ReadonlySet<string>
  subCommands: ReadonlyMap<string, Commandable>
}

export const commandAtPath = (
  subCommands: ReadonlyMap<string, Commandable>,
  path: readonly string[]
): Commandable | undefined => {
  let commands: ReadonlyMap<string, Commandable> | undefined = subCommands
  let command: Commandable | undefined
  for (const name of path) {
    command = commands?.get(name)
    if (command === undefined) {
      return
    }
    commands = getCommandSubCommands(command)
  }
  return command
}

// A generated command whose operation needs no credential: it runs signed
// out and acts in no organization or project.
export const isAnonymous = (command: object): boolean =>
  'generated' in command &&
  typeof command.generated === 'object' &&
  command.generated !== null &&
  'anonymous' in command.generated &&
  command.generated.anonymous === true

// A command, or a group of only such commands, that needs no sign-in.
const needsNoScope = (command: Commandable): boolean => {
  if (isAnonymous(command)) {
    return true
  }
  const children = [...(getCommandSubCommands(command)?.values() ?? [])]
  return children.length > 0 && children.every(needsNoScope)
}

const SCOPE_OPTIONS: ReadonlySet<string> = new Set(['org', 'project'])

// The command's options as its help shows them: a command that needs no
// sign-in leaves out --org and --project, which it has no use for.
export const shownOptions = (
  context: Readonly<CommandContext>,
  subCommands: ReadonlyMap<string, Commandable>
): Readonly<CommandContext> => {
  const command = commandAtPath(subCommands, context.commandPath)
  if (command === undefined || !needsNoScope(command)) {
    return context
  }
  return {
    ...context,
    args: Object.fromEntries(
      Object.entries(context.args).map(([name, schema]) => [
        name,
        SCOPE_OPTIONS.has(name) ? { ...schema, hidden: true } : schema
      ])
    )
  }
}

const isBetaPath = (
  subCommands: ReadonlyMap<string, Commandable>,
  path: readonly string[]
): boolean => {
  const command = commandAtPath(subCommands, path)
  return command !== undefined && isBeta(command)
}

export const commandReference = (
  context: Readonly<CommandContext>,
  { globals, subCommands }: CommandTree
): CommandReference => ({
  ...(isBetaPath(subCommands, context.commandPath) ? { beta: true } : {}),
  description: context.description ?? '',
  options: Object.entries(shownOptions(context, subCommands).args)
    .filter(([, schema]) => !schema.hidden)
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([name, schema]) => ({
      ...schema,
      ...(schema.type === 'positional'
        ? {
            required:
              schema.required ??
              (!schema.multiple &&
                (schema.default === undefined || schema.default === null)),
            variadic: schema.multiple ?? false
          }
        : {}),
      global: globals.has(name),
      name: context.toKebab || schema.toKebab ? kebabnize(name) : name
    })),
  path: [CLI_NAME, ...context.commandPath]
})
