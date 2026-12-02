import { readFile } from 'node:fs/promises'
import { describe, expect, test } from 'vitest'
import { Contract } from '../scripts/commands/contract.ts'
import { handWritten } from '../scripts/commands/hand-written.ts'
import { parityReport, staleFiles } from '../scripts/commands/index.ts'
import { compareLock, lockOf } from '../scripts/commands/lock.ts'
import { type PlanInput, plan } from '../scripts/commands/model.ts'
import type { NameTable } from '../scripts/commands/name-table.ts'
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
): NameTable => ({ groups, operations })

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

  test('reports paging other than pageToken and pageSize', () => {
    expect(
      gapOf([described('cursor'), described('limit', { type: 'integer' })])
    ).toEqual(['paging: query parameter cursor (use pageToken and pageSize)'])
    expect(gapOf([paging[1] as Json])).toEqual([
      'paging: pageToken and pageSize go together'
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
      'countWidgets: regeneration would remove `project widget count`, which the lock file records. Removing a released command breaks the scripts that run it.'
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
      parityReport(result, { operations: new Set(['getWidget']), unknown: [] })
    ).toEqual([
      'covered 2 of 4 public operations',
      'gap countWidgets: not in the name table',
      'gap refreshWidget: 202 without Location'
    ])
    expect(
      parityReport(result, {
        operations: new Set(['getWidget']),
        unknown: ['projects.retiredWidget']
      })[1]
    ).toBe(
      'not in the public SDK, so not counted: projects.retiredWidget (from config/sdk-methods.json)'
    )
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
// and a 202 whose Location is the billing operation), connectTelegramBot (a
// 202 whose Location holds the operation in its response) and
// deleteWebhookDestination (a path ID, no Idempotency-Key, and
// getWebhookDestination to check it with). The files are committed, so both
// type checks compile what the generator writes.
const FIXTURE_NAME_TABLE: NameTable = {
  groups: {
    'org billing credit': "Read the current organization's credit",
    'org billing project': "Change the plans of the organization's projects",
    'project platform telegram bot': 'Connect Telegram bots',
    'project space': 'Read the Spaces of the current project',
    'project webhook destination': 'Read and delete webhook destinations'
  },
  operations: {
    changePlan: { kind: 'generated' },
    connectTelegramBot: { kind: 'generated' },
    deleteWebhookDestination: { kind: 'generated' },
    getOrganizationCredit: { kind: 'generated' },
    getSpace: { kind: 'generated' },
    getWebhookDestination: { kind: 'generated' },
    listSpaces: { kind: 'generated' },
    previewOrganizationChange: { kind: 'generated' }
  }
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
      'change-plan.gen.ts',
      'connect-telegram-bot.gen.ts',
      'delete-webhook-destination.gen.ts',
      'get-organization-credit.gen.ts',
      'get-space.gen.ts',
      'get-webhook-destination.gen.ts',
      'index.gen.ts',
      'list-spaces.gen.ts',
      'preview-organization-change.gen.ts'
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

  test('read the operation map from the public SDK the CLI pins', async () => {
    const sdk = await publicSdkFunctions()
    expect(sdk.size).toBe(190)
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
      expect(result.generated[0]?.write).toEqual({ confirm, journal })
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

  test('route every write of the pinned contract, and confirm the charges the name table marks', async () => {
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
    expect(
      apiRoutes
        .filter(
          ({ operationId }) =>
            NAME_TABLE.operations[operationId]?.confirm === true
        )
        .map(({ confirm, operationId }) => ({ confirm, operationId }))
        .sort((first, second) =>
          first.operationId.localeCompare(second.operationId)
        )
    ).toEqual(
      [
        'provisionImessageDedicatedLine',
        'provisionWhatsappDedicatedLine',
        'purchaseSmsNumber',
        'subscribeSso'
      ].map((operationId) => ({ confirm: true, operationId }))
    )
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

  test('marks the four operations that charge money without being destructive or open-world', () => {
    expect(
      Object.entries(NAME_TABLE.operations)
        .filter(([, entry]) => entry.confirm === true)
        .map(([operationId]) => operationId)
        .sort()
    ).toEqual(
      expect.arrayContaining([
        'provisionImessageDedicatedLine',
        'provisionWhatsappDedicatedLine',
        'purchaseSmsNumber',
        'subscribeSso'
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
      parityReport(result, { operations: new Set(), unknown: [] })
    ).toEqual([
      'covered 1 of 3 public operations',
      'gap createWidget: not in the name table',
      'gap archiveWidget: not in the name table',
      'warning deleteWidget: no risk marks, so it confirms until its service sets them in x-photon-behavior',
      "warning archiveWidget: x-photon-behavior has no idempotent, openWorld, readOnly, so MCP's default applies to each until its service sets them"
    ])
    expect(
      parityReport(result, {
        operations: new Set(['archiveWidget']),
        unknown: []
      }).filter((line) => line.startsWith('warning'))
    ).toEqual([
      'warning deleteWidget: no risk marks, so it confirms until its service sets them in x-photon-behavior'
    ])
    expect(
      parityReport(result, {
        operations: new Set(['archiveWidget', 'deleteWidget']),
        unknown: []
      }).filter((line) => line.startsWith('warning'))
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
  const refreshContract = (monitors: Json, schemas: Json = {}): Contract =>
    new Contract({
      components: { schemas: { WidgetJob: job, ...schemas } },
      openapi: '3.1.0',
      paths: {
        '/v1/projects/{id}/widgets/{widgetId}/refresh': {
          post: {
            operationId: 'refreshWidget',
            parameters: [projectScope, widgetId],
            responses: {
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
