import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type {
  GetProjectOutput,
  ListInvoicesOutput,
  ListWebhookDestinationsOutput
} from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'

const timestamp = '2026-07-31T18:00:00.000Z'
const projectId = 'pho_prj_00000000000000000000000001'
const organizationId = 'pho_org_00000000000000000000000001'
const servers: ReturnType<typeof createServer>[] = []

const destination = (index: number) =>
  ({
    apiVersion: '2026-07-01',
    createdAt: timestamp,
    deletedAt: null,
    description: null,
    destinationId: `pho_whd_01h455vb4pex5vsknk084s${index.toString().padStart(4, '0')}`,
    enabledEvents: ['message.created'],
    name: `Hook ${index.toString()}`,
    projectId,
    status: 'enabled',
    updatedAt: timestamp,
    url: `https://hooks.example.test/${index.toString()}`
  }) satisfies Declared<
    NonNullable<ListWebhookDestinationsOutput>['destinations'][number]
  >

const invoice = (index: number) =>
  ({
    amountDueCents: 0,
    currency: 'USD',
    invoiceId: `invoice_${index.toString()}`,
    issuedAt: timestamp,
    kind: 'subscription',
    number: `INV-${index.toString()}`,
    pageUrl: null,
    paymentActionRequired: false,
    paymentDueAt: null,
    paymentOverdue: false,
    paymentProcessing: false,
    paymentStatus: 'paid',
    pdfUrl: null,
    status: 'finalized',
    subjects: [],
    totalCents: 1000
  }) satisfies Declared<NonNullable<ListInvoicesOutput>['invoices'][number]>

