// Which public API operations the CLI generates commands for, and the
// exceptions to the naming rule. `pnpm generate:commands` reads it.
//
// operations, keyed by operationId:
// - kind: 'generated' makes a command from the contract once the operation
//   passes the generator's check; 'hand-written' means a workflow command
//   covers it, and the parity report lists it until one calls it. Without a
//   kind, nothing is generated yet.
// - confirm: the generated write asks before it runs whatever its risk marks
//   say, for an operation that charges money without being destructive or
//   open-world.
// - command: the command's words, where the naming rule's don't fit.
// - flags: a flag name for a contract field, where its kebab-case doesn't fit
//   or would take a reserved name.
// - columns: the fields a list shows in text output, in order.
// - renamed: the command's previous words, and each field's previous flag
//   name, as the lock file still has them (a boolean's --no- form follows
//   its flag). Regeneration moves the lock to the new names, and the check
//   prints each rename for the release notes.
//   Remove it once the release that ships the rename is out.
//
// groups, keyed by their words: the description of each command group the
// generated commands need where no hand-written group exists.

export interface NameTableEntry {
  readonly columns?: readonly string[]
  readonly command?: readonly string[]
  readonly confirm?: true
  readonly flags?: Readonly<Record<string, string>>
  readonly kind?: 'generated' | 'hand-written'
  readonly renamed?: {
    readonly command?: readonly string[]
    readonly flags?: Readonly<Record<string, string>>
  }
}

export interface NameTable {
  readonly groups: Readonly<Record<string, string>>
  readonly operations: Readonly<Record<string, NameTableEntry>>
}

export const NAME_TABLE: NameTable = {
  groups: {},
  operations: {
    // Each charges money and is neither destructive nor open-world: SSO
    // $220 a month, a local US number $2 a month, a dedicated iMessage or
    // WhatsApp line $250 a month.
    provisionImessageDedicatedLine: { confirm: true },
    provisionWhatsappDedicatedLine: { confirm: true },
    purchaseSmsNumber: { confirm: true },
    subscribeSso: { confirm: true }
  }
}
