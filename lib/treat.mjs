// SoDamContext — treat.mjs
// 처방 라이브러리: 반복되는 줄 안내 + 미리보기 (PRD 01/02/03/04/07)
// ★ 처방은 설명서를 바꾸지 않는다(2026-11-27). 제안 내용은 항상 원본과 같다.
// ★ T1: 반환하는 안내 정보에는 줄 번호만 담는다(내용 없음)
// ★ 비밀키 자동삭제 금지 (오탐 위험 — 사용자가 직접 결정)

import path from "node:path";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { countLines } from "./checkup-rules.mjs";

// ── Harness 생존 감지 (인라인 — 크로스레포 import 없음, fail-closed) ────────
function detectHarness() {
  try {
    const pluginsDir = path.join(homedir(), ".claude", "plugins");
    if (!existsSync(pluginsDir)) return false;
    for (const entry of readdirSync(pluginsDir)) {
      const dir = path.join(pluginsDir, entry);
      try { if (!statSync(dir).isDirectory()) continue; } catch { continue; }
      for (const pj of [
        path.join(dir, ".claude-plugin", "plugin.json"),
        path.join(dir, "plugin.json"),
      ]) {
        if (!existsSync(pj)) continue;
        try {
          const j = JSON.parse(readFileSync(pj, "utf8"));
          if (j && j.name === "sodam-harness") return true;
        } catch { /* 깨진 매니페스트 무시 */ }
      }
    }
    return false;
  } catch {
    return false; // 감지 오류 → fail-closed
  }
}

// ── safe-keywords 로드 ───────────────────────────────────────────────────
export function loadSafeKeywords(rulesDir) {
  try {
    const raw = readFileSync(path.join(rulesDir, "safe-keywords.json"), "utf8");
    const data = JSON.parse(raw);
    return (data.keywords || []).map((k) => k.toLowerCase());
  } catch {
    // 파일 없으면 빈 배열
    return [];
  }
}

// 줄이 safe-keyword를 포함하는지 확인 (T8 방어)
export function isSafeLine(line, keywords) {
  const lower = line.toLowerCase();
  return keywords.some((k) => lower.includes(k));
}

// ── 처방 규칙 ────────────────────────────────────────────────────────────
// ★2026-11-27 결정: 처방은 설명서를 바꾸지 않는다. 반복되는 줄의 번호만 알려 준다.
// 자동 중복 삭제는 정상 내용까지 지웠고(11-26 끔), 남겨 둔 빈 줄 정리는 코드 안의 빈 줄을 지우는 사례가
// 독립 검토 때마다 새로 나와 껐다. 다시 켜려면 '어떤 블록에서도 내용을 안 바꾼다'를 먼저 증명해야 한다.

// 반복 안내에서 뺄 구간을 표시한다: 코드블록(```, ~~~), <pre>, 문서 맨 위 머리말(---).
// 닫히지 않은 구간이 있으면 파일 전체를 뺀다(애매하면 안내하지 않는 쪽).
function protectedLines(lines) {
  const out = new Array(lines.length).fill(false);
  let fence = null;
  let inPre = false;
  let inFrontMatter = (lines[0] || "").replace(/^﻿/, "").trim() === "---";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    if (inFrontMatter) {
      out[i] = true;
      if (i > 0 && /^(---|\.\.\.)\s*$/.test(line)) inFrontMatter = false;
      continue;
    }
    // 인용문(>)·목록 표시(-, 1.) 뒤에서 시작하는 코드블록도 인정한다
    const mark = line.match(/^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      out[i] = true;
      if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
      continue;
    }
    if (inPre) {
      out[i] = true;
      if (/<\/pre>/i.test(line)) inPre = false;
      continue;
    }
    if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
      fence = mark[1];
      out[i] = true;
    } else if (/<pre[\s>]/i.test(line)) {
      out[i] = true;
      inPre = !/<\/pre>/i.test(line);
    }
  }
  return fence || inPre || inFrontMatter ? out.fill(true) : out;
}

// '빈 줄'은 일반 공백·탭만 있는 줄이다(treat-verify.mjs가 사용). 전각 공백 등은 내용으로 본다.
export const isBlankLine = (line) => /^[ \t]*\r?$/.test(line);

const isIndentedCode = (line) => /^(\t| {4})/.test(line || "");

/**
 * 같은 내용이 반복되는 줄을 '알려 주기만' 한다. 코드블록 안·표·구분선은 반복이 정상이라 뺀다.
 * ★T1: 줄 번호만 반환한다(내용 없음).
 */
function findDuplicateLines(lines) {
  const guarded = protectedLines(lines);
  const seen = new Map();
  const duplicates = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || guarded[i] || isIndentedCode(lines[i])) continue;
    if (trimmed.startsWith("|") || /^[-*_=:\s|]+$/.test(trimmed)) continue;
    if (seen.has(trimmed)) duplicates.push({ line: i + 1, firstLine: seen.get(trimmed) });
    else seen.set(trimmed, i + 1);
  }
  return duplicates;
}

// ── 메인 처방 함수 ────────────────────────────────────────────────────────

/**
 * 처방 미리보기를 생성합니다. 파일을 직접 쓰지 않으며, 제안 내용은 항상 원본과 같습니다.
 *
 * @param {string} content 원본 파일 내용
 * @returns {{
 *   proposed: string,         // 항상 원본과 같음
 *   originalLines: number,    // 줄 수
 *   proposedLines: number,    // originalLines와 같음
 *   removedCount: number,     // 항상 0
 *   removedItems: Array,      // 항상 빈 배열
 *   duplicates: Array,        // 반복되는 줄 { line, firstLine } — 지우지 않음
 *   shrunk: boolean,          // 항상 false
 *   safe: boolean,            // 항상 false (적용할 변경이 없음)
 *   harnessAvailable: boolean // SoDamHarness 설치 감지
 * }}
 */
export function generateTreatPreview(content) {
  const lineCount = countLines(content); // checkup-rules.mjs와 같은 기준
  return {
    proposed: content,
    originalLines: lineCount,
    proposedLines: lineCount,
    removedCount: 0,
    removedItems: [],
    duplicates: findDuplicateLines(content.split("\n")),
    shrunk: false,
    safe: false,
    harnessAvailable: detectHarness(),
  };
}

/**
 * 처방 후 미리보기를 사람이 읽을 한국어 요약으로 변환합니다.
 */
export function formatPreviewSummary(preview) {
  if (!preview.safe) {
    return "처방 결과 파일이 더 작아지지 않아요 — 처방이 필요 없거나 이미 최적화됐을 수 있어요.";
  }

  const lines = [
    `처방 미리보기: ${preview.originalLines}줄 → ${preview.proposedLines}줄 (${preview.removedCount}건 정리)`,
  ];

  if (preview.removedItems.length > 0) {
    lines.push("\n제거 예정:");
    for (const item of preview.removedItems.slice(0, 10)) {
      lines.push(`  ${item.lineNum}번째 줄 [${item.rule}]: ${item.content.trim().slice(0, 60)}`);
    }
    if (preview.removedItems.length > 10) {
      lines.push(`  … 외 ${preview.removedItems.length - 10}건`);
    }
  }

  lines.push("\n고치기 전에 백업부터 뜨고, 무엇을 바꿀지 확인해 드릴게요.");
  return lines.join("\n");
}
