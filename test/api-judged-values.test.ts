import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, test } from 'vitest'
import type { ReadableInput } from '../src/core/input.ts'
import { runCli } from '../src/main.ts'
import { photonKey } from './key-support.ts'
import {
  collector,
  createAuthenticatedConfig,
  TEST_NOW
} from './project-test-support.ts'
import { stagingTarget } from './target-support.ts'

// Values the CLI leaves to the API: what each command sends, and what it
// prints when the API refuses it. The refusals are bodies the staging API
// returned on 2027-01-01, with their request IDs replaced.

const ORG = 'pho_org_00000000000000000000000001'
const PROJECT = 'pho_prj_00000000000000000000000001'
const BRAND = 'pho_brd_01h455vb4pex5vsknk084sn02q'
const API_KEY = photonKey('sk', '01h455vb4pex5vsknk084sn02q')
const DESTINATION = 'pho_whd_01h455vb4pex5vsknk084sn02q'
const TIMESTAMP = '2026-08-09T08:00:00.000Z'
const REQUIRED = 'Invalid input: expected string, received undefined'
const PERMISSIONS =
  'Invalid option: expected one of "calls:read"|"insights:read"|"insights:write"|"messages:read"|"models:use"|"platforms:read"|"platforms:write"|"project:read"|"project:read_billing"|"project:read_usage"|"project:write"'
const EVENT =
  'Invalid string: must match pattern /^[a-z][a-z0-9-]*(?:\\.[a-z][a-z0-9_-]*)+$/'
const HANDLE = 'handle must be an E.164 phone number or an email address'

const brandIssues: [path: string, message: string][] = [
  ['/profile/address/city', REQUIRED],
  [
    '/profile/address/postalCode',
    'Enter a five-digit US ZIP code or a Canadian postal code such as M5V 2T6.'
  ],
  [
    '/profile/address/state',
    'Enter a two-letter US state or Canadian province or territory code.'
  ],
  ['/profile/address/street', REQUIRED],
  ['/profile/displayName', REQUIRED],
  ['/profile/email', REQUIRED],
  ['/profile/firstName', REQUIRED],
  ['/profile/lastName', REQUIRED],
  ['/profile/phone', REQUIRED],
  ['/profile/supportEmail', REQUIRED],
  [
    '/profile/vertical',
    'Invalid option: expected one of "agriculture"|"communication"|"construction"|"education"|"energy"|"entertainment"|"financial"|"gambling"|"government"|"healthcare"|"hospitality"|"human_resources"|"insurance"|"legal"|"manufacturing"|"ngo"|"political"|"postal"|"professional"|"real_estate"|"retail"|"technology"|"transportation"'
  ]
]

const refusal = (issues: readonly [path: string, message: string][]) => ({
  code: 'VALIDATION_FAILED',
  detail: `json ${issues[0]?.[0]}: ${issues[0]?.[1]}${issues.length > 1 ? ` (and ${(issues.length - 1).toString()} more)` : ''}`,
  issues: issues.map(([path, message]) => ({
    code: 'invalid_value',
    location: 'json',
    message,
    path
  })),
  requestId: 'req_refused',
  status: 422,
  title: 'Request Validation Failed',
  type: 'https://photon.codes/docs/problems/validation-failed'
})

const canadianAddress = {
  city: 'Toronto',
  country: 'CA',
  postalCode: 'M5V 2T6',
  state: 'ON',
  street: '1 Front Street West'
}

const personalProfile = {
  address: canadianAddress,
  displayName: 'Ada Consulting',
  email: 'ada@example.com',
  firstName: 'Ada',
  lastName: 'Lovelace',
  phone: '+14165550123',
  supportEmail: 'support@ada.example',
  type: 'sole_proprietor',
  vertical: 'professional'
}

const { phone: _phone, ...returnedProfile } = personalProfile

const brand = (address: object = canadianAddress) => ({
  capabilities: { canResubmit: false, editableFields: [] },
  createdAt: TIMESTAMP,
  failureReasons: [],
  feedback: [],
  id: BRAND,
  profile: { ...returnedProfile, address, phoneLast4: '0123' },
  status: 'registered',
  updatedAt: TIMESTAMP
})

