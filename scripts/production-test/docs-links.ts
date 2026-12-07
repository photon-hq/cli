import { readdir, readFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

// A link to a page of Photon's docs, where the CLI's guides and the API's
// problem type pages are.
const DOCS_LINK = /https:\/\/photon\.codes\/docs\/[\w\-.~:/?#[\]@!&+,;=%]*/gu
const TRAILING_PUNCTUATION = /[.,;:!?]+$/u
const SCRIPT_FILE = /\.[cm]?js$/u
const SDK = '@photon-ai/api'
const MODULES = 'node_modules'
const MAXIMUM_REDIRECTS = 10
const ATTEMPTS = 3
const CONCURRENCY = 8
const REQUEST_TIMEOUT_MS = 30_000
const RETRY_DELAY_MS = 2000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const USER_AGENT = 'photon-cli-production-test'

/**
 * Where a link comes from: the CLI's own code, or the SDK's contract, whose
 * problem types reach the CLI in the API's error responses.
 */
type LinkSource = 'cli' | 'sdk'

export interface DocsLink {
  from: LinkSource
  url: string
}

interface Hop {
  status: number
  url: string
}

export interface LinkResult extends DocsLink {
  error?: string
  hops: Hop[]
  status: 'failed' | 'passed'
}

interface BuildTarget {
  aliases: Record<string, string>
  conditions: string[]
}

export interface CheckOptions {
  retryDelayMs?: number
}

/** The docs links in a text, each once, sorted. */
export const docsLinks = (text: string): string[] =>
  [
    ...new Set(
      [...text.matchAll(DOCS_LINK)].map(([link]) =>
        link.replace(TRAILING_PUNCTUATION, '')
      )
    )
  ].sort()

// The JavaScript of an installed package, without the packages it depends on.
const scriptsIn = async (directory: string): Promise<string> => {
  const names = await readdir(directory, { recursive: true })
  const texts = await Promise.all(
    names
      .filter(
        (name) => SCRIPT_FILE.test(name) && !name.split(sep).includes(MODULES)
      )
      .sort()
      .map(async (name) => await readFile(join(directory, name), 'utf8'))
  )
  return texts.join('\n')
}

/**
 * The docs links a production build of the CLI in `source` can print, read
 * from its own production build target (scripts/build-config.mjs): the links
 * in the production bundle, and the problem types in the SDK that target
 * builds with. The SDK's are read from the package itself: the API sends them
 * in its error responses, and the bundle leaves out the generated contract
 * that declares them, because the CLI never imports it. Production builds the
 * public SDK and no src/internal/, so the internal SDK's staging-only problems
 * are never collected.
 */
export const productionDocsLinks = async (
  source: string
): Promise<DocsLink[]> => {
  const { resolveTarget } = (await import(
    pathToFileURL(join(source, 'scripts', 'build-config.mjs')).href
  )) as { resolveTarget: (config: { environment: string }) => BuildTarget }
  const { aliases, conditions } = resolveTarget({ environment: 'production' })
  const bundled = await build({
    absWorkingDir: source,
    alias: aliases,
    bundle: true,
    conditions,
    entryPoints: [join(source, 'src', 'bin.ts')],
    external: ['@napi-rs/keyring'],
    format: 'esm',
    logLevel: 'silent',
    outfile: 'bin.js',
    platform: 'node',
    target: 'node22',
    write: false
  })
  const cli = docsLinks(bundled.outputFiles.map(({ text }) => text).join('\n'))
  const sdk = docsLinks(
    // biome-ignore lint/suspicious/noUnnecessaryConditions: Biome ignores noUncheckedIndexedAccess (biomejs/biome#11277); TypeScript types this as possibly undefined.
    await scriptsIn(join(source, MODULES, aliases[SDK] ?? SDK))
  )
  return [
    ...cli.map((url): DocsLink => ({ from: 'cli', url })),
    ...sdk
      .filter((url) => !cli.includes(url))
      .map((url): DocsLink => ({ from: 'sdk', url }))
  ]
}

// A page's answer, or why it gave none.
type Page = { error: string } | { location?: string; status: number }

const withoutFragment = (url: string): string => {
  const parsed = new URL(url)
  parsed.hash = ''
  return parsed.href
}

const transient = (status: number): boolean => status === 429 || status >= 500

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) {
    return String(error)
  }
  return error.cause instanceof Error
    ? `${error.message}: ${error.cause.message}`
    : error.message
}

/**
 * Requests every link, following redirects, and passes the ones that end at
 * 200. A link's fragment isn't sent, and its page isn't checked for it. A
 * page several links reach, such as the problem catalog, is requested once.
 * A network error, a 429 or a 5xx is tried again, three times in all. Each
 * request names the test in its User-Agent.
 */
