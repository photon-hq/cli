import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { Contract } from '../scripts/commands/contract.ts'
import { handWritten } from '../scripts/commands/hand-written.ts'
import {
  coverageErrors,
  parityReport,
  removalErrors,
  staleFiles
} from '../scripts/commands/index.ts'
import { compareLock, lockOf } from '../scripts/commands/lock.ts'
import { type PlanInput, plan } from '../scripts/commands/model.ts'
import type {
  NameTable,
  NameTableEntry
} from '../scripts/commands/name-table.ts'
import { NAME_TABLE } from '../scripts/commands/name-table.ts'
import { fileNameErrors, renderFiles } from '../scripts/commands/render.ts'
import { publicSdkFunctions } from '../scripts/commands/sdk.ts'
import { CLI_NAME } from '../src/meta.ts'

// Fixture contracts for the generator's rules: the check and its gap
// reasons, the naming rule and its exceptions, reserved flags, collisions and
// the lock file.

type Json = Record<string, unknown>

const WIDGET_ID = '^pho_wgt_[0-7][0-9a-hjkmnp-tv-z]{25}$'

const json = (schema: Json): Json => ({
  content: { 'application/json': { schema } }
})
const object = (properties: Json): Json => ({ properties, type: 'object' })
const text = { type: 'string' }
const described = (name: string, schema: Json = text): Json => ({
  description: `The ${name}`,
  in: 'query',
  name,
  schema
})
const projectScope: Json = {
  in: 'path',
  name: 'id',
  required: true,
  schema: text
}
const widgetId: Json = {
  in: 'path',
  name: 'widgetId',
  required: true,
  schema: { pattern: WIDGET_ID, type: 'string' }
}
const paging: Json[] = [
  {
    description: 'Items per page',
    in: 'query',
    name: 'pageSize',
    schema: { maximum: 50, type: 'integer' }
  },
  {
    description: 'Token from nextPageToken',
    in: 'query',
    name: 'pageToken',
    schema: text
  }
]
const versionHeader: Json = {
  description: 'The API version',
  in: 'header',
  name: 'Photon-Version',
  required: true,
  schema: text
}
const widget = object({
  firstName: text,
  settings: object({}),
  widgetId: text
})
const widgetPage = json(
  object({ items: { items: widget, type: 'array' }, nextPageToken: text })
)

const get = (
  operationId: string,
  parameters: readonly Json[],
  response: Json = json(widget)
): Json => ({
  get: {
    operationId,
    parameters,
    responses: { 200: response },
    summary: `Summary of ${operationId}`
  }
})

const contractOf = (paths: Json): Contract =>
  new Contract({ openapi: '3.1.0', paths })

const generated = (
  operations: Readonly<Record<string, NameTable['operations'][string]>>,
  groups: Readonly<Record<string, string>> = { 'project widget': 'Widgets' }
): NameTable => ({ groups, operations, withoutCommand: {} })

const sdkOf = (operationIds: readonly string[]) =>
  new Map(
    operationIds.map((operationId) => [operationId, ['test', operationId]])
  )

const planFor = (
  paths: Json,
  nameTable: NameTable,
  overrides: Partial<PlanInput> = {}
) => {
  const contract = contractOf(paths)
  return plan({
    contract,
    handWritten: handWritten(),
    nameTable,
    sdk: sdkOf(contract.operations().map(({ operationId }) => operationId)),
    ...overrides
  })
}

const widgetPaths: Json = {
  '/v1/projects/{id}/widgets': get(
    'listWidgets',
    [projectScope, ...paging, described('firstName'), versionHeader],
    widgetPage
  ),
  '/v1/projects/{id}/widgets/{widgetId}': get('getWidget', [
    projectScope,
    widgetId
  ]),
  '/v1/projects/{id}/widgets/count': get(
    'countWidgets',
    [projectScope],
    json(object({ count: { type: 'integer' } }))
  )
}
const widgetTable = generated({
  countWidgets: { kind: 'generated' },
  getWidget: { kind: 'generated' },
  listWidgets: { kind: 'generated' }
})

describe('the naming rule', () => {
  test('takes the group from the path and the verb from the method and shape', () => {
    const result = planFor(widgetPaths, widgetTable)
    expect(result.errors).toEqual([])
    expect(
      Object.fromEntries(
        result.generated.map(({ command, operationId }) => [
          operationId,
          command
        ])
      )
    ).toEqual({
      countWidgets: ['project', 'widget', 'count'],
      getWidget: ['project', 'widget', 'view'],
      listWidgets: ['project', 'widget', 'list']
    })
    expect(result.groups).toEqual([
      { command: ['project', 'widget'], description: 'Widgets' }
    ])
  })

  test('names organization paths under org and fills the scope from --org', () => {
    const result = planFor(
      {
        '/v1/organizations/{organizationId}/gadgets': get(
          'listGadgets',
          [{ ...projectScope, name: 'organizationId' }, ...paging],
          widgetPage
        )
      },
      generated(
        { listGadgets: { kind: 'generated' } },
        { 'org gadget': 'Gadgets' }
      )
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]).toMatchObject({
      command: ['org', 'gadget', 'list'],
      scope: { field: 'organizationId', kind: 'organization' }
    })
  })

  test('scopes a project path under its organization to the project, and fills the organization from the project', () => {
    const result = planFor(
      {
        '/v1/organizations/{organizationId}/gadgets/projects/{projectId}/terms':
          get('getGadgetTerms', [
            { ...projectScope, name: 'organizationId' },
            { ...projectScope, name: 'projectId' }
          ])
      },
      generated(
        {
          getGadgetTerms: {
            command: ['project', 'gadget', 'terms'],
            kind: 'generated'
          }
        },
        { 'project gadget': 'Gadgets' }
      )
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]).toMatchObject({
      arguments: [],
      options: [],
      scope: {
        field: 'projectId',
        kind: 'project',
        organization: 'organizationId'
      }
    })
  })

  test("shows a list that doesn't page as a table when its response holds one array of objects, and as fields otherwise", () => {
    const listing = (response: Json) =>
      planFor(
        {
          '/v1/projects/{id}/widgets': get(
            'listHeldWidgets',
            [projectScope],
            json(response)
          )
        },
        generated({
          listHeldWidgets: {
            command: ['project', 'widget', 'list'],
            kind: 'generated'
          }
        })
      ).generated[0]
    const widgets = { items: widget, type: 'array' }
    expect(listing(object({ widgets }))).toMatchObject({
      columns: ['firstName', 'widgetId'],
      items: 'widgets'
    })
    for (const response of [
      object({ tags: { items: text, type: 'array' }, widgets }),
      object({ tags: { items: text, type: 'array' } })
    ]) {
      expect(listing(response)).not.toHaveProperty('items')
    }
  })

  test('marks each field that is an amount of money: currency and one amount in cents, on a view and on list items', () => {
    const currency = { pattern: '^[A-Z]{3}$', type: 'string' }
    const integer = { type: 'integer' }
    const priced = object({
      // Not amounts of money: another field beside them, an amount of the
      // wrong type, no currency, and a scalar.
      charge: object({ at: text, currency, totalCents: integer }),
      count: object({ currency, totalCents: text }),
      credit: object({ balanceCents: integer }),
      // Amounts of money.
      fee: object({ amountCentsDecimal: text, currency }),
      price: { $ref: '#/components/schemas/Price' },
      widgetId: text
    })
    const contract = (response: Json, operationId: string) => ({
      components: {
        schemas: { Price: object({ currency, priceCents: integer }) }
      },
      openapi: '3.1.0',
      paths: {
        '/v1/projects/{id}/widgets': get(
          operationId,
          [projectScope],
          json(response)
        )
      }
    })
    const planned = (response: Json, operationId: string, command: string) => {
      const document = contract(response, operationId)
      return plan({
        contract: new Contract(document),
        handWritten: handWritten(),
        nameTable: generated({
          [operationId]: {
            command: ['project', 'widget', command],
            kind: 'generated'
          }
        }),
        sdk: sdkOf([operationId])
      }).generated[0]
    }
    const money = { fee: 'amountCentsDecimal', price: 'priceCents' }

    expect(planned(priced, 'getPricedWidget', 'view')?.money).toEqual(money)
    expect(
      planned(
        object({ widgets: { items: priced, type: 'array' } }),
        'listPricedWidgets',
        'list'
      )?.money
    ).toEqual(money)
    expect(planned(widget, 'getPlainWidget', 'view')).not.toHaveProperty(
      'money'
    )
  })

  test('asks for the default page size when pageSize declares no maximum a list could have', () => {
    const pageSizeOf = (maximum?: number) => {
      const [size, ...rest] = paging
      const [listed] = planFor(
        {
          '/v1/projects/{id}/widgets': get(
            'listWidgets',
            [
              projectScope,
              {
                ...size,
                schema: {
                  ...(maximum === undefined ? {} : { maximum }),
                  type: 'integer'
                }
              },
              ...rest,
              versionHeader
            ],
            widgetPage
          )
        },
        generated({ listWidgets: { kind: 'generated' } })
      ).generated
      return listed?.paging?.maximumPageSize
    }
    expect(pageSizeOf(200)).toBe(200)
    expect(pageSizeOf(1000)).toBe(1000)
    expect(pageSizeOf()).toBe(100)
    expect(pageSizeOf(1001)).toBe(100)
    expect(pageSizeOf(Number.MAX_SAFE_INTEGER)).toBe(100)
  })

  test('makes a flag the kebab-case of its field, and a pho_ path ID a positional argument', () => {
    const result = planFor(widgetPaths, widgetTable)
    const list = result.generated.find(
      ({ operationId }) => operationId === 'listWidgets'
    )
    const view = result.generated.find(
      ({ operationId }) => operationId === 'getWidget'
    )
    expect(list?.options.map(({ name }) => name)).toEqual(['first-name'])
    expect(list?.paging).toEqual({ items: 'items', maximumPageSize: 50 })
    expect(list?.columns).toEqual(['firstName', 'widgetId'])
    expect(view?.arguments).toEqual([
      {
        description: 'Widget ID',
        field: 'widgetId',
        label: 'Widget ID',
        name: 'widget-id',
        pattern: WIDGET_ID
      }
    ])
    expect(view?.scope).toEqual({ field: 'id', kind: 'project' })
  })

  test('makes a path ID without a pattern a positional argument too, and keeps another path parameter a flag', () => {
    const result = planFor(
      {
        '/v1/projects/{id}/widgets/{widgetId}/parts/{part}': get(
          'getWidgetPart',
          [
            projectScope,
            { ...widgetId, schema: text },
            {
              description: 'The part',
              in: 'path',
              name: 'part',
              required: true,
              schema: text
            }
          ]
        )
      },
      generated({
        getWidgetPart: {
          command: ['project', 'widget', 'part'],
          kind: 'generated'
        }
      })
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]?.arguments).toEqual([
      {
        description: 'Widget ID',
        field: 'widgetId',
        label: 'Widget ID',
        name: 'widget-id'
      }
    ])
    expect(result.generated[0]?.options.map(({ name }) => name)).toEqual([
      'part'
    ])
  })

  test("makes a path parameter whose name ends in Id a positional argument whatever its pattern, as an OAuth client's clientId", () => {
    const result = planFor(
      {
        '/v1/projects/{id}/widgets/{clientId}': get('getWidget', [
          projectScope,
          {
            description: 'Client ID',
            in: 'path',
            name: 'clientId',
            required: true,
            schema: { pattern: '^client_[A-Za-z0-9]+$', type: 'string' }
          }
        ])
      },
      generated({ getWidget: { kind: 'generated' } })
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]?.arguments).toEqual([
      {
        description: 'Client ID',
        field: 'clientId',
        label: 'Client ID',
        name: 'client-id'
      }
    ])
    expect(result.generated[0]?.options).toEqual([])
  })

  test('takes the name table exceptions for words, flags and columns', () => {
    const result = planFor(
      widgetPaths,
      generated(
        {
          listWidgets: {
            columns: ['widgetId'],
            command: ['project', 'gizmo', 'list'],
            flags: { firstName: 'given-name' },
            kind: 'generated'
          }
        },
        { 'project gizmo': 'Gizmos' }
      )
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]).toMatchObject({
      columns: ['widgetId'],
      command: ['project', 'gizmo', 'list'],
      options: [{ field: 'firstName', name: 'given-name' }]
    })
  })

  test('takes path IDs in their path order, and an integer as an integer flag', () => {
    const partId = {
      ...widgetId,
      name: 'partId',
      schema: { pattern: WIDGET_ID.replace('wgt', 'prt'), type: 'string' }
    }
    const result = planFor(
      {
        '/v1/projects/{id}/widgets/{widgetId}/parts/{partId}': get('getPart', [
          partId,
          projectScope,
          described('depth', { type: 'integer' }),
          widgetId
        ])
      },
      generated(
        { getPart: { kind: 'generated' } },
        { 'project widget': 'Widgets', 'project widget part': 'Parts' }
      )
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]).toMatchObject({
      arguments: [{ name: 'widget-id' }, { name: 'part-id' }],
      command: ['project', 'widget', 'part', 'view'],
      options: [{ name: 'depth', type: 'integer' }]
    })
  })

  test('keeps a word ending in -ics as it is', () => {
    const result = planFor(
      {
        '/v1/projects/{id}/analytics': get('getAnalytics', [projectScope])
      },
      generated(
        { getAnalytics: { kind: 'generated' } },
        { 'project analytics': 'Analytics' }
      )
    )
    expect(result.generated[0]?.command).toEqual([
      'project',
      'analytics',
      'view'
    ])
  })

  test('never makes a header parameter a flag', () => {
    const result = planFor(widgetPaths, widgetTable)
    const list = result.generated.find(
      ({ operationId }) => operationId === 'listWidgets'
    )
    expect(list?.options.map(({ field }) => field)).not.toContain(
      'Photon-Version'
    )
    expect(JSON.stringify(list)).not.toContain('photon-version')
  })
})