const campaign = {
  description:
    'Example Company sends requested account alerts to its customers by text.',
  embeddedLinks: false,
  embeddedPhoneNumbers: false,
  messageFlow:
    'Customers opt in on the Example Company account page, which explains HELP and STOP.',
  name: 'Account alerts',
  privacyPolicyUrl: 'https://example.com/privacy',
  promotionCode: 'LAUNCH',
  sampleMessages: [
    'Example Company: Your requested alert is ready. Reply STOP to opt out.',
    'Example Company: Review your requested alert. Reply STOP to opt out.'
  ],
  subscriberHelp: true,
  subscriberOptIn: true,
  subscriberOptOut: true,
  termsAndConditionsAccepted: true,
  termsAndConditionsUrl: 'https://example.com/terms',
  useCases: ['ACCOUNT_NOTIFICATION']
}

const interactiveInput = (values: string[]): ReadableInput => {
  const input = Readable.from(
    values.map((value) => `${value}\n`)
  ) as ReadableInput
  input.isRaw = false
  input.isTTY = true
  input.setRawMode = (mode) => {
    input.isRaw = mode
  }
  return input
}

interface Sent {
  body: unknown
  key: string | null
  method: string
  path: string
  query: Record<string, string>
}

const removals: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(removals.splice(0).map((remove) => remove()))
})

interface Run {
  /** What a person answers. Without answers the run is off a terminal. */
  answers?: string[]
  /** The JSON of the file that the FILE argument names. */
  file?: object
}

const FILE = 'FILE'

const fakeApi = async (
  answer: (sent: Sent) => [status: number, body: object]
) => {
  const { configDirectory, remove } = await createAuthenticatedConfig()
  removals.push(remove)
  const sent: Sent[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const text = await request.text()
    const call = {
      body: text === '' ? undefined : (JSON.parse(text) as unknown),
      key: request.headers.get('idempotency-key'),
      method: request.method,
      path: new URL(request.url).pathname,
      query: Object.fromEntries(new URL(request.url).searchParams)
    }
    sent.push(call)
    const [status, body] = answer(call)
    return Response.json(body, {
      headers: { 'x-request-id': 'req_refused' },
      status
    })
  }
  const run = async (args: string[], { answers, file }: Run = {}) => {
    const path = join(configDirectory, 'input.json')
    if (file !== undefined) {
      await writeFile(path, JSON.stringify(file))
    }
    const exitCodes: number[] = []
    const stderr = collector(answers !== undefined)
    const stdout = collector(answers !== undefined)
    await runCli(
      args.map((arg) => (arg === FILE ? path : arg)),
      {
        configDirectory,
        cwd: configDirectory,
        fetch,
        now: () => TEST_NOW,
        platform: 'linux',
        setExitCode: (code) => exitCodes.push(code),
        stderr,
        stdout,
        ...(answers === undefined ? {} : { stdin: interactiveInput(answers) })
      }
    )
    return { exitCodes, stderr: stderr.value(), stdout: stdout.value() }
  }
  return { configDirectory, run, sent }
}

const inProject = (...args: string[]): string[] => [
  'project',
  ...args,
  '--project',
  PROJECT
]
const tenDlc = (...args: string[]): string[] => [
  'org',
  '10dlc',
  ...args,
  '--org',
  ORG
]
const KEY_CREATE = inProject(
  'api-key',
  'create',
  '--name',
  'Deploy key',
  '--no-expiry',
  '--permission',
  'project:everything'
)
const WEBHOOK_CREATE = inProject(
  'webhook',
  'create',
  '--name',
  'Hook',
  '--url',
  'https://hooks.example.test/deliver',
  '--api-version',
  '2026-07-01',
  '--yes'
)
const ASSIGN = inProject(
  'platform',
  'imessage',
  'assignment',
  'create',
  '--yes'
)
const BRAND_CREATE = tenDlc('brand', 'create', '--profile-file', FILE, '--yes')
const BRAND_EDIT = tenDlc(
  'brand',
  'edit',
  BRAND,
  '--profile-file',
  FILE,
  '--yes'
)
const CAMPAIGN_CREATE = tenDlc(
  'campaign',
  'create',
  BRAND,
  '--campaign-file',
  FILE,
  '--yes'
)

