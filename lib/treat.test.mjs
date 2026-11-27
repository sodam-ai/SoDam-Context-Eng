// SoDamContext — treat.test.mjs
// 처방 라이브러리 단위 테스트. `node lib/treat.test.mjs` 로 실행.
// ★ T8 방어 검증: safe-keyword 포함 줄은 중복이어도 절대 제거하면 안 된다.

import assert from "node:assert/strict";
import { isSafeLine, generateTreatPreview, formatPreviewSummary } from "./treat.mjs";
import { verifyTreatment } from "./treat-verify.mjs";
import { countLines } from "./checkup-rules.mjs";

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

const SAFE_KW = ["금지", "never", "must", "항상", "secret", "절대", "반드시", "forbidden"];

// ── isSafeLine ────────────────────────────────────────────────
console.log("\n[isSafeLine]");

test("안전 키워드 포함 줄 → true", () => {
  assert.ok(isSafeLine("이건 절대 하면 안 됩니다", SAFE_KW));
});

test("대소문자 무관: 'NEVER' → true", () => {
  assert.ok(isSafeLine("NEVER do this", SAFE_KW));
});

test("대소문자 무관: 'Must' → true", () => {
  assert.ok(isSafeLine("Must include tests", SAFE_KW));
});

test("안전 키워드 없는 줄 → false", () => {
  assert.ok(!isSafeLine("일반적인 코딩 규칙", SAFE_KW));
});

test("빈 줄 → false", () => {
  assert.ok(!isSafeLine("", SAFE_KW));
});

test("키워드 배열 비면 → false", () => {
  assert.ok(!isSafeLine("secret key here", []));
});

// ── generateTreatPreview — 중복 제거 ─────────────────────────
console.log("\n[generateTreatPreview — 중복 제거]");

test("중복 없는 파일 → removedCount=0, safe=false (줄어들지 않음)", () => {
  const content = "줄 하나\n줄 둘\n줄 셋";
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.removedCount, 0);
  assert.equal(r.safe, false);
});

test("★안전(2026-11-26): 같은 줄이 여러 번 있어도 지우지 않고 줄 번호만 알려 줌", () => {
  const content = "중복 줄\n다른 줄\n중복 줄\n마지막";
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.proposed, content, "글자가 같다는 이유로 내용이 삭제됨");
  assert.equal(r.removedCount, 0);
  assert.equal(r.safe, false);
  assert.deepEqual(r.duplicates, [{ line: 3, firstLine: 1 }]);
});

const T3 = "```";
const REAL_DOC = [
  "# 안내", "", "## 설치", T3 + "bash", "npm install", T3, "", "## 실행", T3 + "bash", "npm install", "npm start", T3, "",
  "## 표1", "| 이름 | 설명 |", "|---|---|", "| a | b |", "", "## 표2", "| 이름 | 설명 |", "|---|---|", "| c | d |", "",
  "### 웹", "- 확인:", "  - 화면 열기", "### 앱", "- 확인:", "  - 화면 열기", "", "", "", "끝", "",
].join("\n");
const nonBlank = (s) => s.split("\n").filter((l) => l.trim() !== "");

test("★회귀(실측 손상 사례): 코드블록 표시·명령·표 머리줄·다른 항목의 절차가 한 줄도 사라지지 않음", () => {
  const r = generateTreatPreview(REAL_DOC, SAFE_KW);
  assert.deepEqual(nonBlank(r.proposed), nonBlank(REAL_DOC));
  assert.equal(r.removedCount, 0);
});

test("중복 안내는 코드블록 안·표·구분선을 빼고 줄 번호만(내용 없음 — T1)", () => {
  const r = generateTreatPreview(REAL_DOC, SAFE_KW);
  assert.deepEqual(r.duplicates, [{ line: 28, firstLine: 25 }, { line: 29, firstLine: 26 }]);
  const secret = "OPENAI_API_KEY=sk-test-FAKE1234\n다른 줄\nOPENAI_API_KEY=sk-test-FAKE1234";
  const s = generateTreatPreview(secret, SAFE_KW);
  assert.ok(!JSON.stringify([s.duplicates, s.removedItems]).includes("FAKE1234"), "중복·삭제 정보에 원문이 담김");
});

