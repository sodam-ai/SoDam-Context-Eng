// SoDamContext — codex-merge.mjs
// 코덱스(AGENTS.md)는 '단일 파일'이 아니라 '병합 체인'을 읽는다 → 검진도 체인 전체를 봐야 정확. (PRD 02:71, 08_DEEP B1·B2)
//  실제 주입 순서 = 글로벌 → 프로젝트 최상위에서 cwd까지, 폴더마다 AGENTS.override.md 또는 AGENTS.md 중 1개.
//  nearest(cwd)가 뒤=가장 강함. 크기 예산 32KiB(바이트), 한글 1자=3바이트. 합계는 디스크의 파일 크기다.
// ★T1: 출력/반환에 파일 '내용'을 절대 넣지 않는다(경로·바이트·개수·우리 메시지만) → 비밀키 유출 0.
// ★읽기 전용. 디렉터리 walk는 stopDir(git root)/maxDepth로 제한 → 폴더 밖으로 안 나간다.

import path from "node:path";
import os from "node:os";
import { existsSync, statSync, readFileSync } from "node:fs";

// 폴더 안에서의 우선순위. 사용자 설정의 대체 파일 이름(project_doc_fallback_filenames)은 아직 읽지 않는다.
const FILE_PRIORITY = ["AGENTS.override.md", "AGENTS.md"];
const MAX_DEPTH = 256; // 무한 반복 방지용 상한(보통은 파일시스템 루트에서 먼저 끝난다)
export const DEFAULT_LIMIT = 32768; // project_doc_max_bytes 기본 32KiB

function bytesOf(file) {
  try { return statSync(file).size; } catch { return 0; }
}

// startDir에서 stopDir(또는 루트)까지 '위로' 디렉터리 목록 (startDir 먼저 → 위로)
function dirsUpward(startDir, stopDir) {
  const out = [];
  let cur = path.resolve(startDir);
  const stop = stopDir ? path.resolve(stopDir) : null;
  for (let i = 0; i < MAX_DEPTH; i++) {
    out.push(cur);
    if (stop && stop === cur) break;
    const parent = path.dirname(cur);
    if (parent === cur) break; // 파일시스템 루트 도달
    cur = parent;
  }
  return out;
}

// 시작 폴더에서 위로 올라가며 .git이 있는 가장 가까운 폴더를 찾는다. 없으면 null.
function findProjectRoot(startAbs) {
  return dirsUpward(startAbs).find((d) => existsSync(path.join(d, ".git"))) || null;
}

// 코덱스는 한 폴더에서 최대 1개만 읽는다: override → AGENTS.md 순서, 빈 파일은 건너뜀.
// (공식 문서 learn.chatgpt.com/docs/agent-configuration/agents-md, 2026-11-26 확인)
function pickInstructionFile(dir) {
  const present = FILE_PRIORITY.map((n) => path.join(dir, n)).filter(hasInstructions);
  return { file: present[0] || null, shadowed: present.slice(1) };
}

