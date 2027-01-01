import { randomBytes } from 'node:crypto'
import type { RetryContext } from '@photon-ai/api'
import {
  createInternalServices,
  type InternalCommandServices,
  type InternalServiceOptions
} from '#internal'
import type { Photon } from '#sdk-operations'
import { type AccountScope, AccountService } from '../account/service.ts'
import { ApiService } from '../api/service.ts'
import { AccountServiceKeyInput } from '../auth/account-service-key.ts'
import { AuthenticatedRequest } from '../auth/authenticated-request.ts'
import {
  type BearerCredentialProvider,
  EnvironmentBearerCredentialProvider,
  StoredBearerCredentialProvider
} from '../auth/credential-provider.ts'
import { type PollClock, systemPollClock } from '../auth/device-flow.ts'
import { type EnvironmentKey, environmentKey } from '../auth/environment-key.ts'
import {
  type AccountServiceKeyVerifier,
  AuthLifecycleService
} from '../auth/lifecycle-service.ts'
import { type MfaQrRenderer, renderTerminalQr } from '../auth/mfa-qr.ts'
import {
  AuthRepository,
  type AuthRepositoryOptions
} from '../auth/storage/repository.ts'
import { TokenManager } from '../auth/token-manager.ts'
import type { DeviceAuthScope } from '../auth/types.ts'
import type { ApiVersion } from '../core/api-version.ts'
import {
  type BrowserLauncher,
  browserCountdown,
  launchBrowser
} from '../core/browser.ts'
import { type HttpTraceSource, registerSecret } from '../core/http-debug.ts'
import {
  CliInput,
  type ConfirmationHandler,
  type ReadableInput,
  type SelectionHandler
} from '../core/input.ts'
import { CliOutput, type WritableOutput } from '../core/output.ts'
import { retryNotice } from '../core/retry-notice.ts'
import {
  type OauthCatalogScope,
  type OauthRawScope,
  type OauthScope,
  OauthService
} from '../oauth/service.ts'
import { MemoryOperationRepository } from '../operation/memory-repository.ts'
import {
  type OperationJournal,
  OperationRepository
} from '../operation/repository.ts'
import { OperationService } from '../operation/service.ts'
import { OrganizationContextRepository } from '../organization/context-repository.ts'
import { OrganizationContextService } from '../organization/context-service.ts'
import {
  type OrganizationScope,
  OrganizationService
} from '../organization/service.ts'
import { TenDlcService } from '../organization/ten-dlc-service.ts'
import { ProjectContextService } from '../project/context-service.ts'
import { ProjectFolderRepository } from '../project/folder-repository.ts'
import {
  type ProjectOrganizationRawScope,
  type ProjectRawScope,
  type ProjectScope,
  ProjectService,
  type ProjectTolerantScope
} from '../project/service.ts'
import {
  type TelemetryScope,
  TelemetryService
} from '../project/telemetry-service.ts'
import { type VoiceScope, VoiceService } from '../project/voice-service.ts'
import { TelemetryControl } from '../telemetry/control.ts'
import type { TelemetryOptions } from '../telemetry/run.ts'
import { type UpdateDependencies, UpdateService } from '../update/service.ts'
import {
  createPhotonTransport,
  type PhotonTransportOptions
} from './photon-transport.ts'
import { TargetNotice } from './target-notice.ts'

export interface PhotonServiceOptions
  extends AuthRepositoryOptions,
    InternalServiceOptions,
    PhotonTransportOptions {
  accountScope?: AccountScope
  accountServiceKeyVerifier?: AccountServiceKeyVerifier
  browserLauncher?: BrowserLauncher
  clock?: PollClock
  color: boolean
  /** `--color` was given, which beats `NO_COLOR` and its kin. */
  colorExplicit?: boolean
  confirm?: ConfirmationHandler
  // The folder whose .photon/project.json (or its nearest parent's) selects
  // the project. Defaults to the process's working directory.
  cwd?: string
  deviceScope?: DeviceAuthScope
  json: boolean
  mfaQr?: MfaQrRenderer
  noInput?: boolean
  oauthCatalogScope?: OauthCatalogScope
  oauthRawScope?: OauthRawScope
  oauthScope?: OauthScope
  organizationId?: string
  organizationRawScope?: ProjectOrganizationRawScope
  organizationScope?: OrganizationScope
  projectId?: string
  projectRawScope?: ProjectRawScope
  projectScope?: ProjectScope
  random?: () => number
  /** Cryptographically random bytes, for values such as OAuth state. */
  randomBytes?: (size: number) => Buffer
  select?: SelectionHandler
  setExitCode?: (exitCode: number) => void
  signal?: AbortSignal
  stderr?: WritableOutput
  stdin?: ReadableInput
  stdout?: WritableOutput
  /** How this build sends usage events; none sends nothing. */
  telemetry?: TelemetryOptions
  telemetryScope?: TelemetryScope
  updateDependencies?: UpdateDependencies
  voiceScope?: VoiceScope
}

