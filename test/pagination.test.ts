import { describe, expect, test, vi } from 'vitest'
import { CliError } from '../src/core/errors.ts'
import {
  MAXIMUM_PAGINATION_PAGES,
  type Page,
  type PaginationProtocol,
  paginate
} from '../src/core/pagination.ts'

const protocol: PaginationProtocol = {
  error: (message) => new CliError('PROJECT_PROTOCOL_ERROR', message),
  subject: 'test'
}

describe('paginate', () => {
  test('follows an empty page that has a next page token', async () => {
    const request = vi
      .fn<(pageSize: number, pageToken?: string) => Promise<Page<string>>>()
      .mockResolvedValueOnce({ items: [], nextPageToken: 'page_2' })
      .mockResolvedValueOnce({ items: ['a', 'b'] })

    await expect(
      paginate({ limit: 5, maximumPageSize: 5, request }, protocol)
    ).resolves.toEqual({ items: ['a', 'b'] })
    expect(request.mock.calls).toEqual([
      [5, undefined],
      [5, 'page_2']
    ])
  })

  test('returns the token of an empty last page when the page cap stops it', async () => {
    let pageNumber = 0
    const request = vi.fn(() => {
      pageNumber += 1
      return Promise.resolve<Page<string>>({
        items: [],
        nextPageToken: `page_${pageNumber.toString()}`
      })
    })

    await expect(
      paginate({ limit: 10, maximumPageSize: 10, request }, protocol)
    ).resolves.toEqual({
      items: [],
      nextPageToken: `page_${MAXIMUM_PAGINATION_PAGES.toString()}`
    })
    expect(request).toHaveBeenCalledTimes(MAXIMUM_PAGINATION_PAGES)
  })

  test('rejects a token repeated after an empty page', async () => {
    const request = vi.fn(() =>
      Promise.resolve<Page<string>>({ items: [], nextPageToken: 'repeated' })
    )

    await expect(
      paginate({ limit: 10, maximumPageSize: 10, request }, protocol)
    ).rejects.toMatchObject({
      code: 'PROJECT_PROTOCOL_ERROR',
      message: 'Photon returned a repeated test pagination token.'
    })
    expect(request).toHaveBeenCalledTimes(2)
  })
})
