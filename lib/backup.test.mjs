// SoDamContext — backup.test.mjs
// backup.mjs 단위 검증: 파일명 충돌 방지 + 백업 Git 제외 + 되돌리기 안전.
// ★배경: 07_SECURITY.md §2.4 대조 감사로 발견 — 예전 초 단위 타임스탬프는 같은 초 안에
// 재처방하면 이전 백업을 조용히 덮어썼다. checkup-cli.test.mjs [26]은 실제 CLI 흐름에서
// 이 문제가 없는지 확인하지만, 정확히 같은 stamp가 겹치는 경우(진짜 충돌 발생 시점)는
// 프로세스 타이밍에 좌우돼 재현이 불확실하다 — 여기서는 stamp를 직접 고정해 결정적으로 검증.
// 실행: node lib/backup.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, symlinkSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { uniqueBackupPath, backupFile, restoreBackup } from "./backup.mjs";

let passed = 0;
let failed = 0;
let skipped = 0;
async function test(name, fn) {
  try {
    // "SKIP"을 돌려주면 '검증 못 함' — 통과로 세지 않는다.
    if ((await fn()) === "SKIP") { console.log(`  SKIP  ${name}`); skipped++; }
    else { console.log(`  PASS  ${name}`); passed++; }
  }
  catch (e) { console.error(`  FAIL  ${name}\n        ${e.message}`); failed++; }
}

console.log("\nSoDamContext backup.mjs 단위 테스트\n");