test("코드블록 안의 빈 줄은 그대로(닫히지 않은 코드블록 뒤도 손대지 않음)", () => {
  const closed = T3 + "py\na\n\n\n\n\nb\n" + T3 + "\n";
  assert.equal(generateTreatPreview(closed, SAFE_KW).proposed, closed);
  const open = T3 + "\na\n\n\n\nb\n";
  assert.equal(generateTreatPreview(open, SAFE_KW).proposed, open);
});

test("들여쓴 코드·<pre>·문서 머리말(---) 안의 빈 줄은 그대로", () => {
  for (const doc of ["설명\n\n    a = 1\n\n\n\n    b = 2\n", "<pre>\na\n\n\n\nb\n</pre>\n", "---\nk: |\n  a\n\n\n\n  b\n---\n본문\n"]) {
    assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc, doc);
  }
});

test("파일 끝의 빈 줄도 그대로(LF·CRLF)", () => {
  for (const doc of ["a\n\n\n", "a\r\n\r\n\r\n\r\n"]) assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc);
});

// ── ★ T8 방어 검증 (핵심 안전 요구사항) ──────────────────────
console.log("\n[generateTreatPreview — ★T8: safe-keyword 줄 보존]");

test("★T8: safe-keyword 줄은 중복이어도 보존", () => {
  // '절대' 키워드 포함 — 중복이어도 제거하면 안 됨
  const content = "절대 하면 안 됨\n다른 줄\n절대 하면 안 됨";
  const r = generateTreatPreview(content, SAFE_KW);
  // safe-keyword 줄은 중복 판정에서 제외 → 모두 proposed에 있어야 함
  const proposedLines = r.proposed.split("\n");
  const safeLineCount = proposedLines.filter((l) => isSafeLine(l, SAFE_KW)).length;
  assert.equal(safeLineCount, 2, `safe-keyword 줄이 ${2 - safeLineCount}개 제거됨 — T8 위반`);
});

test("★T8: 'never' 포함 줄 보존", () => {
  const content = "never hardcode secrets\n일반 줄\nnever hardcode secrets";
  const r = generateTreatPreview(content, SAFE_KW);
  const proposedLines = r.proposed.split("\n");
  const neverLines = proposedLines.filter((l) => l.toLowerCase().includes("never")).length;
  assert.equal(neverLines, 2, `never 줄이 제거됨 — T8 위반`);
});

test("★T8: safe-keyword 줄만 있는 파일 → 아무것도 제거 안 함", () => {
  const content = "항상 테스트를 먼저\n반드시 백업 후\n절대 삭제 금지";
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.removedCount, 0);
});

// ── generateTreatPreview — 빈 줄 ────────────────────────────
console.log("\n[generateTreatPreview — 빈 줄]");

test("★회귀: 연속 2줄 빈 줄 → 그대로 유지", () => {
  const content = "줄 A\n\n\n줄 B";  // 빈 줄 정확히 2개
  const r = generateTreatPreview(content, SAFE_KW);
  const proposedLines = r.proposed.split("\n");
  const blankCount = proposedLines.filter((l) => l.trim() === "").length;
  assert.equal(blankCount, 2, `빈 줄 2개가 압축돼 ${blankCount}개가 됨 — 문서화된 "3개 이상만 압축" 위반`);
});

test("연속 3줄 이상 빈 줄도 그대로 → shrunk=false, safe=false", () => {
  const content = "줄 A\n\n\n\n\n줄 B";
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.proposed, content);
  assert.equal(r.shrunk, false);
  assert.equal(r.safe, false);
});

// ── generateTreatPreview — 반환값 구조 ───────────────────────
console.log("\n[generateTreatPreview — 반환값 구조]");

test("반환값에 필수 필드 7개 있음", () => {
  const r = generateTreatPreview("테스트", SAFE_KW);
  const required = ["proposed", "originalLines", "proposedLines", "removedCount", "removedItems", "shrunk", "safe"];
  for (const field of required) {
    assert.ok(field in r, `필드 누락: ${field}`);
  }
});

