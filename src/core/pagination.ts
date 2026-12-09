import { CliError } from './errors.ts'

// The paging loop every list command shares: it asks for pages until it has
// `limit` items or the API has no next page, and refuses a page or token
// that breaks the protocol. A page may hold fewer items than asked for, even
// none, and its token still leads to the rest (AIP-158), so an empty page is
// followed too. After MAXIMUM_PAGINATION_PAGES pages it stops and returns the
// token, so the list can be continued with --page-token.

export const MAXIMUM_PAGINATION_LIMIT = 1000
export const MAXIMUM_PAGINATION_PAGES = 100

export interface PaginationOptions {
  limit: number
  pageToken?: string
}

export interface Page<Result> {
  items: Result[]
  nextPageToken?: string
}

export interface PaginationRequest<Result> extends PaginationOptions {
  maximumPageSize: number
  request: (
    pageSize: number,
    pageToken: string | undefined
  ) => Promise<Page<Result>>
}

export type PaginatedEnvelope<ItemKey extends string, Result> = {
  [Key in ItemKey]: Result[]
} & { nextPageToken?: string | undefined }

export interface PaginatedEnvelopeRequest<ItemKey extends string, Result>
  extends PaginationOptions {
  itemKey: ItemKey
  maximumPageSize: number
  request: (
    pageSize: number,
    pageToken: string | undefined
  ) => Promise<PaginatedEnvelope<ItemKey, Result>>
}

/** What a protocol error says about the records: "project" or "API". */
export interface PaginationProtocol {
  readonly error: (message: string) => CliError
  readonly subject: string
}

const assertLimit = (limit: number): void => {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new CliError(
      'ARGUMENT_VALIDATION',
      'The command contains invalid input.',
      { detail: 'Limit must be a positive integer.', exitCode: 2 }
    )
  }
  if (limit > MAXIMUM_PAGINATION_LIMIT) {
    throw new CliError(
      'ARGUMENT_VALIDATION',
      'The command contains invalid input.',
      {
        detail: `Limit cannot exceed ${MAXIMUM_PAGINATION_LIMIT.toString()}.`,
        exitCode: 2
      }
    )
  }
}

export const paginate = async <Result>(
  options: PaginationRequest<Result>,
  protocol: PaginationProtocol
): Promise<Page<Result>> => {
  assertLimit(options.limit)
  const items: Result[] = []
  const seenTokens = new Set<string>()
  const { pageToken: initialPageToken } = options
  let pageToken = initialPageToken
  let pagesFetched = 0

  while (items.length < options.limit) {
    if (pageToken !== undefined) {
      if (seenTokens.has(pageToken)) {
        throw protocol.error(
          `Photon returned a repeated ${protocol.subject} pagination token.`
        )
      }
      seenTokens.add(pageToken)
    }
    if (pagesFetched >= MAXIMUM_PAGINATION_PAGES) {
      break
    }
    const pageSize = Math.min(
      options.maximumPageSize,
      options.limit - items.length
    )
    // biome-ignore lint/performance/noAwaitInLoops: pagination requests are sequential by protocol.
    const page = await options.request(pageSize, pageToken)
    pagesFetched += 1
    if (page.items.length > pageSize) {
      throw protocol.error(
        `Photon returned more ${protocol.subject} records than requested.`
      )
    }
    items.push(...page.items)

    if (page.nextPageToken === undefined) {
      return { items }
    }
    pageToken = page.nextPageToken
  }

  return {
    items,
    ...(pageToken === undefined ? {} : { nextPageToken: pageToken })
  }
}

// The first item that matches, for a lookup the API has no direct read for.
// It reads full pages until one holds a match or none follows, with the same
// protocol checks as paginate, and refuses a list longer than
// MAXIMUM_PAGINATION_PAGES pages instead of reading forever.
export const findInPages = async <Result>(
  options: {
    match: (item: Result) => boolean
    pageSize: number
    request: (
      pageSize: number,
      pageToken: string | undefined
    ) => Promise<Page<Result>>
  },
  protocol: PaginationProtocol
): Promise<Result | undefined> => {
  const seenTokens = new Set<string>()
  let pageToken: string | undefined
  let pagesFetched = 0
  while (pagesFetched < MAXIMUM_PAGINATION_PAGES) {
    // biome-ignore lint/performance/noAwaitInLoops: pagination requests are sequential by protocol.
    const page = await options.request(options.pageSize, pageToken)
    pagesFetched += 1
    if (page.items.length > options.pageSize) {
      throw protocol.error(
        `Photon returned more ${protocol.subject} records than requested.`
      )
    }
    const found = page.items.find(options.match)
    if (found !== undefined || page.nextPageToken === undefined) {
      return found
    }
    if (seenTokens.has(page.nextPageToken)) {
      throw protocol.error(
        `Photon returned a repeated ${protocol.subject} pagination token.`
      )
    }
    seenTokens.add(page.nextPageToken)
    pageToken = page.nextPageToken
  }
  throw protocol.error(
    `Photon returned more than ${MAXIMUM_PAGINATION_PAGES.toString()} pages of ${protocol.subject} records.`
  )
}

// The API's envelope, with the items of every page fetched and the token for
// the page after them. Its other fields come from the last page.
export const paginateEnvelope = async <ItemKey extends string, Result>(
  options: PaginatedEnvelopeRequest<ItemKey, Result>,
  protocol: PaginationProtocol
): Promise<PaginatedEnvelope<ItemKey, Result>> => {
  let lastPage: object = {}
  const result = await paginate(
    {
      limit: options.limit,
      maximumPageSize: options.maximumPageSize,
      ...(options.pageToken === undefined
        ? {}
        : { pageToken: options.pageToken }),
      request: async (pageSize, pageToken) => {
        const response = await options.request(pageSize, pageToken)
        lastPage = response
        return {
          items: response[options.itemKey],
          ...(response.nextPageToken === undefined
            ? {}
            : { nextPageToken: response.nextPageToken })
        }
      }
    },
    protocol
  )
  const { nextPageToken: _lastPageToken, ...fields } = lastPage as {
    nextPageToken?: string
  }
  return (
    result.nextPageToken === undefined
      ? { ...fields, [options.itemKey]: result.items }
      : {
          ...lastPage,
          [options.itemKey]: result.items,
          nextPageToken: result.nextPageToken
        }
  ) as PaginatedEnvelope<ItemKey, Result>
}
