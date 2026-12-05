import { randomUUID } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  ApiError,
  type CancelSsoSubscriptionOutput,
  type CheckOrganizationDeletionOutput,
  type CreateOrganizationAvatarUploadOutput,
  type CreateServiceIdentityApiKeyOutput,
  type GetServiceIdentityOutput,
  type GetSsoSubscriptionOutput,
  type ListOrganizationMembersOutput,
  type SubscribeSsoOutput,
  type TransferOrganizationOwnershipOutput,
  TransportError
} from '@photon-ai/api'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { ReadableInput } from '../src/core/input.ts'
import type { WritableOutput } from '../src/core/output.ts'
import { runCli } from '../src/main.ts'
import { CLI_NAME } from '../src/meta.ts'
import type { Declared } from './golden/support.ts'
import {
  asOrganizationScope,
  asProjectScope,
  cliInvoker,
  collector,
  createAuthenticatedConfig,
  ONLY_ORGANIZATION_LINE,
  organizationFixture,
  TEST_NOW,
  TEST_ORGANIZATION_ID,
  terminalInvoker,
  unusedDeviceScope
} from './project-test-support.ts'

const timestamp = '2026-07-31T18:00:00.000Z'
const periodEnd = '2026-09-01T00:00:00.000Z'
const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const ORGANIZATION = `organization "Acme" (${TEST_ORGANIZATION_ID})`
const SERVICE_IDENTITY_ID = 'pho_si_01h455vb4pex5vsknk084sn02q'
const CREDENTIAL_ID = 'pho_scred_01h455vb4pex5vsknk084sn02q'
const NEW_OWNER_ID = 'pho_acc_00000000000000000000000003'
const SECRET = 'service-identity-api-key-value'

type Subscription = Declared<NonNullable<GetSsoSubscriptionOutput>>

const subscription = (fields: Partial<Subscription> = {}): Subscription => ({
  amount: '220.00',
  canConfigure: false,
  cancelsAt: null,
  currency: 'usd',
  currentPeriodEnd: periodEnd,
  failureCode: null,
  firstChargeAt: null,
  interval: 'monthly',
  nextRenewalAt: periodEnd,
  operationId: null,
  paymentMethodRequired: false,
  state: 'not_subscribed',
  ...fields
})

const subscribed = subscription({
  canConfigure: true,
  firstChargeAt: timestamp,
  state: 'subscribed'
})

const serviceIdentity = {
  appInstallationManaged: false,
  createdAt: timestamp,
  createdByAccountId: 'pho_acc_00000000000000000000000002',
  name: 'Deploy bot',
  organizationId: TEST_ORGANIZATION_ID,
  permissions: ['organization:read'],
  serviceIdentityId: SERVICE_IDENTITY_ID,
  status: 'active',
  updatedAt: timestamp,
  updatedByAccountId: 'pho_acc_00000000000000000000000002',
  version: '4'
} satisfies Declared<NonNullable<GetServiceIdentityOutput>>

const apiKey = (secret: string | null) =>
  ({
    clientId: null,
    createdAt: timestamp,
    expiresAt: null,
    id: CREDENTIAL_ID,
    kind: 'api_key',
    label: 'CI',
    previousSecret: null,
    secret,
    secretHint: 'value',
    serviceIdentityId: SERVICE_IDENTITY_ID,
    updatedAt: timestamp
  }) as Declared<NonNullable<CreateServiceIdentityApiKeyOutput>>

const member = (
  accountId: string,
  role: 'member' | 'owner',
  email: string
): Declared<NonNullable<ListOrganizationMembersOutput>['members'][number]> => ({
  account: {
    displayName: null,
    email,
    firstName: null,
    lastName: null,
    pictureUrl: 'https://images.example.test/accounts/default.png'
  },
  accountId,
  createdAt: timestamp,
  joinedVia: 'invitation',
  organizationId: TEST_ORGANIZATION_ID,
  removedAt: null,
  role,
  roleManagedAt: null,
  status: 'active',
  updatedAt: timestamp,
  version: '2'
})