describe('the check', () => {
  const gapOf = (parameters: readonly Json[], response: Json = widgetPage) =>
    planFor(
      {
        '/v1/projects/{id}/widgets': get(
          'listWidgets',
          [projectScope, ...parameters],
          response
        )
      },
      widgetTable
    ).gaps.get('listWidgets')

  test('reports a flag without a description', () => {
    expect(
      gapOf([...paging, { in: 'query', name: 'color', schema: text }])
    ).toEqual(['undescribed flags: color'])
  })

  test('a temporary query requirement preserves the contract help and expires when the field is required', () => {
    const table = generated({
      listWidgets: {
        kind: 'generated',
        requireQuery: {
          field: 'firstName',
          obsoleteDefault: ' Defaults to Ada.'
        }
      }
    })
    const paths = (required: boolean) => ({
      '/v1/projects/{id}/widgets': get(
        'listWidgets',
        [projectScope, ...paging, { ...described('firstName'), required }],
        widgetPage
      )
    })
    const optional = planFor(paths(false), table)
    expect(optional.errors).toEqual([])
    expect(optional.generated[0]?.options).toMatchObject([
      { description: 'The firstName', field: 'firstName', required: true }
    ])
    expect(planFor(paths(true), table).errors).toContain(
      'listWidgets: Remove requireQuery for firstName from scripts/commands/name-table.ts: the contract already requires it.'
    )
  })

  test('reports paging other than pageToken and pageSize', () => {
    expect(
      gapOf([described('cursor'), described('limit', { type: 'integer' })])
    ).toEqual(['paging: query parameter cursor (use pageToken and pageSize)'])
    expect(gapOf([paging[1] as Json])).toEqual([
      'paging: pageToken and pageSize go together'
    ])
  })

  test('skips an optional parameter the contract deprecates, on itself or on its schema, and keeps a required one', () => {
    const page = described('page', { deprecated: true, type: 'integer' })
    const cursor = { ...described('cursor'), deprecated: true }
    expect(gapOf([...paging, page, cursor])).toBeUndefined()
    const list = planFor(
      {
        '/v1/projects/{id}/widgets': get(
          'listWidgets',
          [projectScope, ...paging, page, cursor],
          widgetPage
        )
      },
      widgetTable
    ).generated.find(({ operationId }) => operationId === 'listWidgets')
    expect(list?.options.map(({ field }) => field)).not.toContain('page')
    expect(list?.options.map(({ field }) => field)).not.toContain('cursor')
    expect(gapOf([...paging, { ...page, required: true }])).toEqual([
      'paging: query parameter page (use pageToken and pageSize)'
    ])
  })

  test('reports paging on a write, which runs once and pages nothing', () => {
    expect(
      planFor(
        {
          '/v1/projects/{id}/widgets/search': {
            post: {
              operationId: 'searchWidgets',
              parameters: [projectScope, ...paging],
              responses: { 200: widgetPage },
              summary: 'Search widgets'
            }
          }
        },
        generated({})
      ).gaps.get('searchWidgets')
    ).toEqual([
      'paging: pageToken and pageSize on a POST, and only a GET pages'
    ])
  })

  test('reports a 202 without Location', () => {
    const result = planFor(
      {
        '/v1/projects/{id}/widgets/{widgetId}/refresh': {
          post: {
            operationId: 'refreshWidget',
            parameters: [projectScope, widgetId],
            responses: { 202: json(widget) },
            summary: 'Refresh a widget'
          }
        }
      },
      generated({})
    )
    expect(result.gaps.get('refreshWidget')).toEqual(['202 without Location'])
  })

  test("takes a fire-and-forget 202 that ADS-0004's x-photon-async marks, with its outcome events and nothing to wait for", () => {
    const refresh = (accepted: Json) =>
      planFor(
        {
          '/v1/projects/{id}/widgets/{widgetId}/refresh': {
            post: {
              operationId: 'refreshWidget',
              parameters: [projectScope, widgetId],
              responses: { 200: json(widget), 202: accepted },
              summary: 'Refresh a widget'
            }
          }
        },
        generated({ refreshWidget: { kind: 'generated' } })
      )
    const events = refresh({
      description: 'Accepted',
      'x-photon-async': {
        events: ['widget.refreshed', 'widget.refresh.failed'],
        outcome: 'event'
      }
    })
    expect(events.gaps.get('refreshWidget')).toBeUndefined()
    const [planned] = events.generated
    expect(planned?.write?.async).toEqual({
      events: ['widget.refreshed', 'widget.refresh.failed']
    })
    expect(planned?.write?.accepted).toBeUndefined()

    const none = refresh({
      description: 'Accepted',
      'x-photon-async': { outcome: 'none' }
    })
    expect(none.generated[0]?.write?.async).toEqual({ events: [] })

    const unmarked = refresh({
      description: 'Accepted',
      'x-photon-async': { outcome: 'event' }
    })
    expect(unmarked.gaps.get('refreshWidget')).toEqual(['202 without Location'])
  })

  test('reports a success response without a JSON body', () => {
    expect(
      gapOf(paging, {
        content: { 'application/octet-stream': { schema: text } }
      })
    ).toEqual(['200 response has no JSON body'])
  })

  test('fails on a list without nextPageToken in its response', () => {
    const result = planFor(
      {
        '/v1/projects/{id}/widgets': get(
          'listWidgets',
          [projectScope, ...paging],
          json(object({ items: { items: widget, type: 'array' } }))
        )
      },
      generated({ listWidgets: { kind: 'generated' } }, {})
    )
    expect(result.errors).toEqual([
      'listWidgets: a list needs nextPageToken in its response.'
    ])
  })

  test('reports a parameter no flag type fits', () => {
    expect(gapOf([...paging, described('filter', object({}))])).toEqual([
      'no flag type for: filter'
    ])
  })

  test('reports an operation the name table leaves out, or keeps for a hand-written command', () => {
    const result = planFor(
      widgetPaths,
      generated({ getWidget: { kind: 'hand-written' } }, {})
    )
    expect(Object.fromEntries(result.gaps)).toEqual({
      countWidgets: ['not in the name table'],
      getWidget: ['hand-written, not written yet'],
      listWidgets: ['not in the name table']
    })
    expect(result.generated).toEqual([])
  })

  test('fails when the contract and the installed public SDK name different operations', () => {
    const twoWidgetPaths = Object.fromEntries(
      Object.entries(widgetPaths).filter(([path]) => !path.endsWith('/count'))
    )
    const twoWidgets = generated({
      getWidget: { kind: 'generated' },
      listWidgets: { kind: 'generated' }
    })
    const allThree = sdkOf(['countWidgets', 'getWidget', 'listWidgets'])
    const differ =
      'the contract and the installed public SDK name different operations; copy openapi/openapi.json from photon-hq/api at the tag of the @photon-ai/api-public version that package.json pins.'
    expect(planFor(widgetPaths, twoWidgets, { sdk: allThree }).errors).toEqual(
      []
    )
    expect(
      planFor(twoWidgetPaths, twoWidgets, { sdk: allThree }).errors
    ).toEqual([differ, '  in the SDK only: countWidgets (test.countWidgets)'])
    expect(
      planFor(widgetPaths, twoWidgets, {
        sdk: sdkOf(['getWidget', 'listWidgets'])
      }).errors
    ).toEqual([differ, '  in the contract only: countWidgets'])
  })

  test('fails on a name table entry the contract lacks', () => {
    expect(
      planFor(
        widgetPaths,
        generated({
          ...widgetTable.operations,
          deleteWidget: { kind: 'generated' }
        })
      ).errors
    ).toEqual([
      'deleteWidget: the name table lists it, but the contract has no such operation.'
    ])
  })
})

