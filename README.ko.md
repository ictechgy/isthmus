# isthmus

<img src="https://raw.githubusercontent.com/ictechgy/isthmus/main/icon.png" alt="isthmus의 왜가리 마스코트" width="112" height="112" align="right">

**에이전트는 `grep`한다. `isthmus`는 `grep`에 안 보이는 경계 파손(앱 ↔ API ↔ DB)을 커밋 전에 잡는다.**

[English](README.md)

서버 route를 `DELETE /api/v1/orders/:id`에서 `POST /api/v1/orders/:id/cancel`로 바꿨는데 웹의 ``fetch(`/api/v1/orders/${id}`)``와 iOS/Android 앱은 옛 경로를 그대로 부른다. 그래도 타입 체커(`tsc`, `swiftc`, `kotlinc`)와 `grep`은 통과한다. `isthmus`는 문자열 경계(HTTP route, 모바일 네이티브 브리지, SQL/ORM 테이블)를 넘어 언어별 그래프 사실을 조인해 이런 파손을 커밋 전에 알려 준다.

## 30초 빠른 시작

> **주의:** npm 패키지 이름은 `isthmus-cli`다. `npx isthmus`는 이름만 같은 다른 패키지를 실행한다.

```bash
# 1. 서버·클라이언트 디렉터리의 HTTP 계약 점검 (workspace 매니페스트도 설정 파일도 필요 없다)
npx isthmus-cli try ./server ./web

# 2. 편집할 때마다 점검: 안전한 편집에는 침묵하고, 클라이언트 호출이 깨질 때만 짧게 경고한다
npx isthmus-cli guard --claude-hook   # 붙여 넣을 Claude Code PostToolUse 훅 JSON을 출력한다
```

편집이 클라이언트 호출을 깨뜨리면 `guard`는 5~12줄짜리 압축 경고를 낸다.

```text
[isthmus-guard] BREAKS 2 client call(s) (2 proven)
  ✗ [js] DELETE /api/v1/orders/{} (method-mismatch) <- src/ordersApi.ts:5  | return fetch(`/api/v1/orders/${id}`, { method: 'DELETE' });
  ✗ [swift] DELETE /api/v1/orders/{} (method-mismatch) <- ios/Orders/OrdersEndpoint.swift:44  (OrdersEndpoint.cancel)
unknown: 1 coverage gap(s) (run isthmus diff --http for full evidence)
Action: update the broken caller(s) above or restore the previous route.
```

`try`와 `guard`는 디렉터리의 매니페스트를 보고 언어 생산자를 골라 실행한다. 따라서 그 생산자가 설치되어 `PATH`에 있어야 한다.

| 디렉터리의 매니페스트 | 생산자 |
| --- | --- |
| `go.mod` | gartograph |
| `Cargo.toml` | rustograph |
| `pyproject.toml`, `requirements.txt`, `manage.py` | pythograph |
| `pubspec.yaml` | dartograph (클라이언트 전용) |
| `Package.swift` | cartograph (클라이언트 전용) |
| `build.gradle.kts`, `build.gradle` | kartograph |
| `package.json` | tsograph (`--tsograph <bin>`으로 실행 파일을 바꿀 수 있다) |

매니페스트가 여럿이면 표에서 먼저 나오는 행을 따른다. 지원하는 매니페스트가 없는 디렉터리는 종료 코드 2로 끝난다. 디렉터리 대신 저장해 둔 `bridge-facts` JSON 파일을 넘겨도 된다.

## 에이전트용 출력: `--format agent`

`try`와 `guard`의 기본 출력은 `--format agent`다. 코딩 에이전트의 컨텍스트에 맞춘 짧은 텍스트다.

| 플래그 | 출력 | 쓰임 |
| --- | --- | --- |
| `--format agent` (기본) | 상태 한 줄, 깨진 호출 최대 8개(`파일:줄`과 그 소스 줄), 관찰 공백이 남았을 때의 `unknown:` 줄 | 에이전트 훅, 터미널 |
| `--format json` | `try`는 `isthmus-try` v1 문서, `guard`는 `isthmus-http-diff` v1 문서 전체 | 스크립트, CI, 전체 근거 확인 |
| `--strict` | 출력은 같고, 깨진 호출이 있으면 종료 코드 1 | 훅이나 CI 단계를 실패시킬 때 |

읽는 법:

- **침묵이 정상이다.** 편집한 파일이 캐시에 기록된 서버의 route 선언 파일이 아니거나, 내용 해시가 그대로이거나, 깨지는 클라이언트 호출이 없으면 `guard`는 0바이트를 출력하고 0으로 끝난다.
- **표식.** `✗`는 편집 전에 route와 정확히 맞던 호출이 더는 결합하지 않는다는 뜻이다. `?`는 느슨한 매치로 결합하던 호출이고, `~ … REBOUND`는 이제 다른 route에 결합하는 호출이다.
- **`unknown:`은 "깨지는 곳 없음"이 아니다.** 관찰 공백의 개수다. 결과를 믿기 전에 `--format json`으로 다시 실행하거나 `isthmus diff --http`를 실행한다.
- **종료 코드.** `--strict`가 없으면 파손을 보고해도 두 명령 모두 0으로 끝나므로 출력 텍스트를 읽어야 한다. 사용법 오류는 64, 도구 실패는 2다.
- **훅 설정.** `guard --claude-hook`은 훅 JSON을 출력한다. 그 안의 `--server`·`--client`·`--cache` 경로를 저장소에 맞게 고친다. 첫 실행(또는 `--init`)이 현재 route를 캐시 파일에 기록하고, 이후 실행은 그 기록과 비교한다.

MCP를 쓰는 에이전트는 [`isthmus serve`](docs/MCP.md)로 나머지 명령을 호출할 수 있다. [`Skills/isthmus/SKILL.md`](Skills/isthmus/SKILL.md)는 브리지 핸들러를 지우거나 이름을 바꾸기 전에 무엇을 질의해야 하는지 에이전트에게 알려 준다.

## 언제 `grep`을 쓰고 언제 `isthmus`를 쓰나

| 작업 | 맞는 도구 | 이유 |
| --- | --- | --- |
| 한 저장소 안의 심볼 검색, 1단계 호출자 찾기 | **`grep` / LSP** | 더 빠르고(`~10ms`) 준비가 필요 없으며, 유일한 이름에는 충분히 정확하다 |
| 서버 route나 HTTP method 변경이 웹·iOS·Android 호출부를 깨뜨리는지 | **`isthmus try` / `isthmus guard`** | 언어와 저장소마다 URL 템플릿 표기가 달라 `grep`은 호출부를 말없이 놓친다 |
| 모바일 네이티브 브리지(`MethodChannel`, Pigeon, RN/Expo)와 미사용 코드 오탐 | **`isthmus check` / `retentions`** | 컴파일러는 문자열로 호출되는 핸들러를 보지 못한다 |
| DB 컬럼·뷰 변경 → 백엔드 ORM/SQL → API → 앱 | **`isthmus trace` / `diff --contracts`** | 질의 한 번으로 SQL·서버 핸들러·클라이언트를 잇는다 |

## 정문 1개, 언어 엔진 8개

