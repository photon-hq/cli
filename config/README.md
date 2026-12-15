# CLI build targets

`cli.production.json` and `cli.staging.json` configure the two build targets.
Production is the default: `pnpm build`, `pnpm build:binary`,
`pnpm build:binaries` and source runs (`pnpm cli`, `pnpm dev`) build it, and
each has a `:staging` variant for internal builds. The build scripts read and
validate the target's file (`src/config-validation.mjs`), and the application
bundles the same JSON through the `#build-config` import (`src/build-config.ts`),
which `package.json` "imports" resolves like `#internal` below.
`pnpm check:config` validates both files, checks `package.json` against
staging, and checks `scripts/install.sh` and `scripts/install.ps1` against
production. This repository's npm package is the staging build's, and the
production package is built from the public repository. The committed
installers carry the production defaults: they install `photon` from
`photon-hq/cli` releases, 3.0.0 or newer. The staging release attaches copies
that `node scripts/build-installers.mjs staging` renders into `artifacts/`
with the staging defaults: `photon-staging` from the staging release
repository, 0.0.0 or newer. `pnpm test:release` tests the rules.

| | Staging (internal) | Production (public) |
| --- | --- | --- |
| Package | `@photon-hq/cli-staging`, GitHub Packages, restricted | `@photon-ai/cli`, npm, public |
| Commands | `photon-staging` | `photon` and `pho` |
| API | The staging API, `apiOrigin` in `cli.staging.json` | `https://api.photon.codes` |
| SDK | The internal SDK, GitHub Packages | `@photon-ai/api` |
| Release channel and npm tag | `staging` | `latest`, stable `3.x.y` versions only |
| State directory | `envPaths('photon-v3-staging')` | `envPaths('photon-v3-production')` |
| Keychain service | `photon-cli-v3-staging` | `photon-cli-v3-production` |
| API key variable | `PHOTON_STAGING_API_TOKEN` | `PHOTON_API_TOKEN` |
| Release repository | `releaseRepository` in `cli.staging.json` | `photon-hq/cli` |
| Package registry (`packageRegistry`) | GitHub Packages | `https://registry.npmjs.org` |
| Usage events (`telemetryHost`) | None: sends nothing | PostHog through `https://n.photon.codes`, with the token the build reads from `POSTHOG_PROJECT_TOKEN` |

Sign-in, the selected project and organization, the operation journal and its
locks all live under the target's state directory, so a staging and a
production build on one machine never share credentials. Each target also
reads its own API key variable, so a staging key in the environment can't
reach production by accident. Credentials saved by
earlier builds (`photon` state, `photon-cli` keychain service) are not read,
moved or deleted: log in again with the new build.

Production's API origin is the public SDK's own default. Its app origin, which
WhatsApp Business onboarding links to, is the production dashboard
(`app.beta.photon.codes`). Validation refuses a production config that points
at a staging host. The configuration never holds credentials; unknown fields
are rejected.

Usage events (`photon telemetry`, ENG-6633) go to PostHog from production
builds only. `telemetryHost` is the PostHog proxy the dashboard uses too, and
validation refuses it in a staging config. The project token is the public one
the dashboard ships, but the build reads it from the `POSTHOG_PROJECT_TOKEN`
variable instead of the config (`telemetryDefines` in
`scripts/build-config.mjs`), because the public export refuses key-shaped
strings. A build without the variable, every source run and every staging
build send nothing, and `photon telemetry status` says so.

## Internal-only code

Commands that call an operation `@photon-ai/api` doesn't have yet (10DLC, Call
Registry and developer telemetry) live in `src/internal/`. Public code
reaches them only through the `#internal` import (`package.json` "imports"):
builds with the `photon-internal` condition resolve it to
`src/internal/index.ts`, every other build to `src/app/no-internal.ts`, which
registers nothing. The build scripts set the condition for the staging target
only (`resolveTarget` in `scripts/build-config.mjs`), so a production build
contains no internal-only code.