describe('reserved flags and collisions', () => {
  const withQuery = (name: string, schema: Json = text) =>
    planFor(
      {
        '/v1/projects/{id}/widgets/{widgetId}': get('getWidget', [
          projectScope,
          widgetId,
          described(name, schema)
        ])
      },
      generated({ getWidget: { kind: 'generated' } })
    ).errors

  test.each([
    ['json', text, '--json'],
    ['org', text, '--org'],
    ['project', text, '--project'],
    ['yes', { type: 'boolean' }, '--yes'],
    ['force', { type: 'boolean' }, '--force'],
    ['input', { type: 'boolean' }, '--no-input'],
    ['color', { type: 'boolean' }, '--no-color']
  ])('fails when the field %s would take %s', (field, schema, flag) => {
    expect(withQuery(field, schema)).toContain(
      `getWidget: ${flag} is reserved; give the field another flag name in the name table.`
    )
  })

  test('fails when a list field would take --limit, and takes the name table flag instead', () => {
    const paths = {
      '/v1/projects/{id}/widgets': get(
        'listWidgets',
        [projectScope, ...paging, described('limit', { type: 'integer' })],
        widgetPage
      )
    }
    expect(
      planFor(paths, generated({ listWidgets: { kind: 'generated' } })).errors
    ).toEqual([
      'listWidgets: --limit is reserved; give the field another flag name in the name table.'
    ])
    expect(
      planFor(
        paths,
        generated({
          listWidgets: { flags: { limit: 'quota' }, kind: 'generated' }
        })
      ).errors
    ).toEqual([])
  })

  test('fails when a command takes a hand-written command, its group or a moved name', () => {
    const paths = {
      '/v1/projects/{id}': get('getProject', [projectScope]),
      '/v1/projects/{id}/members': get(
        'listProjectMembers',
        [projectScope],
        widgetPage
      )
    }
    expect(
      planFor(
        paths,
        generated(
          {
            getProject: { kind: 'generated' },
            listProjectMembers: { kind: 'generated' }
          },
          {}
        )
      ).errors
    ).toEqual([
      'getProject: `project view` is a hand-written command; give it other words in the name table.',
      `listProjectMembers: \`project member list\` is an old name: "${CLI_NAME} project member" moved to "${CLI_NAME} org member"; give it other words in the name table.`
    ])
    expect(
      planFor(
        paths,
        generated(
          {
            getProject: { command: ['project', 'webhook'], kind: 'generated' }
          },
          {}
        )
      ).errors
    ).toEqual([
      'getProject: `project webhook` is a hand-written group; give it other words in the name table.'
    ])
    expect(
      planFor(
        paths,
        generated(
          {
            getProject: {
              command: ['project', 'view', 'details'],
              kind: 'generated'
            }
          },
          {}
        )
      ).errors
    ).toEqual([
      'getProject: `project view` is a hand-written command, not a group; give it other words in the name table.'
    ])
  })

  test('fails when two generated commands take the same words', () => {
    const result = planFor(
      widgetPaths,
      generated({
        countWidgets: {
          command: ['project', 'widget', 'list'],
          kind: 'generated'
        },
        listWidgets: { kind: 'generated' }
      })
    )
    expect([...result.errors].sort()).toEqual([
      "countWidgets: its command `project widget list` collides with listWidgets's; give it other words in the name table.",
      "listWidgets: its command `project widget list` collides with countWidgets's; give it other words in the name table."
    ])
  })

  test('needs a description for each new group, and no description for a group nobody needs', () => {
    expect(
      planFor(widgetPaths, generated(widgetTable.operations, {})).errors
    ).toEqual([
      "`project widget`: a new command group needs a description in the name table's groups."
    ])
    expect(
      planFor(
        widgetPaths,
        generated(widgetTable.operations, {
          'project gizmo': 'Gizmos',
          'project widget': 'Widgets'
        })
      ).errors
    ).toEqual([
      '`project gizmo`: the name table describes a group that no generated command needs.'
    ])
  })
})

describe('the lock file', () => {
  const current = planFor(widgetPaths, widgetTable)
  const lock = lockOf(current.generated)

  test('records each command and its flags', () => {
    expect(lock).toEqual({
      countWidgets: { command: ['project', 'widget', 'count'], flags: [] },
      getWidget: { command: ['project', 'widget', 'view'], flags: [] },
      listWidgets: {
        command: ['project', 'widget', 'list'],
        flags: ['first-name', 'limit', 'page-token']
      }
    })
    expect(compareLock(lock, current.generated, widgetTable)).toEqual({
      errors: [],
      removals: [],
      renames: []
    })
  })

  test('fails when a field is removed from the contract', () => {
    const removed = planFor(
      {
        ...widgetPaths,
        '/v1/projects/{id}/widgets': get(
          'listWidgets',
          [projectScope, ...paging],
          widgetPage
        )
      },
      widgetTable
    )
    expect(compareLock(lock, removed.generated, widgetTable).errors).toEqual([
      'listWidgets: regeneration would remove or rename --first-name of `project widget list`; if its field was renamed, record the old flag under renamed.flags in the name table.'
    ])
  })

  test('fails when an operation is gone', () => {
    const { countWidgets: _count, ...rest } = widgetPaths
    const removed = planFor(
      rest,
      generated({
        getWidget: { kind: 'generated' },
        listWidgets: { kind: 'generated' }
      })
    )
    expect(compareLock(lock, removed.generated, widgetTable).errors).toEqual([
      'countWidgets: regeneration would remove `project widget count`, which the lock file records. Removing a released command breaks the scripts that run it; if the API removed the operation, say why under removed in the name table.'
    ])
  })

  test('drops a gone operation the name table records as removed, and lists it for the release notes', () => {
    const { countWidgets: _count, ...rest } = widgetPaths
    const table: NameTable = {
      ...generated({
        getWidget: { kind: 'generated' },
        listWidgets: { kind: 'generated' }
      }),
      removed: { countWidgets: '`project widget count` goes with its API.' }
    }
    const removed = planFor(rest, table).generated
    expect(compareLock(lock, removed, table)).toEqual({
      errors: [],
      removals: ['countWidgets: `project widget count` goes with its API.'],
      renames: []
    })
    expect(lockOf(removed)).not.toHaveProperty('countWidgets')
    expect(
      compareLock(lock, removed, { ...table, removed: { countWidgets: ' ' } })
        .errors
    ).toEqual([
      'countWidgets: regeneration would remove `project widget count`, which the lock file records. Removing a released command breaks the scripts that run it; if the API removed the operation, say why under removed in the name table.'
    ])
  })

  test('fails on a rename the name table does not record', () => {
    const table = generated({
      ...widgetTable.operations,
      listWidgets: { command: ['project', 'widget', 'all'], kind: 'generated' }
    })
    expect(
      compareLock(lock, planFor(widgetPaths, table).generated, table).errors
    ).toEqual([
      'listWidgets: regeneration would rename `project widget list` to `project widget all`; record the old words as renamed.command in the name table.'
    ])
  })

  test('takes a recorded rename, moves the lock and prints it for the release notes', () => {
    const table = generated({
      ...widgetTable.operations,
      listWidgets: {
        command: ['project', 'widget', 'all'],
        flags: { firstName: 'given-name' },
        kind: 'generated',
        renamed: {
          command: ['project', 'widget', 'list'],
          flags: { firstName: 'first-name' }
        }
      }
    })
    const renamed = planFor(widgetPaths, table).generated
    expect(compareLock(lock, renamed, table)).toEqual({
      errors: [],
      removals: [],
      renames: [
        '`project widget list` is now `project widget all`',
        '`project widget all`: --first-name is now --given-name'
      ]
    })
    expect(lockOf(renamed).listWidgets).toEqual({
      command: ['project', 'widget', 'all'],
      flags: ['given-name', 'limit', 'page-token']
    })
  })

  const withArchived = (schema: Json): Json => ({
    ...widgetPaths,
    '/v1/projects/{id}/widgets': get(
      'listWidgets',
      [projectScope, ...paging, described('archived', schema)],
      widgetPage
    )
  })
  const booleanLock = lockOf(
    planFor(withArchived({ type: 'boolean' }), widgetTable).generated
  )

  test("records a boolean flag's --no- form and fails when it would go", () => {
    expect(booleanLock.listWidgets).toEqual({
      command: ['project', 'widget', 'list'],
      flags: ['archived', 'limit', 'no-archived', 'page-token']
    })
    const changed = planFor(withArchived(text), widgetTable).generated
    expect(compareLock(booleanLock, changed, widgetTable).errors).toEqual([
      'listWidgets: regeneration would remove or rename --no-archived of `project widget list`; if its field was renamed, record the old flag under renamed.flags in the name table.'
    ])
  })

  test('takes a recorded rename of a boolean flag with its --no- form', () => {
    const table = generated({
      ...widgetTable.operations,
      listWidgets: {
        flags: { archived: 'hidden' },
        kind: 'generated',
        renamed: { flags: { archived: 'archived' } }
      }
    })
    const renamed = planFor(withArchived({ type: 'boolean' }), table).generated
    expect(compareLock(booleanLock, renamed, table)).toEqual({
      errors: [],
      removals: [],
      renames: [
        '`project widget list`: --archived is now --hidden',
        '`project widget list`: --no-archived is now --no-hidden'
      ]
    })
  })
})

describe('the parity report', () => {
  test('counts generated commands and the operations hand-written commands call', () => {
    const result = planFor(
      {
        ...widgetPaths,
        '/v1/projects/{id}/widgets/{widgetId}/refresh': {
          post: {
            operationId: 'refreshWidget',
            parameters: [projectScope, widgetId],
            responses: { 202: json(widget) }
          }
        }
      },
      generated({ listWidgets: { kind: 'generated' } })
    )
    expect(
      parityReport(
        result,
        { operations: new Set(['getWidget']), unknown: [] },
        {}
      )
    ).toEqual([
      'covered 2 of 4 public operations',
      'gap countWidgets: not in the name table',
      'gap refreshWidget: 202 without Location'
    ])
    expect(
      parityReport(
        result,
        {
          operations: new Set(['getWidget']),
          unknown: ['projects.retiredWidget']
        },
        {}
      )[1]
    ).toBe(
      'not in the public SDK, so not counted: projects.retiredWidget (from config/sdk-methods.json)'
    )
  })
})

describe('the coverage check', () => {
  const twoWidgetPaths = Object.fromEntries(
    Object.entries(widgetPaths).filter(([path]) => !path.endsWith('/count'))
  )
  const twoWidgets = generated({
    getWidget: { kind: 'generated' },
    listWidgets: { kind: 'generated' }
  })
  const nothingCalled = { operations: new Set<string>(), unknown: [] }
  const errorsFor = (
    paths: Json,
    nameTable: NameTable,
    called = nothingCalled
  ) =>
    coverageErrors(planFor(paths, nameTable), called, nameTable.withoutCommand)
  const noReason =
    "countWidgets: no command covers it, and withoutCommand gives no reason. Add it to the name table's operations and run pnpm generate:commands, or say in withoutCommand why it has no command (scripts/commands/name-table.ts)."

  test('fails on an operation added to the contract, until the name table generates its command or says why it has none', () => {
    expect(errorsFor(twoWidgetPaths, twoWidgets)).toEqual([])
    expect(errorsFor(widgetPaths, twoWidgets)).toEqual([noReason])
    expect(errorsFor(widgetPaths, widgetTable)).toEqual([])
    expect(
      errorsFor(widgetPaths, {
        ...twoWidgets,
        withoutCommand: { countWidgets: 'Its service drops it next month.' }
      })
    ).toEqual([])
  })

  test('counts an operation the source calls, and not one the name table keeps for a hand-written command nobody wrote', () => {
    expect(
      errorsFor(widgetPaths, twoWidgets, {
        operations: new Set(['countWidgets']),
        unknown: []
      })
    ).toEqual([])
    expect(
      errorsFor(
        widgetPaths,
        generated({
          ...twoWidgets.operations,
          countWidgets: { kind: 'hand-written' }
        })
      )
    ).toEqual([noReason])
  })

  test('fails on a reason for an operation a command covers or the contract lacks, and on an empty one', () => {
    expect(
      errorsFor(widgetPaths, {
        ...widgetTable,
        withoutCommand: { countWidgets: 'Not yet.', deleteWidget: 'Not yet.' }
      })
    ).toEqual([
      'countWidgets: withoutCommand lists it, but a command covers it now. Remove its entry (scripts/commands/name-table.ts).',
      'deleteWidget: withoutCommand lists it, but the contract has no such operation. Remove its entry (scripts/commands/name-table.ts).'
    ])
    expect(
      errorsFor(widgetPaths, {
        ...twoWidgets,
        withoutCommand: { countWidgets: ' ' }
      })
    ).toEqual([
      'countWidgets: withoutCommand lists it without a reason (scripts/commands/name-table.ts).'
    ])
  })

  test('fails on a removal the name table records for an operation the contract still has, and on an empty one', () => {
    const widgets = planFor(widgetPaths, widgetTable)
    expect(removalErrors(widgets, { countWidgets: 'Gone.' })).toEqual([
      'countWidgets: removed lists it, but the contract still has it. Remove its entry (scripts/commands/name-table.ts).'
    ])
    expect(removalErrors(widgets, { deleteWidget: ' ' })).toEqual([
      'deleteWidget: removed lists it without a reason (scripts/commands/name-table.ts).'
    ])
    expect(removalErrors(widgets, { deleteWidget: 'Gone.' })).toEqual([])
    expect(removalErrors(widgets)).toEqual([])
  })

  test("prints the name table's reason under its gap in the parity report", () => {
    expect(
      parityReport(planFor(widgetPaths, twoWidgets), nothingCalled, {
        countWidgets: 'Its service drops it next month.'
      })
    ).toEqual([
      'covered 2 of 3 public operations',
      'gap countWidgets: not in the name table',
      '  why: Its service drops it next month.'
    ])
  })
})

