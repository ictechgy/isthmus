# MCP 서버 (`isthmus serve`)

`isthmus serve`는 stdio 위에서 MCP(Model Context Protocol)를 말한다.
코딩 에이전트(Claude Code, Devin, 호환 클라이언트)가 이 프로세스를 자식으로 띄우고,
여덟 개의 분석 도구를 JSON-RPC `tools/call`로 호출한다. 각 도구는 대응하는 CLI
명령과 정확히 같은 실행 경로·보고서 형식·한계 보고를 재사용한다 — MCP 응답에
담기는 문서는 파이프로 받은 CLI 출력과 동일하다.

## 실행과 연결

서버는 인자 없이 시작하고, 한 줄에 JSON-RPC 메시지 하나씩 주고받는다(newline-delimited).
한 프레임은 LF를 제외한 원시 UTF-8 기준 최대 1 MiB다(CRLF의 CR은 포함).
초과 프레임은 다음 LF까지 버리고 id=null인 -32700 오류를 한 번 반환한 뒤 다음 요청을 처리한다.
잘못된 UTF-8도 같은 오류 코드로 거부하며 입력 본문은 되돌려 보내지 않는다.
응답 쓰기가 끝날 때까지 다음 요청 처리를 기다려 느린 stdout 소비자에 대한 역압을 유지한다.
stdin이 닫히면 종료 코드 0으로 끝난다. 세션 상태를 쌓지 않으므로 재시작해도 잃는 것이 없다.

```bash
isthmus serve            # MCP stdio 서버로 실행
isthmus serve --verbose  # usage 64 — 플래그는 없다
```

클라이언트 설정 예시(개념적 — 클라이언트별 키 이름은 다르다):

```json
{ "command": "isthmus", "args": ["serve"] }
```

지원 프로토콜 버전은 `2025-06-18`·`2025-03-26`·`2024-11-05`다. `initialize`가
요청한 버전을 지원하면 그대로 협상하고, 모르는 버전에는 최신 지원 버전을 제안한다.
`notifications/*` 알림에는 응답하지 않고, 배치 요청은 거부한다(-32600).

## 도구

`documents`를 받는 도구의 `documents`는 GRAPH-EXCHANGE v1/v2 브리지 사실 문서 경로 2개 이상이다(`impact`는 v1만 받는다).
`arguments`가 객체가 아니거나, 스키마에 없는 이름이거나, 광고한 `minItems`보다 짧은 배열이면 -32602다
(`preflight`·`trace`는 context 경로 하나를 받는다).
`check`·`query`는 target `http` 문서도 받아 CLI와 같은 http 진단(`scope` 포함)과 `route:` 주체를
내고, 나머지 도구는 http 문서를 CLI와 같은 원인 문구로 거부한다. 귀속되지 않은 호출의 경로·host는
어떤 응답에도 싣지 않는다.
경로는 서버 프로세스의 작업 디렉터리 기준으로 해석된다 — 클라이언트는 읽을 수 있는
경로만 넘겨야 한다. `documents`·`context`·`runtime[]`(`preflight`) 경로와 `query`의 `name`은 `--` 뒤 위치 인수로
넘기므로 `-`로 시작해도 CLI 플래그로 읽지 않고 경로·이름으로 읽는다. 값으로 넘기는 인자(`impact`의 `file`·`symbol`·
`changes`·`runtime`·`revision`, `preflight`의 `expectations`·`revision`·`explain`)는 CLI처럼 `-`로 시작하면 사용법
오류(`isError`)다. `diff`의 `before`·`after` 원소는 CLI의 diff 인수와 같은 규칙으로 읽는다(`-`로 시작하면 사용법
오류, `--strict`는 strict 플래그).

| 도구 | 대응 명령 | 선택 인자 |
|---|---|---|
| `check` | `isthmus check` | `strict` |
| `query` | `isthmus query` | `name`(필수, `relation:<name>`이면 persistence 관계, `route:[<METHOD> ]<template>`이면 http route 질의) |
| `graph` | `isthmus graph` | `format: json\|dot\|mermaid` |
| `diff` | `isthmus diff` | `before`/`after`(필수), `strict` |
| `impact` | `isthmus impact` | `file`·`symbol`·`changes` 중 정확히 하나(필수), `runtime`, `revision`, `strict`, `compact` |
| `preflight` | `isthmus preflight` | `context`(필수), `runtime[]`, `expectations`, `revision`, `summary`, `limit`, `explain`, `strict`, `compact` |
| `retentions` | `isthmus retentions` | `producer`(필수, `cartograph` 또는 `kartograph`; Kotlin은 개발 빌드) |
| `trace` | `isthmus trace` | `context`(필수), `maxChains`(1~1,000, 기본 10), `maxRows`(1~10,000, 기본 25), `strict`, `compact` |

