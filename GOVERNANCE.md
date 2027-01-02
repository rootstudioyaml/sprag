# Governance

This document describes how Sprag is run today.

## Who decides

Sprag has one maintainer, GitHub user `rootstudioyaml`, who is also its
copyright holder. The maintainer handles version bumps, tags and publishing,
and is not required to accept or use any contribution.

Changes are on record in public: in issues and pull requests, in
[CHANGELOG.md](./CHANGELOG.md) and in GitHub releases.

## How to take part

Bug reports, small fixes and documentation corrections are welcome. Use the
issue templates for bugs and feature requests. For anything bigger than a small
fix, open an issue first so the shape can be agreed before you spend time on
it. Open pull requests against `main` and describe what you ran to check them.

[CONTRIBUTING.md](./CONTRIBUTING.md) explains the setup and the rules. The ones
the test suite enforces include:

- User-facing docs come in English and Korean pairs.
- `CLAUDE.md` and `AGENTS.md` stay identical from the first `##` section on.
- A user-visible change gets a line in the newest `CHANGELOG.md` entry.

Behaviour in the project is covered by the
[code of conduct](./CODE_OF_CONDUCT.md).

## Contributor rights

Before a first pull request is merged, its author signs the
[Contributor License Agreement](./CLA.md). Under it:

- You keep the copyright in your contributions and may use them in any other
  way you like.
- You grant the maintainer, and recipients of the software, a perpetual,
  worldwide, non-exclusive, no-charge, royalty-free and irrevocable copyright
  licence, including the right to sublicense.
- The right to sublicense includes distributing your contributions under terms
  other than Apache-2.0, including source-available or commercial terms.
- You also grant a patent licence on the terms in section 3 of the agreement.
- Releases already published under Apache-2.0 stay available under it.

The agreement also asks you to confirm that you have the right to submit your
work. The text of [CLA.md](./CLA.md) governs; this list is a summary.

## Licensing

The code is licensed under the [Apache License 2.0](./LICENSE). Releases up to
and including v3.47.0 were published under the MIT License, and a copy received
under those terms keeps them ([NOTICE](./NOTICE)).

The licence grants no rights in the project's names or marks. The
[trademark policy](./TRADEMARK.md) says how "sprag" and the logo may be used.

## Releases and support

Releases go out on npm as `sprag-cli`, with notes on GitHub in English and
Korean. The procedure is in [docs/RELEASING.md](./docs/RELEASING.md):

1. Write the changelog entry and the release notes draft.
2. Run the tests, the CLI check and the package check.
3. Bump the version, tag, publish to npm and push.
4. Publish the GitHub release from the reviewed draft.
5. From v3.147.0, attach a CycloneDX SBOM to the release.

Only the latest minor release of `sprag-cli` receives security fixes
([SECURITY.md](./SECURITY.md)). The old package name `claude-token-saver` is
not supported.

## Security

Do not open a public issue for a vulnerability. [SECURITY.md](./SECURITY.md)
explains how to report it privately and what counts as one.

## Continuity

The free CLI uploads nothing and needs no account, and its analysis runs on the
session logs already on your computer
([What Sprag sends](./docs/DATA.md#open-source)). The team layer is opt-in.

The licence allows forks. A fork needs its own name, logo and package name, as
the [trademark policy](./TRADEMARK.md) describes.

## Changing this document

Open a pull request that edits this file.