const conflict = (code: string, operationId: string): ApiError =>
  new ApiError('conflict', {
    body: { code, status: 409, title: 'Conflict', type: 'about:blank' },
    headers: new Headers(),
    operationId,
    status: 409
  })

const adminMocks = () => {
  const getOrganization = vi.fn(() => Promise.resolve(organizationFixture()))
  const getSsoSubscription = vi.fn(() => Promise.resolve(subscription()))
  const subscribeSso = vi.fn(() =>
    Promise.resolve({ accepted: true } satisfies Declared<SubscribeSsoOutput>)
  )
  const cancelSsoSubscription = vi.fn(() =>
    Promise.resolve({
      accepted: true
    } satisfies Declared<CancelSsoSubscriptionOutput>)
  )
  const getServiceIdentity = vi.fn(() => Promise.resolve(serviceIdentity))
  const createServiceIdentityApiKey = vi.fn(() =>
    Promise.resolve(apiKey(SECRET))
  )
  const checkOrganizationDeletion = vi.fn(() =>
    Promise.resolve<Declared<NonNullable<CheckOrganizationDeletionOutput>>>({
      blockers: [],
      canDelete: true,
      organizationId: TEST_ORGANIZATION_ID,
      version: '1'
    })
  )
  const closeOrganization = vi.fn(() => Promise.resolve(undefined))
  const listOrganizationMembers = vi.fn(() =>
    Promise.resolve({
      members: [
        member(
          'pho_acc_00000000000000000000000002',
          'owner',
          'ada@example.test'
        ),
        member(NEW_OWNER_ID, 'member', 'grace@example.test')
      ]
    })
  )
  const transferOrganizationOwnership = vi.fn(() =>
    Promise.resolve({
      newOwner: member(NEW_OWNER_ID, 'owner', 'grace@example.test'),
      organizationVersion: '2',
      previousOwner: member(
        'pho_acc_00000000000000000000000002',
        'member',
        'ada@example.test'
      )
    } satisfies Declared<TransferOrganizationOwnershipOutput>)
  )
  const spies = {
    cancelSsoSubscription,
    checkOrganizationDeletion,
    closeOrganization,
    createServiceIdentityApiKey,
    getOrganization,
    getServiceIdentity,
    getSsoSubscription,
    listOrganizationMembers,
    subscribeSso,
    transferOrganizationOwnership
  }
  return { ...spies, scope: asOrganizationScope(spies) }
}

const terminal = (answer: string): ReadableInput => {
  const stdin = Readable.from([answer]) as ReadableInput
  stdin.isTTY = true
  return stdin
}

const jsonError = (stdout: string) =>
  JSON.parse(stdout) as {
    error: {
      code: string
      detail?: string
      message: string
      next?: { description: string; run?: string }[]
      operationId?: string
    }
  }

const journal = async (configDirectory: string): Promise<string> => {
  const root = join(configDirectory, 'operations')
  const scopes = await readdir(root).catch(() => [])
  const files = await Promise.all(
    scopes.map(async (scope) => {
      const names = await readdir(join(root, scope))
      return await Promise.all(
        names.map((name) => readFile(join(root, scope, name), 'utf8'))
      )
    })
  )
  return files.flat().join('\n')
}

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

