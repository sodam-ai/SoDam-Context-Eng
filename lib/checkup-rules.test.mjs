// SoDamContext — checkup-rules.test.mjs
// 결정론 검진 함수 단위 테스트. `node lib/checkup-rules.test.mjs` 로 실행.

import assert from "node:assert/strict";
import { countLines, byteLength, checkSize, checkLintLeakage, checkJitViolation, runRuleChecks, runHintSuspectChecks, listHintlessAiChecks, importsSiblingAgentsMd } from "./checkup-rules.mjs";

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (e) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${e.message}`);
    failed++;
  }
}

// ── countLines ────────────────────────────────────────────────
console.log("\n[countLines]");

test("빈 문자열 → 0", () => {
  assert.equal(countLines(""), 0);
});

test("줄 하나 → 1", () => {
  assert.equal(countLines("hello"), 1);
});

test("줄 3개 → 3", () => {
  assert.equal(countLines("a\nb\nc"), 3);
});

test("끝 빈 줄 무시 (편집기 관습)", () => {
  assert.equal(countLines("a\nb\nc\n"), 3);
});

test("CRLF 줄 바꿈 정규화", () => {
  assert.equal(countLines("a\r\nb\r\nc"), 3);
});

// ── byteLength ────────────────────────────────────────────────
console.log("\n[byteLength]");

test("ASCII 1글자 = 1바이트", () => {
  assert.equal(byteLength("A"), 1);
});

test("한글 1글자 = 3바이트", () => {
  assert.equal(byteLength("가"), 3);
});

test("빈 문자열 = 0바이트", () => {
  assert.equal(byteLength(""), 0);
});

// ── checkSize (lines) ─────────────────────────────────────────
console.log("\n[checkSize — lines]");

const THRESH = {
  claudeMd: { lines_warn: 200, lines_high: 300 },
  agentsMd: { bytes_warn: 26214, bytes_limit: 32768 },
};

test("199줄 → null (정상)", () => {
  const text = Array(199).fill("x").join("\n");
  assert.equal(checkSize(text, "lines", THRESH), null);
});

test("200줄 → 보통(warn)", () => {
  const text = Array(200).fill("x").join("\n");
  const r = checkSize(text, "lines", THRESH);
  assert.ok(r !== null, "finding이 null이면 안 됨");
  assert.equal(r.severity, "보통");
  assert.equal(r.id, "size");
  assert.equal(r.kind, "rule");
  assert.equal(r.confidence, "확정");
});

test("300줄 → 높음(high)", () => {
  const text = Array(300).fill("x").join("\n");
  const r = checkSize(text, "lines", THRESH);
  assert.ok(r !== null);
  assert.equal(r.severity, "높음");
});

// ── checkSize (bytes) ─────────────────────────────────────────
console.log("\n[checkSize — bytes]");

test("26213바이트 → null (정상)", () => {
  const text = "A".repeat(26213);
  assert.equal(checkSize(text, "bytes", THRESH), null);
});

test("26214바이트 → 보통(warn)", () => {
  const text = "A".repeat(26214);
  const r = checkSize(text, "bytes", THRESH);
  assert.ok(r !== null);
  assert.equal(r.severity, "보통");
});

test("32768바이트 → 높음(high)", () => {
  const text = "A".repeat(32768);
  const r = checkSize(text, "bytes", THRESH);
  assert.ok(r !== null);
  assert.equal(r.severity, "높음");
});

// ── checkLintLeakage ──────────────────────────────────────────
console.log("\n[checkLintLeakage]");

const LINT_KW = ["prettier", "eslint", "들여쓰기", "세미콜론"];

test("린트 키워드 없는 줄 → 빈 배열", () => {
  const r = checkLintLeakage("함수는 30줄 이내로 작성한다", LINT_KW);
  assert.deepEqual(r, []);
});

test("'prettier' 감지 → finding 1건", () => {
  const r = checkLintLeakage("prettier로 포맷을 맞춰주세요", LINT_KW);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, "lint_leakage");
  assert.equal(r[0].line, 1);
});

test("대소문자 무관 감지 (Prettier → 감지)", () => {
  const r = checkLintLeakage("Prettier 사용 필수", LINT_KW);
  assert.equal(r.length, 1);
});

test("줄 번호 정확 (3번째 줄에 eslint)", () => {
  const text = "규칙 1\n규칙 2\neslint 설정 따를 것";
  const r = checkLintLeakage(text, LINT_KW);
  assert.equal(r.length, 1);
  assert.equal(r[0].line, 3);
});

test("여러 줄 여러 키워드 → 각각 finding", () => {
  const text = "prettier 사용\n일반 줄\n들여쓰기 2칸";
  const r = checkLintLeakage(text, LINT_KW);
  assert.equal(r.length, 2);
});

// ── runRuleChecks (모의 rules 객체) ──────────────────────────
console.log("\n[runRuleChecks]");

const MOCK_RULES = {
  checkupRules: {
    checks: [
      { id: "lint_leakage", kind: "rule", metric: "keyword", keywords: ["prettier", "eslint"] },
    ],
  },
  thresholds: THRESH,
};

test("claude 타겟: 정상 크기 + 린트 없음 → findings 빈 배열", () => {
  const text = "짧은 파일\n내용 없음";
  const r = runRuleChecks(text, "claude", MOCK_RULES);
  assert.deepEqual(r.findings, []);
  assert.ok(r.lines > 0);
  assert.ok(r.bytes > 0);
});

test("claude 타겟: prettier 포함 → lint_leakage finding 1건", () => {
  const text = "prettier 설정 따를 것";
  const r = runRuleChecks(text, "claude", MOCK_RULES);
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].id, "lint_leakage");
});

// ── runHintSuspectChecks + listHintlessAiChecks (hint_keyword '의심' 탐지) ──
console.log("\n[runHintSuspectChecks]");

const MOCK_SUSPECT_RULES = {
  checkupRules: {
    checks: [
      { id: "init_fossilization", kind: "ai_suspect", name: "낡음", why: "낡음 이유", hint_keywords: ["TODO", "add your"] },
      { id: "conflicting", kind: "ai_suspect", name: "모순", why: "모순 이유" }, // hint_keywords 없음 → 소개만
      { id: "size", kind: "rule" }, // ai_suspect 아님 → 무시
    ],
  },
  thresholds: THRESH,
};

test("hint 키워드 매칭 → '의심' finding(검사별 1건·줄번호 집계)", () => {
  const text = "정상 줄\nTODO: 나중에 채우기\n일반 줄";
  const r = runHintSuspectChecks(text, MOCK_SUSPECT_RULES);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, "init_fossilization");
  assert.equal(r[0].confidence, "의심");
  assert.deepEqual(r[0].lines, [2]);
});

test("hint 없으면 → 빈 배열(오탐 안 냄)", () => {
  const r = runHintSuspectChecks("깨끗한 설명서\n한국어로 답해주세요", MOCK_SUSPECT_RULES);
  assert.deepEqual(r, []);
});

test("★T1: hit은 우리 상수 키워드 — 사용자 내용 미유출", () => {
  const text = "add your secret-value-xyz here";
  const r = runHintSuspectChecks(text, MOCK_SUSPECT_RULES);
  assert.equal(r.length, 1);
  assert.ok(["TODO", "add your"].includes(r[0].hit), "hit이 상수 목록 밖");
  assert.ok(!JSON.stringify(r).includes("secret-value-xyz"), "★사용자 내용 유출(T1 위반)");
});

console.log("\n[listHintlessAiChecks]");
test("hint_keywords 없는 ai_suspect만 반환('소개만' 대상)", () => {
  const ids = listHintlessAiChecks(MOCK_SUSPECT_RULES).map((c) => c.id);
  assert.ok(ids.includes("conflicting"), "hintless 항목 누락");
  assert.ok(!ids.includes("init_fossilization"), "hint 있는 항목이 잘못 포함됨");
  assert.ok(!ids.includes("size"), "ai_suspect 아닌 항목 포함됨");
});

// ── checkJitViolation ────────────────────────────────────────
console.log("\n[checkJitViolation]");

const JIT_THRESH = { jitViolation: { fence_lines_high: 15 } };

test("코드블록 없음 → 빈 배열", () => {
  const r = checkJitViolation("일반 텍스트\n또 다른 줄", JIT_THRESH);
  assert.deepEqual(r, []);
});

test("짧은 코드블록(임계 이하) → 빈 배열", () => {
  const fence = ["```", "line1", "line2", "```"].join("\n");
  const r = checkJitViolation(fence, JIT_THRESH);
  assert.deepEqual(r, []);
});

test("긴 코드블록(임계 초과) → finding 1건, 확정/보통", () => {
  const body = Array.from({ length: 20 }, (_, i) => `code line ${i}`).join("\n");
  const text = "설명\n```js\n" + body + "\n```\n끝";
  const r = checkJitViolation(text, JIT_THRESH);
  assert.equal(r.length, 1);
  assert.equal(r[0].id, "jit_violation");
  assert.equal(r[0].confidence, "확정");
  assert.equal(r[0].severity, "보통");
  assert.equal(r[0].line, 2);
});

test("여러 코드블록 중 하나만 초과 → finding 1건만", () => {
  const shortFence = "```\nshort\n```";
  const longBody = Array.from({ length: 20 }, (_, i) => `L${i}`).join("\n");
  const text = shortFence + "\n일반 텍스트\n```\n" + longBody + "\n```";
  const r = checkJitViolation(text, JIT_THRESH);
  assert.equal(r.length, 1);
});

test("★닫는 ``` 없이 파일 끝까지 이어짐(임계 초과) → 안전하게 집계(크래시 없음)", () => {
  const body = Array.from({ length: 20 }, (_, i) => `L${i}`).join("\n");
  const text = "```\n" + body;
  assert.doesNotThrow(() => checkJitViolation(text, JIT_THRESH));
  const r = checkJitViolation(text, JIT_THRESH);
  assert.equal(r.length, 1);
});

