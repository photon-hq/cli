import { crc32, deflateSync } from 'node:zlib'
import {
  API_TOKEN_VARIABLE,
  type Output,
  type Scenario,
  type ScenarioContext
} from './runner.ts'

// Every step names the test organization (the runner adds --org) and the
// run's own project, so nothing relies on a default or a remembered one. Every
// name starts with the run's prefix, so the last scenarios can show that
// nothing the run made is left.

const REDIRECT_URI = 'https://example.com/photon-cli-test/callback'
const WEBHOOK_URL = 'https://example.com/photon-cli-test/webhook'
const SIP_URI = 'sip:photon-cli-test@example.com'
const EDITED_SIP_URI = 'sip:photon-cli-test-edited@example.com'
const EMAIL_DOMAIN = 'photon-cli-test.example.com'
const BILLING_CATEGORY = 'messaging'
const PAID_PLAN = 'messaging_pro'
const ORGANIZATION_FIXED_CHARGE = 'organization_sso'
const BILLING_ATTEMPTS = 12
const BILLING_WAIT_MS = 10_000
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const MILLISECONDS_PATTERN = /\.\d{3}Z$/u

type JsonRecord = Record<string, unknown>

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// A command's parsed JSON. An Output is not one: its fields are the runner's,
// so read output.json or use context.value.
type Json<T> = T & (T extends Output ? never : unknown)

const fieldOf = <T>(json: Json<T>, key: string): unknown =>
  isRecord(json) ? json[key] : undefined

const recordAt = <T>(json: Json<T>, key: string): JsonRecord => {
  const value = fieldOf(json, key)
  return isRecord(value) ? value : {}
}

const listAt = <T>(json: Json<T>, key: string): JsonRecord[] => {
  const list = fieldOf(json, key)
  return Array.isArray(list) ? list.filter(isRecord) : []
}

// org sso edit's flag for the JIT setting org sso view printed.
const jitFlag = (context: ScenarioContext, sso: Output): string =>
  context.select(sso, 'ssoJitEnabled', (json) => {
    const enabled = fieldOf(json, 'ssoJitEnabled')
    return typeof enabled === 'boolean' ? String(enabled) : undefined
  }) === 'true'
    ? '--jit'
    : '--no-jit'

const lists =
  (key: string, field: string, value: string) =>
  (json: unknown): boolean =>
    listAt(json, key).some((entry) => entry[field] === value)

const namesNone =
  (key: string, prefix: string) =>
  (json: unknown): boolean =>
    !listAt(json, key).some(
      ({ name }) => typeof name === 'string' && name.startsWith(prefix)
    )

const inOneDay = (): string =>
  new Date(Date.now() + DAY_MS).toISOString().replace(MILLISECONDS_PATTERN, 'Z')

const pngChunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

// A 256-pixel square of one colour: an avatar upload needs a real image.
const avatarPng = (): Buffer => {
  const size = 256
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: size }, () => [47, 111, 235]).flat())
  ])
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk(
      'IDAT',
      deflateSync(Buffer.concat(Array.from({ length: size }, () => row)))
    ),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

const hasActiveMessaging = (json: unknown): boolean =>
  listAt(recordAt(json, 'billing'), 'subscriptions').some(
    ({ category, standing }) =>
      category === BILLING_CATEGORY && standing === 'active'
  )

// A new project's billing is set up after the project is created. A purchase
// before then is refused for that reason, not the one the test expects.
const waitForBilling = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each attempt waits for the one before it.
    const overview = await context.photon(
      inProject('project', 'billing', 'overview')
    )
    if (context.dryRun || hasActiveMessaging(overview.json)) {
      return
    }
    if (attempt === BILLING_ATTEMPTS) {
      context.check(
        overview,
        `the project has an active ${BILLING_CATEGORY} subscription`,
        hasActiveMessaging
      )
    }
    await context.sleep(BILLING_WAIT_MS)
  }
}

const signIn: Scenario = {
  name: 'sign in',
  passes: ['first', 'second'],
  required: true,
  async run(context) {
    const login = await context.photon(
      ['login', '--service-key', '--insecure-storage'],
      { stdin: `${context.serviceKey}\n` }
    )
    context.check(
      login,
      'signed in with an account service key',
      (json) => fieldOf(json, 'credentialKind') === 'account_service_key'
    )
    const whoami = await context.photon(['whoami'])
    context.check(
      whoami,
      'whoami names the account',
      (json) => typeof fieldOf(json, 'accountId') === 'string'
    )
    const status = await context.photon(['auth', 'status'])
    context.check(
      status,
      'the session is authenticated',
      (json) => fieldOf(json, 'state') === 'authenticated'
    )
  }
}

