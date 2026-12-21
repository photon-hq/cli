import type { RequestOptions } from '@photon-ai/api'
import { type Args, defineWithTypes, lazyWithTypes } from 'gunshi'
import type { Photon } from '#sdk-operations'
import { validateIdFormat, validateOpaqueId } from '../core/photon-id.ts'
import { invalidInput, validateCalendarDate } from '../core/validation.ts'
import { CLI_NAME } from '../meta.ts'
import { idempotencyKeyArg, ignoredIdempotencyKeyArg, yesArg } from './args.ts'
import { beta } from './beta.ts'
import {
  expectError,
  type ProductionTest,
  runs,
  skip,
  tested
} from './production-test.ts'
import { paginationArgs } from './project/args.ts'
import type { PhotonCommandParams } from './types.ts'

// What `pnpm generate:commands` writes for each generated command, in
// src/commands/generated/. One runner (generated-run.ts) runs them all with
// the helpers hand-written commands use.

/**
 * A path ID, taken as a positional argument: checked against its `pho_…`
 * pattern, or, without one, as an opaque ID.
 */
export interface GeneratedArgument {
  readonly description: string
  readonly field: string
  readonly label: string
  readonly name: string
  readonly pattern?: string
}

/**
 * A query parameter, a path parameter that isn't an ID, or a
 * top-level field of a write's request body. A `json` flag takes a nested
 * value as JSON: inline, `@path` for a file, or `@-` for standard input.
 */
export interface GeneratedOption {
  readonly choices?: readonly string[]
  readonly description: string
  readonly field: string
  readonly in: 'body' | 'path' | 'query'
  /** An array field's most items, from the contract. */
  readonly maxItems?: number
  /**
   * A string's most and fewest characters, from the contract, counted as
   * JSON Schema counts them: in Unicode code points.
   */
  readonly maxLength?: number
  readonly minLength?: number
  readonly multiple?: true
  readonly name: string
  /**
   * A scalar body field that takes null too, which --clear-<flag> sends
   * (clearFlagOf), as --input can.
   */
  readonly nullable?: true
  readonly pattern?: string
  readonly required?: true
  /**
   * A body field that holds a secret: its flag takes a file, or - for
   * standard input, never the value itself, and the value read is redacted
   * wherever credentials are.
   */
  readonly secret?: true
  readonly type:
    | 'boolean'
    | 'date'
    | 'enum'
    | 'integer'
    | 'json'
    | 'number'
    | 'string'
}

/**
 * A 202 with nothing to follow (ADS-0004's fire-and-forget request): no
 * Location, and x-photon-async names the events that report its outcome, or
 * none.
 */
export interface GeneratedAsync {
  readonly events: readonly string[]
}

/** How a 202 is followed: the GET its Location names, and when it's done. */
export interface GeneratedAccepted {
  /** The field of the accepted work that says whether it still runs. */
  readonly field: string
  /** The field of the GET's response that holds the work, when one does. */
  readonly holder?: string
  /** The path of the GET operation the Location names. */
  readonly path: string
  /** The field's values while the work runs. */
  readonly pending: readonly string[]
  /**
   * The success statuses besides 202 whose response is the same work, as a
   * keyed retry of work that already ended answers 200 (ADS-0004).
   */
  readonly statuses?: readonly number[]
}

/**
 * The generated read that shows what a write that can never be replayed
 * changes, in the write's organization or project: the GET at the write's path, or the one a level up
 * for an action, a part of a resource or an item without its own GET.
 */
export interface GeneratedView {
  /** The path fields it takes as positional arguments, in order. */
  readonly arguments: readonly string[]
  /** Its words after the CLI's name. */
  readonly command: readonly string[]
  /** The path fields it takes as flags, by flag name. */
  readonly flags?: Readonly<Record<string, string>>
}

