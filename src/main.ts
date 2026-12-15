import {
  defineSuggestNames,
  levenshtein,
  suggestion
} from '@gunshi/plugin-suggestion'
import {
  ArgsValidationErrorKeys,
  type Commandable,
  cli,
  defineWithTypes,
  isArgsValidationError,
  isCommandNotFoundError
} from 'gunshi'
import { commandAtPath } from './app/command-reference.ts'
import { completionPlugin, requireCompletionShell } from './app/completion.ts'
import { printUsage } from './app/help.ts'
import {
  createPhotonPlugin,
  type PhotonPluginOptions,
  webhookApiVersionStep
} from './app/plugin.ts'
import type { PhotonExtensions } from './app/services.ts'
import { helpCommandArguments } from './commands/help.ts'
import { legacyCliError } from './commands/legacy.ts'
import { movedCommandError } from './commands/moved.ts'
import { photonCommands } from './commands/registry.ts'
import {
  type CliError,
  copyCliError,
  normalizeCliError
} from './core/errors.ts'
import { CliOutput, outputOptionsFromArgs } from './core/output.ts'
import { CLI_DESCRIPTION, CLI_NAME, CLI_VERSION } from './meta.ts'
import { TelemetryRun } from './telemetry/run.ts'

// Gunshi's name for the entry command, which it lists among the top-level
// commands.
const ENTRY_COMMAND_NAME = '(anonymous)'

const entry = defineWithTypes<{ extensions: PhotonExtensions }>()({
  description: CLI_DESCRIPTION,
  run: async (context) => {
    const { output } = context.extensions.photon
    if (!output.json) {
      await printUsage(context)
      return
    }
    output.success({ name: CLI_NAME, version: CLI_VERSION }, [])
  }
})

// The defaults of @gunshi/plugin-suggestion: the one closest name within a
// Levenshtein distance of 2.
const suggestNames = defineSuggestNames({
  distance: levenshtein,
  includeCommands: true,
  includeOptions: true,
  maxDistance: 2,
  maxSuggestions: 1,
  normalize: (name) => name
})

const suggestedNames = (error: unknown): string[] => {
  if (isCommandNotFoundError(error)) {
    return suggestNames(
      error.commandName,
      error.candidates.filter((name) => name !== ENTRY_COMMAND_NAME)
    )
  }
  if (
    !isArgsValidationError(error) ||
    error.code !== ArgsValidationErrorKeys.unknownOption
  ) {
    return []
  }
  const { candidates, rawName } = error.values
  if (
    typeof rawName !== 'string' ||
    !rawName.startsWith('--') ||
    !Array.isArray(candidates)
  ) {
    return []
  }
  return suggestNames(
    rawName,
    candidates.filter(
      (name): name is string =>
        typeof name === 'string' && name.startsWith('--')
    )
  )
}

const invocationError = (
  error: unknown,
  command: Commandable | undefined
): CliError => {
  const normalized = normalizeCliError(error)
  if (!(error instanceof AggregateError)) {
    return normalized
  }
  const suggestions = [...new Set(error.errors.flatMap(suggestedNames))]
  const missingVersion = error.errors.some(
    (issue) =>
      isArgsValidationError(issue) &&
      (issue.values.name === 'api-version' ||
        issue.values.name === 'apiVersion') &&
      (issue.code === ArgsValidationErrorKeys.requiredOption ||
        issue.code === ArgsValidationErrorKeys.missingValue)
  )
  const step = missingVersion ? webhookApiVersionStep(command) : undefined
  return copyCliError(normalized, {
    ...(step === undefined ? {} : { next: [step] }),
    ...(suggestions.length === 0 ? {} : { suggestions })
  })
}

const telemetryRun = (
  args: readonly string[],
  options: PhotonPluginOptions
): TelemetryRun | undefined =>
  options.telemetry === undefined
    ? undefined
    : new TelemetryRun(args, photonCommands, {
        configDirectory: options.configDirectory,
        env: options.env ?? process.env,
        now: options.now,
        stderr: options.stderr ?? process.stderr,
        stdin: options.stdin ?? process.stdin,
        stdout: options.stdout ?? process.stdout,
        telemetry: options.telemetry
      })

// With telemetry on, the exit code is also the usage event's.
const withRecordedExitCode = (
  options: PhotonPluginOptions,
  telemetry: TelemetryRun | undefined
): PhotonPluginOptions => {
  if (telemetry === undefined) {
    return options
  }
  const setExitCode =
    options.setExitCode ??
    ((exitCode: number) => {
      process.exitCode = exitCode
    })
  return {
    ...options,
    setExitCode: (exitCode) => {
      telemetry.setExitCode(exitCode)
      setExitCode(exitCode)
    }
  }
}

export async function runCli(
  args: string[],
  runOptions: PhotonPluginOptions = {}
): Promise<string | undefined> {
  const telemetry = telemetryRun(args, runOptions)
  const options = withRecordedExitCode(runOptions, telemetry)
  const outputOptions = {
    ...outputOptionsFromArgs(args),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(options.stdout === undefined ? {} : { stdout: options.stdout })
  }
  await telemetry?.beforeCommand()
  let failedCommand: Commandable | undefined
  try {
    const commandArgs = helpCommandArguments(args)
    const redirect =
      movedCommandError(commandArgs) ??
      legacyCliError(commandArgs, options.env ?? process.env)
    if (redirect !== undefined) {
      throw redirect
    }
    const usage = await cli(commandArgs, entry, {
      description: CLI_DESCRIPTION,
      name: CLI_NAME,
      onBeforeCommand: requireCompletionShell,
      onErrorCommand: ({ commandPath, env }) => {
        if (env.subCommands !== undefined) {
          failedCommand = commandAtPath(env.subCommands, commandPath)
        }
      },
      plugins: [
        suggestion(),
        completionPlugin(),
        createPhotonPlugin(options, photonCommands, telemetry)
      ],
      renderHeader: null,
      renderValidationErrors: null,
      strict: true,
      subCommands: photonCommands,
      usageSilent: true,
      version: CLI_VERSION
    })
    if (usage !== undefined) {
      new CliOutput(outputOptions).usage(usage)
    }
    return usage
  } catch (error) {
    const output = new CliOutput(outputOptions)
    const normalized = invocationError(error, failedCommand)
    output.error(normalized)
    const setExitCode =
      options.setExitCode ??
      ((exitCode: number) => {
        process.exitCode = exitCode
      })
    setExitCode(normalized.exitCode)
    telemetry?.recordError(error, normalized)
  } finally {
    await telemetry?.finish()
  }
}
