// SoDamContext — prevent-write.test.mjs
// Phase 2 예방 hook(prevent-write.mjs)의 순수 판정 함수 단위 테스트.
// ★T1: 비밀키 판정 결과(reason)에 원문이 절대 안 섞이는지 검증.
// 실행: node lib/prevent-write.test.mjs

import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { evaluateWrite, predictContent, isTargetFile } from "./prevent-write.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const rulesDir = path.join(here, "..", "rules");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
    passed++;
  } catch (e) {
    console.error(`  FAIL  ${name}\n        ${e.message}`);
    failed++;
  }
}

const FAKE_KEY = "sk-ant-" + "A".repeat(40); // 형식만 흉내낸 가짜 키(런타임 조립, 소스에 완전문자열 안 둠)

console.log("\nSoDamContext prevent-write 단위 테스트\n");

// ── isTargetFile ──────────────────────────────────────────────
test("isTargetFile: CLAUDE.md → true(대소문자 무관)", () => {
  assert.equal(isTargetFile("C:/proj/CLAUDE.md"), true);
  assert.equal(isTargetFile("/home/x/claude.md"), true);
});
test("isTargetFile: AGENTS.md → true", () => {
  assert.equal(isTargetFile("/home/x/AGENTS.md"), true);
});
test("isTargetFile: 무관한 파일 → false", () => {
  assert.equal(isTargetFile("/home/x/README.md"), false);
  assert.equal(isTargetFile("/home/x/notes.txt"), false);
});

// ── evaluateWrite: 무관한 파일 = 항상 allow(과차단 방지) ────────
test("무관한 파일 대상 Write(비밀키 포함이어도) → allow(대상 아님)", () => {
  const r = evaluateWrite({ file_path: "/x/README.md", content: `api_key = ${FAKE_KEY}` }, rulesDir);
  assert.equal(r.decision, "allow");
});

// ── evaluateWrite: 비밀키 사전 차단 ──────────────────────────────
test("CLAUDE.md Write + 확정 비밀키 → deny + reason에 원문 미포함(T1)", () => {
  const content = `# 설명서\napi_key = ${FAKE_KEY}\n`;
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "deny");
  assert.ok(!r.reason.includes(FAKE_KEY), "★reason에 비밀키 원문 유출(T1 위반)");
  assert.ok(r.reason.includes("REDACTED"), "마스킹 표기 없음");
});

test("suspect 등급(generic_assignment)만 있으면 비밀키로 차단 안 함(확정만 차단)", () => {
  const content = `password = "일반텍스트값12345"\n`; // suspect 패턴에 매칭되지만 confirmed 아님
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.notEqual(r.decision, "deny");
});

// ── ★C-G2(2026-08-31 실측 발견·수정): 예시/플레이스홀더 오탐 방지 ──────
// 실제로 재현했던 결함: AWS 공식 문서가 튜토리얼 전역에서 쓰는 표준 예시 키
// (AKIAIOSFODNN7EXAMPLE)까지 '확정 비밀키'로 오탐해 정상 문서 작성을 deny로 막고 있었다.
test("★C-G2: AWS 공식 EXAMPLE 플레이스홀더 키 → allow(진짜 비밀키 아님)", () => {
  const j = (...p) => p.join("");
  const content = `# 규칙\nAWS 키 형식 예시: ${j("AK", "IA", "IOSF", "ODNN", "7", "EXAMPLE")}\n`;
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "allow");
});

test("★C-G2: x/X 반복 플레이스홀더(sk-ant-xxxx..., ghp_XXXX...) → allow", () => {
  const j = (...p) => p.join("");
  const content1 = `API 키는 ${j("sk", "-ant-", "x".repeat(24))} 형식입니다.`;
  const content2 = `${j("gh", "p_", "X".repeat(38))} 를 발급받아 넣으세요.`;
  assert.equal(evaluateWrite({ file_path: "/x/CLAUDE.md", content: content1 }, rulesDir).decision, "allow");
  assert.equal(evaluateWrite({ file_path: "/x/CLAUDE.md", content: content2 }, rulesDir).decision, "allow");
});

