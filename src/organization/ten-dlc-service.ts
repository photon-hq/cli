import { randomUUID } from 'node:crypto'
import type {
  CreateTenDlcBrandInput,
  CreateTenDlcBrandOutput,
  CreateTenDlcCampaignInput,
  CreateTenDlcCampaignOutput,
  GetTenDlcBrandOutput,
  GetTenDlcCampaignFeesOutput,
  GetTenDlcCampaignOutput,
  ListTenDlcBrandsOutput,
  ListTenDlcCampaignsOutput,
  ListTenDlcCampaignUseCasesOutput,
  PhotonNamespaces,
  ResubmitTenDlcCampaignInput,
  ResubmitTenDlcCampaignOutput,
  UpdateTenDlcBrandInput,
  UpdateTenDlcBrandOutput,
  UpdateTenDlcCampaignInput,
  UpdateTenDlcCampaignOutput
} from '#sdk-operations'
import type { AccountService } from '../account/service.ts'
import { type PollClock, systemPollClock } from '../auth/device-flow.ts'
import { CliError } from '../core/errors.ts'
import { pollUntilSettled } from '../core/poll.ts'
import { responseBody } from '../core/sdk-error.ts'
import {
  type TenDlcCampaignChange,
  type TenDlcCampaignListOptions,
  validateTenDlcCampaignEtag
} from './ten-dlc-campaign-validation.ts'
import type { JsonFields } from './ten-dlc-input.ts'
import type { TenDlcBrandUpdate } from './ten-dlc-validation.ts'

export type TenDlcScope = Partial<
  Pick<
    PhotonNamespaces['organizations'],
    | 'createTenDlcBrand'
    | 'createTenDlcCampaign'
    | 'resubmitTenDlcCampaign'
    | 'getTenDlcBrand'
    | 'getTenDlcCampaign'
    | 'getTenDlcCampaignFees'
    | 'listTenDlcBrands'
    | 'listTenDlcCampaigns'
    | 'listTenDlcCampaignUseCases'
    | 'updateTenDlcBrand'
    | 'updateTenDlcCampaign'
  >
>

export interface TenDlcBrandListOptions {
  limit: number
  pageToken?: string
  status?: string
}

interface TenDlcServiceOptions {
  account: AccountService
  clock?: PollClock
  scope: TenDlcScope
  signal?: AbortSignal
}

type TenDlcCampaignMutationOutput =
  | ResubmitTenDlcCampaignOutput
  | CreateTenDlcCampaignOutput
type PendingTenDlcCampaignMutation = Extract<
  TenDlcCampaignMutationOutput,
  { status: 'pending' }
>

// A campaign now carries a top-level status too, so a pending answer is told
// apart by the retry delay only it carries, as the SDK's schema does.
const isPendingTenDlcCampaignMutation = (
  result: TenDlcCampaignMutationOutput
): result is PendingTenDlcCampaignMutation =>
  result.status === 'pending' && 'retryAfterSeconds' in result

// A campaign's etag goes in If-Match as a strong entity tag, quoted as the
// ETag response header returns it. A replayed journal record is checked here
// too, since earlier versions kept any etag.
const campaignIfMatch = (etag: string): string =>
  `"${validateTenDlcCampaignEtag(etag)}"`

const tenDlcProtocolError = (): CliError =>
  new CliError(
    'TEN_DLC_PROTOCOL_ERROR',
    'Photon returned an invalid 10DLC registration response.',
    {
      debugSafe: false,
      detail: 'The response did not match the safe 10DLC registration schema.',
      retryable: true
    }
  )

// 10DLC registrations belong to an organization. The brand and campaign writes
// pass the caller's JSON as SDK request bodies, and the API judges it.
export class TenDlcService {
  readonly #account: AccountService
  readonly #clock: PollClock
  readonly #scope: TenDlcScope
  readonly #signal: AbortSignal | undefined

  constructor(options: TenDlcServiceOptions) {
    this.#account = options.account
    this.#clock = options.clock ?? systemPollClock
    this.#scope = options.scope
    this.#signal = options.signal
  }

