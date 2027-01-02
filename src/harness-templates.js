/**
 * Harness templates — single-file CLAUDE.md (5 sections) + ratchet.md.
 *
 * Section markers (HARNESS_SECTIONS) are the source of truth for completeness
 * detection: harness/check counts how many of these headers appear in the
 * project's CLAUDE.md, and the statusline 🅷 N/5 indicator reports the same.
 *
 * The block is written in the user's language, so each section has a heading
 * per language and either one counts as present: a block installed before the
 * English version existed, or before the user switched language, still scores.
 */

export const HARNESS_BLOCK_BEGIN = '<!-- claude-token-saver:harness:begin -->';
export const HARNESS_BLOCK_END = '<!-- claude-token-saver:harness:end -->';

export const HARNESS_SECTIONS = [
  {
    id: 'ratchet',
    heading: '### 1. Ratchet — 같은 실수는 두 번 안 한다',
    headingEn: '### 1. Ratchet — the same mistake is not made twice',
  },
  {
    id: 'evidence',
    heading: '### 2. Evidence — "다 됐어요" 금지',
    headingEn: '### 2. Evidence — no "all done" without proof',
  },
  {
    id: 'pev',
    heading: '### 3. PEV — Plan → Execute → Verify',
    headingEn: '### 3. PEV — Plan → Execute → Verify',
  },
  {
    id: 'structured',
    heading: '### 4. Structured Task — 입력 구조화',
    headingEn: '### 4. Structured Task — structure the input first',
  },
  {
    id: 'safe-path',
    heading: '### 5. Default Safe Path — 파괴적 명령 항상 확인',
    headingEn: '### 5. Default Safe Path — always confirm destructive commands',
  },
];

/** The heading to write or show in `lang`. */
export function harnessHeading(section, lang) {
  return lang === 'ko' ? section.heading : section.headingEn;
}

/** Every heading that counts as this section being present. */
export function harnessHeadings(section) {
  return [...new Set([section.heading, section.headingEn])];
}

/**
 * The `@` import that actually loads ratchet.md into the session.
 *
 * Without this line the promoted rules live in a file nobody reads: Claude Code
 * only loads CLAUDE.md (plus whatever it imports), so `harness promote` was a
 * write-only operation before v3.6.3. Project scope imports the repo-local
 * ratchet, global scope the user-level one — mirroring resolveRatchetPath().
 */
export function ratchetImportLine(scope = 'project') {
  return scope === 'global' ? '@~/.claude/ratchet.md' : '@.claude/ratchet.md';
}

/**
 * The model-fitting ratchet is imported too, so the delegation rules reach the
 * model through the same declared path as everything else instead of relying on
 * a host that happens to pick the file up. harnessInit() seeds an empty
 * ratchet-model.md and syncAllFiles() empties rather than deletes it, so this
 * import never dangles.
 */
export function modelRatchetImportLine(scope = 'project') {
  return scope === 'global' ? '@~/.claude/ratchet-model.md' : '@.claude/ratchet-model.md';
}

/**
 * The preset ratchet: the bundled rules the user accepted globally. It is a
 * tool-owned file like ratchet-model.md, regenerated whole from the recorded
 * answers, so an upgrade can reword, add or drop presets without touching the
 * rules the user wrote into ratchet.md. Presets are global-only, so only the
 * global block imports it.
 */
export function presetRatchetImportLine() {
  return '@~/.claude/ratchet-preset.md';
}
export const PRESET_RATCHET_IMPORT_RE = /^@~\/\.claude\/ratchet-preset\.md\s*$/m;

/**
 * The team ratchet: rules the user's team approved, cached by `sprag team sync`
 * and rendered into a tool-owned file. Unlike the others its import is not in
 * the rendered block; it is added only for members, when the file exists.
 */
export function teamRatchetImportLine() {
  return '@~/.claude/ratchet-team.md';
}
export const TEAM_RATCHET_IMPORT_RE = /^@~\/\.claude\/ratchet-team\.md\s*$/m;

