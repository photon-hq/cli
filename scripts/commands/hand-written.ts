import type { Command } from 'gunshi'
import { getCommandSubCommands, kebabnize } from 'gunshi/utils'
import { commandAtPath } from '../../src/app/command-reference.ts'
import { handWrittenCommands } from '../../src/commands/hand-written.ts'
import { movedCommandError } from '../../src/commands/moved.ts'
import type { HandWritten } from './model.ts'

const FINAL_PERIOD = /\.$/u

// The hand-written commands as the generator sees them: which words are
// taken by a command or a group, and which are old names that moved.

export const handWritten = (
  subCommands: Readonly<Record<string, unknown>> = handWrittenCommands
): HandWritten => ({
  kind: (words) => {
    let commands = getCommandSubCommands({ subCommands } as Command)
    let command: unknown
    for (const word of words) {
      command = commands?.get(word)
      if (command === undefined) {
        return
      }
      commands = getCommandSubCommands(command as Command)
    }
    return commands !== undefined && commands.size > 0 ? 'group' : 'command'
  },
  moved: (words) =>
    movedCommandError([...words])?.message.replace(FINAL_PERIOD, '')
})

/**
 * The flags and positional arguments a public hand-written command takes, by
 * the names its help shows, each as the command line writes it: `--name` or
 * `<name>`. Hidden flags don't count. Undefined when the words name a group,
 * nothing, or a command hidden from help.
 */
export const handWrittenInputs =
  (subCommands: Readonly<Record<string, unknown>> = handWrittenCommands) =>
  (words: readonly string[]): ReadonlyMap<string, string> | undefined => {
    const command = commandAtPath(
      getCommandSubCommands({ subCommands } as Command) ?? new Map(),
      words
    ) as Command | undefined
    const children =
      command === undefined ? undefined : getCommandSubCommands(command)
    if (
      command === undefined ||
      command.internal === true ||
      (children !== undefined && children.size > 0)
    ) {
      return
    }
    return new Map(
      Object.entries(command.args ?? {}).flatMap(([key, schema]) => {
        if (schema.hidden === true) {
          return []
        }
        const name = command.toKebab || schema.toKebab ? kebabnize(key) : key
        return [
          [name, schema.type === 'positional' ? `<${name}>` : `--${name}`]
        ] as const
      })
    )
  }