// The sign-in agents and CI use: the account service key in the API token
// variable, with no photon login and nothing stored.
const environmentSignIn: Scenario = {
  name: 'environment key',
  passes: ['environment'],
  required: true,
  async run(context) {
    const status = await context.photon(['auth', 'status'])
    context.check(
      status,
      `auth status checked the account service key in ${API_TOKEN_VARIABLE}`,
      (json) =>
        fieldOf(json, 'source') === 'environment' &&
        fieldOf(json, 'variable') === API_TOKEN_VARIABLE &&
        fieldOf(json, 'credentialKind') === 'account_service_key' &&
        fieldOf(json, 'state') === 'authenticated'
    )
    const whoami = await context.photon(['whoami'])
    context.check(
      whoami,
      'whoami names the account',
      (json) => typeof fieldOf(json, 'accountId') === 'string'
    )
  }
}

// A command that changes something, signed in only through the variable. Its
// operation journal is kept in memory for the one command, so nothing is left
// on disk for a later run.
const environmentProject: Scenario = {
  name: 'project, signed in through the environment',
  passes: ['environment'],
  async run(context) {
    const name = context.name('project')
    const created = await context.photon([
      'project',
      'create',
      '--name',
      name,
      '--slug',
      name
    ])
    const projectId = context.value(created, 'projectId')
    context.defer(['project', 'delete', projectId, '--yes'])
    context.check(
      created,
      'project create waits until the billing is set up',
      (json) =>
        !['pending', 'retry_required'].includes(
          String(fieldOf(json, 'billingInitialization'))
        )
    )
    const viewed = await context.photon([
      'project',
      'view',
      '--project',
      projectId
    ])
    context.check(
      viewed,
      'project view reads the new project',
      (json) => fieldOf(json, 'projectId') === projectId
    )
  }
}

const localState: Scenario = {
  name: 'local state',
  passes: ['first'],
  async run(context) {
    const organizations = await context.photon(['org', 'list'])
    context.check(
      organizations,
      'the test organization is listed',
      lists('organizations', 'organizationId', context.organizationId)
    )
    await context.photon(['org', 'use', context.organizationId], {
      org: false
    })
    const shown = await context.photon(['org', 'show'], { org: false })
    context.check(
      shown,
      'org show reads the organization org use stored',
      (json) =>
        recordAt(json, 'organization').organizationId ===
          context.organizationId && fieldOf(json, 'source') === 'stored'
    )
    const cleared = await context.photon(['org', 'clear'], { org: false })
    context.check(
      cleared,
      'org clear removed the stored organization',
      (json) => fieldOf(json, 'cleared') === true
    )
    const completion = await context.photon(['completion', 'zsh'], {
      json: false,
      org: false
    })
    context.check(
      completion,
      'the zsh script calls back into complete',
      (text) => typeof text === 'string' && text.includes(' complete -- ')
    )
    const telemetry = await context.photon(['telemetry', 'status'], {
      org: false
    })
    context.check(
      telemetry,
      'telemetry status names the setting that decided it',
      (json) => typeof fieldOf(json, 'decidedBy') === 'string'
    )
    const telemetryOff = await context.photon(['telemetry', 'disable'], {
      org: false
    })
    context.check(
      telemetryOff,
      'telemetry disable turns usage data off',
      (json) => fieldOf(json, 'state') === 'off'
    )
    const telemetryOn = await context.photon(['telemetry', 'enable'], {
      org: false
    })
    context.check(
      telemetryOn,
      'telemetry enable leaves only DO_NOT_TRACK deciding',
      (json) => fieldOf(json, 'decidedBy') === 'DO_NOT_TRACK'
    )
    const update = await context.photon(['update', '--check'], { org: false })
    context.check(
      update,
      'update --check names the newest published version',
      (json) => typeof fieldOf(json, 'latestVersion') === 'string'
    )
  }
}

