import type { GeneratedWrite } from '../generated-command.ts'

// The writes in the API contract, as `photon api` matches a request to one.
// `pnpm generate:commands` writes the table (src/commands/generated/
// routes.gen.ts) with the rule the generated writes use, so a raw call asks
// first and is journaled, or not, the way the operation's generated command
// is.

export type ApiRouteMethod = 'delete' | 'patch' | 'post' | 'put'

export interface ApiRoute
  extends Pick<GeneratedWrite, 'confirm' | 'journal' | 'unrecorded'> {
  readonly method: ApiRouteMethod
  readonly operationId: string
  /** The contract's path template, such as `/v1/projects/{id}/spaces`. */
  readonly path: string
}

const PATH_PARAMETER = /^\{.+\}$/u

// Whether the template's segments are literal (true) or parameters.
const literalsOf = (template: readonly string[]): boolean[] =>
  template.map((segment) => !PATH_PARAMETER.test(segment))

// A literal segment wins over a parameter at the first place they differ.
const moreSpecific = (
  candidate: readonly boolean[],
  best: readonly boolean[]
): boolean => {
  const index = candidate.findIndex((literal, at) => literal !== best[at])
  return index !== -1 && candidate[index] === true
}

/**
 * The write a request goes to: the route with the request's method whose
 * template the path fits, a literal segment before a parameter, as OpenAPI
 * matches a concrete path before a templated one. undefined when no route
 * fits.
 */
export const routeFor = (
  routes: readonly ApiRoute[],
  method: string,
  pathname: string
): ApiRoute | undefined => {
  const segments = pathname.split('/')
  let best: { literals: boolean[]; route: ApiRoute } | undefined
  for (const route of routes) {
    const template = route.path.split('/')
    if (route.method !== method || template.length !== segments.length) {
      continue
    }
    const literals = literalsOf(template)
    const fits = template.every((segment, index) =>
      literals[index] ? segment === segments[index] : segments[index] !== ''
    )
    if (fits && (best === undefined || moreSpecific(literals, best.literals))) {
      best = { literals, route }
    }
  }
  return best?.route
}
