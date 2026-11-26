// SoDamContext — prevent-write.mjs
// Phase 2 예방 hook: CLAUDE.md/AGENTS.md에 실제로 쓰기 전, 비밀키·과도한 크기를 미리 막는다.
// PreToolUse(Write|Edit) 훅으로 등록된다(hooks/hooks.json). 새 판정 로직은 만들지 않는다 —
// 검진과 동일한 lib(scan-secrets·checkup-rules)를 그대로 재사용한다(PRD 09_EXTENSIBILITY §1).
// ★T1: 비밀키 값은 여기서도 절대 반환·출력하지 않는다(scanText가 이미 boolean 판정만 함).
// ★이 훅은 보조 안전장치다. 핵심 방어(검진·백업·원자적쓰기)는 checkup-cli.mjs가 이미 담당하므로,
//   이 훅 내부에서 예외가 나면 항상 '통과'(fail-open) — 오작동으로 사용자가 자기 파일을
//   영영 못 고치게 막는 것이 이 훅을 안 만든 것보다 더 나쁘다.

import path from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSecretPatterns, scanText } from "./scan-secrets.mjs";
import { loadRules, countLines, byteLength } from "./checkup-rules.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRulesDir = path.join(here, "..", "rules");

// 대상 파일인지(파일명만 확인 — 무관한 파일은 절대 건드리지 않는다).
export function isTargetFile(filePath) {
  const base = path.basename(String(filePath || "")).toLowerCase();
  return base === "claude.md" || base === "agents.md";
}

function guessTarget(filePath) {
  return path.basename(String(filePath || "")).toLowerCase().includes("agents") ? "codex" : "claude";
}

// Write/Edit 도구 입력으로 "쓰기 후 예상 내용"을 예측한다. 예측 불가하면 null(그 경우 항상 허용).
export function predictContent(toolInput) {
  const input = toolInput || {};
  if (typeof input.content === "string") return input.content; // Write 도구
  if (typeof input.old_string === "string" && typeof input.new_string === "string") {
    // Edit 도구: 현재 파일을 읽어 old_string→new_string 치환을 시뮬레이션
    if (!input.file_path || !existsSync(input.file_path)) return null;
    let current;
    try {
      current = readFileSync(input.file_path, "utf8");
    } catch {
      return null;
    }
    // ★수정(2026-11-26·27 실측, Edit 도구 + 파일 바이트): Edit 도구는 CRLF 파일에도 LF로 된 글을 보내
    // 성공하고, 저장할 때 파일 '전체'를 한 가지 줄바꿈으로 쓴다. 섞인 파일은 앞부분에서 더 많은 쪽을 따른다.
    // 그래서 줄바꿈을 LF로 맞춰 치환한 뒤 같은 방식으로 되돌려 센다.
    const result = replaceText(lf(current), lf(input.old_string), lf(input.new_string), input.replace_all);
    if (result === null) return null; // 실제 Edit도 실패할 상황
    return savesAsCrlf(current) ? result.replace(/\n/g, "\r\n") : result;
  }
  return null; // 알 수 없는 도구 입력 형태 — 안전하게 통과
}

const lf = (s) => s.replace(/\r\n/g, "\n");
const hasCrlf = (s) => s.includes("\r\n");
const hasBareLf = (s) => /(?<!\r)\n/.test(s);
// '앞부분'의 크기는 4096자로 둔다 — 5개 시험 파일의 결과와 맞지만 정확한 경계값은 확인하지 않았다.
const HEAD_CHARS = 4096;
const savesAsCrlf = (s) => {
  const head = s.slice(0, HEAD_CHARS);
  const crlf = (head.match(/\r\n/g) || []).length;
  return crlf > (head.match(/\n/g) || []).length - crlf;
};

// old를 찾지 못하면 null
function replaceText(current, oldText, newText, all) {
  if (!current.includes(oldText)) return null;
  if (all) return current.split(oldText).join(newText);
  const idx = current.indexOf(oldText);
  return current.slice(0, idx) + newText + current.slice(idx + oldText.length);
}

// 지금 파일 내용(없거나 못 읽으면 null)
function readExisting(filePath) {
  try {
    return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  } catch {
    return null;
  }
}