test("★닫는 ``` 없이 파일 끝까지 이어지고 파일이 개행으로 끝날 때, 끝의 빈 줄을 내용으로 잘못 세지 않음(경계값 off-by-one 회귀 방지)", () => {
  const body = Array.from({ length: 15 }, (_, i) => `L${i}`).join("\n");
  const text = "```\n" + body + "\n"; // 정확히 임계값(15)줄 + 흔한 trailing newline
  const r = checkJitViolation(text, JIT_THRESH);
  assert.deepEqual(r, [], "실제 내용은 15줄(임계 이하)인데 trailing newline을 내용으로 오산해 finding이 생김");
});

test("thresholds.jitViolation 없어도 기본값(15)으로 동작", () => {
  const body = Array.from({ length: 20 }, (_, i) => `L${i}`).join("\n");
  const text = "```\n" + body + "\n```";
  assert.doesNotThrow(() => checkJitViolation(text, {}));
  const r = checkJitViolation(text, {});
  assert.equal(r.length, 1);
});

test("★구조 신호만 — 코드 내용 원문이 finding에 유출되지 않음(T1 취지 일관)", () => {
  const body = Array.from({ length: 20 }, () => "SECRET_MARKER_XYZ").join("\n");
  const text = "```\n" + body + "\n```";
  const r = checkJitViolation(text, JIT_THRESH);
  assert.ok(!JSON.stringify(r).includes("SECRET_MARKER_XYZ"), "코드 내용이 finding에 유출됨");
});