/**
 * Render ratchet-preset.md. `rules` is [{ id, text }] in display order. The
 * file is loaded into every session, so the header stays short.
 */
export function renderPresetRatchet(rules, { lang = 'en', agent = 'claude' } = {}) {
  const ko = lang === 'ko' && agent !== 'codex';
  const suffix = agent === 'codex' ? ' --agent codex' : '';
  const head = ko
    ? `# Preset Ratchet Rules (sprag 관리)

sprag 에 동봉된 추천 룰 가운데 전역으로 등록한 것입니다. sprag 가 이 파일을 통째로 다시 쓰므로
직접 고치지 마십시오. 하나를 빼려면 \`sprag seed skip <id>${suffix}\`, 직접 쓰는 룰은 ratchet.md 에 둡니다.`
    : `# Preset Ratchet Rules (managed by sprag)

Bundled rules you registered globally. Sprag rewrites this file whole, so do not
edit it. Drop one with \`sprag seed skip <id>${suffix}\`; your own rules belong in ratchet.md.`;
  const body = rules.map((r) => `- [${r.id}] ${r.text}`).join('\n');
  return `${head}\n\n## Rules\n\n${body}${body ? '\n' : ''}`;
}

// Matches either scope's import line, so completeness checks don't need to know
// which scope wrote the block. `(?!-)` keeps the ratchet-model import from
// counting as the ratchet.md one.
export const RATCHET_IMPORT_RE = /^@(?:~\/\.claude|\.claude)\/ratchet\.md\s*$/m;
export const MODEL_RATCHET_IMPORT_RE = /^@(?:~\/\.claude|\.claude)\/ratchet-model\.md\s*$/m;

// The import lines are the same in both languages, so they are built once.
function blockImports(scope) {
  return `${ratchetImportLine(scope)}
${modelRatchetImportLine(scope)}${scope === 'global' ? `\n${presetRatchetImportLine()}` : ''}`;
}

/**
 * The harness block for `scope`. Korean is the default because callers that
 * pass no language predate the English block; the install passes the user's.
 */
