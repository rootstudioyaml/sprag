/**
 * gateway-auth: gateway address detection + auth-token resolution, split out
 * as a leaf module so other modules can read the LiteLLM gateway's address
 * and key without risking a circular import.
 *
 * Why this file exists: src/formatters/statusline.js imports MIN_VOTES from
 * src/model-alias.js, and src/litellm-budget.js imports from
 * formatters/statusline.js. If model-alias.js also needed gatewayBase() from
 * litellm-budget.js (to resolve gateway-supplied aliases), the import graph
 * would close a cycle: model-alias.js → litellm-budget.js →
 * formatters/statusline.js → model-alias.js. This module carries no
 * dependency on either side of that cycle, so both litellm-budget.js and
 * model-alias.js can import it safely.
 *
 * This module never persists the token it resolves. apiKeyHelper owns that
 * token's lifecycle (short TTL, refreshed on its own schedule); a cached
 * copy here would drift out of sync with that lifecycle. Callers receive the
 * key as a return value only and are expected to pass it along as a plain
 * argument, not to write it to disk, argv, logs, or error messages.
 */

import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { homedir } from 'node:os';
import { debug } from './debug.js';
import { parseJsonText } from './json-text.js';
import { claudeConfigDir, claudeJsonPath } from './paths.js';

export const HELPER_TIMEOUT_MS = 10000;

/**
 * 게이트웨이 주소만 판정합니다. 캐시만 읽는 경로는 키가 필요하지 않으므로,
 * 키 확보와 주소 판정을 분리해 둡니다. apiKeyHelper 로만 인증하는 환경에는
 * 환경변수에 토큰이 없어서, 키를 함께 요구하면 렌더 경로가 통째로 탈락합니다.
 */
export function gatewayBase(env = process.env) {
  const base = (env.ANTHROPIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!base) return null;
  // 공식 엔드포인트를 그대로 가리키면 게이트웨이가 아닙니다.
  if (/^https?:\/\/api\.anthropic\.com/i.test(base)) return null;
  return base;
}

/**
 * Claude Code 가 신뢰 확인을 받아 둔 폴더인지 판정합니다. 기록은
 * ~/.claude.json 의 projects[<절대 경로>].hasTrustDialogAccepted 에 있고, 상위
 * 폴더를 신뢰했으면 하위 폴더에도 적용됩니다. 기록을 읽지 못하면 신뢰하지 않은
 * 것으로 봅니다.
 */