// 실제 파일이고 비어 있지 않아야 설명서로 본다(같은 이름의 폴더 제외).
// ★T1: 설명서 '내용'은 읽지 않고 파일 정보(종류·크기)만 본다. 그래서 공백만 있는 파일은 구분하지 못한다.
function hasInstructions(file) {
  try {
    const info = statSync(file);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

// 최상위 표 또는 [profiles.이름] 표 안의 `model_instructions_file =` 줄만 인정한다.
// TOML 전체를 해석하지는 않는다(여러 줄 문자열 안의 '[' 는 구분하지 못함).
function hasInstructionsKey(toml) {
  let table = "";
  for (const line of toml.split(/\r?\n/)) {
    const header = line.match(/^[ \t]*\[\[?\s*([^\]]+?)\s*\]/);
    if (header) {
      table = header[1];
      continue;
    }
    if ((table === "" || table.startsWith("profiles.")) && /^[ \t]*(["']?)model_instructions_file\1[ \t]*=/.test(line)) return true;
  }
  return false;
}

// B4(PRD 08): config.toml의 model_instructions_file 설정 감지 — 읽기 전용.
// 받는 폴더는 '설정 폴더'(코덱스 홈, 프로젝트의 .codex)다. 줄 맨 앞의 '키 =' 형태만 인정(주석 제외).
// 한계: 프로젝트 신뢰 여부·설정 우선순위·어떤 프로필이 켜졌는지는 판정하지 않는다 → 안내문은 '확인 필요'로만 쓴다.
// ★T1: 파일 내용 전체 및 키 값(지정된 파일 경로)은 반환하지 않는다. 감지 여부·디렉터리·키명만.
function detectConfigToml(configDirs) {
  for (const d of configDirs) {
    const toml = path.join(d, "config.toml");
    if (!existsSync(toml)) continue;
    try {
      const content = readFileSync(toml, "utf8");
      if (hasInstructionsKey(content)) {
        return { found: true, dir: d, key: "model_instructions_file" };
      }
    } catch { /* 읽기 실패 → 건너뜀 */ }
  }
  return null;
}

// 코덱스 병합 체인에서 '존재하는' AGENTS 파일을 주입 순서대로 수집한다.
// opts: { homeDir, gitRoot, codexHome } — 전부 선택.
//   codexHome 미지정(undefined) 시 기존 동작(<homeDir>/.codex)을 그대로 유지(회귀 방지).
//   codexHome 지정 시 그 경로 자체를 글로벌 디렉터리로 사용 — CODEX_HOME 환경변수가
//   설정되면 실제 코덱스는 <home>/.codex가 아니라 CODEX_HOME을 그대로 글로벌 홈으로 쓰므로
//   (config.toml도 CODEX_HOME 바로 아래에 위치, `codex doctor`로 실측 확인) 하드코딩된
//   <home>/.codex만 보면 CODEX_HOME 사용자에겐 조용히 엉뚱한 파일을 검진하게 됨.
// gitRoot 미지정 시 .git으로 자동 판단하고, 못 찾으면 시작 폴더만 본다.
// 반환: { files:[{path,bytes,scope}], shadowed:[경로], totalBytes, count, configOverride } ← 내용 필드 없음(T1)
export function collectCodexChain(startDir, opts) {
  const o = opts || {};
  const home = o.homeDir === undefined ? os.homedir() : o.homeDir;
  const startAbs = path.resolve(startDir);
  const files = [];
  const shadowed = []; // 같은 폴더의 우선 파일에 가려 코덱스가 읽지 않는 파일
  const add = (dir, scope) => {
    const picked = pickInstructionFile(dir);
    if (picked.file) files.push({ path: picked.file, bytes: bytesOf(picked.file), scope });
    shadowed.push(...picked.shadowed);
  };

  // 1) 글로벌 — codexHome(=CODEX_HOME) 지정 시 그 경로, 아니면 기존 <home>/.codex — 가장 먼저(가장 약함)
  const globalDir = o.codexHome !== undefined ? o.codexHome : (home ? path.join(home, ".codex") : null);
  if (globalDir) add(globalDir, "global");

  // 2) 프로젝트 최상위 → cwd (root 먼저, cwd 마지막=가장 강함)
  const root = o.gitRoot ? path.resolve(o.gitRoot) : findProjectRoot(startAbs);
  const upward = dirsUpward(startAbs, root);
  const rootIndex = root ? upward.indexOf(root) : -1;
  const dirs = (rootIndex >= 0 ? upward.slice(0, rootIndex + 1) : [startAbs]).reverse();
  for (const d of dirs) add(d, d === startAbs ? "cwd" : "ancestor");

  const totalBytes = files.reduce((s, x) => s + x.bytes, 0);
  // B4: 설정은 코덱스 홈과 프로젝트의 .codex/ 에만 있다(공식 문서 config-basic)
  const configDirs = [...(globalDir ? [globalDir] : []), ...dirs.map((d) => path.join(d, ".codex"))];
  const configOverride = detectConfigToml(configDirs);
  return { files, shadowed, totalBytes, count: files.length, configOverride };
}

// 합산 바이트가 예산을 넘는지 판정. 반환: { overLimit, nearLimit, totalBytes, limit, warn }
export function checkCodexBudget(totalBytes, limit, warn) {
  const lim = limit || DEFAULT_LIMIT;
  const w = warn || Math.round(lim * 0.8);
  return { overLimit: totalBytes > lim, nearLimit: totalBytes > w && totalBytes <= lim, totalBytes, limit: lim, warn: w };
}

// CLI: node codex-merge.mjs <시작폴더> [--gitroot <경로>] [--limit <바이트>]
//   (--gitroot가 없으면 .git으로 최상위를 찾고, 못 찾으면 시작 폴더만 본다.)
const invokedDirect =
  typeof process.argv[1] === "string" && process.argv[1].endsWith("codex-merge.mjs");
if (invokedDirect) {
  const start = process.argv[2] || process.cwd();
  const gi = process.argv.indexOf("--gitroot");
  const gitRoot = gi >= 0 ? process.argv[gi + 1] : undefined;
  const li = process.argv.indexOf("--limit");
  const limit = li >= 0 ? Number(process.argv[li + 1]) : DEFAULT_LIMIT;
  // CODEX_HOME 환경변수가 설정된 실제 코덱스 환경에서는 그 경로가 진짜 글로벌 홈(<home>/.codex 아님).
  const codexHome = process.env.CODEX_HOME || undefined;
  const chain = collectCodexChain(path.resolve(process.cwd(), start), { gitRoot, codexHome });
  const budget = checkCodexBudget(chain.totalBytes, limit);
  console.log(JSON.stringify({ ok: true, ...chain, ...budget }, null, 2));
}
