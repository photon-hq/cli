import { lazyWithTypes } from 'gunshi'
import { idempotencyKeyArg, yesArg } from '../args.ts'
import { runs, tested } from '../production-test.ts'
import type { PhotonCommandParams } from '../types.ts'

const apiArgs = {
  field: {
    description:
      'Add a body field as key=value. true, false, null and integers become JSON values, @path or @- reads the value from a file or standard input, and key[name]=value or key[]=value nests it (repeatable)',
    multiple: true,
    short: 'F',
    type: 'string'
  },
  header: {
    description: 'Add a request header as "Name: value" (repeatable)',
    multiple: true,
    short: 'H',
    type: 'string'
  },
  idempotencyKey: idempotencyKeyArg,
  include: {
    default: false,
    description:
      'Print the response status line and headers before the response body',
    short: 'i',
    type: 'boolean'
  },
  input: {
    description:
      'Read the whole request body as JSON from a file, or - for standard input',
    type: 'string'
  },
  method: {
    description:
      'The HTTP method: GET, HEAD, POST, PUT, PATCH or DELETE. GET without a body, POST with one',
    short: 'X',
    type: 'string'
  },
  path: {
    description:
      'The API path, starting with /v1/, with any query string, such as /v1/organizations',
    type: 'positional'
  },
  rawField: {
    description:
      'Add a body field as key=value whose value stays a string (repeatable)',
    multiple: true,
    short: 'f',
    toKebab: true,
    type: 'string'
  },
  yes: yesArg
} as const

export type ApiParams = PhotonCommandParams<typeof apiArgs>

export const apiCommand = tested(
  runs,
  lazyWithTypes<ApiParams>()(async () => (await import('./run.ts')).run, {
    args: apiArgs,
    description: 'Make an authenticated request to the Photon API',
    name: 'api'
  })
)
