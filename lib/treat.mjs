// SoDamContext — treat.mjs
// 처방 라이브러리: 안전키워드 보존 + 처방 규칙 + 미리보기 생성 (PRD 01/02/03/04/07)
// ★ 이 파일은 파일을 직접 쓰지 않는다 — 미리보기만 반환, 쓰기는 SKILL에서 사용자 확인 후
// ★ T8 방어: safe-keywords 포함 줄은 절대 처방 대상에서 제외
// ★ fail-safe: 처방 후 크기가 더 커지면 거부
// ★ 비밀키 자동삭제 금지 (오탐 위험 — 사용자가 직접 결정)
// ★ 내용이 있는 줄은 지우지 않는다(빈 줄 정리만) — treat-verify.mjs가 적용 직전에 다시 확인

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
    // 파일 없으면 빈 배열 (처방 규칙만 적용)
    return [];
  }
}

// 줄이 safe-keyword를 포함하는지 확인 (T8 방어)
export function isSafeLine(line, keywords) {
  const lower = line.toLowerCase();
  return keywords.some((k) => lower.includes(k));
}

// ── 처방 규칙 ────────────────────────────────────────────────────────────
// ★2026-11-26 안전 수정: '같은 글자의 줄은 중복이니 지운다'는 규칙을 없앴다. 코드블록 표시·명령·
// 표 머리줄·다른 항목 아래의 같은 절차처럼 정상적으로 반복되는 줄까지 지워 문서를 망가뜨렸다.
// 이제 자동으로 지우는 것은 '코드가 아닌 곳의 불필요한 빈 줄'뿐이고, 반복되는 줄은 번호만 알린다.

// 줄마다 '손대면 안 되는 구간'인지 표시한다: 코드블록(```, ~~~), <pre>, 문서 맨 위 머리말(---).
// 닫히지 않은 구간은 파일 끝까지 보호한다(애매하면 손대지 않는 쪽).
function protectedLines(lines) {
  const out = new Array(lines.length).fill(false);
  let fence = null;
  let inPre = false;
  let inFrontMatter = (lines[0] || "").replace(/^\uFEFF/, "").trim() === "---";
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
  // 짝이 끝까지 안 맞으면 어디가 코드인지 잘못 읽었을 수 있다 → 파일 전체를 보호
  return fence || inPre || inFrontMatter ? out.fill(true) : out;
}

// '빈 줄'은 일반 공백·탭만 있는 줄이다. 전각 공백 등은 마크다운에서 내용으로 취급된다.
export const isBlankLine = (line) => /^[ \t]*\r?$/.test(line);

// 들여쓴 코드: 앞 공백이 4칸 이상. 탭은 다음 4의 배수 칸까지 간다(공백+탭도 4칸).
function isIndentedCode(line) {
  let column = 0;
  for (const ch of line || "") {
    if (ch === " ") column += 1;
    else if (ch === "\t") column += 4 - (column % 4);
    else break;
    if (column >= 4) return true;
  }
  return false;
}

