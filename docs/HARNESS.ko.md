# 하네스, 압축 창, seed

[← README](../README.ko.md) · [English](./HARNESS.md)

## 🅷 Harness 모드

다섯 원칙(Ratchet, Evidence, PEV, Structured Task, Default Safe Path)을 한 줄 명령으로 `CLAUDE.md`에 셋업하고 statusline이 `🅷` 칩으로 점수화합니다. 점수가 만점이고 경고가 없을 때는 칩이 나오지 않으므로, 실제로 보게 되는 것은 `🅷 4/5` 같은 감점과 아래 경고들입니다. 같은 에러가 반복되면 `🅷⚠ ratchet?` 알림이 떠서 룰로 승격할 수 있습니다.

```bash
sprag harness init                # 이 프로젝트에 셋업
sprag harness init --global       # ~/.claude/CLAUDE.md, 모든 프로젝트에 적용
sprag harness check               # 현재 점수 (글로벌 fallback 인정)
sprag harness analyze             # 훅 없이도 수동으로 전사 분석을 실행해 harness-state.json 갱신
sprag harness promote <N> --global|--project   # 경고 #N → ratchet 룰 (스코프 필수)
sprag harness promote "<룰 텍스트>" --global|--project  # 내가 직접 정의한 룰도 같은 명령으로 등록
sprag harness pull                # 패키지 동봉 큐레이션 룰 → 내 글로벌 래칫에 등록 (opt-in, 중복 스킵)
sprag harness list / rm <N>       # 룰 조회 / 삭제 (자동 .bak)
sprag harness off | on            # 🅷 표시 토글
```

