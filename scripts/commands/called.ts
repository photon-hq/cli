import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  type BindingElement,
  isArrayLiteralExpression,
  isBinaryExpression,
  isBindingElement,
  isDestructuringAssignment,
  isElementAccessExpression,
  isForOfStatement,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isStringLiteralLikeNode,
  type Node,
  SyntaxKind
} from 'typescript/unstable/ast'
import {
  API,
  type Checker,
  type NodeHandle,
  type Symbol as SdkSymbol,
  SignatureKind,
  SymbolFlags,
  type Type
} from 'typescript/unstable/async'

// The list of SDK methods the CLI calls, and from it the operations the CLI
// calls. The list is a JSON array of each method's path
// in the SDK client, such as "projects.get". pnpm generate:commands writes it
// from the source to config/sdk-methods.json, and pnpm check:commands fails
// when that file is stale.

export const SDK_METHODS_FILE = 'config/sdk-methods.json'

// The production target's type check: everything outside src/internal/,
// against the public SDK. So the list leaves out staging-only commands, and
// the public repository, which has no src/internal/, writes the same list.
const PROJECT_FILE = 'tsconfig.public.json'
const SOURCE_DIRECTORY = 'src/'
const GENERATED_MODULE = /\.gen\.ts$/u

export interface SourceCalls {
  /**
   * The names the scanned files import from a `.gen.ts` module in the
   * excluded directory, sorted: the generated commands whose definitions
   * they send requests with, each named by its operationId.
   */
  readonly generatedImports: readonly string[]
  /** The SDK methods the scanned files refer to, sorted. */
  readonly methods: readonly string[]
}

export interface CalledOperations {
  readonly operations: ReadonlySet<string>
  readonly unknown: readonly string[]
}

/** The operations the listed methods call, and the ones the public SDK doesn't have. */
export const calledOperations = (
  methods: readonly string[],
  sdk: ReadonlyMap<string, readonly string[]>
): CalledOperations => {
  const byMethod = new Map(
    [...sdk].map(([operationId, path]) => [path.join('.'), operationId])
  )
  return {
    operations: new Set(
      methods.flatMap((method) => {
        const operationId = byMethod.get(method)
        return operationId === undefined ? [] : [operationId]
      })
    ),
    unknown: methods.filter((method) => !byMethod.has(method))
  }
}

const declarationKey = ({ index, path }: NodeHandle) => `${path}:${index}`

// Each SDK method's declaration, with its path in the client. A property
// without call signatures is a namespace, so it is walked in turn.
const addMethods = async (
  checker: Checker,
  namespace: Type,
  path: readonly string[],
  methods: Map<string, string>
): Promise<void> => {
  const properties = await checker.getPropertiesOfType(namespace)
  const types =
    properties.length === 0 ? [] : await checker.getTypeOfSymbol(properties)
  await Promise.all(
    properties.map(async (property, index) => {
      const type = types[index]
      if (type === undefined) {
        return
      }
      const at = [...path, property.name]
      const calls = await checker.getSignaturesOfType(type, SignatureKind.Call)
      if (calls.length === 0) {
        await addMethods(checker, type, at, methods)
        return
      }
      for (const declaration of property.declarations) {
        methods.set(declarationKey(declaration), at.join('.'))
      }
    })
  )
}

const nameText = (node: Node | undefined): string | undefined =>
  node !== undefined && (isIdentifier(node) || isStringLiteralLikeNode(node))
    ? node.text
    : undefined

const targetProperties = (target: Node): Node[] => {
  if (isParenthesizedExpression(target) || isSpreadElement(target)) {
    return targetProperties(target.expression)
  }
  if (
    isBinaryExpression(target) &&
    target.operatorToken.kind === SyntaxKind.EqualsToken
  ) {
    return targetProperties(target.left)
  }
  if (isArrayLiteralExpression(target)) {
    return target.elements.flatMap(targetProperties)
  }
  if (!isObjectLiteralExpression(target)) {
    return []
  }
  return target.properties.flatMap((property) => {
    if (isShorthandPropertyAssignment(property)) {
      return [property.name]
    }
    return isPropertyAssignment(property)
      ? [property.name, ...targetProperties(property.initializer)]
      : []
  })
}

