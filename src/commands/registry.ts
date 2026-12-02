import { generatedCommands, generatedGroups } from './generated/index.gen.ts'
import { withGeneratedCommands } from './generated-command.ts'
import { handWrittenCommands } from './hand-written.ts'

// The runtime and documentation exporter share these command definitions:
// the hand-written commands, with the commands generated from the API
// contract in their groups.
export const photonCommands = withGeneratedCommands(
  handWrittenCommands,
  generatedCommands,
  generatedGroups
)
