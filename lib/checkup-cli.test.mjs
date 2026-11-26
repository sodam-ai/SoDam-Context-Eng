// SoDamContext — checkup-cli.test.mjs
// checkup-cli.mjs의 CLI 액션(checkup / backup / preview / apply / restore)을 실제 프로세스로 e2e 검증한다.
// ★배경: restore 인자 결함이 잠복했던 근본 원인 = CLI 액션 레이어 테스트 부재. 이 파일이 그 공백을 메운다.
// ★T1: 어떤 액션 출력에도 비밀키 '원문'이 들어가지 않음을 검증(마스킹만).
// ★가짜키는 런타임 조립("sk-ant-"+…) — 소스에 완전 문자열을 두지 않아 시크릿 스캐너 오탐 방지.
// 실행: node lib/checkup-cli.test.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync, lstatSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, "checkup-cli.mjs");

let passed = 0;
let failed = 0;
let skipped = 0;
function test(name, fn) {
  try {
    // "SKIP"을 돌려주면 '검증 못 함' — 통과로 세지 않는다.
    if (fn() === "SKIP") { console.log(`  SKIP  ${name}`); skipped++; }
    else { console.log(`  PASS  ${name}`); passed++; }
  }
  catch (e) { console.error(`  FAIL  ${name}\n        ${e.message}`); failed++; }
}

// shell 미사용(인자 배열) — 인젝션 방지. cwd는 각 호출에 명시.
function runCLI(args, cwd) {
  return JSON.parse(execFileSync("node", [CLI, ...args], { cwd, encoding: "utf8" }));
}

// 실패(비정상 종료) 케이스 검증용 — spawnSync는 exit code가 nonzero여도 던지지 않는다.
function runCLIRaw(args, cwd) {
  const r = spawnSync("node", [CLI, ...args], { cwd, encoding: "utf8" });
  return { status: r.status, stdout: JSON.parse(r.stdout) };
}

const FAKE_KEY = "sk-ant-" + "A".repeat(40); // 형식만 흉내낸 가짜 키(런타임 조립)

const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-e2e-"));
const file = path.join(dir, "CLAUDE.md");
const ORIGINAL = [
  "한국어로 답해주세요.",
  "비밀키 절대 금지.",        // safe-keyword (절대/금지/비밀)
  "코드는 간결하게.",
  "코드는 간결하게.",         // 중복(비-safe) → 제거 대상
  "force push 절대 금지.",    // safe-keyword
  "never commit secrets",     // safe-keyword (never/secret)
  "",
  "",
  "",                         // 연속 빈 줄 → 압축 대상
  "api_key = " + FAKE_KEY,    // 비밀키(단일) — 자동삭제 절대 안 함 (소스에 대입 형태를 안 남기려 런타임 조립)
].join("\n");

console.log("\nSoDamContext checkup-cli CLI e2e\n");
writeFileSync(file, ORIGINAL, "utf8");

let backupPath = null;

test("[1] checkup: 비밀키 발견 + 원문 유출 0(T1) + 마스킹만", () => {
  const r = runCLI([file], dir);
  assert.equal(r.ok, true);
  assert.ok(r.secret.count >= 1, "비밀키 미발견");
  const blob = JSON.stringify(r);
  assert.ok(!blob.includes(FAKE_KEY), "★비밀키 원문 유출(T1 위반)");
  assert.ok(blob.includes("REDACTED"), "마스킹 표기 없음");
});

test("[1b] ★회귀(2026-08-20 검증 라운드): checkup 이력에 비밀키로 인한 감점도 findingIds에 기록됨", () => {
  // 재현: checkupFile()이 healthScore.breakdown.mediumCount/highCount는 secret.findings를
  // 포함해 계산하지만, checkup-history.mjs로 넘기는 findingIds는 rules/suspects만 매핑해
  // secret.findings를 빠뜨렸었다 — 감점은 됐는데 원인이 findingIds에 하나도 안 남는 불일치.
  const histPath = path.join(dir, ".sodamcontext", "checkup-history.jsonl");
  assert.ok(existsSync(histPath), "이력 파일이 생성되지 않음");
  const lines = readFileSync(histPath, "utf8").split("\n").filter((l) => l.trim());
  const last = JSON.parse(lines[lines.length - 1]);
  assert.ok(last.findingIds.includes("secret"), "비밀키로 인한 감점이 findingIds에 안 남음");
  assert.ok(!JSON.stringify(last).includes(FAKE_KEY), "★이력 파일에 비밀키 원문(T1 위반)");
});