// CommonMark에서 빈 줄이 '내용'일 수 있는 블록은 울타리 코드, 원본 HTML 블록(pre·script·style·textarea·
// <!·<?), 들여쓴 코드다. 앞의 둘은 '시작될 수 있는' 표시가 처음 나온 줄부터 끝까지 지우지 않는다(끝나는
// 곳을 해석하려던 방식은 검토 때마다 빈틈이 나왔다). 들여쓴 코드는 위의 칸 계산으로 거른다.
const MAY_OPEN_VERBATIM = /```|~~~|<(?:pre|textarea|script|style|!|\?)/i;
// 표준 밖의 머리말 형식(+++ ;;; {)은 끝을 해석하지 않고 파일 전체를 그대로 둔다. (--- 머리말은 아래 함수가 처리)
const OTHER_FRONT_MATTER = /^(\+\+\+|;;;|\{)/;

// 빈 줄을 지우면 안 되는 줄. 기존 보호 구간에 조건을 '더하기만' 하므로 지우는 범위는 넓어지지 않는다.
function keepBlankLines(lines) {
  const guarded = protectedLines(lines);
  if (OTHER_FRONT_MATTER.test((lines[0] || "").replace(/^﻿/, "").trim())) return guarded.map(() => true);
  const first = lines.findIndex((l) => MAY_OPEN_VERBATIM.test(l));
  return first < 0 ? guarded : guarded.map((kept, i) => kept || i >= first);
}

/**
 * 연속 3줄 이상의 빈 줄 → 1줄 (1~2개 연속은 그대로 둠). 코드로 보이는 곳은 건드리지 않는다.
 * 반환: { lines, removedLineNumbers }  (줄 번호는 원본 기준 1부터)
 */
function collapseBlankLines(source) {
  // split("\n")이 마지막 개행 뒤에 만드는 빈 요소는 '빈 줄'이 아니다 — 떼어 두었다가 되돌린다.
  const endsWithNewline = source.length > 1 && source[source.length - 1] === "";
  const lines = endsWithNewline ? source.slice(0, -1) : source;
  const guarded = keepBlankLines(lines);
  const result = [];
  const removedLineNumbers = [];
  let i = 0;

  while (i < lines.length) {
    if (!isBlankLine(lines[i]) || guarded[i]) {
      result.push(lines[i]);
      i++;
      continue;
    }
    const start = i;
    while (i < lines.length && isBlankLine(lines[i]) && !guarded[i]) i++;
    const nearIndentedCode = isIndentedCode(lines[start - 1]) || isIndentedCode(lines[i]);
    // 줄바꿈 없이 파일이 끝나는 빈 줄 묶음은 그대로 — 줄이면 CR만 홀로 남을 수 있다
    const atOpenEnd = i === lines.length && !endsWithNewline;
    if (i - start >= 3 && !nearIndentedCode && !atOpenEnd) {
      result.push(lines[start]); // 원래 줄바꿈 문자(CRLF 등)를 보존하려 대표 1줄만 남김
      for (let k = start + 1; k < i; k++) removedLineNumbers.push(k + 1);
    } else {
      for (let k = start; k < i; k++) result.push(lines[k]);
    }
  }

  if (endsWithNewline) result.push("");
  return { lines: result, removedLineNumbers };
}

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
 * 처방 미리보기를 생성합니다. 파일을 직접 쓰지 않습니다.
 *
 * @param {string} content 원본 파일 내용
 * @returns {{
 *   proposed: string,         // 처방 후 전체 내용
 *   originalLines: number,    // 원본 줄 수
 *   proposedLines: number,    // 처방 후 줄 수
 *   removedCount: number,     // 제거된(빈) 줄 수
 *   removedItems: Array,      // 제거 위치 { lineNum, rule, content: "" }
 *   duplicates: Array,        // 반복되는 줄 { line, firstLine } — 지우지 않음
 *   shrunk: boolean,          // 처방 후 더 작아졌는지
 *   safe: boolean,            // 처방 적용 가능 여부 (크기 감소 확인)
 *   harnessAvailable: boolean // SoDamHarness 설치 감지 — 호출자가 백업 방식 결정에 사용
 * }}
 */
export function generateTreatPreview(content) {
  const originalLines = content.split("\n");
  const step = collapseBlankLines(originalLines);
  const proposed = step.lines.join("\n");
  const removedItems = step.removedLineNumbers.map((lineNum) => ({ lineNum, rule: "blank-line", content: "" }));

  const shrunk = proposed.length < content.length;
  const safe = shrunk; // 처방 후 크기가 줄었을 때만 적용 허용

  return {
    proposed,
    // ★수정(회귀 발견): originalLines.length/step.lines.length는 split("\n")이 만드는
    // 트레일링 빈 요소(파일이 개행으로 끝나면 생김)까지 "줄"로 세어 checkup-rules.mjs의
    // countLines()(같은 파일을 세는 '공식' 기준)보다 항상 1 더 많이 보고했다. 표시용 값은 같은 기준으로 센다.
    originalLines: countLines(content),
    proposedLines: countLines(proposed),
    removedCount: removedItems.length,
    removedItems,
    duplicates: findDuplicateLines(originalLines),
    shrunk,
    safe,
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