export function harnessClaudeMdBlock(scope = 'project', { lang = 'ko' } = {}) {
  if (lang !== 'ko') return englishBlock(scope);
  return `${HARNESS_BLOCK_BEGIN}
## 🅷 Harness Rules (sprag)

이 섹션은 \`sprag harness init\`이 생성합니다. 5가지 원칙 모두를
지키면 statusline에 \`🅷 5/5\`로 표시되고, 빠진 게 있으면 \`🅷 3/5\` 식으로
경고합니다. 수정해도 무방하지만, 섹션 헤더(### 1. ~ ### 5.)는 검출용이므로
지우지 마세요.

${HARNESS_SECTIONS[0].heading}
- 같은 에러·오해·반복 작업이 한 번 더 발생하면 즉시 \`.claude/ratchet.md\`에
  "조건 → 행동" 한 줄로 룰 추가.
- sprag가 후보를 감지하면 statusline에 \`🅷⚠ ratchet?\`로 알림.
  \`sprag harness promote "<rule>" --global|--project\`로 승인.
- **scope는 항상 사용자에게 먼저 물어볼 것.** 선택지는 글로벌을 먼저 제시한다.
  도구·환경 일반 룰이면 \`--global\`(\`~/.claude/ratchet.md\`), 프로젝트 한정이면
  \`--project\`. Bash 환경은
  non-TTY라 CLI의 readline 프롬프트가 안 뜨므로, 호출자(LLM)가 직접 묻고
  플래그를 명시해야 함. 묻지 않고 기본값으로 등록하지 말 것.
- 승인된 룰은 이 블록 맨 아래 \`@\` import로 매 세션 로드된다 — 그 import 라인을
  지우면 ratchet.md는 컨텍스트에 들어오지 않으니 지우지 말 것.
- **모델 피팅 래칫**: \`.claude/ratchet-model.md\`(프로젝트)와
  \`~/.claude/ratchet-model.md\`(글로벌)에 있는 티어 위임 룰도 ratchet.md와
  동일하게 따를 것. 이 파일은 sprag가 로그 기반으로 자동
  생성·갱신하므로 직접 수정하지 말 것 (관리: \`route-scan rules\`).

${HARNESS_SECTIONS[1].heading}
완료 보고("다 됐어요", "테스트 통과") 시 다음 중 1개 이상을 항상 첨부:
- 테스트 실행 결과 (실제 stdout)
- 변경 파일 diff (file:line)
- UI 작업이면 스크린샷
- 명령 실행 출력

증거 없는 완료 보고는 거짓일 확률이 매우 높음. 토큰 낭비의 주범.

${HARNESS_SECTIONS[2].heading}
3단계 이상 작업은 다음 사이클을 강제:
1. **Plan** — 텍스트로 단계 명시 (TodoWrite 권장)
2. **Execute** — 한 단계씩 실행, 결과 확인
3. **Verify** — 테스트·실행·grep 등으로 결과 검증

Verify를 건너뛰면 statusline에 \`🅷⚠ PEV-skip\` 표시.
0.85의 10제곱 ≈ 0.20 — 단계당 85%만 맞아도 10단계면 80% 실패.

${HARNESS_SECTIONS[3].heading}
새 작업 시작 시 다음 4줄을 먼저 채울 것 (입력이 구조화돼야 출력도 구조화됨):
- **목표:** 한 문장으로
- **제약:** 시간·범위·금지사항
- **검증 방법:** 어떻게 "됐다"고 판정할지
- **완료 기준:** 무엇이 통과하면 완료인지

${HARNESS_SECTIONS[4].heading}
다음 작업은 **항상** 사용자 확인 후 실행:
- 파괴적 명령: \`rm -rf\`, force push, drop table, kill process
- 외부 시스템: deploy, slack 발송, 댓글 작성, PR merge
- 비가역적: amend pushed commit, branch -D

단순 read·local edit·테스트 실행은 묻지 말고 즉시 진행 (마찰 최소화).

---

📌 운영:
- \`sprag harness check\` — 현재 셋업 점수
- \`sprag harness promote "<룰>" --global|--project\` — ratchet에 룰 추가 (scope는 사용자에게 먼저 물어볼 것)
- \`sprag harness off\` — statusline 표시 끄기

---

📥 ratchet 룰 로드 (이 줄들을 지우면 룰이 적용되지 않습니다):

${blockImports(scope)}
${HARNESS_BLOCK_END}
`;
}

