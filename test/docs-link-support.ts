import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SDK_API_VERSION } from '../src/sdk-version.ts'

const PROBLEM_TYPE = /\btype: '(https:\/\/[^']+)'/gu

/**
 * The problem types an installed SDK declares, read from its generated
 * TypeScript types: each problem's `type` member is its type's URL.
 */
export const sdkProblemTypes = async (
  root: string,
  name: string,
  date = SDK_API_VERSION
): Promise<string[]> => {
  const entry = join(root, 'node_modules', name, 'dist', date)
  const declarations = await Promise.all(
    ['generated', 'event-models'].map((directory) =>
      readFile(join(entry, directory, 'types.gen.d.ts'), 'utf8')
    )
  )
  const types = declarations.join('\n')
  return [
    ...new Set([...types.matchAll(PROBLEM_TYPE)].map(([, type]) => type ?? ''))
  ].sort()
}
