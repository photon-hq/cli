import { accountCommand } from './account/definition.ts'
import { apiCommand } from './api/definition.ts'
import { authCommand } from './auth/definition.ts'
import {
  linkCommand,
  loginCommand,
  logoutCommand,
  unlinkCommand,
  updateCommand,
  whoamiCommand
} from './index.ts'
import { operationCommand } from './operation/definition.ts'
import { orgCommand } from './org/definition.ts'
import { projectCommand } from './project/definition.ts'
import { telemetryCommand } from './telemetry/definition.ts'

// The commands written by hand. The generated ones join them in registry.ts;
// the generator reads these to keep its commands from colliding with them.
export const handWrittenCommands = {
  account: accountCommand,
  api: apiCommand,
  auth: authCommand,
  link: linkCommand,
  login: loginCommand,
  logout: logoutCommand,
  operation: operationCommand,
  org: orgCommand,
  project: projectCommand,
  telemetry: telemetryCommand,
  unlink: unlinkCommand,
  update: updateCommand,
  whoami: whoamiCommand
}
