import { createHash } from 'node:crypto'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { publicCommands } from './commands.ts'
import {
  checkDocsLinks,
  linksMarkdown,
  linksSummary,
  productionDocsLinks
} from './docs-links.ts'
import { type VerifiedFile, verifyFiles } from './files.ts'
import { latestReleaseSkip } from './latest.ts'
import { planPass, planProblems } from './plan.ts'
import {
  commandSkew,
  referenceCommands,
  skewMarkdown,
  sourceTag
} from './release.ts'
import {
  countsLine,
  type JobReport,
  jobMarkdown,
  type PassReport,
  passFailed,
  passReport,
  summaryMarkdown
} from './report.ts'
import {
  childEnvironment,
  PASSES,
  type Pass,
  processExecutor,
  runScenarios
} from './runner.ts'
import { scenarios } from './scenarios.ts'

const COMMAND_TIMEOUT_MS = 180_000

const fail = (message: string): never => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const writeSummary = async (lines: readonly string[]) => {
  const file = process.env.GITHUB_STEP_SUMMARY
  if (file !== undefined && file.length > 0) {
    await appendFile(file, `${lines.join('\n')}\n`)
  }
}

const check = async () => {
  const commands = await publicCommands()
  const problems = await planProblems(commands, scenarios)
  if (problems.length > 0) {
    fail(['The production test plan has problems:', ...problems].join('\n- '))
  }
  const declared = (kind: string) =>
    commands.filter(({ productionTest }) => productionTest?.kind === kind)
      .length
  process.stdout.write(
    `${commands.length.toString()} public commands: ${declared('run').toString()} run, ${declared('expect-error').toString()} expect an error, ${declared('skip').toString()} skipped.\n`
  )
}

const plan = async () => {
  const commands = await publicCommands()
  for (const pass of PASSES) {
    process.stdout.write(`${pass} pass:\n`)
    for (const step of await planPass(commands, scenarios, pass)) {
      process.stdout.write(
        `  [${step.scenario}]${step.cleanup ? ' (cleanup)' : ''} photon ${step.argv.join(' ')}\n`
      )
    }
  }
}

const files = async (args: string[]) => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args,
    options: {
      'npm-integrity': { type: 'string' },
      output: { type: 'string' }
    }
  })
  const directory = positionals[0] ?? fail('Usage: files <directory>')
  const verified = await verifyFiles(directory, {
    ...(values['npm-integrity'] === undefined
      ? {}
      : { npmIntegrity: values['npm-integrity'] })
  })
  for (const { against, name, sha256 } of verified) {
    process.stdout.write(`${sha256}  ${name}  (checked against ${against})\n`)
  }
  if (values.output !== undefined) {
    await writeFile(values.output, `${JSON.stringify(verified, null, 2)}\n`)
  }
}

// Prints {"run":true}, or {"reason":…,"run":false} when a run against npm's
// latest release is skipped. The workflow parses it, so stray output fails
// the run instead of skipping it.
const latest = (args: string[]) => {
  const reason = latestReleaseSkip(
    args[0] ?? fail('Usage: latest <npm latest version>')
  )
  process.stdout.write(
    `${JSON.stringify(reason === undefined ? { run: true } : { reason, run: false })}\n`
  )
}

// Prints the tag of this repository that holds the test a published release
// shipped with, for the workflow to check out.
const sourceTagOf = (args: string[]) => {
  process.stdout.write(
    `${sourceTag(args[0] ?? fail('Usage: source-tag <version>'))}\n`
  )
}

// Lists the commands main has that a published release doesn't, and the
// other way round, from the release's docs-reference.json. The run itself
// uses the release's own test, so this only reports what it leaves out.
const skew = async (args: string[]) => {
  const { values } = parseArgs({
    args,
    options: {
      output: { type: 'string' },
      reference: { type: 'string' },
      version: { type: 'string' }
    }
  })
  const version = values.version ?? fail('--version <version> is required')
  const reference =
    values.reference ?? fail('--reference <docs-reference.json> is required')
  const output = values.output ?? fail('--output <directory> is required')
  const result = commandSkew(
    (await publicCommands()).map(({ path }) => path),
    referenceCommands(await readFile(reference, 'utf8'), version)
  )
  const markdown = skewMarkdown(version, result)
  await mkdir(output, { recursive: true })
  await writeFile(
    join(output, 'command-skew.json'),
    `${JSON.stringify({ schemaVersion: 1, version, ...result }, null, 2)}\n`
  )
  await writeFile(join(output, 'command-skew.md'), `${markdown.join('\n')}\n`)
  await writeSummary(markdown)
  process.stdout.write(`${markdown.join('\n')}\n`)
}