/** What a write needs beyond a read's arguments and flags. */
export interface GeneratedWrite {
  readonly accepted?: GeneratedAccepted
  readonly async?: GeneratedAsync
  /** Whether it sends a JSON request body, and whether it must. */
  readonly body?: 'optional' | 'required'
  /**
   * For a send: the body field holding the Space it goes to, whose channel
   * and cost its question names.
   */
  readonly channel?: string
  /**
   * Whether it asks first: open-world by its risk marks, destructive on
   * anything but an update or a replace (`PATCH` or `PUT`), or a charge the
   * name table marks, and never when it's read-only.
   */
  readonly confirm: boolean
  /**
   * For a write that asks first: what follows from it that its action doesn't
   * say, which its question says.
   */
  readonly consequence?: string
  /** For a write that charges money: what it costs, which its question says. */
  readonly cost?: string
  /**
   * A DELETE the journal sends again as it is: once it took effect, a repeat
   * finds nothing to delete. So a 404 to its replay means it's done, and a 404
   * to its first attempt that there was nothing to delete, which no replay
   * changes.
   */
  readonly deletes?: true
  /** The contract's name for the Idempotency-Key header, when it takes one. */
  readonly idempotencyKey?: string
  /**
   * For an update that takes If-Match: the generated read at its path, and
   * the field of that read's response holding the entity tag. Just before it
   * writes, it reads the resource and sends the tag, so Photon refuses the
   * write if someone changed the resource since.
   */
  readonly ifMatch?: GeneratedIfMatch
  /**
   * The contract dropped its Idempotency-Key: --idempotency-key stays,
   * hidden, and warns that it's ignored.
   */
  readonly ignoredIdempotencyKey?: true
  /**
   * How `photon operation replay` may repeat it from the operation journal:
   * with the same key, as a request that is safe to send again, or not at
   * all.
   */
  readonly journal: 'keyed' | 'natural' | 'none'
  /**
   * For a write that releases a line: the path field holding the line's
   * resource ID. Before it asks, it looks the line up, and its question names
   * the line's phone number.
   */
  readonly line?: string
  /**
   * For a release that takes iMessage off a dedicated line: its question
   * names the removal fee Photon quotes on the line it looks up.
   */
  readonly removalFee?: true
  /**
   * The request body's shapes, when it's a choice of them (anyOf or oneOf):
   * each one's fields and the ones it requires. A body takes one shape.
   */
  readonly shapes?: readonly GeneratedShape[]
  /**
   * The steps its error adds, by the problem code Photon answers with. A
   * step's command is written without the CLI's name, with `{field}` for a
   * path field's value, and gets the write's --org or --project.
   */
  readonly steps?: Readonly<Record<string, readonly GeneratedStep[]>>
  /**
   * For a write whose response says whether the attempt it made worked: the
   * response values that mean it did, by field. `2XX` matches any HTTP status
   * in that class. Any other response exits 1.
   */
  readonly succeeds?: Readonly<Record<string, boolean | string>>
  /**
   * It changes nothing Photon keeps, such as a ping, so it keeps no operation
   * journal record: a failure leaves nothing to check or replay.
   */
  readonly unrecorded?: true
  readonly view?: GeneratedView
}

/** Where an update's If-Match comes from. */
export interface GeneratedIfMatch {
  readonly field: string
  readonly operationId: string
}

/** A step a write's error adds for one problem code. */
export interface GeneratedStep {
  readonly description: string
  readonly run: string
}

/** One shape of a request body that's a choice of them. */
export interface GeneratedShape {
  readonly fields: readonly string[]
  readonly required: readonly string[]
  /** The value the shape gives its discriminator, by field. */
  readonly values?: Readonly<Record<string, string>>
}

export interface GeneratedInput {
  body?: unknown
  headers?: Record<string, string>
  path?: Record<string, unknown>
  query?: Record<string, unknown>
}

export type GeneratedCall = (
  api: Photon,
  input: GeneratedInput,
  options: RequestOptions | undefined
) => Promise<unknown>

export interface GeneratedOperation {
  /**
   * The contract says the operation needs no credential, so the command runs
   * signed out and sends no sign-in, even when there is one.
   */
  readonly anonymous?: true
  readonly arguments: readonly GeneratedArgument[]
  readonly call: GeneratedCall
  /** The fields a list shows as columns in text output. */
  readonly columns: readonly string[]
  /** The command's words after the CLI's name. */
  readonly command: readonly string[]
  readonly description: string
  /**
   * The response field that holds the items of a list that doesn't page,
   * which text output shows as a table.
   */
  /**
   * The lines help shows under EXAMPLES. A line that starts with `$ ` is a
   * command without the CLI's name.
   */
  readonly examples?: readonly string[]
  /**
   * The problem code Photon answers the command with in the production test,
   * which runs it and expects that refusal.
   */
  readonly expectError?: string
  readonly items?: string
  /**
   * The fields the contract types as an amount of money, by the name of the
   * amount: an object of exactly `currency` and one amount in cents, an
   * integer named `…Cents` or a decimal string named `…CentsDecimal`. Text
   * output shows each as that amount of its currency, such as 20.00 USD.
   */
  readonly money?: Readonly<Record<string, string>>
  /**
   * What the command needs that the production test's new project doesn't
   * have, so the production test skips it.
   */
  readonly needs?: string
  readonly operationId: string
  readonly options: readonly GeneratedOption[]
  readonly paging?: {
    /** The response field that holds the page's items. */
    readonly items: string
    readonly maximumPageSize: number
  }
  /** The GET a 202's Location names, which the poller calls. */
  readonly poll?: GeneratedCall
  /** The path field the current organization or project fills. */
  readonly scope?: {
    readonly field: string
    readonly kind: 'organization' | 'project'
    /** The path field a project's organization fills, when its path has one. */
    readonly organization?: string
  }
  readonly write?: GeneratedWrite
}

