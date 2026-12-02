import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { ApiError } from '@photon-ai/api'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { commandMetadata } from '../scripts/export-docs.ts'
import {
  checkDocsLinks,
  type DocsLink,
  docsLinks,
  linksMarkdown,
  linksSummary,
  productionDocsLinks
} from '../scripts/production-test/docs-links.ts'
import { photonCommands } from '../src/commands/registry.ts'
import { argumentValidationError, CliError } from '../src/core/errors.ts'
import { CliOutput } from '../src/core/output.ts'
import { normalizeSdkError } from '../src/core/sdk-error.ts'
import { sdkProblemTypes } from './docs-link-support.ts'
import { collector } from './project-test-support.ts'
import { stagingTarget } from './target-support.ts'

const ROOT = join(import.meta.dirname, '..')
const BUNDLE_TIMEOUT_MS = 60_000
const CONNECTION_REFUSED = /ECONNREFUSED/u

const printedJson = (error: CliError): string => {
  const stdout = collector()
  new CliOutput({ json: true, stdout }).error(error)
  return stdout.value()
}

const printedText = (error: CliError): string => {
  const stderr = collector()
  new CliOutput({ json: false, stderr }).error(error)
  return stderr.value()
}

const problemError = (type: string): CliError => {
  const error = normalizeSdkError(
    new ApiError('HTTP 404', {
      body: { code: 'NOT_FOUND', status: 404, title: 'Not Found', type },
      headers: new Headers(),
      requestId: 'req_01example',
      status: 404
    })
  )
  if (!(error instanceof CliError)) {
    throw new Error('Expected a CLI error.')
  }
  return error
}

describe('docs links the production test checks', () => {
  let collected: string[] = []

  beforeAll(async () => {
    collected = (await productionDocsLinks(ROOT)).map(({ url }) => url)
  }, BUNDLE_TIMEOUT_MS)

  it('include the docs link of an error the CLI raises itself, as text and JSON', () => {
    const error = argumentValidationError('Unsupported shell: tcsh.')
    const printed = docsLinks(`${printedText(error)}\n${printedJson(error)}`)
    expect(printed).not.toEqual([])
    expect(collected).toEqual(expect.arrayContaining(printed))
  })

  it("include every problem type the production SDK declares, as the CLI prints an API error's", async () => {
    const types = await sdkProblemTypes(ROOT, '@photon-ai/api-public')
    expect(types).not.toEqual([])
    const printed = types.flatMap((type) =>
      docsLinks(printedJson(problemError(type)))
    )
    expect(printed).toEqual(types)
    expect(collected).toEqual(expect.arrayContaining(printed))
  })

  it("include every docs link in the production commands' help", async ({
    skip
  }) => {
    skip(stagingTarget)
    const printed = docsLinks(
      JSON.stringify(await commandMetadata(photonCommands))
    )
    expect(collected).toEqual(expect.arrayContaining(printed))
  })

  it('are read from text without trailing punctuation, each once', () => {
    expect(
      docsLinks(
        [
          'Setup: https://photon.codes/docs/cli/shell-completion.',
          '"https://photon.codes/docs/cli/output#errors"',
          'https://photon.codes/docs/cli/output#errors, again',
          'https://example.com/docs/cli/output',
          'https://photon.codes/pricing'
        ].join('\n')
      )
    ).toEqual([
      'https://photon.codes/docs/cli/output#errors',
      'https://photon.codes/docs/cli/shell-completion'
    ])
  })
})

interface Route {
  location?: string
  statuses: number[]
}

const servers: Server[] = []

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map(
        async (server) =>
          await new Promise((resolve) => server.close(() => resolve(true)))
      )
  )
})