## 응답 의미

- 보고서 JSON은 `content[0].text`에 문자열로 담긴다 — CLI stdout과 동일한 문서다.
- 명령의 stderr(질의 힌트·원인 메시지)가 있으면 두 번째 text 블록으로 뒤따른다.
- `isError`는 **문서를 만들지 못한 실패**(usage 64, 입력/내부 2)에만 세운다.
  `query`의 `notFound`(64)나 `check --strict`의 발견(1)은 정답 문서를 실은 정상
  응답이다 — 문서 안의 `status`·`summary`·`limitations`가 판정 근거다.
- 발견·한계·미해석 사실은 CLI와 같은 규칙으로 보존된다. `isError: false`와 빈
  결과를 완전성의 증거로 읽지 않는다 — `limitations`를 함께 본다.

## 범위와 주의점

- 서버는 호출자의 파일 읽기 권한을 그대로 상속한다 — MCP 표면 자체에는 인증이 없다.
  부모 에이전트가 이미 읽을 수 있는 파일만 도구 인자로 넘기는 모델이며, 네트워크
  노출은 하지 않는다(stdio 전용).
- 도구는 CLI와 같은 리더로 일반 파일만 읽는다. FIFO·장치·디렉터리 경로는 열지 않고 읽기 실패(`isError`)로 답하므로,
  요청을 하나씩 처리하는 세션이 한 요청 때문에 멈추지 않는다. 그 입력의 크기 상한(UTF-16 길이)의 3배 바이트를 넘는
  일반 파일은 다 읽어도 상한에 걸리므로 메모리에 올리지 않고, 다 읽은 뒤 길이 검사에 걸렸을 때와 같은 크기 상한
  오류(`isError`)로 답한다. 읽는 중 커지는 파일도 그 바이트+1에서 읽기를 멈추고 같은 오류로 답한다.
- `--update-baseline`·`--output` 같은 파일 쓰기 경로는 도구 인자로 열지 않았다.
- `trace`([TRACE](TRACE.md), 개발 중)는 **항상 출력 상한과 함께** 실행한다 — 도구는 `--max-chains`·`--max-rows`를
  기본값(10·25)이나 인자 값으로 넘긴다. 상한은 목록마다 적용되고, 자른 곳은 보고서의 `truncation.omitted`에
  JSON 경로·원래 개수·남긴 개수로 적힌다(앞 1,000개까지, 전체 수는 `omittedLists`). `summary`와 `strict` 판정은 자르기 전 보고서 기준이다. 잘린 응답의
  짧은 목록을 "영향 없음"으로 읽지 않는다 — 더 보려면 selection을 좁힌 context로 다시 부르거나 상한을 올린다.
  `upstreamDepth`(1..8)는 `--upstream-depth`로 넘어간다([전이 추적](TRACE.md#전이-추적-upstreamdepth)).
  입력 context는 보통 `scripts/capture-trace.mjs`가 만든다(도구는 생산자를 실행하지 않는다). context의 surface member·`libraries`
  ([HTTP-SURFACE](HTTP-SURFACE.md), [TRACE](TRACE.md#library-공유-sdk-저장소))도 CLI와 같이 읽는다(surface 파일 sha256 대조 포함).
- `surface export`와 `diff --http`는 도구로 열지 않았다. surface는 게시자가 CI에서 만들어 배포하는 artifact이고, `diff --http`는
  bridge `diff` 도구와 입력 모양이 달라 출력 상한과 함께 따로 정한다.
- `check --pairs`는 도구로 열지 않았다. 쌍 목록은 생산자 root를 뽑는 기계용 중간 산출물이고(capture가 쓴다) 전체
  project의 모든 매치를 한 번에 싣는다. 에이전트가 특정 relation·route의 양쪽 끝을 볼 때는 주체 하나로 좁혀지는
  `query relation:<name>`·`query route:…`가 같은 끝점을 준다([결정](API-IMPACT-PLAN.md#미결-결정)).
- 이것은 제품 명령의 **트랜스포트**다. 새 분석이나 새 보고서 형식을 추가하지 않고,
  교환 계약(GRAPH-EXCHANGE)의 범위를 넓히지도 않는다.