describe('org sso subscribe', () => {
  test('asks with the quoted price and sends the quote back', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.getSsoSubscription
      .mockResolvedValueOnce(subscription())
      .mockResolvedValueOnce(subscribed)

    const result = await terminalInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope,
      stdin: terminal('y\n')
    })(['org', 'sso', 'subscribe'])

    expect(result.exitCodes).toEqual([])
    expect(result.stderr).toBe(
      `${ONLY_ORGANIZATION_LINE}Subscribe ${ORGANIZATION} to SSO for 220.00 USD a month? It's billed monthly in advance, and the first charge is prorated to the end of the period on ${periodEnd}. [y/N] `
    )
    expect(result.stdout).toContain('Subscribed the organization to SSO.')
    expect(result.stdout).toContain('220.00 USD, billed monthly')
    expect(mocks.subscribeSso).toHaveBeenCalledWith(
      {
        body: {
          expectedAmount: '220.00',
          expectedCurrency: 'usd',
          expectedCurrentPeriodEnd: periodEnd
        },
        headers: { idempotencyKey: expect.stringMatching(UUID_V4_PATTERN) },
        path: { organizationId: TEST_ORGANIZATION_ID }
      },
      undefined
    )
  })

  test('without a terminal or --yes names the organization and the price, and subscribes nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'sso', 'subscribe'])

    expect(result.exitCodes).toEqual([2])
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would subscribe ${ORGANIZATION} to SSO for 220.00 USD a month. Confirm it with --yes.`
    })
    expect(mocks.subscribeSso).not.toHaveBeenCalled()
  })

  test('a price changed since the quote is a 409 that charged nothing, and a new run sends the new quote', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })
    mocks.subscribeSso.mockRejectedValueOnce(
      conflict('ORGANIZATION_VERSION_CONFLICT', 'subscribeSso')
    )

    const changed = await invoke(['org', 'sso', 'subscribe', '--yes'])

    expect(changed.exitCodes).toEqual([1])
    expect(jsonError(changed.stdout).error).toMatchObject({
      code: 'ORGANIZATION_VERSION_CONFLICT',
      detail:
        'The SSO price or billing period changed since Photon quoted it, so nothing was charged.',
      next: [
        {
          description: 'See the new price and subscribe again',
          run: `${CLI_NAME} org sso subscribe`
        }
      ]
    })

    mocks.getSsoSubscription
      .mockResolvedValueOnce(subscription({ amount: '240.00' }))
      .mockResolvedValueOnce(subscribed)
    const retried = await invoke(['org', 'sso', 'subscribe', '--yes'])

    expect(retried.exitCodes).toEqual([])
    expect(mocks.subscribeSso).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: {
          expectedAmount: '240.00',
          expectedCurrency: 'usd',
          expectedCurrentPeriodEnd: periodEnd
        }
      }),
      undefined
    )
  })

  test('a retry with the same --idempotency-key sends the quote the first run recorded', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })
    mocks.subscribeSso.mockRejectedValueOnce(new TransportError('offline'))
    const args = [
      'org',
      'sso',
      'subscribe',
      '--yes',
      '--idempotency-key',
      'sso-subscribe-1'
    ]

    const offline = await invoke(args)
    expect(jsonError(offline.stdout).error.code).toBe('API_CONNECTION_ERROR')

    mocks.getSsoSubscription.mockImplementation(() =>
      Promise.resolve(
        mocks.subscribeSso.mock.calls.length === 2
          ? subscribed
          : subscription({ amount: '240.00' })
      )
    )
    const retried = await invoke(args)

    expect(retried.exitCodes).toEqual([])
    const sent = {
      body: {
        expectedAmount: '220.00',
        expectedCurrency: 'usd',
        expectedCurrentPeriodEnd: periodEnd
      },
      headers: { idempotencyKey: 'sso-subscribe-1' },
      path: { organizationId: TEST_ORGANIZATION_ID }
    }
    expect(mocks.subscribeSso).toHaveBeenCalledTimes(2)
    expect(mocks.subscribeSso).toHaveBeenNthCalledWith(1, sent, undefined)
    expect(mocks.subscribeSso).toHaveBeenNthCalledWith(2, sent, undefined)
  })

  test('asks for a card first, and reports a charge that needs attention', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })
    mocks.getSsoSubscription.mockResolvedValueOnce(
      subscription({ paymentMethodRequired: true })
    )

    const noCard = await invoke(['org', 'sso', 'subscribe', '--yes'])

    expect(jsonError(noCard.stdout).error).toMatchObject({
      code: 'PAYMENT_METHOD_REQUIRED',
      next: [
        {
          description: 'Add a card',
          run: `${CLI_NAME} org billing payment-method setup`
        }
      ]
    })
    expect(mocks.subscribeSso).not.toHaveBeenCalled()

    mocks.getSsoSubscription
      .mockResolvedValueOnce(subscription())
      .mockResolvedValueOnce(
        subscription({ failureCode: 'card_declined', state: 'needs_attention' })
      )
    const declined = await invoke(['org', 'sso', 'subscribe', '--yes'])

    expect(declined.exitCodes).toEqual([1])
    expect(jsonError(declined.stdout).error).toMatchObject({
      code: 'SSO_SUBSCRIPTION_FAILED',
      detail: 'The subscription needs attention: card_declined.',
      message: 'Photon could not start the SSO subscription.'
    })
  })

  test('fails when the wait ends in a state other than subscribed', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.getSsoSubscription
      .mockResolvedValueOnce(subscription())
      .mockResolvedValueOnce(subscription({ state: 'cancelled' }))

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'sso', 'subscribe', '--yes'])

    expect(result.exitCodes).toEqual([1])
    expect(result.stdout).not.toContain('Subscribed the organization')
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'SSO_SUBSCRIPTION_FAILED',
      detail: 'The subscription is cancelled.',
      message: 'Photon could not start the SSO subscription.'
    })
  })
})

describe('org sso unsubscribe', () => {
  test('names the organization, and points to turning SSO off while it is required', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })

    const unconfirmed = await invoke(['org', 'sso', 'unsubscribe'])
    expect(jsonError(unconfirmed.stdout).error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would cancel the SSO subscription of ${ORGANIZATION}. Confirm it with --yes.`
    })
    expect(mocks.cancelSsoSubscription).not.toHaveBeenCalled()

    mocks.cancelSsoSubscription.mockRejectedValueOnce(
      conflict('ORGANIZATION_SSO_ENABLED', 'cancelSsoSubscription')
    )
    const ssoOn = await invoke(['org', 'sso', 'unsubscribe', '--yes'])
    expect(jsonError(ssoOn.stdout).error).toMatchObject({
      code: 'ORGANIZATION_SSO_ENABLED',
      next: [
        {
          description: 'Turn SSO off first',
          run: `${CLI_NAME} org sso disable --expected-version <version>`
        },
        {
          description: 'See the SSO configuration and its version',
          run: `${CLI_NAME} org sso view`
        }
      ]
    })
  })

  test('fails when the wait ends with the subscription still live', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.getSsoSubscription.mockResolvedValueOnce(subscribed)

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'sso', 'unsubscribe', '--yes'])

    expect(result.exitCodes).toEqual([1])
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'SSO_SUBSCRIPTION_FAILED',
      detail: 'The subscription is subscribed.',
      message: 'Photon could not cancel the SSO subscription.'
    })
  })
})