test("★C-G2 회귀 확인(중요): 플레이스홀더 마커 없는 진짜 형태 가짜 키는 여전히 deny", () => {
  // FAKE_KEY(=sk-ant-+A반복)엔 EXAMPLE/YOUR_HERE/REDACTED도 없고 x/X 6연속도 없다 —
  // allowlist가 과도하게 넓어져 진짜 유출까지 눈감아주면 안 된다는 걸 확인하는 음성 대조군.
  const content = `api_key = ${FAKE_KEY}\n`;
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "deny", "allowlist가 과도하게 넓어져 진짜 유출까지 통과시킴(회귀)");
});

// ── evaluateWrite: CLAUDE.md 줄수 경고/차단 ──────────────────────
test("CLAUDE.md 150줄(경고선 미만) → allow", () => {
  const content = Array.from({ length: 150 }, (_, i) => `줄 ${i}`).join("\n");
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "allow");
});

test("CLAUDE.md 250줄(200~299 구간) → ask(경고, 차단 아님)", () => {
  const content = Array.from({ length: 250 }, (_, i) => `줄 ${i}`).join("\n");
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "ask");
});

test("CLAUDE.md 320줄(상한 초과) → deny(차단)", () => {
  const content = Array.from({ length: 320 }, (_, i) => `줄 ${i}`).join("\n");
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.equal(r.decision, "deny");
});

// ── ★C-G3(2026-09-01 실측 발견·수정): 크기초과 deny가 막다른 벽이면 안 됨 ──────
// 발견: "내용을 줄여 주세요"까지만 안내하고, 이 도구 자신의 처방(treat) 명령을
// 알려주지 않아 초보자가 "뭘 어떻게 줄이나"에서 막혔음(CHECKPOINT.md C-G3).
test("★C-G3: CLAUDE.md 줄수초과 deny 안내에 처방 명령 경로가 포함됨", () => {
  const content = Array.from({ length: 320 }, (_, i) => `줄 ${i}`).join("\n");
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", content }, rulesDir);
  assert.ok(r.reason.includes("/sodam-context:treat"), "막다른 벽(치료 경로 안내 없음)");
});

// ── evaluateWrite: AGENTS.md 바이트 경고/차단 ────────────────────
test("AGENTS.md 작은 내용 → allow", () => {
  const r = evaluateWrite({ file_path: "/x/AGENTS.md", content: "짧은 내용" }, rulesDir);
  assert.equal(r.decision, "allow");
});

test("AGENTS.md 32768바이트 이상(한도) → deny", () => {
  const content = "가".repeat(11000); // 한글 1자=3바이트 → 33,000바이트
  const r = evaluateWrite({ file_path: "/x/AGENTS.md", content }, rulesDir);
  assert.equal(r.decision, "deny");
});

test("★C-G3: AGENTS.md 바이트초과 deny 안내에도 처방 명령 경로가 포함됨", () => {
  const content = "가".repeat(11000);
  const r = evaluateWrite({ file_path: "/x/AGENTS.md", content }, rulesDir);
  assert.ok(r.reason.includes("/sodam-context:treat"), "막다른 벽(치료 경로 안내 없음)");
});

test("AGENTS.md 26214~32767바이트(경고 구간) → ask", () => {
  const content = "가".repeat(9000); // 27,000바이트
  const r = evaluateWrite({ file_path: "/x/AGENTS.md", content }, rulesDir);
  assert.equal(r.decision, "ask");
});

// ── predictContent: Edit 도구 시뮬레이션 ─────────────────────────
const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-prevent-"));
const file = path.join(dir, "CLAUDE.md");

test("predictContent: Edit(old→new 단일치환) 예측 정확", () => {
  writeFileSync(file, "가나다\n일반 줄\n가나다", "utf8");
  const predicted = predictContent({ file_path: file, old_string: "일반 줄", new_string: "바뀐 줄" });
  assert.equal(predicted, "가나다\n바뀐 줄\n가나다");
});

test("predictContent: replace_all=true → 전체 치환", () => {
  writeFileSync(file, "X\nY\nX", "utf8");
  const predicted = predictContent({ file_path: file, old_string: "X", new_string: "Z", replace_all: true });
  assert.equal(predicted, "Z\nY\nZ");
});

test("predictContent: old_string이 파일에 없음 → null(예측 불가, 안전 통과)", () => {
  writeFileSync(file, "내용", "utf8");
  const predicted = predictContent({ file_path: file, old_string: "없는문자열", new_string: "x" });
  assert.equal(predicted, null);
});