const account: Scenario = {
  name: 'account',
  passes: ['first', 'second'],
  async run(context) {
    const view = await context.photon(['account', 'view'])
    // The test signs in as a person's own account, so the edit writes the
    // name the account already has.
    const firstName = context.value(view, 'firstName')
    const edited = await context.photon([
      'account',
      'edit',
      '--first-name',
      firstName
    ])
    context.check(
      edited,
      'the first name is unchanged',
      (json) => fieldOf(json, 'firstName') === firstName
    )
    await context.part(
      'reads',
      async () => {
        await context.photon(['account', 'oauth', 'connection', 'list'])
        await context.photon(['account', 'oauth', 'scope', 'list'])
      },
      { passes: ['first'] }
    )
  }
}

const serviceKeys: Scenario = {
  name: 'Account service keys',
  passes: ['first', 'second'],
  async run(context) {
    const created = await context.photon([
      'account',
      'service-key',
      'create',
      '--name',
      context.name('service-key'),
      '--expires-at',
      inOneDay()
    ])
    const serviceKeyId = context.value(created, 'serviceKey.serviceKeyId')
    context.defer(['account', 'service-key', 'revoke', serviceKeyId, '--yes'])
    const listed = await context.photon(['account', 'service-key', 'list'])
    context.check(
      listed,
      'the new key is listed',
      lists('serviceKeys', 'serviceKeyId', serviceKeyId)
    )
  }
}

