// Reads the OpenAPI contract the CLI's SDK was built from: its operations,
// their parameters, request bodies and responses, with every $ref resolved.

export type JsonObject = Readonly<Record<string, unknown>>

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

export type HttpMethod = (typeof HTTP_METHODS)[number]

export interface ContractParameter {
  readonly description: string | undefined
  readonly in: 'cookie' | 'header' | 'path' | 'query'
  readonly name: string
  readonly required: boolean
  readonly schema: JsonObject
}

export interface ContractOperation {
  /**
   * The operation lists no security requirement (`security: []`), so it needs
   * no credential.
   */
  readonly anonymous: boolean
  readonly behavior: JsonObject | undefined
  readonly method: HttpMethod
  readonly operationId: string
  readonly parameters: readonly ContractParameter[]
  readonly path: string
  readonly requestBody: JsonObject | undefined
  readonly responses: Readonly<Record<string, JsonObject>>
  readonly summary: string | undefined
}

// JSON, as application/json or a type with the +json suffix (RFC 6839), such
// as application/schema+json.
const JSON_MEDIA_TYPE = /^application\/(?:json|[\w.-]+\+json)$/u

export const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// An empty security list overrides the document's default: no credential.
const isAnonymous = (operation: JsonObject): boolean =>
  Array.isArray(operation.security) && operation.security.length === 0

const objectAt = (value: unknown, key: string): JsonObject | undefined => {
  if (!isObject(value)) {
    return
  }
  const child = value[key]
  return isObject(child) ? child : undefined
}

const stringAt = (value: JsonObject, key: string): string | undefined => {
  const child = value[key]
  return typeof child === 'string' && child.trim().length > 0
    ? child.replace(/\s+/gu, ' ').trim()
    : undefined
}

export class Contract {
  readonly document: JsonObject

  constructor(document: unknown) {
    if (!(isObject(document) && isObject(document.paths))) {
      throw new Error('The contract is not an OpenAPI document with paths.')
    }
    this.document = document
  }

  /** The object a value refers to through any chain of $ref. */
  resolve(value: unknown): JsonObject {
    let current = value
    const seen = new Set<string>()
    while (isObject(current) && typeof current.$ref === 'string') {
      const ref = current.$ref
      if (seen.has(ref) || !ref.startsWith('#/')) {
        throw new Error(`The contract has an unresolvable $ref: ${ref}`)
      }
      seen.add(ref)
      current = ref
        .slice(2)
        .split('/')
        .map((part) => part.replaceAll('~1', '/').replaceAll('~0', '~'))
        .reduce<unknown>(
          (node, part) => (isObject(node) ? node[part] : undefined),
          this.document
        )
    }
    if (!isObject(current)) {
      throw new Error('The contract refers to something that is not an object.')
    }
    return current
  }

  /** A description on the value itself, or on the schema it refers to. */
  description(value: unknown): string | undefined {
    if (!isObject(value)) {
      return
    }
    return (
      stringAt(value, 'description') ??
      stringAt(this.resolve(value), 'description')
    )
  }

  /**
   * The schema's top-level properties, through allOf, and for anyOf and
   * oneOf, the properties every variant has.
   */
  properties(schema: unknown): Readonly<Record<string, JsonObject>> {
    const resolved = this.resolve(schema)
    const properties: Record<string, JsonObject> = {}
    for (const part of Array.isArray(resolved.allOf) ? resolved.allOf : []) {
      Object.assign(properties, this.properties(part))
    }
    const variants = [resolved.anyOf, resolved.oneOf].find(Array.isArray)
    if (variants !== undefined && variants.length > 0) {
      const [first, ...others] = variants.map((variant) =>
        this.properties(variant)
      )
      for (const [name, property] of Object.entries(first ?? {})) {
        if (others.every((variant) => name in variant)) {
          properties[name] = property
        }
      }
    }
    const own = objectAt(resolved, 'properties') ?? {}
    for (const [name, property] of Object.entries(own)) {
      if (isObject(property)) {
        properties[name] = property
      }
    }
    return properties
  }

