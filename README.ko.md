<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/site/assets/logo/sprag-lockup.svg">
  <img alt="Sprag" src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/site/assets/logo/sprag-lockup-light.svg" width="220">
</picture>

**Claude Code와 Codex의 위임 계층입니다. 일마다 맞는 모델과 effort로 보냅니다. 조회는 Haiku로 내리고 싼 실행이 놓칠 일은 effort나 모델을 올립니다. 모든 규칙 뒤에는 직접 열어 볼 수 있는 재생 사례가 있습니다.**

[![npm](https://img.shields.io/npm/v/sprag-cli.svg?label=sprag-cli)](https://www.npmjs.com/package/sprag-cli)
[![downloads](https://img.shields.io/npm/dm/sprag-cli.svg)](https://www.npmjs.com/package/sprag-cli)
[![test](https://github.com/rootstudioyaml/sprag/actions/workflows/test.yml/badge.svg)](https://github.com/rootstudioyaml/sprag/actions/workflows/test.yml)
![node](https://img.shields.io/badge/node-%3E%3D20-brightgreen)
[![license](https://img.shields.io/badge/license-Apache_2.0-blue.svg)](https://github.com/rootstudioyaml/sprag/blob/main/LICENSE)

[English](https://github.com/rootstudioyaml/sprag/blob/main/README.md) · [한국어](https://github.com/rootstudioyaml/sprag/blob/main/README.ko.md)

[sprag.io](https://sprag.io) · [벤치마크](https://github.com/rootstudioyaml/sprag/blob/main/docs/BENCHMARK.md) · [검증 사례](https://sprag.io/proof/)

<a href="https://github.com/rootstudioyaml/sprag/blob/main/README.ko.md#팀"><img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/plan-pro-ko.gif" width="640" alt="팀원마다 동물 캐릭터로 앉아 있는 가상 사무실, 지출과 절감액, 좌석, 30일 차트가 있는 조직 대시보드, 한 번 승인하면 모든 컴퓨터에 적용되는 팀 규칙을 차례로 보여 줍니다."></a>

**Sprag Pro와 Enterprise · 팀용**: 팀 전체가 같은 위임 규칙으로 일합니다. 규칙을 한 번 승인하면 모든 컴퓨터가 따릅니다.<br>
<sub>지출과 절감액, 좌석을 한 화면에서 보고 Enterprise에서는 예산 게이지와 프롬프트 모니터링이 더해집니다. 팀원마다 캐릭터가 앉은 가상 사무실도 있습니다. <a href="https://github.com/rootstudioyaml/sprag/blob/main/README.ko.md#팀">팀 기능 보기</a> · <a href="mailto:support@sprag.io">support@sprag.io</a></sub>

<a href="https://sprag.io/assets/video/sprag-compare-ko.mp4"><img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/sprag-compare-ko.gif" width="760" alt="두 터미널에 같은 요청 12건을 넣습니다. sprag 를 적용한 쪽은 조회와 테스트 실행을 저렴한 모델에 넘기고 문서를 Markdown 으로 바꿔 넣어, 하루를 $6.68 대신 $1.83 로 마칩니다."></a>

같은 요청 12건, 두 터미널: sprag 적용 시 **$6.68 → $1.83 (72.6% 절감)**<br>
<sub>예시 요청을 공개 단가로 계산했습니다. <a href="https://sprag.io/assets/video/sprag-compare-ko.mp4">전체 영상 (41초)</a></sub>

<img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/sprag-limits-ko.png" width="760" alt="5시간·7일·LiteLLM 한도가 찰수록 더 많이 위임합니다. 70%까지는 평소대로, 70%부터는 판단이 애매하면, 90%부터는 여러 단계 작업도 위임하고, 설계·보안·배포는 한도와 상관없이 메인 모델이 처리합니다.">

<img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/sprag-savings-ko.png" width="760" alt="절감액 계산 기준입니다. 위임한 일을 메인 모델이 직접 했다면 냈을 비용에서 실제로 쓴 비용을 뺀 값이며, 계산식과 실측 금액을 나란히 보여 줍니다. 최근 14일(2026-10-17 ~ 2026-10-31, 개발 PC 1대, 위임 83건) 절감액 합계는 $216.38이고 손해로 계산된 위임은 0건입니다.">

</div>

---

**Sprag는 일마다 그 일을 틀리지 않는 가장 싼 모델과 effort로 보냅니다.** Claude Code와 Codex는 프롬프트마다 모델을 바꿀 수 없어서 통하는 방법 하나를 씁니다. 메인 세션의 규칙이 모델과 effort를 고정한 서브에이전트에 일을 넘깁니다. 조회와 상태 확인, 빌드와 테스트 실행은 Haiku로 내려갑니다. 싼 실행이 티 없이 놓치는 일은 반대로 올라갑니다. 여러 파일을 뒤지는 조회는 Sonnet high로, 열린 웹 조사는 xhigh로 보냅니다. 재생 실험에서 기본값 medium이 두 경우를 모두 놓쳤기 때문입니다. 규칙은 사용자의 세션 기록에서 나오고 하나씩 승인을 받습니다. 위임한 실행마다 가격 차액은 원장에 남습니다. `npm i -g sprag-cli` 하나로 설정이 끝나고 프로젝트마다 따로 설정할 것은 없습니다.

모든 규칙은 직접 열어 볼 수 있는 재생 사례로 확인합니다. [sprag.io/proof](https://sprag.io/proof/)는 실제 위임을 여러 모델과 effort 설정으로 다시 돌려 블라인드로 채점하고 새 사례를 분석할 때마다 늘어납니다. 같은 표가 npm 패키지에도 실려 있어서 `sprag proof`로 볼 수 있습니다.

두 가지가 함께 따라옵니다. 문서는 가벼운 Markdown으로 바뀌어 컨텍스트에 들어가고(54만 토큰짜리 발표 자료가 2.3만 토큰이 됩니다), 상태줄은 세션마다 쓴 금액과 아낀 금액을 보여 주다가 캐시·컨텍스트·사용량 한도에 문제가 생기면 경고 칩을 맨 앞에 띄웁니다.

이름은 스프래그 클러치에서 왔습니다. 앞으로 도는 힘은 통과시키고 역회전하는 순간 잠기는 부품입니다. 기록에서 반복되는 실패는 세션 시작 때 불러오는 규칙이 되어, 에이전트는 그대로 일하고 퇴행만 걸립니다.

세션 분석은 로컬에서 실행하므로 추가 모델 호출이나 API 키가 필요하지 않습니다. Codex의 선택 기능인 예산·단가 조회는 기존 인증 정보로 사용자가 설정한 LiteLLM에 접속합니다. CLI는 Node.js 20 이상과 TOML 파서 하나를 사용합니다.

무료 CLI는 사용자를 알아볼 수 있는 데이터를 보내지 않고 계정도 필요 없습니다. Pro는 팀에 참여한 컴퓨터만 하루 단위 숫자를 올리고, Enterprise는 어드민이 켠 팀에 한해 가림 처리한 프롬프트를 더합니다. 플랜별 전체 항목과 근거 파일은 [Sprag 이 보내는 데이터](docs/DATA.ko.md)에 있습니다.

```bash
npm i -g sprag-cli   # Claude Code용이며, Codex가 설치되어 있으면 Codex도 함께 설정합니다
```

pnpm이나 bun처럼 패키지 관리자가 설치 스크립트를 건너뛰면, 설치한 뒤 `sprag install` 을 한 번 실행하십시오. 예전 패키지 `claude-token-saver` 는 3.55.0 에서 갱신이 멈췄으니 `sprag-cli` 로 옮기십시오.

### Claude Code 플러그인으로 설치하기

Sprag는 Claude Code 플러그인으로도 설치할 수 있습니다. 플러그인에는 CLI를 다루는 명령 세 개가 들어 있습니다. `/sprag:setup` 을 실행하기 전에는 아무것도 설치하지 않으며 이 명령은 바뀌는 항목을 먼저 보여 주고 동의를 받습니다.

```bash
claude plugin marketplace add rootstudioyaml/sprag --sparse .claude-plugin plugins
claude plugin install sprag@sprag
```

그다음 세션에서 `/sprag:setup` 을 실행하십시오. `/sprag:route-scan` 은 더 싼 서브에이전트로 넘길 수 있는 요청을 찾고 `/sprag:savings` 는 위임한 실행이 아낀 금액을 보여 줍니다. `--sparse` 를 붙이면 플러그인 디렉터리만 받고 붙이지 않으면 웹사이트까지 든 저장소 전체를 받습니다. 자세한 내용은 [plugins/sprag](plugins/sprag/README.md)에 있습니다.

## 설치하면 바로 달라지는 것

1. `npm i -g sprag-cli` 를 실행합니다. 훅과 상태줄, 추천 룰이 모든 프로젝트에
   설정되므로 프로젝트마다 따로 설정할 것은 없습니다. 이미 쓰던 상태줄이 있으면
   둘 다 표시할지, 교체할지, 그대로 둘지 설치 중에 묻습니다.
2. 아무 프로젝트에서나 Claude Code를 열고 평소처럼 일합니다.
3. 상태줄을 봅니다. 세션에서 쓴 금액과 아낀 금액이 나오고, 캐시나 컨텍스트,
   사용량 한도에 문제가 생기면 경고 칩이 줄 맨 앞에 나타납니다.

```
🔀 Routing saved $188  |  opus→sonnet ×67 $93.4 · fable→sonnet ×26 $83.7 · opus→haiku ×25 $7.41 · fable→haiku ×6 $3.73
🧠 Cache hit 98.8% · ⏳ Cache expires 59:46 · 📦 Ctx 47% of 1M
```

![statusline 예시. 첫 줄은 라우팅 절감액과 모델별 사용 비중, 둘째 줄은 문서 변환 절감액, 셋째 줄은 진단 칩입니다](https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/statusline.png)

Sprag는 사용자가 고른 모델을 바꾸지 않습니다. 분석은 로컬 세션 기록만 읽으며,
추가 모델 호출이나 API 키가 필요하지 않습니다. `sprag uninstall` 은 설치 때
추가한 것을 모두 지우고, 함께 표시하던 기존 상태줄을 되돌려 놓습니다.

Codex를 쓴다면 아래 [Codex](#codex) 절을 보십시오.

## Sprag Bar: macOS 메뉴 막대에서 모든 세션 보기

Mac에서는 메뉴 막대에 동물 한 마리가 함께 뜹니다. 할 일이 없으면 엎드려 쉬고 부하가 가벼우면 걷고 기기가 바쁠수록 빨리 달립니다. 옆에는 기기 전체 CPU 사용률이 나옵니다. 누르면 실행 중인 Claude Code와 Codex 세션이 모두 보입니다. 세션마다 모델과 effort, 지금 하는 일, 컨텍스트 사용량, 비용, CPU와 메모리가 나오고 계정별 5시간 한도와 주간 한도도 함께 나옵니다.

<img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/sprag-bar-panel.png" width="400" alt="Sprag Bar 패널. 세션 5개 가운데 2개는 작업 중이고 1개는 확인을 기다리고 2개는 입력을 기다립니다. 줄마다 Claude인지 Codex인지, 맡은 일, 모델과 effort, 그 상태로 지난 시간, CPU, 메모리, 컨텍스트, 비용이 나옵니다. 세션 목록 아래에는 위임으로 아낀 금액이 모델 전환별로 적혀 있습니다.">

대시보드 창은 세션을 프로젝트별로 묶고 각 세션이 지금 돌리는 도구 호출과 일을 넘긴 서브에이전트를 보여 줍니다. 타일마다 그 세션이 위임한 작업 수가 적히고 위쪽 띠에서 위임으로 아낀 금액을 볼 수 있습니다. 타일의 이동 단추를 누르면 그 세션이 열린 Terminal.app이나 iTerm2 탭이 앞으로 나옵니다. 창 크기는 세 가지(⌘1, ⌘2, ⌘3)이고 끝난 세션이 남긴 프로세스는 목록에서 골라 끌 수 있습니다.

<img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/sprag-bar-dashboard.png" width="760" alt="중간 크기의 Sprag Bar 대시보드. 프로젝트별로 묶인 세션 타일마다 상태, 모델, 컨텍스트, CPU, 메모리, GPU, 비용, 위임한 작업 수와 지금 하는 단계(테스트를 돌리는 서브에이전트와 그 모델, make migrate-copy 등)가 나옵니다. 위쪽 띠의 오른쪽 끝에는 위임으로 아낀 금액이 있습니다.">

앱은 실행 파일로 배포하지 않습니다. 세션이 시작될 때 Sprag가 사용자의 Mac에서 Swift 소스를 컴파일하고 릴리스가 그 소스를 바꿨을 때만 다시 컴파일하므로 Xcode 명령줄 도구가 있어야 합니다. `sprag bar off` 로 끄고 `sprag bar on` 으로 다시 켭니다. 앱이 뜨지 않으면 `sprag bar status` 가 이유를 알려 줍니다. 팀에 들어 있으면 메뉴 막대 동물은 이번 달 [Sprag Town](#팀) 등급을 따릅니다.

## 작동 방식

<picture>
  <source srcset="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/how-it-works.svg" type="image/svg+xml">
  <img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/how-it-works.png" alt="왼쪽에 들어가는 것은 지난 세션 기록, 방금 시킨 작업, 첨부하려는 문서, 지금 쓰고 있는 한국어 문장, 이번 턴이 소비하는 토큰입니다. 오른쪽에서 나오는 것은 매 세션 시작에 주입되는 래칫 룰, 변환된 문서, 쓰는 도중의 한국어 검사, 프롬프트에 붙는 비용 표시, 그리고 조건에 맞는 작업을 haiku 또는 sonnet 서브에이전트로 보내고 그 결과를 메인 에이전트가 검토하는 흐름입니다.">
</picture>

왼쪽 항목은 모두 세션이 이미 만들어 내고 있는 것입니다. 그것을 읽으려고 어디에도 전송하지 않습니다. 아래쪽 등급 판정이 위임 논리의 전부이며 기준은 세 가지입니다. 답이 어디에 있는지, 틀렸을 때 테스트나 종료 코드로 바로 드러나는지, 그 규칙을 측정했을 때 오류율이 얼마였는지입니다.

Sprag 는 사용자가 지정한 모델을 바꾸지 않습니다. 이미 실행한 기록을 읽어 저렴한 등급에서 한 번도 틀리지 않은 작업 유형을 찾고, 그 유형에만 서브에이전트를 띄웁니다. 돌아온 결과는 메인 에이전트가 검토한 뒤에 완료로 인정되며, 규칙이 맞지 않게 되는 순간 작업은 메인 에이전트로 되돌아옵니다.

## 측정 결과

| 지표 | 결과 | | 근거 |
|---|---|---|---|
| 공개 벤치마크 정확도 | **59.1%** · 단일 최고 모델 57.9% | `▰▰▰▰▰▰▰▰▰▰▰▰` | [벤치마크](https://github.com/rootstudioyaml/sprag/blob/main/docs/BENCHMARK.md) |
| 같은 문항 총비용 | **$268** · gpt-5 $388 · gemini-2.5-pro $734 | `▰▰▰▰▰▱▱▱▱▱▱▱` | [벤치마크](https://github.com/rootstudioyaml/sprag/blob/main/docs/BENCHMARK.md) |
| 같은 문서들의 토큰 | **−95.9%** · 2,011,178 → 82,209 (12건) | `▰▱▱▱▱▱▱▱▱▱▱▱` | [doc2md](https://github.com/rootstudioyaml/sprag/blob/main/docs/DOC2MD.ko.md) |
| 위임 절감액 (원장) | **$188.27** · 위임 124건 | `▰▰▰▰▰▰▰▰▰▰▰▱` | `sprag route-scan savings` |
| 같은 프롬프트를 저가 등급에 | **비용 24%** · 여덟 건 중 한 건이 더 틀림 | `▰▰▰▱▱▱▱▱▱▱▱▱` | [A/B 실측](#같은-프롬프트를-저가-등급에-돌리면) |

앞의 두 줄은 다음 반박에 답하려고 있습니다. 저가 모델에 일을 내려보내면 정확도가 떨어질 것이라는 반박입니다. 공개 데이터에서는 떨어지지 않았습니다. 같은 판정 기준을 라우터로 만들어 11,696건에 적용했더니 정확도가 단일 최고 모델보다 1.2%p 높고 비용은 3분의 1이었습니다. 정확도가 오른 까닭은 간단합니다. 모든 유형에서 1등인 모델은 없기 때문입니다.

LLMRouterBench(Findings of ACL 2026)에서 오프라인으로 측정했습니다. 11,696건이며, 답과 채점 결과와 비용이 데이터셋에 함께 들어 있는 13개 모델을 씁니다. 모델을 호출하지 않았고 비용도 들지 않았습니다. 라우터가 고르고, 숫자는 데이터셋에서 찾아 합쳤습니다. 다시 돌려도 같은 값이 나옵니다.

다만 이렇게 확인한 것은 판정 기준이고, sprag 가 실제로 쓰는 모델 조합은 아닙니다. 데이터셋에 Claude 계열이 없어서 deepseek-v3 와 qwen3-235b, gpt-5 가 각각 저가·중간·상위 등급을 대신했습니다.

뒤의 세 줄은 이 머신에서 실제로 쌓인 기록이라 시간이 지나면 값이 커집니다. 위임 수치는 2026-10-09 에, 문서 변환 수치는 2026-09-18 에 뽑았습니다. 모델 이름은 각 실행이 실제로 쓴 모델입니다.

### 지금 이 머신의 최근 30일

```
🔀 라우팅 절감 누적 $188.27        (최근 7일 $13.31 · 30일 $150.64)

   fable-5 → sonnet-5      24회    $81.19   ▰▰▰▰▰▰▰▰▰▰▰▰
   opus-5  → sonnet-5      54회    $68.85   ▰▰▰▰▰▰▰▰▰▰▱▱
   opus-5  → sonnet-5.5    13회    $24.58   ▰▰▰▰▱▱▱▱▱▱▱▱
   opus-5  → haiku-4.5     25회     $7.41   ▰▱▱▱▱▱▱▱▱▱▱▱
   fable-5 → haiku-4.5      5회     $3.22   ▰▱▱▱▱▱▱▱▱▱▱▱
   fable-5 → sonnet-5.5     2회     $2.51   ▰▱▱▱▱▱▱▱▱▱▱▱
   fable-5 → haiku-5.5      1회      $0.51   ▰▱▱▱▱▱▱▱▱▱▱▱
```

| 함께 측정한 값 | 30일 기준 | |
|---|---|---|
| 문서 변환 | 12건 · 2,011,178 → 82,209 토큰 | `▰▱▱▱▱▱▱▱▱▱▱▱` |
| 캐시 적중률 | 92.2% | `▰▰▰▰▰▰▰▰▰▰▰▱` |
| 그 뒤의 사용량 | 175 세션 · API 호출 14,682회 · 입력 38.1억 토큰 | |

실제 출력입니다. `sprag route-scan savings` 와 `sprag --days 30`, 그리고 doc2md 원장에서 그대로 가져왔습니다. 추정한 값은 없습니다.

위임된 실행은 한 건마다 단가 차액을 기록하므로, `sprag route-scan savings` 가 어떤 금액이든 그 원인이 된 규칙까지 역추적해 보여 줍니다. 집계에서 무엇을 빼는지는 [명령 문서](https://github.com/rootstudioyaml/sprag/blob/main/docs/COMMANDS.ko.md)에 적어 두었습니다.

<!-- sprag:evidence:start -->
### 재생으로 검증한 위임

[검증 Lab](https://sprag.io/proof/)에서 실제 작업 68건을 다시 돌렸을 때 Sprag는 34건을 위임했습니다. 위임한 34건의 비용은 Opus가 직접 했을 때보다 56% 적었습니다. 31건은 돌아온 답을 그대로 썼고 3건은 불완전했으며 틀린 답은 0건이었습니다. 68건 전체로는 22% 적게 들었습니다.

위임 사례 10건을 라운드 3개에 걸쳐 실행 71회로 다시 돌렸고 가장 최근 재생은 2026-11-07입니다.

| 사례 | 추천 설정 | 판정 | Opus 대비 비용 |
| --- | --- | --- | --- |
| 모델 이름 해석 검토 | Sonnet · high | 그대로 전달 | 59.3% 저렴 |
| 프리셋 구조 파악 | Sonnet · high | 그대로 전달 | 60.9% 저렴 |
| 가격표 갱신 구현 | Sonnet · high | 부분 | 66.2% 저렴 |
| 업로드 주기 찾기 | Haiku · low | 부분 | 98.2% 저렴 |
| 전체 테스트 실행 보고 | Haiku · low | 그대로 전달 | 97.9% 저렴 |
| 코드에서 함수 위치 찾기 | Sonnet · high | 그대로 전달 | 67.9% 저렴 |
| 데모 화면에 타운이 보이는지 확인 | Haiku · low | 그대로 전달 | 98.0% 저렴 |
| GeekNews 글쓰기 규칙 확인 | Haiku · low | 그대로 전달 | 97.8% 저렴 |

모든 실행 기록은 [sprag.io/proof](https://sprag.io/proof/)에서, 전체 표는 [evals/SUMMARY.md](https://github.com/rootstudioyaml/sprag/blob/main/evals/SUMMARY.md)에서 볼 수 있습니다.
<!-- sprag:evidence:end -->

## 티어 기준의 근거가 된 연구

티어 기준은 감으로 정한 값이 아닙니다. 기준마다 공개된 라우팅 연구를 근거로 삼았고, 룰 문구에 나오는 수치(지식 회상 28% 대 54%, 도구 체인 작업의 +63%p 격차)는 아래 데이터셋으로 sprag가 직접 오프라인 실측한 값입니다.

| 기준 | 논문이 밝힌 내용 | 논문 |
|---|---|---|
| 보수적으로 내려보낸다 | 학습형 라우터는 예산이 커질수록 더 싼 모델로 충분한 경우에도 가장 비싼 모델을 고르는 쪽으로 수렴합니다. | Lai & Ye, [When Routing Collapses: On the Degenerate Convergence of LLM Routers](https://arxiv.org/abs/2602.03478) (2026) |
| 난이도는 결과로 판정한다 | 기존 라우터는 모두 오라클에 못 미치며, 주된 원인은 작은 모델로 충분한 경우를 알아보지 못하는 데 있습니다. 문항 난이도는 42개 모델 중 실제로 맞힌 모델 수로 정의합니다. | Lu et al., [RouterArena: An Open Platform for Comprehensive Comparison of LLM Routers](https://arxiv.org/abs/2510.00202) (2025) |
| 임계값은 내 로그에서 정한다 | 예측한 승률을 비용 임계값과 비교해 라우팅하고, 결과는 강한 모델로 보낸 호출 비율로 읽습니다. sprag는 스캔할 때마다 최근 14일 분포에서 이 임계값을 다시 계산합니다. | Ong et al., [RouteLLM: Learning to Route LLMs with Preference Data](https://arxiv.org/abs/2406.18665) (2024) |
| 실패하면 위로 올린다 | 캐스케이드는 싼 모델부터 시도하고, 답을 검사한 결과로 상위 모델로 올릴지 정합니다. GPT-4와 같은 성능을 최대 98% 낮은 비용으로 냈습니다. | Chen, Zaharia & Zou, [FrugalGPT](https://arxiv.org/abs/2305.05176) (2023) |
| 답이 어디에 있나 | 짧은 사실 회상 능력만 따로 측정합니다. 지식 회상 28% 대 54% 격차는 이 계열의 데이터셋에서 나왔습니다. | Wei et al., [Measuring short-form factuality in large language models (SimpleQA)](https://arxiv.org/abs/2411.04368) (2024) |
| 도구 오케스트레이션은 내리지 않는다 | 에이전트가 공유 환경에서 사용자와 함께 도구 호출을 조율해야 하는 벤치마크입니다. +63%p 격차를 여기서 측정했습니다. | Barres et al., [τ²-Bench](https://arxiv.org/abs/2506.07982) (2025) |
| 공개 벤치마크 실측 | 40만 문항, 21개 데이터셋, 33개 모델 규모이며, 상용 제품을 포함한 여러 라우터가 단순한 기준선을 안정적으로 넘지 못했습니다. | Li et al., [LLMRouterBench](https://arxiv.org/abs/2601.07206) (Findings of ACL 2026) |
| 라우팅과 캐스케이드 | 라우팅 결정을 언제 내리는지, 무엇을 읽는지, 어떻게 계산하는지로 기존 방식을 분류합니다. | Moslem & Kelleher, [Dynamic Model Routing and Cascading for Efficient LLM Inference: A Survey](https://arxiv.org/abs/2603.04445) (2026) |

논문 근거가 없는 기준도 두 개 있습니다. 같은 파일을 읽는 작업을 한 에이전트에 묶는 기준과, 설계와 코드 작성을 나누는 기준은 sprag의 비용 집계에서 나왔습니다. 서브에이전트에서는 생성보다 컨텍스트 적재 비용이 더 크기 때문입니다. 자세한 근거는 [티어 기준 문서](https://github.com/rootstudioyaml/sprag/blob/main/docs/TIER_CRITERIA.md)에 있습니다.

## 설치 한 번에 전부 들어 있고, 첫날부터 동작합니다

| | 하는 일 | 더 보기 |
|---|---|---|
| ⚙️ **래칫 규칙** | 되풀이된 실패가 한 줄짜리 규칙이 되어 매 세션에 올라옵니다. 후보는 기록에서 자동으로 찾아 줍니다. | [Harness](https://github.com/rootstudioyaml/sprag/blob/main/docs/HARNESS.ko.md) |
| 🔀 **모델 피팅** | 기록에서 뽑은 위임 규칙에 측정한 오류율과 절감액을 붙여 `ratchet-model.md`에 적습니다. | [route-scan](https://github.com/rootstudioyaml/sprag/blob/main/docs/ROUTE_SCAN.ko.md) |
| 🅷 **하네스 점수** | 다섯 가지 운영 원칙을 실시간으로 점검합니다. 검증 단계를 건너뛰면 `🅷 4/5`가 먼저 알려 줍니다. | [Harness](https://github.com/rootstudioyaml/sprag/blob/main/docs/HARNESS.ko.md) |
| 📊 **토큰 텔레메트리** | 캐시 적중률과 TTL, 컨텍스트 크기, 출력 급증, 두 가지 사용량 한도를 매 턴 표시합니다. | [statusline](https://github.com/rootstudioyaml/sprag/blob/main/docs/STATUSLINE.ko.md) |
| 📄 **doc2md** | pptx와 xlsx, pdf, docx, fig를 필요할 때 Markdown 으로 바꿔 읽습니다. | [doc2md](https://github.com/rootstudioyaml/sprag/blob/main/docs/DOC2MD.ko.md) |
| 🇰🇷 **문체 게이트** | 쓰는 시점에 hook으로 검사합니다. 연결어미 뒤 쉼표와 가운뎃점 나열, 번역투를 살피고 규칙마다 논문이나 실측 근거가 있습니다. | [문체 지침](https://github.com/rootstudioyaml/sprag/blob/main/docs/KOREAN-STYLE.ko.md) |

두 절감액은 한 숫자로 합치지 않습니다. 재는 대상이 다르기 때문입니다. 라우팅 원장은 위임된 실행의 단가 차액을 적고, 변환 원장은 문서가 쓰지 않게 된 토큰을 적습니다.

하네스와 래칫 규칙이 줄여 준 몫은 두 원장 어디에도 잡히지 않습니다. 그 절감은 한 번을 더 싸게 만드는 방식이 아니라 왕복 횟수를 줄이는 방식으로 나타납니다.

## statusline 한 줄로 보는 상태

```
🔀 라우팅 절감 $188  |  opus→sonnet 67회 $93.4 · fable→sonnet 26회 $83.7 · opus→haiku 25회 $7.41 · fable→haiku 6회 $3.73
🚨 5H ▰▰▰▰▰▰▰▰▰▰▰▱ 94% 🔄 12:36 · 🤖 Opus 5.5 · 🧠 Cache hit 98.8% · ⏳ Cache expires 59:46 · 📅 weekly ▰▰▰▰▰▱▱▱▱▱▱▱ 38% · 💵 Sep $42 · 📦 Ctx 47% of 1M
```

문제가 생기면 경고 칩이 줄 맨 앞으로 옵니다. `🚨 5H/7D NN%`, `⚠ Ctx 500k+`, `⚠ Cache miss`, `⚠ Input spike`, `⚠ Output heavy`, `⚠ Call surge`, `⚠ Rebuild churn`, `⚠ 5m TTL` 여덟 가지입니다. 칩 문구를 Claude 에게 그대로 붙여 넣으면 Skill 이 원인 코드와 조치 순서를 꺼내 줍니다. 세그먼트마다 무엇을 뜻하는지는 [statusline 문서](https://github.com/rootstudioyaml/sprag/blob/main/docs/STATUSLINE.ko.md)에 정리했습니다.

JetBrains IDE 내장 터미널에서는 이모지 대신 한 칸 글리프로 표시합니다(`◉ Cache hit 98.8% · ◧ Ctx 47% of 1M`). IDE 기본 폰트에 이모지 글리프가 없어서, 이모지를 그대로 두면 `Cache expires 4:545` 처럼 이전 프레임 문자가 화면에 남습니다. 모드 종류와 `sprag mode narrow` · `mode icon-force` 사용법은 [statusline 문서의 라벨 모드](https://github.com/rootstudioyaml/sprag/blob/main/docs/STATUSLINE.ko.md#라벨-모드)에 있습니다.

Agent SDK로 Claude Code를 실행하는 호스트(T3 Code 등)는 `statusLine` 명령을 실행하지 않아서 이 줄이 보이지 않습니다. 그 호스트의 내장 터미널에서 `sprag panel` 을 실행하면 해당 프로젝트의 가장 최근 세션을 따라가는 실시간 사본이 뜹니다(`--once` 는 한 프레임만 출력합니다). Orca는 Claude Code를 실제 터미널에서 실행하므로 기본 statusline이 그대로 보이고 패널이 필요하지 않습니다. Orca가 자기 statusLine을 먼저 넣어 두었다면 `sprag install` 이 그 명령을 sprag 아래에서 계속 실행해 Orca의 사용량 표시도 유지합니다.

## 같은 프롬프트를 저가 등급에 돌리면

벤치마크는 공개 데이터를 씁니다. 이 절은 같은 질문을 제 작업에 던진 결과입니다. 이 저장소의 실제 세션에서 질문 여덟 개를 골라 두 등급에 보내고, 실행 전에 적어 둔 정답과 맞춰 봤습니다(2026-09-17, 원자료 `video/out/measure2.json`).

| | 상위 등급 (opus-5) | 저가 등급 (haiku-4.5) |
|---|---:|---:|
| 여덟 건 총비용 | $2.5652 | **$0.6132** (23.9%) |
| 정답 판정 | 7 / 8 | 6 / 8 |
| 답이 같았던 건수 | | 6 / 8 |

눈여겨볼 문항은 두 등급이 함께 틀린 첫 번째입니다. `process.env` 를 참조하는 파일을 물으면서 하위 디렉터리를 포함할지 적지 않았고, 두 등급이 서로 다르게 해석했습니다. 그 조건 하나를 넣어 다시 물으니 두 답이 똑같아졌습니다. 모델이 약해서 틀린 것이 아니라 질문이 모호했습니다.

남은 한 건은 저가 등급이 파일 목록에서 몇 개를 빠뜨린 경우입니다. 틀린 목록은 틀렸다는 사실이 바로 보입니다. 두 번째 기준이 하는 일이 이것입니다.

정리하면 저가 등급은 공짜가 아닙니다. 이 표본에서는 조회 작업 여덟 건 가운데 한 건을 더 틀리는 대신 비용을 4분의 1로 줄였습니다. 그래서 규칙은 틀렸을 때 바로 드러나는 작업만 내려보내고, 설계와 원인 진단은 상위 등급에 남깁니다.

## 이 방식이 여기서 만들어 낸 것

| 측정 항목 | 값 | 표본 | 기간 |
|---|---|---|---|
| 문서 변환 | 2,011,178 → 82,209 토큰 | 12건 (xlsx·pptx·pdf) | 2026-09-18 까지 누적 |
| 위임 실행 | $188.27 절감 · 건당 $1.52 | 124건 | 2026-10-09 까지 누적 |
| 래칫 규칙 누적 | 37건 (글로벌 30 · 프로젝트 7) | 저장소 4곳 | 2026-05-08 ~ 09-16 |

래칫 규칙과 위임 규칙은 늘어나는 방식이 다릅니다. 래칫 규칙은 사람이 저지른 실수에서 나오므로 계속 늘어납니다. 위임 규칙은 멈춥니다. 기준이 알아보는 작업 유형이 정해져 있어서, 유형마다 규칙이 하나 생기면 더 승격할 것이 없습니다.

## Codex

Codex에는 기본 훅과 `AGENTS.md` 하네스, 범위별 래칫 규칙, 한국어 검사, 문서 변환, 토큰 보고서, 세션에 연결된 동반 패널이 들어갑니다. Codex가 설치되어 있으면 `npm i -g sprag-cli` 하나로 Codex도 설정하고, 추천 룰을 묻지 않고 전역으로 등록합니다(단계마다 확인하려면 `sprag install --manual`). Claude Code를 건드리지 않고 Codex만 쓰려면 `npm i -g sprag-cli --ignore-scripts` 를 실행한 뒤 `sprag install --agent codex` 를 실행하십시오.

명령의 기본 대상은 Claude Code이며, `--agent codex`를 붙이면 Codex를 고릅니다. 예를 들면 `sprag --agent codex --days 7` 이나 `sprag panel --agent codex` 입니다. 설치 후에는 Codex의 `/hooks`에서 새 훅을 검토하고 신뢰해야 하며, Codex가 요구하는 절차입니다. 이 README의 금액 수치는 Claude Code 세션 기록에서 나온 값이고 Codex 벤치마크가 아닙니다.

전체 명령 목록과 Claude Code·Codex 비교, 집계 한계, 제거 방법은 [Codex 지원 범위와 제한](https://sprag.io/docs/ko/codex/)([원문](https://github.com/rootstudioyaml/sprag/blob/main/docs/CODEX.ko.md))에 있습니다. `sprag capabilities --agent codex`로 기능별 지원 여부를 확인할 수도 있습니다.

## 프리셋

`presets/` 에 들어 있는 래칫 프리셋, 모델 라우팅 프리셋, 위임 에이전트는 Sprag 콘솔에서도 게시합니다. CLI는 하루에 한 번 Sprag 서버에 새 버전이 있는지 묻고, 서명이 CLI에 들어 있는 키로 확인될 때만 그 버전을 적용합니다. 이 요청은 읽기 전용이고, 사용자를 알아볼 만한 정보는 담지 않습니다. 오프라인이거나 막혀 있거나 서명이 맞지 않으면 패키지에 동봉된 사본을 계속 씁니다. 새 버전은 다음 세션을 시작할 때 적용되고, `sprag seed` 로 이미 수락한 프리셋은 고쳐진 문구를 알아서 받습니다. 새로 생긴 프리셋은 지금처럼 하나씩 제안합니다.

`sprag presets status` 는 어느 사본을 왜 쓰는지 보여 주고, `sprag presets sync` 는 바로 확인하고, `sprag presets show` 는 지금 적용 중인 프리셋을 출력합니다. 받아 오기를 끄려면 `SPRAG_NO_PRESET_SYNC=1` 을 설정하십시오. 이 요청은 [설치 안내](https://github.com/rootstudioyaml/sprag/blob/main/docs/INSTALL.ko.md)의 네트워크 표에 있습니다.

## 자주 쓰는 명령

| 명령 | 하는 일 |
|---|---|
| `sprag` | 최근 30일 진단 리포트 |
| `sprag handoff` | 한도에 막히기 전에 작업 상태를 백업 |
| `sprag route-scan` | 내 기록에서 위임 후보 찾기 (LLM 호출 0회) |
| `sprag route-scan savings` | 라우팅 절감 원장 조회 |
| `sprag routing on\|off` | 모델 위임(룰과 힌트와 후보 안내) 켜기와 끄기 |
| `sprag routing relax [off]` | 가장 바쁜 사용량 창이 초기화될 때까지 위임 범위를 넓히거나(그 뒤에는 자동으로 돌아옵니다) 일찍 끝냅니다. `sprag routing status`에 `relax: off` 또는 `relax: until HH:MM`이 나옵니다 |
| `sprag routing impl on\|off` | 여러 파일 구현을 위임하라는 상기를 켜고 끕니다 |
| `sprag secrets [fix]` | Claude Code 설정 파일의 승인 목록에서 비밀 값이 든 항목을 찾아 보여 주고(값은 출력하지 않습니다), `fix` 로 원본을 백업한 뒤 지웁니다. `sprag secrets off` 는 세션 시작 알림을 끕니다 |
| `sprag harness check` | 🅷 하네스 점수 확인 |
| `sprag doc2md <파일>` | 문서 한 건을 Markdown 으로 변환 |

전체 명령과 옵션, 출력 언어 설정은 [명령 문서](https://github.com/rootstudioyaml/sprag/blob/main/docs/COMMANDS.ko.md)에 있습니다.

## 더 깊은 내용

| 문서 | 다루는 내용 |
|---|---|
| [Codex](https://sprag.io/docs/ko/codex/) | 설치, 패널, 기본 훅, 자동 후보, 프리셋, 집계 한계 |
| [설치와 기본 설정](https://github.com/rootstudioyaml/sprag/blob/main/docs/INSTALL.ko.md) | 설치 직후 켜지는 기능, 직접 켜야 하는 기능, 끄는 방법 |
| [Sprag 이 보내는 데이터](https://sprag.io/docs/ko/data/) | 오픈소스, Pro, Enterprise 플랜별로 밖으로 나가는 항목, 볼 수 있는 사람, 끄는 방법 |
| [조직에 Sprag 도입하기](https://sprag.io/docs/ko/enterprise/) | 라이선스, 공급망과 SBOM, 거버넌스, 성숙도, 보안, 폐쇄망, 데이터 항목의 답과 근거 문서 |
| [statusline](https://github.com/rootstudioyaml/sprag/blob/main/docs/STATUSLINE.ko.md) | 세그먼트 의미, 경고 칩, 토큰 급증 원인 코드, 업데이트 안내 |
| [명령](https://github.com/rootstudioyaml/sprag/blob/main/docs/COMMANDS.ko.md) | 전체 서브커맨드와 CLI 옵션 |
| [Harness](https://github.com/rootstudioyaml/sprag/blob/main/docs/HARNESS.ko.md) | 5원칙, 래칫 승격, compact-window 고정, seed 프리셋 |
| [route-scan](https://github.com/rootstudioyaml/sprag/blob/main/docs/ROUTE_SCAN.ko.md) | 티어 판정, 룰 파일 구조, 스캔 시점, 서브에이전트 설정 |
| [티어 판별 기준](https://github.com/rootstudioyaml/sprag/blob/main/docs/TIER_CRITERIA.md) | T0·T1·T2 를 가르는 근거와 연구 출처 |
| [벤치마크](https://github.com/rootstudioyaml/sprag/blob/main/docs/BENCHMARK.md) | LLMRouterBench 11,696문항 재현 결과 |
| [doc2md](https://github.com/rootstudioyaml/sprag/blob/main/docs/DOC2MD.ko.md) | 변환 대상 포맷, 절감 근거, 문서 수정 절차, DRM 문서 |
| [한국어 문체 지침](https://github.com/rootstudioyaml/sprag/blob/main/docs/KOREAN-STYLE.ko.md) | 설계 개념, 쓰기 시점 검사, 적용 전후 비교, 참고 문헌 |
| [라우터가 아닌 이유](https://github.com/rootstudioyaml/sprag/blob/main/docs/NOT-A-ROUTER.ko.md) | 실시간 라우팅이 캐시를 깨서 비용을 키우는 구조 |
| [게이트웨이와 환경](https://github.com/rootstudioyaml/sprag/blob/main/docs/GATEWAYS.ko.md) | Bedrock·Vertex·LiteLLM, 가격표, FAQ, 동작 원리 |
| [클로드 코드 토큰 줄이는 법](https://sprag.io/docs/ko/reduce-claude-code-tokens/) | 압축·초기화 타이밍, 서브에이전트 탐색, 문서 변환, 캐시 TTL |
| [클로드 코드 사용 한도](https://sprag.io/docs/ko/claude-code-usage-limits/) | 5시간·7일 윈도우, 함께 지켜보는 법, 턴당 비용 줄이기 |
| [코덱스 토큰 사용량](https://sprag.io/docs/ko/codex-token-usage/) | 세션 범위 나누기, 네이티브 서브에이전트 위임, 코덱스 문서 변환 |
| [도구 비교](https://sprag.io/docs/ko/compare/) | ccusage·claude-usage·CCometixLine 같은 스테이터스라인 도구와 Sprag의 차이 |

## 릴리스 노트

최근 릴리스는 다음과 같습니다.

- **v3.67.0**: 도구를 제한한 위임 전용 서브에이전트를 설치해 게이트웨이 뒤에서도 서브에이전트 요청이 가벼워지고(LiteLLM 프록시에서 첫 요청이 46,618 토큰에서 약 20,000 토큰으로 줄었습니다), Claude 앱의 Cowork 탭에도 ratchet 룰이 적용되며, 설계와 구현을 나누는 룰을 추천 프리셋으로 제공합니다.
- **v3.66.0**: Claude 데스크톱 앱에도 sprag 상태 줄이 나오고, 암호가 걸린 문서와 DRM 문서는 읽지 않고 읽을 수 없다고 알리며, 서브에이전트가 실제로 실행된 모델을 기준으로 모델 프로필을 학습합니다.
- **v3.65.0**: 라우팅 절감액 옆에 그 위임에 든 비용이 함께 나오고(`Routing saved $15.1 · spent $9.78 since 10/9`), 이번 세션의 서브에이전트 칩에도 쓴 비용이 붙습니다.

모든 릴리스는 [GitHub Releases](https://github.com/rootstudioyaml/sprag/releases)에 올라와 있고, 전체 내역은 [CHANGELOG.md](https://github.com/rootstudioyaml/sprag/blob/main/CHANGELOG.md)에 있습니다.

## 피드백

버그 제보와 기능 제안은 GitHub 이슈로 받습니다: https://github.com/rootstudioyaml/sprag/issues

브라우저나 GitHub 로그인이 어려운 환경(사내망, 세션 도중)이라면 터미널에서 바로 제출할 수 있고, Claude에게 대신 제출해 달라고 요청해도 됩니다.

```bash
sprag feedback "Bedrock에서 5m TTL 칩이 사라지지 않아요"
```

`gh` CLI가 인증되어 있으면 GitHub 이슈로 바로 등록하고, 없으면 로그인이 필요 없는 익명 경로로 제출합니다(github.com이 막힌 사내망에서도 동작합니다). `gh` 경로를 건너뛰려면 `--anonymous`를 붙입니다. 도구 버전과 OS 정보는 자동으로 첨부됩니다.

버그를 제보하실 때는 도구 버전(`sprag --version`)과 OS 를 함께 적어 주십시오. statusline 이나 경고 관련 문제라면 statusline 출력이나 `sprag last` 결과를 덧붙여 주시면 원인을 빨리 찾을 수 있습니다.

## 팀

CLI는 무료이고 컴퓨터 한 대에서 혼자 동작합니다. 조직에는 **Sprag Pro** 와 **Sprag Enterprise** 가 같은 로컬 세션 로그로 만든 공용 대시보드를 더해 줍니다. 도입은 [support@sprag.io](mailto:support@sprag.io)로 문의해 주세요.

### Pro: 팀 대시보드

<a href="https://sprag.io/assets/video/plan-pro-ko.mp4"><img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/plan-pro-ko.gif" width="640" alt="팀원마다 동물 캐릭터로 앉아 있는 가상 사무실, 지출과 절감액, 좌석, 30일 차트가 있는 조직 대시보드, 한 번 승인하면 모든 컴퓨터에 적용되는 팀 규칙을 차례로 보여 줍니다."></a>

- 조직 대시보드와 30일 추이 차트
- Sprag Town: 이번 달 지출과 위임 순위에 따라 사람마다 동물 30종 가운데 하나로 앉아 있는 가상 사무실
- 멤버 누구나 `sprag team town` 이 여는 12시간짜리 링크로 타운을 봅니다. 다른 사람은 이름과 동물과 팀만 보이고 수치는 보이지 않습니다.
- 사용량과 위임 비율이 쌓이면 책상 소품과 머리 소품, 반려동물이 열립니다. 내 동물은 Sprag Bar 메뉴 막대에서도 달립니다.
- 컴퓨터별 상태가 보이는 좌석 명단
- 세션 시작 때 적용되는 팀 승인 규칙
- `sprag team join` 으로 조직 배포
- 오너와 어드민 역할, 활동 기록

### Enterprise: 프롬프트 모니터링

<a href="https://sprag.io/assets/video/plan-ent-ko.mp4"><img src="https://raw.githubusercontent.com/rootstudioyaml/sprag/main/docs/plan-ent-ko.gif" width="640" alt="사용자별 프롬프트 사용량과 30일 추이, 한 사람의 프롬프트 검색, 팀별로 프롬프트 수집을 켜는 설정을 보여 줍니다."></a>

Pro 의 기능에 더해 다음을 제공합니다.

- 팀별 프롬프트 수집, 비밀 값은 가림
- 정책을 켜기 전 기록은 수집하지 않음
- 사용자별 프롬프트 사용량과 30일 추이
- 사용자별 프롬프트 목록과 검색
- 모든 멤버에게 보이는 수집 정책

프롬프트 수집은 조직 오너나 어드민이 켜기 전까지 꺼져 있습니다.

<sub>두 영상 모두 데모 대시보드에서 예시 데이터로 녹화했습니다. 전체 영상: <a href="https://sprag.io/assets/video/plan-pro-ko.mp4">Pro (30초)</a> · <a href="https://sprag.io/assets/video/plan-ent-ko.mp4">Enterprise (30초)</a></sub>

### 컴퓨터가 보내는 것

Sprag 은 켜지 않으면 로컬에서만 동작합니다. `sprag team join <토큰>` 을 실행하거나(조직 전체는 `SPRAG_TEAM_TOKEN`) 하면 컴퓨터마다 하루에 한 행씩 올라갑니다. 내용은 지출, 절감액, 위임 실행 횟수, 모델 계열 비중입니다. 대화 기록, 파일 경로, 프로젝트 이름, sprag 자체의 오류 메시지는 보내지 않습니다. 프롬프트도 Enterprise 조직이 수집 정책을 켜지 않는 한 보내지 않으며, `sprag team status --show-payload` 로 올라갈 내용을 그대로 볼 수 있습니다. 그 대신 팀 소유자는 대시보드에서 구성원별 합계를 보고, 모든 구성원에게 자동으로 적용될 래칫 룰을 승인할 수 있습니다.

`SPRAG_NO_TEAM_SYNC=1` 은 팀 관련 통신을 모두 끄고, `sprag team leave` 는 참여를 해제합니다.

- [팀 기능 안내](docs/TEAM.ko.md)
- [플랜별 전송 데이터 안내](docs/DATA.ko.md)
- 오너와 어드민용 팀 콘솔: https://sprag.io/team/
- 플랜 안내: https://sprag.io/license/

## 라이선스

Apache License 2.0 입니다. 원문은 [LICENSE](https://github.com/rootstudioyaml/sprag/blob/main/LICENSE) 에 있고, 그 라이선스가 요구하는 출처 표기는 [NOTICE](https://github.com/rootstudioyaml/sprag/blob/main/NOTICE) 에 정리했습니다.

v3.47.0 까지는 MIT 로 배포했습니다. 그 조건으로 받은 사본은 계속 MIT 를 따르고, Apache-2.0 은 그 이후 릴리스부터 적용됩니다.

**제품이나 유료 서비스에 붙여 쓰시는 경우.** 라이선스가 이미 허용하므로 허락을 받으실 일은 아닙니다. 다만 알려 주시면 좋겠습니다. 규모가 커질 때 불편해지는 지점은 우회하시는 것보다 저희가 고치는 편이 낫기 때문입니다. 팀 단위로 래칫 규칙을 공유하는 경우, 게이트웨이가 모델 ID 를 불투명한 프로파일로 기록하는 환경, 좌석별 예산 집계가 그런 지점입니다. [이슈](https://github.com/rootstudioyaml/sprag/issues)를 열거나 아래 채널로 연락해 주십시오.

---

## 만든 곳

[![DeepPulse YouTube](https://img.shields.io/badge/YouTube-@DeepPulseKR-FF0000?logo=youtube&logoColor=white)](https://www.youtube.com/@DeepPulseKR)
[![DeepPulseEN YouTube](https://img.shields.io/badge/YouTube-@DeepPulseEN-FF0000?logo=youtube&logoColor=white)](https://www.youtube.com/@DeepPulseEN)
[![Homepage](https://img.shields.io/badge/Homepage-sprag.io-2ea44f)](https://sprag.io)

AI 개발 도구를 다루는 채널 **DeepPulse**에서 만들고 씁니다. 이 도구의 배경과 사용법은 [출시 영상(60초)](https://www.youtube.com/shorts/RaD8qMsPTnA)에서 볼 수 있습니다.
