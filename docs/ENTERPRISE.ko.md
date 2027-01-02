# 조직에 Sprag 도입하기

[← README](../README.ko.md) · [English](./ENTERPRISE.md)

회사에서 Sprag 도입을 검토할 때 묻는 질문에 답합니다. 답마다 근거 파일을 연결했습니다.

## 라이선스

- CLI는 [Apache-2.0](../LICENSE)을 따릅니다.
- v3.47.0까지의 릴리스는 MIT 라이선스로 게시했습니다. 그 조건으로 받은 사본에는 MIT가 계속 적용됩니다([NOTICE](../NOTICE)).
- 이름과 로고는 별도의 [상표 정책](../TRADEMARK.md)을 따릅니다. 포크는 자체 이름과 로고와 패키지 이름을 써야 합니다.
- 실행 의존성은 `smol-toml` 하나이며([package.json](../package.json)) 라이선스는 BSD-3-Clause입니다.
- 기여자는 [기여자 라이선스 동의서(CLA)](../CLA.md)에 서명합니다. 저작권은 기여자에게 남고 메인테이너는 이후 버전을 다른 조건으로 배포할 수 있습니다. Apache-2.0으로 이미 게시한 릴리스에는 그 라이선스가 계속 적용됩니다.

## 공급망과 SBOM