// ── @AGENTS.md 불러오기 (2026-11-26) ──────────────────────────
// 근거: Claude Code 공식 문서(code.claude.com/docs/en/memory) — @로 불러온 파일은 CLAUDE.md와
// 함께 전부 로딩되고, 문장 중간의 @도 인정되며, 코드블록·백틱 안은 불러오기로 보지 않는다.
console.log("\n[@AGENTS.md 불러오기]");

test("@AGENTS.md 한 줄 → 불러오기로 인정", () => {
  assert.equal(importsSiblingAgentsMd("@AGENTS.md\n"), true);
});

test("@./AGENTS.md·CRLF·대소문자 다름 → 인정", () => {
  assert.equal(importsSiblingAgentsMd("@./AGENTS.md\r\n"), true);
  assert.equal(importsSiblingAgentsMd("제목\r\n@agents.md\r\n"), true);
});

test("문장 중간·목록 항목의 @AGENTS.md → 인정(공식 동작)", () => {
  assert.equal(importsSiblingAgentsMd("공통 규칙은 @AGENTS.md 를 따라요"), true);
  assert.equal(importsSiblingAgentsMd("- @AGENTS.md"), true);
});

test("코드블록(``` · ~~~) 안 → 불러오기 아님", () => {
  assert.equal(importsSiblingAgentsMd("예시\n```md\n@AGENTS.md\n```\n"), false);
  assert.equal(importsSiblingAgentsMd("~~~\n@AGENTS.md\n~~~\n"), false);
});