const organization: Scenario = {
  name: 'organization',
  passes: ['first'],
  async run(context) {
    const shown = await context.photon(['org', 'show'])
    context.check(
      shown,
      'org show reads the organization --org names',
      (json) =>
        recordAt(json, 'organization').organizationId === context.organizationId
    )
    await context.photon(['org', 'member', 'list'])
    await context.photon(['org', 'invitation', 'list'])
    await context.photon(['org', 'billing', 'payment-method', 'status'])
    for (const argv of [
      ['account', 'view'],
      ['subscription', 'view'],
      ['credit', 'view'],
      ['credit', 'activity', 'list'],
      ['invoice', 'list'],
      ['payment-action', 'list']
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: the test runs one command at a time.
      await context.photon(['org', 'billing', ...argv])
    }
    // The contact write sends what the organization already has. It takes no
    // version, so it can't be refused for a newer one.
    const contact = await context.photon(['org', 'billing', 'contact', 'view'])
    await context.photon([
      'org',
      'billing',
      'contact',
      'set',
      '--recipients',
      context.select(contact, 'recipients', (json) =>
        JSON.stringify(fieldOf(json, 'recipients'))
      )
    ])
    await context.photon(['org', 'billing', 'details', 'view'])
    await context.photon(['org', 'connection', 'view'])
    // A retry reconciles what Photon already holds, and changes nothing.
    await context.photon(['org', 'connection', 'sync'])
    await context.photon(['org', 'sso', 'subscription'])
    // The edits write the values the organization and its SSO policy already
    // have, at the versions just read, as account edit does.
    await context.writeAtReadVersion(
      async () => await context.photon(['org', 'sso', 'view']),
      (sso) => [
        'org',
        'sso',
        'edit',
        '--expected-version',
        context.value(sso, 'version'),
        jitFlag(context, sso)
      ],
      'ORGANIZATION_SSO_CONFLICT'
    )
    await context.writeAtReadVersion(
      async () => await context.photon(['org', 'show']),
      (current) => [
        'org',
        'edit',
        '--expected-version',
        context.value(current, 'organization.version'),
        '--name',
        context.value(current, 'organization.name')
      ],
      'ORGANIZATION_VERSION_CONFLICT'
    )
    await context.photon(['org', 'service-identity', 'list'])
    await context.photon(['org', 'service-identity', 'permission', 'list'])
    // A new organization has no 10DLC brands or campaigns, and the use-case
    // catalog is built into the service. Every organization has campaign
    // fees.
    await context.photon(['org', '10dlc', 'brand', 'list'])
    await context.photon(['org', '10dlc', 'campaign', 'list'])
    await context.photon(['org', '10dlc', 'campaign', 'use-case', 'list'])
    await context.photon(['org', '10dlc', 'campaign', 'fees', 'view'])
    // A preview prices a change without making it.
    await context.photon([
      'org',
      'billing',
      'preview',
      '--fixed-charge',
      JSON.stringify({
        fixedChargeCode: ORGANIZATION_FIXED_CHARGE,
        increment: 1
      })
    ])
    const raw = await context.photon([
      'api',
      `/v1/organizations/${context.organizationId}`
    ])
    context.check(
      raw,
      'api prints the organization its path names, as the API returns it',
      (json) => fieldOf(json, 'organizationId') === context.organizationId
    )
  }
}

const oauthClients: Scenario = {
  name: 'OAuth clients',
  passes: ['first', 'second'],
  async run(context) {
    const created = await context.photon([
      'org',
      'oauth-client',
      'create',
      '--name',
      context.name('oauth-client'),
      '--redirect-uri',
      REDIRECT_URI
    ])
    const clientId = context.value(created, 'id')
    context.defer(['org', 'oauth-client', 'delete', clientId, '--yes'])
    const listed = await context.photon(['org', 'oauth-client', 'list'])
    context.check(
      listed,
      'the new client is listed',
      lists('oauthClients', 'id', clientId)
    )
    await context.photon(['org', 'oauth-client', 'view', clientId])
    const renamed = context.name('oauth-client-renamed')
    const updated = await context.photon([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--name',
      renamed
    ])
    context.check(
      updated,
      'the client has its new name',
      (json) => fieldOf(json, 'name') === renamed
    )
    await context.part('secret', async () => {
      await context.photon([
        'org',
        'oauth-client',
        'secret',
        'rotate',
        clientId,
        '--yes'
      ])
    })
  }
}

const projectReads = async (
  context: ScenarioContext,
  name: string,
  projectId: string,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const viewed = await context.photon(inProject('project', 'view'))
  const slug = context.value(viewed, 'slug')
  const checked = await context.photon([
    'project',
    'check-slug',
    '--slug',
    slug
  ])
  context.check(
    checked,
    "the new project's slug is taken",
    (json) =>
      fieldOf(json, 'available') === false &&
      fieldOf(json, 'reason') === 'taken'
  )
  const closure = await context.photon([
    'project',
    'closure',
    'view',
    '--project-id',
    projectId
  ])
  context.check(
    closure,
    'a live project is not ready to close',
    (json) =>
      fieldOf(json, 'projectId') === projectId &&
      fieldOf(json, 'ready') === false
  )
  const listed = await context.photon(['project', 'list', '--search', name])
  context.check(
    listed,
    'the new project is listed',
    lists('projects', 'projectId', projectId)
  )
  const counted = await context.photon(['project', 'count', '--search', name])
  context.check(
    counted,
    'the count includes the new project',
    (json) => Number(fieldOf(json, 'count')) >= 1
  )
  await context.photon(['link', '--project', projectId])
  const current = await context.photon(['project', 'current'])
  context.check(
    current,
    'project current reads the project link saved for the folder',
    (json) =>
      recordAt(json, 'project').projectId === projectId &&
      fieldOf(json, 'source') === 'folder'
  )
  const cleared = await context.photon(['unlink'])
  context.check(
    cleared,
    'unlink removed the saved project',
    (json) => fieldOf(json, 'cleared') === true
  )
}

const agentProfile = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  await context.photon(inProject('project', 'agent-profile', 'view'))
  const edited = await context.photon(
    inProject(
      'project',
      'agent-profile',
      'edit',
      '--first-name',
      'Photon',
      '--last-name',
      'Test',
      '--yes'
    )
  )
  context.check(
    edited,
    'the agent has its new name',
    (json) => fieldOf(json, 'firstName') === 'Photon'
  )
  const avatar = await context.file('avatar.png', avatarPng())
  const uploaded = await context.photon(
    inProject('project', 'agent-profile', 'avatar', 'upload', avatar, '--yes')
  )
  context.defer(
    inProject('project', 'agent-profile', 'avatar', 'reset', '--yes')
  )
  context.check(
    uploaded,
    'the agent has an avatar',
    (json) => typeof fieldOf(json, 'avatarUrl') === 'string'
  )
}

const attachments = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const attachment = (...argv: string[]) =>
    inProject('project', 'attachment', ...argv)
  const bytes = new TextEncoder().encode(`${context.name('attachment')}\n`)
  const file = await context.file('attachment.txt', bytes)
  const uploaded = await context.photon(attachment('upload', file))
  context.check(
    uploaded,
    'the attachment has the size of the file',
    (json) => fieldOf(json, 'sizeBytes') === bytes.length
  )
  const attachmentId = context.value(uploaded, 'id')
  const listed = await context.photon(attachment('list'))
  context.check(
    listed,
    'the new attachment is listed',
    lists('items', 'id', attachmentId)
  )
  await context.photon(attachment('view', attachmentId))
  const downloaded = await context.photon(
    attachment('download', attachmentId, '--output', `${file}.download`)
  )
  context.check(
    downloaded,
    'the download has the bytes uploaded',
    (json) => fieldOf(json, 'bytes') === bytes.length
  )
}

