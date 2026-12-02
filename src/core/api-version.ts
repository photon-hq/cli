export const photonApiVersionOverride = (
  env: NodeJS.ProcessEnv
): string | undefined => {
  const value = env.PHOTON_API_VERSION?.trim()
  return value === undefined || value === '' ? undefined : value
}