export interface PhotonCommandServices {
  account: AccountService
  /** The signed-in SDK client that generated commands call. */
  api: ApiService
  auth: AuthLifecycleService
  browser: {
    countdown: (tick: (secondsRemaining: number) => void) => Promise<void>
    open: BrowserLauncher
  }
  /** Developer OpenTelemetry traces, which `project telemetry` reads. */
  developerTelemetry: TelemetryService
  input: CliInput
  // Internal-only commands' services: empty in production builds.
  internal: InternalCommandServices
  mfaQr: MfaQrRenderer
  now: () => number
  oauth: OauthService
  operations: OperationService
  organizationContext: OrganizationContextService
  organizations: OrganizationService
  output: CliOutput
  projectContext: ProjectContextService
  projects: ProjectService
  randomBytes: (size: number) => Buffer
  rawApiVersion: ApiVersion
  setExitCode: (exitCode: number) => void
  targetNotice: Pick<TargetNotice, 'beforeWrite'>
  telemetry: TelemetryControl
  tenDlc: TenDlcService
  update: UpdateService
  voice: VoiceService
}

// What src/internal/services.ts builds the internal-only services from.
export interface InternalServiceContext {
  account: AccountService
  options: PhotonServiceOptions
  organizationScope: OrganizationScope
  photon: Photon
  projectScope: ProjectScope
  request: AuthenticatedRequest
}

export interface PhotonExtensions {
  photon: PhotonCommandServices
  [key: string]: unknown
}

const createOutput = (
  options: PhotonServiceOptions,
  apiVersion: ApiVersion,
  httpTrace: HttpTraceSource | undefined
): CliOutput =>
  new CliOutput({
    apiVersion,
    color: options.color,
    ...(options.colorExplicit === undefined
      ? {}
      : { colorExplicit: options.colorExplicit }),
    debug: options.debug ?? false,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(httpTrace === undefined ? {} : { httpTrace }),
    json: options.json,
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(options.stdout === undefined ? {} : { stdout: options.stdout })
  })

const createRepository = (
  options: PhotonServiceOptions,
  apiOrigin: string
): AuthRepository =>
  new AuthRepository({
    apiOrigin,
    ...(options.configDirectory === undefined
      ? {}
      : { configDirectory: options.configDirectory }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.secureBackend === undefined
      ? {}
      : { secureBackend: options.secureBackend })
  })

const effectivePollClock = (clock: PollClock | undefined): PollClock =>
  clock ?? systemPollClock

const createTenDlcService = (
  options: PhotonServiceOptions,
  account: AccountService,
  scope: OrganizationScope
): TenDlcService =>
  new TenDlcService({
    account,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    scope,
    ...(options.signal === undefined ? {} : { signal: options.signal })
  })

const createDeveloperTelemetryService = (
  options: PhotonServiceOptions,
  request: AuthenticatedRequest,
  projects: TelemetryScope
): TelemetryService =>
  new TelemetryService({
    request,
    scope: options.telemetryScope ?? projects,
    ...(options.signal === undefined ? {} : { signal: options.signal })
  })

const createInput = (
  options: PhotonServiceOptions,
  targetNotice: TargetNotice
): CliInput =>
  new CliInput({
    beforeQuestion: () => targetNotice.beforeQuestion(),
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    ...(options.env === undefined ? {} : { env: options.env }),
    json: options.json,
    noInput: options.noInput ?? false,
    ...(options.select === undefined ? {} : { select: options.select }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.stderr === undefined ? {} : { stderr: options.stderr }),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    ...(options.stdout === undefined ? {} : { stdout: options.stdout })
  })

const effectiveMfaQr = (renderer: MfaQrRenderer | undefined): MfaQrRenderer =>
  renderer ?? renderTerminalQr

const createAccountServiceKeyInput = (
  options: PhotonServiceOptions
): AccountServiceKeyInput =>
  new AccountServiceKeyInput({
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin })
  })

interface AccountServiceDependencies {
  account: AccountScope
  apiOrigin: string
  environmentKey: EnvironmentKey | undefined
  fetch: typeof globalThis.fetch | undefined
  repository: AuthRepository
  request: AuthenticatedRequest
  warning: (message: string) => void
}