describe('org service-identity credential api-key create', () => {
  const create = [
    'org',
    'service-identity',
    'credential',
    'api-key',
    'create',
    SERVICE_IDENTITY_ID,
    '--label',
    'CI'
  ]

  test('prints the key once, at the identity version it read, and never journals it', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const options = { organizationScope: mocks.scope }
    const idempotencyKey = randomUUID()

    const json = await cliInvoker(
      configDirectory,
      asProjectScope({}),
      options
    )([...create, '--idempotency-key', idempotencyKey])

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(apiKey(SECRET))
    expect(json.stderr).toBe(
      `${ONLY_ORGANIZATION_LINE}Warning: Save this API key now. It cannot be retrieved again.\n`
    )
    expect(mocks.createServiceIdentityApiKey).toHaveBeenCalledWith(
      {
        body: { expectedIdentityVersion: '4', label: 'CI' },
        headers: { idempotencyKey },
        path: {
          organizationId: TEST_ORGANIZATION_ID,
          serviceIdentityId: SERVICE_IDENTITY_ID
        }
      },
      undefined
    )

    const text = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      options
    )(create)
    expect(text.stdout).toContain(`API key  ${SECRET}`)
    expect(text.stderr).not.toContain(SECRET)

    const listed = await cliInvoker(
      configDirectory,
      asProjectScope({}),
      options
    )(['operation', 'list'])
    expect(JSON.parse(listed.stdout)).toMatchObject({ operations: [] })
    expect(await journal(configDirectory)).not.toContain(SECRET)
  })

  test('keeps a record without the key when standard output fails, and a replay says the key cannot be shown again', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.createServiceIdentityApiKey
      .mockResolvedValueOnce(apiKey(SECRET))
      .mockResolvedValueOnce(apiKey(null))
    const stderr = collector()
    const exitCodes: number[] = []
    const rejectingStdout: WritableOutput = {
      write: () => Promise.reject(new Error('stdout unavailable'))
    }

    await runCli([...create, '--json'], {
      configDirectory,
      cwd: configDirectory,
      deviceScope: unusedDeviceScope(),
      now: () => TEST_NOW,
      organizationScope: mocks.scope,
      platform: 'linux',
      projectScope: asProjectScope({}),
      setExitCode: (code) => exitCodes.push(code),
      stderr,
      stdout: rejectingStdout
    })
    expect(exitCodes).toEqual([1])
    expect(stderr.value()).not.toContain(SECRET)
    expect(await journal(configDirectory)).not.toContain(SECRET)

    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })
    const pending = JSON.parse(
      (await invoke(['operation', 'list'])).stdout
    ) as {
      operations: [{ operationId: string; status: string }]
    }
    expect(pending.operations).toMatchObject([
      { status: 'awaiting-output-ack' }
    ])
    const [{ operationId }] = pending.operations

    const replayed = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      { organizationScope: mocks.scope }
    )(['operation', 'replay', operationId, '--yes'])

    expect(replayed.exitCodes).toEqual([])
    expect(replayed.stdout).toContain('Recovered API key')
    expect(replayed.stdout).toContain(
      'Photon showed this key once, when it created it, and cannot show it again.'
    )
    expect(mocks.createServiceIdentityApiKey).toHaveBeenCalledTimes(2)
    expect(mocks.createServiceIdentityApiKey.mock.calls.at(1)).toEqual(
      mocks.createServiceIdentityApiKey.mock.calls.at(0)
    )
    expect(mocks.getServiceIdentity).toHaveBeenCalledOnce()
    expect(await journal(configDirectory)).not.toContain(SECRET)
  })

  test('keeps the operation when the key is not safe to print, so a replay names the key', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    const unsafe = `${SECRET}\u001b[2J`
    mocks.createServiceIdentityApiKey
      .mockResolvedValueOnce(apiKey(unsafe))
      .mockResolvedValueOnce(apiKey(null))
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })

    const created = await invoke(create)

    expect(created.exitCodes).toEqual([1])
    expect(created.stdout).not.toContain(SECRET)
    const { error } = jsonError(created.stdout)
    expect(error).toMatchObject({ code: 'ORGANIZATION_PROTOCOL_ERROR' })
    expect(error.operationId).toEqual(expect.any(String))

    const replayed = await invoke([
      'operation',
      'replay',
      error.operationId ?? '',
      '--yes'
    ])

    expect(replayed.exitCodes).toEqual([])
    expect(JSON.parse(replayed.stdout)).toMatchObject({
      result: apiKey(null)
    })
    expect(mocks.createServiceIdentityApiKey).toHaveBeenCalledTimes(2)
    expect(await journal(configDirectory)).not.toContain(SECRET)
  })
})

