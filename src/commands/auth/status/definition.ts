import { defineWithTypes } from 'gunshi'
import type { PhotonCommandParams } from '../../types.ts'

export type AuthStatusParams = PhotonCommandParams

export const authStatusDefinition = defineWithTypes<AuthStatusParams>()({
  description:
    'Verify the local and remote session, show the build API date and report PHOTON_API_VERSION in text output',
  name: 'status',
  toKebab: true
})
