# Releasing

Tagging and publishing are manual. This file exists because one step kept being
forgotten, and the cost of forgetting it is now visible to every user: the
session-start upgrade offer reads the GitHub release body for the version it is
offering, so **a release with no body leaves the user with two version numbers
and no reason to upgrade.** v3.45.0 shipped that way — a tag, and no notes.

Everything here runs from a network that permits writes to `api.github.com` and
`registry.npmjs.org`. Reads are enough for development; the release itself is not
possible from a network that intercepts those writes (see
[the last section](#from-a-network-that-blocks-github-writes)).

## The keyword

Steps 3 to 6 are wired together, so a release can be one instruction:

```bash
npm run deploy              # release the changelog's newest entry
npm run deploy -- 3.46.0    # or name the version
npm run deploy -- --dry-run # say what it would do, publish nothing
```

It asks nothing. The approval is the keyword — a release that stops halfway to
confirm a step is the thing this replaces — so the bot can be told that a deploy
keyword means this command, with no exchange in between.

What it will not do is decide anything. The version comes from the newest
`### vX.Y.Z` heading, the body comes from the committed draft, and it refuses
before publishing anything if the draft is missing or still carries its REVIEW
line, if the branch is not `main`, or if the working tree is dirty. Steps 1 and 2
— writing the changelog entry and filling both halves of the draft — stay a
person's work.
So does step 2b, `npm run presets:pull`: it copies the presets published from
the /ops console into `presets/`, the fallback every CLI uses until a signed
bundle verifies, and has to be committed before the deploy, which refuses a dirty
tree.

A version already on npm is treated as the "released without notes" case: the
tag and the package are correct, so it publishes the notes and stops. That makes
re-running it after a correction safe rather than duplicating a release.

The rest of this file is the same procedure by hand, and the reasoning behind
each step.

## The order matters

Notes are written and reviewed **before** the version is bumped, because the
suite checks them: `test/release-notes.test.js` asserts that the shipped version
has a reviewed draft. Bump first and `npm test` fails at a point where the tag
already exists.

```bash
# ── 1. Write the changelog entry. It IS the release notes. ──────────────
$EDITOR CHANGELOG.md                    # add "### vX.Y.Z (YYYY-MM-DD)"

# ── 2. Draft the notes from that entry, and translate them. ─────────────
node scripts/release-notes.mjs X.Y.Z    # writes docs/releases/vX.Y.Z.md
                                        # and prints the three lines users will see
$EDITOR docs/releases/vX.Y.Z.md         # fill the English half; delete the REVIEW line

# ── 2b. Pull the published presets into the package fallback. ─────────
npm run presets:pull -- --dry-run       # what would change in presets/*.json
npm run presets:pull                    # write them; commit with the changelog
                                        # refuses a bundle the CLI would not apply

# ── 3. Verify. This is the gate for everything above. ──────────────────
npm test                                # fails if the draft is missing or unreviewed
node scripts/verify-cli.mjs
node scripts/verify-package.mjs          # installs a tarball under an isolated home and prefix

# ── 4. Bump, tag, publish to npm. ─────────────────────────────────────
npm version X.Y.Z                       # writes package.json, commits, tags
npm publish                             # sprag-cli
git push upstream main --follow-tags

# ── 5. Publish the GitHub release from the draft. ──────────────────────
# The token is read from the environment. Export it in the shell rather than
# writing it on the command line: an inline secret lands in shell history, and
# from there into a paste or a screenshot.
export GITHUB_TOKEN=…            # or GH_TOKEN
node scripts/release-notes.mjs X.Y.Z --publish

# ── 6. Confirm what users will be shown. ──────────────────────────────
node -e "import('./src/update-check.js').then(async m => \
  console.log((await m.fetchHighlights('X.Y.Z')).join('\n')))"

# ── 7. Attach the SBOM to the release. ─────────────────────────────────
npm run sbom                            # writes sbom.cdx.json (gitignored)
gh release upload vX.Y.Z sbom.cdx.json
```

`npm run deploy` does not do step 7. Run it by hand after every deploy.

Step 5 updates an existing release rather than adding a second one, so a
correction to the notes is just another run of it.

`release-notes.mjs --publish` also appends a tail to the body, after the last
half of the draft: the upgrade command (`npm i -g sprag-cli@latest`) and a link
comparing the previous release with this one
(`https://github.com/rootstudioyaml/sprag/compare/v<previous>...v<this>`). Do not
write either into the draft. The tail holds no bullet and no heading, so the three
lines the upgrade offer shows are still the draft's own, and a draft that already
ends with the tail is not given a second one. The previous release is the highest
version below this one among `docs/releases/` and the `vX.Y.Z` git tags; with
neither, the link is left out. `--previous X.Y.Z` names it by hand, and
`--dry-run` (with `--publish`) prints the final body and exits before any token or
network is used, which is the way to look at the tail before publishing.

The package check downloads declared dependencies unless they are cached. Pass
`--cache <path>` to reuse a cache and `--offline` to prohibit network access.
It skips the Claude postinstall, exercises the explicit Codex installation and
removal, and deletes only the temporary environment it created. It does not
change the real user's global package installation or agent settings.

Step 2 refuses to overwrite a draft that has already been edited — it is the same
command you ran before editing, so re-running it by reflex would discard that
work. Pass `--force` to start the draft over deliberately.

Step 6 reads the *published* release, not the local file. Empty output means the
body carried no bullets or the release does not exist — either way the upgrade
offer will fall back to a bare version number, so fix it before the next person
upgrades.

## What the draft has to look like

The upgrade offer shows **the first sentence of the first three bullets of the
reader's half**, and nothing else. Those three lines are what most users will ever
read of a release.

So the body opens with one bullet per area of the release, each a complete
sentence that stands alone, and puts the detail in sections below them:

```markdown
- **The statusline stops garbling under IntelliJ.** A new `narrow` label mode
  keeps a glyph on every chip, using only characters the font ships.
- **Figures are grouped by the timeframe they cover,** so a window label claims
  the two figures it measures rather than the whole line.
- **Registered delegation rules actually get used** — rule text is half as long.

---

## The statusline stops garbling under IntelliJ

<the measurements, the cause, what was ruled out>

* the individual changes
```

`release-notes.mjs` prints the three lines it would produce, so this is
checkable before publishing rather than after. The first draft of v3.45.0 opened
with one area's details and spent all three lines there, never mentioning the
other two — which the printed preview is what caught.

A body written entirely as prose yields no bullets. That is handled (the offer
names the version and stops), but it wastes the one chance to answer "why would
I upgrade".

## Both languages, in one body

A release body carries English first and Korean under a `## 한국어` heading. The
upgrade offer reads whichever half matches the reader's `lang`, so a Korean user
sees Korean and everyone else sees English — the same release, told once in each.

`release-notes.mjs` scaffolds both halves: the extracted changelog text below the
Korean heading, and an empty English half above it for you to fill. It marks the
draft with a `REVIEW` comment and `--publish` refuses while that line is there.

Publishing one language only still works. A body with no Korean heading is read
by everyone, which is how the older releases behave. But then Korean readers get
English, so fill both halves when the changelog gives you the Korean for free.

Keep the measurements in either language: "1296 episodes, 337 eligible, 12
delegated" is the part that makes a release note worth reading.

## Why the draft is a committed file

It started in a temp directory, which was wrong three ways:

- A reboot takes the translation with it.
- Nobody can review it. What a release tells every user deserves a second pair of
  eyes, and a file outside the repository never reaches a diff.
- `os.tmpdir()` is not `/tmp` on macOS, so "edit the draft" and "publish the
  draft" referred to two different files with the same name. A publish ran
  against an unreviewed draft because of exactly that.

`docs/releases/` is not in `package.json`'s `files`, so the drafts stay out of
the npm tarball. Verify with `npm pack --dry-run` if you change that list.

## Commit identity

This is a public repo, and the local config is already set so a corporate email
never lands in it:

```
user.name   root.studio.yaml
user.email  275496454+rootstudioyaml@users.noreply.github.com
```

A fresh clone inherits the global config instead, which may carry a work
address. Check `git config --local user.email` before the first commit on a new
machine.

## The legacy package name

Releases go out under `sprag-cli`. The older `claude-token-saver` name is
deprecated on npm and no longer receives publishes; installed copies still hear
about new versions because `update-check` always queries the canonical name.
`scripts/publish-legacy.mjs` exists for the one-off case of needing to publish
under the old name again — it is not part of a normal release.

npm deprecates versions, not names, so a version published under the old name
arrives without the deprecation the earlier ones carry. The script therefore
deprecates the version it has just published. If that step fails it prints the
`npm deprecate` command to rerun and exits non-zero; the version is live and
unmarked until the command succeeds. Check with
`npm view claude-token-saver deprecated`, which prints the message when the
latest version is marked and nothing when it is not.

## From a network that blocks GitHub writes

On the corporate network here, reads to `api.github.com` are allowed and writes
are intercepted: the response is a block page, HTML where JSON belongs.
`release-notes.mjs --publish` recognises that shape and says the network refused
the write, rather than looking like a bad token.

A 403 is not enough on its own to tell the two apart, and reading every 403 as a
blocked write sent a reader to the wrong network once. So the body decides: a 403
carrying GitHub's own JSON (`Resource not accessible by personal access token`)
is GitHub refusing, and the fix is on the token rather than on the network.

That is the state of the token in `.env` here. It is fine-grained, it reads this
repository, and it cannot create a release, which is why step 5 now falls back on
its own: a GitHub 403 makes it retry with the login `gh` already holds (an OAuth
token with the `repo` scope), and it prints which token it moved to. So step 5
works with `gh auth status` showing a logged-in account, and the export in the
block above is optional. Granting the `.env` token `Contents: write` on
`rootstudioyaml/sprag` would remove the retry, but nothing depends on it.

Steps 4 and 5 both need writes, so a release cannot be completed there. Two ways
through:

- Run steps 4 to 6 from a network that permits the writes. The draft is committed,
  so nothing has to be carried across by hand.
- Paste the draft into the release form:
  `https://github.com/rootstudioyaml/sprag/releases/new?tag=vX.Y.Z`. Note that
  `github.com/login` is also blocked here, so an existing browser session is
  required — a fresh login is not possible on this network.

Do not look for another endpoint or a proxy. The policy is the policy.

## If a release already went out without notes

Add the changelog section if it is missing, draft and review as in steps 1 and 2,
then run step 5 alone. The tag and the npm package are already correct; only
the release body is missing, and `--publish` creates it against the existing tag.

## Pending as of the bilingual-notes change

Two releases had their steps 1 and 2 done — changelog written, notes drafted and
reviewed — and were waiting for a network that can perform the writes:

- **v3.45.0** and **v3.46.0** are tagged, on npm, and their releases posted. Both
  bodies are English only; the drafts gained a Korean half after they went up, so
  re-run step 5 for each and `--publish` will PATCH the posted body.
- **v3.46.1** is not tagged yet. Run steps 3 through 6, or `npm run deploy`.

Both drafts are in `docs/releases/`. Nothing has to be carried across by hand;
`git pull` is enough.