// Answers each path with its statuses in turn, the last one from then on,
// counts the requests for each path, and keeps each User-Agent it was sent.
const docsServer = async (routes: Record<string, Route>) => {
  const requests = new Map<string, number>()
  const userAgents = new Set<string | undefined>()
  const server = createServer(
    (request: IncomingMessage, response: ServerResponse) => {
      const path = request.url ?? '/'
      userAgents.add(request.headers['user-agent'])
      const count = (requests.get(path) ?? 0) + 1
      requests.set(path, count)
      const route = routes[path]
      const status =
        route?.statuses[Math.min(count, route.statuses.length) - 1] ?? 404
      response.writeHead(
        status,
        route?.location === undefined ? {} : { location: route.location }
      )
      response.end('page')
    }
  )
  servers.push(server)
  await new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(true))
  )
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port.toString()}`
  return {
    link: (path: string): DocsLink => ({
      from: 'cli',
      url: `${origin}${path}`
    }),
    origin,
    requests,
    userAgents
  }
}

describe('docs link check', () => {
  it('follows redirects, passes a link that ends at 200, requests a shared page once, and names itself', async () => {
    const docs = await docsServer({
      '/catalog': { statuses: [200] },
      '/guide': { statuses: [200] },
      '/moved': { location: '/guide#start', statuses: [307] },
      '/problems/a': { location: '/catalog#a', statuses: [307] },
      '/problems/b': { location: '/catalog#b', statuses: [308] }
    })
    const results = await checkDocsLinks([
      docs.link('/guide#errors'),
      docs.link('/moved'),
      docs.link('/problems/a'),
      docs.link('/problems/b')
    ])
    expect(results).toEqual([
      {
        from: 'cli',
        hops: [{ status: 200, url: `${docs.origin}/guide` }],
        status: 'passed',
        url: `${docs.origin}/guide#errors`
      },
      {
        from: 'cli',
        hops: [
          { status: 307, url: `${docs.origin}/moved` },
          { status: 200, url: `${docs.origin}/guide` }
        ],
        status: 'passed',
        url: `${docs.origin}/moved`
      },
      {
        from: 'cli',
        hops: [
          { status: 307, url: `${docs.origin}/problems/a` },
          { status: 200, url: `${docs.origin}/catalog` }
        ],
        status: 'passed',
        url: `${docs.origin}/problems/a`
      },
      {
        from: 'cli',
        hops: [
          { status: 308, url: `${docs.origin}/problems/b` },
          { status: 200, url: `${docs.origin}/catalog` }
        ],
        status: 'passed',
        url: `${docs.origin}/problems/b`
      }
    ])
    expect(docs.requests.get('/catalog')).toBe(1)
    expect(docs.requests.get('/guide')).toBe(1)
    expect([...docs.userAgents]).toEqual(['photon-cli-production-test'])
  })

  it('fails a link that ends anywhere but 200, redirects without end, or redirects to no URL', async () => {
    const docs = await docsServer({
      '/gone': { location: '/missing', statuses: [301] },
      '/loop': { location: '/loop', statuses: [302] },
      '/malformed': { location: 'https://[invalid', statuses: [302] },
      '/no-content': { statuses: [204] }
    })
    const results = await checkDocsLinks([
      docs.link('/missing'),
      docs.link('/gone'),
      docs.link('/no-content'),
      docs.link('/malformed'),
      docs.link('/loop')
    ])
    expect(results).toMatchObject([
      { hops: [{ status: 404 }], status: 'failed' },
      { hops: [{ status: 301 }, { status: 404 }], status: 'failed' },
      { hops: [{ status: 204 }], status: 'failed' },
      {
        error: "redirected to https://[invalid, which isn't a URL",
        hops: [{ status: 302 }],
        status: 'failed'
      },
      { error: 'more than 10 redirects', status: 'failed' }
    ])
    expect(results.at(-1)?.hops).toHaveLength(11)
  })

  it('tries a 5xx or 429 again, three times in all', async () => {
    const docs = await docsServer({
      '/busy': { statuses: [429, 200] },
      '/down': { statuses: [503] },
      '/flaky': { statuses: [502, 500, 200] }
    })
    const results = await checkDocsLinks(
      [docs.link('/flaky'), docs.link('/busy'), docs.link('/down')],
      { retryDelayMs: 1 }
    )
    expect(results.map(({ status }) => status)).toEqual([
      'passed',
      'passed',
      'failed'
    ])
    expect(results[2]?.hops).toEqual([
      { status: 503, url: `${docs.origin}/down` }
    ])
    expect(Object.fromEntries(docs.requests)).toEqual({
      '/busy': 2,
      '/down': 3,
      '/flaky': 3
    })
  })

  it('fails a link whose server never answers, with the reason', async () => {
    const docs = await docsServer({})
    const [server] = servers.splice(0)
    await new Promise((resolve) => server?.close(() => resolve(true)))
    const [result] = await checkDocsLinks([docs.link('/guide')], {
      retryDelayMs: 1
    })
    expect(result?.status).toBe('failed')
    expect(result?.hops).toEqual([])
    expect(result?.error).toMatch(CONNECTION_REFUSED)
  })
})

describe('docs link report', () => {
  const results = [
    {
      from: 'cli' as const,
      hops: [
        { status: 307, url: 'https://photon.codes/docs/cli/output' },
        { status: 200, url: 'https://photon.codes/docs/beta/cli/output' }
      ],
      status: 'passed' as const,
      url: 'https://photon.codes/docs/cli/output#errors'
    },
    {
      from: 'sdk' as const,
      hops: [
        { status: 307, url: 'https://photon.codes/docs/problems/a' },
        { status: 404, url: 'https://photon.codes/docs/beta/problems/a' }
      ],
      status: 'failed' as const,
      url: 'https://photon.codes/docs/problems/a'
    },
    {
      error: 'fetch failed: getaddrinfo ENOTFOUND photon.codes',
      from: 'cli' as const,
      hops: [],
      status: 'failed' as const,
      url: 'https://photon.codes/docs/cli/shell-completion'
    }
  ]

  it('names the failing links in the summary, as it names failing commands', () => {
    expect(linksSummary('3.1.0', results)).toEqual([
      '# Docs links: 3.1.0',
      '',
      '3 checked: 1 passed, 2 failed. The report lists each one.',
      '',
      '## Failed: docs links in 3.1.0',
      '',
      '- `https://photon.codes/docs/problems/a`: 307 to https://photon.codes/docs/beta/problems/a, then 404',
      '- `https://photon.codes/docs/cli/shell-completion`: fetch failed: getaddrinfo ENOTFOUND photon.codes',
      ''
    ])
    expect(linksSummary('3.1.0', results.slice(0, 1))).toEqual([
      '# Docs links: 3.1.0',
      '',
      '1 checked: 1 passed, 0 failed. The report lists each one.',
      ''
    ])
  })

  it('lists every link with its result', () => {
    const markdown = linksMarkdown('3.1.0', results)
    expect(markdown).toContain(
      '| `https://photon.codes/docs/cli/output#errors` | the CLI | passed | 307 to https://photon.codes/docs/beta/cli/output, then 200 |'
    )
    expect(markdown).toContain(
      '| `https://photon.codes/docs/problems/a` | an API problem type | failed | 307 to https://photon.codes/docs/beta/problems/a, then 404 |'
    )
    expect(markdown).toContain(
      '| `https://photon.codes/docs/cli/shell-completion` | the CLI | failed | fetch failed: getaddrinfo ENOTFOUND photon.codes |'
    )
  })
})
