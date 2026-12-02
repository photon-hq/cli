# docs

The Photon CLI guides live in photon-hq/docs-v2 under
[`content/beta/cli/`](https://github.com/photon-hq/docs-v2/tree/main/content/beta/cli),
and are published at <https://photon.codes/docs/cli>. That repository is their
only copy: edit them there, not here.

A change to this CLI that changes what a guide says comes with a pull request
to photon-hq/docs-v2 that updates the guide.

Every docs link the CLI prints has to open. The production test requests each
one, on every release candidate and daily, and fails when one doesn't end at
200 (README.md, Production test). A new link's page is published before the
release candidate that prints it is tested.

The command reference is generated from this repository. `pnpm docs:reference`
writes it to `artifacts/docs-reference.json`, each release attaches that file,
and photon-hq/docs-v2 builds its command reference pages from it. After each
release, photon-hq/cli's Release workflow sends photon-hq/docs-v2 a
`cli-release` dispatch, and docs-v2 opens or updates a pull request that
refreshes those pages to the released version.