// The property names that a destructuring assignment, or a for-of loop that
// assigns by destructuring, reads at any depth: "delete" in
// ({ delete: remove } = api.account). The checker types such a target as its
// own object literal, so these names resolve through find-all-references,
// which follows the assigned value.
const assignedProperties = (node: Node): Node[] => {
  if (isDestructuringAssignment(node)) {
    return targetProperties(node.left)
  }
  return isForOfStatement(node) ? targetProperties(node.initializer) : []
}

// The names an import takes from a generated command's module: a `.gen.ts`
// file in the excluded directory.
const generatedModuleImports = (
  node: Node,
  importer: string,
  isExcluded: (fileName: string) => boolean
): string[] => {
  if (
    !(
      isImportDeclaration(node) &&
      isStringLiteralLikeNode(node.moduleSpecifier) &&
      node.importClause?.namedBindings !== undefined &&
      isNamedImports(node.importClause.namedBindings)
    )
  ) {
    return []
  }
  const module = resolve(dirname(importer), node.moduleSpecifier.text)
  if (!(isExcluded(module) && GENERATED_MODULE.test(module))) {
    return []
  }
  return node.importClause.namedBindings.elements.flatMap((element) => {
    const name = nameText(element.propertyName ?? element.name)
    return name === undefined ? [] : [name]
  })
}

// The SDK methods the source under src/ refers to: each property access,
// string-keyed element access and destructured property, in a declaration or
// an assignment, that the type checker resolves to a method of the public
// SDK's client, in its data or raw form. A reference in a type alone doesn't
// count. With `excluding`, a directory under the root, its files aren't
// scanned, and the generated commands the others import from it are listed.
const scanSource = async (
  root: string,
  excluding: string | undefined
): Promise<SourceCalls> => {
  const sdkFile = await realpath(
    fileURLToPath(
      new URL(
        './rpc.generated.d.ts',
        import.meta.resolve('@photon-ai/api-public')
      )
    )
  )
  const directory = await realpath(fileURLToPath(root))
  const sourceDirectory = join(directory, SOURCE_DIRECTORY)
  const excludedDirectory =
    excluding === undefined ? undefined : join(directory, excluding, sep)
  const isExcluded = (fileName: string): boolean =>
    excludedDirectory !== undefined && fileName.startsWith(excludedDirectory)
  const projectFile = join(directory, PROJECT_FILE)
  const api = new API({ cwd: directory })
  try {
    const project = (
      await api.updateSnapshot({ openProjects: [projectFile] })
    ).getProject(projectFile)
    const sdk = await project?.program.getSourceFile(sdkFile)
    if (project === undefined || sdk === undefined) {
      throw new Error(
        `${PROJECT_FILE} doesn't load ${sdkFile}, the declarations of @photon-ai/api-public that scripts/commands/called.ts reads, which this SDK version may have moved.`
      )
    }
    const { checker, program } = project
    const methods = new Map<string, string>()
    await Promise.all(
      ['PhotonNamespaces', 'PhotonRawNamespaces'].map(async (name) => {
        const alias = await checker.resolveName(
          name,
          SymbolFlags.TypeAlias,
          sdk
        )
        if (alias === undefined) {
          throw new Error(`${sdkFile} declares no ${name}.`)
        }
        await addMethods(
          checker,
          await checker.getDeclaredTypeOfSymbol(alias),
          [],
          methods
        )
      })
    )
    const methodNames = new Set(
      [...methods.values()].map((path) => path.slice(path.lastIndexOf('.') + 1))
    )
    const isMethodName = (node: Node | undefined): boolean =>
      methodNames.has(nameText(node) ?? '')
    const references: Node[] = []
    const bindings: BindingElement[] = []
    const assigned: Node[] = []
    const generatedImports = new Set<string>()
    let importer = ''
    const visit = (node: Node): void => {
      for (const name of generatedModuleImports(node, importer, isExcluded)) {
        generatedImports.add(name)
      }
      if (isPropertyAccessExpression(node)) {
        references.push(node.name)
      } else if (
        isElementAccessExpression(node) &&
        isStringLiteralLikeNode(node.argumentExpression)
      ) {
        references.push(node.argumentExpression)
      } else if (
        isBindingElement(node) &&
        isObjectBindingPattern(node.parent) &&
        isMethodName(node.propertyName ?? node.name)
      ) {
        bindings.push(node)
      } else {
        assigned.push(...assignedProperties(node).filter(isMethodName))
      }
      node.forEachChild(visit)
    }
    const files = await Promise.all(
      (await program.getSourceFileNames())
        .filter(
          (fileName) =>
            fileName.startsWith(sourceDirectory) && !isExcluded(fileName)
        )
        .map((fileName) => program.getSourceFile(fileName))
    )
    for (const file of files) {
      importer = file?.fileName ?? ''
      file?.forEachChild(visit)
    }
    const patterns =
      bindings.length === 0
        ? []
        : await checker.getTypeAtLocation(bindings.map(({ parent }) => parent))
    const symbols: (SdkSymbol | undefined)[] = [
      ...(references.length === 0
        ? []
        : await checker.getSymbolAtLocation(references)),
      ...(await Promise.all(
        bindings.map(async (binding, index) => {
          const pattern = patterns[index]
          const name = nameText(binding.propertyName ?? binding.name)
          return pattern === undefined || name === undefined
            ? undefined
            : await checker.getPropertyOfType(pattern, name)
        })
      ))
    ]
    const definitions = await Promise.all(
      [...new Set(assigned)].map(async (name) =>
        (await checker.getReferencedSymbolsForNode(name, name.getStart())).map(
          ({ definition }) => definition
        )
      )
    )
    const called = new Set(
      [
        ...symbols.flatMap((symbol) => symbol?.declarations ?? []),
        ...definitions.flat()
      ].flatMap((declaration) => {
        const method = methods.get(declarationKey(declaration))
        return method === undefined ? [] : [method]
      })
    )
    const sorted = (names: Iterable<string>) =>
      [...names].sort((a, b) => a.localeCompare(b, 'en'))
    return {
      generatedImports: sorted(generatedImports),
      methods: sorted(called)
    }
  } finally {
    await api.close()
  }
}