진입점은 `isthmus` 하나다. 8개 언어 생산자가 표준 `bridge-facts` 문서를 만들어 넘긴다.
[tsograph](https://github.com/ictechgy/tsograph)(TS/JS) ·
[pythograph](https://github.com/ictechgy/pythograph)(Python) ·
[gartograph](https://github.com/ictechgy/gartograph)(Go) ·
[rustograph](https://github.com/ictechgy/rustograph)(Rust) ·
[dartograph](https://github.com/ictechgy/dartograph)(Dart/Flutter) ·
[cartograph](https://github.com/ictechgy/cartograph)(Swift/iOS) ·
[kartograph](https://github.com/ictechgy/kartograph)(Kotlin/Java) ·
[schemagraph](https://github.com/ictechgy/schemagraph)(SQL/DB).

이 checkout의 대상은 **isthmus-cli 0.17.0**이다. 호환 생산자 세트는
cartograph **0.25.0**, kartograph **0.20.0**, dartograph **0.16.1**, schemagraph **0.7.0**,
gartograph **0.9.1**, rustograph **0.4.1**, tsograph **0.10.0**, pythograph **0.2.1**이다.
설치 명령·고정 예제·CI 예시는 [호환 버전](docs/COMPATIBILITY.md)에 있다. npm 발행본과 공개
설치로 검증한 세트는 따로 관리하므로, 설치할 버전은
[npm](https://www.npmjs.com/package/isthmus-cli)에서 확인한다.

## 설치

Node.js 22.18.0 이상이 필요하다.

```bash
npm install --global isthmus-cli   # 설치하면 CLI 이름은 `isthmus`다
isthmus --help
isthmus --version

npx isthmus-cli --help             # 설치 없이 한 번만 실행
```

생산자는 각각 따로 설치한다. 고정 버전 설치 명령은 [호환 버전](docs/COMPATIBILITY.md)에 있다.

## 명령

| 명령 | 답하는 질문 | 자세히 |
| --- | --- | --- |
| `try` | 지금 클라이언트 호출이 서버 route와 맞는가? (설정 없이) | [빠른 시작](#30초-빠른-시작) |
| `guard` | 이 편집이 클라이언트 호출을 깨뜨렸는가? | [에이전트용 출력](#에이전트용-출력---format-agent) |
| `check` | 상대편이 없는 브리지 호출·route·relation은 무엇인가? | [check가 보고하는 것](#check가-보고하는-것) |
| `query` | 채널·메서드·`relation:<name>`·`route:<template>` 하나의 양쪽은 어디인가? | [query와 graph](#query와-graph) |
| `graph` | 매치된 경계 간선은 무엇인가? (JSON, DOT, Mermaid) | [query와 graph](#query와-graph) |
| `diff` | 두 시점 사이에 무엇이 바뀌었나? (브리지 연결, `--http` route 표면, `--contracts` 필드) | [변경 전후 비교](#변경-전후-비교), [HTTP-DIFF](docs/HTTP-DIFF.md), [CONTRACT-DIFF](docs/CONTRACT-DIFF.md) |
| `trace` | route·relation·심볼·파일에서 출발하면 어떤 DB 의존자와 클라이언트 코드가 영향받는가? | [TRACE](docs/TRACE.md) |
| `trace-navigation` | 화면 URL은 어떤 HTTP 호출과 backend route에 닿는가? | [NAVIGATION](docs/NAVIGATION.md) |
| `task` | trace 작업 하나를 입력 근거·기록된 테스트와 함께 요약하면? (실험적) | [TASK-EVIDENCE](docs/TASK-EVIDENCE.md) |
| `impact` | 파일·심볼 변경이 어떤 브리지 의존에 닿는가? | [IMPACT](docs/IMPACT.md) |
| `preflight` | 생산자 분석 context로 본 변경의 언어 간 영향은? | [PREFLIGHT](docs/PREFLIGHT.md) |
| `verify-runtime` | 기록된 호출이 선언한 시나리오 기대를 충족하는가? | [RUNTIME](docs/RUNTIME.md) |
| `retentions` | cartograph·kartograph가 보존해야 할 네이티브 핸들러는? | [보존 근거](#보존-근거) |
| `extract-js` | React Native JS/TS가 부르는 네이티브 모듈·컴포넌트는? | [React Native](#react-native-호출-측-사실) |
| `surface export` | 서버 내부를 드러내지 않고 route를 다른 조직에 게시하려면? | [HTTP-SURFACE](docs/HTTP-SURFACE.md) |
| `init` / `doctor` | capture 설정 scaffold 쓰기 / 설정과 실행 파일 경로 검증 | [PREFLIGHT](docs/PREFLIGHT.md) |
| `serve` | 같은 명령을 stdio MCP 도구로 | [MCP](docs/MCP.md) |

명령 하나의 사용법은 `isthmus help <command>`로 본다.

## 동작 원리

어떤 호출은 **문자열 이름으로** 경계를 넘고, 컴파일러 인덱스는 그 문자열을 따라가지 못한다.
`MethodChannel('com.example/camera')`, `NativeModules.CameraModule`, URL 템플릿, 테이블 이름이
그렇다. 그래서:

- cartograph는 Flutter가 부르는 Swift 핸들러를 **미사용**이라고 한다 — 오탐
- 언어별 분석만으로는 "Dart가 `invokeMethod('takePhoto')`를 부르는데 Swift 쪽에 그 핸들러가
  없다"를 **빌드 전에** 잡기 어렵다 — 런타임 크래시
- "이 채널은 Swift에는 있는데 Dart 어디서도 부르지 않는다"는 경계를 넘는 사실이라 언어별 도구
  하나로는 판단할 수 없다

isthmus는 각 언어 도구가 내보낸 **사실**(채널·메서드 이름, 등록·호출 지점, route 선언과 호출,
relation 선언과 사용)을 키로 조인해 경계를 넘는 간선을 만들고 위 질문에 답한다. 그리고 그
결과를 cartograph와 kartograph에 **보존 근거로 돌려준다** — "Swift `CameraHandler.takePhoto`는
`lib/camera.dart:42`가 채널 `com.example/camera`로 부르므로 보존".

조인 도메인은 셋이다.

```
bridge        cartograph · kartograph · dartograph · JS/TS 추출기(extract-js)  ─┐
http          tsograph · pythograph · gartograph · rustograph                   │
              kartograph · cartograph · dartograph                              ├─▶ isthmus
persistence   gartograph · rustograph · kartograph · cartograph · dartograph    │
              schemagraph (SQL 카탈로그)                                       ─┘

isthmus ──▶ 경계 간선 · 불일치 보고 · 보존 근거
```

isthmus 자체는 작다. 무거운 일(각 언어의 해석)은 자매 도구가 한다.

## 사용

CLI는 자매 도구가 만든 JSON 파일을 읽는다. 생산자를 직접 실행하는 것은 `try`·`guard`와 선택적
수집 workflow뿐이다.

### 네이티브 브리지 점검

```bash
isthmus check dart-bridges.json swift-bridges.json            # 보고만 한다
isthmus check dart-bridges.json swift-bridges.json --strict   # 브리지 error가 있으면 종료 코드 1 (CI용)
```

모든 소비 명령은 호출 측(dart/js)과 수신 측(swift/kotlin) 플랫폼 문서를 최소 하나씩 요구한다.
한쪽만 있으면 한쪽 관찰을 경계 불일치로 오독하지 않도록 종료 코드 2로 거부한다.

<details>
<summary>옵션 해석과 입력 파일 규칙</summary>

옵션은 어떤 명령에서든 입력 파일 앞뒤 어디에 와도 된다
(`isthmus graph --format dot dart-bridges.json swift-bridges.json`도 동작).
`-`로 시작하는 값은 항상 다음 옵션으로 읽히므로, `-`로 시작하는 경로나 이름은
옵션 해석을 끝내는 `--` 구분자 뒤에 쓴다:
`isthmus query -- -unusual-name dart-bridges.json swift-bridges.json`.
`-h`/`--help`는 어느 위치에 있든 도움말을 내고, `isthmus help <command>`로 명령의
사용법을 볼 수 있으며, 모르는 명령은 루트 도움말을 출력한다.

입력 실패 메시지는 원인(읽기 실패, JSON 오류, 교환 계약 위반, project 불일치, 플랫폼 구성
누락, 크기 상한)과 입력 순서, 해결 방향을 구분해 전달하며 입력 본문과 경로는 노출하지
않는다.

입력 경로는 일반 파일이어야 한다. FIFO·장치·디렉터리(프로세스 치환 `<(...)`, 파이프에
연결된 `/dev/stdin` 포함)는 열지 않고 읽기 실패(종료 코드 2)로 끝나므로, 이런 입력은 파일로
저장해 넘긴다. 바이트 수가 그 입력의 텍스트 크기 상한([입력 자원 상한](docs/GRAPH-EXCHANGE.md#입력-자원-상한))의
3배를 넘는 파일은 읽지 않고 같은 크기 상한 문구로 거부하며, 읽는 중 커지는 파일도 그
바이트+1에서 읽기를 멈춘다.

</details>

### React Native 호출 측 사실

React Native 앱에서는 `isthmus extract-js`가 호출 측 문서를 직접 만든다 — JS/TS
파일이나 디렉터리를 넘기고, 결과를 자매 도구가 낸 Swift·Kotlin 문서와 함께
`check`에 넣는다:

```bash
isthmus extract-js src/ --project . > js-bridges.json
isthmus check js-bridges.json ios-bridges.json android-bridges.json
```

출력은 자매 도구가 만드는 것과 같은 `bridge-facts` 버전 1 문서라 모든 소비
명령이 그대로 받는다.

`extract-js`는 `NativeModules.*`, `TurboModuleRegistry.get*`,
`requireNativeComponent`/`codegenNativeComponent`, `requireNativeModule` 계열 호출, 해석된 멤버
호출을 읽는다. 모듈·컴포넌트 사실은 `react-native` target 안에서 이름으로 조인된다. 선택적
`mechanism` 필드가 core와 Expo 해석 경로를 구분하고(cartograph와 kartograph는 Expo Modules DSL을
스캔해 그 수출에 `mechanism: "expo"`를 표시한다), `optional: true`는
`requireOptionalNativeModule`처럼 부재를 허용하는 조회를 표시한다. 해석 규칙과 토큰 스캔 관찰
범위는 [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md)에 있다.

<details>
<summary>`extract-js`가 건너뛰는 디렉터리</summary>

디렉터리 입력에서 `node_modules`·VCS·도구 캐시 디렉터리는 어디서나, `dist`·`build`·`coverage`·`out`과
숨김 디렉터리는 `--project`로 넘긴 루트 바로 아래에서만 조용히 건너뛴다. 더 깊은 곳이나
`--project`를 생략했을 때의 같은 이름은 소스 폴더일 수 있으므로, 건너뛰면 심볼릭 링크와 함께
`skipped-js-sources:` 한계로 알리고 `check`는 쓰이지 않은 네이티브 핸들러·export·이벤트를
`-unverified`로 낸다. 읽게 하려면 그 디렉터리를 입력으로 함께 넘긴다. 파일 10,000개, 디렉터리
항목 200,000개, 깊이 64, 사실 100,000개를 넘으면 종료 코드 2다.

</details>

**RN 이벤트 경계.** `extract-js --events`와 자매 도구의 `bridges --rn-events`는 코어 RN 전역
이벤트를 별도 v2 transport로 만든다. `--events`는 이벤트 전용 문서를 선택하므로, 기존 v1
모듈·컴포넌트·메서드 사실은 그 플래그 없이 따로 실행해 수집한다. `check`·`query`·`graph`·`diff`가
리터럴 이름으로 잇고, 상대가 없는 구독·방출은 warning이다. Expo의 모듈별 이벤트와
preflight/runtime 대조는 범위 밖이다. [계약과 관찰 범위](docs/BRIDGE-RN-EVENTS.md)를 본다.

### HTTP route (개발 중)

짧은 길은 `try`와 `guard`다. 저장해 둔 문서는 `check`와 `query`가 `target: "http"` 사실로
소비한다. 서버 `route-decl`, 클라이언트 `route-call`, OpenAPI `route-contract`를 (HTTP method,
정규 경로 템플릿)으로 잇고, 세그먼트 매칭·구체성·경로 제약·경로 앵커 네 조합 규칙을 따른다.

```bash
isthmus check server-routes.json openapi.json android-calls.json ios-calls.json --pairs
isthmus query 'route:GET /api/v1/items/{}' server-routes.json android-calls.json
```

호출은 `service` 문자열이 정확히 같을 때(또는 아무도 service를 선언하지 않았을 때)만 선언 측에
귀속되고, 귀속되지 않은 호출은 개수만 세며 출력하지 않는다. error는 모든 전제가 증명될 때만
내고, 스펙만 있는 선언 측은 `route-call-without-decl`을 만들지 않는다. 요청·응답 필드, query
파라미터, 헤더는 여기서 비교하지 않는다.

<details>
<summary>진단 신원, 매치 품질, limitation 스코프, 디스패치 모델</summary>

- **신원.** http 진단은 code·target·channel·method에 5번째 신원 원소 `scope`(`service` 문자열,
  선언 측이 아무도 service를 선언하지 않으면 `default`)를 더한다. 다른 도메인의 베이스라인
  항목·SARIF `partialFingerprints`·Code Quality 지문은 그대로다.
- **`--pairs`.** http 매치는 `{domain: "http", scope, key: {method, template}, quality, uses,
  decls, contracts}`다. `key`는 호출이 닿은 선언 측 route이고, `quality`는 `exact`·`suffix`·
  `any-method`·`head-as-get`·`options-any`·`catch-all`·`param-to-literal`·
  `param-to-literal-constrained` 중 하나다.
- **`query route:[<METHOD> ]<template>[ <scope>]`**는 scope가 붙은 route 키 하나의 귀속 호출·
  선언·계약과 dynamic 호출의 증명된 접두사 후보를 낸다.
- **limitation 스코프.** http 문서는 한계가 가릴 수 있는 요청을 `limitationScopes`(`templates`·
  `templatePrefixes`·`templateSuffixes`, 선택 `methods`)로 좁힐 수 있다. 서버·계약 측 공백은
  스코프 안일 수 있는 호출의 error 판정만, 호출 측 공백은 그런 숨은 호출이 닿을 수 있는 선언의
  판정만 막는다. 스코프 없는 한계는 문서 전체에 적용된다
  ([계약](docs/GRAPH-EXCHANGE.md#http-limitation-스코프)).
- **디스패치.** 서버 문서는 디스패치 모델을 선언한다. `specificity`(가장 구체적인 템플릿이
  받는다) 또는 `registration-order`(pythograph의 `platform: "python"` Django 문서처럼, 한 문서의
  같은 `order.group` 안에서 먼저 등록한 decl이 받는다)다. 순서는 match 대상만 고르므로 새 error를
  만들지 않는다. 앞선 등록이 뒤 decl의 모든 경로와 method를 받으면 `route-decl-shadowed`, 경로만
  받으면 `route-decl-path-shadowed`다(둘 다 warning,
  [계약](docs/GRAPH-EXCHANGE.md#디스패치-모델)).
- **아직 소비하지 않는 곳.** `graph`·`impact`·`retentions`·`preflight`와 `--http` 없는 `diff`는
  http 문서를 거부한다. 아직 구현하지 않은 초안 필드(workspace 매니페스트)를 쓴 문서는 종료 코드
  2로 실패한다.

[`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md)의 HTTP 절과
[`docs/HTTP-WRAPPERS.md`](docs/HTTP-WRAPPERS.md)를 본다.

</details>

#### route 표면 비교: `diff --http`

```bash
isthmus diff --http --before base.http.json --after head.http.json \
  --clients clients.http.json --fail-on error,incomplete
isthmus diff --http --before base.workspace.json --after head.workspace.json --strict
```

`diff --http`는 한 서버(또는 스펙)의 두 revision route를 비교하고, 고정한 한 벌의 클라이언트
호출을 양쪽에 평가한다. base에서 결합하던 호출이 head에서 결합하지 않는 곳을 보고한다.
귀속되지 않았거나 dynamic이거나 스캔하지 않은 호출은 항상 incompleteness finding으로 명시하므로,
빈 결과가 "깨지는 클라이언트 없음"을 뜻하지 않는다.

<details>
<summary>모드, finding, `--fail-on`</summary>

- **모드.** 호출은 `--clients`(surface 모드) 또는 head `isthmus-workspace` 매니페스트의 client
  member(서버와 클라이언트 저장소가 나뉜 workspace 모드)에서 온다.
- **finding**(`isthmus-http-diff` v1): route 추가·삭제(method + 정규 템플릿), 경로 제약·끝
  슬래시·catch-all·대소문자 변화, 그리고 삭제·변경된 route마다 `removed-bound-route`·
  `changed-bound-route`(호출마다 증명하지 못한 전제를 싣는 `-unverified` 변형 포함)와 다른
  route에 결합하게 된 호출의 `rebound-route-calls`.
- **`--fail-on`**은 finding 코드·`error`·`warning`·`incomplete`를 받고, 모르는 토큰은 사용
  오류(64)다. `--http`는 `diff` 바로 다음에 와야 한다.

설계, CI 절차와 워크플로 예시는 [`docs/HTTP-DIFF.md`](docs/HTTP-DIFF.md)에 있다.

</details>

저장소 루트는 이것을 PR마다 돌리는 composite GitHub Action(개발 중)이기도 하다. capture 설정으로 base·head를 같은
checkout에서 수집하고(생산자 설치는 사용자 workflow의 몫), `diff --http`를 돌린 뒤 non-info finding이 있는 route를
trace해 끊기는 호출·영향받는 테이블·클라이언트 코드를 job summary나 스티키 댓글로 싣는다. 불완전성은 맨 앞에 밝힌다.
단일 저장소·두 저장소 구성은 [`docs/CI.md`](docs/CI.md)에 있다.

#### 필드 단위 변경: `diff --contracts`

```bash
isthmus diff --contracts --before base.facts.json --after head.facts.json \
  --clients released-client.facts.json --limit 100 --compact
```

같은 route나 relation에서 명시된 HTTP·DB 필드가 바뀐 경우는 `diff --contracts`로 비교한다.
전후 호출 근거, 미확인 신선도, 제한된 분석·출력 범위를 각각 분리해 보존한다.
[`docs/CONTRACT-DIFF.md`](docs/CONTRACT-DIFF.md)를 본다.

### persistence: 코드 ↔ DB 스키마

`persistence` 도메인은 코드 측 `relation-use` 사실과 카탈로그 `relation-decl` 사실을 잇는다.
`check`는 선언 없는 사용, 모호한 비한정 이름, 카탈로그에 없는 컬럼 참조, 어느 코드도 참조하지
않는 선언을 보고한다.

```bash
isthmus check code-facts.json sql-facts.json --pairs
isthmus query relation:users code-facts.json sql-facts.json
```

`check`는 기본적으로 매치된 관계·컬럼의 개수만 낸다. `--pairs`는 어느 코드 사용이 어느
카탈로그 선언과 만났는지를 최상위 `matches` 배열로 더하고, `query relation:<name>`은 같은 조인
규칙으로 관계 하나를 찾는다.

<details>
<summary>생산자, `--pairs` 계약, `query relation:` 규칙</summary>

`gartograph schema`가 Go 측 `relation-use` 사실(타입이 확인된 `database/sql`·sqlx·gorm 호출,
SQL 리터럴, `TableName()` 바인딩, `db`/`sql`/`gorm` 컬럼 태그)을 내고 `schemagraph facts`가
카탈로그 `relation-decl` 사실을 낸다. `rustograph schema`·`kartograph schema`·
`cartograph schema`·`dartograph schema`도 Rust·Kotlin/Java·Swift·Dart(sqflite·sqlite3·postgres·
drift·floor)에 대해 같은 `relation-use` 사실을 낸다. 생산자가 스키마 전체를 보지 못했을 때는
`catalog-coverage:`·`unjoined-dynamic-relations:` limitation이 진단을 `*-unverified`로 내린다.
계약은 [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md)의 persistence 절에 있다.

매치 하나는 `{domain: "persistence", key: {relation, column?}, uses, decls}`다. `key.relation`은
조인이 해석한 선언 이름이라, 같은 테이블로 해석되는 비한정 `users`와 한정 `public.users`는
한 매치로 합쳐진다. 끝점은 사실의 `platform`·`location`·`symbol`을 그대로 복사한다(사용의
`symbol.usr`는 생산자의 impact id, 선언의 `symbol.qualifiedName`은 schemagraph 정점 id).
요약·이슈·베이스라인 억제·`--strict` 판정 등 나머지 문서는 플래그 없는 실행과 바이트 단위로
같다. `--pairs`는 기본 `--format json`에서만 쓸 수 있고(`sarif`·`codequality`와 함께면 사용
오류, 종료 코드 64), 사용·선언 끝점이 100,000개를 넘으면 부분 목록 대신 종료 코드 2로
실패한다. `query relation:<name>`은 같은 조인 규칙(한정 이름은 정확히, 비한정 이름은 마지막
세그먼트가 같은 선언이 하나일 때만, 후보가 여럿이면 `ambiguous`)으로 관계 하나를 찾아 사용·
선언·컬럼별 증거·check 진단을 낸다. 이름 자체가 `relation:`으로 시작하는 bridge 채널·메서드는
같은 이름의 관계가 없으면 이전처럼 그 이름으로 찾는다. 관계도 일치하면 관계가 우선하므로 그
bridge 키는 qualifiedName(예: `flutter:relation%3Afoo`)으로 질의한다. 이 id들을
kartograph/cartograph `impact`와 `schemagraph impact`에 넘기는 방법은
[persistence 수동 왕복 추적](docs/PERSISTENCE-TRACE.md)을 보고, 저장한 생산자 순회를 한 번에 이으려면
아래 `trace`를 쓴다.

</details>

### route 영향 추적 (개발 중)

```bash
isthmus trace trace-context.json --strict --compact
```

`trace`는 선택 하나(routes·relations·symbols·files)를 담은 `isthmus-trace-context` v1 파일을 읽고,
저장해 둔 생산자 순회를 생산자 id의 정확 일치로 잇는다. route에서 출발하면 핸들러가 쓰는
테이블과 그 DB 의존자까지, 그리고 그 route에 귀속된 호출에서 영향받는 클라이언트 코드까지
따라간다. relation과 심볼은 반대 방향으로 간다. 보고서는 항상 `complete: false`다. 따라가지
못한 곳은 "닿지 않음"이 아니라 `gap`으로 보고하고, gap이 남으면 `--strict`는 1로 끝난다.

<details>
<summary>입력, workspace, 근거 등급, 출력 상한, 한 번에 수집하기</summary>

- **입력.** context는 한 project의 http·persistence 문서, 또는 서버와 클라이언트가 다른 저장소에
  있을 때 workspace `members`(각자 project 루트·revision·문서·분석을 가진다)와 이들을 잇는
  `links`를 적는다. 생산자 순회는 `language-traversal` v1, 또는 어댑터로 받는 기존
  `schemagraph-impact`·`kartograph-impact`·cartograph `change-impact`·dartograph impact 보고서다.
  다른 곳(예: 클라이언트 macOS CI)에서 미리 계산한 artifact는 선언한 `sha256`과 소스 revision으로
  받는다.
- **파일 선택**은 그 파일에 놓인 모든 심볼을 고른다. 파일 단위 과대 근사이며 알림
  `file-selection-coarse`로 보고하고, 이 알림은 `--strict`를 실패시키지 않는다.
- **진입점.** 생산자가 `symbol.entries`를 신고하면(tsograph `impact --entry-points`) relation·
  심볼·파일 선택은 관찰된 페이지·서버 액션을 `chains[].entryPoints`에 목격 경로·근거 등급과 함께
  싣는다. HTTP route와는 별도이며 page 표식이 RSC 렌더링을 증명하지는 않는다. 이 선택적 확장은
  isthmus-cli 0.12.0 이상이 지원하고 0.11.0은 입력 오류로 거부한다.
- **workspace.** persistence·언어 순회는 member 안에서만, http는 선언한 link에서만 이어지므로
  테이블 변경이 다른 저장소의 클라이언트 코드까지 닿는다. 호출 member가 자기 route도 선언하면,
  호출의 역방향 도달이 그 member 자신의 route 핸들러에 닿을 때 그 route를 `upstreamRoutes`로
  싣는다. 기본은 한 단계이고 `--upstream-depth`(context `upstreamDepth`, 최대 8)로 그 route의
  호출자를 따라 올라간다(순환은 알림, 멈춘 곳은 gap).
- **근거.** 출력의 모든 id는 생산자가 준 값이고, 귀속되지 않은 호출은 개수만 싣고, 재실행 출력은
  바이트 단위로 같다. 도달 근거마다 생산자의 근거 등급(`direct`·`bound`·`candidate`, 분류하지
  않았으면 `unassessed`)을 싣는다. 빠진 심볼·분석, 잘린 순회, 다른 revision, 분류하지 못한
  진입점, 가능성 구현 간선으로만 닿는 hop, 잇지 못한 호출을 지나는 핸들러의 정방향 도달은 모두
  `gaps`다. 알림만으로는 `--strict`가 실패하지 않는다.
- **출력 상한.** `--max-chains`·`--max-rows`는 출력 목록을 자르고 자른 곳을 모두 `truncation`에
  적는다. `summary`와 종료 코드는 전체 보고서 기준이다. MCP `trace` 도구는 항상 이 상한을
  적용한다.
- **한 번에 수집하기.** `node scripts/capture-trace.mjs capture.json`(npm 패키지에 포함)은
  생산자 사실 명령, `isthmus check --pairs`, 생산자 순회를 실행하고, 사전 계산 artifact를
  `sha256`과 함께 복사해 trace context와 생산자 버전·revision manifest를 쓴다. 자식은 셸 없이
  인자 배열로 단계별 시간 제한 안에서 실행하고, 모든 경로는 선언한 root 안에 있어야 한다. git
  조회는 분석 대상 저장소의 filter 드라이버·fsmonitor·외부 diff·textconv를 실행하지 않고
  서브모듈에 들어가지 않으며 lazy fetch도 하지 않는다. 그래서 부분 clone에 필요한 객체가 없으면
  내려받는 대신 실패한다(lazy fetch를 끌 수 없는 git 2.45 미만은 그 전에 실패한다). 그 결과
  git-lfs처럼 filter로 정규화되던 파일은 stat 정보가 낡았을 때 변경으로(그리고 capture
  `dirty`로) 보일 수 있다. 신뢰하는 checkout에서 수집 전에 `git update-index --refresh`를
  실행하면 피할 수 있다.

capture를 포함한 전체 계약은 [`docs/TRACE.md`](docs/TRACE.md)에 있다
([capture 절](docs/TRACE.md#capture로-한-번에-수집하기)).

</details>

관련 명령:

- `isthmus task trace-context.json --evidence evidence.json --limit 20`은 실험적인 읽기 전용
  [작업 조회와 선택적 evidence manifest](docs/TASK-EVIDENCE.md)다. 기존 trace 경로와 check
  규칙을 재사용하고, 명시적으로 연결된 기록 테스트를 우선 배치하며, 출력을 제한할 때도 unknown을
  보존한다. 파일 바이트가 같아도 수동 입력 선언은 `unverified`이며, 컴파일·실행 증명이 아니다.
- `isthmus trace-navigation <context.json>`은 설정한 화면 URL에서 정확한 JS 정방향 순회를 거쳐
  관찰된 HTTP 호출과 backend 매치까지 따라간다([NAVIGATION](docs/NAVIGATION.md)).
- 선택적 [AI-DLC adapter](docs/AI-DLC-ADAPTER.md)는 기존 `task` 결과를 계획·검증 단계에 전달한다.
  별도로 compose하는 실험적 plugin이다. 기록 당시의 수집 근거가 현재 checkout을 검증해 주지는
  않는다.

### 변경 사전 점검과 런타임 검증

- **`impact --file` / `--symbol` / `--changes`**는 변경이 닿는 브리지 의존을 나열한다. 정보 손실
  없는 `--compact` JSON과 분석 공백도 실패시키는 `--strict`를 제공한다. 빌드 명령·계약·현재의
  브리지 한정 범위는 [변경 사전 점검](docs/IMPACT.md)에 있다.
- **`preflight <context.json> --strict --compact`**는 생산자의 전이 영향 경로를 브리지 너머로
  잇는다. 먼저 `--summary`로 작은 개요를 읽고(목록당 기본 20개, `--limit 1..100`, 생략한 항목도
  검토 상태에 반영한다), `--explain <exact-producer-symbol-id>`로 한 심볼의 전체 원인 경로를
  조회한다. 계약과 CI 설정은 [언어 간 변경 사전 점검](docs/PREFLIGHT.md)에 있다.
- **`isthmus init [capture.json]`**은 capture 설정 scaffold를 쓴다. `--toolchain`을 주면 구축한
  `toolchain.json`의 실제 생산자 명령을 채운다. **`isthmus doctor <capture.json>`**은 설정을
  검증하고, 참조한 실행 파일이 `PATH`나 지정 경로에 있는지 확인만 하며 실행하지는 않는다. 수집
  workflow는 명시한 입력의 내용 해시로 캐시를 재사용하며, 실제 생산자를 사용한 합성 소스
  검증을 통과했다. 실제 앱 전체 검증은 남아 있다.
- **`verify-runtime --expectations`**는 revision·시나리오·플랫폼·엔진 인스턴스별 통신 기록을
  대조한다([런타임 계약](docs/RUNTIME.md)). preflight와 함께 쓰려면 runtime JSON 파일과
  `--expectations <checks.json>`를 넘긴다. 그러면 preflight가 revision 일치, 네이티브 후보,
  관찰이나 선언한 시나리오가 빠진 정적 경계를 기존 정적 공백과 함께 보고한다.
- **Android**는 `selection.kotlin`과 kartograph snapshot을 사용한다. Kotlin Method/Basic 사실을
  Dart 소비자에 연결하고, Android 실행 관찰은 Kotlin 후보에만 대조한다.
  [Android 수집 설정](docs/PREFLIGHT.md#android-수집)을 본다.
- **Basic/Pigeon v2 입력**은 선택 사항이다([계약](docs/BRIDGE-MESSAGES.md)). literal 주소와
  증명된 prefix 후보를 연결하고, prefix 매치는 해석하지 못한 suffix·instance 배선을 그대로
  남긴다. 생산자의 `bridges --messages`로 만든다.
- **고정 도구 구축.** 검증된 개발 조합을 재현하거나 도구를 직접 감사하려면 로컬 Git의 고정
  commit에서 구축하는 [도구 구축 절차](docs/TOOLCHAIN.md)를 쓴다. 독립 실행형 Dart 실행 파일,
  impact와 message를 함께 지원하는 cartograph 실행 파일, 격리 설치한 isthmus 패키지를 만든다.

선택적 [Flutter 수집기](packages/isthmus_runtime/README.md)는 실제 macOS·Android 앱에서
`url_launcher_macos 3.2.2`·`shared_preferences_android 2.4.1`의 Pigeon 생성 API를 포함해
검증했다. 언어 내부 전이 영향 연결과 스냅샷 수집은 구현됐고, 더 넓은 앱 적용 범위와 처음
설치하는 사용자의 재현 절차는 검증 중이다.

### MCP 서버

에이전트 클라이언트는 `isthmus serve`(MCP stdio 서버)로 같은 명령을 도구로 호출할 수 있다.
check·query·graph·diff·impact·preflight·retentions·trace(출력 상한 포함)를 노출한다. 프레임은
디코딩 전에 1 MiB로 제한하고, 잘못된 UTF-8이나 상한을 넘은 프레임에는 안전한 오류를 돌려주며,
느린 출력 소비자에게는 역압을 지킨다. [MCP 서버 계약](docs/MCP.md)을 본다.

### 베이스라인

현재 발견된 이슈를 한 번 인정해 두고, 이후에는 새 이슈만 실패시키려면:

```bash
isthmus check dart-bridges.json swift-bridges.json --update-baseline isthmus-baseline.json
isthmus check dart-bridges.json swift-bridges.json --strict --baseline isthmus-baseline.json
```

`--baseline`은 항목과 논리 이슈 식별자가 같은 이슈만 억제한다. 그래서 소스 줄이 이동해도
억제가 깨지지 않고, 새 불일치가 가려지지도 않는다. 억제된 이슈는 `suppressed` 표시와 함께
보고서에 남는다.

<details>
<summary>베이스라인 파일 계약</summary>

`--update-baseline`은 이번 실행을 억제하지 않고 현재 이슈 전체를 isthmus 소유
`isthmus-baseline` 버전 1 문서로 다시 쓴다. 파일 전체를 새로 쓰므로 해결된 항목은
자동으로 빠진다. `--baseline`은 항목과 논리 이슈 식별자(code·target·channel·method, http는
`scope`, `invocation-unhandled-on-platform*`은 `platform` 추가)가
같은 이슈만 억제하므로 소스 줄이 이동해도 억제가 깨지지 않고, 새 채널·메서드 불일치는
억제되지 않는다. 억제된 이슈도 지워지지 않는다 — 사실·증거·심각도를 보존한 채
`suppressed` 표시가 붙고 요약의 error·warning 계산과 `--strict` 판단에서만 빠진다.
어느 이슈와도 맞지 않는 항목은 `staleBaselineEntries`로 세므로, 해결된 이슈가
베이스라인에 남아 다음 악화가 가려질 수 있음을 보고서에서 볼 수 있다. 베이스라인
파일의 읽기 실패·JSON 오류·계약 위반은 종료 코드 2로 실패한다. 두 플래그를 한 실행에
함께 쓸 수 없고, 플래그 바로 뒤의 값이 `-`로 시작하면 거부된다(`-`로 시작하는 합법적
파일명 포함). `--update-baseline`을 `--strict`와 함께 쓰면 파일은 기록되고 종료
코드는 이번 실행의 억제되지 않은 error를 따른다. 기록할 항목이 10,000개를 넘으면
소비할 수 없는 산출물을 남기지 않고 종료 코드 2로 실패한다. 쓰기는 같은 디렉터리에
임시 파일을 쓰고 rename으로 교체하는 원자적 방식이라 중단돼도 기존 파일이 깨지지
않는다.

</details>

### 보존 근거

매치된 네이티브 핸들러를 미사용 코드 도구에 보존 근거로 돌려주려면:

```bash
isthmus retentions \
  dart-bridges.json swift-bridges.json \
  --for cartograph > external-retentions.json

cartograph dead --external-retentions external-retentions.json
```

```bash
isthmus retentions dart.json kotlin.json --for kartograph > kotlin-retentions.json
# 평소 쓰는 kartograph dead 인자에 --external-retentions kotlin-retentions.json을 추가한다.
```

`--for cartograph`는 Swift 플랫폼 문서를, `--for kartograph`는 Kotlin 플랫폼 문서를 요구한다.
Objective-C에는 Clang 선언을 그래프에 포함하는 cartograph 0.20.0 이상, Kotlin에는 외부 보존
입력을 읽는 kartograph 0.11.0 이상이 필요하다.

<details>
<summary>식별자, 호출자 상한, 혼합 target, provenance</summary>

`retentions`는 컴파일러 식별자를 사용하며 Swift 선언에만 `qualifiedName` 폴백을 허용한다. 메서드를
여러 위치에서 호출하면 근거가 전체 호출 위치를 `callers`로 싣고(대표 `caller`는 옛
소비자를 위해 유지), 근거당 100개 상한을 넘은 호출은 조용히 버리지 않고
`callersOmitted`로 계수를 밝힌다. `mixed-targets` 문서는 v1에서 사실별 target을
복원할 수 없어 모든 소비 명령이 종료 코드 2로 조인을 보류하며, 이때 몇 개의 문서에서
관찰한 사실 몇 개가 조인되지 못했는지를 함께 알린다. 먼저 생산 단계에서
target별 문서로 분리해야 한다.

Kotlin에는 실제 JVM 노드 id, Objective-C 구현에는 실제 Clang `c:` USR이 필요하다. 매치된 선언의
식별자가 없으면 부분 문서를 내는 대신 종료 코드 2로 실패한다. kartograph는 그래프에 없는
식별자도 거부한다.

아직 발행하지 않은 생산자는 매치된 보존 근거가 없을 때도 원본 입력 헤더와 조인된 limitation을
담은 문서 수준 `provenance`를 붙인다. 빠진 소스 context는 unknown으로 남고, 변환 시각이 수집된
근거를 새로 고치지는 않는다. root와 호출자 근거는 바뀌지 않는다. 옛 소비자는 이 선택 필드를
무시할 수 있으므로 위 최소 버전이 provenance 보존까지 약속하지는 않는다. cartograph·kartograph
소비자와 함께 하는 검증이 릴리스 게이트로 남아 있다.
[공유 계약](docs/GRAPH-EXCHANGE.md#선택적-문서-수준-출처-provenance-v1-미발행)을 본다.

</details>

### query와 graph

채널이나 메서드가 경계 반대편의 어느 위치와 연결되는지 조회하려면:

```bash
isthmus query takePhoto dart-bridges.json swift-bridges.json
```

경계 간선만 JSON, Graphviz DOT, Mermaid로 출력하려면:

```bash
isthmus graph dart-bridges.json swift-bridges.json
isthmus graph dart-bridges.json swift-bridges.json --format dot
isthmus graph dart-bridges.json swift-bridges.json --format mermaid
```

<details>
<summary>후보 구분, `qualifiedName` 형식, 상한</summary>

`query`는 같은 메서드가 여러 채널에 있으면 후보를 반환하고 임의로 고르지 않는다. 반환된
`qualifiedName`을 같은 subject 자리에 넣으면 정확한 후보를 다시 조회할 수 있다.
`qualifiedName`은 `target:` 뒤에 퍼센트 이스케이프된 구성 요소가 붙는 형태다. `%`·`#`·`:`가 모두
이스케이프되므로, 첫 `:`와 `#` 기준으로 나눈 뒤 디코딩하면 채널·메서드 이름이 항상 되돌아온다.
모듈·컴포넌트 subject는 이름 앞에 `module:`/`component:` kind 세그먼트를 달아, 이름이 같은
채널·모듈·컴포넌트를 구분해 조회할 수 있다. `notFound`·`ambiguous` 질의는 종료 코드 64와 함께
원인 한 줄을 stderr에 출력하므로, 스크립트가 stdout을 파싱하지 않고도 호출 오류와 이름 부재를
구분할 수 있다.
`graph`는 매치된 간선만 내보내며, 입력의 `limitations`를 JSON 필드 또는 DOT/Mermaid 주석으로
보존한다. 증거의 Cartesian 곱이 100,000개 간선을 넘으면 메모리 폭주를 막기 위해 종료 코드 2로
실패한다.

</details>

### 변경 전후 비교

같은 프로젝트의 변경 전후 Dart·Swift 교환 파일을 비교하려면:

```bash
isthmus diff \
  --before before-dart.json before-swift.json \
  --after after-dart.json after-swift.json --strict
```

`isthmus-diff` v1은 추가·제거된 논리 메서드 연결, 새로 관찰된 이슈와 더 이상 관찰되지 않는
이슈, 양 시점의 분석 한계를 보고한다. `--strict`는 새로 관찰된 error가 있을 때만 1이므로, 성공
코드가 "지워도 안전함"이나 "완전히 분석함"을 뜻하지 않는다.

<details>
<summary>출력 계약과 입력 조건</summary>

`isthmus-diff` v1은 추가·제거된 논리 메서드 연결, 새로 관찰된 불일치와 더 이상
관찰되지 않는 불일치, 양 시점의 분석 한계와 그 차이, 생산자 버전·생성 시각을
JSON으로 출력한다. 연결에는 호출자와 핸들러 위치가 포함된다. 줄 이동은 연결 변경으로
세지 않으며 rename은 추측하지 않는다. 같은 논리 키의 호출자·핸들러 교체나 개별 호출
위치 증감은 diff 비교 범위에 포함하지 않는다.

`--strict`는 새로 관찰된 error가 있을 때만 1이다. 기존 오류·경고·분석 한계만 있으면
0이므로 성공 코드가 삭제 안전성이나 완전한 분석을 뜻하지 않는다. `resolvedIssues`도
이전 불일치가 더 이상 관찰되지 않는다는 뜻이며, 동적 전환·추출기 변경 때문인지를 한계와
함께 확인해야 한다. `--strict`는 인자 위치와 무관하게 인식하며 두 번 이상 줄 수 없다.

`diff`는 호출 문서(Flutter Dart 또는 React Native JS)와 수신 문서(Swift 또는 Kotlin)를 받는다.
한 비교에는 v1·v2 문서를 통틀어 네이티브 언어 하나만 쓰고, 각 시점에 호출·수신 문서가 모두
필요하다. 양 시점의 `project`, 관찰된 브리지 target 집합, 플랫폼·도구별 문서 개수(v2는
transport별로도)가 같아야 한다. 한 checkout의 같은 경로에서 각 revision을 빌드해 JSON을
보관한다. 일부 파일만 추출한 결과와 전체 결과를 비교하지 말고 같은 분석 설정을 사용한다. 입력
파일은 합계 256개까지이고, 텍스트 길이 제한은 나머지 CLI와 같다. 혼합 target이나 비교할 수 없는
입력은 종료 코드 2로 거부한다. `generatedAt`은 사실 추출 시각이지 revision 순서가 아니다. 비교
방향은 `--before`와 `--after` 인자로 정해지므로 올바른 revision의 파일을 지정해야 한다.

</details>

### CI 출력 형식: SARIF와 GitLab Code Quality

```bash
isthmus check dart-bridges.json swift-bridges.json --format sarif > isthmus.sarif
isthmus check dart-bridges.json swift-bridges.json --format codequality > gl-code-quality-report.json
```

기본값인 `--format json`은 버전이 붙은 isthmus-check 문서를 유지한다. `--format sarif`는 GitHub
code scanning을 비롯한 SARIF 2.1.0 소비자용이고, `--format codequality`는 GitLab 머지 요청
위젯용이다. `--strict`·`--baseline`·`--update-baseline`은 모든 형식과 조합되고 문서화된 종료
코드 동작을 유지한다.

<details>
<summary>이슈가 SARIF 결과와 Code Quality 발견으로 바뀌는 방식</summary>

**SARIF**는 같은 조인 결과를 isthmus가 소유한 형식으로 덧붙여 렌더링한 것이다. 모든 이슈는
check 진단 코드를 규칙 id로 하는 결과가 되고, 첫 증거 끝점이 주 위치가 되며(프로젝트 상대
경로는 퍼센트 인코딩된 저장소 상대 URI가 된다), 나머지 끝점은 관련 위치로 실린다. 베이스라인이
억제한 이슈는 `external` suppression을 달고 나온다. 결과마다 논리 이슈 식별자(code·target·
channel·method, http는 `scope`, `invocation-unhandled-on-platform*`은 `platform` 추가)의
`partialFingerprints` 해시가 있어, 소스 줄이 움직여도 중복 판정이 베이스라인 억제와 같은
기준으로 유지된다.

**Code Quality.** 억제되지 않은 모든 이슈가 첫 증거 끝점의 발견 하나가 된다. `check_name`은
`isthmus:`에 진단 코드를 붙인 값이고, `severity`는 error를 `major`로, warning을 `minor`로
옮기며, `fingerprint`는 SARIF와 같은 논리 이슈 해시를 재사용해 실행 사이의 병합 판정이 유지된다.
이 형식에는 억제 개념이 없으므로, 베이스라인이 받아들인 이슈는 새 발견으로 다시 뜨지 않도록
목록에서 뺀다. 베이스라인을 머지 요청 파이프라인에만 적용하고 기본 브랜치에는 적용하지 않으면,
GitLab 비교가 받아들인 이슈를 해당 머지 요청이 "고친" 것으로 표시할 수 있다.

</details>

## check가 보고하는 것

출력은 `isthmus-check` 버전 1 JSON이다. 경계마다 양방향으로 보고한다. 상대편이 없는 호출 측은
error, 호출자가 없는 네이티브 측은 warning이다.

| 경계 | error | warning |
| --- | --- | --- |
| MethodChannel | `unhandled-invocation`, `unregistered-channel-creation` | `handler-without-invocation`, `registration-without-creation`, `invocation-unhandled-on-platform` |
| React Native 모듈·컴포넌트 | `module-import-without-export`, `component-require-without-export` | `module-export-without-import`, `component-export-without-require`, `*-mechanism-mismatch`, `module-import-without-export-optional` |
| BasicMessageChannel·EventChannel (v2) | `unhandled-message-send`, `unhandled-stream-listen` | `message-handler-without-send`, `stream-handler-without-listen` |

- **`-unverified`** 접미사는 생산자가 상대편을 놓쳤을 수 있다고 신고했다는 뜻이다. 없는 것인지
  못 본 것인지 가릴 수 없으므로 warning이 되고 `--strict`를 실패시키지 않는다.
- 모든 이슈는 관찰된 위치를 `evidence`로 싣는다. 동적 이름, 해석하지 못한 수신자나 핸들러 본문,
  USR 누락, 입력 생성 시각 차이, 혼합 target은 `limitations`에 출처와 함께 남는다.
- 이 도구는 코드를 지워도 되는지를 판정하지 않는다.

<details>
<summary>전체 진단 코드</summary>

- `unhandled-invocation` (error): 호출은 있지만 네이티브 핸들러가 없음
- `unregistered-channel-creation` (error): 호출 측 채널 생성은 있지만 네이티브 등록이 없음
- `registration-without-creation` (warning): 네이티브 채널 등록은 있지만 호출 측 생성이 없음
- `handler-without-invocation` (warning): 네이티브 핸들러는 있지만 호출 측 사용이 없음. JS 문서가
  `skipped-js-sources:`를 신고했으면 `-unverified` (warning)
- `unhandled-invocation-unverified` (warning): 위 첫 항목과 같은 사실이지만, 수신 측이
  핸들러를 놓쳤을 수 있다고 스스로 신고해 없는 것인지 못 본 것인지 판정할 수 없음
- `unregistered-channel-creation-unverified` (warning): 같은 이유로 등록 여부를 판정할 수 없음
- `invocation-unhandled-on-platform` (warning): 한 수신 플랫폼은 메서드를 처리하지만, 같은 채널을
  등록한 다른 수신 플랫폼에는 그 핸들러가 없음(예: iOS에만 구현해 Android에서
  `MissingPluginException`이 되는 경우). 이슈의 `platform` 필드가 핸들러가 빠진 플랫폼이며 match
  판정 자체는 그대로다. 채널을 아예 등록하지 않은 플랫폼은 플랫폼 전용 채널일 수 있어 보고하지
  않는다. `-unverified` (warning)는 그 플랫폼이 핸들러 분석 공백을 신고한 경우다. `platform`은 진단
  신원(베이스라인, SARIF·Code Quality 지문)의 원소라 Android 누락을 인정해도 이후의 iOS 누락은 억제되지
  않는다. 증거에는 그 플랫폼의 채널 등록을 최대 3개만 싣고 나머지 수는 `omittedRegistrations`(SARIF는
  `properties.omittedRegistrations`)에 남긴다

React Native 이름 경계도 같은 방향으로 보고한다 — `require`/`import`에 맞는
`export`가 없으면 error, `export`에 호출자가 없으면 warning이다.

- `module-import-without-export` (error) / `-unverified` (warning)
- `module-import-without-export-optional` (warning): 호출자가 전부 부재 허용
  API를 썼으므로 수출 부재가 크래시가 아니라 기능 저하임
- `module-export-without-import` / `-unverified` (warning)
- `component-require-without-export` (error) / `-unverified` (warning)
- `component-export-without-require` / `-unverified` (warning)
- `module-import-mechanism-mismatch`, `module-export-mechanism-mismatch`,
  `component-require-mechanism-mismatch`, `component-export-mechanism-mismatch`
  (warning): 이름이 상대편에 있지만 호환되지 않는 core/Expo 해석 경로로만
  관찰됨

`check`는 BasicMessageChannel·EventChannel bridge-facts v2 문서도 직접 소비해
같은 짝 규칙으로 transport별 진단을 보고한다.

- `unhandled-message-send` (error) / `-unverified` (warning): Dart Basic send에
  대응 네이티브 메시지 핸들러가 없음
- `message-handler-without-send` (warning): 네이티브 Basic 핸들러에 대응 Dart
  send가 없음
- `unhandled-stream-listen` (error) / `-unverified` (warning): Dart Event 스트림
  listener에 대응 네이티브 스트림 핸들러가 없음
- `stream-handler-without-listen` (warning): 네이티브 Event 핸들러에 대응 Dart
  listener가 없음

dynamic `channelPrefix` 경로는 판정이 아니라 후보다 — 항상
`dynamic-message-address`·`dynamic-stream-address` 소비자 한계로 실리고, 관찰된
상대가 없으면 `unmatched-message-boundary`·`unmatched-stream-boundary`가 더해지며,
증명된 prefix가 없는 동적 주소는 `unresolved-message-addresses` 한계에 포함된다.
빠진 쪽을 prefix 후보가 덮는 literal 경계도 error 대신 같은 후보 한계로 내린다.
`summary`는 v2 입력이 있을 때만 `matchedMessages`·`matchedStreams`(literal 매치만)를
더한다. `query`는 v2 경계를 `message`·`stream` kind 주체(동적 prefix는 `message-prefix`·`stream-prefix`)로, `graph`는 literal v2 경계를
`message`·`stream` 간선으로, `diff`는 literal v2 경계의 추가·삭제와 v2 진단을 생산한다.
`retentions --for cartograph`는 literal v2 Swift 핸들러를 method 없는 근거로 보존하고,
`impact`는 여전히 v1 입력만 받고 version 2를 거부한다.

</details>

<details>
<summary>summary 계수, `-unverified` 규칙, `limitationScopes`, 소비자 한계</summary>

- **summary.** `summary`는 이슈 계수와 함께 관찰량을 싣는다. `observedFacts`는 입력 문서 전체의
  사실 총수이고 `observedLimitations`는 보고된 분석 한계 수다. `observedFacts`가 0이면 생산자가
  서술할 것을 아무것도 보지 못했다는 뜻이므로, 브리지가 없는 프로젝트와 아무것도 관찰하지 못한
  실행이 같은 보고서를 내지 않는다.
- **`-unverified`가 나오는 곳.** 수신 측 문서의 한계에서 나온다. Flutter 핸들러가 Objective-C로
  쓰인 플러그인에서 cartograph는 `objective-c-sources:`를 신고하고 핸들러 사실을 완전히 열거하지
  못할 수 있다. 이때 "핸들러 없는 호출"을 error로 단정하면 이 도구가 없애려던 오탐을 이 도구가
  만든다. 그래서 사실과 증거는 그대로 보고하되 `--strict`를 실패시키지 않는다.
- **공백이 미치는 범위.** 이름이 리터럴이 아닌 채널 등록은 채널 진단만 낮추고 메서드 진단은
  낮추지 않는다. 사실은 target별로만 조인되므로 다른 target의 수신 문서가 신고한 공백은 현재
  target의 진단을 낮추지 않고, 사실이 없는 수신 문서의 공백은 가려진 대상을 특정할 수 없어 모든
  target에 적용한다. 호출 측 한계는 네이티브 코드를 가리지 않으므로 심각도에 영향을 주지 않으며,
  알 수 없는 한계 문구는 공백으로 해석하지 않는다.
- **`limitationScopes`**(v1의 선택 필드, 0.2.0부터 읽는다). `{ limitationIndex, channels }`는 해당
  한계 전체의 보수적 채널 상한이다. 우연히 발견한 리터럴 목록이어서는 안 된다. 스코프가 없거나
  스코프 없는 다른 공백이 함께 있으면 기존의 target 전체 완화를 유지한다. 빈 채널 집합이나 잘못된
  인덱스는 입력 오류다. 스코프는 check/query/graph/diff에서 `channels`로 보존된다.
- **소비자가 센 한계.** `limitations`에는 생산자가 신고한 한계와 isthmus가 직접 센 한계가 함께
  들어간다. 각 항목은 `platform`·`target`·`tool`로 출처와 귀속을 밝히고, `origin: "consumer"`인
  항목은 조인 단계에서 관찰한 것이다. 조인하지 못한 사실은 생산자의 신고와 무관하게 플랫폼·
  target별로 다시 센다. `unjoined-dynamic-channels`(이름이 리터럴이 아닌 채널 생성·등록 사실),
  `unjoined-dynamic-methods`(이름이 리터럴이 아닌 호출·핸들러 사실),
  `unjoined-unattributed-handlers`(어느 채널에 속하는지 모르는 핸들러 사실)다. 같은 위치의 중복
  사실은 한 번만 세고, dynamic이면서 미귀속인 핸들러는 dynamic으로만 센다. 생산자가 tool 이름을
  isthmus로 적어도 그 계수를 믿지 않는다. `unjoined-*`는 소비자가 직접 붙인
  `origin: "consumer"`가 있어야 완화 근거가 된다.
- **Objective-C.** 선택적 `sourceLanguage: "objective-c"` 필드는 `.m`/`.mm` 구현을 구분한다.
  cartograph 0.20.0 이상과 isthmus 0.8.0 이상에서는 실제 Clang USR을 보존 근거로 내보낼 수 있다.
  Clang USR이 없는 Objective-C 매치는 종료 코드 2로 실패하고, 심볼 자체가 없는 Swift 선언도
  실패한다. 옛 문서의 `omittedObjectiveCHandlers`는 한계로 계속 읽지만, 새 출력은 이런 매치를
  조용히 제외하지 않는다.
- **출력 호환성.** 버전 1 안에서 필드 추가나 새 이슈 code는 호환 변경으로 다룬다. 기존 필드의
  의미를 바꾸거나 필드를 제거할 때만 문서 버전을 올린다.

공유 계약은 [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md)에 있다.

</details>

## 종료 코드

| 종료 코드 | 의미 |
|---|---|
| `0` | 실행 성공. 기본 모드에서는 이슈가 있어도 보고만 함 |
| `1` | `--strict`에서 error 이슈를 발견함(diff는 새로 관찰된 error만, `diff --http`는 `--fail-on`·`--strict`에 걸린 finding, trace는 남은 gap이 있으면 해당). `-unverified` 경고와 베이스라인이 억제한 error는 실패시키지 않음 |
| `2` | 파일 읽기, JSON, 교환 계약, project 불일치, 플랫폼 구성 누락, 보류된 조인, 크기 상한(입력 텍스트·그래프 간선·베이스라인 항목·persistence·http 쌍 끝점·http suffix 비교), 베이스라인 파일 오류·쓰기 실패, 만들 수 없는 보존 근거, 아직 http를 소비하지 않는 명령에 넘긴 http 문서 등 도구 실패. stderr가 원인을 구분 |
| `64` | 잘못된 명령·옵션·입력 개수(형식이 틀린 `route:` 주체 포함) 또는 `query`의 `notFound`·`ambiguous` |

## 상태와 측정 한계

- **브리지.** Flutter MethodChannel, Pigeon/BasicMessageChannel, EventChannel v2 사실을 Dart ↔
  Swift/Kotlin 사이에서 잇고, 변경 사전 점검, 명시한 런타임 시나리오 대조, 내용 기반 수집 캐시를
  지원한다. React Native 모듈·컴포넌트 사실, Expo Modules, 코어 RN 전역 이벤트는 이름으로 잇는다.
  보존 근거는 cartograph(Swift/Objective-C)와 kartograph(Kotlin/JVM)에 전달한다.
- **persistence.** Go·Rust·Kotlin/Java·Swift·Dart 코드를 schemagraph SQL 카탈로그와 잇는다.
- **HTTP.** isthmus-cli 0.10.0부터 제공한다. Swift·Kotlin·Dart·Go·Rust·JS/TS·Python·OpenAPI
  생산자가 있고, 지원 프레임워크는 [COMPATIBILITY.md](docs/COMPATIBILITY.md)에 있다. 이는 소스
  전체를 완전히 관찰한다는 뜻이 아니다.
- **측정한 정밀도.** 변경 예측은 고정된 공개 코퍼스(`battery_plus`·
  `shared_preferences_foundation`·`url_launcher_macos`와 **LocalSend** 앱, 파일/심볼/버전 diff
  15케이스)로 측정한다. 최근 실행은 **TP 83 / FN 0 / FP 0**을 기록했고, 최초의 앱 수준
  Dart↔Swift↔Kotlin 조인을 포함한다([`experiments/real-corpus/`](experiments/real-corpus/)).
  그 실행은 isthmus 0.8.0·cartograph 0.20.0·dartograph 0.15.0·kartograph 0.12.0 조합이며
  ([`results.json`](experiments/real-corpus/results/results.json)) 현재 호환 세트로는 다시
  측정하지 않았다. 이 수치는 스텁 컴파일 Swift와 소스 스캔 Kotlin 위의 정적 브리지 경계 수치이고,
  런타임 실행과 앱 전체 정밀도는 측정하지 않았다.
- **아직 검증하지 않은 것.** 앱 전체 적용 범위와 외부 사용자의 최초 구축.

릴리스 이력은 [CHANGELOG.md](CHANGELOG.md)에, 버전별 생산자 세트는
[COMPATIBILITY.md](docs/COMPATIBILITY.md)에 있다.

<details>
<summary>이전 버전 메모</summary>

- 기능별 최초 버전: `diff` 0.1.4, `limitationScopes` 0.2.0, `preflight` 0.6.0,
  `retentions --for kartograph`와 Objective-C Clang USR 내보내기 0.8.0, `http` 도메인 0.10.0,
  `trace` 진입점 0.12.0, `task` 0.14.0, `try`·`guard` 0.17.0.
- 변경 사전 점검과 런타임 검증은 실제 macOS·Android 검증 앱에서 공개 플러그인 API로 실행해
  보았다.
- 이전 npm 아카이브는 발행 당시의 manifest를 유지한다. tsograph는 isthmus-cli npm 0.10.0 발행
  뒤에 저장소 manifest에 더했으므로 그 tarball에는 없고, 0.11.0 tarball에는 tsograph 0.2.0이
  들어 있다.
- MethodChannel 조인과 보존 근거 왕복은 cartograph 0.5.3 이상·dartograph 0.1.1 이상부터
  지원하며 공개 배터리 플러그인으로 확인했다. 이전 공개 세트(cartograph 0.17.0·dartograph
  0.10.0·isthmus 0.6.0)로도 왕복을 다시 확인했다.
- EventChannel v2 전송은 자매 저장소 전반에 구현됐고, `check`가 v2 Bridge·Event 문서를 직접
  소비해 transport별 진단을 낸다.

</details>

## 문서

| 문서 | 내용 |
|---|---|
| [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) | 공개 호환 버전, 고정 예제, CI 설정 |
| [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md) | 자매 도구가 내보내는 브리지 사실의 형식. 자매 저장소들이 공유하는 계약 |
| [`docs/BRIDGE-MESSAGES.md`](docs/BRIDGE-MESSAGES.md) · [`BRIDGE-EVENTS.md`](docs/BRIDGE-EVENTS.md) · [`BRIDGE-RN-EVENTS.md`](docs/BRIDGE-RN-EVENTS.md) | bridge-facts v2 계약: BasicMessageChannel, EventChannel, React Native native → JS 이벤트 |
| [`docs/HTTP-WRAPPERS.md`](docs/HTTP-WRAPPERS.md) | `http-wrappers` v1 스키마와 생산자가 래퍼 호출을 `route-call`로 바꾸는 공통 규칙(`conformance/` 벡터 포함) |
| [`docs/HTTP-DIFF.md`](docs/HTTP-DIFF.md) | `diff --http`(개발 중): 한 서버·스펙 또는 workspace의 base·head route 표면, base에서 결합하던 호출이 head에서 결합하지 않는 곳, `--fail-on` 종료 코드, base..head CI 예시 |
| [`docs/CONTRACT-DIFF.md`](docs/CONTRACT-DIFF.md) | `diff --contracts`: 명시된 HTTP 필드와 DB 컬럼·제약 변경, 전후 호출 근거 (영문) |
| [`docs/HTTP-SURFACE.md`](docs/HTTP-SURFACE.md) | `isthmus-http-surface` v1과 `surface export`(개발 중): 핸들러 경로·이름·내부를 빼고 조직 경계 너머로 게시하는 서버 route 선언, sha256을 고정한 surface member로 `trace`·`diff --http`에 가져오기 |
| [`docs/CI.md`](docs/CI.md) | GitHub Action(개발 중, 저장소 루트 `action.yml`): PR마다 base·head를 수집해 `diff --http`와 바뀐 route의 `trace`를 돌리고, 끊기는 클라이언트 호출·영향받는 테이블·클라이언트 코드를 스티키 댓글로 싣는다 |
| [`docs/TRACE.md`](docs/TRACE.md) | `trace`(개발 중): route → 핸들러 → 테이블 → DB 의존자, route → 호출부 → 영향받는 클라이언트 코드를 생산자 id 정확 일치와 명시적 gap으로 잇는다 |
| [`docs/LANGUAGE-TRAVERSAL.md`](docs/LANGUAGE-TRAVERSAL.md) | 생산자가 `trace`용으로 내는 정방향·역방향 순회 공유 형식 `language-traversal` v1 |
| [`docs/NAVIGATION.md`](docs/NAVIGATION.md) | `trace-navigation`: 설정한 화면 URL → 정확한 JS 정방향 순회 → 관찰된 HTTP 호출과 backend 매치. gap과 생산자 한계를 보존한다 |
| [`docs/PERSISTENCE-TRACE.md`](docs/PERSISTENCE-TRACE.md) | `check --pairs`로 코드 → 테이블 → DB 의존자를 잇는 수동 왕복 절차 |
| [`docs/TASK-EVIDENCE.md`](docs/TASK-EVIDENCE.md) · [`AI-DLC-ADAPTER.md`](docs/AI-DLC-ADAPTER.md) | 실험적 `task` 조회, evidence manifest, AI-DLC adapter |
| [`docs/IMPACT.md`](docs/IMPACT.md) · [`PREFLIGHT.md`](docs/PREFLIGHT.md) · [`RUNTIME.md`](docs/RUNTIME.md) · [`TOOLCHAIN.md`](docs/TOOLCHAIN.md) | 변경 사전 점검, 언어 간 사전 점검과 수집, 런타임 검증, 고정 commit에서 도구 구축 |
| [`docs/MCP.md`](docs/MCP.md) | `isthmus serve` MCP 서버 계약 |
| [`docs/PRD.md`](docs/PRD.md) · [`PLAN.md`](docs/PLAN.md) | 무엇을 · 누구를 위해 · 어디까지, 그리고 단계별 계획 |
| [`docs/API-IMPACT-PLAN.md`](docs/API-IMPACT-PLAN.md) | HTTP 경계 도메인으로 API 변경 영향(API → DB 테이블, API → 클라이언트 호출부)을 추적하는 계획의 구현 이력 |
| [`docs/RESEARCH.md`](docs/RESEARCH.md) | 확인된 사실 · 확인되지 않은 주장 |
| [`experiments/real-corpus/`](experiments/real-corpus/) | 고정 공개 플러그인·앱 정밀도 코퍼스(TP/FN/FP 계수) |
| [`experiments/phase-0/`](experiments/phase-0/) | Dart·Swift 임시 추출기, 고정 JSON, 손 조인 검증 |

## 개발

먼저 `npm ci`를 실행한다. 개발 검증은 타입 체크와 clean build를 실행하고 제품 코드 90% 커버리지를
강제하며, 실제 CLI·패키지 계약 검증을 함께 수행한다.

```bash
npm run verify
```

<details>
<summary>실제 생산자가 필요한 수동 검증</summary>

실제 두 생산자로 외부 보존 근거 왕복을 검증하려면 cartograph 0.5.3 이상,
dartograph 바이너리와 두 도구가 함께 분석할 fixture 루트를 넘긴다. 이 검증은 생산자
바이너리와 컴파일러 인덱스가 필요하므로 `npm run verify`와 공개 CI에는 포함되지 않으며
릴리스 전에 수동으로 실행한다.

```bash
node scripts/verify-cartograph-roundtrip.mjs \
  /path/to/cartograph \
  /path/to/dartograph \
  /path/to/FalsePositiveCorpus
```

생산자가 발행한 `limitationScopes`가 소비자까지 전달되어 진단을 채널 단위로만
완화하는지 확인하려면 자기완결 스코프 dogfood를 실행한다. 스크립트는 스캐너가
본문을 볼 수 없으면서 채널 이름은 리터럴로 알려지는 형태(위임 핸들러 등록)의
최소 Swift 패키지와 Dart 호출 측을 합성하고, 스코프가 붙은 채널의 미처리 호출만
`-unverified` 경고로 낮아지고 같은 target의 인접 미처리 호출과 등록 없는 채널
생성은 error로 남는지 검증한다. cartograph 0.9.0 이상, dartograph 0.1.1 이상,
Swift 6이 필요하며 네트워크 접근은 하지 않는다.

```bash
node scripts/verify-limitation-scopes.mjs \
  /path/to/cartograph \
  /path/to/dartograph
```

실제 공개 Flutter 플러그인에서 생산부터 소비까지 확인하려면 저장소 루트에서 다음
검증을 실행한다. 스크립트는 `plus_plugins`의 고정 커밋을 sparse checkout으로
내려받고 배터리 플러그인의 원본 Dart·Swift 소스에서 세 메서드의 보존 근거를 확인한
뒤 임시 checkout을 지운다. 네트워크, Git 2.26 이상, Swift 6, cartograph 0.5.3 이상,
dartograph 0.1.1 이상이 필요하다. isthmus는 현재 소스에서 자동으로 다시 빌드하며,
세 번째 인자로 별도 isthmus JavaScript 산출물을 넘길 수도 있다.

```bash
npm run build
node scripts/verify-public-flutter-plugin.mjs \
  /path/to/cartograph \
  /path/to/dartograph
```

공개 플러그인 검증은 원본 `addMethodCallDelegate` 구현에서 나온 Swift USR과 원본
Dart 호출 위치 세 곳을 확인하고, cartograph `--explain`이 해당 심볼의 대표 근거를
읽는지 검증한다. 이미 public인 플러그인 핸들러의 dead 상태 전환을 억지로 만들지는
않는다. 그 전환과 `setMethodCallHandler` 경로는
`verify-cartograph-roundtrip.mjs`의 합성 코퍼스가 별도로 검증한다.

</details>

## 코딩 에이전트 skill

네이티브 브리지 핸들러를 지우거나 이름을 바꾸기 전에 `query`로 다른 언어의 호출자를
확인하도록 가르치는 skill 원문을
[`Skills/isthmus/SKILL.md`](Skills/isthmus/SKILL.md)에 제공한다. 사용하는 에이전트의
프로젝트 skill 디렉터리에 이 파일을 복사해 사용할 수 있다.

Codex는 이 checkout의 `.agents/skills/isthmus` 링크로 같은 원문을 발견한다.
원문은 `Skills/isthmus/SKILL.md` 한 곳만 편집하면 되며, npm 패키지에는 이 원문이
포함된다. 스킬 내용 검증과 모델별 지침 조정 근거는
[에이전트 감사 기록](docs/AGENT-AUDIT.md)에 있다.

## 라이선스

[MIT](LICENSE). 상업적 사용을 포함해 영구 무료다.