const apiKeys = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const created = await context.photon(
    inProject(
      'project',
      'api-key',
      'create',
      '--name',
      context.name('api-key'),
      '--permission',
      'project:read',
      '--expires-at',
      inOneDay()
    )
  )
  const apiKeyId = context.value(created, 'apiKeyId')
  context.defer(inProject('project', 'api-key', 'revoke', apiKeyId, '--yes'))
  const listed = await context.photon(inProject('project', 'api-key', 'list'))
  context.check(
    listed,
    'the new API key is listed',
    lists('apiKeys', 'apiKeyId', apiKeyId)
  )
  const edited = await context.photon(
    inProject(
      'project',
      'api-key',
      'edit',
      apiKeyId,
      '--permission',
      'project:read',
      '--permission',
      'insights:read'
    )
  )
  context.check(edited, 'the API key has its new permissions', (json) => {
    const permissions = fieldOf(json, 'permissions')
    return Array.isArray(permissions) && permissions.includes('insights:read')
  })
  const viewed = await context.photon(
    inProject('project', 'api-key', 'view', apiKeyId)
  )
  context.check(
    viewed,
    'the API key is shown live',
    (json) =>
      fieldOf(json, 'apiKeyId') === apiKeyId &&
      fieldOf(json, 'revokedAt') === null
  )
}

const webhooks = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const webhook = (...argv: string[]) =>
    inProject('project', 'webhook', ...argv)
  const versions = await context.photon(webhook('api-version', 'list'))
  const apiVersion = context.select(
    versions,
    'a selectable API version',
    (json) =>
      listAt(json, 'apiVersions').find(({ selectable }) => selectable === true)
        ?.apiVersion
  )
  const catalog = await context.photon(
    webhook('event-type', 'list', '--api-version', apiVersion)
  )
  const eventType = context.select(
    catalog,
    'an event type',
    (json) => listAt(json, 'events')[0]?.type
  )
  await context.photon(
    webhook(
      'event-type',
      'schema',
      '--event-type',
      eventType,
      '--api-version',
      apiVersion
    )
  )
  // The public event type catalog needs no sign-in and no project.
  const eventTypes = await context.photon([
    'event-type',
    'list',
    '--api-version',
    apiVersion
  ])
  const publicEventType = context.select(
    eventTypes,
    'a public event type',
    (json) => listAt(json, 'eventTypes')[0]?.type
  )
  await context.photon([
    'event-type',
    'schema',
    '--event-type',
    publicEventType,
    '--api-version',
    apiVersion
  ])
  const egress = await context.photon(webhook('egress-address', 'list'))
  context.check(
    egress,
    'webhooks are sent from at least one address',
    (json) => {
      const addresses = fieldOf(json, 'ipAddresses')
      return Array.isArray(addresses) && addresses.length > 0
    }
  )
  const created = await context.photon(
    webhook(
      'create',
      '--name',
      context.name('webhook'),
      '--url',
      WEBHOOK_URL,
      '--api-version',
      apiVersion,
      '--all-events',
      '--status',
      'disabled',
      '--yes'
    )
  )
  const destinationId = context.value(created, 'id')
  context.defer(webhook('delete', destinationId, '--yes'))
  await context.photon(webhook('view', destinationId))
  // Photon refuses to ping the disabled destination, and the refusal's next
  // steps enable it and then ping it again.
  const projectId = context.value(created, 'projectId')
  const refusal = await context.refused(webhook('ping', destinationId, '--yes'))
  context.check(
    refusal,
    'the refused ping says to enable the destination, then ping it again',
    (json) => {
      const runs = listAt(json, 'next').map(({ run }) => String(run))
      const enable = runs.findIndex((run) =>
        run.endsWith(
          ` project webhook edit ${destinationId} --status enabled --project ${projectId}`
        )
      )
      const ping = runs.findIndex((run) =>
        run.endsWith(
          ` project webhook ping ${destinationId} --project ${projectId}`
        )
      )
      return enable !== -1 && enable < ping
    }
  )
  const listed = await context.photon(webhook('list'))
  context.check(
    listed,
    'the new destination is listed',
    lists('destinations', 'id', destinationId)
  )
  const renamed = context.name('webhook-renamed')
  const edited = await context.photon(
    webhook('edit', destinationId, '--name', renamed, '--yes')
  )
  context.check(
    edited,
    'the destination has its new name',
    (json) => fieldOf(json, 'name') === renamed
  )
  // A disabled destination takes another API version: a second selectable
  // one when the catalog lists one, else the one it has.
  const movedVersion = context.select(
    versions,
    'an API version to move the destination to',
    (json) => {
      const dates = listAt(json, 'apiVersions')
        .filter(({ selectable }) => selectable === true)
        .map((version) => version.apiVersion)
      return dates.find((date) => date !== apiVersion) ?? apiVersion
    }
  )
  const versioned = await context.photon(
    webhook('edit', destinationId, '--api-version', movedVersion, '--yes')
  )
  context.check(
    versioned,
    'the destination has the API version it was given',
    (json) => fieldOf(json, 'apiVersion') === movedVersion
  )
  await context.photon(webhook('rotate-secret', destinationId, '--yes'))
}