- v3.147.0부터 GitHub 릴리스마다 CycloneDX SBOM인 `sbom.cdx.json`을 첨부합니다. 저장소를 받아 `npm run sbom`을 실행하면 직접 만들 수 있습니다.
- npm 전역 설치는 `postinstall`에서 `sprag install`을 실행합니다. `SPRAG_POSTINSTALL=0`이나 `--ignore-scripts`로 건너뜁니다([src/postinstall.js](../src/postinstall.js)).
- 프로젝트 의존성 설치, `npx` 캐시, CI에서는 이 설정 단계를 건너뜁니다([설치 안내](./INSTALL.ko.md)).
- 업데이트 확인은 `npm_config_registry`나 `~/.npmrc`에 적힌 레지스트리로 갑니다. 사내 npm 미러를 쓰면 그 미러가 요청을 받습니다. npmjs로 우회하지 않고 레지스트리 인증 토큰도 보내지 않습니다([네트워크 접근](./INSTALL.ko.md#네트워크-접근)).
- 문서 변환기는 터미널에서 수락하거나 문서에 처음 필요할 때 `markitdown`(pip)과 `openfig-core`(npm)를 내려받습니다. `SPRAG_DOC2MD_NO_AUTOINSTALL=1`은 자동 설치를 막습니다.
- 게시된 프리셋은 CLI에 내장한 키로 서명이 확인될 때만 적용합니다([네트워크 접근](./INSTALL.ko.md#네트워크-접근)).
- 조직에 최소 Sprag 버전이 정해져 있으면 구성원의 CLI는 묻지 않고 백그라운드에서 업그레이드합니다([네트워크 접근](./INSTALL.ko.md#네트워크-접근)).

## 거버넌스

- 메인테이너 `rootstudioyaml` 한 명이 결정합니다. 변경 이력은 공개되어 있습니다.
- [GOVERNANCE.md](../GOVERNANCE.md): 결정 방식
- [CONTRIBUTING.md](../CONTRIBUTING.md): 이슈, 풀 리퀘스트, 테스트, CLA
- [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md): 프로젝트에서 지킬 행동 기준

## 기술 성숙도

- [CI](../.github/workflows/test.yml)는 모든 풀 리퀘스트와 `main` 푸시에서 실행됩니다.

| CI 작업 | 운영체제 | Node.js |
|---|---|---|
| 테스트 전체와 CLI 동작 확인 | Ubuntu, macOS, Windows | 20, 22, 24 |
| 문서 변환 | Ubuntu, macOS, Windows | 22 |
| Claude Code mod 테스트 | Ubuntu | 22 |

- 릴리스 이력은 [CHANGELOG.md](../CHANGELOG.md)와 [GitHub Releases](https://github.com/rootstudioyaml/sprag/releases)에 있습니다.
- 위임 품질은 실제 요청을 다시 돌려 평가합니다. 결과는 [검증 Lab](https://sprag.io/proof/)과 [evals/SUMMARY.md](../evals/SUMMARY.md)에 공개했습니다.
- 사용자 문서는 영어와 한국어로 제공합니다([CONTRIBUTING.md](../CONTRIBUTING.md)).

## 보안

- 취약점은 [SECURITY.md](../SECURITY.md)의 안내대로 GitHub 비공개 신고로 보냅니다. 보안 수정은 최신 마이너 릴리스에만 제공합니다.
- [SECURITY.md](../SECURITY.md)가 취약점으로 보는 것은 공격자가 고른 코드의 실행, Sprag 소유가 아닌 파일 쓰기, 세션 내용이나 자격 증명의 유출, Claude Code 권한 설정의 약화입니다.
- 설치하면 상태줄, 훅, Skill, 룰 파일이 생기고 `~/.claude/CLAUDE.md`에 하네스 블록이 붙습니다. Codex가 있으면 Codex 훅과 `AGENTS.md` 하네스도 등록합니다.
- [설치 항목 표](./INSTALL.ko.md#설치하면-켜지는-기능과-직접-켜야-하는-기능)에 기능별 끄는 방법이 있습니다.
- `sprag uninstall`은 상태줄, 훅, Skill, 전역 하네스 블록을 제거합니다. 직접 쓴 룰과 절감 기록은 남습니다. `--purge`를 붙이면 기록도 지웁니다.
- 프로젝트 `CLAUDE.md`의 하네스 블록은 그 프로젝트에서 `sprag harness uninit`을 실행해야 지워집니다.
- `sprag doctor`는 Claude Code 설치 상태를 읽기만 하며 점검합니다. Codex는 `sprag doctor --agent codex`를 씁니다([명령어 모음](./COMMANDS.ko.md)).

## 폐쇄망과 사내 환경

- 필요한 환경은 macOS, Linux, Windows, WSL의 Node.js 20 이상입니다([설치 안내](./INSTALL.ko.md)).
- Sprag이 측정하는 값은 모두 사용자 컴퓨터의 파일에서 나옵니다. 밖으로 나가는 연결의 전체 목록과 끄는 방법은 [네트워크 접근](./INSTALL.ko.md#네트워크-접근)에 있습니다.
- `SPRAG_NO_UPDATE_CHECK=1`은 업데이트 확인과 프리셋 내려받기를 멈춥니다. 오프라인에서는 패키지에 든 프리셋을 씁니다.
- 사용량은 팀에 참여한 컴퓨터만 올립니다. `SPRAG_NO_TEAM_SYNC=1`은 사용량 업로드를 모두 멈춥니다.
- claude.ai의 Pro와 Max가 아닌 요금제를 게이트웨이와 API 키 없이 쓰면 예산 게이지가 저장된 로그인 토큰으로 `api.anthropic.com`에 조회합니다. `SPRAG_OAUTH_BUDGET=0`으로 끕니다.
- Bedrock, Vertex, LiteLLM 게이트웨이 뒤의 동작은 [게이트웨이](./GATEWAYS.ko.md) 문서에 있습니다.
- Node.js 22.19나 24.5 이상에서 Sprag의 요청은 운영체제 인증서 저장소를 신뢰합니다. 이전 버전에서는 `NODE_EXTRA_CA_CERTS`를 지정합니다.
- 무료 CLI는 계정 없이 동작하고 아무것도 올리지 않습니다([Sprag가 보내는 데이터](./DATA.ko.md)). 팀 기능은 Sprag가 운영하는 서버를 씁니다.

## 데이터

| 플랜 | 서버로 올리는 것 |
|---|---|
| 오픈소스 (무료 CLI) | 없음 |
| Pro | 팀에 참여한 컴퓨터의 하루 단위 숫자 집계 |
| Enterprise | Pro 의 집계, 그리고 수집을 켠 팀에 한해 직접 입력한 프롬프트 |

### 팀에 참여한 컴퓨터가 올리는 것

- 하루 한 행으로 지출, 절감액, 위임 횟수, 모델 계열별 비중, OS와 Sprag 버전, 표시 이름을 올립니다. 위임 룰은 숫자 요약만 올립니다.
- Pro에서는 프롬프트, 대화 기록, 코드, 파일 경로, 프로젝트 이름, 룰 본문, API 키, 호스트 이름, 오류 메시지를 올리지 않습니다.
- Enterprise의 프롬프트 수집은 조직 오너나 어드민이 팀별로 켜기 전까지 꺼져 있습니다. 비밀값과 흔한 개인 식별 정보는 업로드 전에 컴퓨터에서 가립니다.
- 어시스턴트 답변, 도구 출력, 파일 내용은 올리지 않습니다.
- `sprag team status --show-payload`는 다음에 올라갈 내용을 보여 줍니다. `sprag team leave`로 팀에서 나갑니다.

### 저장과 열람

- 팀 데이터는 Supabase 서울 리전에 저장하며 조직을 닫으면 30일 안에 지웁니다.
- 세부 항목과 열람 권한과 끄는 방법은 [Sprag가 보내는 데이터](./DATA.ko.md)와 [팀 기능 안내](./TEAM.ko.md)에 있습니다.

## 지원

- 요금제, 좌석, 데이터 문의는 support@sprag.io로 보냅니다([팀 기능 안내](./TEAM.ko.md), [Sprag가 보내는 데이터](./DATA.ko.md)).
- 버그와 기능 요청은 [이슈 트래커](https://github.com/rootstudioyaml/sprag/issues)에 올립니다.
- 취약점은 비공개 신고로만 받습니다([SECURITY.md](../SECURITY.md)).