const createAccountService = (
  options: PhotonServiceOptions,
  dependencies: AccountServiceDependencies
): AccountService =>
  new AccountService({
    account: dependencies.account,
    apiOrigin: dependencies.apiOrigin,
    ...(dependencies.environmentKey === undefined
      ? {}
      : { environmentKey: dependencies.environmentKey }),
    ...(dependencies.fetch === undefined ? {} : { fetch: dependencies.fetch }),
    repository: dependencies.repository,
    request: dependencies.request,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    warning: dependencies.warning
  })

// The list's answer isn't used, so a slow one doesn't hold up the login.
const SIGN_IN_ORGANIZATIONS_TIMEOUT_MS = 5000

// A new sign-in reads the account and the organizations in one attempt each, so
// a failed read prints no retry notice and leaves the login's output as it is.
const signInScopes = (
  options: PhotonServiceOptions,
  createApiClient: ReturnType<typeof createPhotonTransport>['createApiClient'],
  credentialProvider: BearerCredentialProvider
): { account: AccountScope; organizations: OrganizationScope } => {
  const client = {
    getBearer: () => credentialProvider.getBearer(),
    retry: false
  } as const
  return {
    account: options.accountScope ?? createApiClient(client).account,
    organizations:
      options.organizationScope ??
      createApiClient({
        ...client,
        timeoutMs: SIGN_IN_ORGANIZATIONS_TIMEOUT_MS
      }).organizations
  }
}

const createAuthenticatedRequest = (
  credentialProvider: BearerCredentialProvider,
  signal: AbortSignal | undefined
): AuthenticatedRequest =>
  new AuthenticatedRequest({
    credentialProvider,
    ...(signal === undefined ? {} : { signal })
  })

const createOauthService = (
  options: PhotonServiceOptions,
  request: AuthenticatedRequest,
  defaultCatalog: OauthCatalogScope,
  defaultRawScope: OauthRawScope,
  defaultScope: OauthScope,
  apiOrigin: string,
  fetch: typeof globalThis.fetch | undefined
): OauthService =>
  new OauthService({
    apiOrigin,
    catalog: options.oauthCatalogScope ?? defaultCatalog,
    ...(fetch === undefined ? {} : { fetch }),
    rawScope: options.oauthRawScope ?? defaultRawScope,
    request,
    scope: options.oauthScope ?? defaultScope,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs })
  })

const createProjectContext = (
  options: PhotonServiceOptions,
  repository: AuthRepository,
  folder: ProjectFolderRepository,
  apiKey: EnvironmentKey | undefined
): ProjectContextService =>
  new ProjectContextService({
    authRepository: repository,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(apiKey === undefined ? {} : { environmentKey: apiKey }),
    ...(options.projectId === undefined
      ? {}
      : { explicitProjectId: options.projectId }),
    folder
  })

const createOrganizationService = (
  options: PhotonServiceOptions,
  request: AuthenticatedRequest,
  scope: OrganizationScope,
  fetch: typeof globalThis.fetch | undefined
): OrganizationService =>
  new OrganizationService({
    ...(fetch === undefined ? {} : { fetch }),
    request,
    scope,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs })
  })

const createOrganizationContext = (
  options: PhotonServiceOptions,
  repository: AuthRepository,
  apiOrigin: string,
  organizations: OrganizationService,
  folder: ProjectFolderRepository,
  apiKey: EnvironmentKey | undefined
): OrganizationContextService =>
  new OrganizationContextService({
    authRepository: repository,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(apiKey === undefined ? {} : { environmentKey: apiKey }),
    ...(options.organizationId === undefined
      ? {}
      : { explicitOrganizationId: options.organizationId }),
    folder,
    // Two are enough to tell one organization from several.
    listOrganizationIds: async () => {
      const { nextPageToken, organizations: listed } = await organizations.list(
        { limit: 2 }
      )
      return {
        ...(nextPageToken === undefined ? {} : { nextPageToken }),
        organizationIds: listed.map(({ organizationId }) => organizationId)
      }
    },
    ...(options.now === undefined ? {} : { now: options.now }),
    repository: new OrganizationContextRepository({
      apiOrigin,
      configDirectory: repository.paths.configDirectory
    })
  })

const createProjectService = (
  options: PhotonServiceOptions,
  request: AuthenticatedRequest,
  defaultRawScope: ProjectRawScope,
  defaultOrganizationRawScope: ProjectOrganizationRawScope,
  scope: ProjectScope,
  defaultTolerantScope: ProjectTolerantScope,
  organizationScope: OrganizationScope,
  fetch: typeof globalThis.fetch | undefined
): ProjectService =>
  new ProjectService({
    clock: effectivePollClock(options.clock),
    ...(fetch === undefined ? {} : { fetch }),
    organizationRawScope:
      options.organizationRawScope ?? defaultOrganizationRawScope,
    organizationScope,
    ...(options.random === undefined ? {} : { random: options.random }),
    rawScope: options.projectRawScope ?? defaultRawScope,
    request,
    scope,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
    tolerantScope: options.projectScope ?? defaultTolerantScope
  })