describe('values the API judges', () => {
  test.each([
    {
      args: KEY_CREATE,
      body: { name: 'Deploy key', permissions: ['project:everything'] },
      name: 'an unknown permission on api-key create'
    },
    {
      args: inProject(
        'api-key',
        'edit',
        API_KEY,
        '--permission',
        'project:read_usage',
        '--permission',
        'calls:read'
      ),
      body: { permissions: ['calls:read', 'project:read_usage'] },
      name: 'the permissions earlier versions refused on api-key edit'
    },
    {
      args: [...WEBHOOK_CREATE, '--event', 'external-webhook.received'],
      body: { enabledEvents: ['external-webhook.received'] },
      name: 'a hyphenated event type on webhook create'
    },
    {
      args: inProject(
        'webhook',
        'edit',
        DESTINATION,
        '--yes',
        '--event',
        'external-webhook.received'
      ),
      body: { enabledEvents: ['external-webhook.received'] },
      name: 'a hyphenated event type on webhook edit'
    },
    {
      args: [...ASSIGN, '--handle', 'ada@example.test'],
      body: { handle: 'ada@example.test' },
      name: 'an email handle on assignment create'
    },
    {
      args: [...ASSIGN, '--handle', '+14155550123'],
      body: { handle: '+14155550123' },
      name: 'a phone handle on assignment create'
    },
    {
      args: [...ASSIGN, '--phone-number', '+14155550123'],
      body: { handle: '+14155550123' },
      name: 'the old --phone-number on assignment create'
    },
    {
      args: BRAND_CREATE,
      body: { profile: personalProfile },
      file: personalProfile,
      name: 'a Canadian address on brand create'
    },
    {
      args: BRAND_EDIT,
      body: {
        profile: { address: canadianAddress, type: 'sole_proprietor' }
      },
      file: { address: canadianAddress, type: 'sole_proprietor' },
      name: 'a Canadian address on brand edit'
    },
    {
      args: CAMPAIGN_CREATE,
      body: campaign,
      file: campaign,
      name: 'a promotion code on campaign create'
    }
  ])('sends $name', async ({ args, body, file }) => {
    const api = await fakeApi(() => [422, refusal([['/x', 'Refused.']])])

    await api.run(args, file === undefined ? {} : { file })

    expect(api.sent).toHaveLength(1)
    expect(api.sent[0]?.body).toMatchObject(body)
  })

  test('takes one of --handle and its old name --phone-number', async () => {
    const api = await fakeApi(() => [422, refusal([['/handle', HANDLE]])])

    const neither = await api.run(ASSIGN)
    expect(neither.exitCodes).toEqual([2])
    expect(neither.stderr).toContain('--handle')
    const both = await api.run([
      ...ASSIGN,
      '--phone-number',
      '+14155550123',
      '--handle',
      'ada@example.test'
    ])
    expect(both.exitCodes).toEqual([2])
    expect(api.sent).toHaveLength(0)
  })
})

const LONG = 'x'.repeat(5000)
const DATES = ['--from', '2026-08-24T01:00:00Z', '--to', '2026-08-24T02:00:00Z']
const OAUTH_CREATE = ['org', 'oauth-client', 'create', '--org', ORG]
const VOICE_CREATE = inProject('platform', 'voice', 'profile', 'create')
const SMS_PURCHASE = inProject('platform', 'sms', 'purchase', '--yes')

interface Judged {
  args: string[]
  /** What the request holds, or its query for a list. */
  body: object
  file?: object
  /** The staging API's refusal of values like these. */
  issues: [path: string, message: string][]
  name: string
}