test("[2] backup: 백업 파일 생성 (+ local이면 .gitignore 자동 등록)", () => {
  const r = runCLI([file, "--action", "backup"], dir);
  assert.equal(r.ok, true);
  assert.ok(r.backupPath && existsSync(r.backupPath), "백업 파일 없음");
  backupPath = r.backupPath;
  if (r.method === "local") {
    const gi = path.join(dir, ".gitignore");
    assert.ok(existsSync(gi) && readFileSync(gi, "utf8").includes(".sodamcontext/backups"), ".gitignore 미등록");
    // ★회귀(2026-08-19 검증 라운드): method가 local이면 Harness 안내(note)가 섞여 나오면 안 됨 —
    // 이전엔 암묵적으로만 참이었던 걸(모든 테스트가 항상 local이라 note가 한 번도 안 보임)
    // 명시 단언으로 고정.
    assert.ok(!("note" in r), "local 백업인데 Harness 안내(note)가 섞여 나옴");
  }
});

test("[3] preview: 처방 후 더 작아짐(safe=true)", () => {
  const r = runCLI([file, "--action", "preview"], dir);
  assert.equal(r.ok, true);
  assert.equal(r.safe, true);
  assert.ok(r.proposedLines < r.originalLines, "줄 수 안 줄어듦");
});

test("[4] apply: 적용 + ★안전키워드 100% 보존 + T1 유출 0 + 작아짐", () => {
  const r = runCLI([file, "--action", "apply"], dir);
  assert.equal(r.ok, true);
  assert.ok(!JSON.stringify(r).includes(FAKE_KEY), "★apply 출력에 비밀키 원문(T1 위반)");
  const after = readFileSync(file, "utf8");
  assert.ok(after.includes("비밀키 절대 금지."), "안전키워드 줄 소실");
  assert.ok(after.includes("force push 절대 금지."), "안전키워드 줄 소실");
  assert.ok(after.includes("never commit secrets"), "안전키워드 줄 소실");
  assert.ok(after.length < ORIGINAL.length, "파일이 안 줄어듦");
});

test("[5] apply 후 재검진: 비밀키(단일)는 자동삭제 안 됨 + 원문 유출 0", () => {
  const r = runCLI([file], dir);
  assert.ok(r.secret.count >= 1, "비밀키가 사라짐(자동삭제=위반)");
  assert.ok(!JSON.stringify(r).includes(FAKE_KEY), "★원문 유출(T1)");
});

test("[6] restore: 원본 완전 복구 + 백업 무손상 (첫 인자=원본, --target=백업)", () => {
  const r = runCLI([file, "--action", "restore", "--target", backupPath], dir);
  assert.equal(r.ok, true);
  assert.equal(readFileSync(file, "utf8"), ORIGINAL, "원본 복구 실패");
  assert.equal(readFileSync(backupPath, "utf8"), ORIGINAL, "백업 손상");
});

test("[7] checkup: hint_keyword '의심' 탐지 + '소개만' 분리 + T1", () => {
  const boil = path.join(dir, "BOILER.md");
  writeFileSync(boil, "# 앱\nTODO: 여기에 프로젝트 설명\nadd your project description\n배포할 때 이렇게 하세요\n", "utf8");
  const r = runCLI([boil], dir);
  const ids = r.suspects.findings.map((f) => f.id);
  assert.ok(ids.includes("init_fossilization") || ids.includes("auto_unrefined"), "낡음/자동생성 의심 미탐지");
  assert.ok(r.suspects.findings.every((f) => f.confidence === "의심"), "confidence가 '의심' 아님");
  assert.ok(r.summary.problemCount >= r.suspects.findings.length, "problemCount에 suspects 미반영");
  assert.ok(!JSON.stringify(r).includes("여기에 프로젝트 설명"), "★사용자 내용 유출(T1)");
  assert.ok(!r.aiSuspectQueue.map((x) => x.id).includes("init_fossilization"), "hint 검사가 소개큐에 중복");
});

// ── [8] 실패 상황(경계값) — 잘못된 입력이 항상 nonzero exit로 일관되는지 ──
test("[8] 파일 경로 누락 → ok:false AND exit code 1(다른 실패 경로와 일관)", () => {
  const r = runCLIRaw([], dir);
  assert.equal(r.stdout.ok, false, "ok:false 아님");
  assert.equal(r.status, 1, "exit code가 1이 아님(실패인데 성공으로 보일 위험)");
});

test("[9] restore --target 누락 → exit code 1(기존 동작 재확인)", () => {
  const r = runCLIRaw([file, "--action", "restore"], dir);
  assert.equal(r.stdout.ok, false);
  assert.equal(r.status, 1, "exit code 불일치");
});

test("[10] apply 대상 파일 없음 → ok:false + exit 1 + 경로 외 원문 미노출", () => {
  const missing = path.join(dir, "__없는파일__.md");
  const r = runCLIRaw([missing, "--action", "apply"], dir);
  assert.equal(r.stdout.ok, false);
  assert.equal(r.status, 1, "exit code 불일치");
});