test("uniqueBackupPath: 같은 stamp로 두 번째 호출 시 이미 있는 파일을 피해 다른 경로를 돌려줌", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-backup-unit-"));
  try {
    const stamp = "2026-08-19T00-00-00-000";
    const p1 = uniqueBackupPath(dir, "AGENTS.md", stamp);
    writeFileSync(p1, "첫 번째", "utf8"); // p1을 실제 "이미 존재하는 백업"으로 만듦
    const p2 = uniqueBackupPath(dir, "AGENTS.md", stamp); // 같은 stamp로 재호출 → 충돌 감지돼야 함
    assert.notEqual(p1, p2, "같은 stamp인데 같은 경로를 돌려줌 — 충돌 방지 실패");
    assert.ok(!existsSync(p2), "새 후보 경로에 이미 파일이 있음(계산 오류)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uniqueBackupPath: 연속 충돌도 번호를 늘려가며 전부 회피함(1개도 안 겹침)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-backup-unit-"));
  try {
    const stamp = "2026-08-19T00-00-00-000";
    const p1 = uniqueBackupPath(dir, "CLAUDE.md", stamp);
    writeFileSync(p1, "1", "utf8");
    const p2 = uniqueBackupPath(dir, "CLAUDE.md", stamp);
    writeFileSync(p2, "2", "utf8");
    const p3 = uniqueBackupPath(dir, "CLAUDE.md", stamp);
    assert.equal(new Set([p1, p2, p3]).size, 3, "세 경로 중 중복이 있음");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uniqueBackupPath: 충돌이 없는(정상) 상황엔 불필요한 번호 없이 기본 경로 그대로", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-backup-unit-"));
  try {
    const p = uniqueBackupPath(dir, "AGENTS.md", "2026-08-19T00-00-00-001");
    assert.equal(p, path.join(dir, "AGENTS.md.2026-08-19T00-00-00-001.bak"), "충돌 없는데 파일명이 바뀜");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── 백업 Git 제외 · 되돌리기 안전 ────────────────────────────────────
// ★배경: .gitignore에 "문구가 있는지"만 보던 방식은 주석·비슷한 폴더명에도 등록을 건너뛰었다.
// 그래서 판정은 문자열이 아니라 실제 `git check-ignore` 결과로 한다.
const git = (cwd, ...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
const LOCAL = { useHarness: false };

async function withProject(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sdc-backup-safe-"));
  try {
    const manual = path.join(dir, "CLAUDE.md");
    writeFileSync(manual, "v1\n", "utf8");
    assert.equal(git(dir, "init", "-q").status, 0, "git init 실패(시험 전제)");
    return await fn(dir, manual);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const ignoreFileOf = (dir) => path.join(dir, ".sodamcontext", "backups", ".gitignore");
function writeBackupIgnore(dir, text) {
  mkdirSync(path.dirname(ignoreFileOf(dir)), { recursive: true });
  writeFileSync(ignoreFileOf(dir), text, "utf8");
}
const bakCount = (dir) => {
  const d = path.dirname(ignoreFileOf(dir));
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".bak")).length : 0;
};
const isIgnored = (dir, p) =>
  git(dir, "check-ignore", "-q", path.relative(dir, p).split(path.sep).join("/")).status === 0;

for (const [label, rootIgnore] of [
  ["루트 .gitignore 없음", null],
  ["주석에만 경로", "# .sodamcontext/backups/ 는 나중에\n"],
  ["비슷한 다른 폴더", ".sodamcontext/backups-old/\n"],
  ["주석 처리된 규칙", "#.sodamcontext/backups/\n"],
  ["루트가 모두 허용(!*)", "!*\n!.sodamcontext/\n!.sodamcontext/backups/\n!.sodamcontext/backups/*\n"],
]) {
  await test(`백업 Git 제외: ${label} → Git이 백업을 실제로 무시`, () => withProject(async (dir, manual) => {
    if (rootIgnore !== null) writeFileSync(path.join(dir, ".gitignore"), rootIgnore, "utf8");
    const { backupPath } = await backupFile(manual, LOCAL);
    assert.ok(isIgnored(dir, backupPath), "Git이 백업을 무시하지 않음");
    assert.ok(!git(dir, "status", "--porcelain", "-uall").stdout.includes(".sodamcontext"), "백업 폴더가 커밋 후보에 보임");
  }));
}

await test("백업 Git 제외: 이미 있는 안전한 무시 파일(BOM·CRLF·주석)은 바이트 그대로", () => withProject(async (dir, manual) => {
  const mine = "﻿# 내 설정\r\n*\r\n";
  writeBackupIgnore(dir, mine);
  await backupFile(manual, LOCAL);
  assert.equal(readFileSync(ignoreFileOf(dir), "utf8"), mine);
  assert.equal(bakCount(dir), 1);
}));

for (const [label, content] of [
  ["`*` 줄이 없음", "# 비어 있음\n*.log\n"],
  ["예외(!) 줄이 있음", "*\n!*.bak\n"],
  ["`*` 앞에 공백(Git은 다른 규칙으로 읽음)", " *\n"],
  ["빈 파일", ""],
  ["너무 큼(Git은 아주 큰 무시 파일을 통째로 안 읽음)", "*\n#" + "a".repeat(70 * 1024) + "\n"],
]) {
  await test(`백업 Git 제외: 무시 파일이 불완전(${label}) → 백업 중단 + 파일 불변 + 새 백업 0`, () => withProject(async (dir, manual) => {
    writeBackupIgnore(dir, content);
    await assert.rejects(backupFile(manual, LOCAL), /백업 실패/);
    assert.equal(readFileSync(ignoreFileOf(dir), "utf8"), content, "사용자 파일이 바뀜");
    assert.equal(bakCount(dir), 0, "무시가 보장 안 되는데 백업이 생김");
  }));
}

await test("백업 Git 제외: `**` 한 줄도 전부 제외 → 백업 성공 + Git이 무시", () => withProject(async (dir, manual) => {
  writeFileSync(path.join(dir, ".gitignore"), "# .sodamcontext/backups/\n", "utf8"); // 루트 등록 없이 확인
  writeBackupIgnore(dir, "**\n");
  const { backupPath } = await backupFile(manual, LOCAL);
  assert.ok(isIgnored(dir, backupPath));
}));

await test("백업: 임시파일 자리에 이미 파일이 있으면 중단 + 그 파일 그대로", () => withProject(async (dir, manual) => {
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [0])); } };
  try {
    const planned = path.join(path.dirname(ignoreFileOf(dir)), "CLAUDE.md.1970-01-01T00-00-00-000.bak.tmp");
    writeBackupIgnore(dir, "*\n");
    writeFileSync(planned, "USER OWN FILE\n", "utf8");
    await assert.rejects(backupFile(manual, LOCAL), /백업 실패/);
    assert.equal(readFileSync(planned, "utf8"), "USER OWN FILE\n");
  } finally {
    globalThis.Date = RealDate;
  }
}));

await test("되돌리기: 대상이 루트 .gitignore여도 직전 백업은 요청 전 내용 그대로", () => withProject(async (dir, manual) => {
  const target = path.join(dir, ".gitignore");
  writeFileSync(target, "node_modules/\n", "utf8");
  const { backupPath } = await backupFile(manual, LOCAL);
  writeFileSync(target, "MY ONLY LINE\n", "utf8");
  const r = restoreBackup(backupPath, target);
  assert.equal(readFileSync(r.preBackupPath, "utf8"), "MY ONLY LINE\n");
}));

