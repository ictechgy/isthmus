# 9개 그래프 도구 공통 MCP·CLI 규격과 적합성 하네스

Tier 2 · 2027-01-02 · 소유 저장소: isthmus · 규격 정본: [MCP-CLI-STANDARD.md](../MCP-CLI-STANDARD.md)

## 문제

9개 그래프 도구(`isthmus`와 8개 생산자)는 `GRAPH-EXCHANGE` 데이터 계약과 `Lean Harness`를 공유하지만,
MCP 서버와 CLI 표면은 제각각이다. `pythograph`·`tsograph`는 MCP가 없고, 나머지 7개도 실행 명령
(`serve` vs `mcp`), 프로토콜 버전, 툴 접두사, `structuredContent` 출력, CLI 플래그가 달라 에이전트와
사용자가 도구마다 다른 규칙을 익혀야 한다.

## 불변식

1. 공통 규격 정본은 `isthmus`의 `docs/MCP-CLI-STANDARD.md` 하나다.
2. MCP 서버는 stdio newline-delimited JSON-RPC 2.0을 말하며, 4개 프로토콜 버전
   (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`)을 협상하고 미지원 버전에는 최신 지원 버전을 제안한다.
3. 1 MiB 초과 라인·잘못된 JSON은 `-32700`, 배치 요청은 `-32600`, 알 수 없는 메서드는 `-32601`을 반환하고
   세션을 유지한다. `notifications/*`에는 응답하지 않으며 stdin EOF 시 종료 코드 `0`으로 끝난다.
4. 표준 MCP 툴 이름은 접두사 없는 짧은 이름(`summary`, `discover`, `query`, `impact`, `change_impact`,
   `path`, `cycles`, `dead`, `rules`)을 쓰며, 기존 `<tool>_*` 등은 호환 별칭으로 유지한다.
5. `tools/call` 성공 응답은 `content[0].text`와 `structuredContent`를 함께 제공하고, 도구 인자/실행 오류는
   `isError: true`, 정상 분석 결과(`notFound`·`stale`·위반 발견 포함)는 `isError: false`다.
6. CLI 종료 코드는 기존 호환을 깨지 않는 `0 / 1 / 2 / 64` 4코드 체계를 따른다.
7. `scripts/verify-mcp-conformance.mjs`는 규격을 만족하는 서버에서 통과하고, 위 프로토콜·응답 불변식을
   위반하는 서버에서 실패한다. 기존 `isthmus` 제품 동작·교환 벡터·패키지 계약은 바뀌지 않는다.

## 비목표

- 이 PR에서 `isthmus` 또는 8개 생산자 제품 코드를 수정하지 않는다(Phase 2·3에서 저장소별 PR로 진행).
- 네트워크 전송(HTTP/SSE) 지원이나 언어별 분석 의미 통일.
- `conformance/` 데이터 교환 벡터나 `docs/GRAPH-EXCHANGE.md` 변경.

## 결정

- 툴 네이밍은 접두사 없는 짧은 이름을 표준으로 삼는다. MCP 클라이언트가 서버 네임스페이스를 자동 부착하므로
  접두사를 중복하지 않고, 기존 `<tool>_*`·`dartograph_explore`는 별칭으로 하위 호환을 유지한다.
- 적용 순서는 `isthmus` 규격·하네스(Phase 1) → `pythograph`·`tsograph` MCP 신규 구현(Phase 2) →
  기존 7개 도구 점진 정렬(Phase 3)이다.
- CLI 종료 코드는 `64`를 이미 쓰는 6개 도구와 `isthmus capture` 호환을 위해 `0 / 1 / 2 / 64`를 유지한다.
- 적합성 하네스는 Node 내장 API만 사용하며, 점진 이관을 위해 `--profile v1`(전체 규격)과
  `--profile baseline`(전환 전 기존 서버 기본 프레이밍 검증)을 지원한다.

## 수용 기준

| 대상 | 확인 |
|---|---|
| 규격 준수 모의 MCP 서버 | `verify-mcp-conformance.test.mjs`에서 `--profile v1` 통과 |
| 프로토콜·프레이밍·응답 위반 변이 서버 | 같은 테스트에서 위반 항목별 실패 반환 |
| 현재 `isthmus serve` | `--profile baseline`으로 실제 프로세스 스모크 검증 통과 |
| 기존 `isthmus` 전체 검증 | `npm run verify` 및 `graph-harness.mjs` Tier 2 PASS |

## 도입과 복구

1. 이 PR을 `isthmus`에 병합한다.
2. `pythograph`·`tsograph`가 Phase 2에서 `--profile v1`을 통과하는 MCP 서버를 추가한다.
3. 기존 7개 도구가 Phase 3에서 별칭을 유지하며 `--profile v1`에 정렬한다.

문제가 생기면 `scripts/verify-mcp-conformance.mjs`와 문서만 되돌리면 되며 기존 제품 코드에는 영향이 없다.