// One or more per area whose rules the CLI used to repeat. Earlier versions
// refused every one of these values before sending them.
const judged: Judged[] = [
  {
    args: BRAND_CREATE,
    body: {
      profile: {
        address: { ...canadianAddress, county: 'Toronto' },
        entityType: 'cooperative',
        phone: '555',
        vertical: 'space',
        website: 'https://example.com/#about'
      }
    },
    file: {
      ...personalProfile,
      address: { ...canadianAddress, county: 'Toronto' },
      entityType: 'cooperative',
      phone: '555',
      vertical: 'space',
      website: 'https://example.com/#about'
    },
    issues: brandIssues,
    name: 'a brand with values and fields the CLI does not know'
  },
  {
    args: BRAND_EDIT,
    body: { profile: { address: { city: 'Oakland', state: 'CA' } } },
    file: { address: { city: ' Oakland ', state: 'ca' } },
    issues: [
      [
        '/profile/type',
        "Invalid discriminator value. Expected 'organization' | 'sole_proprietor'"
      ]
    ],
    name: 'part of an address on brand edit'
  },
  {
    args: [...CAMPAIGN_CREATE, '--idempotency-key', 'abc'],
    body: {
      description: 'Short',
      helpKeywords: ['help!'],
      useCases: ['FUTURE', 'FUTURE']
    },
    file: {
      description: ' Short ',
      helpKeywords: ['help!'],
      useCases: ['FUTURE', 'FUTURE']
    },
    issues: [
      ['/description', 'Too small: expected string to have >=40 characters'],
      ['/useCases', 'Use cases must be distinct']
    ],
    name: 'a short campaign, and a short idempotency key'
  },
  {
    args: tenDlc('brand', 'otp', 'verify', BRAND, '--code', '12-4', '--yes'),
    body: { otpPin: '12-4' },
    issues: [
      ['/otpPin', 'Invalid string: must match pattern /^[A-Za-z0-9]+$/']
    ],
    name: 'a one-time code with a hyphen'
  },
  {
    args: [
      'org',
      'member',
      'invite',
      '--org',
      ORG,
      '--email',
      'ada',
      '--role',
      'owner',
      '--yes'
    ],
    body: { email: 'ada', role: 'owner' },
    issues: [
      ['/email', 'Invalid email address'],
      ['/role', 'Invalid option: expected one of "member"|"viewer"']
    ],
    name: 'an unknown role on member invite'
  },
  {
    args: [
      ...OAUTH_CREATE,
      '--name',
      LONG,
      '--redirect-uri',
      'http://example.com/#a',
      '--redirect-uri',
      'http://example.com/#a',
      '--scope',
      'a b'
    ],
    body: {
      name: LONG,
      redirectUris: ['http://example.com/#a', 'http://example.com/#a'],
      scopes: ['a b']
    },
    issues: [['/name', 'Too big: expected string to have <=100 characters']],
    name: 'a long OAuth client name, and repeated redirect URIs'
  },
  {
    args: [
      'project',
      'create',
      '--org',
      ORG,
      '--name',
      LONG,
      '--slug',
      'A_',
      '--no-wait'
    ],
    body: { name: LONG, slug: 'A_' },
    issues: [
      ['/name', 'Too big: expected string to have <=256 characters'],
      ['/slug', 'Too small: expected string to have >=3 characters'],
      [
        '/slug',
        'must be lowercase letters, digits, and single hyphens, not at the edges'
      ]
    ],
    name: 'a project name and slug'
  },
  {
    args: inProject('edit', '--name', '\u{1F469}\u200D\u{1F4BB} Lab'),
    body: { name: '\u{1F469}\u200D\u{1F4BB} Lab' },
    issues: [['/name', 'Refused.']],
    name: 'an emoji joined from two in a project name'
  },
  {
    args: inProject(
      'api-key',
      'create',
      '--name',
      LONG,
      '--expires-at',
      '2020-01-01T00:00:00Z',
      '--permission',
      'project:read',
      '--permission',
      'project:read'
    ),
    body: {
      expiresAt: '2020-01-01T00:00:00.000Z',
      name: LONG,
      permissions: ['project:read', 'project:read']
    },
    issues: [['/name', 'Too big: expected string to have <=128 characters']],
    name: 'a repeated permission on api-key create'
  },
  {
    args: inProject(
      'api-key',
      'edit',
      API_KEY,
      '--permission',
      'project:read',
      '--permission',
      'project:read'
    ),
    body: { permissions: ['project:read', 'project:read'] },
    issues: [['/permissions', 'Refused.']],
    name: 'a repeated permission on api-key edit'
  },
  {
    args: [
      'account',
      'service-key',
      'create',
      '--name',
      LONG,
      '--expires-at',
      '2099-01-01T00:00:00Z'
    ],
    body: { expiresAt: '2099-01-01T00:00:00.000Z', name: LONG },
    issues: [['/name', 'Too big: expected string to have <=128 characters']],
    name: 'a service key that lasts longer than ten years'
  },
  {
    args: ['account', 'edit', '--first-name', LONG],
    body: { firstName: LONG },
    issues: [
      ['/firstName', 'Too big: expected string to have <=100 characters']
    ],
    name: 'a long first name on account edit'
  },
  {
    args: [
      ...WEBHOOK_CREATE.map((arg) =>
        arg.startsWith('https:') ? 'http://example.com/#x' : arg
      ),
      '--status',
      'paused',
      '--event',
      'message.received',
      '--event',
      'message.received'
    ],
    body: {
      enabledEvents: ['message.received', 'message.received'],
      status: 'paused',
      url: 'http://example.com/#x'
    },
    issues: [
      ['/enabledEvents', 'enabledEvents must not contain duplicates'],
      ['/status', 'Invalid option: expected one of "enabled"|"disabled"'],
      ['/url', 'must be an HTTPS URL without credentials or a fragment']
    ],
    name: 'a webhook URL, status and repeated event'
  },
  {
    args: inProject(
      'webhook',
      'rotate-secret',
      DESTINATION,
      '--yes',
      '--overlap-seconds',
      '604801'
    ),
    body: { overlapSeconds: 604_801 },
    issues: [['/overlapSeconds', 'Too big: expected number to be <=604800']],
    name: 'a long overlap on webhook rotate-secret'
  },
  {
    args: inProject(
      'platform',
      'email',
      'connect',
      'https://example.com/x',
      '--yes'
    ),
    body: { domain: 'https://example.com/x' },
    issues: [
      [
        '/domain',
        'provide a DNS domain without a scheme, path, port, or wildcard'
      ]
    ],
    name: 'an email domain with a scheme and a path'
  },
  {
    args: [...SMS_PURCHASE, '--area-code', '12', '--country', 'CA'],
    body: { areaCode: '12', countryCode: 'CA' },
    issues: [
      ['/areaCode', 'Invalid string: must match pattern /^[2-9][0-9]{2}$/'],
      ['/countryCode', 'Invalid input: expected "US"']
    ],
    name: 'an area code and a country on sms purchase'
  },
  {
    args: [...ASSIGN, '--handle', 'ada', '--email', 'ada', '--last-name', LONG],
    body: { email: 'ada', handle: 'ada', lastName: LONG },
    issues: [
      ['/email', 'Invalid email address'],
      ['/handle', HANDLE],
      ['/lastName', 'Too big: expected string to have <=100 characters']
    ],
    name: 'the name and email of an assignment'
  },
  {
    args: [...VOICE_CREATE, '--name', LONG, '--media-encryption', 'zrtp'],
    body: { mediaEncryption: 'zrtp', name: LONG },
    issues: [
      ['/mediaEncryption', 'Invalid option: expected one of "auto"|"srtp"']
    ],
    name: 'a voice profile name and media encryption'
  },
  {
    args: inProject(
      'telemetry',
      'log',
      'list',
      ...DATES,
      '--severity-text',
      LONG,
      '--minimum-severity-number',
      '25'
    ),
    body: { minimumSeverityNumber: '25', severityText: LONG },
    issues: [
      ['/severityText', 'Too big: expected string to have <=64 characters'],
      ['/minimumSeverityNumber', 'Too big: expected number to be <=24']
    ],
    name: 'log filters'
  },
  {
    args: inProject(
      'telemetry',
      'trace',
      'list',
      ...DATES,
      '--type',
      'future',
      '--status',
      'Late',
      '--http-status-code',
      '600',
      '--http-method',
      'm-search'
    ),
    body: {
      httpMethod: 'M-SEARCH',
      httpStatusCode: '600',
      status: 'Late',
      type: 'future'
    },
    issues: [
      ['/httpMethod', 'Invalid string: must match pattern /^[A-Z]{1,32}$/u'],
      ['/httpStatusCode', 'Too big: expected number to be <=599']
    ],
    name: 'trace filters'
  }
]

