import {
  CreateEmailInboxOutputSchema,
  DeleteEmailInboxOutputSchema,
  type GetEmailInboxOperationOutput,
  GetEmailInboxOperationOutputSchema,
  type GetEmailInboxOutput,
  GetEmailInboxOutputSchema,
  GetProjectEmailPlatformOutputSchema
} from '#sdk-operations'
import {
  type Declared,
  type FakeRoute,
  type GoldenCase,
  printsResponse,
  withNewField
} from './support.ts'

// Hosted email inboxes: the domains a project can create them on, an
// inbox's creation and release, each followed through its operation, and
// the inbox and operation reads.

const PROJECT_ID = 'pho_prj_00000000000000000000000001'
const PROJECT = ['--project', PROJECT_ID]
const EMAIL = `/v1/projects/${PROJECT_ID}/platforms/email`
const INBOXES = `${EMAIL}/inboxes`
const OPERATIONS = `${EMAIL}/operations`
const INBOX_ID = 'pho_res_01h455vb4pex5vsknk084sn04a'
const CREATE_ID = 'pho_opr_01h455vb4pex5vsknk084sn04a'
const RELEASE_ID = 'pho_opr_01h455vb4pex5vsknk084sn04b'
const ADDRESS = 'k3q9x2m7p1@bots.love'
const createdAt = '2026-07-31T18:00:00.000Z'
const completedAt = '2026-07-31T18:00:04.000Z'

type Operation = Declared<GetEmailInboxOperationOutput>

const operation = (
  id: string,
  type: Operation['type'],
  ended: Partial<Operation> = {}
): Operation =>
  ({
    completedAt: null,
    createdAt,
    error: null,
    id,
    response: null,
    status: 'pending',
    type,
    updatedAt: createdAt,
    ...ended
  }) as Operation

const succeeded = (id: string, type: Operation['type']): Operation =>
  operation(id, type, {
    completedAt,
    response: type === 'resource.provision' ? { resourceId: INBOX_ID } : null,
    status: 'succeeded',
    updatedAt: completedAt
  } as Partial<Operation>)

const accepted = (
  method: 'DELETE' | 'POST',
  path: string,
  body: Operation,
  requestBody?: object
): FakeRoute => ({
  body,
  headers: {
    location: `${OPERATIONS}/${body.id}`,
    'retry-after': '1'
  },
  method,
  path,
  ...(requestBody === undefined ? {} : { requestBody }),
  status: 202,
  unshown: true
})

const operationRoute = (body: Operation) =>
  ({
    body,
    method: 'GET',
    path: `${OPERATIONS}/${body.id}`
  }) as const satisfies FakeRoute

const inbox = {
  abilities: ['email'],
  createdAt,
  detail: { address: ADDRESS },
  id: INBOX_ID,
  projectId: PROJECT_ID,
  state: 'active',
  type: 'email_inbox',
  updatedAt: completedAt
} satisfies Declared<GetEmailInboxOutput>

const created = succeeded(CREATE_ID, 'resource.provision')
const released = succeeded(RELEASE_ID, 'resource.release')

export const EMAIL_INBOX_GOLDENS: readonly GoldenCase[] = [
  printsResponse({
    args: PROJECT,
    command: 'project platform email view',
    route: {
      body: withNewField({ inboxDomains: ['bots.love', 'bots.moe'] }),
      method: 'GET',
      path: EMAIL
    },
    schema: GetProjectEmailPlatformOutputSchema,
    shows: 'bots.moe'
  }),
  // It claims a random address on the domain, follows the creation until
  // it ends, and prints the operation, whose response names the inbox.
  {
    args: ['--domain', 'bots.love', '--yes', ...PROJECT],
    command: 'project platform email inbox create',
    document: created,
    routes: [
      accepted('POST', INBOXES, operation(CREATE_ID, 'resource.provision'), {
        domain: 'bots.love'
      }),
      operationRoute(created)
    ],
    schema: CreateEmailInboxOutputSchema,
    shows: INBOX_ID
  },
  printsResponse({
    args: [INBOX_ID, ...PROJECT],
    command: 'project platform email inbox view',
    route: {
      body: withNewField({ ...inbox, detail: withNewField(inbox.detail) }),
      method: 'GET',
      path: `${INBOXES}/${INBOX_ID}`
    },
    schema: GetEmailInboxOutputSchema,
    shows: ADDRESS
  }),
  // It releases the inbox and follows the release until it ends.
  {
    args: [INBOX_ID, '--yes', ...PROJECT],
    command: 'project platform email inbox delete',
    document: released,
    routes: [
      accepted(
        'DELETE',
        `${INBOXES}/${INBOX_ID}`,
        operation(RELEASE_ID, 'resource.release')
      ),
      operationRoute(released)
    ],
    schema: DeleteEmailInboxOutputSchema,
    shows: 'resource.release'
  },
  printsResponse({
    args: [CREATE_ID, ...PROJECT],
    command: 'project platform email operation view',
    route: operationRoute(withNewField(created)),
    schema: GetEmailInboxOperationOutputSchema,
    shows: INBOX_ID
  })
]