describe('org sso subscribe on a live subscription', () => {
  test('prints the subscription without asking or subscribing again', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.getSsoSubscription.mockResolvedValue(subscribed)

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'sso', 'subscribe'])
    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(subscribed)
    expect(mocks.subscribeSso).not.toHaveBeenCalled()
  })
})

describe('org transfer-ownership with an --idempotency-key', () => {
  test('continues a transfer whose answer was lost, though the member is now the Owner', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.transferOrganizationOwnership.mockRejectedValueOnce(
      new TransportError('offline')
    )
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })
    const transfer = [
      'org',
      'transfer-ownership',
      NEW_OWNER_ID,
      '--yes',
      '--idempotency-key',
      '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
    ]

    const lost = await invoke(transfer)
    expect(lost.exitCodes).not.toEqual([])
    mocks.listOrganizationMembers.mockResolvedValue({
      members: [
        member(
          'pho_acc_00000000000000000000000002',
          'member',
          'ada@example.test'
        ),
        member(NEW_OWNER_ID, 'owner', 'grace@example.test')
      ]
    })
    mocks.getOrganization.mockResolvedValue({
      ...organizationFixture(),
      version: '2'
    })

    const continued = await invoke(transfer)
    expect(continued.exitCodes).toEqual([])
    expect(mocks.transferOrganizationOwnership).toHaveBeenCalledTimes(2)
    expect(mocks.transferOrganizationOwnership.mock.calls.at(1)).toEqual(
      mocks.transferOrganizationOwnership.mock.calls.at(0)
    )
  })
})

