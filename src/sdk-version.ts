import { DEFAULT_API_VERSION } from '@photon-ai/api-public'
import sdkPackageJson from '../node_modules/@photon-ai/api-public/package.json' with {
  type: 'json'
}

export const SDK_API_VERSION = DEFAULT_API_VERSION
export const SDK_VERSION = sdkPackageJson.version
export const TEN_DLC_ORGANIZATION_FIELD = 'organization_id'
export const WEBHOOK_VERSION_FIELD = 'version'