/** The SDK methods the source under src/ refers to, sorted. */
export const calledSdkMethods = async (root: string): Promise<string[]> => [
  ...(await scanSource(root, undefined)).methods
]

/**
 * What the hand-written source calls: the files under src/ outside the
 * generated commands' directory. Besides calling SDK methods, a hand-written
 * command can send a request with a generated command's definition, which
 * it imports from that directory.
 */
export const handWrittenCalls = (
  root: string,
  generatedDirectory: string
): Promise<SourceCalls> => scanSource(root, generatedDirectory)

export const renderSdkMethods = (methods: readonly string[]): string =>
  `${JSON.stringify(methods, null, 2)}\n`

const listed = (text: string): string[] | undefined => {
  let methods: unknown
  try {
    methods = JSON.parse(text)
  } catch {
    return
  }
  return Array.isArray(methods) &&
    methods.every((method) => typeof method === 'string')
    ? methods
    : undefined
}

/**
 * Why the committed list isn't the one the source gives: missing, not a list,
 * or naming the methods it lacks and the ones it lists in excess. Empty when
 * it's current.
 */
export const staleSdkMethods = async (
  root: string,
  called: readonly string[]
): Promise<string[]> => {
  const remedy = 'run pnpm generate:commands and commit the result.'
  let text: string
  try {
    text = await readFile(new URL(SDK_METHODS_FILE, root), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [`${SDK_METHODS_FILE} is missing; ${remedy}`]
    }
    throw error
  }
  if (text === renderSdkMethods(called)) {
    return []
  }
  const methods = listed(text)
  if (methods === undefined) {
    return [
      `${SDK_METHODS_FILE} is not a JSON list of SDK method names; ${remedy}`
    ]
  }
  const missing = called.filter((method) => !methods.includes(method))
  const extra = methods.filter((method) => !called.includes(method))
  return [
    `${SDK_METHODS_FILE} differs from a fresh run of pnpm generate:commands; run it and commit the result.`,
    ...(missing.length === 0
      ? []
      : [`  called but not listed: ${missing.join(', ')}`]),
    ...(extra.length === 0
      ? []
      : [`  listed but not called: ${extra.join(', ')}`])
  ]
}
