import { lazyWithTypes } from 'gunshi'
import { apiDate } from '../../core/api-version.ts'
import { invalidInput } from '../../core/validation.ts'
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
    description:
      'Add a request header as "Name: value" (repeatable). Photon-Version overrides --photon-version and PHOTON_API_VERSION',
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
  'photon-version': {
    description:
      'Set the API date for this request (YYYY-MM-DD), overriding PHOTON_API_VERSION and the build date',
    parse: (value: string) => {
      if (!apiDate.safeParse(value).success) {
        throw invalidInput(
          '--photon-version must be a valid date in YYYY-MM-DD format.'
        )
      }
      return value
    },
    type: 'string'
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