test("evaluateWrite: Edit으로 비밀키 주입 시도 → deny(Edit 경로도 동일 방어)", () => {
  writeFileSync(file, "# 설명서\n기존 줄\n", "utf8");
  const r = evaluateWrite(
    { file_path: file, old_string: "기존 줄", new_string: `api_key = ${FAKE_KEY}` },
    rulesDir
  );
  assert.equal(r.decision, "deny");
  assert.ok(!r.reason.includes(FAKE_KEY), "★Edit 경로 reason에 비밀키 원문 유출(T1 위반)");
});

// ── fail-open 확인 ────────────────────────────────────────────
test("존재하지 않는 파일 + Edit 형태 입력 → allow(fail-open)", () => {
  const r = evaluateWrite(
    { file_path: path.join(dir, "__없음__.md"), old_string: "a", new_string: "b" },
    rulesDir
  );
  assert.equal(r.decision, "allow");
});

test("file_path 누락 → allow(fail-open)", () => {
  const r = evaluateWrite({ content: `api_key = ${FAKE_KEY}` }, rulesDir);
  assert.equal(r.decision, "allow");
});

test("알 수 없는 도구 입력 형태(content도 old_string도 없음) → allow", () => {
  const r = evaluateWrite({ file_path: "/x/CLAUDE.md", some_other_field: 1 }, rulesDir);
  assert.equal(r.decision, "allow");
});

// ── Windows 줄바꿈(CRLF) 파일 + 줄 끝이 LF인 Edit (실측: 설치본이 304줄 저장을 통과시킴) ──
const crlfDir = mkdtempSync(path.join(os.tmpdir(), "sdc-hook-crlf-"));
const crlfFile = (name, lines) => {
  const f = path.join(crlfDir, name);
  writeFileSync(f, lines.join("\r\n") + "\r\n", "utf8");
  return f;
};
const rows = (n, p = "r") => Array.from({ length: n }, (_, i) => p + i);

test("★우회 차단: CRLF 파일을 여러 줄 Edit로 300줄 넘기면 deny", () => {
  const f = crlfFile("CLAUDE.md", [...rows(296), "END-A", "END-B"]);
  const r = evaluateWrite({ file_path: f, old_string: "END-A\nEND-B", new_string: "END-A\n" + rows(6, "x").join("\n") + "\nEND-B" }, rulesDir);
  assert.equal(r.decision, "deny");
});

test("★우회 차단: CRLF 여러 줄 Edit(replace_all 포함)로 비밀키를 넣으면 deny + 원문 미노출", () => {
  const f = crlfFile("CLAUDE.md", ["a", "b", "c"]);
  for (const replace_all of [false, true]) {
    const r = evaluateWrite({ file_path: f, old_string: "a\nb", new_string: "a\nkey " + FAKE_KEY + "\nb", replace_all }, rulesDir);
    assert.equal(r.decision, "deny", "replace_all=" + replace_all);
    assert.ok(!r.reason.includes(FAKE_KEY));
  }
});

test("codex: CRLF 파일은 줄바꿈 바이트까지 세어 판정", () => {
  const line = "a".repeat(30); // 30바이트 + CRLF 2바이트
  const f = crlfFile("AGENTS.md", [...Array(1022).fill(line), "END-A", "END-B"]);
  const r = evaluateWrite({ file_path: f, old_string: "END-A\nEND-B", new_string: "END-A\n" + line + "\n" + line + "\nEND-B" }, rulesDir);
  assert.equal(r.decision, "deny", r.decision);
});

test("★CRLF 파일: 한 줄을 여러 줄로 바꿔 실제로 커지는 편집은 deny(새 줄도 CRLF로 계산)", () => {
  const target = "Z".repeat(100);
  const f = crlfFile("AGENTS.md", [...Array(1030).fill("a".repeat(30)), target]); // 이미 상한 초과
  const r = evaluateWrite({ file_path: f, old_string: target, new_string: "- a\n".repeat(24) + "- a" }, rulesDir);
  assert.equal(r.decision, "deny");
});

