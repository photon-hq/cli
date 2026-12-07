import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { runCli } from '../src/main.ts'
import { ProjectFolderRepository } from '../src/project/folder-repository.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW,
  unusedDeviceScope
} from './project-test-support.ts'

// The organization and project billing commands generated from the contract:
// they take the organization and the project from each source the CLI reads
// them from, each source naming its own ID so the request path shows which
// one the command used; a preview's body is one of its shapes; and a list
// that doesn't page prints a table.

const BASE_URL = 'https://api.billing-scope.test'
const timestamp = '2026-07-31T18:00:00.000Z'
const OWNER = 'pho_org_00000000000000000000000009'

const ORGANIZATIONS = {
  environment: 'pho_org_00000000000000000000000002',
  flag: 'pho_org_00000000000000000000000001',
  folder: 'pho_org_00000000000000000000000003'
} as const

const PROJECTS = {
  environment: 'pho_prj_00000000000000000000000002',
  flag: 'pho_prj_00000000000000000000000001',
  folder: 'pho_prj_00000000000000000000000003'
} as const

type Source = keyof typeof ORGANIZATIONS

const SOURCES: readonly Source[] = ['flag', 'environment', 'folder']

const invoice = {
  creditsCents: 0,
  currency: 'USD',
  discountCents: 0,
  feesCents: 0,
  lines: [],
  taxesCents: 0,
  totalCents: 0
}

const preview = {
  balanceAfterCents: null,
  change: {
    quote: { amount: '220', currency: 'USD', currentPeriodEnd: timestamp },
    type: 'fixed_charge'
  },
  dueLater: { currency: 'USD', lines: [], totalCents: 0 },
  dueNow: invoice,
  nextCharge: null,
  nextInvoiceAt: null,
  timeZone: 'America/Los_Angeles',
  upcomingInvoices: []
}

const COLUMN_GAP = /\s{2,}/u
const FIXED_CHARGE = '{"fixedChargeCode":"organization_sso","increment":1}'

// What each command reads, below /v1/organizations/<id>/billing.
const ORGANIZATION_COMMANDS = [
  {
    argv: ['org', 'billing', 'overview'],
    body: { currentPeriod: null, entitlementsVersion: 1, subscription: null },
    method: 'GET',
    path: ''
  },
  {
    argv: ['org', 'billing', 'credit', 'view'],
    body: { balanceCents: 1250, currency: 'USD' },
    method: 'GET',
    path: '/credit'
  },
  {
    argv: ['org', 'billing', 'terms', 'view'],
    body: { subscription: null, timeZone: 'America/Los_Angeles' },
    method: 'GET',
    path: '/terms'
  },
  {
    argv: ['org', 'billing', 'preview', '--fixed-charge', FIXED_CHARGE],
    body: preview,
    method: 'POST',
    path: '/preview'
  }
] as const

const temporaryFolders = new Set<string>()

afterEach(async () => {
  await Promise.all(
    [...temporaryFolders].map(
      async (folder) => await rm(folder, { force: true, recursive: true })
    )
  )
  temporaryFolders.clear()
})

// A folder, linked to the folder source's project when the source is the
// folder.
const folderFor = async (source: Source): Promise<string> => {
  const cwd = await mkdtemp(join(tmpdir(), 'photon-billing-scope-'))
  temporaryFolders.add(cwd)
  if (source === 'folder') {
    await new ProjectFolderRepository({ apiOrigin: BASE_URL, cwd }).save({
      organizationId: ORGANIZATIONS.folder,
      projectId: PROJECTS.folder
    })
  }
  return cwd
}

// Runs the CLI against a fake API that answers the given method and path
// with its body, and a project read with the project's organization.
const run = async (
  args: string[],
  options: {
    answers: Readonly<Record<string, object>>
    cwd: string
    env: NodeJS.ProcessEnv
  }
) => {
  const authenticated = await createAuthenticatedConfig('user_ada', BASE_URL)
  const requests: string[] = []
  const stdout = collector()
  const stderr = collector()
  const exitCodes: number[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const request = new Request(input, init)
    const route = `${request.method} ${new URL(request.url).pathname}`
    requests.push(route)
    const body = options.answers[route]
    return Promise.resolve(
      body === undefined
        ? Response.json({ code: 'NOT_FOUND' }, { status: 404 })
        : Response.json(body)
    )
  }
  await runCli(args, {
    baseUrl: BASE_URL,
    configDirectory: authenticated.configDirectory,
    cwd: options.cwd,
    deviceScope: unusedDeviceScope(),
    env: options.env,
    fetch,
    now: () => TEST_NOW,
    platform: 'linux',
    setExitCode: (exitCode) => exitCodes.push(exitCode),
    stderr,
    stdout
  })
  return { exitCodes, requests, stdout: stdout.value() }
}

const projectBody = (projectId: string) => ({
  agentProfile: {
    avatarUrl: 'https://images.example.test/avatar.png',
    firstName: 'Ada',
    lastName: null
  },
  billingInitialization: 'completed',
  createdAt: timestamp,
  deletedAt: null,
  name: 'Acme Support',
  organizationId: OWNER,
  projectId,
  slug: 'acme-support',
  updatedAt: timestamp
})