export function isTrustedProject(cwd = process.cwd(), { home = homedir() } = {}) {
  let projects;
  try {
    projects = JSON.parse(readFileSync(claudeJsonPath({ home }), 'utf8'))?.projects;
  } catch {
    return false;
  }
  if (!projects || typeof projects !== 'object') return false;
  let dir = resolve(cwd);
  for (;;) {
    if (projects[dir]?.hasTrustDialogAccepted === true) return true;
    const parent = dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

/**
 * Claude Code 와 같은 방식으로 apiKeyHelper 를 실행해 토큰을 얻습니다.
 * 환경변수에 토큰을 두지 않고 헬퍼 스크립트로 매번 발급받는 구성이 공식 인증
 * 방식 가운데 하나이며, 그 구성에서는 statusline 자식 프로세스의 process.env
 * 안에 토큰이 존재하지 않습니다.
 *
 * 헬퍼 실행은 비용이 있으므로 갱신 경로(5분에 한 번 뜨는 detached 자식)에서만
 * 부릅니다. 수 초 간격으로 도는 렌더 경로에서 부르면 통계선이 그만큼 느려집니다.
 *
 * 헬퍼에는 APIKEY_HELPER_NONINTERACTIVE=1 을 넘겨, 캐시된 토큰이 없을 때 로그인
 * 창을 띄우지 말고 바로 실패하라고 알립니다. 이 호출은 사용자 입력과 무관하게 5분마다
 * 일어나므로, 헬퍼가 브라우저 인증을 시작하면 자리를 비운 동안 인증창이 쌓입니다.
 * 게다가 HELPER_TIMEOUT_MS 안에 인증이 끝날 수 없어서 그 창은 어차피 쓸모가 없습니다.
 * 이 변수를 모르는 헬퍼는 그대로 동작합니다.
 */
export function keyFromApiKeyHelper(cwd = process.cwd()) {
  // 프로젝트 설정의 헬퍼는 그 저장소가 넣어 둔 셸 명령입니다. Claude Code 는 신뢰
  // 확인을 거친 폴더에서만 그것을 실행하므로, 같은 기록을 보고 같은 조건으로만
  // 실행합니다. 그러지 않으면 내려받은 저장소 안에서 이 CLI 를 돌리는 것만으로
  // 그 저장소의 명령이 실행됩니다.
  const candidates = [
    ...(isTrustedProject(cwd)
      ? [join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json')]
      : []),
    join(claudeConfigDir(), 'settings.json'),
  ];
  for (const p of candidates) {
    let helper;
    try {
      helper = parseJsonText(readFileSync(p, 'utf8'))?.apiKeyHelper;
    } catch {
      continue;
    }
    if (typeof helper !== 'string' || !helper.trim()) continue;
    try {
      const out = execSync(helper, {
        encoding: 'utf8',
        timeout: HELPER_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...process.env, APIKEY_HELPER_NONINTERACTIVE: '1' },
        windowsHide: true,
      });
      // 진행 로그를 함께 출력하는 헬퍼가 있으므로 마지막 비어 있지 않은 줄을 취합니다.
      const token = out.trim().split(/\r?\n/).filter(Boolean).pop();
      if (token) return token.trim();
    } catch (e) {
      debug('gateway-auth:helper', e);
    }
  }
  return null;
}

const SETTINGS_ENV_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY'];

/**
 * 프로세스 환경에 게이트웨이 주소가 없을 때, ~/.claude/settings.json 의 env 블록에서
 * 주소와 토큰을 가져와 채운 사본을 돌려줍니다.
 *
 * 팀 동기화는 Claude Code 훅에서도 Codex 훅에서도 시작됩니다. Claude Code 는
 * settings.json 의 env 를 자기 프로세스에 넣어 주지만 Codex 프로세스에는 그 값이
 * 없습니다. 그래서 같은 하루 행이 어느 에이전트가 동기화했느냐에 따라 게이트웨이
 * 단가와 목록 단가 사이를 오가고, 게이트웨이 금액도 생겼다 사라졌습니다.
 *
 * 환경에 주소가 이미 있으면 그대로 둡니다. 다른 게이트웨이의 토큰이 섞이면 안
 * 되기 때문입니다. 프로젝트 설정은 신뢰 확인이 필요하므로 읽지 않고, 관리형 설정은
 * 홈 디렉터리 밖에 있어 테스트에서 격리할 수 없으므로 읽지 않습니다.
 */
export function withClaudeSettingsEnv(env = process.env, { home = homedir() } = {}) {
  if ((env.ANTHROPIC_BASE_URL || '').trim()) return env;
  let fromSettings;
  try {
    fromSettings = parseJsonText(readFileSync(join(claudeConfigDir({ env, home }), 'settings.json'), 'utf8'))?.env;
  } catch {
    return env;
  }
  if (!fromSettings || typeof fromSettings !== 'object') return env;
  const base = typeof fromSettings.ANTHROPIC_BASE_URL === 'string' ? fromSettings.ANTHROPIC_BASE_URL.trim() : '';
  if (!base) return env;
  const next = { ...env };
  for (const k of SETTINGS_ENV_KEYS) {
    if (!(next[k] || '').trim() && typeof fromSettings[k] === 'string' && fromSettings[k].trim()) next[k] = fromSettings[k].trim();
  }
  return next;
}

/** 환경변수 토큰을 먼저 보고, 없으면 apiKeyHelper 로 내려갑니다. */
export function resolveKey(env = process.env) {
  const direct = (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '').trim();
  return direct || keyFromApiKeyHelper();
}