`#sdk-operations` selects the client, operation types and schemas. Its
`photon-internal` entry in `package.json` names the dated SDK subpath. Staging
also reads the date from that path for raw requests. Production uses the
public SDK's root and reads `SDK_API_VERSION` from `src/sdk-version.ts`.
`pnpm check:config` and both builds compare both dates with the locked
catalog's `latest`, or its newest `preview` if no date is `latest`. The
release and public release candidate workflows repeat the check against
the published catalog. When the date changes, update the staging import
`imports["#sdk-operations"]["photon-internal"]` and the public SDK pin.

Typed commands let the SDK send its own date. Only `photon api` can override
it, in order of precedence: `-H Photon-Version`, `--photon-version`,
`PHOTON_API_VERSION`. Only `photon api` accepts `--photon-version`. Typed
commands ignore `PHOTON_API_VERSION`. `auth status --json` reports the build
date as an `apiVersion` string. The human output also shows any environment
override for `photon api` without changing the date used to check sign-in.

Shared errors and transport types come from `@photon-ai/api`, which
`package.json` installs as the internal SDK (an npm alias). Production builds
swap in the public SDK, installed as `@photon-ai/api-public`: esbuild through
its `alias` option, Bun through a plugin, and `pnpm cli` and `pnpm dev` through
a resolve hook (`scripts/public-sdk.mjs`). The SDK writes its own
`photon-api-ts/<version>` in the User-Agent of the requests it sends. The
CLI's copy, for the requests that bypass the SDK, follows it through the
`#sdk-version` import:
`src/internal/sdk-version.ts` reads the internal SDK's version under the
condition, and `src/sdk-version.ts` the public SDK's otherwise.

`pnpm test`, `pnpm cli:staging` and the main type check use the condition and
the internal SDK. `pnpm test:production` runs the tests without it, against the
public SDK, and skips the ones that need `src/internal/` or the staging
configuration. The second type check (`tsconfig.public.json`) covers everything
outside `src/internal/` and `test/internal/` without the condition and against
the public SDK, so a public file or test that calls an operation production
doesn't publish fails `pnpm typecheck`. `pnpm docs:reference` runs without the
condition too, so the published reference is the production CLI's.
`test/internal-boundary.test.ts` fails when public code or a public test imports
`src/internal/` directly, or when a production bundle contains any of it or the
internal SDK.

## The SDK methods the CLI calls

`sdk-methods.json` lists each method of the public SDK's client that the
source under `src/` calls, by its path in the client (`projects.get`,
`projects.platforms.listResources`), sorted. `pnpm generate:commands` writes
it (`scripts/commands/called.ts`): TypeScript's checker, loaded with
`tsconfig.public.json`, resolves each property access, string-keyed element
access and destructured property in `src/`, in a declaration or an assignment,
and the list keeps the ones that name an SDK method, in its plain or `raw`
form. A reference in a type alone
doesn't count. `pnpm check:commands` fails when the committed file differs,
and names each method it lacks or lists in excess, so a change that adds or
removes an SDK call commits the new list with it. Generated commands call the
SDK too, so it writes the list after them. The command generator's parity
report counts the operations the CLI calls from the same list.

It is the production target's list. `src/internal/` is outside
`tsconfig.public.json`, so the staging-only commands' operations aren't in it,
and the public repository, which gets this file through the export and has no
`src/internal/`, writes the same list. An API operation the CLI requests
without the SDK isn't in it either: today that is `GET /v1/auth/oauth/scopes`
(`auth.listOauthScopes`), which `src/oauth/scope-catalog.ts` reads itself
because Photon answers it in two forms.

The script uses TypeScript 7's API (`typescript/unstable/sync`), which
TypeScript marks unstable, so a TypeScript update can change it. An update that
breaks the script, or changes the list it writes, fails `pnpm check:commands`
in its own pull request.