test("harnessAvailable 필드 있음 (boolean)", () => {
  const r = generateTreatPreview("테스트", SAFE_KW);
  assert.ok("harnessAvailable" in r);
  assert.equal(typeof r.harnessAvailable, "boolean");
});

test("safe === shrunk (fail-safe: 작아져야만 적용)", () => {
  const content = "줄\n\n\n\n줄";  // 빈 줄 정리 → shrunk
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.safe, r.shrunk);
});

// ── generateTreatPreview — originalLines/proposedLines = countLines() 일치 ──
// ★회귀(7eb8497): 트레일링 개행 파일에서 split("\n").length가 만드는 빈 요소를
// 그대로 세어 checkup-rules.mjs의 countLines()(공식 기준)보다 항상 1 더 많이 보고했다.
console.log("\n[generateTreatPreview — checkup-rules.countLines()와 표시값 일치]");

test("★회귀: 트레일링 개행 파일 → originalLines가 countLines()와 일치", () => {
  const content = "줄 A\n줄 B\n줄 C\n"; // 개행으로 끝남 — split("\n")은 4개(마지막 "")를 만듦
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.originalLines, countLines(content), "originalLines가 countLines() 기준과 어긋남(off-by-one 재발)");
});

test("★회귀: 트레일링 개행 없는 파일 → originalLines가 countLines()와 일치", () => {
  const content = "줄 A\n줄 B\n줄 C"; // 개행 없이 끝남
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.originalLines, countLines(content));
});

test("★회귀: proposedLines도 countLines(proposed)와 일치", () => {
  const content = "줄 A\n\n\n\n마지막\n"; // 트레일링 개행
  const r = generateTreatPreview(content, SAFE_KW);
  assert.equal(r.proposedLines, countLines(r.proposed), "proposedLines가 countLines(proposed)와 어긋남(off-by-one 재발)");
});

// ── formatPreviewSummary ──────────────────────────────────────
console.log("\n[formatPreviewSummary]");

test("safe=false → '작아지지 않아요' 메시지 반환", () => {
  const summary = formatPreviewSummary({ safe: false });
  assert.ok(summary.includes("작아지지"), `예상 메시지 없음: '${summary}'`);
});

test("safe=true → 줄 수 변화 포함한 요약 반환", () => {
  const preview = {
    safe: true,
    originalLines: 100,
    proposedLines: 80,
    removedCount: 20,
    removedItems: [],
  };
  const summary = formatPreviewSummary(preview);
  assert.ok(summary.includes("100"), "원본 줄 수 없음");
  assert.ok(summary.includes("80"), "처방 후 줄 수 없음");
});

test("safe=true, 제거 항목 있으면 목록에 포함", () => {
  const preview = {
    safe: true,
    originalLines: 10,
    proposedLines: 9,
    removedCount: 1,
    removedItems: [{ lineNum: 5, rule: "duplicate", content: "중복 줄입니다" }],
  };
  const summary = formatPreviewSummary(preview);
  assert.ok(summary.includes("5"), "줄 번호 없음");
  assert.ok(summary.includes("duplicate"), "규칙 이름 없음");
});

test("★불변 조건: 빈 줄이 아닌 줄이 하나라도 달라지면 검증 실패(안전 키워드가 아니어도)", () => {
  const original = "첫 줄\n둘째 줄\n\n\n\n끝";
  assert.equal(verifyTreatment(original, "첫 줄\n둘째 줄\n\n끝", SAFE_KW).safe, true);
  for (const bad of ["첫 줄\n\n끝", "첫 줄\n둘째 줄!\n\n끝", "둘째 줄\n첫 줄\n\n끝"]) {
    const v = verifyTreatment(original, bad, SAFE_KW);
    assert.equal(v.safe, false, bad);
    assert.equal(v.contentPreserved, false, bad);
  }
});

test("목록 항목에서 시작하는 코드블록 안의 빈 줄도 그대로, 그 뒤 코드블록도 보호", () => {
  const T = "```";
  const doc = "- " + T + "python\n  a=1\n\n\n\n  b=2\n  " + T + "\n끝\n\n" + T + "\nx\n\n\n\ny\n" + T + "\n";
  assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc);
});

