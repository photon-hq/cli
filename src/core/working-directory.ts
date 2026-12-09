import { resolve } from 'node:path'
import { CliError } from './errors.ts'

const MISSING_FOLDER_CODES = new Set(['ENOENT', 'ENOTDIR'])

const isMissingFolder = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  typeof error.code === 'string' &&
  MISSING_FOLDER_CODES.has(error.code)

// Node can't name the current folder once it has been removed, as when a
// shell or an agent stays in a folder that was deleted: process.cwd(), and so
// path.resolve of a relative path, then throws ENOENT from uv_cwd.
const workingDirectoryError = (cause: unknown): CliError =>
  new CliError(
    'WORKING_DIRECTORY_UNAVAILABLE',
    isMissingFolder(cause)
      ? 'The folder this command runs in no longer exists.'
      : 'Photon could not read the folder this command runs in.',
    {
      cause,
      next: [
        {
          description:
            'Change to a folder that exists, then run the command again.'
        }
      ]
    }
  )

/**
 * `path.resolve` from the folder the command runs in. A relative path needs
 * that folder, so when Node can't read it the command fails with
 * `WORKING_DIRECTORY_UNAVAILABLE` instead of an unexpected error.
 */
export const resolveFromWorkingDirectory = (path: string): string => {
  try {
    return resolve(path)
  } catch (error) {
    throw workingDirectoryError(error)
  }
}