const writeJson = (response: ServerResponse, body: unknown, status = 200) => {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

// One page of `total` items, as the API pages them: `<prefix><offset>` is the
// token for the page that starts at offset. With no page size the API's own
// default, 20, applies.
const page = (
  total: number,
  prefix: string,
  tokens: { after: string | null },
  pageSize: string | null
) => {
  const size = pageSize === null ? 20 : Number(pageSize)
  const start =
    tokens.after === null ? 0 : Number(tokens.after.slice(prefix.length))
  const end = Math.min(start + size, total)
  return {
    indexes: Array.from({ length: end - start }, (_, index) => start + index),
    next: end < total ? `${prefix}${end.toString()}` : null
  }
}

interface FakeApi {
  readonly requests: URL[]
  readonly run: (
    args: string[]
  ) => Promise<{ exitCodes: number[]; stderr: string; stdout: string }>
}

// A fake API that pages webhook destinations and invoices the way Photon does,
// each list holding `total` items. Invoices also carry the deprecated
// `nextCursor`, with a value of its own, so a test fails if the CLI follows it.
const fakeApi = async (total: number): Promise<FakeApi> => {
  const requests: URL[] = []
  let origin = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    requests.push(url)
    const query = url.searchParams
    if (url.pathname === `/v1/projects/${projectId}/webhooks/destinations`) {
      const { indexes, next } = page(
        total,
        'page-',
        { after: query.get('pageToken') },
        query.get('pageSize')
      )
      writeJson(response, {
        destinations: indexes.map(destination),
        ...(next === null ? {} : { nextPageToken: next })
      } satisfies Declared<ListWebhookDestinationsOutput>)
      return
    }
    if (url.pathname === `/v1/projects/${projectId}`) {
      writeJson(response, {
        agentProfile: {
          avatarUrl: 'https://images.example.test/avatar.png',
          firstName: 'Photon',
          lastName: null
        },
        createdAt: timestamp,
        deletedAt: null,
        name: 'Alpha',
        organizationId,
        projectId,
        slug: 'alpha',
        updatedAt: timestamp
      } satisfies Declared<GetProjectOutput>)
      return
    }
    if (
      url.pathname === `/v1/organizations/${organizationId}/billing/invoices`
    ) {
      const { indexes, next } = page(
        total,
        'invoice-token-',
        { after: query.get('pageToken') },
        query.get('pageSize')
      )
      writeJson(response, {
        invoices: indexes.map(invoice),
        nextCursor: next?.replace('invoice-token-', 'invoice-cursor-') ?? null,
        ...(next === null ? {} : { nextPageToken: next })
      } satisfies Declared<ListInvoicesOutput>)
      return
    }
    writeJson(response, { code: 'NOT_FOUND' }, 404)
  })
  servers.push(server)
  expectPinnedApiRequests(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port.toString()}`
  const authenticated = await createAuthenticatedConfig('user_ada', origin)
  return {
    requests,
    run: async (args) => {
      const stderr = collector()
      const stdout = collector()
      const exitCodes: number[] = []
      await runCli(args, {
        baseUrl: origin,
        configDirectory: authenticated.configDirectory,
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (exitCode) => exitCodes.push(exitCode),
        stderr,
        stdout
      })
      return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
    }
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
})

const WEBHOOK_LIST = ['project', 'webhook', 'list', '--project', projectId]
const INVOICE_LIST = [
  'project',
  'billing',
  'invoice',
  'list',
  '--project',
  projectId
]
describe('lists that page', () => {
  test('webhook list returns --limit items and the token for the rest', async () => {
    const api = await fakeApi(5)

    const first = await api.run([...WEBHOOK_LIST, '--limit', '2', '--json'])
    expect(first.exitCodes).toEqual([])
    expect(JSON.parse(first.stdout)).toEqual({
      destinations: [destination(0), destination(1)],
      nextPageToken: 'page-2'
    })
    expect(first.stderr).toBe('')

    const rest = await api.run([
      ...WEBHOOK_LIST,
      '--page-token',
      'page-2',
      '--json'
    ])
    expect(rest.exitCodes).toEqual([])
    expect(JSON.parse(rest.stdout)).toEqual({
      destinations: [2, 3, 4].map(destination)
    })
    expect(
      api.requests.map((url) => [
        url.searchParams.get('pageSize'),
        url.searchParams.get('pageToken')
      ])
    ).toEqual([
      ['2', null],
      ['30', 'page-2']
    ])
  })

  test('webhook list returns 30 items with no --limit, and says how to get the rest', async () => {
    const api = await fakeApi(45)

    const json = await api.run([...WEBHOOK_LIST, '--json'])
    const document = JSON.parse(json.stdout) as {
      destinations: unknown[]
      nextPageToken: string
    }
    expect(document.destinations).toHaveLength(30)
    expect(document.nextPageToken).toBe('page-30')

    const text = await api.run(WEBHOOK_LIST)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout.trim().split('\n')).toHaveLength(31)
    expect(text.stderr).toContain(
      `More results: ${CLI_NAME} project webhook list --project ${projectId} --page-token page-30\n`
    )
  })

  test('an empty webhook list exits 0', async () => {
    const api = await fakeApi(0)

    const json = await api.run([...WEBHOOK_LIST, '--json'])
    expect(json).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify({ destinations: [] })}\n`
    })
    const text = await api.run(WEBHOOK_LIST)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toBe('')
    expect(text.stderr).toContain('No webhook destinations found.\n')
  })

  test("invoice list pages with pageSize and pageToken, and keeps the API's nextCursor beside nextPageToken", async () => {
    const api = await fakeApi(5)

    const first = await api.run([...INVOICE_LIST, '--limit', '2', '--json'])
    expect(first.exitCodes, first.stdout).toEqual([])
    expect(JSON.parse(first.stdout)).toMatchObject({
      invoices: [{ invoiceId: 'invoice_0' }, { invoiceId: 'invoice_1' }],
      nextCursor: 'invoice-cursor-2',
      nextPageToken: 'invoice-token-2'
    })
    expect(Object.keys(JSON.parse(first.stdout))).toEqual([
      'invoices',
      'nextCursor',
      'nextPageToken'
    ])

    const rest = await api.run([
      ...INVOICE_LIST,
      '--page-token',
      'invoice-token-2',
      '--json'
    ])
    expect(JSON.parse(rest.stdout)).toMatchObject({
      invoices: [
        { invoiceId: 'invoice_2' },
        { invoiceId: 'invoice_3' },
        { invoiceId: 'invoice_4' }
      ],
      nextCursor: null
    })
    expect(Object.keys(JSON.parse(rest.stdout))).toEqual([
      'invoices',
      'nextCursor'
    ])

    const text = await api.run([...INVOICE_LIST, '--limit', '2'])
    expect(text.exitCodes).toEqual([])
    expect(text.stderr).toContain(
      `More results: ${CLI_NAME} project billing invoice list --limit 2 --project ${projectId} --page-token invoice-token-2\n`
    )

    expect(
      api.requests
        .filter((url) => url.pathname.endsWith('/billing/invoices'))
        .map((url) => [
          url.searchParams.get('pageSize'),
          url.searchParams.get('pageToken')
        ])
    ).toEqual([
      ['2', null],
      ['30', 'invoice-token-2'],
      ['2', null]
    ])
  })

  test('invoice list returns 30 invoices with no --limit, and exits 0 when empty', async () => {
    const full = await fakeApi(45)
    const listed = JSON.parse(
      (await full.run([...INVOICE_LIST, '--json'])).stdout
    ) as { invoices: unknown[]; nextPageToken: string }
    expect(listed.invoices).toHaveLength(30)
    expect(listed.nextPageToken).toBe('invoice-token-30')

    const empty = await fakeApi(0)
    expect(await empty.run([...INVOICE_LIST, '--json'])).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify({ invoices: [], nextCursor: null })}\n`
    })
  })

  test('invoice list follows nextPageToken across pages of at most 100', async () => {
    const api = await fakeApi(250)
    const listed = JSON.parse(
      (await api.run([...INVOICE_LIST, '--limit', '150', '--json'])).stdout
    ) as { invoices: unknown[]; nextCursor: string; nextPageToken: string }
    expect(listed.invoices).toHaveLength(150)
    expect(listed).toMatchObject({
      nextCursor: 'invoice-cursor-150',
      nextPageToken: 'invoice-token-150'
    })
    expect(
      api.requests
        .filter((url) => url.pathname.endsWith('/billing/invoices'))
        .map((url) => [
          url.searchParams.get('pageSize'),
          url.searchParams.get('pageToken')
        ])
    ).toEqual([
      ['100', null],
      ['50', 'invoice-token-100']
    ])
  })
})
