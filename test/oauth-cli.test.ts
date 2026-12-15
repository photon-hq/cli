import { ApiError, TransportError } from '@photon-ai/api'
import { describe, expect, test, vi } from 'vitest'
import type {
  CreateOrganizationOauthClientOutput,
  GetOrganizationOauthClientOutput,
  ListOAuthGrantsOutput,
  ListOrganizationOauthClientsOutput,
  RotateOrganizationOauthClientSecretOutput
} from '#sdk-operations'
import { AuthenticatedRequest } from '../src/auth/authenticated-request.ts'
import { CLI_NAME } from '../src/meta.ts'
import {
  type OauthCatalogScope,
  type OauthRawScope,
  type OauthScope,
  type OauthScopeCatalog,
  OauthService
} from '../src/oauth/service.ts'
import { type Declared, withNewField } from './golden/support.ts'
import {
  asProjectScope,
  cliInvoker,
  createAuthenticatedConfig,
  terminalInvoker
} from './project-test-support.ts'

const timestamp = '2026-08-07T04:24:09.000Z'
const clientId = 'client_123'
const plaintextSecret = 'oauth-secret-value'
const apiOrigin = 'https://api.example.test'
const issuer = 'https://auth.example.test'
const oauthClientEtag = '"version-7"'
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
const supportedScopes = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'account:read',
  'project:read'
]
const scopeCatalog = {
  scopes: supportedScopes.map((name) => ({ description: null, name }))
} satisfies OauthScopeCatalog
const describedScopes = {
  scopes: [
    { description: null, name: 'openid' },
    { description: 'View account profile.', name: 'account:read' },
    {
      description: 'View non-sensitive project settings.',
      name: 'project:read'
    }
  ]
}

const oauthClientFixture = withNewField({
  createdAt: timestamp,
  description: 'Connects Acme to Photon',
  id: clientId,
  name: 'Acme Integration',
  previousSecret: {
    expiresAt: '2026-08-07T05:24:09.000Z',
    hint: '…beef00'
  },
  redirectUris: ['https://acme.example/callback'],
  scopes: ['account:read', 'project:read'],
  secretHint: '…c0ffee',
  updatedAt: timestamp
} satisfies Declared<GetOrganizationOauthClientOutput>)

const twoRedirectClient = {
  ...oauthClientFixture,
  redirectUris: [
    'https://acme.example/callback',
    'http://localhost:3000/callback'
  ]
}

const createdClientFixture = withNewField({
  createdAt: timestamp,
  description: 'Connects Acme to Photon',
  id: clientId,
  name: 'Acme Integration',
  previousSecret: null,
  redirectUris: ['https://acme.example/callback'],
  scopes: ['account:read', 'project:read'],
  secret: plaintextSecret,
  secretHint: '…c0ffee',
  updatedAt: timestamp
} satisfies Declared<CreateOrganizationOauthClientOutput>)

const grantId = 'pho_grt_01h455vb4pex5vsknk084sn02q'
const secondGrantId = 'pho_grt_01h455vb4pex5vsknk084sn02r'
const grantOrganizationId = 'pho_org_00000000000000000000000001'
const grantProjectId = 'pho_prj_00000000000000000000000001'

// Staging's OAuth grant clients carry registeredAt, which production doesn't
// serve yet. Spread in, it satisfies both SDKs' types.
const registration = { registeredAt: timestamp }

const grant = withNewField({
  client: {
    ...registration,
    id: clientId,
    idHost: null,
    name: 'Acme Integration',
    privacyPolicyUrl: null,
    redirectHost: 'acme.example',
    source: 'developer_app',
    termsOfServiceUrl: null,
    verified: false,
    websiteUrl: 'https://acme.example'
  },
  createdAt: timestamp,
  id: grantId,
  organizationId: grantOrganizationId,
  projectScope: { mode: 'all' },
  scopes: ['account:read', 'project:read']
} satisfies Declared<ListOAuthGrantsOutput['grants'][number]>)

const grants = {
  grants: [
    grant,
    {
      ...grant,
      client: { ...grant.client, id: 'client_456', name: null },
      id: secondGrantId,
      projectScope: { mode: 'selected', projectIds: [grantProjectId] }
    }
  ],
  nextPageToken: 'grant-page-2'
} satisfies Declared<ListOAuthGrantsOutput>

const discoveryFetch = (resource = apiOrigin, authorizationServer = issuer) =>
  vi.fn<typeof globalThis.fetch>((input) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url === `${apiOrigin}/.well-known/oauth-protected-resource`) {
      return Promise.resolve(
        Response.json({
          authorization_servers: [authorizationServer],
          resource
        })
      )
    }
    if (
      url === `${authorizationServer}/.well-known/oauth-authorization-server`
    ) {
      return Promise.resolve(
        Response.json({
          authorization_endpoint: `${authorizationServer}/oauth2/authorize`,
          issuer: authorizationServer,
          token_endpoint: `${authorizationServer}/oauth2/token`
        })
      )
    }
    return Promise.resolve(new Response(null, { status: 404 }))
  })

interface OauthMocks {
  catalogScope: OauthCatalogScope
  createOauthClient: ReturnType<
    typeof vi.fn<OauthScope['createOrganizationOauthClient']>
  >
  deleteOauthClient: ReturnType<
    typeof vi.fn<OauthScope['deleteOrganizationOauthClient']>
  >
  getOauthClient: ReturnType<
    typeof vi.fn<OauthScope['getOrganizationOauthClient']>
  >
  listOAuthGrants: ReturnType<typeof vi.fn<OauthScope['listOAuthGrants']>>
  listOAuthScopes: ReturnType<
    typeof vi.fn<OauthCatalogScope['listOAuthScopes']>
  >
  listOauthClients: ReturnType<
    typeof vi.fn<OauthScope['listOrganizationOauthClients']>
  >
  rawGetOauthClient: ReturnType<
    typeof vi.fn<OauthRawScope['getOrganizationOauthClient']>
  >
  rawScope: OauthRawScope
  revokeOAuthGrant: ReturnType<typeof vi.fn<OauthScope['revokeOAuthGrant']>>
  rotateOauthClientSecret: ReturnType<
    typeof vi.fn<OauthScope['rotateOrganizationOauthClientSecret']>
  >
  scope: OauthScope
  updateOauthClient: ReturnType<
    typeof vi.fn<OauthScope['updateOrganizationOauthClient']>
  >
}