await test("백업 Git 제외: 무시 파일을 만들 수 없음(같은 이름의 폴더) → 백업 중단",() => withProject(async (dir, manual) => {
  mkdirSync(ignoreFileOf(dir), { recursive: true });
  await assert.rejects(backupFile(manual, LOCAL), /백업 실패/);
  assert.equal(bakCount(dir), 0);
}));

await test("되돌리기: 덮어쓰기 직전 상태를 자동 백업 + 그 백업으로 다시 되돌아옴", () => withProject(async (dir, manual) => {
  const { backupPath } = await backupFile(manual, LOCAL);
  writeFileSync(manual, "v2 newer edit\n", "utf8");
  const r = restoreBackup(backupPath, manual);
  assert.equal(readFileSync(manual, "utf8"), "v1\n");
  assert.ok(r.preBackupPath && existsSync(r.preBackupPath), "직전 상태 백업이 없음");
  assert.equal(readFileSync(r.preBackupPath, "utf8"), "v2 newer edit\n");
  assert.ok(isIgnored(dir, r.preBackupPath), "직전 상태 백업을 Git이 무시하지 않음");
  restoreBackup(r.preBackupPath, manual);
  assert.equal(readFileSync(manual, "utf8"), "v2 newer edit\n");
}));

await test("되돌리기: 직전 상태를 백업할 수 없으면 중단 + 설명서 불변", () => withProject(async (dir, manual) => {
  const { backupPath } = await backupFile(manual, LOCAL);
  writeFileSync(manual, "v2 newer edit\n", "utf8");
  writeFileSync(ignoreFileOf(dir), "!*\n", "utf8");
  assert.throws(() => restoreBackup(backupPath, manual), /복원 실패/);
  assert.equal(readFileSync(manual, "utf8"), "v2 newer edit\n", "백업 없이 덮어씀");
}));

await test("되돌리기: 대상 파일이 지워진 상태 → 되살림(직전 백업 없음)", () => withProject(async (dir, manual) => {
  const { backupPath } = await backupFile(manual, LOCAL);
  rmSync(manual);
  const r = restoreBackup(backupPath, manual);
  assert.equal(readFileSync(manual, "utf8"), "v1\n");
  assert.equal(r.preBackupPath, null);
}));

await test("되돌리기: 대상이 링크 파일 → 거부 + 링크·원본 불변 + 링크 내용 복사 0", () => withProject(async (dir, manual) => {
  const { backupPath } = await backupFile(manual, LOCAL);
  const real = path.join(dir, "other.txt");
  writeFileSync(real, "LINKED CONTENT\n", "utf8");
  rmSync(manual);
  try { symlinkSync(real, manual, "file"); } catch { return "SKIP"; }
  const before = bakCount(dir);
  assert.throws(() => restoreBackup(backupPath, manual), /복원 실패/);
  assert.ok(lstatSync(manual).isSymbolicLink(), "링크가 일반 파일로 바뀜");
  assert.equal(readFileSync(real, "utf8"), "LINKED CONTENT\n");
  assert.equal(bakCount(dir), before, "링크가 가리키는 내용이 백업됨");
}));

await test("되돌리기: 원래 있던 <대상>.restore.tmp는 그대로 + 새 임시파일 0", () => withProject(async (dir, manual) => {
  const { backupPath } = await backupFile(manual, LOCAL);
  const mine = manual + ".restore.tmp";
  writeFileSync(mine, "USER OWN FILE\n", "utf8");
  restoreBackup(backupPath, manual);
  assert.equal(readFileSync(mine, "utf8"), "USER OWN FILE\n");
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith(".tmp")), ["CLAUDE.md.restore.tmp"]);
}));

await test("되돌리기: 백업 폴더의 .gitignore는 되돌릴 소스로 거부", () => withProject(async (dir, manual) => {
  await backupFile(manual, LOCAL);
  assert.throws(() => restoreBackup(ignoreFileOf(dir), manual), /복원 실패/);
  assert.equal(readFileSync(manual, "utf8"), "v1\n");
}));

console.log(`\n결과: ${passed} 통과 / ${failed} 실패 / 건너뜀 ${skipped} / 총 ${passed + failed + skipped}\n`);
if (failed > 0) process.exit(1);