describe('the freshness check', () => {
  test('names each generated file that differs from a fresh run', () => {
    const fresh = new Map([
      ['index.gen.ts', 'export const generatedCommands = []\n'],
      ['list-widgets.gen.ts', 'export const listWidgets = 1\n']
    ])
    expect(staleFiles(fresh, fresh)).toEqual([])
    expect(
      staleFiles(
        new Map([
          ['index.gen.ts', 'export const generatedCommands = [] // edited\n'],
          ['old-widget.gen.ts', 'export const oldWidget = 1\n']
        ]),
        fresh
      )
    ).toEqual(['index.gen.ts', 'list-widgets.gen.ts', 'old-widget.gen.ts'])
  })
})

// The commands test/generated-commands-cli.test.ts and
// test/generated-writes-cli.test.ts run, from the pinned contract, generated
// with a fixture name table: the reads listSpaces, getSpace,
// getOrganizationCredit and getWebhookDestination, and the writes
// previewOrganizationChange (a nested body), changePlan (an Idempotency-Key,
// a 202 whose Location is the billing operation, and a project's path that
// names its organization), connectTelegramBot (a 202 whose Location holds the
// operation in its response), deleteWebhookDestination (a path ID, no
// Idempotency-Key, and getWebhookDestination to check it with),
// resendOrganizationInvitation (a path flag in the question), sendMessage (a
// 202 whose Location is the Message it dispatched), createOrGetSpace (a
// fire-and-forget 202, with x-photon-async and no Location) and
// updateServiceIdentity (a path flag beside a body). The files are committed,
// so both type checks compile what the generator writes.
const FIXTURE_NAME_TABLE: NameTable = {
  groups: {
    'org billing credit': "Read the current organization's credit",
    'project platform telegram bot': 'Connect Telegram bots',
    'project space': 'Read the Spaces of the current project',
    'project webhook destination': 'Read and delete webhook destinations'
  },
  operations: {
    connectTelegramBot: { kind: 'generated' },
    createOrGetSpace: { kind: 'generated' },
    deleteWebhookDestination: { kind: 'generated' },
    getOrganizationCredit: { kind: 'generated' },
    getSpace: { kind: 'generated' },
    getWebhookDestination: { kind: 'generated' },
    listSpaces: { kind: 'generated' },
    previewOrganizationBillingChange: { kind: 'generated' },
    resendOrganizationInvitation: { kind: 'generated' },
    sendMessage: { kind: 'generated' },
    updateServiceIdentity: { kind: 'generated' }
  },
  withoutCommand: {}
}

describe('the generated files', () => {
  test('fails when an operation would replace another generated file', () => {
    const operations = planFor(widgetPaths, widgetTable)
      .generated.slice(0, 1)
      .flatMap((operation) =>
        ['index', 'fooBar', 'foo_bar'].map((operationId) => ({
          ...operation,
          operationId
        }))
      )
    expect(fileNameErrors(operations)).toEqual([
      'index: its generated file index.gen.ts would replace the index of the generated commands.',
      'foo_bar: its generated file foo-bar.gen.ts would replace the file of fooBar.'
    ])
  })

  test('match the committed fixture generated from the pinned contract', async () => {
    const contract = new Contract(
      JSON.parse(
        await readFile(
          new URL('../openapi/openapi.json', import.meta.url),
          'utf8'
        )
      )
    )
    const result = plan({
      contract,
      handWritten: handWritten(),
      nameTable: FIXTURE_NAME_TABLE,
      sdk: await publicSdkFunctions()
    })
    expect(result.errors).toEqual([])
    const files = renderFiles(
      result.generated,
      result.groups,
      '../../src/commands/generated-command.ts'
    )
    expect([...files.keys()].sort()).toEqual([
      'connect-telegram-bot.gen.ts',
      'create-or-get-space.gen.ts',
      'delete-webhook-destination.gen.ts',
      'get-organization-credit.gen.ts',
      'get-space.gen.ts',
      'get-webhook-destination.gen.ts',
      'index.gen.ts',
      'list-spaces.gen.ts',
      'preview-organization-billing-change.gen.ts',
      'resend-organization-invitation.gen.ts',
      'send-message.gen.ts',
      'update-service-identity.gen.ts'
    ])
    for (const [name, source] of files) {
      // biome-ignore lint/performance/noAwaitInLoops: each file is compared in turn.
      await expect(source).toMatchFileSnapshot(`./generated/${name}`)
    }
  })

  // pnpm check:commands sees the production commands only. The tests run
  // here on the staging target too, where the hand-written tree also holds
  // the staging-only commands, so a collision with one fails here by name.
  test('plan the committed name table against every hand-written command on this target', async () => {
    const result = plan({
      contract: new Contract(
        JSON.parse(
          await readFile(
            new URL('../openapi/openapi.json', import.meta.url),
            'utf8'
          )
        )
      ),
      handWritten: handWritten(),
      nameTable: NAME_TABLE,
      sdk: await publicSdkFunctions()
    })
    expect(result.errors).toEqual([])
  })

  test('read the operation map from the public SDK the CLI pins, one function for each operation in its contract', async () => {
    const sdk = await publicSdkFunctions()
    const contract = new Contract(
      JSON.parse(
        await readFile(
          new URL('../openapi/openapi.json', import.meta.url),
          'utf8'
        )
      )
    )
    expect([...sdk.keys()].sort()).toEqual(
      contract
        .operations()
        .map(({ operationId }) => operationId)
        .sort()
    )
    expect(sdk.get('getSpace')).toEqual(['projects', 'getSpace'])
  })
})