describe('org avatar upload replay', () => {
  test('commits an uncertain upload again at the version the first run read', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const avatarFile = join(configDirectory, 'logo.png')
    await writeFile(
      avatarFile,
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    )
    const getOrganization = vi
      .fn()
      .mockResolvedValueOnce(organizationFixture())
      .mockResolvedValue({ ...organizationFixture(), version: '2' })
    const createOrganizationAvatarUpload = vi.fn(() =>
      Promise.resolve({
        expiresAt: timestamp,
        formFields: {},
        uploadId: 'upload_org',
        uploadUrl: 'https://storage.example.test/upload'
      } satisfies Declared<CreateOrganizationAvatarUploadOutput>)
    )
    const commitOrganizationAvatar = vi
      .fn((_input: unknown) =>
        Promise.resolve({ ...organizationFixture(), version: '2' })
      )
      .mockRejectedValueOnce(new TransportError('offline'))
    const uploadFetch = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 204 }))
    )
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      fetch: uploadFetch,
      organizationScope: asOrganizationScope({
        commitOrganizationAvatar,
        createOrganizationAvatarUpload,
        getOrganization
      })
    })
    const upload = [
      'org',
      'avatar',
      'upload',
      avatarFile,
      '--idempotency-key',
      '0d9e8f7a-6b5c-4d3e-9f2a-1b0c9d8e7f6a'
    ]

    const lost = await invoke(upload)
    expect(lost.exitCodes).not.toEqual([])
    const { operationId } = jsonError(lost.stdout).error
    const replayed = await invoke([
      'operation',
      'replay',
      String(operationId),
      '--yes'
    ])
    expect(replayed.exitCodes).toEqual([])
    expect(createOrganizationAvatarUpload).toHaveBeenCalledOnce()
    expect(commitOrganizationAvatar).toHaveBeenCalledTimes(2)
    expect(commitOrganizationAvatar.mock.calls[1]?.[0]).toEqual(
      commitOrganizationAvatar.mock.calls[0]?.[0]
    )
    expect(commitOrganizationAvatar.mock.calls[0]?.[0]).toMatchObject({
      body: { expectedVersion: '1' }
    })
  })

  test('a rerun with the same file and key commits the recorded upload without sending the file again', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const avatarFile = join(configDirectory, 'logo.png')
    await writeFile(
      avatarFile,
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    )
    const getOrganization = vi
      .fn()
      .mockResolvedValueOnce(organizationFixture())
      .mockResolvedValue({ ...organizationFixture(), version: '2' })
    const createOrganizationAvatarUpload = vi.fn(() =>
      Promise.resolve({
        expiresAt: timestamp,
        formFields: {},
        uploadId: 'upload_org',
        uploadUrl: 'https://storage.example.test/upload'
      } satisfies Declared<CreateOrganizationAvatarUploadOutput>)
    )
    const commitOrganizationAvatar = vi
      .fn((_input: unknown) =>
        Promise.resolve({ ...organizationFixture(), version: '2' })
      )
      .mockRejectedValueOnce(new TransportError('timeout'))
    const uploadFetch = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 204 }))
    )
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      fetch: uploadFetch,
      organizationScope: asOrganizationScope({
        commitOrganizationAvatar,
        createOrganizationAvatarUpload,
        getOrganization
      })
    })
    const upload = (key: string): string[] => [
      'org',
      'avatar',
      'upload',
      avatarFile,
      '--idempotency-key',
      key
    ]

    const lost = await invoke(upload('org-avatar-rerun-1'))
    expect(jsonError(lost.stdout).error).toMatchObject({
      code: 'API_CONNECTION_ERROR',
      replayable: true
    })

    const rerun = await invoke(upload('org-avatar-rerun-1'))

    expect(rerun.exitCodes).toEqual([])
    expect(createOrganizationAvatarUpload).toHaveBeenCalledOnce()
    expect(uploadFetch).toHaveBeenCalledOnce()
    expect(commitOrganizationAvatar).toHaveBeenCalledTimes(2)
    expect(commitOrganizationAvatar.mock.calls[1]?.[0]).toEqual({
      body: { expectedVersion: '1', uploadId: 'upload_org' },
      headers: { idempotencyKey: 'org-avatar-rerun-1' },
      path: { organizationId: TEST_ORGANIZATION_ID }
    })
    expect(JSON.parse((await invoke(['operation', 'list'])).stdout)).toEqual({
      operations: []
    })
    const ordinary = await invoke(upload('org-avatar-ordinary-1'))
    expect(rerun.stdout).toBe(ordinary.stdout)
    expect(rerun.stderr).toBe(ordinary.stderr)
    expect(rerun.stderr).toBe(
      `Organization: ${TEST_ORGANIZATION_ID}, from your only organization\n`
    )
  })

  test('refuses a different file rerun with the key of a lost commit', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const avatarFile = join(configDirectory, 'logo.png')
    await writeFile(
      avatarFile,
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])
    )
    const getOrganization = vi
      .fn()
      .mockResolvedValueOnce(organizationFixture())
      .mockResolvedValue({ ...organizationFixture(), version: '2' })
    const createOrganizationAvatarUpload = vi.fn(() =>
      Promise.resolve({
        expiresAt: timestamp,
        formFields: {},
        uploadId: 'upload_org',
        uploadUrl: 'https://storage.example.test/upload'
      } satisfies Declared<CreateOrganizationAvatarUploadOutput>)
    )
    const commitOrganizationAvatar = vi
      .fn((_input: unknown) =>
        Promise.resolve({ ...organizationFixture(), version: '2' })
      )
      .mockRejectedValueOnce(new TransportError('timeout'))
    const uploadFetch = vi.fn(() =>
      Promise.resolve(new Response(null, { status: 204 }))
    )
    const invoke = cliInvoker(configDirectory, asProjectScope({}), {
      fetch: uploadFetch,
      organizationScope: asOrganizationScope({
        commitOrganizationAvatar,
        createOrganizationAvatarUpload,
        getOrganization
      })
    })
    const upload = [
      'org',
      'avatar',
      'upload',
      avatarFile,
      '--idempotency-key',
      'org-avatar-conflict-1'
    ]
    const lost = await invoke(upload)
    const { operationId } = jsonError(lost.stdout).error
    await writeFile(
      avatarFile,
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 1])
    )

    const conflicting = await invoke(upload)

    expect(conflicting.exitCodes).toEqual([2])
    expect(jsonError(conflicting.stdout).error).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
      idempotencyKey: 'org-avatar-conflict-1',
      operationId
    })
    expect(createOrganizationAvatarUpload).toHaveBeenCalledOnce()
    expect(uploadFetch).toHaveBeenCalledOnce()
    expect(commitOrganizationAvatar).toHaveBeenCalledOnce()
    expect(
      JSON.parse(
        (await invoke(['operation', 'view', String(operationId)])).stdout
      )
    ).toMatchObject({
      operation: { attemptCount: 1, input: { phase: 'commit' } }
    })
  })
})