export const checkDocsLinks = async (
  links: readonly DocsLink[],
  options: CheckOptions = {}
): Promise<LinkResult[]> => {
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS
  const pages = new Map<string, Promise<Page>>()
  const load = async (url: string, attempt = 1): Promise<Page> => {
    let page: Page
    try {
      const response = await fetch(url, {
        headers: { 'user-agent': USER_AGENT },
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      await response.body?.cancel()
      const location = response.headers.get('location')
      page = {
        status: response.status,
        ...(location === null ? {} : { location })
      }
      if (!transient(response.status)) {
        return page
      }
    } catch (error) {
      page = { error: describeError(error) }
    }
    if (attempt === ATTEMPTS) {
      return page
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt))
    return await load(url, attempt + 1)
  }
  const pageOf = (url: string): Promise<Page> => {
    const cached = pages.get(url)
    if (cached !== undefined) {
      return cached
    }
    const page = load(url)
    pages.set(url, page)
    return page
  }
  const check = async ({ from, url }: DocsLink): Promise<LinkResult> => {
    const hops: Hop[] = []
    let next = withoutFragment(url)
    while (hops.length <= MAXIMUM_REDIRECTS) {
      // biome-ignore lint/performance/noAwaitInLoops: each redirect names the next page.
      const page = await pageOf(next)
      if ('error' in page) {
        return { error: page.error, from, hops, status: 'failed', url }
      }
      hops.push({ status: page.status, url: next })
      if (!(REDIRECT_STATUSES.has(page.status) && page.location)) {
        return {
          from,
          hops,
          status: page.status === 200 ? 'passed' : 'failed',
          url
        }
      }
      if (!URL.canParse(page.location, next)) {
        return {
          error: `redirected to ${page.location}, which isn't a URL`,
          from,
          hops,
          status: 'failed',
          url
        }
      }
      next = withoutFragment(new URL(page.location, next).href)
    }
    return {
      error: `more than ${MAXIMUM_REDIRECTS.toString()} redirects`,
      from,
      hops,
      status: 'failed',
      url
    }
  }
  const queue = [...links.entries()]
  const results: LinkResult[] = []
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      const [index, link] = item
      // biome-ignore lint/performance/noAwaitInLoops: a fixed number of workers share the links.
      results[index] = await check(link)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  return results
}

const FROM_TEXT: Record<LinkSource, string> = {
  cli: 'the CLI',
  sdk: 'an API problem type'
}

// "307 to <page>, then 200": each status, and the page a redirect named.
const hopsText = (result: LinkResult): string => {
  const chain = result.hops
    .map(({ status }, index) => {
      const next = result.hops[index + 1]
      return next === undefined
        ? status.toString()
        : `${status.toString()} to ${next.url}`
    })
    .join(', then ')
  return [chain, result.error]
    .filter((part) => part !== undefined && part.length > 0)
    .join('; ')
}

const linkFailureLines = (results: readonly LinkResult[]): string[] =>
  results
    .filter(({ status }) => status === 'failed')
    .map((result) => `- \`${result.url}\`: ${hopsText(result)}`)

const linkCountsLine = (results: readonly LinkResult[]): string => {
  const failed = results.filter(({ status }) => status === 'failed').length
  return `${results.length.toString()} checked: ${(results.length - failed).toString()} passed, ${failed.toString()} failed`
}

const linksIntro = (version: string): string =>
  `Every docs link a production build of ${version} can print, from its own code and from the problem types of the SDK it is built with, requested with its redirects followed. A link passes when it ends at 200; its fragment isn't checked.`

export const linksMarkdown = (
  version: string,
  results: readonly LinkResult[]
): string[] => {
  const failures = linkFailureLines(results)
  return [
    `# Docs links: ${version}`,
    '',
    linksIntro(version),
    '',
    linkCountsLine(results),
    '',
    ...(failures.length === 0 ? [] : ['Failed:', '', ...failures, '']),
    '| Link | From | Result | Detail |',
    '| --- | --- | --- | --- |',
    ...results.map(
      (result) =>
        `| \`${result.url}\` | ${FROM_TEXT[result.from]} | ${result.status} | ${hopsText(result)} |`
    ),
    ''
  ]
}

export const linksSummary = (
  version: string,
  results: readonly LinkResult[]
): string[] => {
  const failures = linkFailureLines(results)
  return [
    `# Docs links: ${version}`,
    '',
    `${linkCountsLine(results)}. The report lists each one.`,
    '',
    ...(failures.length === 0
      ? []
      : [`## Failed: docs links in ${version}`, '', ...failures, ''])
  ]
}
