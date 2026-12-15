import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const PROBLEM_TYPE = /\btype: '(https:\/\/[^']+)'/gu

/**
 * The problem types an installed SDK declares, read from its generated
 * TypeScript types: each problem's `type` member is its type's URL.
 */
export const sdkProblemTypes = async (
  root: string,
  name: string,
  date = ''
): Promise<string[]> => {
  const types = await readFile(
    join(
      root,
      'node_modules',
      name,
      'dist',
      date,
      'generated',
      'types.gen.d.ts'
    ),
    'utf8'
  )
  return [
    ...new Set([...types.matchAll(PROBLEM_TYPE)].map(([, type]) => type ?? ''))
  ].sort()
}