// 핵심 판정(순수 함수 — 테스트 가능). 반환: { decision: "allow"|"ask"|"deny", reason }
export function evaluateWrite(toolInput, rulesDir) {
  const dir = rulesDir || defaultRulesDir;
  const filePath = toolInput && toolInput.file_path;
  if (!filePath || !isTargetFile(filePath)) return { decision: "allow", reason: "" };

  const content = predictContent(toolInput);
  if (content === null) return { decision: "allow", reason: "" };

  // 1) 비밀키 사전 차단 — '확정' 등급만(의심 등급은 검진 리포트에서 안내, 여기선 안 막음)
  const patterns = loadSecretPatterns(dir);
  const confirmed = scanText(content, patterns).filter((f) => f.tier === "confirmed");
  if (confirmed.length > 0) {
    return {
      decision: "deny",
      reason:
        `이 내용엔 비밀키로 보이는 값이 있어요(${confirmed.length}건, 예: ${confirmed[0].masked}). ` +
        `비밀키는 설명서에 직접 쓰지 말고 환경변수로 관리해 주세요. 수정 후 다시 시도해 주세요.`,
    };
  }

  // 2) 크기 사전 경고/차단 — 검진과 동일한 thresholds.json 기준(하드코딩 없음)
  const { thresholds } = loadRules(dir);
  const target = guessTarget(filePath);
  // 지금보다 작아지는 저장은 크기로 막지 않는다 — 이미 긴 설명서를 줄여 가는 길을 열어 둔다(비밀키 검사는 위에서 이미 함).
  const measure = target === "claude" ? countLines : byteLength;
  const existing = readExisting(filePath);
  // 줄바꿈이 섞인 파일은 줄바꿈 차이가 '줄어든 것'처럼 보이지 않게 양쪽을 같은 기준으로 비교한다.
  const basis = existing !== null && hasCrlf(existing) && hasBareLf(existing) ? lf : (s) => s;
  if (existing !== null && measure(basis(content)) < measure(basis(existing))) return { decision: "allow", reason: "" };
  if (target === "claude") {
    const lines = countLines(content);
    if (lines >= thresholds.claudeMd.lines_high) {
      return {
        decision: "deny",
        reason: `설명서가 ${lines}줄이 돼요(상한 ${thresholds.claudeMd.lines_high}줄). 너무 길면 AI가 오히려 헷갈려요. 내용을 줄여 주세요. (\`/sodam-context:treat\` 명령은 불필요한 빈 줄만 정리하고 반복되는 줄 번호를 알려 줘요. 내용은 직접 확인해 줄여 주세요.)`,
      };
    }
    if (lines >= thresholds.claudeMd.lines_warn) {
      return {
        decision: "ask",
        reason: `설명서가 ${lines}줄이 돼요(권장 ${thresholds.claudeMd.lines_warn}줄). 그래도 이대로 저장할까요?`,
      };
    }
  } else {
    const bytes = byteLength(content);
    if (bytes >= thresholds.agentsMd.bytes_limit) {
      return {
        decision: "deny",
        reason: `코덱스 설명서가 ${bytes}바이트가 돼요(한도 ${thresholds.agentsMd.bytes_limit}바이트). 한글은 글자당 3바이트라 금방 찰 수 있어요. 내용을 줄여 주세요. (\`/sodam-context:treat\` 명령은 불필요한 빈 줄만 정리하고 반복되는 줄 번호를 알려 줘요. 내용은 직접 확인해 줄여 주세요.)`,
      };
    }
    if (bytes >= thresholds.agentsMd.bytes_warn) {
      return {
        decision: "ask",
        reason: `코덱스 설명서가 ${bytes}바이트가 돼요(한도 ${thresholds.agentsMd.bytes_limit}에 근접). 그래도 이대로 저장할까요?`,
      };
    }
  }

  return { decision: "allow", reason: "" };
}

// CLI(훅) 직접 실행 — stdin으로 PreToolUse 이벤트 JSON을 받아 stdout으로 판정을 낸다.
const invokedDirect =
  typeof process.argv[1] === "string" && process.argv[1].endsWith("prevent-write.mjs");
if (invokedDirect) {
  let raw = "";
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    let result;
    try {
      const input = JSON.parse(raw || "{}");
      result = evaluateWrite(input.tool_input || {});
    } catch {
      result = { decision: "allow", reason: "" }; // 훅 내부 오류는 항상 fail-open
    }
    if (result.decision === "allow") {
      process.stdout.write(JSON.stringify({}));
    } else {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: result.decision, // "deny" | "ask"
            permissionDecisionReason: result.reason,
          },
        })
      );
    }
    process.exit(0);
  });
}
