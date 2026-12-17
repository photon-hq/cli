import { describe, expect, test } from 'vitest'
import type {
  GetUserLocationOutput,
  GetUserNotificationStatusOutput,
  ListSpaceLocationsOutput
} from '#sdk-operations'
import { type Declared, startFakeApi } from './golden/support.ts'

// project user location view, project user notification-status view and
// project space location list are generated from the API contract. Photon
// asks the platform live, through one of the project's agent lines, what a
// person shares with that line. --json prints Photon's answer as it is, and
// text shows each of its fields.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const SPACE_ID = 'pho_spc_00000000000000000000000001'
const AGENT_ID = 'pho_usr_00000000000000000000000001'
const PERSON_ID = 'pho_usr_00000000000000000000000002'
const PROJECT_PATH = `/v1/projects/${PROJECT_ID}`
const LOCATION = `${PROJECT_PATH}/users/${PERSON_ID}/location?actorId=${AGENT_ID}`
const NOTIFICATION_STATUS = `${PROJECT_PATH}/users/${PERSON_ID}/notification-status?actorId=${AGENT_ID}`
const SPACE_LOCATIONS = `${PROJECT_PATH}/spaces/${SPACE_ID}/locations`
const ADDRESS = '1 Market St, San Francisco, CA 94105'
const COORDINATES = {
  accuracyMeters: 12,
  latitude: 37.7936,
  longitude: -122.3949
}
const LOCATED_AT = '2026-07-31T17:58:00.000Z'

const location = {
  address: ADDRESS,
  coordinates: COORDINATES,
  locatedAt: LOCATED_AT
} satisfies Declared<GetUserLocationOutput>

// The person shares their location, but the platform has no current fix.
const noFix = {
  address: null,
  coordinates: null,
  locatedAt: null
} satisfies Declared<GetUserLocationOutput>

const spaceLocations = {
  items: [
    { ...location, userId: PERSON_ID },
    { ...noFix, userId: AGENT_ID }
  ]
} satisfies Declared<ListSpaceLocationsOutput>

const USER_LOCATION = [
  'project',
  'user',
  'location',
  'view',
  PERSON_ID,
  '--project',
  PROJECT_ID
]
const NOTIFICATION = [
  'project',
  'user',
  'notification-status',
  'view',
  PERSON_ID,
  '--project',
  PROJECT_ID
]
const ACTOR = ['--actor-id', AGENT_ID]
const SPACE = [
  'project',
  'space',
  'location',
  'list',
  SPACE_ID,
  '--project',
  PROJECT_ID
]

const errorOf = (stdout: string) =>
  (JSON.parse(stdout) as { error: Record<string, unknown> }).error

describe('project user location view', () => {
  test('text shows every field of the location, and --json prints it unchanged', async () => {
    const api = await startFakeApi([
      { body: location, method: 'GET', path: LOCATION },
      { body: location, method: 'GET', path: LOCATION }
    ])
    try {
      const text = await api.run([...USER_LOCATION, ...ACTOR])
      const json = await api.run([...USER_LOCATION, ...ACTOR, '--json'])

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe(
        [
          "Get a User's shared location",
          `Address      ${ADDRESS}`,
          `Coordinates  ${JSON.stringify(COORDINATES)}`,
          `Located at   ${LOCATED_AT}`,
          ''
        ].join('\n')
      )
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual(location)
    } finally {
      await api.close()
    }
  })

  test('with no current fix, text shows each field as empty', async () => {
    const api = await startFakeApi([
      { body: noFix, method: 'GET', path: LOCATION }
    ])
    try {
      const text = await api.run([...USER_LOCATION, ...ACTOR])

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe(
        [
          "Get a User's shared location",
          'Address      —',
          'Coordinates  —',
          'Located at   —',
          ''
        ].join('\n')
      )
    } finally {
      await api.close()
    }
  })

  test("passes on Photon's LOCATION_NOT_SHARED", async () => {
    const api = await startFakeApi([
      {
        body: {
          code: 'LOCATION_NOT_SHARED',
          detail:
            "This person isn't sharing their location with this line in Find My.",
          status: 404,
          title: 'Location Not Shared'
        },
        method: 'GET',
        path: LOCATION,
        status: 404
      }
    ])
    try {
      const json = await api.run([...USER_LOCATION, ...ACTOR, '--json'])

      expect(json.exitCodes).toEqual([1])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'LOCATION_NOT_SHARED',
        message:
          "This person isn't sharing their location with this line in Find My.",
        retryable: false
      })
    } finally {
      await api.close()
    }
  })
})