  async listTenDlcBrands(
    organizationId: string,
    options: TenDlcBrandListOptions
  ): Promise<NonNullable<ListTenDlcBrandsOutput>> {
    const list = this.#scope.listTenDlcBrands
    if (list === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (requestOptions) =>
          list(
            {
              path: { organizationId },
              query: {
                pageSize: options.limit,
                ...(options.pageToken === undefined
                  ? {}
                  : { pageToken: options.pageToken }),
                ...(options.status === undefined
                  ? {}
                  : { status: options.status })
              }
            },
            requestOptions
          ),
        { sensitive: 'response' }
      )
    )
  }

  async createTenDlcBrand(
    organizationId: string,
    profile: JsonFields,
    idempotencyKey: string = randomUUID()
  ): Promise<CreateTenDlcBrandOutput> {
    const create = this.#scope.createTenDlcBrand
    if (create === undefined) {
      throw tenDlcProtocolError()
    }
    return await this.#account.run(
      (options) =>
        create(
          {
            body: { profile } as unknown as CreateTenDlcBrandInput['body'],
            headers: { idempotencyKey },
            path: { organizationId }
          },
          options
        ),
      { idempotencyKey, sensitive: 'response' }
    )
  }

  async listTenDlcCampaigns(
    organizationId: string,
    options: TenDlcCampaignListOptions
  ): Promise<NonNullable<ListTenDlcCampaignsOutput>> {
    const list = this.#scope.listTenDlcCampaigns
    if (list === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (requestOptions) =>
          list(
            {
              path: { organizationId },
              query: {
                pageSize: options.limit,
                ...(options.brandId === undefined
                  ? {}
                  : { brandId: options.brandId }),
                ...(options.pageToken === undefined
                  ? {}
                  : { pageToken: options.pageToken }),
                ...(options.status === undefined
                  ? {}
                  : { status: options.status }),
                ...(options.useCases === undefined
                  ? {}
                  : { useCases: options.useCases.join(',') })
              }
            },
            requestOptions
          ),
        { sensitive: 'response' }
      )
    )
  }

  async getTenDlcCampaign(
    organizationId: string,
    campaignId: string
  ): Promise<NonNullable<GetTenDlcCampaignOutput>> {
    const get = this.#scope.getTenDlcCampaign
    if (get === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (options) =>
          get(
            {
              path: { campaignId, organizationId }
            },
            options
          ),
        { sensitive: 'response' }
      )
    )
  }

  async createTenDlcCampaign(
    organizationId: string,
    brandId: string,
    campaign: JsonFields,
    idempotencyKey: string = randomUUID()
  ): Promise<
    Exclude<CreateTenDlcCampaignOutput, PendingTenDlcCampaignMutation>
  > {
    const create = this.#scope.createTenDlcCampaign
    if (create === undefined) {
      throw tenDlcProtocolError()
    }
    const request = async (): Promise<CreateTenDlcCampaignOutput> =>
      await this.#account.run(
        (options) =>
          create(
            {
              body: campaign as unknown as CreateTenDlcCampaignInput['body'],
              headers: { idempotencyKey },
              path: { brandId, organizationId }
            },
            options
          ),
        { idempotencyKey, sensitive: 'response' }
      )
    return await pollUntilSettled({
      clock: this.#clock,
      initial: await request(),
      isPending: isPendingTenDlcCampaignMutation,
      poll: request,
      retryAfterSeconds: (result) =>
        isPendingTenDlcCampaignMutation(result)
          ? result.retryAfterSeconds
          : undefined,
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
  }

  async resubmitTenDlcCampaign(
    organizationId: string,
    campaignId: string,
    resubmission: TenDlcCampaignChange,
    idempotencyKey: string = randomUUID()
  ): Promise<
    Exclude<ResubmitTenDlcCampaignOutput, PendingTenDlcCampaignMutation>
  > {
    const resubmit = this.#scope.resubmitTenDlcCampaign
    if (resubmit === undefined) {
      throw tenDlcProtocolError()
    }
    const { etag, ...body } = resubmission
    const request = async (): Promise<ResubmitTenDlcCampaignOutput> =>
      await this.#account.run(
        (options) =>
          resubmit(
            {
              body: body as ResubmitTenDlcCampaignInput['body'],
              headers: { 'If-Match': campaignIfMatch(etag), idempotencyKey },
              path: { campaignId, organizationId }
            },
            options
          ),
        { idempotencyKey, sensitive: 'response' }
      )
    return await pollUntilSettled({
      clock: this.#clock,
      initial: await request(),
      isPending: isPendingTenDlcCampaignMutation,
      poll: request,
      retryAfterSeconds: (result) =>
        isPendingTenDlcCampaignMutation(result)
          ? result.retryAfterSeconds
          : undefined,
      ...(this.#signal === undefined ? {} : { signal: this.#signal })
    })
  }

  async updateTenDlcCampaign(
    organizationId: string,
    campaignId: string,
    update: TenDlcCampaignChange,
    idempotencyKey: string = randomUUID()
  ): Promise<UpdateTenDlcCampaignOutput> {
    const edit = this.#scope.updateTenDlcCampaign
    if (edit === undefined) {
      throw tenDlcProtocolError()
    }
    const { etag, ...patch } = update
    return await this.#account.run(
      (options) =>
        edit(
          {
            body: patch as UpdateTenDlcCampaignInput['body'],
            headers: { 'If-Match': campaignIfMatch(etag), idempotencyKey },
            path: { campaignId, organizationId }
          },
          options
        ),
      { idempotencyKey, sensitive: 'response' }
    )
  }

  async listTenDlcCampaignUseCases(
    organizationId: string
  ): Promise<NonNullable<ListTenDlcCampaignUseCasesOutput>> {
    const list = this.#scope.listTenDlcCampaignUseCases
    if (list === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (options) => list({ path: { organizationId } }, options),
        { sensitive: 'response' }
      )
    )
  }

  async getTenDlcBrand(
    organizationId: string,
    brandId: string
  ): Promise<NonNullable<GetTenDlcBrandOutput>> {
    const get = this.#scope.getTenDlcBrand
    if (get === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (options) => get({ path: { brandId, organizationId } }, options),
        { sensitive: 'response' }
      )
    )
  }

  async getTenDlcCampaignFees(
    organizationId: string
  ): Promise<NonNullable<GetTenDlcCampaignFeesOutput>> {
    const get = this.#scope.getTenDlcCampaignFees
    if (get === undefined) {
      throw tenDlcProtocolError()
    }
    return responseBody(
      await this.#account.run(
        (options) => get({ path: { organizationId } }, options),
        { sensitive: 'response' }
      )
    )
  }

  async updateTenDlcBrand(
    organizationId: string,
    brandId: string,
    update: TenDlcBrandUpdate,
    idempotencyKey: string = randomUUID()
  ): Promise<UpdateTenDlcBrandOutput> {
    const edit = this.#scope.updateTenDlcBrand
    if (edit === undefined) {
      throw tenDlcProtocolError()
    }
    return await this.#account.run(
      (options) =>
        edit(
          {
            body: update as unknown as UpdateTenDlcBrandInput['body'],
            headers: { idempotencyKey },
            path: { brandId, organizationId }
          },
          options
        ),
      { idempotencyKey, sensitive: 'response' }
    )
  }
}