test("긴 코드블록 안의 짧은 ``` 는 블록을 닫지 않음", () => {
  assert.equal(importsSiblingAgentsMd("````\n```\n@AGENTS.md\n```\n````\n"), false);
});

test("코드블록이 닫힌 뒤의 @AGENTS.md → 인정", () => {
  assert.equal(importsSiblingAgentsMd("```\nx\n```\n@AGENTS.md\n"), true);
});

test("★회귀: 줄 맨 앞의 한 줄 ```코드``` 는 코드블록 시작이 아님(뒤의 불러오기를 놓치면 안 됨)", () => {
  assert.equal(importsSiblingAgentsMd("```npm test``` 로 시험\n@AGENTS.md\n"), true);
});

test("파일 맨 앞 BOM(윈도우 메모장)이 있어도 인정", () => {
  assert.equal(importsSiblingAgentsMd("﻿@AGENTS.md\n"), true);
});

test("백틱 안·HTML 주석 안 → 불러오기 아님", () => {
  assert.equal(importsSiblingAgentsMd("`@AGENTS.md` 방식은 쓰지 않아요"), false);
  assert.equal(importsSiblingAgentsMd("<!--\n@AGENTS.md\n-->\n"), false);
});

test("다른 경로·다른 이름·메일 모양 → 불러오기 아님", () => {
  assert.equal(importsSiblingAgentsMd("@docs/AGENTS.md"), false);
  assert.equal(importsSiblingAgentsMd("@../AGENTS.md"), false);
  assert.equal(importsSiblingAgentsMd("@AGENTS.md.bak"), false);
  assert.equal(importsSiblingAgentsMd("user@AGENTS.md"), false);
  assert.equal(importsSiblingAgentsMd("AGENTS.md 를 참고"), false);
});

const IMPORT_RULES = { checkupRules: { checks: [] }, thresholds: { claudeMd: { lines_warn: 200, lines_high: 300 }, agentsMd: { bytes_warn: 26214, bytes_limit: 32768 } } };
const nLines = (n) => Array.from({ length: n }, (_, i) => "규칙 " + (i + 1)).join("\n");

test("합산 199줄 → 크기 문제 없음", () => {
  const r = runRuleChecks("@AGENTS.md", "claude", IMPORT_RULES, { importedLines: 198 });
  assert.equal(r.findings.length, 0);
});

test("합산 200줄 → 보통 / 300줄 → 높음", () => {
  const a = runRuleChecks("@AGENTS.md", "claude", IMPORT_RULES, { importedLines: 199 });
  assert.equal(a.findings[0]?.severity, "보통");
  const b = runRuleChecks("@AGENTS.md", "claude", IMPORT_RULES, { importedLines: 299 });
  assert.equal(b.findings[0]?.severity, "높음");
});

test("합산 안내문에 각 파일 줄 수와 합계가 나오고, size 문제는 1건뿐", () => {
  const r = runRuleChecks(nLines(310), "claude", IMPORT_RULES, { importedLines: 20 });
  const size = r.findings.filter((f) => f.id === "size");
  assert.equal(size.length, 1);
  assert.ok(size[0].message.includes("310") && size[0].message.includes("20") && size[0].message.includes("330"), size[0].message);
  assert.equal(size[0].line, null, "합계는 특정 줄 번호가 아니므로 null");
  assert.equal(r.lines, 310, "lines는 검진한 파일 자신의 줄 수 그대로");
});

