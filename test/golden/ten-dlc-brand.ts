import { z } from 'zod'
import type { GoldenCase } from './support.ts'

const ORGANIZATION_ID = 'pho_org_00000000000000000000000001'
const ORGANIZATION = ['--org', ORGANIZATION_ID]
const BRAND_ID = 'pho_brd_00000000000000000000000001'

// A generated write whose answer has no body prints an empty object.
const NoContentSchema = z.strictObject({})

export const TEN_DLC_BRAND_GOLDENS: readonly GoldenCase[] = [
  {
    args: [BRAND_ID, ...ORGANIZATION, '--yes'],
    command: 'org 10dlc brand delete',
    document: {},
    routes: [
      {
        method: 'DELETE',
        path: `/v1/organizations/${ORGANIZATION_ID}/ten-dlc/brands/${BRAND_ID}`,
        status: 204
      }
    ],
    schema: NoContentSchema,
    shows: 'Delete an unverified brand registration',
    showsNoApiText: true
  }
]
