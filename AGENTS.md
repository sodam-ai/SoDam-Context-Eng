# SoDamContext — AI 지침서 (Codex · AGENTS.md)

> 이 파일은 **코덱스(Codex)** 가 이 플러그인을 만들거나 고칠 때 읽는 "AI 사용설명서"입니다.  
> 클로드코드용은 `CLAUDE.md`를 참조하세요.

---

## 이 도구가 하는 일

**SoDamContext**는 코드를 모르는 사람도 AI(클로드코드·코덱스)가 내 프로젝트를 잘 이해하도록 도와주는 도구입니다.

- `CLAUDE.md`(클로드코드용)와 `AGENTS.md`(코덱스용)를 **건강하게 만들고·점검하고·고쳐줍니다**
- 대상: 코드를 한 번도 안 짜본 완전 초보자 · 한국어 우선
- 형태: 클로드코드 플러그인 + 코덱스 스킬

---

## 역할 (코덱스가 이 도구로 할 수 있는 것)

| 역할 | 명령어(클로드코드 `/sodam-context:*`, 코덱스는 자연어로 같은 파일 읽음) |
|------|------------|
| AI 사용설명서 만들기 (문진) | `sodam-context:intake` |
| AI 사용설명서 건강검진 | `sodam-context:checkup` |
| 규칙만으로 못 잡는 문제(모순·낡음 등)를 AI가 직접 판단(선택, 매번 동의 필요) | `sodam-context:checkup-deep` |
| 반복되는 줄 안내·예전 백업 되돌리기 (처방, 설명서는 안 바꿈) | `sodam-context:treat` |
| 두 설명서 동기화 점검 | `sodam-context:sync` |
| (저장 시도 시 자동) 200줄/32KiB 초과·확정 비밀키 사전 차단 | hook, 명령 아님 — 아래 "예방 hook" 참조 |

---

## 절대 하지 마 (DO NOT)

1. **사용자 동의 없이 파일을 고치지 마.** 항상 백업 먼저, 미리보기 먼저, 동의 받은 후에만 실행.
2. **비밀키를 자동으로 삭제하지 마.** 오탐 위험이 있으니 발견 → 경고 → 사용자가 결정.
3. **설명서를 키우지 마.** 이 도구의 목적은 "작게". 처방은 설명서를 바꾸지 않는다(자동 삭제를 다시 넣지 마 — 내용 손상이 반복해서 나왔다).
4. **안전·금지 규칙을 지우지 마.**  
   `금지` · `never` · `must` · `항상` · `secret` · `절대` · `반드시` · `하지 마` · `금함` · `forbidden` 이 포함된 줄은 건드리지 마.
5. **플러그인 폴더 밖(`../`) 파일을 참조하지 마.** 캐시 복사 시 경로가 깨짐.
6. **비밀키 값을 읽거나 출력하지 마.** "있다·없다·몇 번째 줄"만, 값은 항상 마스킹(`…REDACTED`).
7. **외부로 데이터를 보내지 마.** 100% 로컬 도구. 네트워크 전송 0.
8. **전문 용어를 기본 화면에 그대로 노출하지 마.** "CLAUDE.md" → "AI 사용설명서", "왜?"에만 진짜 용어.
9. **매니페스트에 광범위 권한을 선언하지 마.** `Bash(*)` · `bypassPermissions` · 동적 백틱 사용 금지.
10. **"100% 안전"이라고 표현하지 마.** 도구의 한계를 정직하게 알려줘.

---

## 항상 해 (ALWAYS DO)

- **바꾸기 전에 미리보기(전/후)를 보여줘**
- **고치기 전에 백업을 만들어** (`.sodamcontext/backups/`)
- **에러는 초보자도 알아듣는 쉬운 한국어로** 설명해
- **"왜?"를 물으면 진짜 이유와 출처**를 알려줘
- **만든 설명서는 200줄 이하, 비밀키 0건**으로 유지해 (Anthropic 권장)
- **스킬 본문은 짧게, 중요한 지시는 맨 위에** (압축 시 위쪽이 먼저 살아남음)
- **오탐이 있을 수 있는 항목은 "의심"으로만** 표시해 (확정 아님)

---

## 기술 구조 (코덱스가 알아야 할 것)