// Requests every docs link a production build of the source in --source can
// print, and fails when one doesn't end at 200. The workflow passes the
// tested version's source: the release's tag for a published release, and
// for a candidate the commit it was exported from. It needs no key.
const docsLinksCheck = async (args: string[]) => {
  const { values } = parseArgs({
    args,
    options: {
      report: { type: 'string' },
      source: { type: 'string' },
      version: { type: 'string' }
    }
  })
  const source = values.source ?? fail('--source <directory> is required')
  const version = values.version ?? fail('--version <version> is required')
  const reportDirectory =
    values.report ?? fail('--report <directory> is required')
  const results = await checkDocsLinks(
    await productionDocsLinks(resolve(source))
  )
  await mkdir(reportDirectory, { recursive: true })
  await writeFile(
    join(reportDirectory, 'docs-links.json'),
    `${JSON.stringify({ links: results, schemaVersion: 1, version }, null, 2)}\n`
  )
  const markdown = linksMarkdown(version, results)
  await writeFile(
    join(reportDirectory, 'docs-links.md'),
    `${markdown.join('\n')}\n`
  )
  await writeSummary(linksSummary(version, results))
  process.stdout.write(`${markdown.join('\n')}\n`)
  if (results.some(({ status }) => status === 'failed')) {
    process.exitCode = 1
  }
}

const slug = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '')

const run = async (args: string[]) => {
  const { values } = parseArgs({
    args,
    options: {
      'environment-key': { type: 'boolean' },
      'fail-after': { type: 'string' },
      files: { type: 'string' },
      organization: { type: 'string' },
      photon: { type: 'string' },
      report: { type: 'string' },
      run: { type: 'string' },
      target: { type: 'string' }
    }
  })
  const executable = values.photon ?? fail('--photon <executable> is required')
  const organizationId =
    values.organization ?? fail('--organization <id> is required')
  const target = values.target ?? fail('--target <label> is required')
  const reportDirectory =
    values.report ?? fail('--report <directory> is required')
  const serviceKey = process.env.PHOTON_TEST_SERVICE_KEY ?? ''
  if (serviceKey.length === 0) {
    fail('PHOTON_TEST_SERVICE_KEY is not set.')
  }
  const commands = await publicCommands()
  const problems = await planProblems(commands, scenarios)
  if (problems.length > 0) {
    fail(['The production test plan has problems:', ...problems].join('\n- '))
  }
  const failAfter = values['fail-after']
  if (
    failAfter !== undefined &&
    !commands.some(({ path }) => path === failAfter)
  ) {
    fail(`--fail-after ${failAfter} is not a public command.`)
  }
  const verified: VerifiedFile[] =
    values.files === undefined
      ? []
      : JSON.parse(await readFile(values.files, 'utf8'))
  // --environment-key: the job that signs in through the API token variable
  // runs the environment pass; every other job runs the two login passes.
  const jobPasses: readonly Pass[] =
    values['environment-key'] === true ? ['environment'] : ['first', 'second']
  const startedAt = new Date().toISOString()
  const root = await mkdtemp(join(tmpdir(), 'photon-production-test-'))
  const passes: PassReport[] = []
  try {
    for (const pass of jobPasses) {
      const home = join(root, pass)
      // Short enough for a project slug (63 characters) with the longest
      // label a scenario adds, and different for every job and pass.
      const namePrefix = `photon-cli-test-${createHash('sha256')
        .update(`${values.run ?? Date.now().toString()} ${target} ${pass}`)
        .digest('hex')
        .slice(0, 12)}`
      // biome-ignore lint/performance/noAwaitInLoops: the second pass starts only after the first one's teardown.
      await mkdir(home, { recursive: true })
      const planned = new Set(
        (await planPass(commands, scenarios, pass)).map(
          ({ command }) => command
        )
      )
      const invocations = await runScenarios({
        commands,
        executor: processExecutor({
          env: childEnvironment(home, pass, serviceKey),
          executable,
          timeoutMs: COMMAND_TIMEOUT_MS
        }),
        ...(failAfter === undefined ? {} : { failAfter }),
        namePrefix,
        organizationId,
        pass,
        scenarios,
        serviceKey,
        workDirectory: join(home, 'files')
      })
      const report = passReport(pass, commands, planned, invocations)
      passes.push(report)
      process.stdout.write(
        `${target}, ${pass} pass, names starting ${namePrefix}: ${countsLine(report)}\n`
      )
    }
  } finally {
    await rm(root, { force: true, recursive: true })
  }
  const report: JobReport = {
    files: verified,
    finishedAt: new Date().toISOString(),
    organizationId,
    passes,
    schemaVersion: 1,
    startedAt,
    target
  }
  await mkdir(reportDirectory, { recursive: true })
  const name = slug(target)
  await writeFile(
    join(reportDirectory, `${name}.json`),
    `${JSON.stringify(report, null, 2)}\n`
  )
  const markdown = jobMarkdown(report)
  await writeFile(
    join(reportDirectory, `${name}.md`),
    `${markdown.join('\n')}\n`
  )
  await writeSummary(summaryMarkdown([report]))
  if (passes.some(passFailed)) {
    process.exitCode = 1
  }
}

const [subcommand, ...rest] = process.argv.slice(2)
switch (subcommand) {
  case 'check':
    await check()
    break
  case 'docs-links':
    await docsLinksCheck(rest)
    break
  case 'files':
    await files(rest)
    break
  case 'latest':
    latest(rest)
    break
  case 'plan':
    await plan()
    break
  case 'skew':
    await skew(rest)
    break
  case 'source-tag':
    sourceTagOf(rest)
    break
  case 'run':
    await run(rest)
    break
  default:
    fail(
      'Usage: production-test check | plan | files <directory> | latest <version> | source-tag <version> | skew | run | docs-links'
    )
}
