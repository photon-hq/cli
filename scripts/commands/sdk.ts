import packageJson from '../../package.json' with { type: 'json' }

export const publicSdkFile = (name: string): URL =>
  new URL(
    name,
    import.meta.resolve(packageJson.imports['#sdk-operations'].default)
  )

// The public SDK's function for each operationId, read from the SDK the CLI
// pins: its namespaces, then its name (projects.webhooks.list).

interface Namespace {
  readonly [name: string]: Namespace | (() => unknown)
}

const walk = (
  namespace: Namespace,
  path: readonly string[],
  functions: Map<string, readonly string[]>
): Map<string, readonly string[]> => {
  for (const [name, member] of Object.entries(namespace)) {
    if (typeof member === 'function') {
      functions.set(String(member()), [...path, name])
    } else {
      walk(member, [...path, name], functions)
    }
  }
  return functions
}

export const publicSdkFunctions = async (): Promise<
  Map<string, readonly string[]>
> => {
  // The SDK exports only its client, so the operation map is read from the
  // file the client is built on, next to its entry point.
  const rpc = publicSdkFile('./rpc.generated.js')
  const { createRpcNamespaces } = (await import(rpc.href).catch(
    (error: unknown) => {
      throw new Error(
        `Can't read the operation map of @photon-ai/api-public from ${rpc.href}; scripts/commands/sdk.ts reads that file, which this SDK version may have moved.`,
        { cause: error }
      )
    }
  )) as {
    createRpcNamespaces: (invokers: {
      data: (operationId: string) => string
      raw: (operationId: string) => string
    }) => { data: Namespace }
  }
  const namespaces = createRpcNamespaces({
    data: (operationId) => operationId,
    raw: (operationId) => operationId
  })
  return walk(namespaces.data, [], new Map())
}
