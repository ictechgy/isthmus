# 9개 그래프 도구 공통 MCP·CLI 규격 (v1)

이 문서는 `ictechgy/*` 그래프 도구 9종(`isthmus`, `cartograph`, `kartograph`, `gartograph`,
`rustograph`, `pythograph`, `dartograph`, `tsograph`, `schemagraph`)이 공유하는
**MCP 서버 프로토콜**과 **CLI 인터페이스**의 정본 규격이다.

규격의 기계 검증기는 [scripts/verify-mcp-conformance.mjs](../scripts/verify-mcp-conformance.mjs)다.
데이터 교환 계약([GRAPH-EXCHANGE.md](GRAPH-EXCHANGE.md))이나 PR 판정 규칙([HARNESS.md](HARNESS.md))은
각 정본 문서를 따른다.

---

## 1. 원칙

1. **CLI 동등성(Thin Transport)**: MCP 도구는 대응하는 CLI 분석 엔진·보고서·`limitations`를 그대로
   재사용하는 **읽기 전용** 트랜스포트다. MCP를 통한 파일 생성·수정·삭제는 금지한다.
2. **표면 통일, 도메인 존중**: 실행 방법·프로토콜·공통 툴 이름·인자·응답 봉투·CLI 플래그는 하나로
   맞추고, 언어·도메인 고유 기능은 확장 툴로 둔다.
3. **무중단 하위 호환**: 기존 서브커맨드(`serve`), 기존 툴 이름(`<tool>_*`, `dartograph_explore`),
   기존 플래그(`--dir`, `--graph`, `--out`)는 최소 1개 마이너 릴리스 이상 별칭(alias)으로 유지한다.
4. **침묵 오답 금지**: 응답 크기나 항목 수를 잘랐을 때는 반드시 `truncated: true`와 생략 정보를 남기고,
   분석 한계는 `limitations`로 보존한다.

---

## 2. CLI 공통 규격

### 2.1 표준 서브커맨드

도구가 해당 기능을 지원하면 아래 서브커맨드 이름을 표준으로 사용한다.

| 서브커맨드 | 역할 | 전환/호환 규칙 |
|---|---|---|
| `mcp` | MCP stdio 서버 실행 | **표준**. `isthmus`·`cartograph`·`schemagraph`는 `mcp`를 추가하고 기존 `serve`를 호환 별칭으로 유지한다. |
| `query` | 단일 심볼·모듈·경계·객체 조회 | 공통 |
| `impact` | 심볼·파일 기준 영향 분석 | 공통 (`affected` 등 도메인 별칭 유지 가능) |
| `cycles` | 순환 의존성 탐지 | 공통 |
| `dead` | 미도달/미사용 대상 탐지 | 공통 |
| `rules` | 아키텍처·의존성 규칙 검사 | 공통 (`schemagraph lint` 등 도메인 별칭 유지 가능) |
| `graph` | 그래프 산출/내보내기 | 공통 |
| `routes` / `schema` | `GRAPH-EXCHANGE` HTTP·persistence 사실 추출 | 기존 표준 유지 |
| `diff` | 두 스냅샷·문서 비교 | 공통 |

### 2.2 표준 플래그

| 의미 | 표준 플래그 | 호환 별칭 (유지) |
|---|---|---|
| 분석 대상 프로젝트 루트 | `--project <dir>` | `--dir`, `--root` |
| 사전 스냅샷 입력 파일 | `--graph-file <file>` | `--graph` |
| 출력 형식 | `--format <fmt>` | — (기계 판독용 `json` 필수) |
| 출력 파일 경로 | `--output <file>` | `--out` |
| 그래프 레벨 | `--level <level>` | — |
| 탐색 깊이 / 결과 개수 상한 | `--depth <n>`, `--limit <n>` | `--max` |
| Git 변경 범위 | `--base <ref>`, `--head <ref>`, `--since <range>` | — |

### 2.3 종료 코드 (`0 / 1 / 2 / 64`)

기존 도구와 `isthmus` capture 하네스(`acceptExitCodes: [0, 64]`)의 호환을 보존하기 위해
4코드 체계를 표준으로 삼는다.

| 코드 | 의미 |
|---|---|
| `0` | 정상 실행 완료 (위반 없음) |
| `1` | 분석 완료, `--strict` / `rules` / `check` 위반 발견 |
| `2` | 입력 파일·스냅샷·자원 상한·분석 실패 (또는 `64`를 분리하지 않는 도구의 사용법 오류) |
| `64` | 사용법·인자 오류 또는 `query` 미발견(`notFound`, 보고서 문서는 출력) |

---

## 3. MCP 프로토콜·트랜스포트 규격

### 3.1 Transport와 프레이밍