describe('values earlier versions refused', () => {
  test.each(judged)(
    'sends $name, and prints why the API refused',
    async ({ args, body, file, issues }) => {
      const api = await fakeApi(() => [422, refusal(issues)])
      const input = file === undefined ? {} : { file }

      const text = await api.run(args, input)

      expect(text.exitCodes, text.stderr).toEqual([1])
      expect(api.sent).toHaveLength(1)
      expect(api.sent[0]?.body ?? api.sent[0]?.query).toMatchObject(body)
      for (const [path, message] of issues) {
        expect(text.stderr).toContain(path)
        expect(text.stderr).toContain(message)
      }
      const json = await api.run([...args, '--json'], input)
      const { error } = JSON.parse(json.stdout) as {
        error: { code: string; issues: object[] }
      }
      expect(error.code).toBe('VALIDATION_FAILED')
      expect(error.issues).toHaveLength(issues.length)
    }
  )

  // Brands, OAuth clients, voice profiles, one-time codes and lists leave no record to replay.
  const recorded = judged.filter(
    ({ args }) =>
      !['list', 'verify', 'oauth-client', 'voice', '--profile-file'].some(
        (arg) => args.includes(arg)
      )
  )

  test.each(recorded)(
    'sends $name again, unchanged, for the same key and for a replay',
    async ({ args, file }) => {
      const api = await fakeApi(() => [
        503,
        { code: 'UNAVAILABLE', status: 503, title: 'Unavailable' }
      ])
      const input = file === undefined ? {} : { file }
      await api.run([...args, '--idempotency-key', 'judged-key'], input)
      const [first] = api.sent
      expect(first).toBeDefined()

      api.sent.length = 0
      await api.run([...args, '--idempotency-key', 'judged-key'], input)
      expect(api.sent[0]).toEqual(first)

      const listed = await api.run(['operation', 'list', '--json'])
      const { operations } = JSON.parse(listed.stdout) as {
        operations: { operationId: string }[]
      }
      api.sent.length = 0
      const replay = await api.run([
        'operation',
        'replay',
        operations[0]?.operationId ?? '',
        '--yes'
      ])
      expect(api.sent[0], replay.stderr).toEqual(first)
    }
  )

  test('keeps the reason out of an error that repeats a one-time code', async () => {
    const api = await fakeApi(() => [
      422,
      refusal([['/otpPin', 'Zq7w9 is not the code']])
    ])

    const result = await api.run([
      ...tenDlc('brand', 'otp', 'verify', BRAND, '--code', 'zq7w9', '--yes')
    ])

    expect(result.exitCodes).toEqual([1])
    expect(`${result.stdout}${result.stderr}`.toLowerCase()).not.toContain(
      'zq7w9'
    )
  })
})

