import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, test } from 'vitest'
import {
  calledSdkMethods,
  renderSdkMethods,
  SDK_METHODS_FILE,
  staleSdkMethods
} from '../scripts/commands/called.ts'

// The list of SDK methods the CLI calls: the scanner on a fixture project that
// type-checks against the public SDK as tsconfig.public.json does, and the
// check on a copy of this repository.

const REPOSITORY = fileURLToPath(new URL('..', import.meta.url))
const PUBLIC_SDK = join(
  REPOSITORY,
  'node_modules/@photon-ai/api-public/dist/index.d.ts'
)
// What pnpm check:commands reads, from scripts/commands/index.ts down.
const CHECKED_PATHS = [
  'config',
  'openapi',
  'package.json',
  'scripts',
  'src',
  'tsconfig.json',
  'tsconfig.public.json'
]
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

const copyOfRepository = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'photon-sdk-methods-repository-'))
  roots.push(root)
  await Promise.all(
    CHECKED_PATHS.map((path) =>
      cp(join(REPOSITORY, path), join(root, path), { recursive: true })
    )
  )
  await symlink(join(REPOSITORY, 'node_modules'), join(root, 'node_modules'))
  return root
}

// scripts/commands/index.ts as pnpm runs it, in the copy.
const commands = (
  root: string,
  command: 'check' | 'generate'
): Promise<{ exitCode: number; stderr: string; stdout: string }> =>
  new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', 'scripts/commands/index.ts', command],
      { cwd: root },
      (error, stdout, stderr) => {
        resolve({ exitCode: Number(error?.code ?? 0), stderr, stdout })
      }
    )
  })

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

  test('fails pnpm check:commands when a call is added, until one pnpm generate:commands', async () => {
    const root = await copyOfRepository()
    await writeFile(
      join(root, 'src', 'added-call.ts'),
      `import type { Photon } from '@photon-ai/api'

export const deleteAccount = (api: Photon) => api.account.delete()
`
    )
    const failed = await commands(root, 'check')
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toBe(
      'config/sdk-methods.json differs from a fresh run of pnpm generate:commands; run it and commit the result.\n  called but not listed: account.delete\n'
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