describe('org delete', () => {
  test('without a terminal or --yes names the organization and deletes nothing', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'delete'])

    expect(result.exitCodes).toEqual([2])
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would delete ${ORGANIZATION}. Confirm it with --yes.`
    })
    expect(mocks.closeOrganization).not.toHaveBeenCalled()
  })

  test('at a terminal deletes only when the typed name matches, at the version the check gave', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const question = `Delete ${ORGANIZATION}? Its members lose access, and Photon then releases its app installations, registrations and billing subscriptions. This can't be undone.\nType Acme to confirm: `

    const declinedMocks = adminMocks()
    const declined = await terminalInvoker(
      configDirectory,
      asProjectScope({}),
      { organizationScope: declinedMocks.scope, stdin: terminal('acme\n') }
    )(['org', 'delete'])
    expect(declined.exitCodes).toEqual([1])
    expect(declined.stderr).toBe(
      `${ONLY_ORGANIZATION_LINE}${question}Cancelled.\n`
    )
    expect(declinedMocks.closeOrganization).not.toHaveBeenCalled()

    const mocks = adminMocks()
    const matched = await terminalInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope,
      stdin: terminal('Acme\n')
    })(['org', 'delete'])
    expect(matched.exitCodes).toEqual([])
    expect(matched.stderr).toBe(`${ONLY_ORGANIZATION_LINE}${question}`)
    expect(matched.stdout).toBe(
      `Deleted organization ${TEST_ORGANIZATION_ID}.\n`
    )
    expect(mocks.closeOrganization).toHaveBeenCalledWith(
      {
        body: { expectedVersion: '1' },
        headers: { idempotencyKey: expect.stringMatching(UUID_V4_PATTERN) },
        path: { organizationId: TEST_ORGANIZATION_ID }
      },
      undefined
    )
  })

  test('names what blocks the deletion before it asks', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()
    mocks.checkOrganizationDeletion.mockResolvedValueOnce({
      blockers: ['active_projects'],
      canDelete: false,
      organizationId: TEST_ORGANIZATION_ID,
      version: '1'
    })

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'delete', '--yes'])

    expect(result.exitCodes).toEqual([1])
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'ORGANIZATION_DELETION_BLOCKED',
      detail: 'Photon reported these blockers: active_projects.',
      message: `Organization ${TEST_ORGANIZATION_ID} can't be deleted yet.`,
      next: [
        {
          description: 'Delete its projects first',
          run: `${CLI_NAME} project list`
        }
      ]
    })
    expect(mocks.closeOrganization).not.toHaveBeenCalled()
  })
})