test("codex 대상은 importedLines가 있어도 바이트 기준 그대로", () => {
  const r = runRuleChecks("짧음", "codex", IMPORT_RULES, { importedLines: 999 });
  assert.equal(r.findings.length, 0);
});

test("인용문(>) 안의 코드블록 → 불러오기 아님", () => {
  assert.equal(importsSiblingAgentsMd("> ```\n> @AGENTS.md\n> ```\n"), false);
  assert.equal(importsSiblingAgentsMd("> ```\n> 예시\n> ```\n@AGENTS.md\n"), true);
});

test("여러 줄에 걸친 백틱 코드 표기 → 불러오기 아님, 문단을 넘는 외톨이 백틱은 가리지 않음", () => {
  assert.equal(importsSiblingAgentsMd("설명 `시작\n@AGENTS.md\n끝` 입니다"), false);
  assert.equal(importsSiblingAgentsMd("외톨이 ` 하나\n\n@AGENTS.md\n\n또 ` 하나"), true);
});

test("들여쓴 코드(빈 줄 뒤 4칸) → 불러오기 아님, 목록 아래 들여쓰기는 인정", () => {
  assert.equal(importsSiblingAgentsMd("예시:\n\n    @AGENTS.md\n"), false);
  assert.equal(importsSiblingAgentsMd("예시:\n\n    앞줄\n\n\t@AGENTS.md\n"), false);
  assert.equal(importsSiblingAgentsMd("- 규칙\n\n    @AGENTS.md\n"), true);
  assert.equal(importsSiblingAgentsMd("- a\n    - @AGENTS.md\n"), true);
  assert.equal(importsSiblingAgentsMd("문장이 이어지고\n    @AGENTS.md\n"), true);
});

test("HTML 주석 안의 코드 표시는 뒤의 진짜 불러오기를 가리지 않음", () => {
  assert.equal(importsSiblingAgentsMd("<!--\n```\n-->\n@AGENTS.md\n"), true);
  assert.equal(importsSiblingAgentsMd("```\n<!--\n```\n@AGENTS.md\n"), true);
  assert.equal(importsSiblingAgentsMd("<!-- 메모 --> @AGENTS.md\n"), true);
});

test("두 파일 줄 수가 같으면 '더 긴 파일'이라고 하지 않음", () => {
  const msg = runRuleChecks(nLines(100), "claude", IMPORT_RULES, { importedLines: 100 }).findings[0].message;
  assert.ok(!msg.includes("더 긴"), msg);
  assert.ok(msg.includes("200"), msg);
});

test("한 줄 ```x``` 표기는 코드블록 시작이 아님(jit 오탐 방지), 진짜 코드블록은 그대로 감지", () => {
  const limits = { jitViolation: { fence_lines_high: 15 } };
  assert.equal(checkJitViolation("```x``` 는 이렇게 써요\n" + nLines(20), limits).length, 0);
  const real = checkJitViolation("```x``` 설명\n```js\n" + nLines(20) + "\n```\n끝", limits);
  assert.equal(real.length, 1);
  assert.equal(real[0].line, 2);
});

test("닫힌 코드블록 바로 뒤의 4칸 들여쓰기도 들여쓴 코드", () => {
  assert.equal(importsSiblingAgentsMd("```txt\nexample\n```\n    @AGENTS.md\n"), false);
  assert.equal(importsSiblingAgentsMd("```txt\nexample\n```\n@AGENTS.md\n"), true);
});

test("jit: 더 긴 코드블록 안의 ``` 줄들은 닫기가 아님(뒤의 일반 글을 코드로 세지 않음)", () => {
  const limits = { jitViolation: { fence_lines_high: 15 } };
  assert.equal(checkJitViolation("````md\n```inline```\n```js\n````\n" + nLines(16), limits).length, 0);
  const long = checkJitViolation("````md\n```\n" + nLines(20) + "\n```\n````\n끝", limits);
  assert.equal(long.length, 1);
  assert.equal(long[0].line, 1);
});

// ── 결과 출력 ─────────────────────────────────────────────────
console.log(`\n결과: ${passed} 통과 / ${failed} 실패 / 총 ${passed + failed}\n`);
if (failed > 0) process.exit(1);