- **stdio 전용**, **newline-delimited JSON-RPC 2.0** (LSP `Content-Length` 헤더 미사용).
- stdout에는 JSON-RPC 응답만 쓴다. 사람용 로그·진단은 stderr로만 출력한다.
- **라인 상한**: LF 제외 원시 UTF-8 기준 **1 MiB (1,048,576 bytes)**.
  - 초과 라인은 다음 LF까지 폐기한 뒤 `{"jsonrpc":"2.0","id":null,"error":{"code":-32700,...}}`을
    1회 반환하고 세션을 유지한다.
- 잘못된 UTF-8 및 JSON 구문 오류는 `-32700`을 반환하고 세션을 유지한다.
- 배치(JSON 배열) 요청은 `-32600`으로 거부하고 세션을 유지한다.
- `notifications/*` 알림(특히 `notifications/initialized`)에는 응답을 출력하지 않는다.
- 알 수 없는 메서드는 `-32601`을 반환한다.
- stdin EOF 시 종료 코드 `0`으로 정상 종료한다.

### 3.2 프로토콜 버전 협상

모든 서버는 아래 4개 버전을 공통으로 지원한다.

```json
["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
```

- `initialize.params` 검증: `protocolVersion`(string)은 필수다. `capabilities`·`clientInfo`가
  주어졌을 때 객체가 아니면 `-32602`로 거부한다.
- 요청 버전이 지원 목록에 있으면 **그 버전을 그대로** 반환한다.
- 지원 목록에 없는 버전이면 **최신 지원 버전(`2025-11-25`)**을 제안한다.

### 3.3 Capabilities

- **필수**: `"tools": { "listChanged": false }` (또는 `{}`)
- **권장(선택)**: `"resources"` — 지원 시 공통 정적 URI 패턴 `<tool>://usage`, `<tool>://skill`을 사용한다.
- **선택**: `"prompts"`

### 3.4 보안과 자원 경계

- **읽기 전용**: `--output`·`--update-baseline` 등 쓰기 옵션은 MCP 인자로 노출하지 않는다.
- **정규 파일 전용**: FIFO·디바이스·디렉터리 경로는 열지 않고 `isError: true`로 거부한다.
- **경로 경계**: 프로젝트 상대 portable 경로(`src/app.ts`)를 기본으로 하며 상위 탈출(`..`)과
  프로젝트 경계 밖 경로를 거부한다.
- **CLI 플래그 인젝션 차단**: 내부 CLI 전달 값이 `-`로 시작해 옵션으로 해석되지 않도록 거부하거나
  `--` 뒤에 위치 인수로 분리한다.

---

## 4. MCP 툴 네이밍과 공통 툴 세트

### 4.1 짧은 표준 이름 + 레거시 별칭

- **표준**: 접두사 없는 짧은 `snake_case` 이름(`summary`, `discover`, `query`, `impact`,
  `change_impact`, `path`, `cycles`, `dead`, `rules`)을 사용한다.
  - MCP 클라이언트가 서버 이름 네임스페이스를 자동으로 붙이므로(`<server>__impact`), 툴 이름에
    서버 접두사를 중복하지 않는다.
- **하위 호환**: 기존 접두사 이름(`cartograph_*`, `gartograph_*`, `rustograph_*`) 및
  `dartograph_explore` 등은 `tools/call`에서 별칭으로 계속 수락한다.
  - `tools/list`는 기본적으로 짧은 표준 이름만 광고한다. 필요 시 `<TOOL>_MCP_LEGACY_TOOLS=1`
    환경 변수로 레거시 이름을 함께 노출할 수 있다.

### 4.2 공통 핵심 툴 (Producer 8종)

도구가 지원하는 기능에 한해 아래 이름과 핵심 인자 이름을 사용한다.

| 표준 툴 | 용도 | 표준 인자 | 기존 이름 정렬 예 |
|---|---|---|---|
| `summary` | 그래프·세션 개요, `mode`, `freshness`, `limitations` | *(선택: `level`)* | `gartograph_summary`, `rustograph_summary`, `cartograph_status`, `kartograph freshness`, `schemagraph stats` |
| `discover` | 심볼·파일·객체 검색 및 정확한 ID(USR 등) 복구 | `query` 또는 `file`, `limit`, `offset` | `discover_symbols`, `rustograph_search`, `schemagraph search` |
| `query` | 단일 대상의 호출자·의존 대상 조회 | `target` 또는 `symbol`, `depth`, `limit` | `query_symbol`, `cartograph_query`, `gartograph_query`, `rustograph_query` |
| `impact` | 지정 심볼·파일 변경의 영향 범위 | `symbols[]`, `files[]`, `depth`, `limit`, `offset` | `cartograph_impact`, `gartograph_impact`, `rustograph_impact`, `impact_query` |
| `change_impact` | Git `base`/`head`/`workingTree` 기반 변경 영향 | `base`, `head`, `workingTree`, `depth`, `limit`, `offset` | `rustograph_change_impact`, `cartograph_affected` |
| `path` | 두 대상 간 의존 경로 | `from`, `to`, `depth`, `limit` | `gartograph_path`, `rustograph_paths`, `schemagraph path` |
| `cycles` | 순환 의존성 목록 | `level`, `limit` | `gartograph_cycles`, `rustograph_cycles` |
| `dead` | 미도달/죽은 코드·객체 목록 | `level`, `limit` | `gartograph_dead`, `rustograph_dead` |
| `rules` | 아키텍처·의존성 규칙 위반 검사 | `limit` | `gartograph_rules`, `rustograph_rules` |