// The developer telemetry query schema describes the tables any project's
// telemetry has. The test creates no trace export destination, because it
// can't delete one: export-destination delete asks first. So it checks that
// the new project lists none. The test's own requests can leave traces in the
// new project's last hour, so the lists and the count check only their shape.
const telemetryReads = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const telemetry = (...argv: string[]) =>
    inProject('project', 'telemetry', ...argv)
  const schema = await context.photon(telemetry('schema'))
  context.check(
    schema,
    'the telemetry schema is scoped to the project',
    (json) => fieldOf(json, 'projectScoped') === true
  )
  const range = [
    '--from',
    new Date(Date.now() - HOUR_MS).toISOString(),
    '--to',
    new Date().toISOString()
  ]
  const logs = await context.photon(telemetry('log', 'list', ...range))
  context.check(logs, 'the log list has a logs array', (json) =>
    Array.isArray(fieldOf(json, 'logs'))
  )
  const traces = await context.photon(telemetry('trace', 'list', ...range))
  context.check(traces, 'the trace list has a traces array', (json) =>
    Array.isArray(fieldOf(json, 'traces'))
  )
  const counted = await context.photon(
    telemetry('query', '--sql', 'SELECT count() AS spans FROM otel_traces')
  )
  context.check(counted, 'the span count is one row', (json) => {
    const rows = fieldOf(json, 'rows')
    return Array.isArray(rows) && rows.length === 1
  })
  const destinations = await context.photon(
    telemetry('export-destination', 'list')
  )
  context.check(
    destinations,
    'a new project has no trace export destinations',
    (json) => listAt(json, 'destinations').length === 0
  )
}

// A new project has no message events, so a count of them is zero.
const eventsReads = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const events = (...argv: string[]) => inProject('project', 'events', ...argv)
  const schema = await context.photon(events('schema'))
  context.check(
    schema,
    'the events schema has the message_events table',
    lists('tables', 'name', 'message_events')
  )
  const counted = await context.photon(
    events('query', '--sql', 'SELECT count() AS events FROM message_events')
  )
  context.check(counted, 'the new project has no message events', (json) => {
    const [row] = (fieldOf(json, 'rows') ?? []) as unknown[][]
    return row?.[0] === 0 || row?.[0] === '0'
  })
}

const voiceProfiles = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const profile = (...argv: string[]) =>
    inProject('project', 'platform', 'voice', 'profile', ...argv)
  // An additional profile needs the default one, which can't be deleted and
  // goes with the project.
  await context.photon(profile('create', '--default'))
  const created = await context.photon(
    profile('create', '--name', context.name('voice-profile'))
  )
  const profileId = context.value(created, 'id')
  context.defer(profile('delete', profileId, '--yes'))
  const listed = await context.photon(profile('list'))
  context.check(
    listed,
    'the new profile is listed',
    lists('profiles', 'id', profileId)
  )
  await context.photon(profile('view', profileId))
  const renamed = context.name('voice-profile-renamed')
  const edited = await context.photon(
    profile('edit', profileId, '--name', renamed)
  )
  context.check(
    edited,
    'the profile has its new name',
    (json) => fieldOf(json, 'name') === renamed
  )
  await context.photon(
    profile('inbound', 'set', profileId, '--sip-uri', SIP_URI, '--yes')
  )
  context.defer(profile('inbound', 'clear', profileId, '--yes'))
  await context.photon(
    profile('inbound', 'edit', profileId, '--sip-uri', EDITED_SIP_URI, '--yes')
  )
}

