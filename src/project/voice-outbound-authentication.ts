import type { PhotonNamespaces } from '#sdk-operations'
import type { KnownEnumValue } from '../core/validation.ts'

type ConfigureVoiceProfileOutboundBody = Parameters<
  PhotonNamespaces['projects']['platforms']['configureVoiceProfileOutbound']
>[0]['body']

export type VoiceProfileOutboundDigestAlgorithm =
  ConfigureVoiceProfileOutboundBody['authentication']['algorithm']

const DIGEST_ALGORITHM_CONTRACT = {
  md5: true,
  'sha-256': true
} as const satisfies Record<
  KnownEnumValue<VoiceProfileOutboundDigestAlgorithm>,
  true
>

export const DEFAULT_VOICE_PROFILE_OUTBOUND_DIGEST_ALGORITHM =
  'sha-256' satisfies VoiceProfileOutboundDigestAlgorithm

export const isVoiceProfileOutboundDigestAlgorithm = (value: string): boolean =>
  Object.hasOwn(DIGEST_ALGORITHM_CONTRACT, value)