describe.each(SOURCES)('with the organization from the %s', (source) => {
  const organizationId = ORGANIZATIONS[source]
  const flags = source === 'flag' ? ['--org', organizationId] : []
  const env: NodeJS.ProcessEnv =
    source === 'environment' ? { PHOTON_ORGANIZATION_ID: organizationId } : {}

  test.each(ORGANIZATION_COMMANDS)(
    '$argv reads its organization',
    async ({ argv, body, method, path }) => {
      const route = `${method} /v1/organizations/${organizationId}/billing${path}`
      const result = await run([...argv, ...flags, '--json'], {
        answers: { [route]: body },
        cwd: await folderFor(source),
        env
      })

      expect(result.exitCodes).toEqual([])
      expect(JSON.parse(result.stdout)).toEqual(body)
      expect(result.requests).toEqual([route])
    }
  )
})

describe.each(SOURCES)('with the project from the %s', (source) => {
  const projectId = PROJECTS[source]
  const flags = source === 'flag' ? ['--project', projectId] : []
  const env: NodeJS.ProcessEnv =
    source === 'environment' ? { PHOTON_PROJECT_ID: projectId } : {}

  test('project billing subscription list reads its project', async () => {
    const route = `GET /v1/projects/${projectId}/billing/subscriptions`
    const body = { subscriptions: [] }
    const result = await run(
      ['project', 'billing', 'subscription', 'list', ...flags, '--json'],
      {
        answers: { [route]: body },
        cwd: await folderFor(source),
        env
      }
    )

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(body)
    expect(result.requests).toEqual([route])
  })

  test("project billing preview reads its project, then previews in the project's organization", async () => {
    const read = `GET /v1/projects/${projectId}`
    const route = `POST /v1/organizations/${OWNER}/billing/projects/${projectId}/preview`
    const result = await run(
      [
        'project',
        'billing',
        'preview',
        '--category',
        'messaging',
        '--fixed-charge',
        FIXED_CHARGE,
        ...flags,
        '--json'
      ],
      {
        answers: { [read]: projectBody(projectId), [route]: preview },
        cwd: await folderFor(source),
        env
      }
    )

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(preview)
    expect(result.requests).toEqual([read, route])
  })
})

describe("project billing preview's body", () => {
  const PREVIEW = ['project', 'billing', 'preview', '--project', PROJECTS.flag]
  const SHAPES =
    'Give --category and --fixed-charge (optionally --promotion-code); or --category and --plan-code (optionally --additions, --promotion-code). Or give the whole body with --input.'
  const refusal = (detail: string) => ({
    error: { code: 'ARGUMENT_VALIDATION', detail },
    exitCodes: [2],
    requests: []
  })
  const runPreview = async (args: string[], cwd?: string) => {
    const result = await run([...PREVIEW, ...args, '--json'], {
      answers: {},
      cwd: cwd ?? (await folderFor('flag')),
      env: {}
    })
    return { ...result, error: JSON.parse(result.stdout).error }
  }

  test('is one of its shapes, or it fails before any request, naming both', async () => {
    expect(
      await runPreview([
        '--category',
        'messaging',
        '--plan-code',
        'messaging_pro',
        '--fixed-charge',
        FIXED_CHARGE
      ])
    ).toMatchObject(refusal(SHAPES))
    expect(
      await runPreview([
        '--category',
        'messaging',
        '--promotion-code',
        'SAVE10'
      ])
    ).toMatchObject(refusal(SHAPES))
  })

  test('from --input is one of its shapes, or it fails before any request, naming its fields', async () => {
    const cwd = await folderFor('flag')
    const file = join(cwd, 'preview.json')
    await writeFile(
      file,
      JSON.stringify({
        category: 'messaging',
        fixedCharge: { fixedChargeCode: 'organization_sso', increment: 1 },
        planCode: 'messaging_pro'
      })
    )
    expect(await runPreview(['--input', file], cwd)).toMatchObject(
      refusal(
        'The --input body must have the fields of one of its shapes: category and fixedCharge (optionally promotionCode); or category and planCode (optionally additions, promotionCode).'
      )
    )
  })
})

describe('project billing subscription list', () => {
  test('prints a table of the subscriptions in text', async () => {
    const route = `GET /v1/projects/${PROJECTS.flag}/billing/subscriptions`
    const result = await run(
      [
        'project',
        'billing',
        'subscription',
        'list',
        '--project',
        PROJECTS.flag,
        '--no-color'
      ],
      {
        answers: {
          [route]: {
            subscriptions: [
              {
                baseAmountCents: 25_000,
                category: 'messaging',
                categoryDisplayName: 'Messaging & Voice',
                currency: 'USD',
                minimumCommitment: null,
                planCode: 'messaging_business',
                planName: 'Messaging Business',
                status: 'active',
                tierDisplayName: 'Business'
              }
            ]
          }
        },
        cwd: await folderFor('flag'),
        env: {}
      }
    )

    expect(result.exitCodes).toEqual([])
    expect(
      result.stdout.split('\n').map((line) => line.trim().split(COLUMN_GAP))
    ).toEqual([
      [
        'BASE AMOUNT CENTS',
        'CATEGORY',
        'CURRENCY',
        'PLAN CODE',
        'PLAN NAME',
        'STATUS'
      ],
      [
        '25000',
        'messaging',
        'USD',
        'messaging_business',
        'Messaging Business',
        'active'
      ],
      ['']
    ])
  })
})
