import type { CommandRunner } from 'gunshi'
import { displayValue, table } from '../../../core/presenter.ts'
import { invalidInput } from '../../../core/validation.ts'
import { resolveProjectId } from '../../../project/command-helpers.ts'
import type { MetricsQueryParams } from './definition.ts'

// The contract's rule for a parameter's name.
const PARAMETER_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u

// Each --param name=value, split at its first =.
const parametersOf = (
  params: readonly string[]
): Record<string, string> | undefined => {
  if (params.length === 0) {
    return
  }
  const parameters = new Map<string, string>()
  for (const param of params) {
    const separator = param.indexOf('=')
    const name = separator === -1 ? param : param.slice(0, separator)
    if (separator === -1 || !PARAMETER_NAME.test(name)) {
      throw invalidInput(
        `--param must be name=value, with a name of letters, digits and underscores that doesn't start with a digit: ${param}`
      )
    }
    if (parameters.has(name)) {
      throw invalidInput(`--param gives ${name} twice.`)
    }
    parameters.set(name, param.slice(separator + 1))
  }
  return Object.fromEntries(parameters)
}

// A POST that only reads, so it doesn't ask.
export const runQuery: CommandRunner<MetricsQueryParams> = async (context) => {
  const { photon } = context.extensions
  const parameters = parametersOf(context.values.param ?? [])
  const projectId = await resolveProjectId(photon)
  const result = await photon.projects.queryMessageMetrics(projectId, {
    sql: context.values.sql,
    ...(parameters === undefined ? {} : { parameters })
  })
  const { bytesRead, elapsedSeconds, rowsRead } = result.statistics
  photon.output.success(result, [
    ...table(
      photon.output,
      result.columns.map(({ name }) => name),
      result.rows.map((row) => row.map((value) => displayValue(value))),
      'No rows.'
    ),
    photon.output.style(
      'dim',
      `Read ${rowsRead.toString()} rows (${bytesRead.toString()} bytes) in ${elapsedSeconds.toString()} seconds.`
    )
  ])
}