const oauthMocks = (): OauthMocks => {
  const createOauthClient = vi.fn<OauthScope['createOrganizationOauthClient']>(
    () => Promise.resolve(createdClientFixture)
  )
  const rotateOauthClientSecret = vi.fn<
    OauthScope['rotateOrganizationOauthClientSecret']
  >(() =>
    Promise.resolve({
      secret: plaintextSecret
    } satisfies Declared<RotateOrganizationOauthClientSecretOutput>)
  )
  const deleteOauthClient = vi.fn<OauthScope['deleteOrganizationOauthClient']>(
    () => Promise.resolve(undefined)
  )
  const getOauthClient = vi.fn<OauthScope['getOrganizationOauthClient']>(() =>
    Promise.resolve(oauthClientFixture)
  )
  const listOauthClients = vi.fn<OauthScope['listOrganizationOauthClients']>(
    () =>
      Promise.resolve({
        oauthClients: [oauthClientFixture]
      } satisfies Declared<ListOrganizationOauthClientsOutput>)
  )
  const listOAuthGrants = vi.fn<OauthScope['listOAuthGrants']>(() =>
    Promise.resolve(grants)
  )
  const revokeOAuthGrant = vi.fn<OauthScope['revokeOAuthGrant']>(() =>
    Promise.resolve(undefined)
  )
  const listOAuthScopes = vi.fn<OauthCatalogScope['listOAuthScopes']>(() =>
    Promise.resolve(scopeCatalog)
  )
  const updateOauthClient = vi.fn<OauthScope['updateOrganizationOauthClient']>(
    () => Promise.resolve(oauthClientFixture)
  )
  const rawGetOauthClient = vi.fn<OauthRawScope['getOrganizationOauthClient']>(
    () =>
      Promise.resolve({
        data: oauthClientFixture,
        headers: new Headers({ etag: oauthClientEtag }),
        requestId: 'request_oauth_client',
        status: 200
      })
  )
  return {
    catalogScope: { listOAuthScopes },
    createOauthClient,
    deleteOauthClient,
    getOauthClient,
    listOAuthGrants,
    listOAuthScopes,
    listOauthClients,
    rawGetOauthClient,
    rawScope: { getOrganizationOauthClient: rawGetOauthClient },
    revokeOAuthGrant,
    rotateOauthClientSecret,
    scope: {
      createOrganizationOauthClient: createOauthClient,
      deleteOrganizationOauthClient: deleteOauthClient,
      getOrganizationOauthClient: getOauthClient,
      listOAuthGrants,
      listOrganizationOauthClients: listOauthClients,
      revokeOAuthGrant,
      rotateOrganizationOauthClientSecret: rotateOauthClientSecret,
      updateOrganizationOauthClient: updateOauthClient
    },
    updateOauthClient
  }
}

const createInvoke = async (
  overrides: Parameters<typeof cliInvoker>[2] = {}
) => {
  const authenticated = await createAuthenticatedConfig(
    'user_ada',
    overrides.baseUrl === undefined
      ? undefined
      : new URL(overrides.baseUrl).origin
  )
  const mocks = oauthMocks()
  const options = {
    oauthCatalogScope: mocks.catalogScope,
    oauthRawScope: mocks.rawScope,
    oauthScope: mocks.scope,
    ...overrides
  }
  return {
    invoke: cliInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      options
    ),
    invokeText: terminalInvoker(
      authenticated.configDirectory,
      asProjectScope({}),
      options
    ),
    mocks
  }
}