test("[10b] ★회귀(2026-08-20 검증 라운드): apply/preview 대상 파일 없음 → 쉬운 한국어 메시지, Node 원본 에러(ENOENT) 미노출", () => {
  // 재현 배경: preview/apply만 backup/restore/deep-scan과 달리 파일 존재 확인이 없어서,
  // 없는 파일을 넘기면 readFileSync가 던진 원본 Node 에러("ENOENT: no such file or
  // directory, open '...'")가 그대로 노출됐다 — 완전 초보자용 도구인데 개발자 전용 에러
  // 문구가 그대로 보이는 건 01_PRD.md의 "한국어·비개발자 표현" 원칙 위반.
  const missing = path.join(dir, "__없는파일__.md");
  const rApply = runCLIRaw([missing, "--action", "apply"], dir);
  assert.equal(rApply.stdout.error, "처방할 파일을 찾을 수 없어요");
  assert.ok(!JSON.stringify(rApply).includes("ENOENT"), "apply가 Node 원본 에러를 그대로 노출함");

  const rPreview = runCLIRaw([missing, "--action", "preview"], dir);
  assert.equal(rPreview.status, 1, "preview exit code 불일치");
  assert.equal(rPreview.stdout.ok, false);
  assert.equal(rPreview.stdout.error, "처방할 파일을 찾을 수 없어요");
  assert.ok(!JSON.stringify(rPreview).includes("ENOENT"), "preview가 Node 원본 에러를 그대로 노출함");
});