test("코드블록 짝이 맞지 않으면 파일 전체를 손대지 않음(애매하면 안 바꿈)", () => {
  const doc = "앞\n\n\n\n뒤\n```\n닫히지 않음\n";
  assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc);
});

test("전각 공백·줄바꿈 없는 공백만 있는 줄은 '빈 줄'이 아님", () => {
  const doc = "Title\n　\n\n\n---\n \nbody\n";
  assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc);
  assert.equal(verifyTreatment("a\n　\n\n\n\nb", "a\n\nb", SAFE_KW).safe, false);
});

// ── 2026-11-27 독립 검토(Codex)에서 재현된 사례 ──────────────
const Q3 = "```";
test("★회귀: 코드블록 안의 가짜 닫는 줄(목록·인용·4칸 들여쓰기) 뒤 빈 줄도 지우지 않음", () => {
  for (const fake of ["- ", "> ", "    "]) {
    const doc = Q3 + "text\n" + fake + Q3 + "\nfirst\n\n\n\nlast\n" + fake + Q3 + "text\n" + Q3 + "\n";
    assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc, JSON.stringify(fake));
  }
});

test("★회귀: 여러 줄로 나뉜 <pre 태그 안의 빈 줄도 그대로", () => {
  const doc = '<pre\nclass="log">\nfirst\n\n\n\nlast\n</pre>\n';
  assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc);
});

test("★회귀: 줄바꿈 없이 끝나는 CRLF 파일의 끝 빈 줄은 홀로 남는 CR을 만들지 않음", () => {
  for (const doc of ["Alpha\r\n\r\n\r\n  ", "Alpha\n\n\n\n  "]) {
    const r = generateTreatPreview(doc, SAFE_KW);
    assert.equal(r.proposed, doc);
    assert.ok(!/\r(?!\n)/.test(r.proposed));
  }
});

test("★회귀: 공백+탭 들여쓰기(탭은 4칸 자리까지)도 들여쓴 코드로 보고 그대로", () => {
  for (const pad of [" \t", "  \t", "   \t"]) {
    const doc = pad + "first\n\n\n\n" + pad + "last\n";
    assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc, JSON.stringify(pad));
  }
});

test("★회귀: <? 로 시작하는 원본 블록, +++ 같은 머리말 형식 안의 빈 줄도 그대로", () => {
  for (const doc of [
    '<?sample value="first\n\n\n\nlast"?>\n',
    '+++\nsummary = """\nfirst\n\n\n\nlast\n"""\n+++\n',
    ';;;\n"a": "first\n\n\n\nlast"\n;;;\n',
    '{\n"a": 1\n\n\n\n}\n',
  ]) {
    assert.equal(generateTreatPreview(doc, SAFE_KW).proposed, doc, doc);
  }
});

// ── 2026-11-27 결정: 빈 줄 자동 정리 끔 ─────────────────────
test("★처방은 어떤 입력도 바꾸지 않음(빈 줄 포함, CR만 쓰는 줄바꿈이 섞여도)", () => {
  const docs = [
    "a\n\n\n\n\nb", "a\r\n\r\n\r\n\r\nb\r\n", "", "\n\n\n\n",
    "Intro\r\r    first\r\n\n\n\n\r    last\n",
    "---\rnotes: |+\r    first\r\n\n\n\n  last\r\n---\n",
  ];
  for (const doc of docs) {
    const r = generateTreatPreview(doc);
    assert.equal(r.proposed, doc, JSON.stringify(doc));
    assert.equal(r.removedCount, 0);
    assert.deepEqual(r.removedItems, []);
    assert.equal(r.safe, false);
  }
});

test("★회귀: 목록 안의 탭 들여쓰기 일반 글도 반복 줄로 알려 줌", () => {
  const doc = "- Deployment\n\n \tRepeat this instruction.\n\n \tRepeat this instruction.\n";
  assert.deepEqual(generateTreatPreview(doc).duplicates, [{ line: 5, firstLine: 3 }]);
});

// ── 결과 출력 ─────────────────────────────────────────────────
console.log(`\n결과: ${passed} 통과 / ${failed} 실패 / 총 ${passed + failed}\n`);
if (failed > 0) process.exit(1);