- 블록은 설치할 때 정한 언어(영어나 한국어, `sprag mode lang=en|ko` 로 변경)로 쓰이고 점수는 두 언어 중 하나의 섹션 제목이 있으면 셉니다. 언어를 바꿨다면 `sprag harness init` 을 다시 실행해야 블록도 그 언어로 바뀝니다.
- `promote`는 non-TTY 환경(스크립트나 LLM 호출)에서 `--project` 또는 `--global` 플래그가 **반드시 필요합니다.** 적용 범위가 사용자에게 묻지 않은 채 결정되는 사고를 막기 위한 설계입니다.
- `pull`은 패키지에 동봉된 **제작자 큐레이션 래칫 룰**(`presets/ratchet-rules.json`, 실제 반복 사고에서 승격된 범용 룰만)을 내 글로벌 래칫(`~/.claude/ratchet.md`)에 등록합니다. 설치(`install`)나 `init`은 아무것도 자동 주입하지 않으며, `pull`은 항상 opt-in이고 재실행해도 중복이 없습니다(멱등). 마음에 안 드는 룰은 `harness rm`으로 제거하면 됩니다.
- `seed`는 같은 프리셋을 **한 건씩** 물어보는 경로입니다. `pull`이 래칫 룰 전체를 한 번에 등록하는 명령인 데 반해, `seed`는 모델 피팅 프리셋까지 포함해 설치·업그레이드 후 첫 세션에서 한 건씩 제안합니다 ([아래](#-seed-설치-직후부터-위임이-걸리게-하는-시작-룰)).
- 🅷⚠ 런타임 경고(`ratchet?` `no-evidence` `PEV-skip`)는 30분 후 자동 만료되고, 하위 디렉터리 세션도 프로젝트에 올바르게 매칭됩니다. PEV-skip은 변경성 도구(Edit/Write/Bash)만 카운트해 읽기 위주 세션에서는 발동하지 않습니다 (v2.16.0+).

<details>
<summary>⚠️ <code>harness rm</code>은 신중하게 사용하십시오: 삭제 전 확인 사항</summary>

ratchet의 가치는 **한 방향 누적**에 있습니다. 룰을 가볍게 지우면 같은 실수가 다시 새기 시작합니다.

- **룰이 너무 광범위해서 정상 케이스도 막나?** → ❌ 삭제 ✅ 조건을 좁혀 다듬기 (예: `"하드코딩 금지"` → `"테스트 외 코드에서 하드코딩 금지"`)
- **룰이 너무 좁아 거의 발동 안 되나?** → ❌ 삭제 ✅ 그냥 두기 (비용 0)
- **정말 잘못된 룰이라 확신?** → ✅ 그때만 삭제

삭제 시 `.bak`이 남지만 **그 룰이 박힌 세션 컨텍스트(왜)는 복원되지 않습니다.**
</details>


## 📦 compact-window: 1M 컨텍스트의 자동 압축 지점 고정

Claude Code는 `min(autoCompactWindow, 모델 최대 창)`에 가까워지면 대화를 자동 압축합니다. 1M 창을 쓰면 이 값이 잡혀 있지 않은 한 약 97만 토큰(모델 기본값)까지 가서야 압축이 걸리고, 그전까지 모든 요청이 전체 컨텍스트를 통째로 재과금합니다. **1M은 너무 크니 40만~70만 범위를 권장합니다.** 큰 붙여넣기용 여유는 200k 세션의 2~3.5배로 남기면서 꼬리만 잘라냅니다.

**권장 범위 안이면 경고하지 않습니다.** 40만은 절감이 압축 횟수를 이기는 하한이고, 긴 세션은 그보다 여유가 더 필요한 경우가 많습니다. 미설정이거나 70만을 넘을 때만 알립니다(그보다 낮게 잡은 건 더 공격적으로 아끼겠다는 선택이라 그냥 둡니다).

**200k 컨텍스트는 경고 대상이 아닙니다.** 창이 이미 200k 이하이므로 이 설정으로 달라지는 것이 없기 때문입니다.

```bash
sprag compact-window                       # 현재 상태 (모델·창·설정값·출처)
sprag compact-window set --global --all-models              # ~/.claude/settings.json 에 모든 모델 50만 고정 (범위 중간)
sprag compact-window set --project --all-models             # <root>/.claude/settings.json 에 고정
sprag compact-window set --global --model claude-opus-5-6   # 그 모델에만 고정
sprag compact-window set --global --all-models --value 600k # 값 직접 지정 (10만~1M)
sprag compact-window off | on              # 칩과 브리핑 토글
```

- 1M 모델인데 미설정이거나 70만을 넘으면 statusline에 `🅷⚠ compact-window?`가 뜨고, 세션 브리핑이 등록 명령까지 알려줍니다.
- 적용 범위(`--global` 또는 `--project`)와 모델 범위(`--all-models` 또는 `--model <id>`)는 `set`에서 **반드시 지정해야 합니다.** 글로벌 설정 파일을 사용자에게 묻지 않고 수정하는 일을 막기 위한 설계입니다.
- `--all-models`는 최상위 `autoCompactWindow`에 쓰고 같은 파일의 모델별 값은 지웁니다. 모델별 값이 남아 있으면 그 모델에는 최상위 값이 적용되지 않기 때문입니다. `--model <id>`는 `/autocompact`와 같은 자리인 `modelSettings.<id>.autoCompactWindow`에만 씁니다. `opus` 같은 별칭은 버전을 알 수 없어 받지 않으므로 정식 id를 적어야 합니다. 모델별 값은 Claude Code 2.1.288 이상에서만 쓰이므로 `set --model`과 그 옵션을 안내하는 곳에서 설치된 Claude Code 버전과 적용 여부를 함께 보여 줍니다.
- 기존 `settings.json`의 다른 키는 그대로 보존하고 `.bak`을 남깁니다. JSON이 깨져 있으면 아무것도 쓰지 않고 중단합니다.
- 셸에 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`가 export돼 있으면 그쪽이 settings.json보다 우선합니다 (`set`이 이 경우를 감지해 알려줍니다).
- Claude Code 2.1.288부터 `/autocompact`는 값을 `modelSettings.<모델 id>.autoCompactWindow`에 모델별로 저장합니다. sprag는 그 값을 먼저 읽고(같은 파일의 최상위 키보다 우선) `/autocompact auto`로 저장한 `auto`는 사용자가 모델 기본값을 직접 고른 것이므로 경고하지 않습니다. 한 버전에 저장한 값은 다음 버전으로 이어지지 않습니다. Opus 5.5에서 5.6으로 옮겼다면 `claude-opus-5-6`에 다시 설정하거나 이후 버전에도 적용되는 `--all-models`를 쓰십시오. `off`는 상태줄 칩과 세션 브리핑을 함께 끕니다.

## 🌱 seed: 설치 직후부터 위임이 걸리게 하는 시작 룰

모델 피팅 래칫(`ratchet-model.md`)은 **빈 파일로 시작합니다.** route-scan이 사용자의 로그에서 같은 유형의 작업을 여러 번 관측하고, 사용자가 그 후보를 승인해야 룰이 생깁니다. 즉 갓 설치한 상태에서는 위임이 한 건도 걸리지 않고, 그 상태가 며칠 이어집니다. 정작 절감 효과가 가장 클 시기입니다.

`seed`는 패키지에 동봉된 프리셋으로 그 공백을 메웁니다.

| 프리셋 | 내용 | 파일 |
|---|---|---|
| 모델 피팅 9건 | 명령 실행·탐색·상태 확인·붙여넣은 로그 질문·읽기 요약, 각 유형의 T2(haiku)와 T1(sonnet) 룰 | `presets/model-rules.json` |
| 래칫 6건 | 실제 반복 사고에서 승격된 범용 룰 | `presets/ratchet-rules.json` |

**등록 절차:** `sprag install`(곧 `npm i -g sprag-cli`)은 묻지 않고 모든 프리셋을 전역으로 등록합니다. `sprag install --manual`로 설치했거나 새 릴리스가 프리셋을 추가한 경우에는, SessionStart 훅이 대기 중인 프리셋을 모델에게 전달하고 모델이 **한 건씩 순서대로** 등록 여부를 묻습니다. 사용자가 답하면 곧바로 아래 명령을 실행합니다.

```bash
sprag seed                                   # 대기 중인 프리셋과 응답 기록
sprag seed accept <id> --global|--project     # 한 건 등록 (적용 범위 필수)
sprag seed accept all --global                # 사용자가 "전부 등록"이라고 답한 경우
sprag seed skip <id>                          # 거절하거나, 등록한 전역 프리셋을 뺍니다
sprag seed reset                              # 응답 기록을 지워 전체를 다시 제안 대상으로
```

- **저장 위치:** 전역으로 등록한 래칫 프리셋은 `ratchet.md`가 아니라 `~/.claude/ratchet-preset.md`(Codex는 `$CODEX_HOME/ratchet-preset.md`)에 들어갑니다. sprag가 세션을 시작할 때마다 응답 기록으로 이 파일을 다시 쓰므로, 업그레이드에서 프리셋 문구가 바뀌거나 빠지면 사용자가 쓴 룰은 건드리지 않고 이 파일만 갱신됩니다. 전역 하네스 블록은 `@~/.claude/ratchet-preset.md`로 이 파일을 불러옵니다. 예전 버전이 `ratchet.md`에 덧붙인 프리셋은 한 번 이 파일로 옮기고, 원본은 `ratchet.md.bak-preset-migration`으로 남깁니다. `--project`로 등록한 프리셋은 지금처럼 그 프로젝트의 `ratchet.md`에 들어갑니다.
- 거절한 룰은 업그레이드 후에도 다시 묻지 않고, 새 릴리스에서 추가된 프리셋만 다음 세션에 제안됩니다.
- 사용자가 이미 같은 유형(같은 티어·카테고리)의 룰을 직접 승인해 두었다면 그 프리셋은 제안하지 않습니다.
- 프리셋으로 등록한 룰은 **남의 통계를 내 것처럼 표시하지 않습니다.** 등록 직후에는 `preset (curated)`로 적히고, 이후 스캔에서 실제 발화와 위임 결과가 측정되면 그 수치로 대체됩니다. 위임 에러율이 기준을 넘으면 다른 룰과 똑같이 재검토 플래그가 붙습니다.
- 적용 범위는 `--global`과 `--project` 중 반드시 명시해야 합니다. 훅 환경은 non-TTY라 CLI가 직접 물을 수 없으므로, 모델이 사용자에게 확인한 뒤 플래그를 붙여 실행합니다.