const createUpdateService = (
  options: PhotonServiceOptions,
  fetch: typeof globalThis.fetch,
  output: CliOutput
): UpdateService =>
  new UpdateService({
    ...options.updateDependencies,
    env: options.env ?? process.env,
    fetch,
    progress: (message) => output.progress(message),
    showOutput: !options.json,
    ...(options.signal === undefined ? {} : { signal: options.signal })
  })

interface CredentialDependencies {
  apiKey: EnvironmentKey | undefined
  apiOrigin: string
  device: DeviceAuthScope
  repository: AuthRepository
}

// A key from the environment wins over the stored sign-in, which it leaves
// untouched.
const createCredentialProvider = (
  options: PhotonServiceOptions,
  { apiKey, apiOrigin, device, repository }: CredentialDependencies
): BearerCredentialProvider => {
  if (apiKey !== undefined) {
    registerSecret(apiKey.secret)
    return new EnvironmentBearerCredentialProvider(apiKey)
  }
  return new StoredBearerCredentialProvider({
    apiOrigin,
    repository,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    tokenManager: new TokenManager({
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      device,
      repository,
      ...(options.now === undefined ? {} : { now: options.now }),
      ...(options.signal === undefined ? {} : { signal: options.signal })
    })
  })
}

interface JournalDependencies {
  apiKey: EnvironmentKey | undefined
  apiOrigin: string
  repository: AuthRepository
  warning: (message: string) => void
}