describe('OAuth CLI', () => {
  test('lists the live scopes through the typed public endpoint', async () => {
    const { invoke, mocks } = await createInvoke({ baseUrl: apiOrigin })

    const result = await invoke(['account', 'oauth', 'scope', 'list'])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(scopeCatalog)
    expect(mocks.listOAuthScopes).toHaveBeenCalledWith({}, undefined)
  })

  test('leaves the DESCRIPTION column out when no scope has a description', async () => {
    const { invokeText } = await createInvoke()

    const result = await invokeText(['account', 'oauth', 'scope', 'list'])

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toBe(['SCOPE', ...supportedScopes, ''].join('\n'))
  })

  test('lists the names and descriptions of the scopes', async () => {
    const { invoke, invokeText, mocks } = await createInvoke()
    mocks.listOAuthScopes.mockResolvedValue(describedScopes)

    const json = await invoke(['account', 'oauth', 'scope', 'list'])
    const text = await invokeText(['account', 'oauth', 'scope', 'list'])

    expect(json.exitCodes).toEqual([])
    expect(JSON.parse(json.stdout)).toEqual(describedScopes)
    expect(text.exitCodes).toEqual([])
    expect(text.stdout).toBe(
      [
        'SCOPE         DESCRIPTION',
        'openid        —',
        'account:read  View account profile.',
        'project:read  View non-sensitive project settings.',
        ''
      ].join('\n')
    )
  })

  test('opens a discovered authorization request for an owned client', async () => {
    const browserLauncher = vi.fn(() => Promise.resolve())
    const fetch = discoveryFetch()
    const { invoke, mocks } = await createInvoke({
      baseUrl: apiOrigin,
      browserLauncher,
      fetch
    })

    const result = await invoke(['org', 'oauth-client', 'authorize', clientId])

    expect(result.exitCodes).toEqual([])
    const payload = JSON.parse(result.stdout) as {
      authorization: {
        authorizationUrl: string
        clientId: string
        issuer: string
        nonce: string
        opened: boolean
        redirectUri: string
        scopes: string[]
        state: string
      }
    }
    expect(payload.authorization).toMatchObject({
      clientId,
      issuer,
      opened: true,
      redirectUri: 'https://acme.example/callback',
      scopes: ['openid', 'account:read', 'project:read']
    })
    expect(payload.authorization.nonce).toHaveLength(43)
    expect(payload.authorization.state).toHaveLength(43)

    const authorizationUrl = new URL(payload.authorization.authorizationUrl)
    expect(authorizationUrl.origin + authorizationUrl.pathname).toBe(
      `${issuer}/oauth2/authorize`
    )
    expect(Object.fromEntries(authorizationUrl.searchParams)).toMatchObject({
      client_id: clientId,
      nonce: payload.authorization.nonce,
      redirect_uri: 'https://acme.example/callback',
      response_type: 'code',
      scope: 'openid account:read project:read',
      state: payload.authorization.state
    })
    expect(browserLauncher).toHaveBeenCalledWith(
      payload.authorization.authorizationUrl
    )
    expect(fetch.mock.calls).toHaveLength(2)
    for (const [input, init] of fetch.mock.calls) {
      expect(new Request(input, init).headers.has('photon-version')).toBe(false)
    }
    expect(mocks.getOauthClient).toHaveBeenCalledWith(
      {
        path: { clientId, organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
  })

  test('prints an authorization URL without opening a browser', async () => {
    const browserLauncher = vi.fn(() => Promise.resolve())
    const { invoke, mocks } = await createInvoke({
      baseUrl: apiOrigin,
      browserLauncher,
      fetch: discoveryFetch()
    })
    mocks.getOauthClient.mockResolvedValueOnce(twoRedirectClient)

    const printed = await invoke([
      'org',
      'oauth-client',
      'authorize',
      clientId,
      '--redirect-uri',
      'http://localhost:3000/callback',
      '--scope',
      'account:read',
      '--no-browser'
    ])
    expect(JSON.parse(printed.stdout)).toMatchObject({
      authorization: {
        clientId,
        opened: false,
        redirectUri: 'http://localhost:3000/callback',
        scopes: ['openid', 'account:read']
      }
    })
    expect(browserLauncher).not.toHaveBeenCalled()
  })

  test('asks which redirect URI to use when the client has more than one', async () => {
    const browserLauncher = vi.fn(() => Promise.resolve())
    const { invoke, mocks } = await createInvoke({
      baseUrl: apiOrigin,
      browserLauncher,
      fetch: discoveryFetch()
    })
    mocks.getOauthClient.mockResolvedValueOnce(twoRedirectClient)

    const result = await invoke(['org', 'oauth-client', 'authorize', clientId])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: `OAuth client ${clientId} has 2 redirect URIs, so pass --redirect-uri with the one to use: https://acme.example/callback, http://localhost:3000/callback.`
      }
    })
    expect(result.exitCodes).toEqual([2])
    expect(browserLauncher).not.toHaveBeenCalled()
  })

  test('prints the authorization URL with a warning when the browser cannot open it', async () => {
    const browserLauncher = vi.fn(() => Promise.reject(new Error('no browser')))
    const { invoke } = await createInvoke({
      baseUrl: apiOrigin,
      browserLauncher,
      fetch: discoveryFetch()
    })

    const result = await invoke(['org', 'oauth-client', 'authorize', clientId])

    expect(result.exitCodes).toEqual([])
    const { authorization } = JSON.parse(result.stdout) as {
      authorization: { authorizationUrl: string; opened: boolean }
    }
    expect(authorization.opened).toBe(false)
    expect(browserLauncher).toHaveBeenCalledWith(authorization.authorizationUrl)
    expect(result.stderr).toContain(
      'The browser could not be opened. Open the authorization URL manually.'
    )
  })

  test('draws a new state and nonce for every authorization request', async () => {
    const authorize = async () => {
      const { invoke } = await createInvoke({
        baseUrl: apiOrigin,
        fetch: discoveryFetch()
      })
      const result = await invoke([
        'org',
        'oauth-client',
        'authorize',
        clientId,
        '--no-browser'
      ])
      const { authorization } = JSON.parse(result.stdout) as {
        authorization: { nonce: string; state: string }
      }
      return [authorization.nonce, authorization.state]
    }

    const values = [...(await authorize()), ...(await authorize())]

    expect(new Set(values).size).toBe(4)
  })

  test('rejects scopes missing from the live catalogue', async () => {
    const { invoke, mocks } = await createInvoke({
      baseUrl: apiOrigin,
      fetch: discoveryFetch()
    })
    mocks.listOAuthScopes.mockResolvedValueOnce({
      scopes: [{ description: null, name: 'openid' }]
    })

    const rejected = await invoke([
      'org',
      'oauth-client',
      'authorize',
      clientId,
      '--scope',
      'account:read',
      '--no-browser'
    ])
    expect(JSON.parse(rejected.stdout)).toMatchObject({
      error: {
        code: 'OAUTH_SCOPE_UNAVAILABLE',
        detail: 'Unavailable scopes: account:read.'
      }
    })
    expect(rejected.exitCodes).toEqual([1])
  })

  test('compares requested scopes with the names in the catalogue', async () => {
    const { invoke, mocks } = await createInvoke({
      baseUrl: apiOrigin,
      fetch: discoveryFetch()
    })
    mocks.listOAuthScopes.mockResolvedValue(describedScopes)
    const authorize = (scope: string) =>
      invoke([
        'org',
        'oauth-client',
        'authorize',
        clientId,
        '--scope',
        scope,
        '--no-browser'
      ])

    const printed = await authorize('project:read')
    expect(printed.exitCodes).toEqual([])
    expect(JSON.parse(printed.stdout)).toMatchObject({
      authorization: { scopes: ['openid', 'project:read'] }
    })

    mocks.listOAuthScopes.mockResolvedValue({
      scopes: [{ description: null, name: 'openid' }]
    })
    const rejected = await authorize('account:read')
    expect(JSON.parse(rejected.stdout)).toMatchObject({
      error: {
        code: 'OAUTH_SCOPE_UNAVAILABLE',
        detail: 'Unavailable scopes: account:read.'
      }
    })
    expect(rejected.exitCodes).toEqual([1])
  })

  test("lists and views clients as the API's responses", async () => {
    const { invoke, mocks } = await createInvoke()

    const listed = await invoke(['org', 'oauth-client', 'list'])
    expect(JSON.parse(listed.stdout)).toEqual({
      oauthClients: [oauthClientFixture]
    })
    expect(mocks.listOauthClients).toHaveBeenCalledWith(
      { path: { organizationId: 'pho_org_00000000000000000000000001' } },
      undefined
    )

    const viewed = await invoke(['org', 'oauth-client', 'view', clientId])
    expect(JSON.parse(viewed.stdout)).toEqual(oauthClientFixture)
    expect(mocks.getOauthClient).toHaveBeenCalledWith(
      {
        path: { clientId, organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
  })

  test('creates a client with repeatable redirect URIs and scopes', async () => {
    const { invoke, mocks } = await createInvoke()

    const result = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      ' Acme Integration ',
      '--description',
      ' Connects Acme to Photon ',
      '--redirect-uri',
      'https://acme.example/callback',
      '--redirect-uri',
      'http://localhost:3000/callback',
      '--scope',
      'account:read',
      '--scope',
      'project:read'
    ])

    expect(result.exitCodes).toEqual([])
    expect(JSON.parse(result.stdout)).toEqual(createdClientFixture)
    expect(mocks.createOauthClient).toHaveBeenCalledWith(
      {
        body: {
          description: 'Connects Acme to Photon',
          name: 'Acme Integration',
          redirectUris: twoRedirectClient.redirectUris,
          scopes: ['account:read', 'project:read']
        },
        headers: { idempotencyKey: expect.stringMatching(UUID_PATTERN) },
        path: { organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
    expect(result.stderr).toContain('cannot be retrieved again')
    expect(result.stderr).not.toContain(plaintextSecret)
  })

  test('shows the secret Photon issues with a new client', async () => {
    const { invokeText } = await createInvoke()

    const result = await invokeText([
      'org',
      'oauth-client',
      'create',
      '--name',
      'Acme Integration',
      '--redirect-uri',
      'https://acme.example/callback'
    ])

    expect(result.exitCodes).toEqual([])
    expect(result.stdout).toContain(plaintextSecret)
    expect(result.stdout).toContain(clientId)
    expect(result.stderr).toContain('cannot be retrieved again')
  })

  test('takes --default-redirect-uri only to warn that it has no effect', async () => {
    const { invoke, mocks } = await createInvoke()
    const warning =
      'Warning: --default-redirect-uri has no effect: Photon keeps no default redirect URI.'

    const created = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'Acme Integration',
      '--redirect-uri',
      'https://acme.example/callback',
      '--default-redirect-uri',
      'https://acme.example/callback'
    ])
    const updated = await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--default-redirect-uri',
      'https://acme.example/callback'
    ])

    expect(created.exitCodes).toEqual([])
    expect(created.stderr).toContain(warning)
    expect(mocks.createOauthClient.mock.calls[0]?.[0].body).toEqual({
      name: 'Acme Integration',
      redirectUris: ['https://acme.example/callback'],
      scopes: []
    })
    expect(updated.stderr).toContain(warning)
  })

  test('fails an update that passes only --default-redirect-uri and points to --redirect-uri', async () => {
    const { invoke, mocks } = await createInvoke()
    const warning =
      'Warning: --default-redirect-uri has no effect: Photon keeps no default redirect URI.'

    const updated = await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--default-redirect-uri',
      'https://acme.example/callback'
    ])
    const renamed = await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--name',
      'Acme Integration',
      '--default-redirect-uri',
      'https://acme.example/callback'
    ])

    expect(updated.exitCodes).toEqual([2])
    expect(updated.stderr).toContain(warning)
    expect(JSON.parse(updated.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail:
          'This update has nothing to change. To change the redirect URIs, pass the full set with --redirect-uri, once per URI.',
        next: [
          {
            description: 'See the redirect URIs the OAuth client has now',
            run: `${CLI_NAME} org oauth-client view ${clientId}`
          }
        ]
      }
    })
    expect(renamed.exitCodes).toEqual([])
    expect(mocks.updateOauthClient).toHaveBeenCalledTimes(1)
    expect(mocks.updateOauthClient.mock.calls[0]?.[0].body).toEqual({
      name: 'Acme Integration'
    })
  })

  test('rejects unsafe or repeated redirect URIs before HTTP', async () => {
    const { invoke, mocks } = await createInvoke()

    for (const args of [
      ['--redirect-uri', 'http://example.com/callback'],
      [
        '--redirect-uri',
        'https://acme.example/callback',
        '--redirect-uri',
        'https://acme.example/callback'
      ]
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: each case verifies an independent CLI invocation.
      const result = await invoke([
        'org',
        'oauth-client',
        'create',
        '--name',
        'Invalid client',
        ...args
      ])
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code: 'ARGUMENT_VALIDATION' }
      })
      expect(result.exitCodes).toEqual([2])
    }
    expect(mocks.createOauthClient).not.toHaveBeenCalled()
  })

  test('accepts an IPv6 loopback redirect URI', async () => {
    const { invoke, mocks } = await createInvoke()
    const redirectUri = 'http://[::1]:3000/callback'

    const result = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'IPv6 client',
      '--redirect-uri',
      redirectUri
    ])

    expect(result.exitCodes).toEqual([])
    expect(mocks.createOauthClient).toHaveBeenCalledWith(
      {
        body: {
          name: 'IPv6 client',
          redirectUris: [redirectUri],
          scopes: []
        },
        headers: { idempotencyKey: expect.stringMatching(UUID_PATTERN) },
        path: { organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
  })

  test('updates fields, clears metadata, and replaces redirect URIs', async () => {
    const { invoke, mocks } = await createInvoke()

    const result = await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--name',
      'Updated client',
      '--clear-description',
      '--clear-scopes',
      '--redirect-uri',
      'https://new.example/callback'
    ])

    expect(result.exitCodes).toEqual([])
    expect(mocks.updateOauthClient).toHaveBeenCalledWith(
      {
        body: {
          description: null,
          name: 'Updated client',
          redirectUris: ['https://new.example/callback'],
          scopes: []
        },
        headers: { 'if-match': oauthClientEtag },
        path: { clientId, organizationId: 'pho_org_00000000000000000000000001' }
      },
      { headers: expect.any(Headers) }
    )
    const updateOptions = mocks.updateOauthClient.mock.calls[0]?.[1]
    expect(new Headers(updateOptions?.headers).get('if-match')).toBe(
      oauthClientEtag
    )
    expect(mocks.rawGetOauthClient).toHaveBeenCalledWith(
      {
        path: { clientId, organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
  })

  test('rejects missing and weak ETags before updating a client', async () => {
    const { invoke, mocks } = await createInvoke()

    for (const headers of [new Headers(), new Headers({ etag: 'W/"weak"' })]) {
      mocks.rawGetOauthClient.mockResolvedValueOnce({
        data: oauthClientFixture,
        headers,
        requestId: 'request_oauth_client',
        status: 200
      })
      // biome-ignore lint/performance/noAwaitInLoops: each case verifies an independent CLI invocation.
      const result = await invoke([
        'org',
        'oauth-client',
        'update',
        clientId,
        '--name',
        'Rejected update'
      ])

      expect(JSON.parse(result.stdout)).toMatchObject({
        error: {
          code: 'OAUTH_PROTOCOL_ERROR',
          detail: 'The OAuth client response did not include a strong ETag.'
        }
      })
      expect(result.exitCodes).toEqual([1])
    }
    expect(mocks.updateOauthClient).not.toHaveBeenCalled()
  })

  test('keeps the code of a stale client update', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.updateOauthClient.mockRejectedValueOnce(
      new ApiError('stale client', {
        body: { code: 'OAUTH_CLIENT_PRECONDITION_FAILED' },
        headers: new Headers(),
        operationId: 'updateOauthClient',
        status: 412
      })
    )

    const result = await invoke([
      'org',
      'oauth-client',
      'update',
      clientId,
      '--name',
      'Stale update'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'OAUTH_CLIENT_PRECONDITION_FAILED',
        problem: { status: 412 }
      }
    })
    expect(result.exitCodes).toEqual([1])
  })

  test('cancels or force-deletes a client', async () => {
    const prompts: string[] = []
    const { invoke, mocks } = await createInvoke({
      confirm: (message) => {
        prompts.push(message)
        return Promise.resolve(false)
      }
    })

    const cancelled = await invoke(['org', 'oauth-client', 'delete', clientId])
    expect(cancelled.stdout).toBe('')
    expect(mocks.deleteOauthClient).not.toHaveBeenCalled()
    expect(prompts).toHaveLength(1)

    const deleted = await invoke([
      'org',
      'oauth-client',
      'delete',
      clientId,
      '--yes'
    ])
    expect(JSON.parse(deleted.stdout)).toEqual({ clientId, deleted: true })
    expect(mocks.deleteOauthClient).toHaveBeenCalledWith(
      {
        path: { clientId, organizationId: 'pho_org_00000000000000000000000001' }
      },
      undefined
    )
  })

  test.each([
    [['delete', clientId], 'deleteOauthClient'],
    [['secret', 'rotate', clientId], 'rotateOauthClientSecret']
  ] as const)(
    "writes the organization into the rerun of %j when it didn't come from --org",
    async (args, mutation) => {
      const { invoke, mocks } = await createInvoke()

      const result = await invoke(['org', 'oauth-client', ...args])

      expect(result.exitCodes).toEqual([2])
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: {
          code: 'CONFIRMATION_REQUIRED',
          next: [
            {
              description: 'Run it again with --yes',
              run: `${CLI_NAME} org oauth-client ${args.join(' ')} --json --org pho_org_00000000000000000000000001 --yes`
            }
          ]
        }
      })
      expect(mocks[mutation]).not.toHaveBeenCalled()
    }
  )

  test('rotates the client secret, and with --emergency stops the current one now', async () => {
    const { invoke, mocks } = await createInvoke()
    const path = {
      clientId,
      organizationId: 'pho_org_00000000000000000000000001'
    }

    const rotated = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--yes'
    ])
    expect(JSON.parse(rotated.stdout)).toEqual({ secret: plaintextSecret })
    expect(mocks.rotateOauthClientSecret).toHaveBeenLastCalledWith(
      {
        body: { expirePreviousSecretIn: 3600 },
        headers: { idempotencyKey: expect.stringMatching(UUID_PATTERN) },
        path
      },
      undefined
    )
    expect(rotated.stderr).toContain('cannot be retrieved again')
    expect(rotated.stderr).not.toContain(plaintextSecret)

    await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--emergency',
      '--yes'
    ])
    expect(mocks.rotateOauthClientSecret).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { expirePreviousSecretIn: 0 } }),
      undefined
    )
  })

  test('keeps the current secret working for --expire-previous-secret-in seconds, and names the flag when its value is refused', async () => {
    const { invoke, invokeText, mocks } = await createInvoke()
    const rotate = ['org', 'oauth-client', 'secret', 'rotate', clientId]

    const asked = await invoke([
      ...rotate,
      '--expire-previous-secret-in',
      '86400'
    ])
    expect(asked.exitCodes).toEqual([2])
    expect(JSON.parse(asked.stdout)).toMatchObject({
      error: {
        code: 'CONFIRMATION_REQUIRED',
        detail:
          "The current secret keeps working for one day. Photon can't ask because --json is set."
      }
    })
    expect(mocks.rotateOauthClientSecret).not.toHaveBeenCalled()

    const rotated = await invokeText([
      ...rotate,
      '--expire-previous-secret-in',
      '86400',
      '--yes'
    ])
    expect(rotated.exitCodes).toEqual([])
    expect(mocks.rotateOauthClientSecret).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { expirePreviousSecretIn: 86_400 } }),
      undefined
    )
    expect(rotated.stdout).toContain('works for one day')

    await invoke([...rotate, '--expire-previous-secret-in', '0', '--yes'])
    expect(mocks.rotateOauthClientSecret).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { expirePreviousSecretIn: 0 } }),
      undefined
    )
    expect(mocks.rotateOauthClientSecret).toHaveBeenCalledTimes(2)

    for (const value of ['604801', '-1', '1.5', 'soon', '']) {
      // biome-ignore lint/performance/noAwaitInLoops: each value is a separate run.
      const refused = await invoke([
        ...rotate,
        `--expire-previous-secret-in=${value}`,
        '--yes'
      ])
      expect(refused.exitCodes).toEqual([2])
      expect(JSON.parse(refused.stdout)).toMatchObject({
        error: {
          code: 'ARGUMENT_VALIDATION',
          detail:
            '--expire-previous-secret-in must be a whole number of seconds from 0 to 604800 (seven days).',
          next: [
            { description: 'Run the command with --help for valid options.' }
          ]
        }
      })
    }
    const both = await invoke([
      ...rotate,
      '--emergency',
      '--expire-previous-secret-in',
      '60',
      '--yes'
    ])
    expect(both.exitCodes).toEqual([2])
    expect(JSON.parse(both.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail:
          'Give --emergency or --expire-previous-secret-in, not both: --emergency is --expire-previous-secret-in 0.'
      }
    })
    expect(mocks.rotateOauthClientSecret).toHaveBeenCalledTimes(2)
  })

  test('shows the secret hint and the previous secret on the client', async () => {
    const { invokeText } = await createInvoke()

    const viewed = await invokeText(['org', 'oauth-client', 'view', clientId])

    expect(viewed.exitCodes).toEqual([])
    expect(viewed.stdout).toContain('…c0ffee')
    expect(viewed.stdout).toContain(
      '…beef00, works until 2026-08-07T05:24:09.000Z'
    )
  })

  test("names this build's command in an argument error's help hint", async () => {
    const { invoke } = await createInvoke()

    const result = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      'secret_old',
      '--yes'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'ARGUMENT_VALIDATION',
        detail: 'Unexpected argument: secret_old',
        next: [
          {
            description: 'See the valid options',
            run: `${CLI_NAME} org oauth-client secret rotate --help`
          }
        ]
      }
    })
    expect(result.exitCodes).toEqual([2])
  })

  test('keeps the step an invalid idempotency key brings', async () => {
    const { invoke, mocks } = await createInvoke()

    const result = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--idempotency-key',
      'bad key',
      '--yes'
    ])

    expect(JSON.parse(result.stdout).error.next).toEqual([
      {
        description:
          'Use a stable key for one logical request, or omit --idempotency-key to generate one.'
      }
    ])
    expect(result.exitCodes).toEqual([2])
    expect(mocks.rotateOauthClientSecret).not.toHaveBeenCalled()
  })

  test('reports the API problem when Photon refuses a rotation', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.rotateOauthClientSecret.mockRejectedValueOnce(
      new ApiError('conflict', {
        body: {
          code: 'OAUTH_SECRET_CREATION_CONFLICT',
          status: 409,
          title: 'OAuth Secret Creation Conflict'
        },
        headers: new Headers(),
        operationId: 'rotateOrganizationOauthClientSecret',
        status: 409
      })
    )

    const rotated = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--yes'
    ])

    const conflict = JSON.parse(rotated.stdout).error
    expect(conflict).toMatchObject({
      code: 'OAUTH_SECRET_CREATION_CONFLICT',
      message: 'OAuth Secret Creation Conflict'
    })
    expect(conflict).not.toHaveProperty('next')
    expect(rotated.exitCodes).toEqual([1])
  })

  test('points the removed secret commands to their replacements', async () => {
    const { invoke, mocks } = await createInvoke()

    for (const [from, to] of [
      [['org', 'oauth-client', 'secret', 'list'], 'org oauth-client view'],
      [['account', 'oauth', 'secret', 'list'], 'org oauth-client view'],
      [['org', 'oauth-client', 'secret', 'view'], 'org oauth-client view'],
      [['account', 'oauth', 'secret', 'view'], 'org oauth-client view'],
      [
        ['org', 'oauth-client', 'secret', 'create'],
        'org oauth-client secret rotate'
      ],
      [
        ['account', 'oauth', 'secret', 'create'],
        'org oauth-client secret rotate'
      ]
    ] as const) {
      // biome-ignore lint/performance/noAwaitInLoops: each case verifies an independent CLI invocation.
      const result = await invoke([...from, clientId])
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: {
          code: 'COMMAND_MOVED',
          next: [
            {
              description: 'Use the new command',
              run: `${CLI_NAME} ${to} ${clientId} --json`
            }
          ]
        }
      })
      expect(result.exitCodes).toEqual([2])
    }
    expect(mocks.getOauthClient).not.toHaveBeenCalled()
    expect(mocks.rotateOauthClientSecret).not.toHaveBeenCalled()
  })

  test('does not mark an unusable issued secret as retryable', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.createOauthClient.mockResolvedValueOnce({
      ...createdClientFixture,
      secret: ''
    })
    mocks.rotateOauthClientSecret.mockResolvedValueOnce({ secret: '' })

    const results = [
      await invoke([
        'org',
        'oauth-client',
        'create',
        '--name',
        'Acme Integration',
        '--redirect-uri',
        'https://acme.example/callback'
      ]),
      await invoke([
        'org',
        'oauth-client',
        'secret',
        'rotate',
        clientId,
        '--yes'
      ])
    ]

    for (const result of results) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code: 'OAUTH_PROTOCOL_ERROR', retryable: false }
      })
      expect(result.exitCodes).toEqual([1])
    }
  })

  test('rejects a secret with control characters before anything prints', async () => {
    const { invoke, mocks } = await createInvoke()
    const unsafeSecret = `${plaintextSecret}\u001b[31m\u202e`
    mocks.createOauthClient.mockResolvedValueOnce({
      ...createdClientFixture,
      secret: unsafeSecret
    })
    mocks.rotateOauthClientSecret.mockResolvedValueOnce({
      secret: unsafeSecret
    } satisfies Declared<RotateOrganizationOauthClientSecretOutput>)

    const results = [
      await invoke([
        'org',
        'oauth-client',
        'create',
        '--name',
        'Acme Integration',
        '--redirect-uri',
        'https://acme.example/callback'
      ]),
      await invoke([
        'org',
        'oauth-client',
        'secret',
        'rotate',
        clientId,
        '--yes'
      ])
    ]

    for (const result of results) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: { code: 'OAUTH_PROTOCOL_ERROR', retryable: false }
      })
      expect(result.stdout + result.stderr).not.toContain(plaintextSecret)
      expect(result.stderr).not.toContain('Save this OAuth client secret')
      expect(result.exitCodes).toEqual([1])
    }
  })

  test('reports a secret whose plaintext was already delivered', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.createOauthClient.mockResolvedValueOnce({
      ...createdClientFixture,
      secret: null
    })
    mocks.rotateOauthClientSecret.mockResolvedValueOnce({
      secret: null
    } satisfies Declared<RotateOrganizationOauthClientSecretOutput>)

    const results = [
      await invoke([
        'org',
        'oauth-client',
        'create',
        '--name',
        'Acme Integration',
        '--redirect-uri',
        'https://acme.example/callback'
      ]),
      await invoke([
        'org',
        'oauth-client',
        'secret',
        'rotate',
        clientId,
        '--yes'
      ])
    ]

    for (const result of results) {
      expect(JSON.parse(result.stdout)).toMatchObject({
        error: {
          code: 'OAUTH_SECRET_NOT_DELIVERED',
          next: [
            {
              description: 'Replace it',
              run: `${CLI_NAME} org oauth-client secret rotate ${clientId}`
            }
          ],
          retryable: false
        }
      })
      expect(result.stderr).toBe('')
      expect(result.exitCodes).toEqual([1])
    }
  })

  test('reuses one idempotency key when a request is retried after a token refresh', async () => {
    const mocks = oauthMocks()
    mocks.createOauthClient.mockRejectedValueOnce(
      new ApiError('unauthorized', {
        body: { code: 'UNAUTHORIZED' },
        headers: new Headers(),
        operationId: 'createOrganizationOauthClient',
        status: 401
      })
    )
    mocks.rotateOauthClientSecret.mockRejectedValueOnce(
      new ApiError('unauthorized', {
        body: { code: 'UNAUTHORIZED' },
        headers: new Headers(),
        operationId: 'rotateOrganizationOauthClientSecret',
        status: 401
      })
    )
    const tokenManager = {
      getAccessToken: vi.fn(() => Promise.resolve('access-token')),
      refreshAfterUnauthorized: vi.fn(() => Promise.resolve('rotated-token'))
    }
    const service = new OauthService({
      apiOrigin,
      catalog: mocks.catalogScope,
      rawScope: mocks.rawScope,
      request: new AuthenticatedRequest({ tokenManager }),
      scope: mocks.scope
    })

    await service.createClient('pho_org_00000000000000000000000001', {
      name: 'Acme Integration',
      redirectUris: ['https://acme.example/callback'],
      scopes: []
    })
    await service.rotateClientSecret(
      'pho_org_00000000000000000000000001',
      clientId,
      3600
    )

    expect(tokenManager.refreshAfterUnauthorized).toHaveBeenCalledTimes(2)
    const keys = [
      mocks.createOauthClient.mock.calls.map(
        ([input]) => input.headers?.idempotencyKey
      ),
      mocks.rotateOauthClientSecret.mock.calls.map(
        ([input]) => input.headers?.idempotencyKey
      )
    ]
    for (const [first, second, ...rest] of keys) {
      expect(first).toMatch(UUID_PATTERN)
      expect(second).toBe(first)
      expect(rest).toEqual([])
    }
  })

  test('honours --idempotency-key for client creation and secret rotation', async () => {
    const { invoke, mocks } = await createInvoke()

    const created = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'Acme Integration',
      '--redirect-uri',
      'https://acme.example/callback',
      '--idempotency-key',
      'client-create-1'
    ])
    expect(created.exitCodes).toEqual([])
    expect(mocks.createOauthClient.mock.calls[0]?.[0].headers).toEqual({
      idempotencyKey: 'client-create-1'
    })

    const rotated = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--idempotency-key',
      'secret-rotate-1',
      '--yes'
    ])
    expect(rotated.exitCodes).toEqual([])
    expect(mocks.rotateOauthClientSecret.mock.calls[0]?.[0].headers).toEqual({
      idempotencyKey: 'secret-rotate-1'
    })

    const invalid = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--idempotency-key',
      'has spaces',
      '--yes'
    ])
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(invalid.exitCodes).toEqual([2])
    expect(mocks.rotateOauthClientSecret).toHaveBeenCalledOnce()
  })

  test('names the idempotency key to retry with after an uncertain request', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.createOauthClient.mockRejectedValueOnce(
      new TransportError('connection reset')
    )
    mocks.rotateOauthClientSecret.mockRejectedValueOnce(
      new ApiError('unavailable', {
        body: { code: 'UPSTREAM_UNAVAILABLE' },
        headers: new Headers(),
        operationId: 'rotateOrganizationOauthClientSecret',
        status: 503
      })
    )

    const client = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'Acme Integration',
      '--redirect-uri',
      'https://acme.example/callback'
    ])
    const clientKey =
      mocks.createOauthClient.mock.calls[0]?.[0].headers?.idempotencyKey
    expect(JSON.parse(client.stdout)).toMatchObject({
      error: {
        code: 'API_CONNECTION_ERROR',
        idempotencyKey: clientKey,
        next: [
          {
            description: `Retry the same command with --idempotency-key ${clientKey}`
          }
        ]
      }
    })

    const secret = await invoke([
      'org',
      'oauth-client',
      'secret',
      'rotate',
      clientId,
      '--idempotency-key',
      'secret-rotate-uncertain',
      '--yes'
    ])
    const {
      error: { next }
    } = JSON.parse(secret.stdout) as {
      error: { next: { description: string }[] }
    }
    expect(next[0]?.description).toContain(
      '--idempotency-key secret-rotate-uncertain'
    )
    expect(secret.stderr).not.toContain(plaintextSecret)
    expect(secret.stdout).not.toContain(plaintextSecret)
  })

  test('keeps the code of an OAuth quota failure', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.createOauthClient.mockRejectedValueOnce(
      new ApiError('quota', {
        body: { code: 'OAUTH_CLIENT_QUOTA_EXCEEDED' },
        headers: new Headers(),
        operationId: 'createOauthClient',
        status: 409
      })
    )

    const result = await invoke([
      'org',
      'oauth-client',
      'create',
      '--name',
      'Quota client',
      '--redirect-uri',
      'https://quota.example/callback'
    ])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'OAUTH_CLIENT_QUOTA_EXCEEDED',
        problem: { status: 409 },
        retryable: false
      }
    })
    expect(result.exitCodes).toEqual([1])
  })
})