const billing = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const subscription = (...argv: string[]) =>
    inProject('project', 'billing', 'subscription', ...argv)
  await waitForBilling(context, inProject)
  await context.photon(inProject('project', 'billing', 'invoice', 'list'))
  await context.photon(inProject('project', 'billing', 'usage', 'list'))
  // The plan catalog needs no sign-in and no project.
  await context.photon(['project', 'billing', 'plan', 'list'])
  await context.photon(['project', 'billing', 'plan', 'view', PAID_PLAN])
  const subscriptionId = context.select(
    await context.photon(subscription('list')),
    `the ${BILLING_CATEGORY} subscription's id`,
    (json) =>
      listAt(json, 'subscriptions').find(
        ({ category }) => category === BILLING_CATEGORY
      )?.id
  )
  await context.photon(subscription('view', subscriptionId))
  await context.photon(
    inProject(
      'project',
      'billing',
      'preview',
      '--subscription-id',
      subscriptionId,
      '--plan-code',
      PAID_PLAN
    )
  )
  // On the default plan, cancel and resume find nothing to change.
  await context.photon(
    subscription('cancel', '--category', BILLING_CATEGORY, '--yes')
  )
  await context.photon(
    subscription('resume', '--category', BILLING_CATEGORY, '--yes')
  )
}

const platformReads = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const platform = (...argv: string[]) =>
    inProject('project', 'platform', ...argv)
  for (const argv of [
    ['list'],
    ['email', 'list'],
    ['email', 'view'],
    ['imessage', 'list'],
    ['imessage', 'view'],
    ['imessage', 'profile-sharing', 'view'],
    ['imessage', 'assignment', 'list'],
    ['sms', 'list'],
    ['telegram', 'list'],
    ['voice', 'list'],
    ['whatsapp-business', 'account', 'list'],
    ['whatsapp-business', 'number', 'list'],
    ['whatsapp', 'view'],
    ['whatsapp', 'assignment', 'list'],
    ['email', 'metrics', 'view'],
    ['email', 'reputation', 'view'],
    ['email', 'sending-policy', 'view'],
    ['email', 'recommendation', 'list'],
    ['sms', 'number', 'country', 'list'],
    ['sms', 'number', 'area-code', 'list', '--country-code', 'US'],
    ['filtered-otp', 'list']
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: the test runs one command at a time.
    await context.photon(platform(...argv))
  }
  const codes = await context.photon(platform('filtered-otp', 'count'))
  context.check(
    codes,
    'the new project has kept no verification codes',
    (json) => fieldOf(json, 'count') === 0
  )
}

// A new project has no Spaces, Users or Messages: each list is empty and each
// count is zero.
const conversationReads = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const isEmpty = (json: unknown): boolean => {
    const items = fieldOf(json, 'items')
    return Array.isArray(items) && items.length === 0
  }
  for (const group of ['space', 'user', 'message']) {
    // biome-ignore lint/performance/noAwaitInLoops: the test runs one command at a time.
    const listed = await context.photon(inProject('project', group, 'list'))
    context.check(listed, `the new project lists no ${group}`, isEmpty)
    const counted = await context.photon(inProject('project', group, 'count'))
    context.check(
      counted,
      `the new project counts no ${group}`,
      (json) => fieldOf(json, 'count') === 0
    )
  }
}

