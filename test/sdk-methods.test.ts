import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import {
  calledSdkMethods,
  handWrittenCalls,
  renderSdkMethods,
  SDK_METHODS_FILE,
  staleSdkMethods
} from '../scripts/commands/called.ts'
import { publicSdkFile } from '../scripts/commands/sdk.ts'
import { commands, copyOfRepository } from './commands-check-support.ts'

// The list of SDK methods the CLI calls: the scanner on a fixture project that
// type-checks against the public SDK as tsconfig.public.json does, and the
// check on a copy of this repository.

const PUBLIC_SDK = fileURLToPath(publicSdkFile('./index.d.ts'))
const COVERED = /^covered \d+ of \d+ public operations$/mu

const COMMANDS = `import type { Photon, PhotonNamespaces } from '@photon-ai/api'

type OrganizationScope = Pick<PhotonNamespaces['organizations'], 'getOrganization'>
export type ProjectDelete = PhotonNamespaces['projects']['delete']

export const viewProject = (api: Photon, input: Parameters<Photon['projects']['get']>[0]) =>
  api.projects.get(input)

export const viewOrganization = (
  scope: OrganizationScope,
  input: Parameters<OrganizationScope['getOrganization']>[0]
) => scope.getOrganization(input)

export const listOrganizations = (api: Photon) => api.raw.organizations.listOrganizations()

export const viewAccount = (api: Photon) => api.account['get']()

export const projectUpdate = (api: Photon) => {
  const { update } = api.projects
  return update
}

export const projectWebhooks = (api: Photon) => {
  let remove: Photon['projects']['deleteWebhookDestination']
  ;({ deleteWebhookDestination: remove } = api.projects)
  return remove
}

export const organizationMembers = (api: Photon) => {
  let members: Photon['organizations']['listOrganizationMembers'] | undefined
  ;[{ organizations: { listOrganizationMembers: members = undefined } }] = [api]
  return members
}

const local = { projects: { delete: () => 'local' } }
export const deleteLocal = () => local.projects.delete()

export const assignLocal = () => {
  let remove: () => string
  ;({ delete: remove } = local.projects)
  return remove
}
`

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true }))
  )
})

const fixture = async (source: string): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'photon-sdk-methods-'))
  roots.push(root)
  await mkdir(join(root, 'src'))
  await mkdir(join(root, 'test'))
  await mkdir(join(root, 'config'))
  await writeFile(
    join(root, 'tsconfig.public.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        noEmit: true,
        paths: { '@photon-ai/api': [PUBLIC_SDK] },
        skipLibCheck: true,
        strict: true,
        target: 'ES2023',
        types: []
      },
      include: ['src/**/*.ts', 'test/**/*.ts']
    })
  )
  await writeFile(join(root, 'src', 'commands.ts'), source)
  await writeFile(
    join(root, 'test', 'commands.test.ts'),
    `import type { Photon } from '@photon-ai/api'
export const deleteAccount = (api: Photon) => api.account.delete()
`
  )
  return pathToFileURL(`${root}/`).href
}

describe('the list of SDK methods the CLI calls', () => {
  test('lists each SDK method the source refers to, by its path in the client', async () => {
    expect(await calledSdkMethods(await fixture(COMMANDS))).toEqual([
      'account.get',
      'organizations.getOrganization',
      'organizations.listOrganizationMembers',
      'organizations.listOrganizations',
      'projects.deleteWebhookDestination',
      'projects.get',
      'projects.update'
    ])
  })

  test("lists what the hand-written source calls: SDK methods outside the generated commands' directory, and the generated commands it imports", async () => {
    const root = await fixture(COMMANDS)
    const generated = join(fileURLToPath(root), 'src', 'generated')
    await mkdir(generated)
    await writeFile(
      join(generated, 'send-message.gen.ts'),
      `import type { Photon } from '@photon-ai/api'
export const sendMessage = { operationId: 'sendMessage' }
export const route = (api: Photon) => api.projects.sendMessage
`
    )
    await writeFile(
      join(fileURLToPath(root), 'src', 'generated-route.ts'),
      `import type { Photon } from '@photon-ai/api'
export const route = (api: Photon) => api.projects.markSpaceRead
`
    )
    await writeFile(
      join(fileURLToPath(root), 'src', 'send.ts'),
      `import { sendMessage as definition } from './generated/send-message.gen.ts'
export const send = () => definition.operationId
`
    )

    const calls = await handWrittenCalls(root, 'src/generated/')

    expect(calls.generatedImports).toEqual(['sendMessage'])
    expect(calls.methods).toContain('projects.markSpaceRead')
    expect(calls.methods).not.toContain('projects.sendMessage')
    expect(await calledSdkMethods(root)).toContain('projects.sendMessage')
  })

  test('fails pnpm check:commands when the list lacks a method the source calls, until one pnpm generate:commands', async () => {
    const root = await copyOfRepository()
    roots.push(root)
    // The list as it was before project view's call to projects.get.
    const listFile = join(root, SDK_METHODS_FILE)
    const methods = JSON.parse(await readFile(listFile, 'utf8')) as string[]
    expect(methods).toContain('projects.get')
    await writeFile(
      listFile,
      renderSdkMethods(methods.filter((method) => method !== 'projects.get'))
    )
    const failed = await commands(root, 'check')
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toBe(
      'config/sdk-methods.json differs from a fresh run of pnpm generate:commands; run it and commit the result.\n  called but not listed: projects.get\n'
    )

    expect((await commands(root, 'generate')).exitCode).toBe(0)
    const passed = await commands(root, 'check')
    expect(passed).toMatchObject({ exitCode: 0, stderr: '' })
    expect(passed.stdout).toMatch(COVERED)
  }, 120_000)

  test('names what is wrong with a stale, missing or malformed list', async () => {
    const root = await fixture(COMMANDS)
    const called = await calledSdkMethods(root)
    const list = new URL(SDK_METHODS_FILE, root)
    await writeFile(list, renderSdkMethods(called))
    expect(await staleSdkMethods(root, called)).toEqual([])

    await writeFile(list, renderSdkMethods([...called, 'projects.delete']))
    expect(await staleSdkMethods(root, called)).toEqual([
      'config/sdk-methods.json differs from a fresh run of pnpm generate:commands; run it and commit the result.',
      '  listed but not called: projects.delete'
    ])

    await writeFile(list, '[ "account.get"')
    expect(await staleSdkMethods(root, called)).toEqual([
      'config/sdk-methods.json is not a JSON list of SDK method names; run pnpm generate:commands and commit the result.'
    ])
    await writeFile(list, '{"account":"get"}')
    expect(await staleSdkMethods(root, called)).toEqual([
      'config/sdk-methods.json is not a JSON list of SDK method names; run pnpm generate:commands and commit the result.'
    ])

    await rm(list)
    expect(await staleSdkMethods(root, called)).toEqual([
      'config/sdk-methods.json is missing; run pnpm generate:commands and commit the result.'
    ])
  })
})
