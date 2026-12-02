import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/** One frame of a `$exception` event, in PostHog's raw frame format. */
export interface ExceptionFrame {
  colno: number
  filename: string
  function: string
  in_app: boolean
  lineno: number
  platform: 'node:javascript'
}

/**
 * A `$exception` event's `$exception_list` entry: the error's type and the
 * stack, oldest frame first as PostHog reads it. The error's message is not
 * sent: it can hold whatever the failing code was given.
 */
export interface ExceptionEntry {
  mechanism: { handled: false; synthetic: false; type: 'generic' }
  stacktrace: { frames: ExceptionFrame[]; type: 'raw' }
  type: string
  value: string
}

const FRAME = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/u
const NODE_INTERNAL = 'node:'
// Where a standalone binary's own modules say they are when a frame isn't
// mapped back to its source: Bun's virtual file system.
const BUN_FILE_SYSTEMS = ['/$bunfs/root/', 'B:/~BUN/root/']
const ANONYMOUS = '<anonymous>'
const MAX_FRAMES = 50
const PARENT_FOLDER = /^(?:\.\.\/)+/u
const NODE_MODULES = 'node_modules/'
const TRAILING_SLASHES = /\/+$/u
// An error type as code names one. Any other name is sent as `Error`: it
// could hold text the failing code was given.
const ERROR_TYPE = /^[A-Za-z_$][\w$.]{0,63}$/u

const slashes = (path: string): string => path.replaceAll('\\', '/')

const localPath = (file: string): string => {
  if (!file.startsWith('file:')) {
    return slashes(file)
  }
  try {
    return slashes(fileURLToPath(file))
  } catch {
    return slashes(file)
  }
}

const isRelative = (path: string): boolean =>
  !(path.startsWith('/') || path.includes(':'))

/**
 * The frame's file relative to the CLI, or `undefined` when the file isn't
 * the CLI's: `roots` are the folders the CLI runs from, and a frame a
 * standalone binary already mapped to its source is relative to begin with.
 */
const ownFile = (
  file: string,
  roots: readonly string[]
): string | undefined => {
  const path = localPath(file)
  for (const root of roots) {
    const prefix = `${slashes(root).replace(TRAILING_SLASHES, '')}/`
    if (path.startsWith(prefix)) {
      return path.slice(prefix.length)
    }
  }
  const virtual = BUN_FILE_SYSTEMS.find((prefix) => path.startsWith(prefix))
  if (virtual !== undefined) {
    return path.slice(virtual.length)
  }
  return isRelative(path) && path.length > 0 ? path : undefined
}

const stackFrames = (error: Error): string[] => {
  const stack = typeof error.stack === 'string' ? error.stack : ''
  const header =
    error.message === '' ? error.name : `${error.name}: ${error.message}`
  const body = stack.startsWith(header) ? stack.slice(header.length) : stack
  return body.split('\n')
}

/**
 * The frames of an error's stack that are the CLI's own code or Node's,
 * with no local path: the CLI's files relative to the CLI, and every other
 * file left out.
 */
export const exceptionFrames = (
  error: Error,
  roots: readonly string[]
): ExceptionFrame[] => {
  const frames: ExceptionFrame[] = []
  for (const line of stackFrames(error)) {
    const match = FRAME.exec(line)
    if (match === null) {
      continue
    }
    const [, name, file = '', lineno = '0', colno = '0'] = match
    const internal = file.startsWith(NODE_INTERNAL)
    const filename = internal ? file : ownFile(file, roots)
    if (filename === undefined) {
      continue
    }
    frames.push({
      colno: Number(colno),
      filename,
      function: name ?? ANONYMOUS,
      in_app: !(internal || filename.includes(NODE_MODULES)),
      lineno: Number(lineno),
      platform: 'node:javascript'
    })
    if (frames.length === MAX_FRAMES) {
      break
    }
  }
  return frames.reverse()
}

const errorType = (thrown: unknown): string => {
  if (!(thrown instanceof Error)) {
    return 'NonError'
  }
  return typeof thrown.name === 'string' && ERROR_TYPE.test(thrown.name)
    ? thrown.name
    : 'Error'
}

export const exceptionEntry = (
  thrown: unknown,
  roots: readonly string[]
): ExceptionEntry => ({
  mechanism: { handled: false, synthetic: false, type: 'generic' },
  stacktrace: {
    frames: thrown instanceof Error ? exceptionFrames(thrown, roots) : [],
    type: 'raw'
  },
  type: errorType(thrown),
  value: ''
})

interface SourceMapEntry {
  originalColumn?: number
  originalLine?: number
  originalSource?: string
}

interface SourceMapLike {
  findEntry: (line: number, column: number) => SourceMapEntry | object
}

type SourceMapConstructor = new (payload: unknown) => SourceMapLike

// A source of the npm bundle's map, relative to the map's folder, as a path
// relative to the package: ../src/main.ts is src/main.ts, and a bundled
// dependency is node_modules/<package>/<file>.
const sourcePath = (source: string): string => {
  const path = slashes(source).replace(PARENT_FOLDER, '')
  const modules = path.lastIndexOf(NODE_MODULES)
  return modules === -1 ? path : path.slice(modules)
}

/**
 * The frames with the bundle's positions read back to the source files
 * through the bundle's source map, as the npm package's `dist/cli.js.map`
 * maps `dist/cli.js`. A frame the map doesn't cover is left as it is, and so
 * is every frame when the map can't be read.
 */
export const mapFrames = async (
  frames: readonly ExceptionFrame[],
  bundle: string,
  mapFile: string
): Promise<ExceptionFrame[]> => {
  let map: SourceMapLike
  try {
    const { SourceMap } = (await import('node:module')) as unknown as {
      SourceMap?: SourceMapConstructor
    }
    if (SourceMap === undefined) {
      return [...frames]
    }
    map = new SourceMap(JSON.parse(await readFile(mapFile, 'utf8')))
  } catch {
    return [...frames]
  }
  return frames.map((frame) => {
    if (frame.filename !== bundle) {
      return frame
    }
    const entry: SourceMapEntry = map.findEntry(
      frame.lineno - 1,
      frame.colno - 1
    )
    if (
      entry.originalSource === undefined ||
      entry.originalLine === undefined ||
      entry.originalColumn === undefined
    ) {
      return frame
    }
    const filename = sourcePath(entry.originalSource)
    return {
      ...frame,
      colno: entry.originalColumn + 1,
      filename,
      in_app: !filename.includes(NODE_MODULES),
      lineno: entry.originalLine + 1
    }
  })
}
