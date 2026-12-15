import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, test } from 'vitest'
import type { ListTenDlcCampaignReviewHistoryOutput } from '#sdk-operations'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import { expectPinnedApiRequests } from './api-version-test-support.ts'
import type { Declared } from './golden/support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'
import { tenDlcSegment } from './target-support.ts'

// org 10dlc campaign review-history list, generated from the contract,
// against a local API that serves a campaign's review history in pages.

const organizationId = 'pho_org_00000000000000000000000001'
const campaignId = 'pho_cmp_01h455vb4pex5vsknk084sn02q'
const HISTORY = `/v1/organizations/${organizationId}/${tenDlcSegment}/campaigns/${campaignId}/review-history`
const servers: ReturnType<typeof createServer>[] = []

type ReviewChange = Declared<
  NonNullable<ListTenDlcCampaignReviewHistoryOutput>['items'][number]
>

const change = (index: number): ReviewChange => ({
  attemptNumber: 1,
  failureReasons: [],
  id: `review_${index.toString()}`,
  occurredAt: '2026-07-31T18:00:00.000Z',
  recordedAt: '2026-07-31T18:01:00.000Z',
  result: index === 0 ? 'succeeded' : 'pending',
  step: index === 0 ? 'registration' : 'compliance_review',
  title: `Review step ${index.toString()}`
})

const writeJson = (response: ServerResponse, body: unknown) => {
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(body))
}

// Two review changes, one a page.
const fakeApi = async () => {
  const requests: URL[] = []
  let origin = ''
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', origin)
    requests.push(url)
    if (url.searchParams.get('pageToken') === 'page-2') {
      writeJson(response, { items: [change(1)] })
      return
    }
    writeJson(response, { items: [change(0)], nextPageToken: 'page-2' })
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
    run: async (args: string[]) => {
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
  await Promise.all(
    servers.splice(0).map(
      async (server) =>
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()))
        })
    )
  )
})

const LIST = [
  'org',
  '10dlc',
  'campaign',
  'review-history',
  'list',
  campaignId,
  '--org',
  organizationId
]

describe('org 10dlc campaign review-history list', () => {
  test('pages with pageSize and pageToken and prints each page as the API sent it', async () => {
    const api = await fakeApi()

    const first = await api.run([...LIST, '--limit', '1', '--json'])
    expect(first).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify({ items: [change(0)], nextPageToken: 'page-2' })}\n`
    })
    const last = await api.run([...LIST, '--page-token', 'page-2', '--json'])
    expect(last).toEqual({
      exitCodes: [],
      stderr: '',
      stdout: `${JSON.stringify({ items: [change(1)] })}\n`
    })
    expect(
      api.requests.map((url) => [
        url.pathname,
        url.searchParams.get('pageSize'),
        url.searchParams.get('pageToken')
      ])
    ).toEqual([
      [HISTORY, '1', null],
      [HISTORY, '30', 'page-2']
    ])
  })

  test('names the next page in text while one is left, and nothing after the last', async () => {
    const api = await fakeApi()

    const first = await api.run([...LIST, '--limit', '1'])
    expect(first.exitCodes).toEqual([])
    expect(first.stdout).toContain('Review step 0')
    expect(first.stderr).toContain(
      `${CLI_NAME} org 10dlc campaign review-history list ${campaignId}`
    )
    expect(first.stderr).toContain('--page-token page-2')

    const last = await api.run([...LIST, '--page-token', 'page-2'])
    expect(last.exitCodes).toEqual([])
    expect(last.stdout).toContain('Review step 1')
    expect(last.stderr).toBe('')
  })
})