describe('why the API refused', () => {
  test.each([
    { args: KEY_CREATE, issues: [['/permissions/0', PERMISSIONS]] },
    {
      args: inProject(
        'api-key',
        'edit',
        API_KEY,
        '--permission',
        'project:everything'
      ),
      issues: [['/permissions/0', PERMISSIONS]]
    },
    {
      args: [...WEBHOOK_CREATE, '--event', 'NotAnEvent'],
      issues: [['/enabledEvents/0', EVENT]]
    },
    {
      args: inProject(
        'webhook',
        'edit',
        DESTINATION,
        '--yes',
        '--event',
        'NotAnEvent'
      ),
      issues: [['/enabledEvents/0', EVENT]]
    },
    {
      args: inProject('webhook', 'rotate-secret', DESTINATION, '--yes'),
      issues: [['/previousSecretExpiresIn', 'Refused.']]
    },
    { args: [...ASSIGN, '--handle', 'ada'], issues: [['/handle', HANDLE]] },
    { args: BRAND_CREATE, file: personalProfile, issues: brandIssues },
    { args: BRAND_EDIT, file: personalProfile, issues: brandIssues },
    {
      args: CAMPAIGN_CREATE,
      file: campaign,
      issues: [['/promotionCode', 'Refused.']]
    }
  ] as {
    args: string[]
    file?: object
    issues: [path: string, message: string][]
  }[])(
    'prints every field and reason: $args',
    async ({ args, file, issues }) => {
      const api = await fakeApi(() => [422, refusal(issues)])
      const input = file === undefined ? {} : { file }

      const text = await api.run(args, input)
      expect(text.exitCodes).toEqual([1])
      const json = await api.run([...args, '--json'], input)
      const { error } = JSON.parse(json.stdout) as {
        error: { code: string; issues: object[] }
      }
      expect(error.code).toBe('VALIDATION_FAILED')
      expect(error.issues).toHaveLength(issues.length)
      for (const [path, message] of issues) {
        expect(text.stderr).toContain(path)
        expect(text.stderr).toContain(message)
      }
    }
  )

  test('keeps the secret of an answer the CLI could not read out of the error, --debug and the journal', async () => {
    const secret = photonKey('sk', '01h455vb4pex5vsknk084sn02q_planted')
    const api = await fakeApi(() => [201, { secret, unexpected: true }])

    const result = await api.run([...KEY_CREATE, '--debug'])

    expect(result.exitCodes).toEqual([1])
    expect(`${result.stdout}${result.stderr}`).not.toContain('planted')
    const root = join(api.configDirectory, 'operations')
    const files = await readdir(root, { recursive: true })
    const records = files.filter((name) => name.endsWith('.json'))
    expect(records).toHaveLength(1)
    expect(await readFile(join(root, records[0] ?? ''), 'utf8')).not.toContain(
      'planted'
    )
  })
})