const CONNECTION = ['account', 'oauth', 'connection']

describe('account oauth connection', () => {
  test("lists the account's OAuth grants a page at a time", async () => {
    const { invoke, mocks } = await createInvoke()

    const listed = await invoke([
      ...CONNECTION,
      'list',
      '--limit',
      '25',
      '--page-token',
      'grant-page-1'
    ])

    expect(listed.exitCodes).toEqual([])
    expect(JSON.parse(listed.stdout)).toEqual(grants)
    expect(mocks.listOAuthGrants).toHaveBeenCalledWith(
      { query: { pageSize: 25, pageToken: 'grant-page-1' } },
      undefined
    )
  })

  test('prints each grant with its application and projects, and the next page', async () => {
    const { invokeText } = await createInvoke()

    const listed = await invokeText([...CONNECTION, 'list', '--limit', '2'])

    expect(listed.exitCodes).toEqual([])
    expect(listed.stdout).toContain('GRANT ID')
    expect(listed.stdout).toMatch(
      new RegExp(
        `${grantId}\\s+Acme Integration\\s+${clientId}\\s+account:read, project:read\\s+all`,
        'u'
      )
    )
    expect(listed.stdout).toMatch(
      new RegExp(
        `${secondGrantId}\\s+—\\s+client_456\\s+account:read, project:read\\s+${grantProjectId}`,
        'u'
      )
    )
    expect(listed.stderr).toContain(
      `More results: ${CLI_NAME} account oauth connection list --no-color --limit 2 --page-token grant-page-2`
    )
  })

  test('still takes --after, warning with --page-token first', async () => {
    const { invoke, mocks } = await createInvoke()

    const listed = await invoke([
      ...CONNECTION,
      'list',
      '--after',
      'grant-page-1'
    ])

    expect(listed.exitCodes).toEqual([])
    expect(listed.stderr).toContain(
      `Warning: "${CLI_NAME} account oauth connection list --after" is now "${CLI_NAME} account oauth connection list --page-token".`
    )
    expect(mocks.listOAuthGrants).toHaveBeenCalledWith(
      { query: { pageSize: 30, pageToken: 'grant-page-1' } },
      undefined
    )
  })

  test('refuses a page larger than the API serves before HTTP', async () => {
    const { invoke, mocks } = await createInvoke()

    const result = await invoke([...CONNECTION, 'list', '--limit', '101'])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(result.exitCodes).toEqual([2])
    expect(mocks.listOAuthGrants).not.toHaveBeenCalled()
  })

  test('revokes a connection by its grant ID', async () => {
    const { invoke, mocks } = await createInvoke()

    const invalid = await invoke([
      ...CONNECTION,
      'revoke',
      'connect_app_123',
      '--yes'
    ])
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      error: { code: 'ARGUMENT_VALIDATION' }
    })
    expect(invalid.exitCodes).toEqual([2])
    expect(mocks.revokeOAuthGrant).not.toHaveBeenCalled()

    const revoked = await invoke([...CONNECTION, 'revoke', grantId, '--yes'])
    expect(revoked.exitCodes).toEqual([])
    expect(JSON.parse(revoked.stdout)).toEqual({ grantId, revoked: true })
    expect(mocks.revokeOAuthGrant).toHaveBeenCalledWith(
      { path: { grantId } },
      undefined
    )
  })

  test('asks before revoking a connection', async () => {
    const { invoke, mocks } = await createInvoke()

    const result = await invoke([...CONNECTION, 'revoke', grantId])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: 'CONFIRMATION_REQUIRED' }
    })
    expect(result.exitCodes).toEqual([2])
    expect(mocks.revokeOAuthGrant).not.toHaveBeenCalled()
  })

  test('keeps the code of a missing grant', async () => {
    const { invoke, mocks } = await createInvoke()
    mocks.revokeOAuthGrant.mockRejectedValueOnce(
      new ApiError('missing grant', {
        body: { code: 'NOT_FOUND' },
        headers: new Headers(),
        operationId: 'revokeOAuthGrant',
        status: 404
      })
    )

    const result = await invoke([...CONNECTION, 'revoke', grantId, '--yes'])

    expect(JSON.parse(result.stdout)).toMatchObject({
      error: {
        code: 'NOT_FOUND',
        problem: { code: 'NOT_FOUND', status: 404 }
      }
    })
    expect(result.exitCodes).toEqual([1])
  })
})
