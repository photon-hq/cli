import { describe, expect, test } from 'vitest'
import { type ApiRoute, routeFor } from '../src/commands/api/route.ts'
import { apiRoutes } from '../src/commands/generated/routes.gen.ts'

const route = (
  method: ApiRoute['method'],
  path: string,
  operationId: string
): ApiRoute => ({ confirm: true, journal: 'none', method, operationId, path })

const ROUTES = [
  route('patch', '/v1/widgets/{widgetId}', 'updateWidget'),
  route('patch', '/v1/widgets/current', 'updateCurrentWidget'),
  route('delete', '/v1/widgets/{widgetId}', 'deleteWidget'),
  route('post', '/v1/{group}/widgets/{widgetId}', 'moveWidget'),
  route('post', '/v1/gadgets/{gadgetId}/parts', 'addPart')
]

const matched = (
  routes: readonly ApiRoute[],
  method: string,
  path: string
): string | undefined => routeFor(routes, method, path)?.operationId

describe('routeFor', () => {
  test('matches a path to the write with its method and a template it fits', () => {
    expect(matched(ROUTES, 'patch', '/v1/widgets/pho_wgt_1')).toBe(
      'updateWidget'
    )
    expect(matched(ROUTES, 'delete', '/v1/widgets/pho_wgt_1')).toBe(
      'deleteWidget'
    )
    expect(matched(ROUTES, 'put', '/v1/widgets/pho_wgt_1')).toBeUndefined()
  })

  test('takes a literal segment before a parameter, wherever the routes are listed', () => {
    expect(matched(ROUTES, 'patch', '/v1/widgets/current')).toBe(
      'updateCurrentWidget'
    )
    expect(matched([...ROUTES].reverse(), 'patch', '/v1/widgets/current')).toBe(
      'updateCurrentWidget'
    )
  })

  test('matches no template with more or fewer segments, or an empty parameter', () => {
    expect(matched(ROUTES, 'patch', '/v1/widgets')).toBeUndefined()
    expect(matched(ROUTES, 'patch', '/v1/widgets/')).toBeUndefined()
    expect(matched(ROUTES, 'patch', '/v1/widgets/a/b')).toBeUndefined()
    expect(matched(ROUTES, 'post', '/v1/gadgets//parts')).toBeUndefined()
  })

  test('matches the committed table, where a literal path and a template share a method', () => {
    const profiles = '/v1/projects/pho_prj_1/platforms/voice/profiles'
    expect(matched(apiRoutes, 'patch', `${profiles}/default`)).toBe(
      'updateDefaultVoiceProfile'
    )
    expect(matched(apiRoutes, 'patch', `${profiles}/pho_vpr_1`)).toBe(
      'updateVoiceProfile'
    )
    expect(matched(apiRoutes, 'post', '/v1/organizations')).toBe(
      'createOrganization'
    )
  })
})
