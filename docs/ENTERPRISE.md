# Adopting Sprag in an organization

[← README](../README.md) · [한국어](./ENTERPRISE.ko.md)

This page answers the questions a company review asks before adopting Sprag. Each answer links to the file that states it.

## License

- The CLI is licensed under [Apache-2.0](../LICENSE).
- Releases up to and including v3.47.0 were published under the MIT License. A copy received under those terms keeps them ([NOTICE](../NOTICE)).
- The name and logo follow a separate [trademark policy](../TRADEMARK.md). A fork needs its own name, logo and package name.
- The one runtime dependency is `smol-toml` ([package.json](../package.json)), licensed BSD-3-Clause.
- Contributors sign a [Contributor License Agreement](../CLA.md). They keep their copyright, and the maintainer may release future versions under other terms. Releases already published under Apache-2.0 stay under it.

## Supply chain and SBOM

- From v3.147.0, each GitHub release carries a CycloneDX SBOM, `sbom.cdx.json`. Run `npm run sbom` in a checkout to build it yourself.
- A global npm install runs `sprag install` from `postinstall`. Skip it with `SPRAG_POSTINSTALL=0` or `--ignore-scripts` ([src/postinstall.js](../src/postinstall.js)).
- A project dependency install, the `npx` cache and CI skip that setup step ([install guide](./INSTALL.md)).
- The update check asks the registry named by `npm_config_registry` or `~/.npmrc`, so an internal npm mirror receives it. It does not fall back to npmjs and sends no registry auth token ([network access](./INSTALL.md#network-access)).
- The document converter downloads `markitdown` (pip) and `openfig-core` (npm) when you accept at a terminal or a document first needs it. `SPRAG_DOC2MD_NO_AUTOINSTALL=1` stops the automatic case.
- Published presets are applied only when their signature verifies against a key built into the CLI ([network access](./INSTALL.md#network-access)).
- A member of an organization with a minimum Sprag version is upgraded in the background without being asked ([network access](./INSTALL.md#network-access)).

## Governance

- One maintainer, `rootstudioyaml`, makes the decisions. The change history is public.
- [GOVERNANCE.md](../GOVERNANCE.md): how decisions are made.
- [CONTRIBUTING.md](../CONTRIBUTING.md): issues, pull requests, tests and the CLA.
- [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md): conduct expected in the project.

## Maturity

- [CI](../.github/workflows/test.yml) runs on every pull request and every push to `main`.

| CI job | Operating systems | Node.js |
|---|---|---|
| Test suite and CLI smoke check | Ubuntu, macOS, Windows | 20, 22, 24 |
| Document conversion | Ubuntu, macOS, Windows | 22 |
| Claude Code mod tests | Ubuntu | 22 |

- Release history is in [CHANGELOG.md](../CHANGELOG.md) (Korean) and on [GitHub Releases](https://github.com/rootstudioyaml/sprag/releases).
- Delegation is evaluated by replaying real requests. The results are public in the [Proof Lab](https://sprag.io/proof/) and [evals/SUMMARY.md](../evals/SUMMARY.md).
- User documents are kept in English and Korean ([CONTRIBUTING.md](../CONTRIBUTING.md)).

## Security

- Report a vulnerability privately through GitHub, as described in [SECURITY.md](../SECURITY.md). Only the latest minor release receives security fixes.
- [SECURITY.md](../SECURITY.md) counts these as vulnerabilities: running attacker-chosen code, writing outside Sprag's own files, leaking session content or credentials and weakening Claude Code permissions.
- The install writes a statusline, hooks, a Skill, a harness block in `~/.claude/CLAUDE.md` and rule files. With Codex present it also registers Codex hooks and the `AGENTS.md` harness.
- The [install table](./INSTALL.md#what-the-install-turns-on-and-what-stays-manual) lists each feature and how to turn it off.
- `sprag uninstall` removes the statusline, hooks, Skill and global harness block. Rules you wrote and recorded savings are kept. `--purge` also removes the recorded data.
- A project `CLAUDE.md` keeps its harness block until you run `sprag harness uninit` in that project.
- `sprag doctor` is a read-only check of the Claude Code install. For Codex use `sprag doctor --agent codex` ([commands](./COMMANDS.md)).

## Restricted networks and on-premises use

- Requirements: Node.js 20 or newer on macOS, Linux, Windows or WSL ([install guide](./INSTALL.md)).
- Everything Sprag measures comes from files on your machine. [Network access](./INSTALL.md#network-access) lists every outbound connection and how to turn each off.
- `SPRAG_NO_UPDATE_CHECK=1` stops the update check and the preset download. Offline, the presets bundled in the package stay in use.
- Usage is uploaded only by a machine that joined a team. `SPRAG_NO_TEAM_SYNC=1` stops every usage upload.
- With a claude.ai plan other than Pro or Max, and no gateway or API key set, the budget gauge asks `api.anthropic.com` using the stored sign-in token. `SPRAG_OAUTH_BUDGET=0` turns it off.
- Bedrock, Vertex and LiteLLM gateways are covered in [Gateways](./GATEWAYS.md).
- On Node.js 22.19 or 24.5 and later, Sprag's requests trust the operating system's certificate store. On older versions set `NODE_EXTRA_CA_CERTS`.
- The free CLI needs no account and uploads nothing ([What Sprag sends](./DATA.md)). Team features use Sprag's hosted server.

## Data

| Plan | Uploaded to the server |
|---|---|
| Open source (free CLI) | nothing |
| Pro | daily numeric totals from computers that joined a team |
| Enterprise | the Pro totals, plus prompts people typed, only for teams with capture on |

### What a joined machine uploads

- Uploaded, one row per day: spend, savings, delegation counts, model family shares, OS and Sprag version, display name and a numeric summary of delegation rules.
- Not uploaded on Pro: prompts, conversations, code, file paths, project names, rule text, API keys, hostnames and error messages.
- On Enterprise, prompt capture stays off until an organization owner or admin turns it on for a team. Secrets and common personal identifiers are masked on the machine before upload.
- Assistant replies, tool output and file contents are not uploaded.
- `sprag team status --show-payload` prints what the next upload contains, and `sprag team leave` leaves the team.

### Storage and access

- Team data is stored in Supabase's Seoul region and deleted within 30 days after an organization closes.
- The item-level list, who can see it and how to turn it off are in [What Sprag sends](./DATA.md) and the [team guide](./TEAM.md).

## Support

- Questions about plans, seats and data: support@sprag.io ([team guide](./TEAM.md), [What Sprag sends](./DATA.md)).
- Bugs and feature requests: the [issue tracker](https://github.com/rootstudioyaml/sprag/issues).
- Vulnerabilities: private reporting only ([SECURITY.md](../SECURITY.md)).