  /**
   * The names of the schema's required top-level properties, through allOf,
   * and for anyOf and oneOf, the names every variant requires.
   */
  required(schema: unknown): ReadonlySet<string> {
    const resolved = this.resolve(schema)
    const names = new Set<string>()
    for (const part of Array.isArray(resolved.allOf) ? resolved.allOf : []) {
      for (const name of this.required(part)) {
        names.add(name)
      }
    }
    const variants = [resolved.anyOf, resolved.oneOf].find(Array.isArray)
    if (variants !== undefined && variants.length > 0) {
      const [first, ...others] = variants.map((variant) =>
        this.required(variant)
      )
      for (const name of first ?? []) {
        if (others.every((variant) => variant.has(name))) {
          names.add(name)
        }
      }
    }
    for (const name of Array.isArray(resolved.required)
      ? resolved.required
      : []) {
      if (typeof name === 'string') {
        names.add(name)
      }
    }
    return names
  }

  /** The JSON schema of a response or request body, if it has one. */
  jsonSchema(content: JsonObject | undefined): JsonObject | undefined {
    if (content === undefined) {
      return
    }
    const types = this.resolve(content).content
    const type = isObject(types)
      ? Object.keys(types).find((name) => JSON_MEDIA_TYPE.test(name))
      : undefined
    const media = type === undefined ? undefined : objectAt(types, type)
    return media === undefined ? undefined : objectAt(media, 'schema')
  }

  operations(): ContractOperation[] {
    const operations: ContractOperation[] = []
    for (const [path, item] of Object.entries(
      this.document.paths as JsonObject
    )) {
      if (!isObject(item)) {
        continue
      }
      const shared = Array.isArray(item.parameters) ? item.parameters : []
      for (const method of HTTP_METHODS) {
        const operation = objectAt(item, method)
        if (operation === undefined) {
          continue
        }
        const { operationId } = operation
        if (typeof operationId !== 'string') {
          throw new Error(`${method.toUpperCase()} ${path} has no operationId.`)
        }
        operations.push({
          anonymous: isAnonymous(operation),
          behavior: objectAt(operation, 'x-photon-behavior'),
          method,
          operationId,
          parameters: this.#parameters([
            ...shared,
            ...(Array.isArray(operation.parameters) ? operation.parameters : [])
          ]),
          path,
          requestBody:
            operation.requestBody === undefined
              ? undefined
              : this.resolve(operation.requestBody),
          responses: Object.fromEntries(
            Object.entries(objectAt(operation, 'responses') ?? {}).map(
              ([status, response]) => [status, this.resolve(response)]
            )
          ),
          summary: stringAt(operation, 'summary')
        })
      }
    }
    return operations
  }

  // An operation's own parameter replaces the path item's with the same name
  // and location, as OpenAPI says.
  #parameters(declared: readonly unknown[]): ContractParameter[] {
    const byKey = new Map<string, ContractParameter>()
    for (const value of declared) {
      const parameter = this.resolve(value)
      const { in: location, name } = parameter
      if (
        typeof name !== 'string' ||
        (location !== 'cookie' &&
          location !== 'header' &&
          location !== 'path' &&
          location !== 'query')
      ) {
        throw new Error(
          'The contract has a parameter without a name or location.'
        )
      }
      const schema = isObject(parameter.schema)
        ? this.resolve(parameter.schema)
        : {}
      // An optional parameter the contract deprecates, on itself or on its
      // schema, gets no flag and isn't judged by the parity check: its
      // replacement is the one to use. A required one stays, since a request
      // can't leave it out.
      if (
        parameter.required !== true &&
        (parameter.deprecated === true || schema.deprecated === true)
      ) {
        byKey.delete(`${location}:${name}`)
        continue
      }
      byKey.set(`${location}:${name}`, {
        description:
          this.description(parameter) ?? this.description(parameter.schema),
        in: location,
        name,
        required: parameter.required === true,
        schema
      })
    }
    return [...byKey.values()]
  }
}