// A run with a key from the environment writes nothing to disk, so its
// journal lives in memory.
const createOperationJournal = (
  options: PhotonServiceOptions,
  { apiKey, apiOrigin, repository, warning }: JournalDependencies
): OperationJournal =>
  apiKey === undefined
    ? new OperationRepository({
        apiOrigin,
        authRepository: repository,
        ...(options.now === undefined ? {} : { now: options.now }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        warning
      })
    : new MemoryOperationRepository({ apiOrigin, key: apiKey })

const createTelemetryControl = (
  options: PhotonServiceOptions
): TelemetryControl =>
  new TelemetryControl({
    canSend: options.telemetry?.destination !== undefined,
    configDirectory: options.configDirectory,
    env: options.env ?? process.env
  })

export const createPhotonCommandServices = (
  options: PhotonServiceOptions
): PhotonCommandServices => {
  const {
    apiOrigin,
    apiVersion,
    createApiClient,
    createApiFetch,
    fetch,
    httpTrace
  } = createPhotonTransport(options)
  const output = createOutput(options, apiVersion, httpTrace)
  const warning = (message: string): void => output.warning(message)
  const repository = createRepository(options, apiOrigin)
  const device =
    options.deviceScope ?? createApiClient({ retry: false }).auth.device
  const apiKey = environmentKey(options.env ?? process.env)
  const credentialProvider = createCredentialProvider(options, {
    apiKey,
    apiOrigin,
    device,
    repository
  })
  const authenticatedRequest = createAuthenticatedRequest(
    credentialProvider,
    options.signal
  )
  const onRetry = (retry: RetryContext): void =>
    output.waitNotice(retryNotice(retry))
  const authenticatedPhoton = createApiClient({
    getBearer: () => credentialProvider.getBearer(),
    onRetry
  })
  const browserLauncher = options.browserLauncher ?? launchBrowser
  const organizationScope =
    options.organizationScope ?? authenticatedPhoton.organizations
  const accountService = createAccountService(options, {
    account: options.accountScope ?? authenticatedPhoton.account,
    apiOrigin,
    environmentKey: apiKey,
    fetch,
    repository,
    request: authenticatedRequest,
    warning
  })
  const signIn = signInScopes(options, createApiClient, credentialProvider)
  const signInAccountService = createAccountService(options, {
    account: signIn.account,
    apiOrigin,
    environmentKey: apiKey,
    fetch,
    repository,
    request: authenticatedRequest,
    warning: () => undefined
  })
  const auth = new AuthLifecycleService({
    accountService,
    accountServiceKeyInput: createAccountServiceKeyInput(options),
    accountServiceKeyVerifier:
      options.accountServiceKeyVerifier ??
      (async (credential) =>
        await createApiClient({
          getBearer: () => credential,
          retry: false
        }).account.get(
          {},
          options.signal === undefined ? undefined : { signal: options.signal }
        )),
    apiOrigin,
    browserLauncher,
    device,
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(apiKey === undefined ? {} : { environmentKey: apiKey }),
    output,
    repository,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    signInAccountService,
    signInOrganizations: createOrganizationService(
      options,
      authenticatedRequest,
      signIn.organizations,
      fetch
    )
  })
  const oauth = createOauthService(
    options,
    authenticatedRequest,
    createApiClient({ retry: false }).auth,
    authenticatedPhoton.raw.organizations,
    { ...authenticatedPhoton.account, ...organizationScope },
    apiOrigin,
    fetch
  )
  const organizations = createOrganizationService(
    options,
    authenticatedRequest,
    organizationScope,
    fetch
  )
  const folder = new ProjectFolderRepository({
    apiOrigin,
    cwd: options.cwd
  })
  const organizationContext = createOrganizationContext(
    options,
    repository,
    apiOrigin,
    organizations,
    folder,
    apiKey
  )
  const projectContext = createProjectContext(
    options,
    repository,
    folder,
    apiKey
  )
  const projectScope = options.projectScope ?? authenticatedPhoton.projects
  const projects = createProjectService(
    options,
    authenticatedRequest,
    authenticatedPhoton.raw.projects,
    authenticatedPhoton.raw.organizations,
    projectScope,
    createApiClient({
      getBearer: () => credentialProvider.getBearer(),
      onRetry,
      strictResponseValidation: false
    }).projects,
    organizationScope,
    fetch
  )
  const targetNotice = new TargetNotice({
    organizationContext,
    output,
    projectContext,
    projects
  })
  const input = createInput(options, targetNotice)
  const internal = createInternalServices({
    account: accountService,
    options,
    organizationScope,
    photon: authenticatedPhoton,
    projectScope,
    request: authenticatedRequest
  })
  const tenDlc = createTenDlcService(options, accountService, organizationScope)
  const developerTelemetry = createDeveloperTelemetryService(
    options,
    authenticatedRequest,
    authenticatedPhoton.projects
  )
  const voice = new VoiceService({
    request: authenticatedRequest,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    scope: options.voiceScope ?? authenticatedPhoton.projects.platforms
  })
  const api = new ApiService({
    anonymousApi: createApiClient({ onRetry }),
    api: authenticatedPhoton,
    clock: effectivePollClock(options.clock),
    fetch: createApiFetch({
      getBearer: () => credentialProvider.getBearer()
    }),
    request: authenticatedRequest,
    ...(options.signal === undefined ? {} : { signal: options.signal })
  })
  const operations = new OperationService({
    account: accountService,
    api: async (intent, idempotencyKey) =>
      await (await import('../commands/api/run.ts')).replayApi(
        api,
        intent,
        idempotencyKey
      ),
    beforeWrite: (intent) => targetNotice.beforeWrite(intent),
    generated: async (intent, idempotencyKey, updateRemoteOperationId) =>
      await (await import('../commands/generated-run.ts')).replayGenerated(
        api,
        intent,
        idempotencyKey,
        updateRemoteOperationId
      ),
    internal,
    messageSend: async (intent, idempotencyKey, updateRemoteOperationId) =>
      await (await import('../commands/project/message/run.ts')).sendToHandle(
        api,
        intent,
        idempotencyKey,
        true,
        updateRemoteOperationId
      ),
    ...(options.now === undefined ? {} : { now: options.now }),
    organizationContext,
    organizations,
    projectContext,
    projects,
    repository: createOperationJournal(options, {
      apiKey,
      apiOrigin,
      repository,
      warning
    }),
    tenDlc,
    voice,
    warning
  })

  return {
    account: accountService,
    api,
    auth,
    browser: {
      countdown: async (tick) =>
        await browserCountdown(tick, {
          clock: effectivePollClock(options.clock),
          seconds: 5,
          ...(options.signal === undefined ? {} : { signal: options.signal })
        }),
      open: browserLauncher
    },
    developerTelemetry,
    input,
    internal,
    mfaQr: effectiveMfaQr(options.mfaQr),
    now: options.now ?? Date.now,
    oauth,
    operations,
    organizationContext,
    organizations,
    output,
    projectContext,
    projects,
    randomBytes: options.randomBytes ?? randomBytes,
    rawApiVersion: apiVersion,
    setExitCode:
      options.setExitCode ??
      ((exitCode) => {
        process.exitCode = exitCode
      }),
    targetNotice,
    telemetry: createTelemetryControl(options),
    tenDlc,
    update: createUpdateService(options, fetch, output),
    voice
  }
}