test("줄바꿈이 섞인 파일: 줄이는 편집은 막지 않고, 늘리는 편집은 deny", () => {
  const f = path.join(crlfDir, "AGENTS.md");
  writeFileSync(f, "head A\r\nhead B\r\n" + Array(1000).fill("b".repeat(36)).join("\n") + "\n", "utf8");
  assert.equal(evaluateWrite({ file_path: f, old_string: "head A\nhead B", new_string: "head AB" }, rulesDir).decision, "allow");
  assert.equal(evaluateWrite({ file_path: f, old_string: "head A\nhead B", new_string: "head A\nhead B\nmore" }, rulesDir).decision, "deny");
});

test("★줄이는 편집은 아직 상한을 넘어도 통과(긴 설명서를 고칠 수 있어야 함)", () => {
  const f = crlfFile("CLAUDE.md", [...rows(398), "DEL-A", "DEL-B"]);
  assert.equal(evaluateWrite({ file_path: f, old_string: "DEL-A\nDEL-B", new_string: "한 줄" }, rulesDir).decision, "allow");
  assert.equal(evaluateWrite({ file_path: f, content: rows(350).join("\n") }, rulesDir).decision, "allow");
  assert.equal(evaluateWrite({ file_path: f, content: rows(401).join("\n") }, rulesDir).decision, "deny", "늘리는 저장은 차단 유지");
});

test("★줄이는 편집이어도 비밀키가 있으면 deny", () => {
  const f = crlfFile("CLAUDE.md", rows(398));
  assert.equal(evaluateWrite({ file_path: f, content: "key " + FAKE_KEY }, rulesDir).decision, "deny");
});

test("찾을 수 없는 old_string은 지금처럼 통과(실제 Edit도 실패)", () => {
  const f = crlfFile("CLAUDE.md", ["a"]);
  assert.equal(evaluateWrite({ file_path: f, old_string: "없는\n글", new_string: rows(400).join("\n") }, rulesDir).decision, "allow");
});

// 실측(2026-11-27, Edit 도구 + 파일 바이트): 섞인 파일은 '파일 앞부분'에서 더 많은 줄바꿈으로 전체가 통일된다.
const mixed = (name, text) => {
  const f = path.join(crlfDir, name);
  writeFileSync(f, text, "utf8");
  return f;
};

test("★섞인 줄바꿈: CRLF가 더 많으면 전체 CRLF로 계산해 한도 초과를 막음", () => {
  const f = mixed("AGENTS.md", "x\r\n".repeat(10918) + "A\r\nB\r\nC\n");
  assert.equal(evaluateWrite({ file_path: f, old_string: "A\nB", new_string: "A\nabcdefghij\nB" }, rulesDir).decision, "deny");
});

test("섞인 줄바꿈 예측 = 실측 결과(CRLF 다수→CRLF, LF 다수·동수→LF, 앞부분 기준)", () => {
  const edit = (text) => predictContent({ file_path: mixed("CLAUDE.md", text), old_string: "A\nB", new_string: "A\nNEW\nB" });
  assert.equal(edit("h\r\nA\r\nB\r\nC\ntail\r\n"), "h\r\nA\r\nNEW\r\nB\r\nC\r\ntail\r\n");
  assert.equal(edit("h\nA\nB\ne\r\n"), "h\nA\nNEW\nB\ne\n");
  assert.equal(edit("A\r\nB\r\nc\nd\n"), "A\nNEW\nB\nc\nd\n");
  const headLf = "A\nB\n" + ("z".repeat(120) + "\n").repeat(40) + "c\r\n".repeat(90);
  assert.ok(!edit(headLf).includes("\r"), "앞부분이 LF면 전체 LF");
});

test("실측 고정: 첫 줄이 앞부분 크기보다 긴 CRLF 파일은 Edit 도구가 LF로 저장함", () => {
  const f = mixed("CLAUDE.md", "a".repeat(4200) + "\r\n" + "x\r\n".repeat(4) + "Tail\r\n");
  assert.ok(!predictContent({ file_path: f, old_string: "Tail", new_string: "Tail\none\ntwo" }).includes("\r"));
});

rmSync(crlfDir, { recursive: true, force: true });

rmSync(dir, { recursive: true, force: true });
console.log(`\n결과: ${passed} 통과 / ${failed} 실패 / 총 ${passed + failed}\n`);
if (failed > 0) process.exit(1);