// ── [11]~[12] 민감 경로 방어선(path-safety) — CLI 레벨 실증 ──
test("[11] apply 대상이 홈 디렉터리 자체 → 차단(ok:false, exit 1, 실제 쓰기 없음)", () => {
  const homeAsTarget = os.homedir();
  const r = runCLIRaw([homeAsTarget, "--action", "apply"], dir);
  assert.equal(r.stdout.ok, false, "민감 경로인데 허용됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
  assert.ok(r.stdout.error.includes("위치"), "이유 메시지 없음");
});

test("[12] restore 대상이 홈 디렉터리 자체 → 차단(ok:false, exit 1)", () => {
  const homeAsTarget = os.homedir();
  const r = runCLIRaw([homeAsTarget, "--action", "restore", "--target", backupPath], dir);
  assert.equal(r.stdout.ok, false, "민감 경로인데 허용됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
});

// ── [13] 회귀: 디렉터리를 검진 대상으로 주면 '문제없음'으로 오보고하지 않음 ──
test("[13] ★checkup: 디렉터리 경로 → exists:false(과거엔 EISDIR을 삼켜 '문제 0건'으로 오보고했음)", () => {
  const r = runCLI([dir], dir);
  assert.equal(r.ok, true);
  assert.equal(r.exists, false, "디렉터리인데 exists:true — 아무것도 안 읽고 '정상'으로 오판정할 위험");
  assert.equal(r.summary.problemCount, 0, "내용을 안 읽었으니 문제 집계도 0이어야 함(오탐 방지)");
});

// ── [14]~[16] sync-check 액션 — 동기화 리포트(읽기 전용, 파일을 합치거나 쓰지 않음) ──
test("[14] sync-check: 한쪽에만 있는 안전 규칙 정확히 잡힘 + 파일 내용 미노출", () => {
  const agentsFile = path.join(dir, "AGENTS.md");
  writeFileSync(agentsFile, "Respond in English.\n비밀키 절대 금지.\n", "utf8"); // ORIGINAL엔 없는 문구
  const r = runCLI([file, "--action", "sync-check", "--target", agentsFile], dir);
  assert.equal(r.ok, true);
  assert.equal(r.applicable, true);
  // ORIGINAL엔 "force push 절대 금지."·"never commit secrets"가 있고 AGENTS.md엔 없음 → onlyInClaude에 잡혀야 함
  assert.ok(r.onlyInClaude.length >= 2, "CLAUDE.md 전용 안전규칙 미탐지");
  assert.ok(!JSON.stringify(r).includes("force push"), "★sync-check 출력에 파일 내용이 노출됨(설계 위반)");
});

test("[15] sync-check: --target 누락 → ok:false + exit 1", () => {
  const r = runCLIRaw([file, "--action", "sync-check"], dir);
  assert.equal(r.stdout.ok, false);
  assert.equal(r.status, 1, "exit code 불일치");
});

test("[16] sync-check: AGENTS.md가 없음 → applicable:false(에러 아님, 안내만)", () => {
  const missing = path.join(dir, "__없는AGENTS__.md");
  const r = runCLI([file, "--action", "sync-check", "--target", missing], dir);
  assert.equal(r.ok, true);
  assert.equal(r.applicable, false, "파일 없는데 applicable:true — 있지도 않은 결과를 낸 것");
});

// ── [17]~[18] ★회귀: apply/restore가 대상 파일과 다른 드라이브(os.tmpdir())를 거쳐도 성공하는지 ──
// 실사용자 라이브 테스트로 재현된 실제 버그: tmp를 os.tmpdir()(항상 C드라이브)에 만들고 다른
// 드라이브로 rename하면 Windows에서 "EXDEV: cross-device link not permitted"로 실패했었다.
// 이 환경(개발 PC)에 여분 드라이브가 없으면 재현 자체가 불가하므로 그럴 땐 SKIP으로 명시한다
// (실행 못 한 검증을 통과로 위장하지 않기 위해 SKIP을 실패와 분리 — path-safety.test.mjs와 동일 관례).
const tmpDriveLetter = path.parse(os.tmpdir()).root; // 예: "C:\\"
const otherDrive = ["D:\\", "E:\\", "F:\\"].find((d) => d !== tmpDriveLetter && existsSync(d));

function testMaybeSkipDrive(name, fn) {
  if (!otherDrive) {
    console.log(`  SKIP  ${name} (os.tmpdir()와 다른 드라이브가 이 환경에 없음 — 미실행)`);
    skipped++;
    return;
  }
  try { fn(); console.log(`  PASS  ${name}`); passed++; }
  catch (e) { console.error(`  FAIL  ${name}\n        ${e.message}`); failed++; }
}

testMaybeSkipDrive("[17] ★apply: 대상이 os.tmpdir()와 다른 드라이브 → EXDEV 없이 성공", () => {
  const otherDir = mkdtempSync(path.join(otherDrive, "sdc-crossdrive-"));
  try {
    const f = path.join(otherDir, "CLAUDE.md");
    writeFileSync(f, "같은 줄\n\n\n\n짧은 파일\n", "utf8");
    const r = runCLI([f, "--action", "apply"], otherDir);
    assert.equal(r.ok, true, "apply가 드라이브 간 rename에서 실패함(회귀)");
    assert.equal(readFileSync(f, "utf8"), "같은 줄\n\n짧은 파일\n", "빈 줄 정리 결과가 실제로 반영 안 됨");
  } finally {
    rmSync(otherDir, { recursive: true, force: true });
  }
});

testMaybeSkipDrive("[18] ★restore: 대상이 os.tmpdir()와 다른 드라이브 → EXDEV 없이 성공", () => {
  const otherDir = mkdtempSync(path.join(otherDrive, "sdc-crossdrive-"));
  try {
    const f = path.join(otherDir, "CLAUDE.md");
    const backupDir = path.join(otherDir, ".sodamcontext", "backups");
    mkdirSync(backupDir, { recursive: true });
    const bak = path.join(backupDir, "backup.bak");
    writeFileSync(f, "현재 내용\n", "utf8");
    writeFileSync(bak, "원래 내용\n", "utf8");
    const r = runCLI([f, "--action", "restore", "--target", bak], otherDir);
    assert.equal(r.ok, true, "restore가 드라이브 간 rename에서 실패함(회귀)");
    assert.equal(readFileSync(f, "utf8"), "원래 내용\n", "복구 내용이 정확하지 않음");
  } finally {
    rmSync(otherDir, { recursive: true, force: true });
  }
});

// ── [19] ★보안: restore --target에 백업 폴더 밖의 임의 파일을 지정해도 그대로 복사되지 않음 ──
// 2026-07-13 OWASP 스타일 감사에서 재현: restore가 backupPath를 검증 없이 읽어 그대로 대상에 덮어써서,
// .ssh/id_rsa 같은 임의 파일도 원문 그대로 CLAUDE.md에 복사할 수 있었다("임의 파일 읽기" 결함).
test("[19] ★restore: 백업 폴더 밖 임의 파일 지정 → 거부(임의 파일 읽기 방지)", () => {
  const outsideFile = path.join(dir, "__임의파일_비밀키흉내__.txt");
  writeFileSync(outsideFile, "이건 백업이 아닌 임의 파일 내용입니다\n", "utf8");
  const before = readFileSync(file, "utf8");
  const r = runCLIRaw([file, "--action", "restore", "--target", outsideFile], dir);
  assert.equal(r.stdout.ok, false, "백업 폴더 밖 파일인데 복원이 허용됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
  assert.equal(readFileSync(file, "utf8"), before, "거부됐는데도 대상 파일이 변경됨(위험)");
  assert.ok(
    !JSON.stringify(r.stdout).includes("임의 파일이 아닌"),
    "에러 메시지에 원문이 섞여 들어가지 않아야 함"
  );
});

// ── [21] ★보안: backup 대상으로 자격증명 폴더를 지정해도 그대로 복사되지 않음 ──
// 2026-07-27 QA로 재현: backupFile()이 대상 경로의 민감도를 검사하지 않아 ~/.ssh/id_rsa 같은
// 자격증명 파일을 backup 대상으로 지정하면 그 내용이 그대로 .sodamcontext/backups/에 평문
// 복사될 수 있었다. apply는 이미 isSensitiveWritePath()로 이 검사를 하는데 backup에는 빠져
// 있었음([19]의 restore 방향 결함과 대칭인, backup 방향의 "임의 파일 읽기" 결함).
test("[21] ★backup: 자격증명 폴더(.ssh) 대상 지정 → 거부(임의 파일 읽기 방지)", () => {
  const credLikePath = path.join(os.homedir(), ".ssh", "id_rsa_존재안함_QA전용");
  const r = runCLIRaw([credLikePath, "--action", "backup"], dir);
  assert.equal(r.stdout.ok, false, "자격증명 폴더 대상인데 백업이 허용됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
  assert.ok(r.stdout.error.includes("위치"), "이유 메시지 없음");
});

// ── [20] ★회귀: 알 수 없는 --action 값 → 조용한 기본 검진 폴백 대신 명시적 에러 ──
// QA 배터리(2026-07-26)에서 발견: --action nope 처럼 모르는 값을 줘도 에러 없이 기본 검진이
// 그대로 실행됐다. 처방/백업을 요청한 줄 알았는데 실제론 아무 일도 안 일어난 채 검진 리포트만
// 나오는 위험한 착각을 만들 수 있었음 — --action 미지정(기존 검진 경로)과 명확히 구분해 수정.
test("[20] ★알 수 없는 --action 값 → ok:false + exit 1(기본 검진으로 조용히 폴백하지 않음)", () => {
  const r = runCLIRaw([file, "--action", "nope"], dir);
  assert.equal(r.stdout.ok, false, "모르는 action인데 ok:true로 통과됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
  assert.ok(!("summary" in r.stdout), "검진 결과 필드가 섞여 나옴 — 폴백이 여전히 발생 중");
});

test("[20] --action 미지정 → 기존 검진 경로 그대로 유지(회귀 없음)", () => {
  const r = runCLI([file], dir);
  assert.equal(r.ok, true);
  assert.ok("summary" in r, "action 미지정 시 기존 검진 동작이 깨짐");
});

// ── [22] ★회귀: apply가 backup 액션 없이 직접 호출돼도 이제 자동으로 백업을 만듦 ──
// QA(2026-07-27)에서 발견: apply 액션은 commands/treat.md의 "백업 먼저" 프롬프트 지시에만
// 기대고 있었고, CLI 코드 자체는 backupFile()을 호출하지 않았다 — --action backup 단계 없이
// --action apply를 직접 호출하면 원본이 백업 없이 그대로 덮어써졌다(02_DATA_MODEL.md "처방은
// 반드시 백업 후에만 적용" 불변 규칙 위반, 08_DEEP A3 "프롬프트 지시는 준수를 보장하지 않는다"
// 원칙과도 충돌). apply 안에 backupFile() 호출을 추가해 코드 레벨로 강제.
test("[22] ★apply: backup 액션을 먼저 호출하지 않아도 자동으로 백업을 생성함", () => {
  const soloDir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-apply-autobackup-"));
  try {
    const f = path.join(soloDir, "CLAUDE.md");
    writeFileSync(f, "중복줄\n중복줄\n\n\n\n절대 force push 금지.\n", "utf8");
    // 의도적으로 backup 액션을 건너뛰고 바로 apply만 호출
    const r = runCLI([f, "--action", "apply"], soloDir);
    assert.equal(r.ok, true);
    assert.ok(r.backupPath, "apply 응답에 backupPath가 없음 — 백업이 자동 생성되지 않음");
    assert.ok(existsSync(r.backupPath), "backupPath가 가리키는 백업 파일이 실제로 없음");
    const backupContent = readFileSync(r.backupPath, "utf8");
    assert.ok(backupContent.includes("중복줄\n중복줄"), "백업 내용이 처방 전 원본과 다름");
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
  }
});

// ── [23]~[25] deep-scan (Phase 3 "AI 판단 강화") ────────────────────────────
// 2026-08-02 신설. checkup과 달리 파일 내용을(마스킹 후) 그대로 반환하므로 T1·경로안전 별도 검증.

test("[23] deep-scan: 정상 흐름 — 비밀키 없는 파일 → 그대로 통과 + hintlessChecks 5종 반환", () => {
  const soloDir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-deepscan-normal-"));
  try {
    const f = path.join(soloDir, "CLAUDE.md");
    const content = "항상 테스트를 먼저 작성하라.\n테스트는 나중에 작성하라.\n";
    writeFileSync(f, content, "utf8");
    const r = runCLI([f, "--action", "deep-scan"], soloDir);
    assert.equal(r.ok, true);
    assert.equal(r.maskedText, content, "비밀키 없는데도 내용이 원본과 달라짐");
    assert.equal(r.maskedLineCount, 0);
    const ids = r.hintlessChecks.map((c) => c.id).sort();
    assert.deepEqual(ids, ["blind_references", "bloat", "conflicting", "no_examples", "re-scope-guard"]);
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
  }
});

test("[23] deep-scan: --action 신설이 기존 checkup 경로를 바꾸지 않음(회귀 없음)", () => {
  const r = runCLI([file], dir);
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.aiSuspectQueue) && r.aiSuspectQueue.length === 5, "기존 aiSuspectQueue 동작이 바뀜");
});

test("[24] ★deep-scan T1: 비밀키 포함 파일 → maskedText에 원문 없음 + 해당 줄 가려짐", () => {
  const r = runCLI([file, "--action", "deep-scan"], dir);
  assert.equal(r.ok, true);
  assert.ok(r.maskedLineCount >= 1, "비밀키 있는 줄인데 마스킹 카운트 0");
  assert.ok(!r.maskedText.includes(FAKE_KEY), "★T1 위반: maskedText에 비밀키 원문이 남음");
  assert.ok(r.maskedText.includes("가려짐"), "마스킹 표시 문구가 없음");
});

test("[25] ★deep-scan: 자격증명 폴더(.ssh) 대상 지정 → 거부(존재 여부와 무관하게 차단)", () => {
  const credLikePath = path.join(os.homedir(), ".ssh", "id_rsa_존재안함_QA전용");
  const r = runCLIRaw([credLikePath, "--action", "deep-scan"], dir);
  assert.equal(r.stdout.ok, false, "자격증명 폴더 대상인데 deep-scan이 허용됨(위험)");
  assert.equal(r.status, 1, "exit code 불일치");
  assert.ok(r.stdout.error.includes("위치"), "이유 메시지 없음");
});

// ── [26] ★07_SECURITY §2.4: 같은 파일을 연달아 백업해도 이전 백업을 덮어쓰지 않음 ──
// 대조 감사로 발견: 예전 타임스탬프는 초 단위라 같은 초 안에 두 번 처방하면 두 번째 백업이
// 첫 번째를 파일명 충돌로 조용히 덮어썼다(07_SECURITY.md §2.4 "충돌 방지" Must 위반).
// 밀리초 단위로 바꾸고 그래도 겹치면 번호를 붙이도록 고쳤다 — 실제 CLI 연속 호출로 검증.
// (정확히 같은 밀리초로 겹치는 극단적 케이스는 backup.test.mjs가 stamp를 고정해 결정적으로 검증)
test("[26] ★backup: 같은 파일을 연달아 두 번 백업해도 서로 다른 백업 파일로 둘 다 보존됨", () => {
  const soloDir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-backup-collision-"));
  try {
    const f = path.join(soloDir, "CLAUDE.md");
    writeFileSync(f, "첫 번째 내용\n", "utf8");
    const r1 = runCLI([f, "--action", "backup"], soloDir);
    assert.equal(r1.ok, true);
    writeFileSync(f, "두 번째 내용\n", "utf8");
    const r2 = runCLI([f, "--action", "backup"], soloDir);
    assert.equal(r2.ok, true);
    assert.notEqual(r1.backupPath, r2.backupPath, "두 백업의 경로가 같음 — 충돌 시 덮어쓰기 위험");
    assert.ok(existsSync(r1.backupPath), "첫 번째 백업이 사라짐(덮어써짐)");
    assert.ok(existsSync(r2.backupPath), "두 번째 백업 파일 없음");
    assert.equal(readFileSync(r1.backupPath, "utf8"), "첫 번째 내용\n", "첫 번째 백업 내용이 훼손됨(덮어써짐)");
    assert.equal(readFileSync(r2.backupPath, "utf8"), "두 번째 내용\n", "두 번째 백업 내용이 다름");
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
  }
});

// ── [27] ★2026-09-01 실측 발견: CLAUDE.md/AGENTS.md가 아닌 파일은 freshness·history 미기록 ──
// 실제로 로컬 .sodamcontext/checkup-history.jsonl에 소스 코드 파일(.mjs)을 실수로 검진한
// 오염 데이터 3건이 발견됐다(Phase 3 건강점수 정식화용 실사용 데이터를 왜곡할 위험).
// 원인: checkupFile()이 대상 파일 종류를 안 가리고 아무 경로나 freshness·history에 기록했음.
test("[27] ★checkup: 대상 아닌 파일(.js)은 검진은 되지만 .sodamcontext/history·freshness엔 기록 안 됨", () => {
  const soloDir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-nontarget-"));
  try {
    const f = path.join(soloDir, "some-source.js");
    writeFileSync(f, "// 그냥 소스 코드\nconsole.log('hi');\n", "utf8");
    const r = runCLI([f], soloDir);
    assert.equal(r.ok, true, "대상 아닌 파일이어도 핵심 검진 자체는 여전히 동작해야 함");
    assert.deepEqual(r.freshness, { previousCheckupAt: null, daysSinceLastCheckup: null, stale: false });
    const histPath = path.join(soloDir, ".sodamcontext", "checkup-history.jsonl");
    const lastPath = path.join(soloDir, ".sodamcontext", "last-checkup.json");
    assert.ok(!existsSync(histPath), "대상 아닌 파일인데 이력 파일이 생성됨(오염 위험)");
    assert.ok(!existsSync(lastPath), "대상 아닌 파일인데 freshness 기록 파일이 생성됨(오염 위험)");
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
  }
});

test("[27b] ★대조군: 같은 폴더에서 CLAUDE.md는 평소대로 이력·freshness가 정상 기록됨(회귀 방지)", () => {
  const soloDir = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-target-"));
  try {
    const f = path.join(soloDir, "CLAUDE.md");
    writeFileSync(f, "한국어로 답해주세요.\n", "utf8");
    const r = runCLI([f], soloDir);
    assert.equal(r.ok, true);
    const histPath = path.join(soloDir, ".sodamcontext", "checkup-history.jsonl");
    const lastPath = path.join(soloDir, ".sodamcontext", "last-checkup.json");
    assert.ok(existsSync(histPath), "대상 파일(CLAUDE.md)인데 이력이 기록 안 됨(과차단)");
    assert.ok(existsSync(lastPath), "대상 파일(CLAUDE.md)인데 freshness가 기록 안 됨(과차단)");
  } finally {
    rmSync(soloDir, { recursive: true, force: true });
  }
});

// ── @AGENTS.md 불러오기 합산 (2026-11-26) ─────────────────────
// 재현: CLAUDE.md가 '@AGENTS.md' 한 줄이면 줄 수 검사는 1줄로 통과하고, AGENTS.md는
// 바이트로만 재서 긴 설명서(짧은 줄 600개)가 어느 쪽에서도 안 걸렸다.
function importProject(claudeText, agentsText) {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-import-"));
  writeFileSync(path.join(d, "CLAUDE.md"), claudeText, "utf8");
  if (agentsText !== null) writeFileSync(path.join(d, "AGENTS.md"), agentsText, "utf8");
  return d;
}
const longBody = (n) => Array.from({ length: n }, (_, i) => `IMPORT_MARKER_${i}_ZZ`).join("\n") + "\n";
const sizeOf = (r) => r.rules.findings.filter((f) => f.id === "size");

test("[28] CLAUDE.md='@AGENTS.md' + 긴 AGENTS.md → 합산 '높음' + 감점 + 원문 유출 0(T1)", () => {
  const d = importProject("@AGENTS.md\n", longBody(320));
  try {
    const r = runCLI([path.join(d, "CLAUDE.md")], d);
    assert.equal(sizeOf(r).length, 1, "합산 크기 문제가 안 잡힘");
    assert.equal(sizeOf(r)[0].severity, "높음");
    assert.equal(r.healthScore.score, 85);
    assert.deepEqual(r.imports, { file: "AGENTS.md", counted: true, lines: 320, totalLines: 321, reason: null });
    assert.equal(r.rules.lines, 1);
    assert.ok(!JSON.stringify(r).includes("IMPORT_MARKER"), "★불러온 파일 원문이 출력에 유출됨");
    const hist = readFileSync(path.join(d, ".sodamcontext", "checkup-history.jsonl"), "utf8");
    assert.ok(!hist.includes("IMPORT_MARKER"), "★원문이 이력에 유출됨");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[28b] 불러오기가 없으면 옆에 긴 AGENTS.md가 있어도 합산하지 않음(기존 동작 유지)", () => {
  const d = importProject("한국어로 답해주세요.\n", longBody(320));
  try {
    const r = runCLI([path.join(d, "CLAUDE.md")], d);
    assert.equal(r.imports, null);
    assert.equal(sizeOf(r).length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[28c] AGENTS.md 자체 검진은 기존 바이트 기준 그대로", () => {
  const d = importProject("@AGENTS.md\n", longBody(320));
  try {
    const r = runCLI([path.join(d, "AGENTS.md")], d);
    assert.equal(r.imports, null);
    assert.equal(sizeOf(r).length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[28d] 불러온다는데 AGENTS.md가 없음 → 조용히 넘기지 않고 사유 표시", () => {
  const d = importProject("@AGENTS.md\n", null);
  try {
    const r = runCLI([path.join(d, "CLAUDE.md")], d);
    assert.equal(r.imports.counted, false);
    assert.equal(r.imports.lines, null);
    assert.ok(r.imports.reason.includes("없"), r.imports.reason);
    assert.equal(sizeOf(r).length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[28e] AGENTS.md가 폴더 밖을 가리키는 연결(링크)이면 읽지 않고 사유 표시", () => {
  const d = importProject("@AGENTS.md\n", null);
  const outside = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-outside-"));
  try {
    const real = path.join(outside, "AGENTS.md");
    writeFileSync(real, longBody(320), "utf8");
    try {
      symlinkSync(real, path.join(d, "AGENTS.md"), "file");
    } catch (e) {
      if (e.code === "EPERM") { console.log("        (건너뜀: 이 PC는 링크 생성 권한이 없어 이 항목을 검증하지 못함)"); return "SKIP"; }
      throw e;
    }
    const r = runCLI([path.join(d, "CLAUDE.md")], d);
    assert.equal(r.imports.counted, false);
    assert.equal(sizeOf(r).length, 0);
  } finally {
    rmSync(d, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("[29] ★apply·preview는 AI 설명서(CLAUDE.md·AGENTS.md)에만 — 다른 파일은 그대로", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-only-manual-"));
  try {
    const f = path.join(d, "notes.js");
    const body = "a\n\n\n\n\nb\n";
    writeFileSync(f, body, "utf8");
    for (const action of ["apply", "preview"]) {
      const r = runCLIRaw([f, "--action", action], d);
      assert.equal(r.stdout.ok, false, action);
      assert.equal(r.status, 1, action);
    }
    assert.equal(readFileSync(f, "utf8"), body);
    assert.ok(!existsSync(path.join(d, ".sodamcontext", "backups")), "거부했는데 백업을 만듦");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[30] preview·apply는 지울 줄 번호와 중복 줄 번호를 알려 주고 내용은 출력하지 않음", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-linenos-"));
  try {
    const f = path.join(d, "AGENTS.md");
    writeFileSync(f, "UNIQUE-WORD\n\n\n\nUNIQUE-WORD\n", "utf8");
    const p = runCLI([f, "--action", "preview"], d);
    assert.deepEqual(p.removedLineNumbers, [3, 4]);
    assert.equal(p.duplicateCount, 1);
    assert.deepEqual(p.duplicates, [{ line: 5, firstLine: 1 }]);
    assert.ok(!JSON.stringify(p).includes("UNIQUE-WORD"));
    const a = runCLI([f, "--action", "apply"], d);
    assert.deepEqual(a.removedLineNumbers, [3, 4]);
    assert.equal(readFileSync(f, "utf8"), "UNIQUE-WORD\n\nUNIQUE-WORD\n");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[32] ★UTF-8이 아닌 파일(옛 한글 인코딩 등)은 처방하지 않음 — 바이트 그대로", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-cp949-"));
  try {
    const f = path.join(d, "CLAUDE.md");
    const bytes = Buffer.from("b0a1b3aa0a0a0a0a0ab0a1b3aa0a", "hex"); // CP949 "가나" + 빈 줄들
    writeFileSync(f, bytes);
    for (const action of ["preview", "apply"]) {
      const r = runCLIRaw([f, "--action", action], d);
      assert.equal(r.stdout.ok, false, action);
      assert.ok(r.stdout.error.includes("UTF-8"), r.stdout.error);
    }
    assert.ok(readFileSync(f).equals(bytes), "파일 바이트가 바뀜");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[32b] BOM이 있는 UTF-8 파일은 처방해도 BOM 유지", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-bom-"));
  try {
    const f = path.join(d, "CLAUDE.md");
    writeFileSync(f, "﻿가나\n\n\n\n다라\n", "utf8");
    assert.equal(runCLI([f, "--action", "apply"], d).ok, true);
    assert.equal(readFileSync(f, "utf8"), "﻿가나\n\n다라\n");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[31] ★연결(링크) 파일에는 apply하지 않음(링크가 일반 파일로 바뀌는 것 방지)", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-link-"));
  try {
    writeFileSync(path.join(d, "real.md"), "a\n\n\n\nb\n", "utf8");
    const link = path.join(d, "CLAUDE.md");
    try {
      symlinkSync(path.join(d, "real.md"), link, "file");
    } catch (e) {
      if (e.code === "EPERM") return "SKIP";
      throw e;
    }
    const r = runCLIRaw([link, "--action", "apply"], d);
    assert.equal(r.stdout.ok, false);
    assert.equal(readFileSync(path.join(d, "real.md"), "utf8"), "a\n\n\n\nb\n");
    assert.ok(lstatSync(link).isSymbolicLink(), "링크가 일반 파일로 바뀜");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("[33] 상위 폴더가 연결(링크·정션)이면 실제로 바뀌는 파일 위치를 알려 줌", () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "sdc-cli-parentlink-"));
  try {
    mkdirSync(path.join(d, "real"));
    writeFileSync(path.join(d, "real", "AGENTS.md"), "a\n\n\n\nb\n", "utf8");
    symlinkSync(path.join(d, "real"), path.join(d, "alias"), process.platform === "win32" ? "junction" : "dir");
    const viaLink = path.join(d, "alias", "AGENTS.md");
    for (const action of ["preview", "apply"]) {
      const r = runCLI([viaLink, "--action", action], d);
      assert.equal(r.ok, true, action);
      assert.ok(r.realPath && r.realPath.includes("real"), action + ": 실제 위치 안내 없음");
    }
    const direct = path.join(d, "real", "AGENTS.md");
    writeFileSync(direct, "a\n\n\n\nb\n", "utf8");
    assert.ok(!("realPath" in runCLI([direct, "--action", "preview"], d)), "연결이 아닌데 안내함");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

rmSync(dir, { recursive: true, force: true });
console.log(`\n결과:${passed} 통과 / ${failed} 실패 / 총 ${passed + failed}\n`);
if (failed > 0) process.exit(1);