```
SoDamContext/
├── .claude-plugin/plugin.json    ← 플러그인 메타데이터 (수정 금지)
├── commands/                     ← 클로드코드 슬래시 진입점(`/sodam-context:*`) + 코덱스 자연어가 읽는 본문
│   ├── checkup.md                ← 건강검진
│   ├── checkup-deep.md           ← 깊은 검진(Phase3, AI 직접 판단·선택 기능)
│   ├── intake.md                 ← 문진(처음 만들기)
│   ├── treat.md                  ← 처방(반복 줄 안내·백업 되돌리기)
│   └── sync.md                   ← 두 설명서 동기화 점검
├── hooks/                        ← Phase2 예방(저장 전 자동 차단) — Write|Edit만 감지, Bash 아님
│   └── hooks.json                ← PreToolUse 등록 → `lib/prevent-write.mjs` 호출
├── lib/                          ← 번들 스크립트 (Node.js ESM)
│   ├── checkup-cli.mjs           ← 검진/백업/미리보기/처방/복구/동기화/심층검진 오케스트레이터(JSON 출력)
│   ├── checkup-rules.mjs         ← 규칙 기반 검진 로직(줄수/바이트·린트중복)
│   ├── scan-secrets.mjs          ← 비밀키 탐지 (값 미출력·마스킹, allowlist로 예시키 오탐 제외)
│   ├── prevent-write.mjs         ← 예방 hook 판정 로직(저장 전 deny/ask/allow)
│   ├── path-safety.mjs           ← 민감 경로(.ssh·.aws 등) 쓰기/복원 차단, 심볼릭링크 해석
│   ├── sync-check.mjs            ← 두 설명서 안전규칙 불일치 리포트(읽기전용)
│   ├── intake-verify.mjs         ← 생성 텍스트 안전 검증(쓰기 전 게이트)
│   ├── treat.mjs                 ← 처방(파일을 안 바꿈 · 반복 줄 번호 안내만)
│   ├── treat-verify.mjs          ← 내용 보존 검증(지금은 CLI에서 안 씀 · 쓰기를 다시 켜면 필수)
│   ├── backup.mjs                ← 원자적 백업·복구(.gitignore 자동·Harness 위임/폴백)
│   ├── checkup-freshness.mjs     ← 정기 점검 알림(30일 경과 시 안내, Phase3)
│   ├── checkup-history.mjs       ← 검진 이력 축적(.jsonl, 점수·개수만·원문 없음, Phase3)
│   ├── health-score.mjs          ← 참고 점수 계산("검증 전" 라벨 항상 동반, Phase3)
│   └── codex-merge.mjs           ← 코덱스 AGENTS.md 병합체인·32KiB·config.toml 감지
├── rules/                        ← 설정 파일 (JSON) — 하드코딩 금지, 데이터 주도
│   ├── checkup-rules.json        ← 검진 항목 정의
│   ├── thresholds.json           ← 임계 수치 (줄수·바이트·건강점수·낡음 일수)
│   ├── secret-patterns.json      ← 비밀키 패턴 + allowlist(예시/플레이스홀더 오탐 제외)
│   └── safe-keywords.json        ← 처방 시 보존할 안전키워드
├── .github/workflows/test.yml    ← CI(2026-09-01 추가) — push·PR 시 새 clone 상태에서 npm test+selftest 자동 실행
├── AGENTS.md                     ← 이 파일 (코덱스용)
├── CLAUDE.md                     ← 클로드코드용 (첫 줄 @AGENTS.md)
├── LICENSE                       ← Apache-2.0
└── NOTICE                        ← 의존성 고지
```

### 핵심 원칙 (코덱스용 요약)

- **규칙으로 확실한 것**: 줄 수(군더더기), 키워드 매칭(린트 중복) → `lib/checkup-rules.mjs` 사용
- **AI 판단이 필요한 것**: 모순·낡음·새는 전문지식·맥락없는 참조 → "의심" 톤으로만 표시
- **비밀키**: `lib/scan-secrets.mjs` — 값은 절대 읽지 않고 있다·없다만
- **백업**: `.sodamcontext/backups/` — `.gitignore` 자동 추가, 타임스탬프 파일명
- **임계 수치**: `rules/thresholds.json` 에서만 읽음 (코드에 하드코딩 금지)
- **예방(Phase2)**: `hooks/hooks.json`+`lib/prevent-write.mjs` — `CLAUDE.md`/`AGENTS.md` 저장 시도(Write·Edit)를 가로채 확정 비밀키·크기초과를 사전 차단(새 판정 로직 없이 위 규칙 재사용, fail-open 설계)
- **민감 경로 보호**: `lib/path-safety.mjs` — `.ssh`·`.aws` 등 자격증명 폴더·시스템 경로에 쓰기/복원 시도를 차단(심볼릭 링크 우회도 해석)

---

## 사용하는 명령

코덱스는 슬래시 명령이 없어 자연어로 부르지만, 실제 지시문은 아래 `commands/*.md`에 있습니다(클로드코드는 같은 파일을 `/sodam-context:*`로 직접 호출):

| 명령 이름 | 파일 위치 | 언제 씀 |
|-----------|-----------|---------|
| `sodam-context:intake` | `commands/intake.md` | AI 사용설명서 처음 만들 때 |
| `sodam-context:checkup` | `commands/checkup.md` | 건강검진 할 때 |
| `sodam-context:checkup-deep` | `commands/checkup-deep.md` | 규칙으로 못 잡는 문제까지 AI가 직접 판단할 때(선택, 매번 동의 필요) |
| `sodam-context:treat` | `commands/treat.md` | 문제 고칠 때 |
| `sodam-context:sync` | `commands/sync.md` | 두 설명서 동기화 점검할 때 |

---

## 한계 (정직 고지)

- 이 도구는 **"100% 정확"을 보장하지 않습니다.** "의심" 항목은 오탐이 있을 수 있어요.
- 코덱스 `AGENTS.md`는 **32KiB(32,768바이트)** 까지만 읽혀요. 한글 1자 = 3바이트.
- 비밀키 탐지는 **정규식 기반**이라 새로운 패턴은 놓칠 수 있어요.
- `@로 가져오기`는 토큰을 줄이지 않아요. `@파일`도 시작할 때 전체 로딩됩니다.

---

## 라이선스

Apache-2.0 — SoDam AI Studio, 2026