describe('org transfer-ownership', () => {
  test('names the new Owner and the organization, and asks for the typed name', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()

    const unconfirmed = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'transfer-ownership', NEW_OWNER_ID])
    expect(unconfirmed.exitCodes).toEqual([2])
    expect(jsonError(unconfirmed.stdout).error).toMatchObject({
      code: 'CONFIRMATION_REQUIRED',
      message: `This would make grace@example.test (${NEW_OWNER_ID}) the Owner of ${ORGANIZATION}. Confirm it with --yes.`
    })

    const matched = await terminalInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope,
      stdin: terminal('Acme\n')
    })(['org', 'transfer-ownership', NEW_OWNER_ID])
    expect(matched.exitCodes).toEqual([])
    expect(matched.stderr).toBe(
      `${ONLY_ORGANIZATION_LINE}Make grace@example.test (${NEW_OWNER_ID}) the Owner of ${ORGANIZATION}? You become a Member, and only the new Owner can give it back.\nType Acme to confirm: `
    )
    expect(matched.stdout).toBe(
      `Made account ${NEW_OWNER_ID} the Owner of organization ${TEST_ORGANIZATION_ID}.\n`
    )
    expect(mocks.transferOrganizationOwnership).toHaveBeenCalledOnce()
    expect(mocks.transferOrganizationOwnership).toHaveBeenCalledWith(
      {
        body: { expectedVersion: '1', newOwnerAccountId: NEW_OWNER_ID },
        headers: { idempotencyKey: expect.stringMatching(UUID_V4_PATTERN) },
        path: { organizationId: TEST_ORGANIZATION_ID }
      },
      undefined
    )
  })

  test('refuses to hand the organization to its current Owner before asking', async () => {
    const { configDirectory } = await createAuthenticatedConfig()
    const mocks = adminMocks()

    const result = await cliInvoker(configDirectory, asProjectScope({}), {
      organizationScope: mocks.scope
    })(['org', 'transfer-ownership', 'pho_acc_00000000000000000000000002'])
    expect(result.exitCodes).toEqual([2])
    expect(jsonError(result.stdout).error).toMatchObject({
      code: 'ORGANIZATION_TRANSFER_TO_SELF',
      message: `Account pho_acc_00000000000000000000000002 is already the Owner of organization ${TEST_ORGANIZATION_ID}.`,
      next: [
        {
          description: 'List active members',
          run: `${CLI_NAME} org member list`
        }
      ]
    })
    expect(mocks.transferOrganizationOwnership).not.toHaveBeenCalled()
  })
})
