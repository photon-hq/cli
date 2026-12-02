import type { Command } from 'gunshi'
import { getCommandSubCommands } from 'gunshi/utils'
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
