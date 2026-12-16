import { basename } from 'node:path'
import sdkPackageJson from '../node_modules/@photon-ai/api-public/package.json' with {
  type: 'json'
}
import packageJson from '../package.json' with { type: 'json' }

export const SDK_VERSION = sdkPackageJson.version
export const SDK_API_VERSION = basename(
  packageJson.imports['#sdk-operations'].default
)
export const WEBHOOK_VERSION_FIELD = 'version'
