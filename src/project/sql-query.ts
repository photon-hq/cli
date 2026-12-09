import type { CliOutput } from '../core/output.ts'
import { displayValue, table } from '../core/presenter.ts'
import { invalidInput } from '../core/validation.ts'

// What project events query and project telemetry query share: their
// ClickHouseSqlQueryRequest and the result it answers with.

export interface SqlQuery {
  parameters?: Record<string, string>
  sql: string
}

export interface SqlQueryResult {
  readonly columns: readonly { readonly name: string; readonly type: string }[]
  readonly rows: readonly (readonly unknown[])[]
  readonly statistics: {
    readonly bytesRead: number
    readonly elapsedSeconds: number
    readonly rowsRead: number
  }
}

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

// The request a query command sends for its --sql and each --param.
export const sqlQuery = (values: {
  param?: readonly string[] | undefined
  sql: string
}): SqlQuery => {
  const parameters = parametersOf(values.param ?? [])
  return {
    sql: values.sql,
    ...(parameters === undefined ? {} : { parameters })
  }
}

// The rows as a table, then what the query read.
export const sqlQueryLines = (
  output: CliOutput,
  result: SqlQueryResult
): string[] => {
  const { bytesRead, elapsedSeconds, rowsRead } = result.statistics
  return [
    ...table(
      output,
      result.columns.map(({ name }) => name),
      result.rows.map((row) => row.map((value) => displayValue(value))),
      'No rows.'
    ),
    output.style(
      'dim',
      `Read ${rowsRead.toString()} rows (${bytesRead.toString()} bytes) in ${elapsedSeconds.toString()} seconds.`
    )
  ]
}