describe('generated writes', () => {
  const MARKED = {
    destructive: false,
    idempotent: false,
    openWorld: false,
    readOnly: false
  }
  const idempotencyKey: Json = {
    description: 'Identifies the request',
    in: 'header',
    name: 'Idempotency-Key',
    required: true,
    schema: text
  }
  const deleteWidget = (
    behavior: Json | undefined,
    parameters: readonly Json[] = []
  ): Json => ({
    '/v1/projects/{id}/widgets/{widgetId}': {
      delete: {
        operationId: 'deleteWidget',
        parameters: [projectScope, widgetId, ...parameters],
        responses: { 200: json(widget) },
        summary: 'Delete a widget',
        ...(behavior === undefined ? {} : { 'x-photon-behavior': behavior })
      }
    }
  })
  const deleteTable = (entry: NameTable['operations'][string] = {}) =>
    generated({ deleteWidget: { kind: 'generated', ...entry } })

  test.each([
    ['destructive', true, 'none', { ...MARKED, destructive: true }],
    ['open-world', true, 'none', { ...MARKED, openWorld: true }],
    ['neither', false, 'none', MARKED],
    ['idempotent', false, 'natural', { ...MARKED, idempotent: true }],
    [
      'read-only, whatever else it says',
      false,
      'natural',
      { destructive: true, idempotent: false, openWorld: true, readOnly: true }
    ],
    ['without marks, as MCP defaults them', true, 'none', undefined]
  ])(
    'a write that is %s: confirms %s, journal %s',
    (_, confirm, journal, behavior) => {
      const result = planFor(deleteWidget(behavior), deleteTable())
      expect(result.errors).toEqual([])
      expect(result.generated[0]?.write).toEqual({
        confirm,
        ...(journal === 'natural' ? { deletes: true } : {}),
        journal
      })
      expect(result.unmarked).toEqual(
        behavior === undefined
          ? [
              {
                missing: ['destructive', 'idempotent', 'openWorld', 'readOnly'],
                operationId: 'deleteWidget'
              }
            ]
          : []
      )
    }
  )

  test.each([
    ['destructive', { ...MARKED, destructive: true }, []],
    ['neither', MARKED, []],
    ['idempotent', { ...MARKED, idempotent: true }, []],
    ['keyed', MARKED, [idempotencyKey]],
    ['without marks', undefined, []]
  ])(
    'routes a %s write for photon api with the confirmation and journal record of its generated command',
    (_, behavior, parameters) => {
      const result = planFor(deleteWidget(behavior, parameters), deleteTable())
      const [operation] = result.generated
      expect(operation?.write).toBeDefined()
      expect(result.routes).toEqual([
        {
          confirm: operation?.write?.confirm,
          journal: operation?.write?.journal,
          method: 'delete',
          operationId: 'deleteWidget',
          path: '/v1/projects/{id}/widgets/{widgetId}'
        }
      ])
    }
  )

  const changeWidget = (
    method: 'patch' | 'post' | 'put',
    behavior: Json | undefined
  ): Json => ({
    '/v1/projects/{id}/widgets/{widgetId}': {
      [method]: {
        operationId: 'changeWidget',
        parameters: [projectScope, widgetId],
        responses: { 200: json(widget) },
        summary: 'Change a widget',
        ...(behavior === undefined ? {} : { 'x-photon-behavior': behavior })
      }
    }
  })

  test.each([
    ['a PATCH marked destructive', false, 'patch', {}],
    ['a PUT marked destructive', false, 'put', {}],
    [
      'a PATCH marked destructive and open-world',
      true,
      'patch',
      { openWorld: true }
    ],
    ['a POST marked destructive', true, 'post', {}],
    ['a PATCH without marks, as MCP defaults them', true, 'patch', undefined]
  ] as const)(
    '%s: confirms %s, for itself and for photon api',
    (_, confirm, method, marks) => {
      const behavior =
        marks === undefined
          ? undefined
          : { ...MARKED, destructive: true, ...marks }
      const result = planFor(
        changeWidget(method, behavior),
        generated({
          changeWidget: {
            command: ['project', 'widget', 'change'],
            kind: 'generated'
          }
        })
      )
      expect(result.errors).toEqual([])
      expect(result.generated[0]?.write?.confirm).toBe(confirm)
      expect(result.routes).toMatchObject([{ confirm, method }])
    }
  )

  test.each([
    ['DELETE', 'delete', true],
    ['PATCH', 'patch', false],
    ['PUT', 'put', false],
    ['POST', 'post', false]
  ] as const)(
    'an idempotent %s journaled without a key: marked deletes %s, so its replay counts a 404 as done',
    (_, method, deletes) => {
      const idempotent = { ...MARKED, idempotent: true }
      const result = planFor(
        method === 'delete'
          ? deleteWidget(idempotent)
          : changeWidget(method, idempotent),
        method === 'delete'
          ? deleteTable()
          : generated({
              changeWidget: {
                command: ['project', 'widget', 'change'],
                kind: 'generated'
              }
            })
      )
      expect(result.errors).toEqual([])
      expect(result.generated[0]?.write?.journal).toBe('natural')
      expect(result.generated[0]?.write?.deletes === true).toBe(deletes)
    }
  )

  test('a PATCH marked destructive confirms when the name table marks it confirm', () => {
    const result = planFor(
      changeWidget('patch', { ...MARKED, destructive: true }),
      generated({ changeWidget: { confirm: true, kind: 'generated' } })
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]?.write?.confirm).toBe(true)
  })

  test("reads a release's removal fee from the line it names, and fails on one that names no line", () => {
    const destructive = { ...MARKED, destructive: true }
    const quoted = planFor(
      deleteWidget(destructive),
      deleteTable({ line: 'widgetId', removalFee: true })
    )
    expect(quoted.errors).toEqual([])
    expect(quoted.generated[0]?.write).toMatchObject({
      line: 'widgetId',
      removalFee: true
    })
    expect(
      planFor(deleteWidget(destructive), deleteTable({ removalFee: true }))
        .errors
    ).toContain(
      'deleteWidget: the name table marks its removal fee, but names no line field to read it from.'
    )
    expect(
      planFor(
        deleteWidget(MARKED),
        deleteTable({ line: 'widgetId', removalFee: true })
      ).errors
    ).toContain(
      'deleteWidget: the name table names its removalFee, but it never asks, so no question names it.'
    )
  })

  test('gives the question of a write that asks the consequence the name table names, and fails on one that never asks or that also names its cost', () => {
    const destructive = { ...MARKED, destructive: true }
    const consequence = 'Its address is never assigned again.'
    const named = planFor(
      deleteWidget(destructive),
      deleteTable({ consequence })
    )
    expect(named.errors).toEqual([])
    expect(named.generated[0]?.write?.consequence).toBe(consequence)
    expect(
      planFor(deleteWidget(MARKED), deleteTable({ consequence })).errors
    ).toContain(
      'deleteWidget: the name table names its consequence, but it never asks, so no question names it.'
    )
    expect(
      planFor(
        deleteWidget(destructive),
        deleteTable({ consequence, cost: '$1 / widget' })
      ).errors
    ).toContain(
      'deleteWidget: the name table names both its cost and its consequence, but its question says one.'
    )
  })

  test('says what response means a write worked, from response fields of any of its shapes', () => {
    const accepted = (response: Json): Json => ({
      ...response,
      'x-photon-async': { outcome: 'none' }
    })
    const ping = (
      response: Json,
      status = 200,
      alsoAccepted = false
    ): Json => ({
      '/v1/projects/{id}/widgets/{widgetId}/pings': {
        post: {
          operationId: 'pingWidget',
          parameters: [projectScope, widgetId],
          responses: {
            [status]: status === 202 ? accepted(response) : response,
            ...(alsoAccepted ? { 202: accepted(response) } : {})
          },
          summary: 'Ping a widget',
          'x-photon-behavior': { ...MARKED, openWorld: true }
        }
      }
    })
    const answered = object({
      outcome: { const: 'answered', type: 'string' },
      statusCode: { type: 'integer' }
    })
    const unanswered = object({
      outcome: { const: 'unanswered', type: 'string' },
      reason: text
    })
    const pings = json({ oneOf: [answered, unanswered] })
    const pingTable = (succeeds: Record<string, boolean | string>) =>
      generated({
        pingWidget: {
          command: ['project', 'widget', 'ping'],
          kind: 'generated',
          succeeds
        }
      })
    const errorsOf = (
      succeeds: Record<string, boolean | string>,
      status?: number
    ) => planFor(ping(pings, status), pingTable(succeeds)).errors

    const result = planFor(
      ping(pings),
      pingTable({ outcome: 'answered', statusCode: '2XX' })
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]?.write).toMatchObject({
      journal: 'none',
      succeeds: { outcome: 'answered', statusCode: '2XX' }
    })
    expect(errorsOf({ delivered: true })).toContain(
      "pingWidget: the name table's succeeds field delivered isn't in its response."
    )
    expect(errorsOf({ reason: '2XX' })).toContain(
      "pingWidget: the name table's succeeds field reason takes a status class, but isn't an integer."
    )
    expect(errorsOf({ outcome: 'answerd' })).toContain(
      "pingWidget: the name table's succeeds field outcome is never answerd in its response."
    )
    expect(errorsOf({ reason: true })).toContain(
      "pingWidget: the name table's succeeds field reason isn't a boolean in its response."
    )
    expect(errorsOf({})).toContain(
      "pingWidget: the name table's succeeds names no response field, so every response would count as success."
    )
    expect(errorsOf({ outcome: 'unanswered', statusCode: '2XX' })).toContain(
      "pingWidget: no shape of its response has every value the name table's succeeds gives (outcome, statusCode), so the command could never succeed."
    )
    expect(errorsOf({ outcome: 'answered' }, 202)).toContain(
      'pingWidget: the name table says what its response means when it succeeds, but it answers 202, which says only that Photon accepted it.'
    )
    expect(
      planFor(
        ping(pings, 200, true),
        pingTable({ outcome: 'answered', statusCode: '2XX' })
      ).errors
    ).toContain(
      'pingWidget: the name table says what its response means when it succeeds, but it can also answer 202, which says only that Photon accepted it.'
    )
    expect(
      planFor(
        widgetPaths,
        generated({
          getWidget: { kind: 'generated', succeeds: { firstName: 'Ada' } }
        })
      ).errors
    ).toContain(
      'getWidget: the name table says what its response means when it succeeds, but it is a read, which always succeeds when Photon answers.'
    )
  })

  test("adds steps to a write's error for the problem codes its contract answers with, and keeps no record of one marked unrecorded", () => {
    const disabled = {
      content: {
        'application/problem+json': {
          schema: object({ code: { const: 'WIDGET_DISABLED', type: 'string' } })
        }
      },
      description: 'The widget is disabled.'
    }
    const ping = (parameters: Json[] = []): Json => ({
      '/v1/projects/{id}/widgets/{widgetId}/pings': {
        post: {
          operationId: 'pingWidget',
          parameters: [projectScope, widgetId, ...parameters],
          responses: { 200: json(object({ outcome: text })), 409: disabled },
          summary: 'Ping a widget',
          'x-photon-behavior': { ...MARKED, openWorld: true }
        }
      }
    })
    const steps = {
      WIDGET_DISABLED: [
        {
          description: 'Enable it',
          run: 'project widget edit {widgetId} --status enabled'
        }
      ]
    }
    const pingTable = (entry: NameTable['operations'][string]) =>
      generated({
        pingWidget: {
          command: ['project', 'widget', 'ping'],
          kind: 'generated',
          ...entry
        }
      })

    const result = planFor(ping(), pingTable({ steps, unrecorded: true }))

    expect(result.errors).toEqual([])
    expect(result.generated[0]?.write).toMatchObject({
      journal: 'none',
      steps,
      unrecorded: true
    })
    expect(result.routes).toEqual([
      expect.objectContaining({
        operationId: 'pingWidget',
        unrecorded: true
      })
    ])
    expect(
      planFor(
        ping(),
        pingTable({
          steps: {
            WIDGET_GONE: [
              { description: 'Create it', run: 'project widget create' }
            ]
          }
        })
      ).errors
    ).toContain(
      'pingWidget: the name table gives steps for WIDGET_GONE, which its contract never answers with.'
    )
    expect(
      planFor(
        ping(),
        pingTable({
          steps: {
            WIDGET_DISABLED: [
              { description: 'Enable it', run: 'project widget edit {widget}' }
            ]
          }
        })
      ).errors
    ).toContain(
      "pingWidget: the name table's step for WIDGET_DISABLED names {widget}, which isn't a path parameter."
    )
    const keyed = planFor(
      ping([idempotencyKey]),
      pingTable({ unrecorded: true })
    )
    expect(keyed.errors).toContain(
      'pingWidget: the name table marks it unrecorded, but it takes Idempotency-Key, which its journal record holds.'
    )
    expect(keyed.routes).toEqual([
      expect.not.objectContaining({ unrecorded: true })
    ])
    expect(
      planFor(
        widgetPaths,
        generated({
          getWidget: { kind: 'generated', steps, unrecorded: true }
        })
      ).errors
    ).toEqual(
      expect.arrayContaining([
        "getWidget: the name table gives it steps for an error, but it is a read, and only a write's error takes them.",
        'getWidget: the name table marks it unrecorded, but it is a read, which the operation journal never records.'
      ])
    )
  })

  test('records the refusal the production test expects, only for a problem code its contract answers with and a command it runs', () => {
    const disabled = {
      content: {
        'application/problem+json': {
          schema: object({ code: { const: 'WIDGET_DISABLED', type: 'string' } })
        }
      },
      description: 'The widget is disabled.'
    }
    const ping: Json = {
      '/v1/projects/{id}/widgets/{widgetId}/pings': {
        post: {
          operationId: 'pingWidget',
          parameters: [projectScope, widgetId],
          responses: { 200: json(object({ outcome: text })), 409: disabled },
          summary: 'Ping a widget',
          'x-photon-behavior': { ...MARKED, openWorld: true }
        }
      }
    }
    const pingTable = (entry: NameTable['operations'][string]) =>
      generated({
        pingWidget: {
          command: ['project', 'widget', 'ping'],
          kind: 'generated',
          ...entry
        }
      })

    const result = planFor(ping, pingTable({ expectError: 'WIDGET_DISABLED' }))

    expect(result.errors).toEqual([])
    expect(result.generated[0]).toMatchObject({
      expectError: 'WIDGET_DISABLED'
    })
    expect(result.generated[0]).not.toHaveProperty('needs')
    expect(
      planFor(ping, pingTable({ expectError: 'WIDGET_GONE' })).errors
    ).toContain(
      'pingWidget: the name table expects the production test to get WIDGET_GONE, which its contract never answers with.'
    )
    expect(
      planFor(
        ping,
        pingTable({ expectError: 'WIDGET_DISABLED', needs: 'a widget' })
      ).errors
    ).toContain(
      'pingWidget: the name table expects the production test to get its error, but also skips it there for what it needs.'
    )
  })

  test('routes a write the name table generates no command for, with its confirm mark, and no read', () => {
    const result = planFor(
      {
        ...widgetPaths,
        '/v1/projects/{id}/gadgets': {
          post: {
            operationId: 'buyGadget',
            parameters: [projectScope, idempotencyKey],
            responses: { 200: json(widget) },
            summary: 'Buy a gadget',
            'x-photon-behavior': MARKED
          }
        }
      },
      generated({ ...widgetTable.operations, buyGadget: { confirm: true } })
    )
    expect(
      result.generated.map(({ operationId }) => operationId)
    ).not.toContain('buyGadget')
    expect(result.routes).toEqual([
      {
        confirm: true,
        journal: 'keyed',
        method: 'post',
        operationId: 'buyGadget',
        path: '/v1/projects/{id}/gadgets'
      }
    ])
  })

  test('route every write of the pinned contract, and confirm the four that charge money', async () => {
    const { apiRoutes } = await import(
      '../src/commands/generated/routes.gen.ts'
    )
    const contract = JSON.parse(
      await readFile(
        new URL('../openapi/openapi.json', import.meta.url),
        'utf8'
      )
    ) as { paths: Record<string, Record<string, unknown>> }
    const writes = Object.entries(contract.paths).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => ['delete', 'patch', 'post', 'put'].includes(method))
        .map((method) => `${method} ${path}`)
    )
    expect(
      apiRoutes.map(({ method, path }) => `${method} ${path}`).sort()
    ).toEqual(writes.sort())
    const charges = [
      'provisionImessageDedicatedLine',
      'provisionWhatsappDedicatedLine',
      'purchaseSmsNumber',
      'subscribeSso'
    ]
    expect(
      apiRoutes
        .filter(({ operationId }) => charges.includes(operationId))
        .map(({ confirm, operationId }) => ({ confirm, operationId }))
        .sort((first, second) =>
          first.operationId.localeCompare(second.operationId)
        )
    ).toEqual(charges.map((operationId) => ({ confirm: true, operationId })))
  })

  test('confirms a charge the name table marks, and fails on a read-only or read one it marks', () => {
    expect(
      planFor(deleteWidget(MARKED), deleteTable({ confirm: true })).generated[0]
        ?.write?.confirm
    ).toBe(true)
    expect(
      planFor(
        deleteWidget({ ...MARKED, readOnly: true }),
        deleteTable({ confirm: true })
      ).errors
    ).toContain(
      'deleteWidget: the name table marks it confirm, but its risk marks say read-only, which never confirms.'
    )
    expect(
      planFor(
        widgetPaths,
        generated({ ...widgetTable.operations, getWidget: { confirm: true } })
      ).errors
    ).toContain(
      'getWidget: the name table marks a read confirm; only writes confirm.'
    )
  })

  test('marks the two operations that charge money without being destructive or open-world', () => {
    expect(
      Object.entries(NAME_TABLE.operations)
        .filter(([, entry]) => entry.confirm === true)
        .map(([operationId]) => operationId)
        .sort()
    ).toEqual(
      expect.arrayContaining([
        'provisionImessageDedicatedLine',
        'provisionWhatsappDedicatedLine'
      ])
    )
  })

  test('takes --idempotency-key and a keyed journal record from the Idempotency-Key header', () => {
    const [operation] = planFor(
      deleteWidget(MARKED, [idempotencyKey]),
      deleteTable()
    ).generated
    expect(operation?.write).toEqual({
      confirm: false,
      idempotencyKey: 'Idempotency-Key',
      journal: 'keyed'
    })
    expect(operation?.options).toEqual([])
    expect(lockOf(operation === undefined ? [] : [operation])).toEqual({
      deleteWidget: {
        command: ['project', 'widget', 'delete'],
        flags: ['idempotency-key', 'yes']
      }
    })
  })

  test('keeps a hidden --idempotency-key the name table marks ignored where the contract dropped the header, and fails where it still has it', () => {
    const idempotent = { ...MARKED, idempotent: true }
    const [operation] = planFor(
      deleteWidget(idempotent),
      deleteTable({ ignoredIdempotencyKey: true })
    ).generated
    expect(operation?.write).toEqual({
      confirm: false,
      deletes: true,
      ignoredIdempotencyKey: true,
      journal: 'natural'
    })
    expect(lockOf(operation === undefined ? [] : [operation])).toEqual({
      deleteWidget: {
        command: ['project', 'widget', 'delete'],
        flags: ['idempotency-key', 'yes']
      }
    })
    expect(
      planFor(
        deleteWidget(idempotent, [idempotencyKey]),
        deleteTable({ ignoredIdempotencyKey: true })
      ).errors
    ).toContain(
      'deleteWidget: the name table marks its --idempotency-key ignored, but its contract takes Idempotency-Key.'
    )
  })

  const post = (operationId: string, parameters: readonly Json[]): Json => ({
    operationId,
    parameters,
    responses: { 200: json(widget) },
    summary: `Summary of ${operationId}`,
    'x-photon-behavior': MARKED
  })

  test('names the generated read at its path, or a level up but not for a create, as what shows a write that never replays', () => {
    const gadgetId: Json = {
      in: 'path',
      name: 'gadgetId',
      required: true,
      schema: {
        pattern: '^pho_gdt_[0-7][0-9a-hjkmnp-tv-z]{25}$',
        type: 'string'
      }
    }
    const result = planFor(
      {
        ...widgetPaths,
        '/v1/projects/{id}/gadgets/{gadgetId}': {
          ...get('getGadget', [
            projectScope,
            gadgetId,
            { ...described('revision'), required: true }
          ]),
          delete: { ...post('deleteGadget', [projectScope, gadgetId]) }
        },
        '/v1/projects/{id}/widgets': {
          ...get('listWidgets', [projectScope, ...paging], widgetPage),
          post: post('createWidget', [projectScope])
        },
        '/v1/projects/{id}/widgets/{widgetId}': {
          ...get('getWidget', [projectScope, widgetId]),
          delete: { ...post('deleteWidget', [projectScope, widgetId]) },
          patch: post('editWidget', [projectScope, widgetId, idempotencyKey])
        },
        '/v1/projects/{id}/widgets/{widgetId}/archive': {
          post: post('archiveWidget', [projectScope, widgetId])
        },
        '/v1/projects/{id}/widgets/{widgetId}/children': {
          post: post('createChild', [projectScope, widgetId])
        },
        '/v1/projects/{id}/widgets/{widgetId}/parts': {
          post: post('createPart', [projectScope, widgetId])
        },
        '/v1/projects/{id}/widgets/{widgetId}/primary': {
          post: post('makePrimary', [projectScope, widgetId])
        }
      },
      generated(
        {
          ...widgetTable.operations,
          archiveWidget: { kind: 'generated' },
          createChild: {
            command: ['project', 'widget', 'child', 'create'],
            kind: 'generated'
          },
          createPart: { kind: 'generated' },
          createWidget: { kind: 'generated' },
          deleteGadget: { kind: 'generated' },
          deleteWidget: { kind: 'generated' },
          editWidget: { kind: 'generated' },
          getGadget: { kind: 'generated' },
          makePrimary: { kind: 'generated' }
        },
        {
          'project gadget': 'Gadgets',
          'project widget': 'Widgets',
          'project widget child': 'Children',
          'project widget part': 'Parts'
        }
      )
    )
    expect(result.errors).toEqual([])
    const widgetView = {
      arguments: ['widgetId'],
      command: ['project', 'widget', 'view']
    }
    expect(
      Object.fromEntries(
        result.generated
          .filter(({ write }) => write !== undefined)
          .map(({ operationId, write }) => [operationId, write?.view])
      )
    ).toEqual({
      archiveWidget: widgetView,
      createChild: undefined,
      createPart: undefined,
      createWidget: {
        arguments: [],
        command: ['project', 'widget', 'list']
      },
      deleteGadget: undefined,
      deleteWidget: widgetView,
      editWidget: undefined,
      makePrimary: widgetView
    })
  })

  test("names no read that acts outside the write's organization or project", () => {
    const organizationScope: Json = {
      in: 'path',
      name: 'organizationId',
      required: true,
      schema: text
    }
    const result = planFor(
      {
        '/v1/organizations': get('listOrganizations', paging, widgetPage),
        '/v1/organizations/{organizationId}': {
          delete: post('deleteOrganization', [organizationScope])
        }
      },
      generated(
        {
          deleteOrganization: { kind: 'generated' },
          listOrganizations: { kind: 'generated' }
        },
        { org: 'Organizations' }
      ),
      { handWritten: { kind: () => undefined, moved: () => undefined } }
    )
    expect(result.errors).toEqual([])
    expect(
      result.generated.map(({ operationId, write }) => [
        operationId,
        write?.view
      ])
    ).toEqual([
      ['deleteOrganization', undefined],
      ['listOrganizations', undefined]
    ])
  })

  test('lists each write without all four marks in the parity report with a warning', () => {
    const result = planFor(
      {
        ...deleteWidget(undefined),
        '/v1/projects/{id}/widgets': {
          post: {
            operationId: 'createWidget',
            parameters: [projectScope],
            responses: { 201: json(widget) },
            summary: 'Create a widget',
            'x-photon-behavior': MARKED
          }
        },
        '/v1/projects/{id}/widgets/{widgetId}/archive': {
          post: {
            operationId: 'archiveWidget',
            parameters: [projectScope, widgetId],
            responses: { 200: json(widget) },
            summary: 'Archive a widget',
            'x-photon-behavior': { destructive: true }
          }
        }
      },
      deleteTable()
    )
    expect(result.unmarked).toEqual([
      {
        missing: ['destructive', 'idempotent', 'openWorld', 'readOnly'],
        operationId: 'deleteWidget'
      },
      {
        missing: ['idempotent', 'openWorld', 'readOnly'],
        operationId: 'archiveWidget'
      }
    ])
    expect(
      parityReport(result, { operations: new Set(), unknown: [] }, {})
    ).toEqual([
      'covered 1 of 3 public operations',
      'gap createWidget: not in the name table',
      'gap archiveWidget: not in the name table',
      'warning deleteWidget: no risk marks, so it confirms until its service sets them in x-photon-behavior',
      "warning archiveWidget: x-photon-behavior has no idempotent, openWorld, readOnly, so MCP's default applies to each until its service sets them"
    ])
    expect(
      parityReport(
        result,
        {
          operations: new Set(['archiveWidget']),
          unknown: []
        },
        {}
      ).filter((line) => line.startsWith('warning'))
    ).toEqual([
      'warning deleteWidget: no risk marks, so it confirms until its service sets them in x-photon-behavior'
    ])
    expect(
      parityReport(
        result,
        {
          operations: new Set(['archiveWidget', 'deleteWidget']),
          unknown: []
        },
        {}
      ).filter((line) => line.startsWith('warning'))
    ).toEqual([
      'warning deleteWidget: no risk marks, so it confirms until its service sets them in x-photon-behavior'
    ])
  })

  const createWidget = (body: Json, required = true): Json => ({
    '/v1/projects/{id}/widgets': {
      post: {
        operationId: 'createWidget',
        parameters: [projectScope],
        requestBody: { ...json(body), required },
        responses: { 201: json(widget) },
        summary: 'Create a widget',
        'x-photon-behavior': MARKED
      }
    }
  })
  const createTable = generated({ createWidget: { kind: 'generated' } })

  test('makes each top-level body field a flag, a nested one a JSON flag, and takes --input', () => {
    const result = planFor(
      createWidget({
        properties: {
          createdAt: { description: 'Set by Photon', readOnly: true, ...text },
          name: { description: 'Its name', ...text },
          settings: { description: 'Its settings', ...object({}) },
          tags: {
            description: 'Its tags',
            items: text,
            maxItems: 3,
            type: 'array'
          }
        },
        required: ['name'],
        type: 'object'
      }),
      createTable
    )
    expect(result.errors).toEqual([])
    const [operation] = result.generated
    expect(operation?.options).toEqual([
      {
        description: 'Its name',
        field: 'name',
        in: 'body',
        name: 'name',
        required: true,
        type: 'string'
      },
      {
        description: 'Its settings',
        field: 'settings',
        in: 'body',
        name: 'settings',
        type: 'json'
      },
      {
        description: 'Its tags',
        field: 'tags',
        in: 'body',
        maxItems: 3,
        name: 'tags',
        type: 'json'
      }
    ])
    expect(operation?.write).toEqual({
      body: 'required',
      confirm: false,
      journal: 'none'
    })
    expect(lockOf(operation === undefined ? [] : [operation])).toMatchObject({
      createWidget: { flags: ['input', 'name', 'settings', 'tags', 'yes'] }
    })
  })

  test("names the body field of the Space a send goes to, and fails on one that never asks or isn't in the body", () => {
    const body = {
      properties: { spaceId: { description: 'Its space', ...text } },
      type: 'object'
    }
    const table = (entry: NameTableEntry) =>
      generated({ createWidget: { kind: 'generated', ...entry } })
    const asks = planFor(
      createWidget(body),
      table({ channel: 'spaceId', confirm: true })
    )
    expect(asks.errors).toEqual([])
    expect(asks.generated[0]?.write).toMatchObject({
      channel: 'spaceId',
      confirm: true
    })
    expect(
      planFor(createWidget(body), table({ channel: 'spaceId' })).errors
    ).toContain(
      'createWidget: the name table names its channel, but it never asks, so no question names it.'
    )
    expect(
      planFor(createWidget(body), table({ channel: 'roomId', confirm: true }))
        .errors
    ).toContain(
      "createWidget: the name table's channel field roomId isn't in every shape of its request body."
    )
  })

  test("takes a secret body field only from a file: its flag ends in -file, and the name table can't mark a field the body lacks", () => {
    const body = {
      properties: {
        headers: { description: 'Its headers', ...object({}) },
        name: { description: 'Its name', ...text }
      },
      type: 'object'
    }
    const table = (secrets: string[]) =>
      generated({ createWidget: { kind: 'generated', secrets } })
    const result = planFor(createWidget(body), table(['headers']))
    expect(result.errors).toEqual([])
    const [operation] = result.generated
    expect(operation?.options).toEqual([
      {
        description: 'Its headers',
        field: 'headers',
        in: 'body',
        name: 'headers-file',
        secret: true,
        type: 'json'
      },
      {
        description: 'Its name',
        field: 'name',
        in: 'body',
        name: 'name',
        type: 'string'
      }
    ])
    expect(lockOf(operation === undefined ? [] : [operation])).toMatchObject({
      createWidget: { flags: ['headers-file', 'input', 'name', 'yes'] }
    })
    expect(planFor(createWidget(body), table(['token'])).errors).toContain(
      "createWidget: the name table marks token secret, which isn't a field of the request body."
    )
  })

  test('sends If-Match from the generated read at its path when that read requires a string etag, and not otherwise', () => {
    const ifMatch = {
      description: 'An entity tag',
      in: 'header',
      name: 'If-Match',
      schema: text
    }
    const paths = (tagged: Json): Json => ({
      '/v1/projects/{id}/widgets/{widgetId}': {
        ...get(
          'getWidget',
          [projectScope, widgetId],
          json({
            properties: { etag: text, name: text },
            required: tagged.required,
            type: 'object'
          })
        ),
        patch: {
          operationId: 'updateWidget',
          parameters: [projectScope, widgetId, ifMatch],
          requestBody: json({
            properties: { name: { description: 'Its name', ...text } },
            type: 'object'
          }),
          responses: { 200: json(widget) },
          summary: 'Update a widget',
          'x-photon-behavior': MARKED
        }
      }
    })
    const table = generated({
      getWidget: { kind: 'generated' },
      updateWidget: { kind: 'generated' }
    })
    const update = (tagged: Json) =>
      planFor(paths(tagged), table).generated.find(
        ({ operationId }) => operationId === 'updateWidget'
      )
    expect(update({ required: ['etag'] })?.write?.ifMatch).toEqual({
      field: 'etag',
      operationId: 'getWidget'
    })
    expect(update({ required: [] })?.write?.ifMatch).toBeUndefined()
  })

  test('takes a body of several shapes, each field required only where every shape requires it, and records the shapes', () => {
    const shape = (properties: Json, required: string[]): Json => ({
      properties,
      required,
      type: 'object'
    })
    const name = { description: 'Its name', ...text }
    const result = planFor(
      createWidget({
        anyOf: [
          shape({ name, shade: { description: 'Its shade', ...text } }, [
            'name',
            'shade'
          ]),
          shape({ name, size: { description: 'Its size', type: 'integer' } }, [
            'name',
            'size'
          ])
        ]
      }),
      createTable
    )
    expect(result.errors).toEqual([])
    const [operation] = result.generated
    expect(
      operation?.options.map(({ name: flag, required }) => [
        flag,
        required === true
      ])
    ).toEqual([
      ['name', true],
      ['shade', false],
      ['size', false]
    ])
    expect(operation?.write?.shapes).toEqual([
      { fields: ['name', 'shade'], required: ['name', 'shade'] },
      { fields: ['name', 'size'], required: ['name', 'size'] }
    ])
  })

  test('makes a nullable scalar a flag of its own type, and keeps a nullable object a JSON flag', () => {
    const result = planFor(
      createWidget({
        properties: {
          city: {
            anyOf: [{ maxLength: 255, ...text }, { type: 'null' }],
            description: 'Its city'
          },
          settings: {
            anyOf: [object({}), { type: 'null' }],
            description: 'Its settings'
          }
        },
        type: 'object'
      }),
      createTable
    )
    expect(result.errors).toEqual([])
    expect(
      result.generated[0]?.options.map(({ name, type }) => [name, type])
    ).toEqual([
      ['city', 'string'],
      ['settings', 'json']
    ])
    // --clear-city sends the scalar null, as --input can; a JSON flag takes
    // null as its value.
    expect(
      result.generated[0]?.options.map(({ name, nullable }) => [name, nullable])
    ).toEqual([
      ['city', true],
      ['settings', undefined]
    ])
    expect(lockOf(result.generated)).toMatchObject({
      createWidget: {
        flags: ['city', 'clear-city', 'input', 'settings', 'yes']
      }
    })
  })

  test("fails when a nullable field's --clear- flag would take another field's flag", () => {
    expect(
      planFor(
        createWidget({
          properties: {
            city: {
              anyOf: [text, { type: 'null' }],
              description: 'Its city'
            },
            clearCity: { description: 'Whether to clear it', type: 'boolean' }
          },
          type: 'object'
        }),
        createTable
      ).errors
    ).toEqual([
      'createWidget: --clear-city is taken twice; give the field another flag name in the name table.'
    ])
  })

  test("takes the discriminator as an optional flag with each shape's value as a choice, and records the value of each shape, even of one", () => {
    const shape = (
      kind: string,
      properties: Json,
      required: string[]
    ): Json => ({
      properties: {
        kind: { const: kind, description: `A ${kind} widget.`, ...text },
        ...properties
      },
      required: ['kind', ...required],
      type: 'object'
    })
    const shade = { description: 'Its shade', ...text }
    const size = { description: 'Its size', type: 'integer' }
    const kinds = planFor(
      createWidget({
        discriminator: { propertyName: 'kind' },
        oneOf: [
          shape('painted', { shade }, ['shade']),
          shape('sized', { size }, ['size'])
        ]
      }),
      createTable
    )
    expect(kinds.errors).toEqual([])
    const [operation] = kinds.generated
    expect(
      operation?.options.map(({ choices, name, required }) => [
        name,
        required === true,
        choices
      ])
    ).toEqual([
      ['kind', false, ['painted', 'sized']],
      ['shade', false, undefined],
      ['size', false, undefined]
    ])
    expect(operation?.options[0]?.description).toBe(
      'painted: A painted widget. sized: A sized widget.'
    )
    expect(operation?.write?.shapes).toEqual([
      {
        fields: ['kind', 'shade'],
        required: ['kind', 'shade'],
        values: { kind: 'painted' }
      },
      {
        fields: ['kind', 'size'],
        required: ['kind', 'size'],
        values: { kind: 'sized' }
      }
    ])
    const one = planFor(
      createWidget({
        discriminator: { propertyName: 'kind' },
        oneOf: [shape('painted', { shade }, ['shade'])]
      }),
      createTable
    )
    expect(one.errors).toEqual([])
    expect(one.generated[0]?.write?.shapes).toEqual([
      {
        fields: ['kind', 'shade'],
        required: ['kind', 'shade'],
        values: { kind: 'painted' }
      }
    ])
    expect(
      one.generated[0]?.options.find(({ name }) => name === 'shade')?.required
    ).toBe(true)
  })

  test('infers the discriminator of a oneOf without one: the one field each shape requires with a value of its own', () => {
    const name = { description: 'Its name', maxLength: 25, ...text }
    const shape = (mode: string, properties: Json, required: string[]) => ({
      properties: {
        mode: { const: mode, description: `Shows the ${mode} profile.` },
        ...properties
      },
      required: ['mode', ...required],
      type: 'object'
    })
    const modes = planFor(
      createWidget({
        oneOf: [
          shape('project', {}, []),
          shape('none', {}, []),
          shape('custom', { name }, ['name'])
        ]
      }),
      createTable
    )
    expect(modes.errors).toEqual([])
    const [operation] = modes.generated
    expect(
      operation?.options.map(({ choices, name: flag, required }) => [
        flag,
        required === true,
        choices
      ])
    ).toEqual([
      ['mode', false, ['project', 'none', 'custom']],
      ['name', false, undefined]
    ])
    expect(operation?.options[0]?.description).toBe(
      'project: Shows the project profile. none: Shows the none profile. custom: Shows the custom profile.'
    )
    expect(operation?.write?.shapes).toEqual([
      { fields: ['mode'], required: ['mode'], values: { mode: 'project' } },
      { fields: ['mode'], required: ['mode'], values: { mode: 'none' } },
      {
        fields: ['mode', 'name'],
        required: ['mode', 'name'],
        values: { mode: 'custom' }
      }
    ])
  })

  test('infers no discriminator when two fields tell the shapes apart, when two shapes give a field one value, or for an anyOf', () => {
    const shape = (values: Readonly<Record<string, string | Json>>): Json => ({
      properties: Object.fromEntries(
        Object.entries(values).map(([field, value]) => [
          field,
          typeof value === 'string'
            ? { const: value, description: `Its ${field}` }
            : { description: `Its ${field}`, ...value }
        ])
      ),
      required: Object.keys(values),
      type: 'object'
    })
    const gapOf = (body: Json) =>
      planFor(createWidget(body), createTable).gaps.get('createWidget')
    expect(
      gapOf({
        oneOf: [
          shape({ finish: 'painted', kind: 'a' }),
          shape({ finish: 'sized', kind: 'b' })
        ]
      })
    ).toEqual(['body shapes take different values for: finish, kind'])
    const [shared] = planFor(
      createWidget({
        oneOf: [
          shape({ finish: 'painted' }),
          shape({ finish: 'painted', size: text })
        ]
      }),
      createTable
    ).generated
    expect(shared?.options.map(({ choices, name }) => [name, choices])).toEqual(
      [
        ['finish', undefined],
        ['size', undefined]
      ]
    )
    expect(shared?.write?.shapes?.map(({ values }) => values)).toEqual([
      undefined,
      undefined
    ])
    expect(
      gapOf({
        anyOf: [shape({ finish: 'painted' }), shape({ finish: 'sized' })]
      })
    ).toEqual(['body shapes take different values for: finish'])
  })

  test("takes a string's length bounds from the contract, a nullable field's from its string member, and no minimum of 0", () => {
    const result = planFor(
      {
        '/v1/projects/{id}/widgets': {
          post: {
            operationId: 'createWidget',
            parameters: [
              projectScope,
              described('label', { maxLength: 40, minLength: 2, ...text })
            ],
            requestBody: {
              ...json(
                object({
                  name: {
                    description: 'Its name',
                    maxLength: 25,
                    minLength: 1,
                    ...text
                  },
                  nickname: {
                    anyOf: [
                      { maxLength: 12, minLength: 1, ...text },
                      { type: 'null' }
                    ],
                    description: 'Its nickname'
                  },
                  note: {
                    anyOf: [{ maxLength: 320, minLength: 0, ...text }, text],
                    description: 'Its note'
                  },
                  size: {
                    description: 'Its size',
                    maximum: 9,
                    type: 'integer'
                  },
                  tags: {
                    description: 'Its tags',
                    items: { maxLength: 8, ...text },
                    type: 'array'
                  }
                })
              ),
              required: true
            },
            responses: { 201: json(widget) },
            summary: 'Create a widget',
            'x-photon-behavior': MARKED
          }
        }
      },
      createTable
    )
    expect(result.errors).toEqual([])
    expect(
      result.generated[0]?.options.map(({ maxLength, minLength, name }) => [
        name,
        maxLength,
        minLength
      ])
    ).toEqual([
      ['label', 40, 2],
      ['name', 25, 1],
      ['nickname', 12, 1],
      ['note', undefined, undefined],
      ['size', undefined, undefined],
      ['tags', undefined, undefined]
    ])
  })

  test('reports a field two body shapes take different values for, whatever the order of its keywords', () => {
    const shape = (finish: Json, extra: Json): Json => ({
      properties: { finish, ...extra },
      required: ['finish'],
      type: 'object'
    })
    const gapOf = (first: Json, second: Json) =>
      planFor(
        createWidget({
          anyOf: [
            shape(first, { shade: { description: 'Its shade', ...text } }),
            shape(second, {
              size: { description: 'Its size', type: 'integer' }
            })
          ]
        }),
        createTable
      ).gaps.get('createWidget')
    expect(
      gapOf(
        { description: 'Its finish', enum: ['painted'], type: 'string' },
        { description: 'Its finish', enum: ['sized'], type: 'string' }
      )
    ).toEqual(['body shapes take different values for: finish'])
    expect(
      gapOf(
        { description: 'How it is painted', maxLength: 8, type: 'string' },
        Object.fromEntries([
          ['type', 'string'],
          ['maxLength', 8],
          ['description', 'How it is sized']
        ])
      )
    ).toBeUndefined()
  })

  test('keeps --input for itself, and reports a body that is not one JSON object', () => {
    expect(
      planFor(
        createWidget(object({ input: { description: 'Its input', ...text } })),
        createTable
      ).errors
    ).toEqual([
      'createWidget: --input is reserved; give the field another flag name in the name table.'
    ])
    expect(
      planFor(
        createWidget({ items: text, type: 'array' }),
        createTable
      ).gaps.get('createWidget')
    ).toEqual(["the request body isn't one JSON object"])
  })

  const job = {
    properties: {
      jobId: text,
      state: { enum: ['pending', 'running', 'done', 'failed'], type: 'string' }
    },
    required: ['state'],
    type: 'object'
  }
  const refreshContract = (
    monitors: Json,
    schemas: Json = {},
    ok?: Json
  ): Contract =>
    new Contract({
      components: { schemas: { WidgetJob: job, ...schemas } },
      openapi: '3.1.0',
      paths: {
        '/v1/projects/{id}/widgets/{widgetId}/refresh': {
          post: {
            operationId: 'refreshWidget',
            parameters: [projectScope, widgetId],
            responses: {
              ...(ok === undefined ? {} : { 200: json(ok) }),
              202: {
                ...json({ $ref: '#/components/schemas/WidgetJob' }),
                headers: { Location: { schema: text } }
              }
            },
            summary: 'Refresh a widget',
            'x-photon-behavior': MARKED
          }
        },
        ...monitors
      }
    })
  const jobPath = (operationId: string, response: Json): Json => ({
    [`/v1/projects/{id}/${operationId}/{jobId}`]: get(
      operationId,
      [
        projectScope,
        { in: 'path', name: 'jobId', required: true, schema: text }
      ],
      json(response)
    )
  })
  const refreshPlan = (contract: Contract) =>
    plan({
      contract,
      handWritten: handWritten(),
      nameTable: generated({ refreshWidget: { kind: 'generated' } }),
      sdk: sdkOf(contract.operations().map(({ operationId }) => operationId))
    })

  test('settles a 200 that is the same work as its 202, and leaves a 200 that is something else as it is', () => {
    const ref = { $ref: '#/components/schemas/WidgetJob' }
    const accepted = (ok?: Json) =>
      refreshPlan(
        refreshContract(
          jobPath('getJob', ref),
          { Widget: object({ name: text }) },
          ok
        )
      ).generated[0]?.write?.accepted
    expect(accepted(ref)).toEqual({
      field: 'state',
      path: '/v1/projects/{id}/getJob/{jobId}',
      pending: ['pending', 'running'],
      statuses: [200]
    })
    expect(accepted({ $ref: '#/components/schemas/Widget' })).toEqual({
      field: 'state',
      path: '/v1/projects/{id}/getJob/{jobId}',
      pending: ['pending', 'running']
    })
    expect(accepted()?.statuses).toBeUndefined()
  })

  test('follows a 202 through the one GET that returns its work, holds it in a field, or has it as a variant', () => {
    const ref = { $ref: '#/components/schemas/WidgetJob' }
    const held = refreshPlan(
      refreshContract(jobPath('getJob', object({ job: ref })))
    )
    expect(held.errors).toEqual([])
    expect(held.generated[0]?.write?.accepted).toEqual({
      field: 'state',
      holder: 'job',
      path: '/v1/projects/{id}/getJob/{jobId}',
      pending: ['pending', 'running']
    })
    expect(held.generated[0]?.pollSdk).toEqual(['test', 'getJob'])
    expect(lockOf(held.generated)).toMatchObject({
      refreshWidget: { flags: ['no-wait', 'wait', 'yes'] }
    })
    const variant = refreshPlan(
      refreshContract(jobPath('getJob', { oneOf: [ref, object({})] }))
    )
    expect(variant.generated[0]?.write?.accepted).toEqual({
      field: 'state',
      path: '/v1/projects/{id}/getJob/{jobId}',
      pending: ['pending', 'running']
    })
    expect(
      refreshPlan(
        refreshContract({
          ...jobPath('getJob', ref),
          ...jobPath('getOtherJob', ref)
        })
      ).gaps.get('refreshWidget')
    ).toEqual([
      "no one GET operation returns its 202 response, so its Location can't be followed"
    ])
    expect(
      refreshPlan(
        refreshContract(jobPath('getJob', ref), {
          WidgetJob: object({ jobId: text })
        })
      ).gaps.get('refreshWidget')
    ).toEqual([
      'its 202 response has no state or status that says the work is running'
    ])
    expect(
      refreshPlan(
        refreshContract(jobPath('getJob', ref), {
          WidgetJob: { ...job, required: [] }
        })
      ).gaps.get('refreshWidget')
    ).toEqual([
      "its 202 response doesn't require state, so a response without it can't say whether the work is running"
    ])
  })

  test.each(['oneOf', 'anyOf'])(
    'reads a property as required when every %s variant requires it',
    (key) => {
      const ref = { $ref: '#/components/schemas/WidgetJob' }
      const variants = (...required: string[][]) => ({
        WidgetJob: {
          [key]: required.map((names) => ({ ...job, required: names }))
        }
      })
      const everyVariant = refreshPlan(
        refreshContract(
          jobPath('getJob', ref),
          variants(['state'], ['jobId', 'state'])
        )
      )
      expect(everyVariant.errors).toEqual([])
      expect(everyVariant.generated[0]?.write?.accepted?.field).toBe('state')
      expect(
        refreshPlan(
          refreshContract(
            jobPath('getJob', ref),
            variants(['state'], ['jobId'])
          )
        ).gaps.get('refreshWidget')
      ).toEqual([
        "its 202 response doesn't require state, so a response without it can't say whether the work is running"
      ])
    }
  )

  test('follows a dispatched message through the GET whose response extends the same schema', () => {
    const message = {
      properties: {
        messageId: text,
        status: { enum: ['dispatched', 'accepted', 'failed'], type: 'string' }
      },
      required: ['status'],
      type: 'object'
    }
    const extending = (base: string, constraint: Json): Json => ({
      allOf: [{ $ref: `#/components/schemas/${base}` }, constraint]
    })
    const schemas = {
      Message: message,
      OtherMessage: message,
      PlatformMessage: extending('Message', object({ platform: text })),
      WidgetJob: extending('Message', {
        properties: { status: { const: 'dispatched', type: 'string' } },
        required: ['status'],
        type: 'object'
      })
    }
    const result = refreshPlan(
      refreshContract(
        jobPath('getMessage', { $ref: '#/components/schemas/PlatformMessage' }),
        schemas
      )
    )
    expect(result.errors).toEqual([])
    expect(result.generated[0]?.write?.accepted).toEqual({
      field: 'status',
      path: '/v1/projects/{id}/getMessage/{jobId}',
      pending: ['dispatched']
    })
    expect(
      refreshPlan(
        refreshContract(
          jobPath('getMessage', extending('OtherMessage', object({}))),
          schemas
        )
      ).gaps.get('refreshWidget')
    ).toEqual([
      "no one GET operation returns its 202 response, so its Location can't be followed"
    ])
  })

  test("takes the values that say the work runs from the 202's schema and from the GET's other variants", () => {
    const queued = {
      properties: {
        jobId: text,
        state: { enum: ['pending', 'done'], type: 'string' }
      },
      required: ['state'],
      type: 'object'
    }
    const started = object({
      state: { enum: ['running', 'done'], type: 'string' }
    })
    const result = refreshPlan(
      refreshContract(
        jobPath('getJob', {
          oneOf: [{ $ref: '#/components/schemas/WidgetJob' }, started]
        }),
        { WidgetJob: queued }
      )
    )
    expect(result.generated[0]?.write?.accepted?.pending).toEqual([
      'pending',
      'running'
    ])
  })
})
