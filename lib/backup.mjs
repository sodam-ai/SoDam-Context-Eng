// SoDamContext — backup.mjs
// 처방(Treat) 전 파일 백업 라이브러리. (PRD 02, 04, 07 T3/T8)
// ★ fail-closed: 백업 실패 시 반드시 throw — 처방 진행 금지
// ★ 원자적 쓰기: 임시파일 → rename (쓰기 중 종료 시 원본 보존)
// ★ T3 방어: .gitignore 자동 추가 (백업 폴더가 커밋되면 비밀키 유출)
// ★ Harness 감지: sodamharness 있으면 위임, 없으면 자체 폴백

import path from "node:path";
import os from "node:os";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  appendFileSync,
  realpathSync,
  unlinkSync,
  lstatSync,
  openSync,
  closeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";

const BACKUP_SUBDIR = ".sodamcontext/backups";
const GITIGNORE_ENTRY = ".sodamcontext/backups/\n";

// git root 탐색 (filePath 기준 위로 .git 찾기)
// export: checkup-freshness.mjs가 동일한 ".sodamcontext/ 위치 규칙"을 재사용하기 위함
// (09_EXTENSIBILITY §1 — 같은 판정 로직 중복 구현 금지)
export function findGitRoot(startDir) {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 40; i++) {
    if (existsSync(path.join(cur, ".git"))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

// .gitignore에 백업 폴더 등록 (T3 방어)
function ensureGitignore(projectRoot) {
  const gi = path.join(projectRoot, ".gitignore");
  if (existsSync(gi)) {
    const content = readFileSync(gi, "utf8");
    if (content.includes(".sodamcontext/backups")) return; // 이미 등록됨
    appendFileSync(gi, `\n# SoDamContext 백업 (비밀키 포함 가능, 커밋 금지)\n${GITIGNORE_ENTRY}`);
  } else {
    writeFileSync(gi, `# SoDamContext 백업 (비밀키 포함 가능, 커밋 금지)\n${GITIGNORE_ENTRY}`, "utf8");
  }
}

// 백업 폴더 안의 자체 .gitignore (T3 방어의 실제 보장).
// ★위 ensureGitignore는 "문구가 있는지"만 봐서 주석·비슷한 폴더명에도 등록을 건너뛴다.
// 폴더 안의 `*`는 루트 .gitignore 내용과 상관없이 새 파일을 Git에서 제외한다.
// (이미 Git이 추적 중인 파일은 어떤 .gitignore로도 제외되지 않는다.)
const SELF_IGNORE =
  "# SoDamContext: 이 폴더의 백업은 Git에 올리지 않아요(비밀키가 들어 있을 수 있어요)\n*\n";

// Git은 아주 큰 무시 파일을 통째로 안 읽는다(100MB 초과 실측). 정상 파일은 수백 바이트라 넉넉히 제한.
const MAX_IGNORE_BYTES = 64 * 1024;

function ensureBackupDirIgnored(backupDir) {
  const gi = path.join(backupDir, ".gitignore");
  try {
    writeFileSync(gi, SELF_IGNORE, { encoding: "utf8", flag: "wx" }); // 이미 있으면 덮어쓰지 않는다
    return;
  } catch (e) {
    if (e.code !== "EEXIST") {
      throw new Error(`백업 실패: 백업 폴더를 Git에서 제외하는 파일을 만들 수 없어요 (${gi}): ${e.message}`);
    }
  }
  let coversAll = false;
  try {
    const st = lstatSync(gi);
    if (st.isFile() && st.size <= MAX_IGNORE_BYTES) { // Git은 링크로 된 .gitignore를 읽지 않는다
      const lines = readFileSync(gi, "utf8")
        .replace(/^﻿/, "")
        .split("\n")
        .map((l) => l.replace(/\r$/, "").replace(/ +$/, ""));
      coversAll = lines.some((l) => l === "*" || l === "**") && !lines.some((l) => l.startsWith("!"));
    }
  } catch {
    coversAll = false; // 확인할 수 없으면 보장 못 함
  }
  if (!coversAll) {
    throw new Error(
      `백업 실패: 이 파일이 백업을 전부 Git에서 제외하는지 확인되지 않아요 (${gi}) — "*" 한 줄이 있고 "!"로 시작하는 줄이 없어야 해요. 직접 확인해 주세요`
    );
  }
}

// sodamharness CLI 존재 확인 (크로스플랫폼)
function harnessAvailable() {
  const cmd = process.platform === "win32" ? "where" : "which";
  const r = spawnSync(cmd, ["sodamharness"], { encoding: "utf8", timeout: 3000 });
  return r.status === 0;
}

// sodamharness에 백업 위임
function backupViaHarness(filePath) {
  const r = spawnSync("sodamharness", ["backup", filePath], {
    encoding: "utf8",
    timeout: 10000,
  });
  if (r.status !== 0) {
    throw new Error(`sodamharness backup 실패 (exit ${r.status}): ${r.stderr || r.stdout}`);
  }
  // sodamharness가 백업 경로를 stdout에 출력한다고 가정 (없으면 null)
  const backupPath = (r.stdout || "").trim() || null;
  return { method: "harness", backupPath };
}

// ISO 타임스탬프 (파일명에 안전한 형식: 콜론·마침표→하이픈, 밀리초까지 포함)
// ★수정(07_SECURITY §2.4 대조 감사로 발견): 예전엔 초 단위였다 — 같은 파일을 1초 안에
// 두 번 처방하면 두 번째 백업이 첫 번째를 파일명 충돌로 조용히 덮어썼다(요구사항 "충돌 방지" 위반).
function isoStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace(/Z$/, "");
}

// stamp가 겹쳐도(같은 밀리초 내 재처방 등 극히 드문 경우) 절대 덮어쓰지 않도록 번호를 붙인다.
// export: backup.test.mjs가 타이밍에 좌우되지 않는 결정적 충돌 검증을 위해 직접 호출한다.
export function uniqueBackupPath(backupDir, base, stamp) {
  let candidate = path.join(backupDir, `${base}.${stamp}.bak`);
  for (let n = 2; existsSync(candidate); n++) {
    candidate = path.join(backupDir, `${base}.${stamp}-${n}.bak`);
  }
  return candidate;
}

// 원자적 쓰기: 새 임시파일 → rename. 임시 경로에 이미 파일이 있으면 실패하고("wx"),
// 직접 만든 임시파일만 지운다.
function writeViaNewTmp(tmpPath, destPath, content) {
  let createdTmp = false;
  try {
    const fd = openSync(tmpPath, "wx");
    createdTmp = true;
    try {
      writeFileSync(fd, content);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, destPath);
  } catch (e) {
    // ★수정(QA로 발견): rename 실패 시 tmp 파일이 고아로 남았다 — 정리 후 에러 전달.
    if (createdTmp) {
      try { unlinkSync(tmpPath); } catch {}
    }
    throw e;
  }
}

// 자체 폴백 백업 (원자적 쓰기)
function backupLocal(filePath, backupDir) {
  const base = path.basename(filePath);
  const stamp = isoStamp();

  // 원본 읽기 — 실패 시 throw (fail-closed)
  let content;
  try {
    content = readFileSync(filePath);
  } catch (e) {
    throw new Error(`백업 실패: 원본 파일을 읽을 수 없어요 (${filePath}): ${e.message}`);
  }

  // 백업 폴더 생성 → Git 제외를 먼저 보장하고 나서 백업을 쓴다 (fail-closed)
  mkdirSync(backupDir, { recursive: true });
  ensureBackupDirIgnored(backupDir);

  const backupPath = uniqueBackupPath(backupDir, base, stamp);
  const tmpPath = backupPath + ".tmp";

  try {
    writeViaNewTmp(tmpPath, backupPath, content);
  } catch (e) {
    throw new Error(`백업 실패: 파일 쓰기 오류 (${backupPath}): ${e.message}`);
  }

  return backupPath;
}

/**
 * 파일을 처방 전에 백업합니다.
 * @param {string} filePath 백업할 파일의 절대경로
 * @param {object} opts
 * @param {string} [opts.projectRoot] git root (미전달 시 자동 탐색)
 * @param {boolean} [opts.useHarness=true] Harness 위임 시도 여부
 * @returns {{ method: "harness"|"local", backupPath: string|null }}
 * @throws 백업 실패 시 반드시 throw (fail-closed)
 */
export async function backupFile(filePath, opts = {}) {
  const absPath = path.resolve(filePath);

  if (!existsSync(absPath)) {
    throw new Error(`백업 실패: 파일이 없어요 (${absPath})`);
  }

  // Harness 시도 (기본값: true)
  const tryHarness = opts.useHarness !== false;
  if (tryHarness && harnessAvailable()) {
    return backupViaHarness(absPath);
  }

  // 자체 폴백
  const fileDir = path.dirname(absPath);
  const projectRoot = opts.projectRoot
    ? path.resolve(opts.projectRoot)
    : (findGitRoot(fileDir) || fileDir);

  return { method: "local", backupPath: createLocalBackup(absPath, projectRoot) };
}

// 이 도구 자체 방식의 백업 (backupFile의 폴백 + 되돌리기 직전 백업이 함께 쓴다)
function createLocalBackup(absPath, projectRoot) {
  // 백업을 먼저 만든다: 대상이 루트 .gitignore면, 아래 등록이 원본을 바꾸기 전 내용이 남아야 한다.
  // (백업 폴더 자체의 .gitignore는 backupLocal 안에서 먼저 보장된다)
  const backupPath = backupLocal(absPath, path.join(projectRoot, BACKUP_SUBDIR));

  // T3 방어: .gitignore 자동 추가
  try {
    ensureGitignore(projectRoot);
  } catch (e) {
    // .gitignore 추가 실패는 경고만 (백업은 계속)
    process.stderr.write(`[backup] .gitignore 추가 실패 (무시): ${e.message}\n`);
  }

  return backupPath;
}

/**
 * 백업된 파일을 원본 위치로 복원합니다.
 * @param {string} backupPath backupFile()이 반환한 backupPath
 * @param {string} targetPath 복원 대상 (원본 파일 경로)
 * @returns {{ preBackupPath: string|null }} 덮어쓰기 직전 상태의 백업 (대상이 없었으면 null)
 * @throws 복원 실패 시 throw
 */
// ★보안(2026-07-13 감사로 발견): backupPath에 백업 폴더 밖의 임의 파일(예: .ssh/id_rsa)을
// 지정하면 그 내용이 그대로 CLAUDE.md/AGENTS.md에 복사되는 "임의 파일 읽기" 결함이 있었다.
// 복원 소스는 반드시 이 도구가 만든 .sodamcontext/backups/ 안의 파일이어야 한다.
// ★보안 2차 수정(같은 날 자동 리뷰로 발견): 최초 수정은 문자열에 "/.sodamcontext/backups/"가
// '어디에든' 들어있으면 통과시켜서, 그 이름의 폴더를 아무 데나 만들면 우회 가능했다(anchored되지
// 않은 substring 검사). targetPath 기준 "진짜" 백업 폴더 하나에만 앵커링하고, realpathSync로
// 심볼릭 링크 우회도 막는다.
function resolveExpectedBackupDir(targetPath) {
  const fileDir = path.dirname(path.resolve(String(targetPath || "")));
  const projectRoot = findGitRoot(fileDir) || fileDir;
  return path.join(projectRoot, BACKUP_SUBDIR);
}

export function isBackupPath(backupPath, targetPath) {
  try {
    const realExpectedDir = realpathSync(resolveExpectedBackupDir(targetPath));
    const realBackupPath = realpathSync(path.resolve(String(backupPath || "")));
    const rel = path.relative(realExpectedDir, realBackupPath);
    return !!rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
  } catch {
    return false; // 백업 폴더가 아직 없거나 backupPath가 존재하지 않으면 안전하게 거부
  }
}

export function restoreBackup(backupPath, targetPath) {
  if (!isBackupPath(backupPath, targetPath)) {
    // ★수정(07_SECURITY 대조 감사로 발견): backupFile()은 Harness가 있으면 백업을 위임하지만,
    // 이 함수는 안전을 위해 항상 자체 백업 폴더 안의 파일만 신뢰한다(임의 경로를 Harness에
    // 그대로 넘기면 이 함수가 원래 막던 "임의 파일 읽기" 위험이 다른 경로로 재발할 수 있어
    // 의도적으로 위임하지 않음 — [19] 테스트 참고). 대신 원인을 짐작할 수 있게 안내만 붙인다.
    const hint = harnessAvailable()
      ? " (Harness로 만든 백업이라면 이 도구가 아니라 Harness 자체 명령으로 복구해 주세요)"
      : "";
    throw new Error(
      `복원 실패: 백업 파일 위치가 아니에요 — 안전을 위해 이 파일의 진짜 백업 폴더 안의 파일만 복원할 수 있어요 (${backupPath})${hint}`
    );
  }
  if (!existsSync(backupPath)) {
    throw new Error(`복원 실패: 백업 파일이 없어요 (${backupPath})`);
  }
  if (path.basename(backupPath).toLowerCase() === ".gitignore") {
    throw new Error(`복원 실패: 이 파일은 백업이 아니라 Git 제외 설정이에요 (${backupPath})`);
  }

  let targetStat = null;
  try {
    targetStat = lstatSync(targetPath);
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`복원 실패: 대상 파일을 확인할 수 없어요: ${e.message}`);
  }
  // 링크를 따라가 백업하면 링크가 가리키는 엉뚱한 파일이 백업 폴더로 복사된다.
  if (targetStat?.isSymbolicLink()) {
    throw new Error("복원 실패: 연결(링크) 파일에는 되돌리지 않아요 — 링크가 어디를 가리키는지 직접 확인해 주세요");
  }

  let content;
  try {
    content = readFileSync(backupPath);
  } catch (e) {
    throw new Error(`복원 실패: ${e.message}`);
  }

  // 덮어쓰기 전에 지금 상태를 반드시 백업한다 (fail-closed).
  // Harness가 있어도 자체 방식으로 — 그래야 이 도구로 다시 되돌릴 수 있다.
  let preBackupPath = null;
  if (targetStat) {
    const absTarget = path.resolve(targetPath);
    const targetDir = path.dirname(absTarget);
    try {
      preBackupPath = createLocalBackup(absTarget, findGitRoot(targetDir) || targetDir);
    } catch (e) {
      throw new Error(`복원 실패: 지금 상태를 먼저 백업하지 못해 되돌리지 않았어요 — ${e.message}`);
    }
  }

  // 한계: 위 직전 백업과 아래 교체 사이의 짧은 순간에 다른 프로그램이 저장한 내용은 남지 않는다
  // (파일 잠금 없이는 막을 수 없다).
  const tmpPath = `${targetPath}.${process.pid}-${randomBytes(6).toString("hex")}.restore.tmp`;
  try {
    writeViaNewTmp(tmpPath, targetPath, content);
  } catch (e) {
    throw new Error(`복원 실패: ${e.message}`);
  }
  return { preBackupPath };
}
