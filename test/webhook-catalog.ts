import { WEBHOOK_VERSION_FIELD } from '#sdk-version'

const catalogs = {
  apiVersion: {
    metadata: { contractNamespace: '@photon-hq/contracts' },
    retiredStatus: 'retired'
  },
  version: {
    metadata: {
      contractNamespace: '@photon-hq/contracts',
      packageVersion: '1.0.0'
    },
    retiredStatus: 'deprecated'
  }
} as const

export const { metadata: catalogMetadata, retiredStatus } =
  catalogs[WEBHOOK_VERSION_FIELD]