// Each purchase must be refused. The card check comes first: with a card on
// file, a refused purchase could be a real one.
const purchases = async (
  context: ScenarioContext,
  inProject: (...argv: string[]) => string[]
): Promise<void> => {
  const payment = await context.photon([
    'org',
    'billing',
    'payment-method',
    'status'
  ])
  context.check(
    payment,
    'the organization has no card on file, so no purchase can spend money',
    (json) => fieldOf(json, 'cardOnFile') === false
  )
  await waitForBilling(context, inProject)
  await context.photon(
    inProject('project', 'platform', 'voice', 'profile', 'create', '--default')
  )
  const refusals: [string, string[]][] = [
    [
      'SMS number',
      inProject('project', 'platform', 'sms', 'purchase', '--yes')
    ],
    [
      'iMessage line',
      inProject('project', 'platform', 'imessage', 'purchase', '--yes')
    ],
    [
      'email domain',
      inProject(
        'project',
        'platform',
        'email',
        'connect',
        EMAIL_DOMAIN,
        '--no-browser',
        '--no-wait',
        '--yes'
      )
    ],
    [
      'outbound calling',
      inProject(
        'project',
        'platform',
        'voice',
        'profile',
        'outbound',
        'enable',
        'default'
      )
    ]
  ]
  for (const [label, argv] of refusals) {
    // biome-ignore lint/performance/noAwaitInLoops: the test runs one command at a time.
    await context.part(label, async () => {
      await context.refused(argv)
    })
  }
  // A refused plan purchase names the billing operation billing rejected.
  await context.part('plan', async () => {
    const refusal = await context.refused(
      inProject(
        'project',
        'billing',
        'plan',
        'purchase',
        '--category',
        BILLING_CATEGORY,
        '--plan-code',
        PAID_PLAN,
        '--yes'
      )
    )
    await context.photon(
      inProject(
        'project',
        'billing',
        'operation',
        'view',
        context.value(refusal, 'remoteOperationId')
      )
    )
  })
}

const project: Scenario = {
  name: 'project',
  passes: ['first', 'second'],
  async run(context) {
    const name = context.name('project')
    const created = await context.photon([
      'project',
      'create',
      '--name',
      name,
      '--slug',
      name
    ])
    const projectId = context.value(created, 'projectId')
    context.defer(['project', 'delete', projectId, '--yes'])
    const inProject = (...argv: string[]) => [...argv, '--project', projectId]
    const firstPass = { passes: ['first'] } as const

    await context.part(
      'reads and local state',
      async () => await projectReads(context, name, projectId, inProject),
      firstPass
    )
    await context.part('edit', async () => {
      const renamed = context.name('project-renamed')
      const edited = await context.photon(
        inProject('project', 'edit', '--name', renamed)
      )
      context.check(
        edited,
        'the project has its new name',
        (json) => fieldOf(json, 'name') === renamed
      )
    })
    await context.part(
      'agent profile',
      async () => await agentProfile(context, inProject)
    )
    await context.part(
      'attachments',
      async () => await attachments(context, inProject)
    )
    await context.part(
      'API keys',
      async () => await apiKeys(context, inProject)
    )
    await context.part(
      'webhooks',
      async () => await webhooks(context, inProject)
    )
    await context.part(
      'Voice profiles',
      async () => await voiceProfiles(context, inProject)
    )
    await context.part(
      'billing',
      async () => await billing(context, inProject),
      firstPass
    )
    await context.part(
      'platforms',
      async () => await platformReads(context, inProject),
      firstPass
    )
    await context.part(
      'spaces, users and messages',
      async () => await conversationReads(context, inProject),
      firstPass
    )
    await context.part(
      'events',
      async () => await eventsReads(context, inProject),
      firstPass
    )
    await context.part(
      'developer telemetry',
      async () => await telemetryReads(context, inProject),
      firstPass
    )
    await context.part(
      'purchases',
      async () => await purchases(context, inProject),
      firstPass
    )
  }
}

const leftovers: Scenario = {
  name: 'nothing left behind',
  passes: ['first', 'second', 'environment'],
  async run(context) {
    const prefix = context.namePrefix
    const projects = await context.photon([
      'project',
      'list',
      '--search',
      prefix
    ])
    context.check(
      projects,
      `no project named ${prefix}-* is left`,
      namesNone('projects', prefix)
    )
    const clients = await context.photon(['org', 'oauth-client', 'list'])
    context.check(
      clients,
      `no OAuth client named ${prefix}-* is left`,
      namesNone('oauthClients', prefix)
    )
    const keys = await context.photon(['account', 'service-key', 'list'])
    context.check(
      keys,
      `no account service key named ${prefix}-* is left`,
      namesNone('serviceKeys', prefix)
    )
  }
}

const signOut: Scenario = {
  name: 'sign out',
  passes: ['first', 'second'],
  async run(context) {
    const operations = await context.photon(['operation', 'list'])
    context.check(
      operations,
      'the operation journal holds no unresolved operation',
      (json) => listAt(json, 'operations').length === 0
    )
    await context.photon(['logout'])
  }
}

export const scenarios: readonly Scenario[] = [
  signIn,
  environmentSignIn,
  localState,
  account,
  serviceKeys,
  organization,
  oauthClients,
  project,
  environmentProject,
  leftovers,
  signOut
]