/** A command group the generator adds, where no hand-written one exists. */
export interface GeneratedGroup {
  readonly command: readonly string[]
  readonly description: string
}

export type GeneratedParams = PhotonCommandParams<Args>

const WORD_BOUNDARY = /([a-z0-9])([A-Z])/gu
const ACRONYM_BOUNDARY = /([A-Z]+)([A-Z][a-z])/gu
const SENTENCE_END = /[.!?]$/u
const ID_OPTION = /(?:^|-)id$/u
// Words a label writes in capitals.
const ACRONYMS: Readonly<Record<string, string>> = {
  id: 'ID',
  ids: 'IDs',
  ip: 'IP',
  url: 'URL',
  urls: 'URLs'
}
const TYPE_ID_PATTERN = /^\^(pho_[a-z]+_)\[0-7\]\[0-9a-hjkmnp-tv-z\]\{25\}\$$/u

/** A contract field as words: `destinationId` is `Destination ID`. */
export const fieldLabel = (field: string): string => {
  const [first = '', ...rest] = field
    .replace(WORD_BOUNDARY, '$1 $2')
    .replace(ACRONYM_BOUNDARY, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .split(' ')
    .map((word) => ACRONYMS[word] ?? word)
  return [`${first.charAt(0).toUpperCase()}${first.slice(1)}`, ...rest].join(
    ' '
  )
}

/** How an ID's format reads in an error: the same words as ID_FORMATS. */
export const idFormatOf = (pattern: string): string => {
  const prefix = TYPE_ID_PATTERN.exec(pattern)?.[1]
  return prefix === undefined
    ? `a value matching ${pattern}`
    : `a canonical ${prefix} identifier`
}

/** Checks a value against a contract pattern, as a flag's parser does. */
export const exactFormat =
  (pattern: string, label: string) =>
  (value: string): string =>
    validateIdFormat(value, label, {
      format: idFormatOf(pattern),
      pattern: new RegExp(pattern, 'u')
    })

/**
 * Checks a string's length against the contract's bounds, in code points, as
 * a flag's parser and an --input field's check do. Some of Photon's checks
 * trim the value first, so the maximum counts the trimmed value and the
 * minimum the whole one: the check never refuses a value Photon accepts, and
 * leaves the rest of the rules to Photon.
 */
export const boundedLength =
  (option: Pick<GeneratedOption, 'maxLength' | 'minLength'>, label: string) =>
  (value: string): string => {
    const { length } = [...value]
    const trimmed = [...value.trim()].length
    const { maxLength, minLength } = option
    if (minLength !== undefined && length < minLength) {
      throw invalidInput(
        minLength === 1
          ? `${label} cannot be empty.`
          : `${label} must be at least ${minLength} characters.`
      )
    }
    if (maxLength !== undefined && trimmed > maxLength) {
      throw invalidInput(`${label} cannot exceed ${maxLength} characters.`)
    }
    return value
  }

const integer =
  (label: string) =>
  (value: string): number => {
    const number = Number(value)
    if (value.trim() === '' || !Number.isSafeInteger(number)) {
      throw invalidInput(`${label} must be an integer.`)
    }
    return number
  }

/**
 * The flag that sends null for a nullable body field, as gcloud's
 * --clear-<flag> does: a value flag sends its text as it is, so `--name null`
 * sends the string "null".
 */
export const clearFlagOf = (option: GeneratedOption): string | undefined =>
  option.nullable === true && option.in === 'body'
    ? `clear-${option.name}`
    : undefined

/**
 * The flags an option takes: its own, a boolean's --no- form, and a nullable
 * field's --clear- flag.
 */
export const optionFlags = (option: GeneratedOption): string[] => {
  const clear = clearFlagOf(option)
  return [
    option.name,
    ...(option.type === 'boolean' ? [`no-${option.name}`] : []),
    ...(clear === undefined ? [] : [clear])
  ]
}

const optionType = (option: GeneratedOption) => {
  if (option.type === 'date') {
    return {
      parse: (value: string) => validateCalendarDate(value, `--${option.name}`),
      type: 'string' as const
    }
  }
  if (option.type === 'integer') {
    return { parse: integer(`--${option.name}`), type: 'number' as const }
  }
  return { type: option.type === 'json' ? ('string' as const) : option.type }
}

const secretOrJsonHelp = (option: GeneratedOption): string[] => {
  if (option.secret === true) {
    return [
      option.type === 'json'
        ? 'Takes JSON from a file, or - for standard input, never inline, and never prints it.'
        : 'Takes it from a file, or - for standard input, never inline, and never prints it.'
    ]
  }
  return option.type === 'json'
    ? ['Takes JSON: inline, @path for a file, or @- for standard input.']
    : []
}

// A required body field isn't required of Gunshi: --input can give it.
// The contract's description, then what a person can't tell from it: how a
// JSON flag takes its value, which flag sends null for a nullable field, and
// that a body field --input can give instead is still required.
const helpOf = (option: GeneratedOption): string => {
  const clear = clearFlagOf(option)
  return [
    SENTENCE_END.test(option.description)
      ? option.description
      : `${option.description}.`,
    ...secretOrJsonHelp(option),
    ...(clear === undefined
      ? []
      : [
          `To send null, use --${clear}, since --${option.name} null sends the text "null".`
        ]),
    ...(option.in === 'body' && option.required !== undefined
      ? ['Required unless --input gives the whole body.']
      : [])
  ].join(' ')
}

// A value that goes in the URL's path, or an ID, keeps the contract's
// pattern, or, without one, can't be "." or ".." or end the path segment.
const pathSafety = (
  option: GeneratedOption
): ((value: string) => string) | undefined => {
  const label = `--${option.name}`
  if (option.pattern !== undefined) {
    return exactFormat(option.pattern, label)
  }
  return option.type === 'string' &&
    (option.in === 'path' || ID_OPTION.test(option.name))
    ? (value: string) => validateOpaqueId(value, label)
    : undefined
}

// A string flag's value keeps the contract's length bounds, after the path
// safety checks.
const valueChecks = (option: GeneratedOption) => {
  const safety = pathSafety(option)
  if (option.maxLength === undefined && option.minLength === undefined) {
    return safety === undefined ? {} : { parse: safety }
  }
  const bounded = boundedLength(option, `--${option.name}`)
  return {
    parse: (value: string) =>
      bounded(safety === undefined ? value : safety(value))
  }
}

const optionSchema = (option: GeneratedOption) => {
  const clear = clearFlagOf(option)
  return {
    ...(clear === undefined ? {} : { conflicts: clear }),
    description: helpOf(option),
    ...optionType(option),
    ...(option.choices === undefined ? {} : { choices: [...option.choices] }),
    ...(option.multiple === undefined ? {} : { multiple: true as const }),
    ...(option.required === undefined || option.in === 'body'
      ? {}
      : { required: true as const }),
    ...(option.type === 'boolean' ? { negatable: true } : {}),
    ...valueChecks(option)
  }
}

// An option's flag, and for a nullable field, its --clear- flag after it,
// which can't go with it.
const optionArgs = (option: GeneratedOption): [string, Args[string]][] => {
  const clear = clearFlagOf(option)
  const own: [string, Args[string]] = [option.name, optionSchema(option)]
  return clear === undefined
    ? [own]
    : [
        own,
        [
          clear,
          {
            conflicts: option.name,
            description: `Send null for --${option.name}`,
            type: 'boolean'
          }
        ]
      ]
}

const inputArg = {
  description:
    'Read the whole request body as JSON from a file, or - for standard input',
  type: 'string'
} as const

export const waitArg = {
  description:
    'Wait for the work to finish (the default); --no-wait prints the operation Photon accepted',
  negatable: true,
  type: 'boolean'
} as const

/**
 * A write's flags beyond its fields: --input, --yes, --idempotency-key and
 * --wait. Every write takes --yes, so a script that passes it keeps working
 * when the operation's risk marks change.
 */
export const writeArgs = (write: GeneratedWrite | undefined): Args =>
  write === undefined
    ? {}
    : {
        ...(write.body === undefined ? {} : { input: inputArg }),
        yes: yesArg,
        ...(write.idempotencyKey === undefined
          ? {}
          : { idempotencyKey: idempotencyKeyArg }),
        ...(write.ignoredIdempotencyKey === undefined
          ? {}
          : { idempotencyKey: ignoredIdempotencyKeyArg }),
        ...(write.accepted === undefined ? {} : { wait: waitArg })
      }

/** The arguments a generated command takes, as Gunshi reads them. */
export const generatedArgs = (operation: GeneratedOperation): Args => ({
  ...Object.fromEntries(
    operation.arguments.map((argument) => [
      argument.name,
      {
        description: argument.description,
        parse:
          argument.pattern === undefined
            ? (value: string) => validateOpaqueId(value, argument.label)
            : exactFormat(argument.pattern, argument.label),
        type: 'positional' as const
      }
    ])
  ),
  ...Object.fromEntries(operation.options.flatMap(optionArgs)),
  ...(operation.paging === undefined ? {} : paginationArgs),
  ...writeArgs(operation.write)
})

// The production test runs in a new project and can't answer a question, so
// a command that needs what the project doesn't have, or a write that asks
// first, is skipped. One it expects Photon to refuse runs with --yes, since
// the refusal changes nothing.
const productionTestOf = (operation: GeneratedOperation): ProductionTest => {
  if (operation.expectError !== undefined) {
    return expectError(operation.expectError)
  }
  if (operation.needs !== undefined) {
    return skip(`needs ${operation.needs}`)
  }
  return operation.write?.confirm === true
    ? skip(
        'It asks before it runs: its risk marks say destructive or open-world, or the name table marks it confirm.'
      )
    : runs
}

/** A generated command: beta, run by the production test, loaded lazily. */
export const generatedCommand = (operation: GeneratedOperation) =>
  Object.assign(
    tested(
      productionTestOf(operation),
      beta(
        lazyWithTypes<GeneratedParams>()(
          async () => (await import('./generated-run.ts')).runner(operation),
          {
            args: generatedArgs(operation),
            description: operation.description,
            ...(operation.examples === undefined
              ? {}
              : {
                  examples: operation.examples
                    .map((line) =>
                      line.startsWith('$ ')
                        ? `$ ${CLI_NAME} ${line.slice(2)}`
                        : line
                    )
                    .join('\n')
                }),
            name: operation.command.at(-1) ?? operation.operationId
          }
        )
      )
    ),
    { generated: operation }
  )

export type GeneratedCommand = ReturnType<typeof generatedCommand>

type SubCommands = Readonly<Record<string, unknown>>

const subCommandsOf = (command: unknown): SubCommands | undefined => {
  if (typeof command !== 'object' || command === null) {
    return
  }
  const { subCommands } = command as { subCommands?: unknown }
  return typeof subCommands === 'object' && subCommands !== null
    ? (subCommands as SubCommands)
    : undefined
}

// Puts one command at its words, copying each group on the way so the
// hand-written definitions are never changed. A group that doesn't exist yet
// is made with the description the generator gave it.
const place = (
  commands: SubCommands,
  words: readonly string[],
  command: unknown,
  groups: ReadonlyMap<string, string>,
  path: readonly string[] = []
): SubCommands => {
  const [word, ...rest] = words
  if (word === undefined) {
    return commands
  }
  const at = [...path, word]
  const existing = commands[word]
  if (rest.length === 0) {
    if (existing !== undefined) {
      throw new Error(
        `A generated command takes the words of another: ${at.join(' ')}`
      )
    }
    return { ...commands, [word]: command }
  }
  if (existing !== undefined && subCommandsOf(existing) === undefined) {
    throw new Error(
      `A generated command goes under a command that isn't a group: ${at.join(' ')}`
    )
  }
  const group =
    existing ??
    defineWithTypes<PhotonCommandParams>()({
      description: groups.get(at.join(' ')) ?? '',
      name: word,
      subCommands: {}
    })
  return {
    ...commands,
    [word]: {
      ...(group as object),
      subCommands: place(subCommandsOf(group) ?? {}, rest, command, groups, at)
    }
  }
}

/** The hand-written commands with the generated ones in their groups. */
export const withGeneratedCommands = <Commands extends SubCommands>(
  commands: Commands,
  generated: readonly GeneratedCommand[],
  groups: readonly GeneratedGroup[]
): Commands => {
  const descriptions = new Map(
    groups.map(({ command, description }) => [command.join(' '), description])
  )
  return generated.reduce<SubCommands>(
    (tree, command) =>
      place(tree, command.generated.command, command, descriptions),
    commands
  ) as Commands
}