function englishBlock(scope) {
  const h = HARNESS_SECTIONS.map((s) => s.headingEn);
  return `${HARNESS_BLOCK_BEGIN}
## 🅷 Harness Rules (sprag)

This section is generated by \`sprag harness init\`. When all five principles are
present the statusline shows \`🅷 5/5\`; when some are missing it warns with
something like \`🅷 3/5\`. You may edit the text, but keep the section headings
(### 1. to ### 5.): they are how the setup is detected.

${h[0]}
- When the same error, misunderstanding or repeated chore happens a second time,
  add a one-line rule to \`.claude/ratchet.md\` right away, as "condition → action".
- When sprag detects a candidate, the statusline shows \`🅷⚠ ratchet?\`.
  Approve it with \`sprag harness promote "<rule>" --global|--project\`.
- **Always ask the user for the scope first.** Offer global first. A rule about
  tools or the environment in general goes to \`--global\` (\`~/.claude/ratchet.md\`);
  a rule for this project only goes to \`--project\`. The shell here is not a TTY,
  so the CLI's own prompt does not appear: the caller (the model) has to ask and
  pass the flag. Do not register a rule with a default scope without asking.
- Approved rules load in every session through the \`@\` imports at the bottom of
  this block. If those import lines are removed, ratchet.md is no longer in
  context, so leave them in place.
- **Model-fitting ratchet**: follow the tier delegation rules in
  \`.claude/ratchet-model.md\` (project) and \`~/.claude/ratchet-model.md\` (global)
  the same way as ratchet.md. sprag generates and refreshes that file from your
  logs, so do not edit it by hand (manage it with \`route-scan rules\`).

${h[1]}
Whenever you report completion ("all done", "tests pass"), attach at least one of:
- test output (the actual stdout)
- the diff of the changed files (file:line)
- a screenshot, for UI work
- the output of the command you ran

A completion report with no evidence is very likely to be wrong, and it is the
main way tokens get wasted.

${h[2]}
For any task of three steps or more, follow this cycle:
1. **Plan** — write the steps out (TodoWrite recommended)
2. **Execute** — one step at a time, checking each result
3. **Verify** — confirm the result with tests, a run, grep and the like

Skipping Verify shows \`🅷⚠ PEV-skip\` in the statusline.
0.85 to the tenth power is about 0.20: at 85% per step, ten steps fail 80% of the time.

${h[3]}
At the start of a new task, fill in these four lines first (structured input gives structured output):
- **Goal:** in one sentence
- **Constraints:** time, scope, what is off limits
- **How to verify:** how you will judge that it worked
- **Done when:** what has to pass for it to count as finished

${h[4]}
**Always** get the user's confirmation before:
- destructive commands: \`rm -rf\`, force push, drop table, kill process
- external systems: deploy, sending to Slack, posting comments, merging a PR
- irreversible actions: amending a pushed commit, branch -D

Plain reads, local edits and test runs go ahead without asking (keep friction low).

---

📌 Operating it:
- \`sprag harness check\` — current setup score
- \`sprag harness promote "<rule>" --global|--project\` — add a rule to the ratchet (ask the user for the scope first)
- \`sprag harness off\` — hide the statusline indicator

---

📥 Ratchet rule imports (removing these lines stops the rules from applying):

${blockImports(scope)}
${HARNESS_BLOCK_END}
`;
}

/** What ratchet.md holds before its first rule, in the user's language. */
export function harnessRatchetMdInitial({ lang = 'ko' } = {}) {
  if (lang !== 'ko') {
    return `# Ratchet Rules (auto-grown by sprag)

When the same mistake happens twice, one line is added here. Format: "YYYY-MM-DD: <condition> → <action>".

\`sprag harness promote "<rule>"\` appends the rule to this file.

This file is loaded into every session through the \`@\` import in CLAUDE.md, so every line
here costs tokens on every request. Put a \`[tag]\` after the date and you can clear rules
out in groups later: \`- 2026-05-08: [video,tts] ...\` →
\`sprag harness prune --tag video\` (moved to ratchet-archive.md, not deleted).

## Rules

`;
  }
  return `# Ratchet Rules (auto-grown by sprag)

같은 실수가 두 번 발생하면 여기에 한 줄 추가됩니다. 형식: "YYYY-MM-DD: <조건> → <행동>".

\`sprag harness promote "<rule>"\`로 룰을 추가하면 자동으로
이 파일에 append 됩니다.

이 파일은 CLAUDE.md의 \`@\` import로 매 세션 로드됩니다 — 즉 여기 있는 모든 줄이
매 요청마다 토큰을 씁니다. 날짜 뒤에 \`[태그]\`를 붙여두면 나중에 묶어서 정리할 수
있습니다: \`- 2026-05-08: [video,tts] ...\` →
\`sprag harness prune --tag video\` (삭제 아니라 ratchet-archive.md로 이동).

## Rules

`;
}

/**
 * Append a rule to ratchet.md content. Safe to call on the initial template
 * or on a user-edited file: we just add to the end. Rules are dated.
 */
export function appendRatchetRule(existing, ruleText) {
  const today = new Date().toISOString().slice(0, 10);
  const line = `- ${today}: ${ruleText.trim()}\n`;
  // Ensure trailing newline so the new rule lands on its own line.
  const base = existing.endsWith('\n') ? existing : existing + '\n';
  return base + line;
}