describe('project user notification-status view', () => {
  test.each([true, false])(
    'text shows silenced %s, and --json prints the answer unchanged',
    async (silenced) => {
      const status = {
        silenced
      } satisfies Declared<GetUserNotificationStatusOutput>
      const api = await startFakeApi([
        { body: status, method: 'GET', path: NOTIFICATION_STATUS },
        { body: status, method: 'GET', path: NOTIFICATION_STATUS }
      ])
      try {
        const text = await api.run([...NOTIFICATION, ...ACTOR])
        const json = await api.run([...NOTIFICATION, ...ACTOR, '--json'])

        expect(text.exitCodes).toEqual([])
        expect(text.stdout).toBe(
          `Get a User's notification status\nSilenced  ${String(silenced)}\n`
        )
        expect(json.exitCodes).toEqual([])
        expect(JSON.parse(json.stdout)).toEqual(status)
      } finally {
        await api.close()
      }
    }
  )
})

describe.each([
  ['project user location view', USER_LOCATION],
  ['project user notification-status view', NOTIFICATION]
])('%s without --actor-id', (_, args) => {
  test('fails naming --actor-id, exits 2, and sends nothing', async () => {
    const api = await startFakeApi([])
    try {
      const json = await api.run([...args, '--json'])

      expect(json.exitCodes).toEqual([2])
      expect(errorOf(json.stdout)).toMatchObject({
        code: 'ARGUMENT_VALIDATION',
        issues: [{ message: "Option '--actor-id' is required" }]
      })
      expect(api.requests).toEqual([])
    } finally {
      await api.close()
    }
  })
})

describe('project space location list', () => {
  test('text shows every field of each location in a table, and --json prints the list unchanged', async () => {
    const api = await startFakeApi([
      { body: spaceLocations, method: 'GET', path: SPACE_LOCATIONS },
      { body: spaceLocations, method: 'GET', path: SPACE_LOCATIONS }
    ])
    try {
      const text = await api.run(SPACE)
      const json = await api.run([...SPACE, '--json'])

      expect(text.exitCodes).toEqual([])
      const coordinates = JSON.stringify(COORDINATES)
      const width = coordinates.length + 2
      expect(text.stdout).toBe(
        [
          `USER ID                             ADDRESS                               ${'COORDINATES'.padEnd(width)}LOCATED AT`,
          `${PERSON_ID}  ${ADDRESS}  ${coordinates}  ${LOCATED_AT}`,
          `${AGENT_ID}  ${'—'.padEnd(ADDRESS.length + 2)}${'—'.padEnd(width)}—`,
          ''
        ].join('\n')
      )
      expect(json.exitCodes).toEqual([])
      expect(JSON.parse(json.stdout)).toEqual(spaceLocations)
      expect(api.requests.map(({ path }) => path)).toEqual([
        SPACE_LOCATIONS,
        SPACE_LOCATIONS
      ])
    } finally {
      await api.close()
    }
  })

  test('sends --actor-id as actorId, and says when no one shares a location', async () => {
    const path = `${SPACE_LOCATIONS}?actorId=${AGENT_ID}`
    const api = await startFakeApi([
      { body: { items: [] }, method: 'GET', path },
      { body: { items: [] }, method: 'GET', path }
    ])
    try {
      const text = await api.run([...SPACE, ...ACTOR])
      const json = await api.run([...SPACE, ...ACTOR, '--json'])

      expect(text.exitCodes).toEqual([])
      expect(text.stdout).toBe('')
      expect(text.stderr).toBe('No items found.\n')
      expect(JSON.parse(json.stdout)).toEqual({ items: [] })
    } finally {
      await api.close()
    }
  })
})