describe('the country of a 10DLC brand', () => {
  const view = tenDlc('brand', 'view', BRAND)

  test('brand view shows the country Photon returns', async () => {
    const api = await fakeApi(() => [200, brand()])

    expect((await api.run(view)).stdout).toContain(
      '1 Front Street West, Toronto, ON M5V 2T6, CA'
    )
    expect(
      JSON.parse((await api.run([...view, '--json'])).stdout)
    ).toMatchObject({ brand: { profile: { address: canadianAddress } } })
  })

  const { country: _country, ...withoutCountry } = {
    ...canadianAddress,
    postalCode: '94105',
    state: 'CA'
  }

  // The staging SDK's contract requires the country, so only the production
  // one reads an address without it.
  test('brand view reads a brand without a country as a US one', async ({
    skip
  }) => {
    skip(stagingTarget)
    const api = await fakeApi(() => [200, brand(withoutCountry)])

    expect((await api.run(view)).stdout).toContain('CA 94105, US')
  })

  const create = tenDlc('brand', 'create')
  const contact = [
    'yes',
    'sole_proprietor',
    'Ada Consulting',
    'Ada',
    'Lovelace',
    'ada@example.com',
    'support@ada.example',
    '+14165550123',
    'professional'
  ]

  test('brand create asks for the country, and for the province of a Canadian address', async () => {
    const api = await fakeApi(() => [202, brand()])

    const result = await api.run(create, {
      answers: [
        ...contact,
        'ca',
        '1 Front Street West',
        'Toronto',
        'on',
        'M5V 2T6'
      ]
    })

    expect(result.exitCodes, result.stderr).toEqual([])
    expect(result.stderr).toContain('Country (US or CA) [US]')
    expect(result.stderr).toContain('Province or territory')
    expect(api.sent.at(-1)?.body).toEqual({ profile: personalProfile })
  })

  test('brand create sends no country when Enter keeps the US default', async () => {
    const api = await fakeApi(() => [202, brand()])

    const result = await api.run(create, {
      answers: [...contact, '', '1 Market St', 'San Francisco', 'CA', '94105']
    })

    expect(result.exitCodes, result.stderr).toEqual([])
    expect(result.stderr).toContain('ZIP code (5 digits)')
    expect(api.sent.at(-1)?.body).toMatchObject({
      profile: {
        address: {
          city: 'San Francisco',
          postalCode: '94105',
          state: 'CA',
          street: '1 Market St'
        }
      }
    })
    expect(JSON.stringify(api.sent.at(-1)?.body)).not.toContain('country')
  })

  const edit = tenDlc('brand', 'edit', BRAND)
  const unchanged = ['yes', '', '', '', '', '', '', '']

  test('brand edit asks for the region and postal code of a new country', async () => {
    const usAddress = { ...withoutCountry, country: 'US' }
    const api = await fakeApi(() => [200, brand(usAddress)])

    const result = await api.run(edit, {
      answers: [
        ...unchanged,
        'CA',
        '1 Front Street West',
        'Toronto',
        'ON',
        'M5V 2T6'
      ]
    })

    expect(result.exitCodes, result.stderr).toEqual([])
    expect(result.stderr).toContain('Country (US or CA) [current: US')
    expect(api.sent.at(-1)).toMatchObject({
      body: {
        profile: { address: canadianAddress, type: 'sole_proprietor' }
      },
      method: 'PATCH'
    })
  })

  test('brand edit keeps the country it was not told to change', async () => {
    const api = await fakeApi(() => [200, brand()])

    const result = await api.run(edit, {
      answers: [...unchanged, '', '2 Front Street West', '', '', '']
    })

    expect(result.exitCodes, result.stderr).toEqual([])
    expect(result.stderr).toContain('Postal code (such as M5V 2T6) [current')
    const { country: _kept, ...address } = canadianAddress
    expect(api.sent.at(-1)?.body).toEqual({
      profile: {
        address: { ...address, street: '2 Front Street West' },
        type: 'sole_proprietor'
      }
    })
  })
})