### 4.3 도메인 고유 확장 툴

역할이 다른 도메인 기능은 억지로 끼워 맞추지 않고 짧은 이름의 확장 툴로 유지한다.
- **`isthmus`**: `check`, `query`, `graph`, `diff`, `impact`, `preflight`, `retentions`, `trace`
- **`cartograph`**: `prepare`, `runtime_discover`
- **`schemagraph`**: `explain`, `diagnostics`, `lint`, `unused`
- **`dartograph`**: `verify`, `runtime`

### 4.4 상태 모델 (`summary.mode`)

도구 특성에 따라 아래 3가지 중 하나를 선택하고 `summary` 응답의 `mode`로 명시한다.
- `snapshot`: 시작 시 `--graph-file` 로드 (`kartograph`, `schemagraph`, 선택적 `gartograph`/`rustograph`)
- `harvest`: 시작 시 `--project` 기준 1회 색인 또는 증분 캐시 (`gartograph`, `rustograph`, `pythograph`, `tsograph`, `dartograph`)
- `prepare` / `stateless`: `prepare` 선행 호출(`cartograph`) 또는 호출별 문서 경로 전달(`isthmus`)

---

## 5. MCP 응답 봉투와 `isError` 규약

### 5.1 이중 출력 (`content` + `structuredContent`)

`tools/call` 응답은 구버전(`2024-11-05`)과 신버전(`2025-06-18`+) 클라이언트를 모두 지원하기 위해
텍스트 JSON과 구조화 객체를 함께 반환한다.

```json
{
  "content": [
    {
      "type": "text",
      "text": "{\"tool\":\"pythograph\",\"version\":\"0.4.0\",\"status\":\"ok\",\"truncated\":false,\"limitations\":[]}"
    }
  ],
  "structuredContent": {
    "tool": "pythograph",
    "version": "0.4.0",
    "status": "ok",
    "truncated": false,
    "limitations": []
  },
  "isError": false
}
```

- `content[0]`은 `{ "type": "text", "text": "<JSON>" }`이어야 하며, `JSON.parse(content[0].text)`는
  `structuredContent`와 구조적으로 동일해야 한다.
- 공통 메타 키(`tool`, `version`, `status`, `truncated`, `limitations`)는 모든 도구에서 동일한 이름과
  타입을 사용한다.
- `isError: true` 오류 응답은 `content[0].text`에 원인 메시지를 담고, `structuredContent`는 생략할 수 있다.

### 5.2 `isError` 판정

| 상황 | JSON-RPC Error | `isError` |
|---|---|---|
| JSON 구문 오류, 1 MiB 초과, 배치 요청, 알 수 없는 메서드, 잘못된 JSON-RPC params | O (`-32700`~`-32602`) | — |
| 알 수 없는 툴, 인자 범위·형식 위반, 경로 경계 탈출, 파일 없음/비정규 파일, 스냅샷 로드 실패 | X | `true` |
| 정상 분석 완료 (`notFound`, `stale`, `cycles > 0`, `rules` 위반, `check --strict` 발견 포함) | X | `false` |

---

## 6. 문서 배치와 적합성 검증

- 각 저장소는 **`docs/MCP.md`**에 MCP 실행·설정·지원 툴을 기록한다(`dartograph`의 `doc/MCP.md`는
  `docs/MCP.md`로 정렬하거나 링크 유지).
- 적합성 하네스 실행:

```bash
# v1 전체 규격 검증 (신규 구현 및 정렬 완료 도구)
node <isthmus>/scripts/verify-mcp-conformance.mjs \
  --command <tool> --arg mcp --profile v1

# 전환 전 기존 서버 기본 프레이밍·협상 스모크 검증
node <isthmus>/scripts/verify-mcp-conformance.mjs \
  --command <tool> --arg serve --profile baseline
```

### 적용 로드맵

1. **Phase 1 (`isthmus`)**: 본 규격 정본과 `scripts/verify-mcp-conformance.mjs` 도입.
2. **Phase 2 (`pythograph`, `tsograph`)**: v1 규격으로 `<tool> mcp` 신규 구현 및 `--profile v1` 통과.
3. **Phase 3 (기존 7개 도구)**: `mcp` 커맨드(`serve` 별칭), 4개 버전 협상, 짧은 툴 이름(레거시 별칭),
   `structuredContent` 이중 출력, 표준 CLI 플래그(`--project`, `--graph-file`, `--output`) 순차 정렬.
