# 브리지 사실 교환 형식 (버전 1)

선택적 명시 데이터 계약 `dataContract`와 전후 비교는 [CONTRACT-DIFF.md](CONTRACT-DIFF.md)에
정의한다. 기존 route/bridge 조인의 의미와 always-incomplete 영향 계약은 바꾸지 않는다.

isthmus 소유의 추가 입력/보고 계약은 [변경 사전 점검](IMPACT.md),
[언어 간 전이 분석과 수집](PREFLIGHT.md),
[런타임 통신 검증](RUNTIME.md), 생산자 순회 결과인 [`language-traversal` v1](LANGUAGE-TRAVERSAL.md)과
그것을 소비하는 [route 단위 영향 추적(`trace`)](TRACE.md), 조직 경계로 건네는 서버 선언 측 표면
[`isthmus-http-surface` v1](HTTP-SURFACE.md)에 있다. 이들은 기존 bridge-facts v1 생산자 필드를
변경하지 않는다. 런타임에서 지원하는 transport를 정적 producer 지원으로 해석하지 않는다.

개발 중인 [BasicMessageChannel v2](BRIDGE-MESSAGES.md)와
[EventChannel v2](BRIDGE-EVENTS.md)는 별도 transport 문서다.
개발 중인 [React Native 이벤트 v2](BRIDGE-RN-EVENTS.md)는 코어 RN 전역 이벤트의
`event-emit`↔`event-listen`을 다루며 Flutter transport와 섞지 않는다.
`target: "http"`는 [HTTP 경계](#개발-중-http-경계-v1-확장) 절의 Phase 1 범위를 `check`(`--pairs`
포함)와 `query`(`route:` 주체)가 소비하고, `trace`가 같은 조인 결과를 persistence·순회와 잇는다.
`diff --http`([HTTP-DIFF](HTTP-DIFF.md))가 같은 조인으로 두 시점의 route 표면과 깨진 호출을 비교한다.
`graph`·`impact`·`retentions`·`preflight`와 `--http` 없는 `diff`는 http 문서를 원인 문구와 종료 코드 2로 거부한다. HTTP v1 확장은 isthmus-cli 0.10.0에 발행됐다. 구현 상태 표의 초안
필드는 입력 오류로 거부한다.
`check`는 v2 문서를 직접 소비해 transport별 진단 코드로 보고한다. `query`는 v2 경계를
`message`·`stream` kind 주체로, `graph`는 literal v2 경계를 `message`·`stream` 간선으로,
`diff`는 literal v2 경계의 추가·삭제와 v2 진단의 introduced/resolved를 싣는다.
`retentions`는 literal v2 경계의 네이티브 선언을 method 없는 보존 근거로 낸다.
`preflight`는 선택적 context.messages로 소비한다. `impact`는 v1 전용으로 version 2를
명시적으로 거부한다 — 모르는 facts를 무시하고 초록 결과를 내지 않는다.

cartograph(Swift) · kartograph(Kotlin) · dartograph(Dart) · gartograph(Go) · rustograph(Rust) · tsograph(TS/JS) ·
pythograph(Python) · schemagraph(SQL) 생산자와 isthmus 내장 JS/TS 추출기(`extract-js`)가 **내보내고**, isthmus 가
**읽는** 형식. 이 문서가 바뀌면 영향받는 생산자 저장소가 같이 바뀐다(어느 생산자가 어느 kind를 내는지는 아래 표). 버전 1은 `experiments/phase-0/`의 Dart ↔ Swift 코퍼스를 양방향으로 조인해 검증했다.

## 원칙

- 각 도구는 **자기 언어에서 본 사실만** 낸다. 판정하지 않는다
- 비HTTP 진입점 분류는 bridge-facts의 가짜 `route-decl`이 아니라 순회 문서의 선택적
  [`symbol.entries`](LANGUAGE-TRAVERSAL.md#선택적-진입점-표식-symbolentries)로 전달한다.
- 위치는 항상 파일 · 줄 · 열. isthmus 의 모든 보고가 양쪽 위치를 가리켜야 한다
- 리터럴이 아닌 이름은 `dynamic: true` 로 표시하고 **버리지 않는다.** 한계를 세는 데 필요하다
- 키 순서는 정렬, 파일은 diff 가능해야 한다 (cartograph `GraphDocument` 와 같은 이유)

## 문서

```jsonc
{
  "format": "bridge-facts",
  "version": 1,
  "tool": { "name": "dartograph", "version": "0.1.0" },
  "generatedAt": "2026-09-04T12:00:00Z",   // 문서 추출 시각
  "platform": "dart" | "swift" | "kotlin" | "js" | "go" | "rust" | "python" | "sql" | "openapi",
  "target": "flutter" | "react-native" | "capacitor" | "persistence" | "http" | null,  // 경계 메커니즘
  "project": "/abs/path",                        // POSIX realpath로 정규화한 절대 경로
  "facts": [ Fact, ... ],
  "limitations": [ "dynamic-channel-names: 3 channel constructors use a non-literal name", ... ]
}
```

## 선택적 limitation 스코프 (v1 확장)

기존 `limitations: string[]`는 유지한다. 생산자는 그 중 특정 항목의 **공백 전체**를
포함하는 채널 집합을 증명할 수 있을 때만 선택적 `limitationScopes`를 추가한다.

```json
"limitations": ["opaque-handler-bodies: 1 handler body could not be inspected"],
"limitationScopes": [{"limitationIndex": 0, "channels": ["dev.example/camera"]}]
```

- `limitationIndex`는 같은 문서의 `limitations` 배열에 대한 0부터 시작하는 인덱스다.
  항목별로 하나만 허용한다. 같은 접두사의 다른 항목과 다른 문서의 공백을 덮어쓰지 않는다.
- `channels`는 제어 문자가 없는 비어 있지 않은 채널 문자열의 비어 있지 않은 배열이다.
  글롭·대소문자 접기·부분 문자열 매칭을 하지 않는다. 중복은 제거하고 문자열 순으로 정규화한다.
- 채널 이름을 일부 발견한 것만으로 스코프를 만들지 않는다. 해당 한계가 가릴 수 있는 모든
  채널을 포함하는 **보수적 상한**이어야 한다. 동적 이름·미해석 위임·읽기 실패 때문에
  상한을 증명할 수 없으면 그 항목의 스코프를 생략한다. ObjC 파일에서 채널 리터럴을
  몇 개 읽었다는 것만으로 `objective-c-sources`의 범위를 좁히지 않는다.
- 스코프가 없는 항목은 기존 target 범위 전체에 적용한다. 스코프 있는 항목과 공존하면
  범위 없는 공백이 우선하며, 다른 target과 호출 측 한계는 기존 규칙대로 처리한다.
  `target: null`은 target을 추측하지 않고 모든 target의 해당 채널에 적용한다.
- 잘못된 인덱스, 중복 인덱스, 빈 채널 집합, 잘못된 타입은 입력 오류로 거부한다. 잘못된
  스코프를 빈 공백으로 읽고 error를 만들지 않는다. 문서당 최대 1,000 스코프, 정규화 전
  채널 원소 합계 최대 10,000개다. 파일 위치는 채널 집합의 대체물이 아니다.
- target `http` 문서는 `channels` 대신 경로 형태를 쓴다([http limitation 스코프](#http-limitation-스코프)).
- 문자열 끝의 `[channels: …]`는 문장일 뿐 파싱하지 않는다. JSON 문자열 인코딩이 쉼표·
  대괄호·따옴표 이스케이프를 맡는다. 같은 채널 안의 플랫폼 조건은 이 범위로 구분하지 않는다.
- 옛 v1 소비자는 모르는 필드를 버리고 기존 문자열을 target 전체로 적용한다. 새 소비자는
  조인 결과의 해당 `JoinLimitation.channels`에 범위를 보존하며 check/query/graph/diff에
  전달한다. 스코프 배열 자체가 비었으면 추가 범위가 없다는 뜻이며 기존 전체 적용이다.
  범위만 바뀌어도 diff에서 한계 변화로 보인다. isthmus의 직접 계수에는 선택적
  `origin: "consumer"`를 붙이고, 이 필드는 생산 문서에서 복사하지 않는다. `unjoined-*`를 생산자가 신고해
  소비자의 자체 계수를 덮어쓰는 것은 여전히 허용하지 않는다.

## Fact

공통 필드:

```jsonc
{
  "kind": "channel-create" | "channel-register" | "method-invoke" | "method-handle"
        | "module-export" | "module-import" | "component-export" | "component-require"
        | "relation-use" | "relation-decl"
        | "route-decl" | "route-call" | "route-contract",   // http target 전용
  "channel": "com.example/camera",     // 귀속할 수 없으면 null. dynamic 이면 원문 표현식.
                                       // relation-* 에서는 관계 이름(아래 persistence 절)
  "method": "takePhoto",               // method-* 에만. relation-* 에서는 선택적 컬럼 이름
  "mechanism": "expo",                 // module-*/component-* 에만(method-*와
                                       // 상호 배타). 생략은 "core"
  "optional": true,                    // module-import 에만 — 호출 API가
                                       // 부재 시 null 반환을 허용한다는 증거
  "dynamic": false,
  "location": { "path": "lib/camera.dart", "line": 42, "column": 5 },
  "symbol": {                          // 이 사실을 담고 있는 선언 (있으면)
    "qualifiedName": "CameraPlugin.register",
    "usr": "s:…"                       // 생산 도구의 안정 식별자. Phase 0 구문 실험에서는 생략 가능
  }
}
```

선택적 `sourceLanguage: "objective-c"`는 `platform: "swift"` 문서에 담긴 `.m`/`.mm`의
**Objective-C 구현 사실**을 구분한다. 실제 Clang 인덱스에서 확인한 `c:` USR이 있으면
`usr`까지 함께 싣는다. 인덱스가 없거나 선언을 유일하게 확인하지 못하면 `usr`를 생략하고
구문이 아는 `qualifiedName`만 둘 수 있다 — Swift의 `missing-handler-usrs`와 같은
대칭이다. 합성 안정 식별자(SCIP 문법 등)를 지어 진짜 신원처럼 싣지 않는다.
`usr`가 있는데 `c:`로 시작하지 않으면 입력 오류다.
그 외 값·플랫폼·확장자 조합은 입력 오류다.
필드가 없으면 기존 플랫폼 의미를 유지한다. 위치 확장자만으로 Objective-C라고 추측하지 않는다.
`sourceLanguage`는 Swift 플랫폼 문서 안의 Objective-C 구현을 구분하는 생산자의 자가 선언 필드다.
보존 근거로 내보내려면 실제 Clang `c:` USR이 필요하다. 언어 표식을 붙여도 식별자가
없는 매치 선언을 부분 보존 목록에서 조용히 제외하지 않는다.

`method-handle`의 `symbol`은 문자열 `case` 자체가 아니라 그것을 감싸는 타입·함수 선언이다. Swift 클로저에는 USR이 없으므로 `qualifiedName`은 `CameraPlugin.register`처럼 감싸는 선언을 가리키고, `location`은 실제 `case` 문자열을 가리킨다. cartograph의 생산 구현은 인덱스와 결합해 `usr`까지 채워야 한다. 구문 실험처럼 `usr`을 채우지 못하면 `missing-handler-usrs`를 `limitations`에 싣는다.

### `method-handle`의 선택적 분기 근거 (v1 확장)

`method-handle` 사실은 선택적 `handlerScope`와 `dependencies`를 함께 실을 수 있다.
필드 형태·상한·완전성 의미는 [BRIDGE-MESSAGES](BRIDGE-MESSAGES.md)의 "handler별 의존
근거" 절과 같으며, 차이는 범위가 가리키는 것뿐이다. `handlerScope`는 감싸는 핸들러
선언 안에서 이 메서드로 귀속한 분기(예: `switch`의 `case "m"` 절, `if call.method == "m"`
의 참 분기)의 소스 범위다. `scope: "handler"` 의존은 그 분기 안의 관찰된 사용 관계이고,
`scope: "registration"` 의존은 감싸는 핸들러 선언 안에서 어떤 메서드 분기 범위에도
속하지 않는 공유 부분이다. Objective-C 사실(`sourceLanguage: "objective-c"`)은 분기
근거를 싣지 않는다.

소비자는 **한 `(channel, method)` 경로의 언어 심볼로 귀속 가능한 수신 사실이 전부
완전한 분기 근거를 가질 때만** 범위별 전파를 적용한다. 그때는 도달한
dependency/dispatch 후보에서만 해당 경계로 전파하고, 수신 선언과 등록
(`channel-register`) 위치는 직접 변경 대상으로 선택된 경우에만 경계를 연다.
귀속 불가능한 Objective-C 사실은 분기 근거를 가질 수 없으므로 이 판정에서 제외하고
기존처럼 공백 증거로 남는다. 근거가 없거나 불완전한 수신 사실이 하나라도 있으면
기존 넓은 후보를 보존하고 정밀도 공백을 알린다 — 등록 선언이 도달되면 그 안의
모든 경계를 보고하는 기존 동작이다. 옛 v1 소비자는 이 두 필드를 모르는 추가 필드로
제거하므로, 이 확장을 내는 생산자와 읽는 소비자의 배포 순서는 자유다.

`location`은 `relation-decl`을 제외한 모든 kind에서 필수다 — live catalog 선언에는
소스 위치가 없으므로 그 kind만 생략할 수 있다(아래 persistence 절).
`location.path`는 프로젝트 루트 기준 상대 경로다. 절대 경로, `..` 상위 이동, 제어 문자를 넣지 않는다.
`location.line`과 `location.column`은 1부터 시작하며, `column`은 해당 줄의 UTF-8 바이트
오프셋에 1을 더한 값이다. 생산자는 언어 런타임의 UTF-16 또는 Unicode scalar 열을 그대로
내보내지 않는다.
소비자는 이 조건을 어긴 문서를 거부해 로컬 경로 노출과 후속 출력 문법 오염을 막는다.
프로젝트 경로와 채널·메서드·심볼 이름에도 제어 문자를 넣지 않는다.
NEL(U+0085)과 Unicode 줄·문단 구분자(U+2028/U+2029)도 허용하지 않는다.
식별자(프로젝트 경로·위치 경로·채널·메서드·심볼 이름·도구 이름·스코프 채널)에 유효하지 않은 유니코드 코드 포인트인 짝 없는 서러게이트(lone surrogate, U+D800~U+DFFF)도 허용하지 않으며(소비자는 `toWellFormed()`로 검증), 이를 어긴 문서는 URI 인코딩 등 하류 출력 파이프라인의 오작동을 막기 위해 파싱 단계에서 거부한다.
`limitations` 문자열은 원인 설명이라 문장을 자유롭게 쓸 수 있고 소비자가 내용을
검증하지 않는다. 소비자의 텍스트 출력(DOT·Mermaid 주석 등)에는 제어 문자를
제거해 넣고, JSON 출력은 인코딩이 이스케이프를 맡는다.
`generatedAt`은 문서를 추출한 시각이다. source mtime이나 compiler index 생성 시각을
대신 넣지 않는다. v1·v2 문서는 선택적 `sourceModifiedAt`으로 이번 추출에서 읽은
소스 파일의 최신 filesystem mtime을 별도로 보존할 수 있다. 읽은 파일이 없거나 mtime을
측정하지 않았으면 생략한다. archive가 고정한 오래된 mtime도 그대로 관찰값이며,
추출 시각보다 미래여도 거부하거나 추측해 교정하지 않는다.
두 필드 모두 timezone이 명시된 ISO 8601 날짜·시각이어야 한다. 생산자는 입력 offset을
UTC로 변환하고 밀리초 세 자리의 `YYYY-MM-DDTHH:mm:ss.SSSZ` 형식으로 정규화한다.
입력 간 추출 시각 차이는 `generatedAt`만 비교한다. 어느 시각도 compiler snapshot과
현재 source의 일치, 실제 앱 실행, 분석 완전성을 입증하지 않는다. 이를 확인하는
build witness와 `limitations`는 별도로 유지한다. 기존 kartograph 0.12.0 이하의
기본 `generatedAt`은 source mtime이었으므로 다른 생산자와 비교한 시각 차이를
빌드 노후화로 해석하지 않는다. 소비자는 버전을 보고 시각을 임의로 교체하지 않는다.
소비자는 버전 1에 정의되지 않은 추가 필드를 검증 경계에서
제거하고, 위치의 줄·열은 1 이상의 안전한 정수만 허용한다.

### 이름 경계 사실의 선택적 `mechanism` 필드 (v1 확장)

`target: "react-native"` 문서 안에는 코어 RN 경로와 Expo Modules 경로가
공존한다 — Expo는 별도 target이 아니다. `requireNativeModule`의 해석 순서가
`expo.modules` → `NativeModulesProxy` → **`TurboModuleRegistry` 폴백**이라
코어 RN 모듈도 만족시키는데, 별도 target으로 나누면 이 폴백이 거짓 미수출
오류를 만든다. 대신 이름 경계 사실 네 종류(`module-import`·`module-export`·
`component-require`·`component-export`)에 선택적 `mechanism: "core" | "expo"`
를 둔다. 생략은 `core`다 — 이 필드가 없던 문서는 모두 코어 RN만 기술했다.

- 생산자는 관찰한 API가 어느 경로로 해석되는지 알 때만 실는다. 어떤 경로인지
  알 수 없는 사실에는 필드를 생략해(=`core`) 추측을 싣지 않는다.
- 허용 값은 `"core"`·`"expo"`뿐이고 다른 target 문서의 사실에는 실을 수 없다.
  소비자는 잘못 놓인 mechanism을 모르는 필드로 버리지 않고 문서를 거부한다 —
  추가 필드 제거는 정의되지 않은 필드에만 적용된다.
- 옛 소비자는 모르는 추가 필드로 버린다 — 기존 `(target, 이름)` 조인은 유지되고
  mechanism 불일치 구분만 사라진다.

### `module-import`의 선택적 `optional` 필드 (v1 확장)

호출 측 API마다 모듈 부재 의미가 다르다. `requireOptionalNativeModule`·
`TurboModuleRegistry.get`·`getNullable`은 부재 시 던지지 않고 `null`을
돌려주지만, `requireNativeModule`·`getEnforcing`·`NativeModules.X` 접근은
부재를 호출자가 감당한다는 신호가 아니거나 그대로 크래시다. 부재를 허용하는
API로 관찰한 `module-import`에만 `optional: true`를 실을 수 있다.

- 미수출 그룹의 호출자가 **전부** `optional`이면 `module-import-without-export`
  error 대신 `module-import-without-export-optional` warning으로 내린다 —
  부재가 호출자에게 관찰 가능한 정상 경로다. 던지는 호출자가 하나라도
  섞이면 그 호출 지점은 부재 시 크래시하므로 error를 유지한다.
- 다른 종류의 사실에는 실을 수 없고 `true`가 아닌 값은 문서 거부다.
  옛 소비자는 모르는 필드로 버린다 — 미수출은 종전대로 error로 읽힌다.

`channel: null`은 `method-handle`에서만 허용하며, "채널이 없다"가 아니라 생산자가
핸들러를 어느 채널에 귀속할지 **모른다**는 뜻이다. 소비자는 이 사실을 조인하지 않고,
호출 없는 핸들러 같은 불일치에도 포함하지 않는다. 생산자는 그 수와 원인을 정확히
`unattributed-method-handles:`로 시작하는 limitation으로 알려야 하며, 없으면 소비자는
문서를 거부한다.

FFI·JNI 등 채널 계약 밖의 네이티브 interop은 fact로 만들지 않는다 — 심볼 이름 조인은
런타임 결정 구조라 정적 채널 키로 귀속할 수 없다. 대신 생산자는 소스에서 interop
근거(dart:ffi 계열 import, `@_cdecl`·Dart C API·dlsym, `external fun`·`System.loadLibrary`·
`native` 메서드·JNI export 이름, Go의 `import "C"`·`//export`)를 관측하면
`unscanned-ffi-interop:`로 시작하는 limitation에 파일 수를 실어 알린다. 이 라벨은
정보성이다 — 파일 수준 표식만으로는 어느 채널의 호출·핸들러가 interop으로 가려졌는지
귀속할 수 없으므로 소비자의 공백 심각도를 바꾸지 않고 그대로 전달한다.
어느 문서에나 실을 수 있다.

### `platform: "go"` (v1 확장)

Go는 cgo(`import "C"`·`//export`)와 gomobile처럼 심볼 이름 경계의 interop을 쓴다 —
채널·이름 리터럴 계약의 호출/수신 fact 종류로 귀속할 수 없다. 그래서 bridge
target에서는 go 문서가 `facts`를 비워 두고 `unscanned-ffi-interop:` limitation만
실는다. 예외는 `target: "persistence"`와 `target: "http"`다 — persistence에서 go는 호출 측
생산자이고(아래 persistence 절), http에서는 서버 `route-decl`과 클라이언트 `route-call`을 낸다(아래 [go·rust http](#gorust의-http-v1-확장)).

- bridge target 관점에서 go는 호출 측도 수신 측도 아니다 — bridge target 문서에
  go bridge kind 사실이 있으면 입력 오류로 거부한다.
- bridge 도메인 입력의 호출 측(dart·js)·수신 측(swift·kotlin) 최소 하나 요건을
  go 문서는 어느 쪽으로도 채우지 않는다 — bridge 도메인에서 go만 있는 입력이나
  한쪽+go만 있는 입력은 기존과 같이 거부된다.
- go 문서의 limitation은 다른 문서의 공백 심각도를 바꾸지 않는다 — 수신 측 공백
  완화는 swift·kotlin 문서의 한계에만 적용된다. persistence 도메인에서는
  go 문서가 호출 측이라 그 문서의 한계도 호출 측 한계다.
- bridge 도메인에서 go 문서는 사실이 없으므로 `target`은 `null`이다.
  `persistence`·`http` 외의 비null target은 입력 오류다.
- gomobile bind 경계는 소스 표식이 없어 정적으로 관측되지 않는다 — 생산자가
  추측해 신고하지 않는다.

### `platform: "rust"` (v1 확장)

Rust의 비Rust 경계는 PyO3·cbindgen·UniFFI·wasm-bindgen 같은 FFI 계열로
심볼 이름 경계의 interop이다 — go와 같은 이유로 bridge target에서는
사실을 내지 않는다. 규칙은 go 절과 같다:

- bridge target 관점에서 rust는 호출 측도 수신 측도 아니다 — bridge target을
  선언한 rust 문서나 bridge kind 사실을 실은 rust 문서는 입력 오류로 거부한다.
- bridge 도메인 입력의 호출·수신 측 최소 요건을 rust 문서는 어느 쪽으로도
  채우지 않는다.
- bridge 도메인에서 rust 문서는 사실이 없으므로 `target`은 `null`이다.
  `persistence`·`http` 외의 비null target은 입력 오류다.
- 예외는 `target: "persistence"`와 `target: "http"`다 — persistence에서 rust는 호출 측
  생산자이고(아래 persistence 절), http에서는 서버 `route-decl`과 클라이언트 `route-call`을 낸다.

### go·rust의 http (v1 확장)

gartograph(go)·rustograph(rust)는 relation-use usr와 `language-traversal` 순회를 이미 낸다(gartograph #34, rustograph #22).
서버 route 생산자가 생기면 route 선택 trace가 핸들러 → 테이블까지 이어지도록 http target을 연다.

- `http` 서버: `route-decl`(net/http `ServeMux`·chi·gin·echo, axum·actix-web 등). `dispatch`는 `specificity`와
  `registration-order`를 모두 받는다 — 먼저 등록한 경로가 받는 라우터(actix-web, gorilla/mux 등)는 registration-order와
  `order`로 낸다([디스패치 모델](#디스패치-모델)). 핸들러 `symbol.usr`는 그 생산자 순회의 id와 같은 문자열이어야 한다.
- `http` 클라이언트: `route-call`(Go net/http·`url.ResolveReference`·`url.JoinPath`·resty, Rust reqwest·`Url::join`). base 결합·
  보간 규칙은 [HTTP-WRAPPERS](HTTP-WRAPPERS.md#go-rust-python-클라이언트)의 결합 방식(`rfc3986`·`go-join-path`·`resty-base-url`)이고
  url-compose 벡터(`producer:gartograph`·`producer:rustograph`)가 고정한다. 생산자는 그 벡터를 통과한 뒤 호출 사실을 낸다 — 검증되지
  않은 결합 결과가 check error의 근거가 되지 않게 하기 위해서다. 조인·귀속·심각도 규칙은 다른 호출 측 플랫폼과 같다.
- `language-traversal`의 go·rust platform과 trace capture의 go·rust 분석은 이미 받는다. 호환 버전 세트에는 발행본이 생길 때
  행을 더한다.

### `platform: "python"` (v1 확장)

Python 생산자(pythograph)의 문서다. Python에는 이 계약이 다루는 bridge 경계(Flutter·React Native·Capacitor)가
없으므로 target은 `null`·`persistence`·`http` 중 하나다. 그 밖의 target은 입력 오류다.

- bridge 도메인: 호출 측도 수신 측도 아니다. bridge kind 사실을 실을 수 없고, 사실 0건 `target: null` 문서도
  bridge 입력의 호출·수신 요건을 채우지 않는다.
- `persistence`: sql 외 플랫폼이라 호출 측이다(`relation-use`만). 규칙은 아래 persistence 절과 같다.
- `http`: 서버 `route-decl`(Django·DRF·Flask, [HTTP 경계](#개발-중-http-경계-v1-확장))과 클라이언트 `route-call`(requests·httpx·
  aiohttp). 클라이언트 결합 방식은 [HTTP-WRAPPERS](HTTP-WRAPPERS.md#go-rust-python-클라이언트)의 `httpx-base-url`·
  `aiohttp-base-url`(과 base 없는 requests의 전체 URL 규칙)이고 url-compose 벡터(`producer:pythograph`)가 고정한다. 받는 조합을
  넓힌 변경이라 옛 문서를 깨지 않는다.
- `language-traversal`: platform `python`의 순회 문서를 trace의 forward·reverse 분석으로 받는다
  ([LANGUAGE-TRAVERSAL](LANGUAGE-TRAVERSAL.md)).
- 호환 버전 세트(`compatibility.json`)에는 발행본이 생길 때 행을 더한다. 그 표는 registry 설치본을 cold-cache CI로
  대조하는 목록이라 발행하지 않은 생산자는 싣지 않는다.

### `target: "persistence"` (v1 확장)

언어 코드가 SQL 스키마 객체를 이름으로 참조하는 경계다. 호출 측은 코드를 읽는
생산자(`platform: "go"`의 gartograph, `platform: "rust"`의 rustograph,
`platform: "kotlin"`의 kartograph, `platform: "swift"`의 cartograph,
`platform: "dart"`의 dartograph, `platform: "python"`의 pythograph 등),
수신 측은 스키마 카탈로그를 읽는 `platform: "sql"` 문서(schemagraph)다. 이 target 안에서는 sql이 유일한 수신
측이고 나머지 플랫폼은 모두 호출 측이다 — 호출 측 언어가 늘어나도 계약은
그대로다.

| kind | 누가 내는가 | 뜻 |
|---|---|---|
| `relation-use` | sql 외 플랫폼 | 코드가 관계(테이블·뷰·materialized view) 이름을 참조했다 |
| `relation-decl` | sql | 스키마 카탈로그가 관계를 선언한다 |

두 kind 모두 `channel`에 관계 이름을 싣는다. 선언 측은 항상 `schema.name`
한정 형태를 쓰고, 사용 측은 코드에 쓰인 그대로(한정·비한정 모두) 쓴다 —
인용 부호는 생산자가 벗겨 낸다. `method`는 이 도메인에서 컬럼 이름이다:
`method`를 가진 `relation-use`는 (관계, 컬럼) 참조, `method`를 가진
`relation-decl`은 그 관계의 컬럼 선언이다. 컬럼 참조는 관계 참조를 함축하지
않는다 — 생산자는 관계 사실과 컬럼 사실을 각각 별도로 낸다.

`relation-decl`만 `location`을 생략할 수 있다 — 카탈로그 객체에는 소스 위치가
없다. 대신 `symbol.qualifiedName`에 `schema.object[.member]` 정규 id를 싣고,
생산자의 안정 정점 식별자가 있으면 `symbol.usr`에 넣는다. `relation-use`의
`location`은 기존 규칙 그대로 필수다. `relation-decl`은 카탈로그 이름이
항상 리터럴이므로 `dynamic: false`다.

조인 규칙 (persistence 도메인):

- 조인 키는 소문자로 접은 관계 이름이다. SQL 방언마다 대소문자 규칙이 달라
  소비자는 기본 Unicode 소문자 접기로 비교한다. 이름 안의 `.`는 한정
  구분자다 — 이름 자체에 `.`가 들어간 객체는 생산자가 `%2E`로 escape해 낸다.
  철자가 다른 관계 수준 선언이 접혀 한 키가 되면(`public.Users`와 `public.users`)
  소비자는 그 그룹 수와 대표 철자 예를 `case-folded-relations:` 한계로 센다. 따옴표 없는
  식별자를 접는 데이터베이스(PostgreSQL 등)에서는 두 철자가 실제로 한 관계라 접기가 맞다. 그러나
  인용 식별자는 대소문자를 구분할 수 있고, 그때는 접힌 그룹에서 한 철자 선언의 미사용이 다른 철자의
  사용에 가려진다. 소비자는 어느 쪽인지 알 수 없어 세기만 한다. 같은 철자의 반복은 세지 않는다.
- 한정 사용(`a.b`)은 접은 한정 선언과 세그먼트 수까지 정확히 같을 때만 잇는다.
  데이터베이스·카탈로그를 앞에 붙인 3부 이름(`mydb.public.orders`)은 2부 선언
  (`public.orders`)과 잇지 않고 `relation-use-without-decl`이다 — 소비자는 어느 앞 세그먼트가
  카탈로그인지 추측하지 않는다. 생산자는 선언과 같은 한정 깊이로 내거나, 카탈로그를 뗄 근거가
  없으면 원문 그대로 둔다. 비한정
  사용(`b`)은 마지막 세그먼트가 같은 선언과 잇는다 — 후보가 하나면 match,
  둘 이상이면 어느 선언인지 추측하지 않는다. 모호한 사용은 match도
  missing도 아닌 `ambiguous-relation-use` 경고로만 보고한다. 그 후보 선언은 쓰였을 수 있으므로 다른 사용이
  없으면 `relation-decl-without-use-unverified`다.
- 이름의 이어진 `%XX`는 UTF-8 바이트열로 읽는다(`%C3%A4` = `ä`). UTF-8이 아닌 바이트와 `%00`·`%01`은 escape 그대로 둔다.
  원문의 `%`는 생산자가 `%25`로 낸다. 이 escape는 `channel`(관계 이름)에만 쓴다.
- 컬럼 이름인 `method`는 **원문**이다. 한정 구분자가 없어 `.`·`%`를 escape하지 않고, 소비자도 `%XX`를 풀지 않은 채 소문자로만
  접는다. 그래서 컬럼 `price%C3%A4`와 `priceä`는 다른 컬럼이다.
  - `platform: "dart"`의 기존 v1 생산자는 컬럼의 `%`·`.`도 `%25`·`%2E`로 냈고 문서에 그 표시가 없다. dart 사용의 `method`에
    `%25`나 `%2E`가 있으면 원문인지 escape인지 정할 수 없으므로 어느 컬럼 선언과도 match로 세지 않는다. 관계가 맞았으면
    `column-use-without-decl-unverified`(warning)로 내고, 그 수를 `ambiguous-column-encoding:` 한계로 센다. 한계의 `channels`는 그런
    사용이 있는 관계 이름이라 다른 관계의 판정에는 닿지 않는다. 두 해석이 같은
    이름(`a.b`, `100%`, `price%C3%A4`)은 원문으로 조인한다.
- `method`를 가진 사용은 (해석된 관계 키, 접은 컬럼) 쌍으로 조인한다 —
  관계가 맞았어도 그 관계의 해당 컬럼 선언이 없으면 `column-use-without-decl`이다.
- 진단: `relation-use-without-decl`은 error다 — 코드가 선언되지 않은 관계를
  참조하는 것은 깨진 쿼리·드리프트의 근거다. `relation-decl-without-use`는
  warning이다 — 스캔된 코드가 참조하지 않는 스키마 객체는 dead-schema
  후보지 삭제 판정이 아니다. 컬럼 선언의 미사용은 흔하고 신호가 약아
  `column-decl-without-use` 진단은 만들지 않는다.
- 심각도 완화: sql 문서가 `catalog-coverage:`로 시작하는 limitation을
  신고하면(읽지 못한 스키마·스캔 범위 제한 같은 수신 측 공백)
  `relation-use-without-decl`·`column-use-without-decl`을 `-unverified`
  경고로 내린다. 한계에 `limitationScopes`가 있으면 그 관계일 수 있는 이름에만 적용한다(한쪽이 비한정이면 마지막
  세그먼트로 비교). sql 문서의 한계는 bridge 진단에 쓰지 않는다 — 모르는 한계를 공백으로 넓게 읽지 않고 알려진 접두사만
  인정하는 기존 규칙과 같다. 소비자가 직접 센 `unjoined-dynamic-relations`
  (조인하지 못한 dynamic·비해석 관계 사용 수)는 호출 측 공백이라
  `relation-decl-without-use`의 `-unverified` 판정 근거다.
- `platform: "go"`·`"rust"`의 "사실을 담지 않는다" 규칙은 이 target에서만
  풀린다 — 이 문서들은 `relation-use`만 실을 수 있고 그때 `target`은
  `persistence`다.
- 입력 구성: `target: "persistence"` 문서가 하나라도 있으면 persistence
  도메인 입력으로 보아, sql 문서 최소 하나와 `target: "persistence"`인 비sql
  문서 최소 하나를 요구한다. `platform: "sql"`이지만 사실이 없는 문서
  (`target: null`)는 이 도메인을 만들지 않는다 — 카탈로그를 못 읽은 빈
  문서가 bridge-only 조인을 막아서는 안 된다. `target: null`
  문서는 이 도메인의 호출 측으로 세지 않는다 — 스키마 경계를 스캔하지 않은
  문서를 "참조 없음"으로 읽으면 모든 선언이 거짓 미사용으로 보고된다.
  bridge 도메인 문서가 함께 들어오면 두 도메인의 구성 요건을 각각 검사한다.

#### SQL 텍스트의 관계 이름

호출 측 생산자가 코드 안의 SQL 텍스트에서 `relation-use`를 읽을 때 따르는
공통 규칙이다. 아래 세 경우의 이름은 관계 이름이 아니므로 `relation-use`로
내지 않는다 — 소비자는 이런 이름을 선언과 잇지 못해 거짓
`relation-use-without-decl` error를 낸다. 여기서 토큰은 생산자 SQL 스캐너의
어휘 단위(이름·인용 식별자·기호)이고, 주석과 문자열 리터럴은 건너뛴다.

- **R1 함수 인자 안의 `FROM`**: `(` 바로 앞 토큰이 식별자(함수 이름)이고 그
  괄호 그룹의 첫 토큰이 `SELECT`·`WITH`·`VALUES`가 아니면, 그 괄호 깊이의
  `FROM`은 관계를 내지 않는다 — `EXTRACT(YEAR FROM created_at)`,
  `TRIM(BOTH ' ' FROM name)`, `SUBSTRING(name FROM 2 FOR 3)`, `OVERLAY`·
  `POSITION` 등. 하위 질의 그룹(`FROM (SELECT …)`, `(SELECT … FROM users)`,
  `IN (SELECT …)`) 안의 `FROM`은 그대로 관계를 낸다.
- **R2 CTE 이름**: 문장(`;`로 나뉜 구간)마다
  `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] (`와
  `, name [(cols)] AS [NOT] [MATERIALIZED] (`의 `name`을 모은다. 같은 문장
  안에서 한정자 없는 피연산자(관계 자리의 이름)가 그 이름이면 관계를 내지
  않는다. CTE 본문이 참조하는 관계는 그대로 내고, 다른 문장에는 영향이 없다.
- **R3 `IS [NOT] DISTINCT FROM`**: `FROM` 바로 앞의 인용되지 않은 토큰이
  `distinct`이고 그 앞이 `is` 또는 `is not`이면 그 `FROM`은 관계를 내지
  않는다 — 비교 연산자의 일부다.

이 규칙은 형식과 버전을 바꾸지 않는다 — `relation-use`가 관계 이름 참조라는
기존 뜻을 SQL 텍스트에 적용한 것이다. 그 밖의 판독(어떤 키워드 뒤를 관계
이름으로 읽는지, 한정 이름·인용 부호, GRANT/REVOKE, 자리표시자, 내는 순서·
중복)은 각 생산자의 기존 규칙을 따른다. CTE 이름과 피연산자를 다른 대소문자로
쓴 경우의 비교는 방언마다 달라 이 규칙이 정하지 않는다. 세 규칙의 공유 사례는
`conformance/sql-relations.json`이다([공유 적합성 벡터](#공유-적합성-벡터)).

### 종류별 의미

| kind | 누가 내는가 | 뜻 |
|---|---|---|
| `channel-create` | Dart / JS | 호출하는 쪽이 채널 객체를 만들었다 |
| `channel-register` | Swift / Kotlin | 받는 쪽이 채널에 핸들러를 달았다 (`setMethodCallHandler`). 위치도 생성자가 아니라 이 호출을 가리킨다 |
| `method-invoke` | Dart / JS | `invokeMethod('m')` 호출 |
| `method-handle` | Swift / Kotlin | 핸들러 안에서 `case "m":` 또는 동등한 분기 |
| `module-export` | Swift / Kotlin | RN `RCT_EXPORT_MODULE(Name)`, `@ReactModule(name=)`; Expo `Module` DSL `Name("N")` |
| `module-import` | JS | `NativeModules.Name`, `TurboModuleRegistry.get('Name')`; Expo `requireNativeModule`·`requireOptionalNativeModule` |
| `component-export` | Swift / Kotlin | RN `RCT_EXPORT_VIEW_PROPERTY` 등 뷰 매니저; Expo `View(V.self)` DSL |
| `component-require` | JS | `requireNativeComponent('Name')`; Expo `requireNativeViewManager('Name')` |
| `relation-use` | sql 외 (v1: Go·Rust·Kotlin·Swift·Dart·JS·Python) | 코드의 관계·컬럼 이름 참조 — SQL 리터럴, struct 태그, 쿼리 빌더 |
| `relation-decl` | sql | 카탈로그의 관계·컬럼 선언 — `channel`은 `schema.name` 한정 |
| `route-decl` | kotlin·js·python·go·rust(서버) | 서버 라우트 선언 — [HTTP 경계](#개발-중-http-경계-v1-확장) |
| `route-call` | kotlin·swift·dart·js·python·go·rust(클라이언트) | 클라이언트 HTTP 호출 |
| `route-contract` | openapi | 스펙 operation |

RN 의 메서드는 `method-invoke`(JS: `NativeModules.Name.method()`) / `method-handle`(네이티브: `RCT_EXPORT_METHOD(method:)`, `@ReactMethod fun method`) 로 같은 종류를 쓴다. `channel` 자리에 모듈 이름이 들어간다.

`module-*`과 `component-*`는 이름 기반으로 조인된다. isthmus는 JS 호출 측과
Swift/Kotlin 수신 측의 같은 이름을 (target, `channel`=모듈·컴포넌트 이름) 키로
연결한다. JS 측은 내장 추출기 `isthmus extract-js`가 무의존 토큰 스캔으로 낸다 —
`NativeModules.X`·`NativeModules['X']`·`TurboModuleRegistry.get*('X')`·
`requireNativeModule`/`requireOptionalNativeModule`·`requireNativeComponent`·
`codegenNativeComponent`·`requireNativeViewManager`와 같은 파일·상대 import·
`export { A as B } from` 형태의 배럴 재수출(4홉 상한) 범위의 바인딩 해석,
그리고 확정된 모듈 식의 멤버 호출(`method-invoke`)까지 읽는다.
`NativeModules`는 react-native 레지스트리일 때만 읽는다: 같은 이름의 매개변수가 가리거나, react-native가
아닌 모듈에서 가져왔거나, react-native가 아닌 값으로 로컬 선언(테스트 shim 등)했으면 레지스트리가 아니다.
이 파일에 import·선언이 없는 이름은 전역 레지스트리로 읽는다.
`require('react-native')`는 `require`가 이 파일에서 선언·대입·매개변수로 가려지지 않고, 초기값이 그 호출 하나일 때만 출처의
증거다(`require('react-native') && other` 같은 복합식은 아니다). 증거가 아닌 `require`에서 꺼낸 `TurboModuleRegistry`·Expo 조회
API·컴포넌트 API의 호출도 사실을 내지 않고 `unattributed-js-native-modules:`로 센다. `import { NativeModules as NM }` 별칭과
react-native 모듈 객체(`import * as RN`·`import RN`·`const RN = require('react-native')`)를 거친
`RN.NativeModules.X`와 그 객체에서 구조 분해한 `const { NativeModules } = RN`(별칭 포함)도 같은 사실로 읽고,
import 절·재수출 절(`export { … } from`·`export * from`)·선언 구조 분해의 이름 자체는 값 사용으로 세지 않는다.
레지스트리 출처는 이름이 아니라 위치를 덮는 선언의 것이다 — 선언은 자기 초기값·구조 분해 원천이
`require('react-native')`(이름 `NativeModules`, 또는 다른 이름으로 구조 분해한 속성 `NativeModules`)이거나 react-native 모듈
객체(속성 `NativeModules`)일 때만 레지스트리이고,
위치는 그 위치를 덮는 선언이 그런 선언일 때만 레지스트리를 읽는다(모듈 바인딩과 같은 블록 범위·`var` 끌어올림·매개변수·
재대입 규칙). 한 범위의 레지스트리 선언은 다른 범위의 같은 이름 선언(테스트 대역)을 레지스트리로 만들지 않고, 선언이 덮지
않는 위치의 별칭은 레지스트리가 아니다. 레지스트리 선언이 정하지 못하게 관여하는 위치(블록 밖의 `var`, 본문이 블록이 아닌
for 머리 선언 뒤, 무엇을 대입했는지 모르는 재대입 뒤, 잠정적인 매개변수 목록이 없으면 레지스트리 선언에 닿는 위치)의 접근은
사실 대신 아래 `js-binding-scope:` 첫 수로 센다. 값이 살아남지 못한 레지스트리 선언(같은 범위의 다른 값 재선언, 재대입)도
하나씩 센다.
`NativeModules`라는 이름의 함수·클래스 선언은 파일 전체에서 전역 레지스트리 해석을 가린다. 레지스트리 이름(`NativeModules`,
파일 어딘가의 `{ NativeModules: X }` 별칭, react-native import 별칭)이라도 그 위치가 레지스트리가 아니면 다른 이름처럼 읽는다
— 같은 이름의 로컬 모듈 바인딩(`const Cam = requireNativeModule('Cam')`)의 호출은 그대로 사실이다.
레지스트리 멤버로 만든 바인딩(`const C = NativeModules.Camera`·`NativeModules['Camera']`)과 레지스트리 구조 분해(`const { A } =
NativeModules`)는 모든 선언·재대입·import를 본 뒤 그 자리를 판정한다 — 레지스트리가 아니면 그 바인딩·별칭·export·구조 분해
사실을 거두고(같은 범위에 두 번 선언한 `var`는 처음 본 값을 별칭·export에 넘기므로 그 값도 함께 거둔다), 레지스트리일 수도
있으면(정하지 못한 레지스트리 선언, 다른 모듈에서 가져온 `NativeModules`) 그 바인딩의 쓰임마다 첫 수로 센다.
`const { NativeModules: NM } = require('react-native')` 출처는 그 이름이 표가 가리지 않는 자리(식 본문 화살표 매개변수 — 반환 타입이
붙은 `(NM): T => …` 포함 —, `catch` 매개변수, 함수·생성기(`function* NM`)·클래스 선언 이름 — 아래의 가림 공백)에도 쓰이면 사실을
내지 않고 그 위치의 쓰임을 첫 수로 센다. 넓게 본다 — TS 함수 타입 `(NM: string) => void`나 기본값 `(x = NM) => x`도 그 자리로 본다.
레지스트리 별칭의 객체·타입 리터럴 키(`{ NM: 1 }`)와 같은 줄에 본문이 붙은 객체·클래스 메서드 이름(`NM() {`·`*NM() {`·
`get NM() {`)은 이름 자리라 레지스트리 값으로 읽지 않는다(이름 그대로인 `NativeModules`의 키·메서드 이름은 아직 동적 사실을 낸다).
매개변수 기본값 식(`(native = NativeModules.Camera) => …`)의 이름은 매개변수가 아니라 바깥 바인딩을 읽는다.
다른 모듈(배럴 재수출·대역)에서 가져온 `NativeModules`는 레지스트리로 단정하지 않고, 그 멤버 접근 수(구조 분해면 꺼낸 이름 수)를
`unattributed-js-native-modules:` 한계로 센다 — ES import와 react-native가 아닌 모듈의 `require`(`const NativeModules =
require('…').default`, `const { NativeModules } = require('other-lib')`)가 같다. 그 원천에서 꺼낸 바인딩(`const v =
NativeModules.Camera`)은 사실을 내지 않고 그 쓰임마다 `js-binding-scope:` 첫 수로 센다 — 한 위치를 두 번 세지는 않지만, 이런
원천에서는 두 줄이 겹치므로(읽기는 앞 줄, 그 값의 쓰임은 뒤 줄) 미귀속 호출 수를 구하려고 두 줄을 더하지 않는다.
속성 자리(`OBJ.NAME`)의 브리지 API 이름은 OBJ가 그 API를 내보내는 모듈 객체일 때만 읽는다 — `NativeModules`·
`TurboModuleRegistry`·`requireNativeComponent`·`codegenNativeComponent`는 react-native 모듈 객체(위 세 형태와
인라인 `require('react-native')`, Babel·TS 변환의 `_interopRequireWildcard`·`__importStar` 결과와
`_interopRequireDefault`·`__importDefault` 결과의 `.default` — 기본 export가 모듈 객체인 것은 react-native뿐이므로 다른
패키지의 기본 변환 `.default` 아래 이름은 ES 기본 import처럼 출처 모름으로 센다), Expo 조회 API(`requireNativeModule` 계열·
`requireNativeViewManager`)는 Expo 패키지의 네임스페이스 import·`require` 바인딩·인라인 `require`·네임스페이스 변환
결과이며 이 경로는 `mechanism: "expo"`다. 이렇게 읽거나 센 호출은 패키지 멤버 호출 계수
(`unattributed-js-package-calls:`)에 다시 넣지 않는다. 출처를 모르는
객체(`foo.NativeModules`, 더 긴 체인, 다른 호출의 결과, 다른 모듈의 네임스페이스, 매개변수가 가린 이름)의 같은
이름은 API로 읽지 않고 그 접근 수(대입 대상 제외)를 같은 `unattributed-js-native-modules:` 한계로 센다. 이 판정은
앞 체인 길이와 무관하다. 속성 자리의 이름은 파일 바인딩·별칭 import로도 읽지 않는다(`obj.Camera.take()`의 Camera는
파일의 `const Camera = …`가 아니다).
모듈 객체 출처도 이름만이 아니라 위치를 덮는 선언으로 판정한다. 이름 단위 판정(파일 어딘가의 같은 이름 import·`require()`·
import 변환 선언)이 모듈 객체이고, 그 위치를 덮는 선언이 그 모듈 객체를 담았거나(모듈 바인딩과 같은 블록 범위·`var` 끌어올림·
매개변수·재대입 규칙) 덮는 선언이 없고 그 이름이 그 import일 때만 모듈 객체로 읽는다(react-native 모듈 객체에서 구조 분해한
`const { NativeModules } = RN`의 레지스트리 판정도 같다). 이름 단위 판정도 요구하므로 사실은 그 판정만 쓰던 때의 부분집합이다
— 식 본문 화살표·`catch` 매개변수와 함수·클래스 선언 이름은 아래 가림 공백이라, 위치만 보면 그 자리를 안쪽 `require()` 선언으로
새로 읽을 수 있다. 같은 이름의 대역·값 없는 `let`·재대입한 바인딩(같은 이름의 JSX 속성 `RN=…`과 클래스 필드
`class K { RN = 1 }`는 속성·멤버 이름이라 바깥 바인딩을 가리거나 재대입하지 않는다)·for 머리 변수·선언 없는
전역과, 어느 선언인지 정하지 못한 위치(블록 밖 `var`, 라벨 블록 등 분류하지 못한 블록의 `var`, 본문이 블록이 아닌
for 머리 선언 뒤)의 접근은 출처를 모르는 객체처럼 `unattributed-js-native-modules:`로 센다. 그런 원천에서 구조 분해한
`NativeModules`(`const { NativeModules } = RN`, 별칭 포함)는 레지스트리로 읽지 않고, 정하지 못한 레지스트리 선언처럼 그 쓰임(멤버·계산
접근, 값으로 넘긴 이름, 거기서 만든 바인딩의 쓰임)마다 `js-binding-scope:` 첫 수로 센다(재대입하면 그 선언도 하나 센다).
비리터럴 이름·메서드는 원문 표현식을 실은 `dynamic: true` 사실로 보존하고,
계약이 허용하지 않는 리터럴(빈 이름·제어 문자 포함)도 정적 이름이 아니라
동적 사실로 내린다. Expo 전용 API 이름(`requireNativeModule`·
`requireOptionalNativeModule`·`requireNativeViewManager`)은 Expo 패키지
specifier의 import·`import { api as alias }` 별칭·CJS
`require('expo…')` 바인딩으로 확인되거나, 어떤 가져오기·로컬 선언도 없이
호출되면 `mechanism: "expo"`를 싣는다 — 코어 RN에는 같은 이름의 진입점이
없다. 반대로 같은 이름이 로컬에 선언됐거나(같은 파일 래퍼·쉼) Expo가 아닌
specifier에서 가져온 동명 래퍼면 해석 경로를 알 수 없어 mechanism을
생략하고, 같은 이름의 매개변수가 가리는 호출도 생략한다.
`function NAME(...)` 선언부는 호출로 읽지 않는다. 부재를 허용하는 조회
(`requireOptionalNativeModule`, `TurboModuleRegistry.get`·`getNullable`)로
관찰한 `module-import`에는 `optional: true`를 싣고, 던지는 조회
(`requireNativeModule`, `getEnforcing`)·`NativeModules.X` 접근·컴포넌트
require에는 싣지 않는다.
스캔이 따라가지 않는 바인딩(함수 결과, 인스턴스 상태, 인자, 재대입·구조 분해한
이름, 다른 값의 속성, 패키지 import)을 거친 멤버 호출은 정적 이름을 추측해 연결하지
않고 `js-binding-scope:` 한계로 센다. 이 줄은 셀 것이 있을 때만 싣는다. 첫 수는
스캔이 인식한 모듈 값 — 모듈 식(`NativeModules.X`·`NativeModules['X']`·조회 호출),
레지스트리·조회 API 자체의 값(동적 사실로 세는 베어 `NativeModules`는 제외),
모듈 바인딩으로 해석된 이름 — 이 귀속되는 멤버 호출, 스캔이 기록한 선언·export,
값이 원시값으로 소비되는 위치(`if`/`while` 조건, `!`·`typeof`·비교·`in`, `&&`의
왼쪽, 삼항 검사, 대입 대상, 값을 버리는 식 문장) 밖에서 쓰인 횟수다. 호출 없는 멤버
읽기는 메서드 값과 상수를 구분하지 못해 세고, 판정할 수 없는 위치(짝 없는 괄호)도
센다. 속성 자리 API로 만든 바인딩(`const Cam = RN.TurboModuleRegistry.get('Cam')`)은
module-import 사실은 내지만 바인딩으로 추적하지 않으므로, 그 초기값을 이 수로 센다.
뒤 절의 수는 스캔이 네이티브 모듈 바인딩까지 따라가지 못하는 입구다 — 모듈 바인딩으로
해석되지 않은 import 이름(스캔이 이름으로 읽는 `NativeModules`·`TurboModuleRegistry`·
조회·컴포넌트 API는 제외), 네임스페이스 import, 값을 쓰는 `require()` 호출, 동적
`import()` 호출, specifier에 닿지 못한 `import` 낱말(깨진 문), 보간이 브리지
API 이름을 언급하는 템플릿 리터럴. 템플릿 보간(`${…}`) 안은 이름을 찾는 데만 다시 토큰화한다 — 그
안의 사실은 나오지 않고, 브리지 API 이름은 이 수로, 모듈 바인딩·상대 import 이름의 쓰임은 첫 수로
드러난다(레지스트리 별칭 `import { NativeModules as NM }`의 쓰임도 첫 수다 — 브리지 API 낱말이 아니다). 대입·증감 연산자나
반복문 머리의 `for`(for-of/in 대상 — 속성 이름 `x.for`·객체 키 `{ for: … }`는 아니다)가 있는 보간은 그 안에서 대입 대상이 될 수 있는 이름(속성 이름 `o.M = 1`의 M, 멤버 접근·호출·태그 호출의
대상 `M.n++`·`` M`t` ``의 M은 아니다)을 대상이 확실하지 않은 재대입으로 본다. 이 입구가 모듈을 담는지는 알 수 없으므로 이
수가 0이 아니면 첫 수가 0이어도 줄을 싣고 첫 수가 하한임을 밝힌다. 인식하지 않는
API(전역 객체 등)와 스캔하지 않은 파일의 사용은 이 계수 밖이다.
모듈 객체의 메서드를 제자리에서 바꾸면(`Cam.take = mock`, 구조 분해 대입 포함) 그 메서드의 호출은 네이티브 호출로 읽지
않고 첫 수로 센다. 비공개 이름(`Cam.#take`)은 모듈의 속성이 아니라서 그 호출은 사실이 아니고 그 쓰기도 공개 키 `Cam['#take']`를 바꾸지 않는다. 바꾼 메서드는 로컬 이름이 아니라 모듈 이름으로 합치므로, 같은 export를 가져온 다른 별칭의 호출도 빠지고
바꾸지 않은 메서드의 호출은 남는다. import한 이름을 담은 지역 별칭(`const L = Cam; L.take = mock`)과 namespace import로 바꾼 것도 같다. 별칭은 식이 낼 수 있는 값(괄호 안, `??`·`||`·삼항의 갈래, 쉼표식의 마지막 식, 대입식의 오른쪽, 구조 분해 기본값)을 따라가고 `as`·`satisfies` 타입은 지나며(타입 이름 뒤에서 짝 `>`로 닫히지 않는 `<`는 `v as number < 31 ? Cam : {}`처럼 값의 비교다), react-native가 아닌 `require(…)`에서 바로 온 값은 추적 상한에 세지 않으며, `const L = K = {}`의 L은 K의 옛 값이 아니라 `{}`다. import한 이름은 그 모듈을 export한 파일과 거쳐 온 배럴이 바꾼 메서드도 반영한다. import
사슬 밖의 파일이 바꾼 것은 반영하지 않는다 — 테스트가 심은 대역이 앱의 호출을 지우지 않게 하기 위해서다. 레지스트리의 항목을 바꾸면 거기서 꺼낸 모듈도 같다. 조회 API 객체 자체의 덮어쓰기
(`TurboModuleRegistry.get = mock`)는 추적하지 않는다. 계산된 이름(`M[NAME]`)의 상수는 파일 어디서든, 별칭이나 클로저를
거쳐서든 다시 대입되면 정적 이름이 아니고, 쉼표식(`M['a', b]`)도 이름을 확정하지 않는다.
파일이 `require`를 import하거나 선언 없이 대입하면(`require = mock`) 그 파일의 `require()` 결과는 react-native·Expo 모듈로 읽지
않는다. 매개변수나 지역 선언이 가린 범위의 `require`도 같다. 그런 결과에서 꺼낸 API(`TurboModuleRegistry` 등)는 괄호·대괄호
접근·별칭·나중 대입·구조 분해 기본값을 거쳐도 읽지 않되, 그 바인딩이 덮는 범위에만 적용한다 — 다른 함수의 같은 이름은 그대로 읽는다.
함수 안의 `function require() {}` 선언도 그 함수(함수식이면 자기 본문)만 가린다. `return` 뒤에서 줄이 바뀌면(주석 안의 줄바꿈 포함) 문장이 끝나므로 함수식이 아니라 선언이다.
하위의 빌드·숨김 디렉터리(`--project`로 받은 루트 바로 아래는 제외하고, `--project`를 생략하면 모두)나 심볼릭 링크(이름과 무관하게 대상을 확인하지 못한 링크 포함)를 읽지 않았으면 그 수를 `skipped-js-sources:`로 신고한다(`--events` 문서도 같다).
읽지 않은 파일은 어떤 호출이든 담을 수 있으므로 소비자는 react-native target의 `handler-without-invocation`·
`module-export-without-import`·`component-export-without-require`·`event-emit-without-listen`을 `-unverified`로 낸다.
`js-binding-scope:`는 거의 모든 앱에 있어 이 판정을 바꾸지 않는다.
선언 바인딩과 한 단계 문자열 상수는 블록 범위다 — `const`·`let`은 감싼 블록(for 머리
선언은 그 for 문)에서, `var`는 선언한 블록에서만 값을 적용하고 이름은 감싼 함수 본문
전체를 차지한다. 함수 본문·매개변수 목록은 토큰이 보일 때만 확실하다 — `function` 머리
(기본값 있는 제네릭 `<T = {}>`·반환 타입 주석·조건 타입 포함), 화살표(`) =>`, 그리고 화살표
함수 식이 올 자리의 `(…): T =>` — 호출·연산자 뒤의 `c ? !(p) : M => {…}`는 삼항의 `:`와
매개변수 `M`의 화살표다. 같은 깊이 앞에 짝 없는 `?`나 `case`가 있으면(`a ? b ? c : (x) : M => {…}`,
`case 1, (x): M => {…}`) 잠정이다. 자기 함수의 `yield`·`await` 식을 담은 괄호는 매개변수 목록이 아니다), 클래스 정적 블록, TS namespace. 메서드 약칭(`run(M) {…}`·
`catch(M) {…}`·`run?(M): void {…}`)은 뒤 `{`로만 추론한 잠정적인 본문·매개변수 목록이다.
`case`·`default` 절의 블록은 절 식이 `)`로 끝나도(`case kind(): {`) 블록이고, 삼항 갈래의
호출(`busy ? wrap(x) : e => {…}`의 `wrap(x)`)과 클래스 상속절 호출(`extends withEvents(M) {`), 속성 자리
이름 뒤 괄호(`foo.function(M)`·`foo.bar(M)` 뒤 다음 줄 `{` — 함수·메서드 이름은 `.` 뒤에 오지 않는다)는
매개변수 목록이 아니다. 반환 타입 주석은 완결된 타입 뒤 줄바꿈에서 끝난다 — 세미콜론 없는
오버로드·추상 시그니처 다음 메서드의 `{`를 그 목록의 본문으로 읽지 않는다. `var`는 확실한
함수 본문이 아닌 블록을 모두 지나 끌어올린다. 그 길에 종류를 정하지 못한 블록 — 메서드 약칭
본문, 라벨 블록, `}` 뒤·세미콜론 없이 끝난 줄(호출 줄 포함) 뒤의 블록, 클래스·객체 본문, 그
밖에 문장 블록인지 함수 본문인지 알아보지 못한 `{` — 을 지난 `var`는 범위를 정하지 못한
선언이다. 그 값은 어디에도 적용하지 않고, 그 `var`의 쓰임과 그 `var`와 함수 본문 사이에서 그
선언 위치를 감싼 같은 이름 블록 선언의 쓰임(그 블록이 함수 본문이면 안쪽에서는 그 `var`가
이긴다)은 모듈이 관여하면 귀속하지 않고 첫 수로 센다. 함수의 매개변수를 다시 선언한 `var`도
같다(선언 앞의 값은 인자다). 위치마다 그 위치를 덮는 가장 안쪽 범위의 선언·매개변수 목록으로
해석하므로, 서로 다른 함수가 같은 이름을 다른 모듈에 묶어도 각 호출은 자기 범위의 모듈로
귀속되고, 모듈이 아닌 같은 이름 선언(안쪽 대역, 객체·배열 구조 분해, for-of 변수)과 매개변수는
바깥 바인딩과 import를 가리며, 매개변수를 둔 함수 안쪽 본문의 선언은 그 매개변수를 가린다.
매개변수는 수식어·데코레이터(`@Inject<Svc>()` 포함)·`...` 뒤의 이름과 패턴의 바인딩 이름뿐이다
(타입 주석·기본값·패턴 키는 바깥을 읽는다). 이름 있는 함수식의 이름은 그 본문에서 바깥 바인딩을 가리고(`function M() {
M.take(); }`), 이름 있는 클래스식의 이름은 잠정적으로 가린다. 잠정적인 매개변수 목록(메서드 약칭, `wrap(M)` 뒤
다음 줄 `{`, `c ? (x): T => {`)은 잠정적으로만 가린다 — 그 목록이 없을 때 모듈 바인딩·import·
`NativeModules` 레지스트리에 닿는 쓰임은 첫 수로 센다. 같은 범위의 선언이 서로 다른 모듈이거나
재대입되면 그 이름은 귀속하지 않는다(초기값을 위 첫 수로 센다. `const { A } = NativeModules`로 묶은 이름은 이름마다 하나다). 재대입은 대입·복합 대입·증감·
구조 분해 대입(제어문 머리·`case` 절 뒤의 `[…] =`, 중첩 패턴 포함)·괄호 대상(`(M) = x`)·선언 없는
for-of/in 대상과 선언 초기값·선언 패턴의 기본값·계산 키 안의 대입(`const r = (M = x)`,
`const [a = (M = x)] = arr`)이고, 매개변수 패턴의 기본값과 enum 멤버 초기값은 아니다(enum 초기값 안의
대입·증감 `enum E { A = M++ }`은 재대입이다). 모든 선언을 본 뒤 대상을 다시 정한다 — 파일 앞쪽 함수 본문의 재대입도 뒤
선언을 지우고, 같은 함수에서 뒤에 끌어올린 `var`가 차지한 대입은 바깥 바인딩을 지우지 않는다.
확실한 함수의 매개변수에 대한 대입은 바깥 바인딩에 닿지 않는다. 블록 밖의 `var`, 본문이 블록이
아닌 for 머리 선언(본문 문장의 끝을 찾지 않고 감싼 블록 끝까지 가린다) 뒤처럼 값을 정하지 못한
위치의 모듈 바인딩·import 쓰임도 첫 수로 센다. 대상이 확실하지 않은 재대입(그런 for 머리 선언
뒤, 범위를 정하지 못한 블록·잠정적인 매개변수 목록 너머)은 바깥 바인딩을 지우고 그 모듈 쓰임을
첫 수로 센다. 범위 구간을 가를 수 없는 이름(겹치거나 너무 깊게 넓어진 범위)의 모듈 쓰임도
센다. `const`·`let`·`var` 초기값의 함수 본문·객체 리터럴(`const Screen = () => { … }`) 안
선언·재대입도 같은 규칙으로 수집한다. 선언 키워드는 뒤에 선언자가 올 때만 선언이다 — 객체 키·
`as const`·`const enum`·JSX 글자(`let you know`)는 이름을 선언하지 않고(`const enum`의 멤버 이름은
값 쓰임이 아니다), 구조 분해 패턴은 바인딩 이름만 선언한다(중첩 패턴의 키, 패턴의 타입 주석은
아니다). `const { A } = NativeModules`는 그 위치의 `NativeModules`가 react-native 레지스트리이고
초기값의 값이 레지스트리 자체(`|| {}`·`?? {}` 대체값, `as` 단언·`satisfies` 포함)일 때만 사실을
낸다(매개변수·로컬 대역은 사실 없음, 다른 모듈 import는 이름마다
`unattributed-js-native-modules:`로 셈). `const { getConstants } =
NativeModules.PlatformConstants`는 그 모듈의 멤버를 꺼낸 것이라 멤버 접근이 모듈 사실을 내고
구조 분해한 모듈 값은 첫 수로 센다. 식 본문 화살표(`M => M.x()`)의 매개변수·`catch`
매개변수·함수와 클래스 선언 이름은 같은 이름의 모듈 바인딩을 가리지 않고, `export * from`
재수출은 추적하지 않는다. 로컬
`NativeModules`·조회 API·`require` 대역 선언은 그 선언의 범위에서만 전역 해석을
바꾸고(함수·클래스 선언 이름은 파일 전체), 그 범위 안에서는 react-native import보다
안쪽이다.
토큰 스캔은 완전한 JS 의미 해석이 아니므로 이 추출기의 출력은 관찰 범위의
근거다.

## 조인 규칙 (isthmus 가 적용)

- `channel-create` ↔ `channel-register`: `channel` 이 같다. 플랫폼별로 따로 맞춘다 (Swift 와 Kotlin 이 각각 등록하는 것이 정상)
- 생성 없는 `channel-register`는 호출 측 사용을 찾지 못한 경고로 보존한다
- `method-invoke` ↔ `method-handle`: `(channel, method)` 가 같다
  - match 판정 키에는 수신 플랫폼이 없어 한 플랫폼의 핸들러로 호출이 match된다. 이 판정은 그대로 두고,
    match된 메서드의 핸들러가 없는 수신 플랫폼이 같은 `(target, channel)`의 `channel-register`를 냈으면
    `invocation-unhandled-on-platform` warning을 따로 보고한다(이슈의 `platform`이 빠진 플랫폼). 채널을
    등록하지 않은 플랫폼은 플랫폼 전용 채널일 수 있어 추측해 보고하지 않는다. 빠진 플랫폼 자신의 핸들러
    공백(아래 수신 측 공백 규칙과 같은 접두사, 그 플랫폼 문서·사실에서 나온 한계만)이 있으면
    `invocation-unhandled-on-platform-unverified` warning이다. 다른 플랫폼의 공백은 이 판정을 무르지 않는다.
    의도적으로 한 플랫폼에만 구현하는 호출(`Platform.isIOS` 분기 등)이 있으므로 error가 아니다.
    진단 신원은 code·target·channel·method에 `platform`을 더한다. 베이스라인 항목의 `platform`은
    `invocation-unhandled-on-platform*` 항목에 필수이고, 다른 코드의 항목에 있거나 수신 플랫폼(swift·kotlin)이
    아닌 값이면 입력 오류다(종료 코드 2). platform이 없는 기존 키·지문은 바이트 단위로 유지한다.
    증거는 호출, 빠진 플랫폼의 채널 등록 중 위치 순 앞의 최대 3개, 다른 플랫폼의 핸들러이며, 자른 등록 수는
    이슈의 `omittedRegistrations`(SARIF는 `properties.omittedRegistrations`, 자르지 않으면 키 없음)다 — 같은 등록이
    그 채널의 모든 메서드 진단에 반복되므로 상한 없이 실으면 출력이 메서드 수 × 등록 수가 된다
- `module-import` ↔ `module-export`: `(target, channel=모듈 이름)`이 같고
  mechanism이 도달 가능해야 한다. `mechanism: "expo"`인 import는
  TurboModuleRegistry 폴백이 있어 core·expo export 모두와 잇고,
  core(생략 포함) import는 core export만 만족시킨다. export를 찾지 못한
  import는 error, import를 찾지 못한 export는 warning이다. 다만 미수출
  그룹의 호출자가 전부 `optional`이면(부재 시 `null`을 돌려주는 API로만
  관찰) error 대신 `module-import-without-export-optional` warning이다.
  같은 이름의
  export가 mechanism만 다르게 관찰된 호출은 error가 아니라
  `module-import-mechanism-mismatch` warning이다 — 코어 호출이 Expo export에
  실제로 도달하는지의 상호운용은 아직 미해결이다. 반대 방향도 같다 —
  호출이 mechanism만 다르게 관찰된 export는 `module-export-mechanism-mismatch`
  warning이다. 불일치 진단은 양쪽 증거 위치를 함께 실는다
- `component-require` ↔ `component-export`: `(target, channel=컴포넌트 이름)`이
  같고 mechanism이 같아야 한다 — `requireNativeViewManager`에는 모듈과 같은
  폴백이 없다. export를 찾지 못한 require는 error, require를 찾지 못한
  export는 warning이다. 코어 require×expo export처럼 상호운용이 미해결인
  불일치만 `component-require-mechanism-mismatch` warning이다; expo
  require에 코어 export만 관찰된 경우는 확정된 미수출로 error를 유지한다.
  export 쪽의 대칭 불일치는 `component-export-mechanism-mismatch` warning이다
- 한 이름 아래 mechanism이 섞이면 그룹 전체가 아니라 호출·수신 증거 쌍 단위로
  판정한다. 만족한 호출자와 도달한 수신자만 매치로 고정하고 나머지는 각각
  미수출·미호출 증거로 남기므로, 한 이름이 매치·미수출·미호출 결과 둘 이상에
  동시에 나타날 수 있다
- `dynamic: true`이거나 `channel: null`인 사실은 조인하지 않고 `limitations`로 센다. 조인할 수 없다는 이유로 불일치라고 판정하지 않는다.
  세는 주체는 소비자다. isthmus는 조인에서 제외한 dynamic 사실을 직접 세어 자신을 출처(`tool: "isthmus"`)로 밝힌 limitation으로 내보내며, 같은 위치의 중복 사실은 한 번만 센다. 생산자의 `dynamic-*` limitation은 원인을 설명하는 추가 정보이지 소비자가 신뢰의 근거로 삼는 값이 아니다. `channel: null` 핸들러도 같다. 생산자의 `unattributed-method-handles:` 신고가 없으면 문서를 거부하지만, 신고한 개수는 검증하지 않고 소비자가 실제 사실 수를 다시 센다
- 수신 측이 스스로 신고한 분석 공백은 심각도에 반영한다. 소비자는 `objective-c-sources:`·`shadowed-flutter-method-channel:`(등록과 핸들러를 모두 가림), `opaque-handler-bodies:`(핸들러를 가림)를 수신 측 플랫폼 문서에서 발견하면 "핸들러 없는 호출"과 "등록 없는 채널 생성"을 error가 아니라 판정 불가(`-unverified` 경고)로 보고한다. 소비자가 직접 센 `unjoined-dynamic-methods`·`unjoined-unattributed-handlers`는 핸들러를, `unjoined-dynamic-channels`는 등록을, `unjoined-dynamic-exports`는 모듈·컴포넌트 export를 가리는 공백으로 본다 — 이 경우 "export 없는 import·require"도 error가 아니라 판정 불가(`-unverified` 경고)다. 알려진 접두사만 인정한다. `unjoined-` 접두사는 isthmus가 직접 세고 `origin: "consumer"`를 붙인 한계에만 유효하다. 이 출처는 입력 문서에서 복사하지 않는다. 생산자가 tool 이름을 isthmus로 적거나 같은 접두사를 차용해도 자체 계수의 근거가 되지 않는다. 모르는 한계를 공백으로 넓게 해석하면 진짜 불일치가 경고로 묻힌다. 호출 측 플랫폼의 한계는 네이티브 코드를 가리지 않으므로 심각도를 바꾸지 않는다.
  이 접두사들은 계약이다. 생산자는 문구를 바꿀 때 접두사를 유지하고, 새 공백 종류를 추가하면 소비자의 목록도 함께 갱신한다. 목록이 닫혀 있으므로 갱신 전까지는 그 공백이 error로 보고된다(안전한 방향).
  v2 문서의 공백은 신고한 transport의 진단에만 적용하고, 소스 전체를 가리는 `objective-c-sources:`만 v1과 모든 transport가 공유한다. 호출 측 문서와 sql 문서가 같은 접두사를 써도 수신 공백이 아니다. 반대로 JS 문서의 `skipped-js-sources:`는 react-native target의 미사용 진단만 `-unverified`로 바꾸고 심각도(warning)는 그대로다.
  완화 단위는 진단의 target이다. 사실은 target별로만 조인되므로 target을 가진 수신 문서가 신고한 공백은 그 target 진단의 심각도만 낮춘다. `unjoined-dynamic-exports`는 소비자 계수라 채널 범위를 갖지 않아 같은 target의 미수출 진단 전체를 완화한다 — "어떤 수신 문서에도 export가 없다"는 판정은 한 수신 플랫폼의 동적 export 사실 하나로도 반증될 수 있으므로 플랫폼을 가르지 않는 것이 맞다. 단 특정 플랫폼에서만 export가 빠진 경우와 "어디에도 없다"를 이 진단은 구분하지 못한다. 사실이 없는(`target: null`) 수신 문서의 공백은 어느 target의 분석을 가리는지 귀속 근거가 없어 모든 target에 적용한다. 같은 target에 귀속된 수신 문서가 사실과 함께 공존해도 마찬가지다. 수신 문서 여러 개가 소스 트리를 나누어 가졌을 수 있어, 귀속 없는 문서가 본 소스가 해당 target의 핸들러를 가릴 가능성을 배제할 수 없기 때문이다. mixed-targets 문서의 한계도 선언한 target을 신뢰할 수 없어 귀속 없이 남긴다. 선택적 limitationScopes가 있으면 같은 target 안에서도 그 채널에만 적용한다. 범위가 없으면 기존 전체 적용을 유지한다. 같은 이유로 `objective-c-sources:`처럼 소비자가 직접 셀 수 없는 공백은 생산자의 신고를 그대로 믿는다. 과다 신고는 진짜 불일치를 경고로 묻고, 과소 신고는 거짓 error를 남긴다
- 위치는 증거이지 조인 키가 아니다. 같은 `(channel, method)` 사실이 여러 위치에 있어도 존재 여부는 키 집합으로 판단하고, 위치는 모두 증거로 보존한다
- 한 번의 조인에 넣는 모든 문서는 정확히 같은 `project` 문자열을 가져야 한다. 다른 프로젝트의 같은 채널 이름을 연결하지 않기 위해 불일치는 입력 오류로 거부한다
- 생산자는 `project`를 내보내기 전에 **POSIX realpath**(`realpath(3)`)로 정규화한다. 결과는 항상 symlink·`..`·중복 슬래시가 접힌 절대 경로다. 프로젝트 경로를 해결할 수 없거나 결과가 이 계약이 금지하는 제어 문자(NEL과 U+2028/U+2029 포함)를 포함하면 생산자는 문서를 내보내지 않고 실패한다 — 소비자에게 거부될 문서를 내보내지 않는다. 버전 1은 POSIX를 가정하며, Windows 정규화(드라이브 문자 대소문자, `\\?\` 접두사)는 Windows 지원 시 별도 합의한다. kartograph의 목표 기준은 JVM `Path.toRealPath()`다
- `project`는 생산자가 선언한 **조인 루트**다. 모든 사실의 `location.path`는 이 루트 기준 상대 경로이며, 모노레포에서 분석 루트와 조인 루트가 다르면 생산자가 위치를 조인 루트 기준으로 재기준화해 내보낸다. 생산 후에 문서의 `project`만 손으로 고쳐 쓰는 것은 조인 루트 선언이 아니다 — `location.path`가 다른 트리를 가리키게 되어 계약 위반이다. 선언 방법은 생산자 옵션이고 우선순위는 명시 옵션 > 자동 감지 > 분석 루트다. dartograph(0.5.0): `--project <shared-root>`는 스캔 범위를 위치 인자로 둔 채 `project`와 `location.path`를 공유 루트 기준으로 재기준화하고, 공유 루트는 realpath 정규화 후 package root를 포함하거나 동일해야 하며(위반은 사용 오류), pub workspace 자동 감지는 스캔 루트 pubspec의 `resolution: workspace` 선언 시 `workspace:` 키를 가진 가장 가까운 조상 pubspec 디렉터리(Melos의 워크스페이스 루트 정의와 동일)를 realpath로 채택한다. 자동 감지 실패(조상 루트 부재·pubspec 파싱 불가)는 분석 루트로 폴백하되 `pub-workspace-root-not-found`·`pub-workspace-pubspec-unparsed` limitation을 실어 조인 기준 어긋남을 조용히 넘기지 않는다 — 둘은 호출 측 한계라 isthmus는 심각도를 바꾸지 않고 그대로 전달한다. cartograph의 `--project`는 분석 루트 자체이므로 realpath 정규화 규칙만으로 이 정의를 만족한다. 조인 가능 여부는 소비자 설치본으로 왕복 실측했다(dartograph#38·#52: 모노레포 2패키지의 `project` 문자열 일치와 isthmus check 조인 성공, 옵션 없는 구행동 문서의 거부까지 양방향)
- 소비자는 정확한 문자열 일치를 유지하며 경로를 스스로 해결하지 않는다(isthmus는 JSON 파일만 읽는다). 소비자는 정규화 이행 여부를 검증할 수 없다 — 검증 가능한 것은 문서 간 `project` 문자열 일치뿐이고, 정규화 위반은 오직 조인 입력 오류로만 관측된다. realpath가 수렴시키는 것은 symlink·`..`·슬래시 축뿐이다. Unicode NFC/NFD 표기 차이, 대소문자 무시 파일시스템의 표기 차이, 마운트 별칭은 같은 디렉터리에 다른 문자열로 남고 불일치로 거부된다(안전하지만 디버깅이 필요하다). 근거: 같은 정규화가 없으면 macOS의 `/tmp`↔`/private/tmp`처럼 같은 디렉터리가 도구마다 다른 문자열이 된다(isthmus에서 재현). cartograph는 Foundation의 `resolvingSymlinksInPath().standardizedFileURL.path`가 `/private/tmp`을 `/tmp`으로 출력함을 실측하고 주입된 POSIX realpath를 채택했고(cartograph#73, 0.10.1 — 실측 입출력 쌍은 그 PR 본문 참조), dartograph의 `Directory.resolveSymbolicLinks()`는 POSIX에서 같은 기준을 만족한다
- 조인 입력 구성 요건은 도메인별로 적용한다. bridge 도메인 문서는 명시 규칙으로
  판정한다: `target`이 `flutter`·`react-native`·`capacitor`이거나, `target`이
  `null`이고 `platform`이 dart·js·swift·kotlin인 문서다. `persistence` target
  문서는 플랫폼이 kotlin·swift·dart여도 bridge 문서가 아니다 — 이 플랫폼들은 여러
  도메인의 생산자라 platform만으로 역할을 정하면 다른 도메인 문서가 bridge 근거로
  샌다. bridge 도메인 문서가 있으면 그중 호출 측 플랫폼(dart·js) 문서와 수신 측
  플랫폼(swift·kotlin) 문서가 각각 최소 하나 있어야 한다. 사실은 target별로만 조인되므로
  이 요건은 사실이 있는 bridge target마다 적용한다 — flutter 호출 측과 react-native 수신
  측만 있는 입력은 플랫폼 기준으로는 양쪽이 있어도 어느 target도 양쪽을 갖지 못한다.
  한쪽만 있는 입력은 한쪽
  관찰을 경계 불일치로 오독할 수 있으므로 소비자는 입력 오류로 거부한다. 사실이
  없는 문서도 해당 플랫폼이 분석됐다는 근거로 인정한다. 사실 0건 문서는 `target: null`이라
  어느 target을 스캔했는지 실을 수 없으므로 모든 target의 근거로 센다. 어느 target을
  스캔했는지 밝히는 선택 필드(예: `scannedTargets`)는 생산자 합의 전 초안이며 이 버전은
  받지 않는다. `mixed-targets` 문서가 있으면 조인 전체가 보류되므로 target 단위 검사를 하지 않는다. 그래서 관계 사용을 하나도
  찾지 못한 kotlin·swift·dart persistence 생산 결과(사실 0건, `target: null`)도
  bridge 문서로 세지며, persistence 입력에 이런 문서만 bridge 쪽으로 남아 요건을
  못 채우면 isthmus는 그 원인(null target)을 오류 문구에 밝힌다. persistence 도메인의
  구성 요건은 위 persistence 절을 따른다. target `http` 문서는 platform이 kotlin·swift·dart·js여도
  bridge·persistence 어느 쪽 요건도 채우지 않으며, http 도메인의 구성 요건은
  [HTTP 경계](#개발-중-http-경계-v1-확장) 절을 따른다
- 같은 판정이 조인 밖에서 bridge 역할을 묻는 곳에도 그대로 적용된다(isthmus 구현
  기준): `retentions`의 수신 측 문서 요건(같은 플랫폼의 persistence 문서는 근거가
  아니라 종료 코드 2), 수신 측 공백 한계의 완화 근거, `impact --runtime`의 정적 후보
  플랫폼, preflight context의 bridge 문서(persistence 문서는 원인 문구로 거부),
  `diff`의 스냅샷 구성. `diff`는 아직 persistence 비교를 지원하지 않으므로
  `persistence` target 문서나 sql 문서가 한 스냅샷에라도 있으면 일반 구성 문구가 아닌
  원인 문구로 거부한다. http 문서(target `http`, 또는 사실 0건이라도 platform `openapi`)도
  `graph`·`diff`(bridge 모드)·`impact`·`retentions`·preflight context가 같은 방식으로 거부한다. http 비교는
  `diff --http`가 따로 한다([HTTP-DIFF](HTTP-DIFF.md))

생산자는 채널 생성자와 핸들러 등록 사이의 변수 참조를 따라 채널 이름을 `channel-register`에 옮긴다. `FlutterMethodChannel` 객체를 만들기만 하고 핸들러를 달지 않은 코드는 등록 사실이 아니다.

### `target` 호환 규칙

- 사실이 없을 때만 문서의 `target`은 `null`이다. 예외는 http 하나다. `roles`를 선언한 target
  `http` 문서는 사실이 0건이어도 `http`를 유지한다([문서 필드와 사실 0건 문서](#문서-필드와-사실-0건-문서))
- 사실이 하나 이상이고 한 브리지 메커니즘만 담으면 그 값을 쓴다
- 버전 1에는 사실별 `target`이 없다. 한 Swift 프로젝트에 Flutter와 React Native 사실이
  함께 있으면 생산자는 결정적인 대표값을 쓰고 정확히 `mixed-targets:`로 시작하는
  limitation을 반드시 추가한다
- 소비자는 `mixed-targets` 문서에서 사실별 메커니즘을 복원할 수 없으므로 조인을 보류한다. 생산자는 위의 정확한 표기를 써야 하며, 소비자는 대소문자·앞 공백·콜론 누락처럼 명백한 변형도 fail-closed로 보류한다. 단, `non-mixed-targets`나 `mixed-targets-like`처럼 낱말 내부에 포함된 표기는 다른 의미의 산문이므로 보류 근거로 삼지 않고 단어 경계와 대소문자 무시(`(?<![\w-])mixed-targets(?![\w-])/i`)로 판정한다. CLI 명령은 빈 정상 결과를 내지 않고 도구 실패(종료 코드 2)를 반환한다. 안전한 혼합 프로젝트 지원은 문서를 target별로 나누거나 다음 형식 버전에 사실별 target을 추가한 뒤 제공한다

소비자는 `platform`과 fact 역할도 함께 검증한다. Dart/JS는 호출 측 종류만,
Swift/Kotlin은 수신 측 종류만 생산할 수 있다. target `http`는 예외로, 역할을 kind로 정하고
(kind, platform) 조합표만 허용한다.

### 입력 자원 상한

- 한 명령은 최대 256개 교환 문서를 받는다
- 한 문서는 최대 100,000개 fact를 담는다
- CLI는 파일 하나당 UTF-16 문자열 길이 16Mi, 전체 64Mi를 넘으면 파싱 전에 거부한다
- CLI(MCP serve 포함)는 입력 경로로 일반 파일만 읽는다. FIFO·장치·디렉터리는 열지 않고 읽기 실패로 거부한다. UTF-8은 UTF-16 1단위에 최대 3바이트이므로, 바이트가 그 입력 길이 상한의 3배를 넘는 파일은 읽지 않고 같은 크기 상한으로 거부하고, 읽는 중 커지는 파일은 그 바이트+1에서 읽기를 멈춘다
- 경계 그래프의 Cartesian 간선은 최대 100,000개다

## 되돌려 주는 형식: 외부 보존 근거

isthmus `retentions --for <tool>` 의 출력. 자매 도구의 `--external-retentions <path>` 가 읽는다.

```jsonc
{
  "format": "external-retentions",
  "version": 0,
  "producedBy": { "name": "isthmus", "version": "x.y.z" },
  "generatedAt": "…",
  "retentions": [
    {
      "symbol": { "usr": "s:…", "qualifiedName": "CameraPlugin.takePhoto" },
      "reason": "bridge",
      "evidence": {
        "channel": "com.example/camera",
        "method": "takePhoto",
        "caller": { "platform": "dart", "path": "lib/camera.dart", "line": 42 },
        "callers": [
          { "platform": "dart", "path": "lib/camera.dart", "line": 42 },
          { "platform": "dart", "path": "lib/widget.dart", "line": 7 }
        ],
        "callersOmitted": 3
      }
    }
  ]
}
```

cartograph는 `RetentionReason.externalBridge`, kartograph는 `EXTERNAL_BRIDGE`로 매핑하고,
`--explain`에서 채널·메서드·원본 Dart/JS 호출 근거를 보여 준다. `--for cartograph`는
Swift 플랫폼 문서, `--for kartograph`는 Kotlin 플랫폼 문서를 최소 하나 요구한다.
이 확장은 개발 브랜치에 있으며 새 소비 도구와 함께 검증·발행해야 한다.

- `caller` 은 대표 호출 위치다. 결정적 순서(플랫폼·경로·줄·열)의 첫 호출이며
  v0 초안부터 있던 필드라 옛 소비자가 계속 읽는다.
- 선택 `callers` 는 이 근거의 **전체** 호출 위치(대표 포함)를 같은 결정적 순서로
  실는다. 호출이 둘 이상일 때만 두어, 호출이 하나인 근거는 기존 문서와 바이트가
  같다. 근거당 상한은 100개이며, 문서에 실제로 실은 호출 위치 총상한은 1,000,000개다. `callersOmitted` 계수는 저장 위치 수가 아니다.
- 상한을 넘은 호출은 조용히 버리지 않고 선택 `callersOmitted` (비음수 정수,
  0이면 생략)로 밝힌다. `omittedObjectiveCHandlers` 와 같은 계수 공개 원칙이다.
- 소비 도구는 모르는 필드를 무시한다(Swift `JSONDecoder` 의 기본 동작). 그래서
  이 확장은 생산자(isthmus)를 먼저 배포해도 안전하고, 소비 도구가 `callers` 를
  문장으로 치는 것은 별도 구현 사항이다.
- v2 경계의 보존 근거에는 메서드가 없다. literal로 확정된 `message-handle`·
  `stream-handle`·`event-emit`의 대상 플랫폼 심볼을 `evidence.channel`과 호출자/구독자만으로
  싣고 `method`를 생략한다. dynamic prefix 후보는 보존하지 않는다.

cartograph 보존에는 Swift 선언과 실제 Clang USR을 가진 Objective-C 구현을 포함한다.
Clang 구현 파일을 그래프에 포함하는 cartograph 빌드가 선행해야 한다. ObjC 이름으로
Swift USR이나 셀렉터 기반 추측 간선을 만들지 않는다. `omittedObjectiveCHandlers`는
옛 생산 문서의 한계를 읽기 위한 필드로 남지만, 새 isthmus는 식별자 없는 ObjC 매치가
있으면 종료 코드 2로 실패한다.

kartograph 보존은 `symbol.usr`에 생산자가 실제 JVM 그래프에서 얻은 정점 식별자를
요구한다. `qualifiedName` 폴백은 하지 않는다. 소비자는 이 식별자가 현재 그래프에
정확히 존재해야 적용하며, 하나라도 없으면 오래되거나 다른 빌드의 부분 근거로 보아
문서 전체를 거부한다. 외부에서 호출되는 멤버의 소유 타입과 바깥 소유 타입도 MEMBER 관계로 보존하며,
형제 멤버 전체를 보존하지 않는다. module/component 이름 매치만으로는 아직 보존 근거를
생성하지 않는다.

이 문서는 대상 범위 안에서 부분적으로 만들지 않는다. 소비 도구가 읽을 수 있는 수신 측 문서가 입력에 없거나, 호출자가 있는데도 `symbol`이 없어 근거로 바꿀 수 없는 매치 핸들러가 있으면 isthmus는 일부만 담은 목록 대신 도구 실패(종료 코드 2)로 끝낸다. 근거가 빠진 목록은 소비자에게 살아 있는 핸들러를 미사용으로 보이게 하기 때문이다. 문서에 실제로 실은 호출 위치 총상한(1,000,000개)을 초과한 경우에도 부분 근거를 내지 않고 입력을 좁히도록 안내하며 종료 코드 2로 실패한다.

### 선택적 문서 수준 출처: provenance v1 (미발행)

외부 문서의 `version: 0`과 `retentions` 선택 규칙은 유지한다. 새 생산자는 보존 항목이
0개여도 `provenance: { version: 1, sources: [...], limitations: [...] }`를 붙인다.
이 문맥은 관찰 범위와 한계를 전달할 뿐 신선도·완전성·삭제 안전성을 판정하지 않는다.
옛 소비자는 선택 필드를 무시할 수 있으므로 **근거 보존 지원**과 **출처 보존 지원**을
구분한다. Cartograph의 현재 소스는 이 문맥을 보존하지만, Kartograph와 실제 배포본을
통한 조합 검증·동시 호환성 확인은 아직 발행 게이트로 남는다.

- `sources`의 각 항목은 파싱된 원본 문서의 `format: "bridge-facts"`, `version: 1 | 2`,
  `tool: { name, version }`, `platform`, `project`, `target`(문자열 또는 null),
  `generatedAt`과 선택 `sourceModifiedAt`이다. v2만 원래 `transport`
  (`basic-message-channel`, `event-channel`, `react-native-event`)를 함께 싣는다.
  사실·개별 호출 위치는 이 헤더에 복사하지 않는다.
- 원본 시각의 대소문자·소수 자리·offset과 project를 그대로 보존한다. 외부 문서의
  새 `generatedAt`은 변환 시각일 뿐 원본 캡처를 갱신하지 않는다. 출처 timestamp는
  유효한 달력 날짜, 시각 00:00:00–23:59:59와 Z/z 또는 최대 ±23:59 offset을 허용한다.
  leap second `:60`은 지원하지 않는다. 기존 bridge 입력 파서의 허용 범위는 별도다.
- CLI는 v1 입력 헤더 뒤에 v2 입력 헤더를 싣고, 각 그룹 안에서는 입력 순서를 유지한다.
  직접 API의 선택적 여섯 번째 인자는 원본 문서 배열이다. 이를 생략하면 `sources`도
  생략한다(미확인). 명시적 빈 배열과 구분하며, 헤더의 중복을 임의로 제거하지 않는다.
- `limitations`는 필수 배열이다. v1 조인 한계 뒤에 v2 조인 한계를 원래 순서로 복사하며
  중복·문구·Unicode 철자를 보존한다. 각 항목의 `platform`, `target`(문자열 또는 null),
  `tool`, `message`와 선택 `origin`, `channels`, `routeScope`, `transport`(v2 문서가 신고한 한계)도 유지한다.
  `routeScope`의 `templates`, `templatePrefixes`, `templateSuffixes`, `methods`는
  문자열 배열이며 `withheldElements`는 비음수 안전 정수다. 원본 문서가 없어도 이미
  조인에 남은 한계는 생략하지 않는다.
- 출력 전에 sources 최대 256개, limitations 최대 4096개, 컨테이너 깊이 최대 64,
  compact JSON 기준 UTF-8 최대 1,048,576바이트를 검증한다. pretty 공백과 마지막
  개행은 이 예산에 넣지 않는다. 안전 정수 범위는 ±9,007,199,254,740,991이며,
  비정수·음의 0·잘못된 surrogate와 알려진 필드의 잘못된 모양은 거부한다.
  위반 시 CLI는 stdout에 부분 문서를 쓰지 않고 종료 코드 2로 끝난다.
- 이 생산자는 알려진 provenance v1만 낸다. 소비자는 미지원 양의 버전을 같은 자원
  상한 아래 opaque 문맥으로 보존하고, 알려진 v1로 추측하지 않는다. 문맥이 없거나
  미지원이어도 관찰하지 않은 상태를 검증된 부재로 해석하지 않는다.

## 자매 도구가 해야 할 일 (선행 작업)

| 도구 | 명령 | 낼 것 | 읽을 것 |
|---|---|---|---|
| cartograph | `bridges --format json` | Swift 의 `FlutterMethodChannel(name:)`, `setMethodCallHandler`, `case "…"`, `RCT_EXPORT_*`, `@objc(…)` | `--external-retentions` |
| dartograph | `bridges --format json` | `MethodChannel(…)`, `invokeMethod(…)`, Pigeon 산출물 | (없음 — Dart 쪽이 부르는 쪽) |
| kartograph | `bridges --format json` | `MethodChannel(…)`, `setMethodCallHandler`, `when (call.method)`, `@ReactModule`, `@ReactMethod` | `--external-retentions` |
| isthmus 내장 | `extract-js` | `NativeModules.*`, `TurboModuleRegistry.get*`, `requireNativeModule`, `requireNativeComponent` 계열, 바인딩 해석된 멤버 호출 | — |
| gartograph | `schema` | Go 소스의 SQL 리터럴 관계·컬럼 이름, `db`/`sql`/`gorm` struct 태그, 쿼리 빌더 호출 (`target: "persistence"`) | (없음 — 코드 쪽이 참조하는 쪽) |
| schemagraph | `facts --document catalog.json` | 카탈로그의 테이블·뷰·컬럼 선언 (`platform: "sql"`, `target: "persistence"`) | (없음 — 스키마 쪽이 선언하는 쪽) |
| rustograph | `schema` | Rust 코드의 관계·컬럼 참조 — sqlx 계열 리터럴·`table!` 매크로·`table_name` 어트리뷰트 (`platform: "rust"`, `target: "persistence"`) | (없음) |
| kartograph | `schema` | Kotlin/Java 소스의 관계·컬럼 참조 — Room 어노테이션·JDBC 호출·Exposed DSL·jOOQ·SQL 리터럴·`.sq`/`.sqm` (`platform: "kotlin"`, `target: "persistence"`) | (없음) |
| cartograph | `schema` | Swift 소스의 관계·컬럼 참조 — sqlite3 인자·GRDB `sql:`·`Table`·`databaseTableName`·SQLite.swift·Fluent·SQL 리터럴 (`platform: "swift"`, `target: "persistence"`) | (없음) |
| dartograph | `schema --format json` | Dart 소스의 관계·컬럼 참조 — sqflite SQL·테이블·컬럼 인자·sqlite3/postgres SQL·drift `Table`·custom 쿼리·`.drift`·floor `@Entity`/`@DatabaseView`/`@Query`·대문자 SQL 리터럴 (`platform: "dart"`, `target: "persistence"`) | (없음) |

**bridge facts 생산의 첫 구현은 cartograph다.** PR #11에서 SwiftSyntax 스캐너와 `bridges --format json`이 버전 1로 구현됐다.

cartograph의 버전 1 구현은 `symbol.usr`을 붙이기 위해 인덱스 스토어를 요구한다. 인덱스가 없으면 불완전한 문서를 내보내지 않고 도구 실패(종료 코드 2)로 끝난다. 이는 문서 형식의 limitation이 아니라 생산 명령의 선행 조건이다.

## Phase 0 결정

- **Swift `case` 귀속**: 감싸는 타입·함수의 `qualifiedName`과, 생산 구현이 가진 안정 식별자(`usr`)를 `symbol`에 넣는다. 사실의 `location`은 `case` 문자열 위치다. Phase 0 SwiftSyntax 실험은 USR을 만들 수 없어 그 수를 `missing-handler-usrs`로 보고한다
- **Pigeon · Turbo Modules codegen**: 버전 1에는 별도 `codegen-resolved` 종류나 플래그를 추가하지 않는다. 생성 코드의 리터럴도 같은 채널·메서드 사실이고 조인 규칙이 같기 때문이다. 버전 1은 생성 여부를 계약에 싣지 않으며, 필요해지면 조인 키를 바꾸지 않는 선택 필드로 추가한다. 소비자는 경로만 보고 사용자 작성 코드라고 가정하지 않는다
- **한 단계 상수 추적**: `const kChannel = '…'`와 Swift `static let`처럼 같은 파일의 문자열 상수 한 단계는 정적 사실로 낸다. 그 이상이거나 보간된 표현식은 원문과 `dynamic: true`로 보존한다
- **구문 해석 한계**: Dart의 해석하지 못한 `invokeMethod` receiver는 `unresolved-receiver-invocations:`, Swift의 named-function handler는 `opaque-handler-bodies:` limitation으로 센다. 로컬 선언이 import된 `FlutterMethodChannel`을 가리면 `shadowed-flutter-method-channel:`로 알리고 사실 생성을 보류한다
- **Swift 조건부 컴파일**: Flutter를 import한 파일에 `#if`가 있으면 활성 구성을 추측하지 않고 compiler-indexed 추출이 필요하다고 실패한다
- **버전 1 승격**: `expected/dart.json`과 `expected/swift.json`을 실제 추출기로 만들고, 채널 1개·메서드 1개 연결, 핸들러 없는 호출 1개, 호출 없는 핸들러 2개를 `expected/join.json`으로 대조해 충족했다

<a id="개발-중-http-경계-v1-확장"></a>
<a id="개발-중-http-경계-합의-초안"></a>

## HTTP 경계 (v1 확장)

> **발행된 계약 — isthmus-cli 0.10.0(2026-09-30).** 아래 구현 상태 표의 "구현" 항목은
> `check`(`--pairs` 포함)·`query`·`trace`·`diff --http`·surface에서 각 명령의 범위에 맞게 소비한다.
> "초안"인 매니페스트 필드는 앞으로의 확장이며 입력 오류로 거부한다. 프레임워크별 의미는
> 공식 소스·실행 오라클과 공유 적합성 벡터로 고정한다. 기존 앵커는 호환용으로 유지한다.

REST over HTTP 경계다. 서버 라우트 선언, 클라이언트 호출, 스펙 operation을
(HTTP method, 정규 경로 템플릿)으로 잇는다. host는 조인 키가 아니다. GraphQL·gRPC는 키의
의미가 달라 이 target에 넣지 않는다. 결과는 route 단위이며, 요청·응답 본문 필드, query
파라미터, 헤더의 호환성은 판정하지 않는다.

<a id="구현-상태-isthmus-phase-1"></a>

### 구현 상태 (isthmus 0.10.0)

| 항목 | 상태 | 초안 항목을 쓰면 |
|---|---|---|
| target `http`, platform `openapi`, kind 세 종류, `roles`, 사실 0건 http 문서, `dispatch: "specificity"`, `sourceSets`, `service`(문서·사실) | 구현 | — |
| route 사실 필드: `method`(ANY·`methodDynamic`), `pathAnchor`, `authority`, `baseRef`, `service`, `trailingSlash`, `caseInsensitive`, `narrowed`, `paramConstraints`, `configDefault`, `catchAllPrefix`, `queryTailStripped`, `channelPrefix`, `maskedSegments`, `operationId`, `testSource` | 구현 | — |
| 정규 경로 템플릿 문법, 세그먼트 매칭·구체성·경로 제약·HEAD/OPTIONS·앵커 네 조합·suffix 후보 | 구현 | — |
| 매니페스트 없는 귀속 게이트(service 일치·단일 서비스 규칙), 소비자 계수 세 가지 | 구현 | — |
| check 진단, 진단 신원 `scope`, `--pairs` http 매치, `query route:` | 구현 | — |
| `dispatch: "registration-order"`, `order`, `route-decl-shadowed`·`route-decl-path-shadowed`([디스패치 모델](#디스패치-모델)) — check·query·trace·`diff --http` | 구현(Phase 6 소비자) | — |
| http `limitationScopes`(`templates`·`templatePrefixes`·`templateSuffixes`·`methods`, [http limitation 스코프](#http-limitation-스코프)) — check·query·trace·`diff --http` | 구현(Phase 4) | — |
| dynamic 선언의 `dynamicScope`([dynamic 선언의 스코프](#dynamic-선언의-스코프-dynamicscope)) — check·query·trace·`diff --http`·surface | 구현(Phase 8) | 이전 isthmus는 정의되지 않은 필드로 버려 scope 전체의 공백으로 읽는다(넓은 쪽이라 거짓 error 없음) |
| `isthmus-workspace` 매니페스트(link·`match`·`contract.authoritative`·`declared-base`) | `diff --http`: 맨 매니페스트를 trace와 같은 member·link 파서로 받고 `contract.authoritative`를 contract 측 깨짐의 error 전제로 쓴다. trace: member·link·`match`(`hosts`·`services`·`baseRefs[].ref`)·`contract`·`catalog.graphSha` 구현([workspace trace context](TRACE.md#입력-workspace-저장소가-나뉜-서버클라이언트)). `match.interfaces`·`baseRefs[].pathPrefix`(`declared-base`)와 check·query의 매니페스트는 초안 | check·query는 매니페스트 파일을, trace는 구현하지 않은 match 필드를 입력 오류로 거부. `route-call-without-contract`는 항상 `-unverified` |
| platform `python`(target `null`·`persistence`·`http`) | 구현(Phase 6 소비자) | — |
| platform `go`·`rust`의 http(`route-decl`, [go·rust http](#gorust의-http-v1-확장)) | 구현(Phase 7 소비자) | — |
| python·go·rust `route-call`(결합 방식은 [HTTP-WRAPPERS](HTTP-WRAPPERS.md#go-rust-python-클라이언트)) | 구현(Phase 8 소비자) | 이전 isthmus는 입력 오류 |
| swift `route-decl`, sql의 http 사실 | 초안 | 입력 오류 |
| `trace`(단일 project와 workspace, [TRACE](TRACE.md)) — 같은 조인·귀속 규칙, 한쪽 측만 있어도 조인하고 빠진 측은 gap | 구현(Phase 3 소비자) | — |
| `diff --http`(surface·workspace·base..head CI, [HTTP-DIFF](HTTP-DIFF.md)) — 같은 조인·귀속 규칙으로 같은 호출 집합을 base·head 선언 측에 교차 평가 | 구현(Phase 3 소비자) | — |
| 조직 경계: `isthmus-http-surface` v1(`surface export`, surface member로 trace·`diff --http`에 가져오기, [HTTP-SURFACE](HTTP-SURFACE.md))와 workspace `libraries`(공유 SDK, trace의 consumer 연속) | 구현(Phase 7a 소비자) | — |
| graph route 간선, impact의 http blocker, preflight | 초안 | 각 명령이 http 문서를 원인 문구로 거부(bridge `diff`도 `--http` 없이는 거부) |
| `docs/limitation-prefixes.json` 추출 | 초안 | 닫힌 목록은 이 절과 `src/report/route-issues.ts`가 정본 |

### target과 kind

| kind | 역할 | 내는 플랫폼 | 뜻 |
|---|---|---|---|
| `route-decl` | 서버(선언 측) | `kotlin`(JVM, Java 포함), `js`, `python`, `go`, `rust` | 서버가 라우트를 선언하고 핸들러에 묶었다 |
| `route-call` | 클라이언트(호출 측) | `kotlin`, `swift`, `dart`, `js`, `python`, `go`, `rust` | 클라이언트 코드가 HTTP 요청을 만든다 |
| `route-contract` | 계약(선언 측) | `openapi` | 스펙 문서의 operation |

- 역할은 platform이 아니라 **kind**로 정한다. kotlin·js 문서는 서버와 클라이언트를 겸할 수
  있다. 그래서 "Dart/JS는 호출 측 종류만, Swift/Kotlin은 수신 측 종류만" 검증은 이 target에
  적용하지 않고, 위 표의 (kind, platform) 조합만 허용한다.
- swift의 `route-decl`(Vapor 등), sql의 http 사실은 생산자가 생길 때 합의한다. 그 전까지는 입력 오류다.
- bridge kind(`method-invoke`/`method-handle` 등)를 route에 재사용하지 않는다. 재사용하면 bridge
  조인·retentions·preflight 경계로 사실이 새어 들어간다.
- 새 platform `openapi`는 target이 `null` 또는 `http`이고 `route-contract`만 낸다. `symbol`에는
  `usr` 없이 `qualifiedName` = operationId를 정보용으로 싣는다. `location`은 스펙 파일 기준의
  줄과 UTF-8 바이트 열이다. `python`·`go`·`rust`는 target이 `null`·`persistence`·`http`이고 http에서는 `route-decl`과
  `route-call`을 낸다([`platform: "python"`](#platform-python-v1-확장), [go·rust http](#gorust의-http-v1-확장)).
- 옛 소비자는 모르는 target·platform 문서를 거부하므로, 배포 순서와 무관하게 조용한 오독이 없다.

### 문서 필드와 사실 0건 문서

- `roles`는 `["server"]`·`["client"]`·`["server", "client"]` 중 하나이며(순서가 다른 표기도 거부)
  target `http` 문서에 필수이고 다른 target 문서에는 올 수 없다. `route-decl`은 roles에 server가,
  `route-call`은 client가 있는 문서에만 둘 수 있다. openapi 문서의 roles는 정확히 `["server"]`다
  (계약은 선언 측이다). 사실 0건 스펙 문서는 `roles: ["server"]`로 target `http`를 유지하고
  contract 문서로 센다. roles 없는 사실 0건 openapi 문서는 target `null`이며 어느 도메인도 만들지 않는다.
- 기존 "사실이 없을 때만 `target`은 `null`" 규칙에 **http 한정 예외**를 둔다. roles가 비어
  있지 않은 문서는 사실이 0건이어도 target `http`를 유지하고, roles가 없는 0건 문서는 기존대로
  `null`이다. 이 예외는 (1) 호출이 0건인 클라이언트를 "스캔 안 함"과 구분하고, (2) 0건
  kotlin·swift 라우트 문서가 `null`이 되어 bridge 수신 요건을 채우는 누수를 막으며, (3) 사실
  0건 bridge 문서를 분석 근거로 인정하는 기존 규칙을 그대로 둔다.
- `dispatch: "specificity" | "registration-order"`는 `route-decl`을 담은 문서에 필수다(아래
  [디스패치 모델](#디스패치-모델)). roles에 server가 있는 비 openapi 문서만 가질 수 있다.
- 선택 필드: `service`(서비스 신원 문자열), `sourceSets: {"tests": "excluded" | "included"}`
  (테스트 소스를 스캔했는지 선언). `sourceSets`에는 `tests` 키만 올 수 있다.
- `service`는 문서와 route 사실 양쪽에 둘 수 있다. 사실의 **유효 service**는 사실 값이 있으면 그
  값, 없으면 문서 값이다. 둘 다 있는데 다르면 입력 오류(종료 코드 2)다. 여러 서비스를 부르는
  클라이언트 문서는 문서 값을 생략하고 사실마다 싣는다. 귀속 게이트와 진단 신원 `scope`는 유효
  service만 쓴다. 해석이 갈려 귀속과 baseline이 달라지지 않게 하기 위해서다.
- 매니페스트가 없을 때 선언 측 문서·사실은 **모두** service를 선언하거나 **모두** 선언하지 않아야
  한다(사실 0건 선언 측 문서는 문서 값으로 판단). 일부만 선언하면 이름 없는 선언을 어느 scope에
  둘지 정할 수 없으므로 입력 오류(종료 코드 2)다.
- bridge 도메인 판정은 명시 규칙으로 바꾼다. target이 `flutter`·`react-native`·`capacitor`
  이거나, target이 `null`이고 platform이 dart·js·swift·kotlin인 문서만 bridge 도메인 문서다.
  target `http`·`persistence` 문서는 bridge 어느 쪽 요건도 채우지 않는다.
- 입력 구성: target `http` 문서가 있으면 link마다(매니페스트가 없으면 조인 전체) 선언 측
  문서(`route-decl`·`route-contract` 사실이 있거나 roles에 server가 있는 문서)와 호출 측
  문서(roles에 client가 있는 문서)가 각각 하나 이상 필요하다. 한쪽만 있으면 입력 오류(종료
  코드 2)다. 예외는 decl과 contract만 비교하는 드리프트 모드와 diff surface 모드다. 드리프트
  모드는 route-decl을 스캔한 서버 문서와 openapi 문서가 모두 있어야 하며, 호출 측이 없으므로
  `*-without-call` 진단을 내지 않는다. diff surface 모드(`diff --http`)는 호출 측 없이도 받고, 빠진 호출 측을
  `clients-unscanned`로 밝힌다([HTTP-DIFF](HTTP-DIFF.md)). 선언 측을 contract 문서만으로
  채운 link는 받지만, decl 기반 진단은 평가하지 않는다(아래 error 전제 (f)).
- target `http` 문서에 `mixed-targets` 한계가 있으면 다른 문서와 같이 조인 전체를 보류한다.

### route 사실 필드

```jsonc
{
  "kind": "route-call",
  "method": "GET",                        // 아래 method 집합
  "channel": "/api/v1/items/{}",          // 정규 경로 템플릿. dynamic이면 원문(길이 상한)
  "dynamic": false,
  "pathAnchor": "root",                   // 필수: root | base
  "authority": "api.example.com",         // 선택: 리터럴 host
  "baseRef": "<base 식의 생산자 id>",       // 선택, route-call 전용
  "service": "example-mobile",            // 선택
  "location": { "path": "core/network/ItemsApi.kt", "line": 42, "column": 9 },
  "symbol": { "qualifiedName": "ItemsRepository.list", "usr": "<생산자 impact id>" }
}
```

- `channel`: dynamic이 아니면 정규 경로 템플릿(최대 2,048자)이다. route-call 템플릿에는 `{**}`가
  올 수 없다. dynamic이면 원문 식(최대 2,048자)이나 `null`이다.
- `method`는 `GET`·`HEAD`·`POST`·`PUT`·`PATCH`·`DELETE`·`OPTIONS`·`TRACE` 중 하나이거나 `ANY`다
  (대문자 그대로).
  `ANY`는 `route-decl` 전용이다(method 없는 `@RequestMapping`, `app.all`, Django 함수 뷰).
  `route-call`의 동사가 리터럴이 아니면 `method`를 생략하고 `methodDynamic: true`를 단다.
  선언된 래퍼나 라이브러리에 기본 동사가 있으면 그 값을 쓴다.
- `pathAnchor`(필수): `root`는 템플릿이 서버 경로 루트부터 확정됐다는 뜻이다. `base`는 정적으로
  알 수 없는 base 경로 뒤에 붙는다는 뜻이다.
- `authority`는 userinfo를 뗀 리터럴 host다. 소문자 `host[:port]`(IPv6는 `[...]`)만 받고 대문자·
  scheme·경로가 섞이면 입력 오류다. 기본 포트 정규화는 미결이다. `baseRef`는 base URL 식의 생산자
  id이고 `service`는 서비스 신원 문자열이다. 셋은 귀속 게이트의 입력이며 조인 키가 아니다. 이
  버전의 출력에는 `authority`·`baseRef`를 싣지 않는다.
- `route-decl` 전용: `trailingSlash: "strict" | "optional"`(생략은 unknown),
  `caseInsensitive: true`(증명한 경우만), `narrowed: true`(params·headers·consumes·produces·version
  조건으로 같은 키를 나눈 핸들러), `paramConstraints: [{segment, kind, pattern?}]`(kind는
  `int`·`uuid`·`slug`·`path`·`regex`), `order: {group, index}`(registration-order 문서에서만, 아래
  [디스패치 모델](#디스패치-모델)), `configDefault: true`(아래 base 접두사), `catchAllPrefix: true`(아래
  0세그먼트 catch-all 펼침).
- `paramConstraints`의 `segment`는 템플릿 세그먼트의 0부터 시작하는 인덱스이고 파라미터가 있는
  세그먼트(`{}`·부분 세그먼트·`{**}`)만 가리킨다. 세그먼트마다 하나이며 `pattern`은 `regex` 전용
  정보 필드다. 닫힌 종류는 가장 넓은 정의로도 어길 때만 후보에서 뺀다: `int`는 `[+-]?[0-9]+`,
  `uuid`는 하이픈 있는 8-4-4-4-12 또는 32자 hex(대소문자 무관), `slug`는 `[-A-Za-z0-9_]+`다.
  퍼센트 인코딩이 든 값은 평가하지 않는다. `path`는 제약으로 치지 않는다.
- `route-call` 전용: `queryTailStripped: true`(끝 보간이 query임을 증명하고 떼어 냄),
  `channelPrefix`(dynamic 호출에서 증명된 리터럴 접두사 템플릿. `{**}` 없는 정규 템플릿. 후보
  표시용이며 판정에 쓰지 않음), `maskedSegments`(마스킹한 세그먼트 수. 양의 정수이며 정적
  템플릿이면 `{}` 세그먼트 수를 넘지 않음), `methodDynamic: true`, `authority`, `baseRef`.
- dynamic `route-decl`·`route-contract` 전용: `dynamicScope: {templates?, templatePrefixes?, templateSuffixes?, methods?}`
  (그 선언이 받을 수 있는 요청의 증명된 상한, 아래 [dynamic 선언의 스코프](#dynamic-선언의-스코프-dynamicscope)).
- `route-contract`와 생성 클라이언트의 `route-call`은 증거로 `operationId`를 실을 수 있다.
  `--include-tests`로 낸 사실(`route-decl`·`route-call`)에는 `testSource: true`를 단다. 이 표식은
  `sourceSets.tests`가 `"included"`인 문서에만 올 수 있다. 존재 자체가 증거인 표식(`caseInsensitive`·
  `narrowed`·`configDefault`·`catchAllPrefix`·`queryTailStripped`·`testSource`·`methodDynamic`)은
  `true`만 허용한다. openapi `symbol`에 `usr`가 있으면 입력 오류다.
- `location`은 모든 route kind에 필수다. 바이트코드 원천이면 값과 usr는 바이트코드에서, 위치는
  소스의 어노테이션 토큰에서 얻는다. 위치를 찾지 못하면 사실을 내지 않고 측에 맞는 접두사로
  센다(decl은 `route-coverage:`, call은 `route-call-coverage:`).
- `symbol.usr`는 `route-decl`이면 핸들러 메서드, `route-call`이면 호출을 감싸는 선언의 생산자
  impact id다.
- 잘못 놓인 필드(call의 `trailingSlash`·`order`, decl의 `baseRef`·`queryTailStripped`, 다른
  target 문서의 route 필드)는 모르는 필드로 버리지 않고 문서를 거부한다. `mechanism`과 같은
  규칙이며, 추가 필드 제거는 정의되지 않은 필드에만 적용된다. 예외는 `channelPrefix` 하나다.
  v2 메시지 계약이 같은 이름을 정의하고 배포된 v1 persistence 생산자가 이미 모르는 필드로 싣고
  있어, 다른 target 문서의 `channelPrefix`는 기존처럼 버린다. route 사실의 `mechanism`·`optional`·
  `sourceLanguage`·`handlerScope`·`dependencies`도 입력 오류다.

### 정규 경로 템플릿

정규화는 생산자 책임이다. isthmus는 문법만 검증하고, 위반한 문서는 다시 정규화하지 않고
입력 오류(종료 코드 2)로 거부한다.

```text
template    = "/" segment *( "/" segment )    ; 빈 세그먼트 허용(중복·끝 슬래시 보존)
segment     = "{**}" / *pchar-lit [ "{}" *pchar-lit ]   ; 부분 세그먼트의 `{}`는 세그먼트당 하나
pchar-lit   = unreserved / pct-encoded / sub-delims / ":" / "@"   ; RFC 3986 pchar
pct-encoded = "%" 대문자-HEXDIG 대문자-HEXDIG                       ; unreserved 문자는 인코딩하지 않음
```

- `/`로 시작하고 scheme·host·query·fragment를 뗀다. 중복 슬래시, 끝 슬래시, 대소문자는
  보존한다. persistence의 소문자 접기를 재사용하지 않는다. `/` 하나는 루트 템플릿이다.
- percent-encoding은 대문자 hex로 쓰고 unreserved 문자는 디코드한다. 리터럴 중괄호는
  `%7B`·`%7D`다.
- 세그먼트 전체가 파라미터면 `{}`로 쓰고, 이름·정규식·변환기는 `paramConstraints`와 증거로만
  남긴다. 세그먼트 일부만 파라미터면 리터럴 골격을 남긴다(`/files/{}.json`). 한 세그먼트에
  파라미터가 둘 이상이면(`/v{}.n{}`) 골격을 만들지 않는다. decl은 그 템플릿을 dynamic과
  `route-coverage:`로, call은 dynamic으로 낸다.
- `{**}`는 **마지막 세그먼트 전체**에만 올 수 있는 끝 catch-all이며, **세그먼트 1개 이상**과
  맞는다.
- **0세그먼트 catch-all**: catch-all 앞 경로 자체(`/files`)도 받는 프레임워크가 있다(Spring
  `{*path}`, Next `[[...slug]]` 등). `{**}`만 내면 `/files` 호출이 거짓
  `route-call-without-decl`이 되므로, 생산자는 `/files/{**}`와 함께 catch-all을 뗀 접두사
  decl(`/files`)을 하나 더 펼쳐 낸다. 루트 catch-all(`/{*path}`)의 접두사 decl은 `/`다. 어느
  프레임워크·버전·패턴이 0세그먼트나 빈 끝 세그먼트를 받는지는 착수할 때 공식 소스로 확인해
  http-template 벡터에 provenance와 함께 고정한다. Spring Framework 6.x PathPattern의 끝 `**`·`{*x}`는
  확인했다(`spring/*` 벡터). 그 밖(Express 4 `*` 등)은 추정이다.
- **빈 값 변형**: 프레임워크가 빈 값을 받는 자리(Spring 끝 `*`, Spring 부분 세그먼트의 변수·`*`)는 소비자 규칙과
  다르다 — decl `{}`는 빈 세그먼트와, 부분 세그먼트 `p{}s`는 가운데가 빈 값과 맞지 않는다. 생산자는 그 자리를 빈
  값으로 채운 변형 decl(`/files/*` → `/files/{}`와 `/files/`, `/files/{name}.json` → `/files/{}.json`과
  `/files/.json`)을 같은 method·symbol·location으로 함께 낸다. 변형 수는 optional 세그먼트와 같은 16개 상한을
  따른다. 세그먼트 전체 변수(`{id}`)와 중간 `*`처럼 빈 값을 받지 않는 자리는 펼치지 않는다.
- 펼친 접두사 decl에는 `catchAllPrefix: true`를 단다. 목록 엔드포인트 `/files`와
  `/files/{*path}`가 함께 있는 흔한 구성에서 명시적 decl과 구분하기 위해서다.
  - `method`·`symbol`·`location`은 원본 catch-all decl과 같다. 같은 문서에 원본 decl(같은
    method와 `symbol.usr`·유효 service, 템플릿은 접두사가 `/`이면 `/{**}`, 아니면 접두사 + `/{**}`)이
    없으면 입력 오류다. 단, `trailingSlash: "strict"`이고 접두사가 `/` 이외의 끝 슬래시 경로면
    마지막 슬래시 하나를 떼고 `/{**}`를 붙인 템플릿도 원본으로 인정한다. 기존의 빈
    세그먼트를 포함한 원본(`/files//{**}`)도 계속 유효하다. 이는 Next.js의
    `trailingSlash: true` optional catch-all 접두사(`/files/` → `/files/{**}`)를 보존한다.
    접두사 decl은 접두사 경로 자체만 받고, 더 긴 호출은 함께 있는 원본이 받는다.
  - specificity 문서에서는 원본 `{**}` decl과 같은 순위로 본다. 그래서 같은 키의 명시적
    decl이 있으면 항상 명시적 decl이 match다. 매칭 품질은 `catch-all`이다.
  - registration-order 문서에서는 원본 decl의 `order`를 그대로 물려받는다. 원본을 찾는 키에 `order`가 들어가므로
    다르거나 한쪽에만 있으면 입력 오류다.
  - `route-decl-conflict` 대상에서 뺀다. 원본끼리의 중복은 원본 `{**}` decl에서 한 번만
    잡힌다.
- optional 세그먼트는 decl 여러 개로 펼친다. 16개를 넘으면 dynamic과
  `route-template-expansion-capped:`로 낸다. 프레임워크가 자동으로 붙이는 HEAD·OPTIONS는 decl로
  내지 않는다(아래 method 예외가 처리). 중간 `**` 패턴은 dynamic과 `route-coverage:`로 낸다
  (Spring 6.x PathPattern은 파싱을 거부한다 — `spring/middle-double-wildcard-rejected` 벡터. AntPathMatcher 구성은
  모델링하지 않는다).
- isthmus가 검증하는 것은 `/` 시작, pchar·`/`·`{}`·`{**}` 토큰만 있는지, `{**}`가 끝 세그먼트
  전체인지, 제어 문자가 없는지, `%XX`가 대문자 hex인지, unreserved 문자(`A-Z`·`a-z`·`0-9`·`-`·
  `.`·`_`·`~`)를 인코딩하지 않았는지, 길이가 2,048자 이하인지다. 거부 사유 코드(`not-rooted`·
  `too-long`·`invalid-character`·`malformed-percent`·`lowercase-percent-hex`·`encoded-unreserved`·
  `stray-brace`·`multiple-parameters`·`catch-all-partial`·`catch-all-not-last`)는 오류 문구와
  http-template 벡터가 같이 쓴다. 뒤의 둘을 받아 주면 `%2f`와 `%2F`처럼 다르게 정규화한
  생산자끼리 조용히 조인되지 않는다. `:id`처럼 합법 문자로 된 미변환 표기는 소비자가 구분할 수
  없으므로 생산자 적합성 벡터(http-template)가 책임진다. 프레임워크·클라이언트별 변환표(Spring
  `{id:정규식}`, Django `<int:pk>`, Express `:id(정규식)`, AntPathMatcher 조립 차이)도 이 문서가
  아니라 그 벡터에 둔다.

### base 접두사와 클라이언트 결합

- 서버 템플릿에는 정적으로 확정된 접두사를 모두 넣는다(기본 프로필의 리터럴 context-path,
  WebFlux base-path, 클래스×메서드 매핑, 라우터 mount·prefix, 스펙 servers path·basePath).
  확정하지 못한 접두사(기본값이 아닌 `spring.mvc.servlet.path`, 재정의된 플레이스홀더 등)는
  `pathAnchor: "base"`와 `unresolved-route-prefix:`로 낸다. 저장소 안 어느 프로필에서도
  재정의하지 않은 `${key:default}`의 기본값은 `configDefault: true` 증거와 함께 쓸 수 있다.
  환경 변수 재정의는 모델링하지 않는다.
- 클라이언트 base + path 결합은 라이브러리별 갈래를 생산자가 적용한다. RFC 3986 방식
  (Retrofit·Ktor·`URL(relativeTo:)`, Go `ResolveReference`, Rust `Url::join`, aiohttp `base_url`)은 base를 모르면 `/x`를 root,
  `x`를 base로 보고, base가 리터럴이면 RFC 3986 해석 결과(끝 `/` 없는 base의 마지막 세그먼트는 바뀐다)를 쓴다. Go `url.JoinPath`·
  resty `SetBaseURL`·httpx `base_url`은 앞 `/`와 무관하게 base 경로 뒤에 붙인다(각각 `path.Join` 정리, 문자열 연결, 점 세그먼트 제거). 슬래시 결합 방식
  (axios·chopper·Moya·openapi-fetch)은 base다. dio 단순 연결(`baseUrl + path` 문자열 연결 뒤
  `//`→`/`·점 세그먼트 제거, 슬래시를 넣지 않음)은 base가 리터럴이면 실제 결과를 쓰고, 미상이면
  `/`로 시작할 때만 base, 아니면 dynamic과 `ambiguous-base-join:`이다. retrofit.dart는 두 방식을
  겹친다: `@RestApi(baseUrl)`을 dio base에 RFC 3986으로 해석한 결과에 메서드 경로를 dio 단순
  연결로 붙인다(`…/rv1` + `@GET('/users/{id}')` → `/rv1/users/{}`). Spring
  `DefaultUriBuilderFactory`(RestClient·WebClient `baseUrl`, `@HttpExchange` 어댑터)는 슬래시 없는 문자열 연결 뒤 경로 전체의
  `//`를 `/`로 줄이되 점 세그먼트는 지우지 않고, Spring Boot `RestTemplateBuilder.rootUri`는 `/`로 시작하는 템플릿에만
  root를 붙인다. `@HttpExchange`의 타입·메서드 url은 경계 슬래시가 없을 때만 `/`를 넣어 잇는다. base 없는 API는 전체 URL의
  host 뒤 경로를 쓰고, host가 동적이면 base다. 세부 규칙은
  [HTTP-WRAPPERS](HTTP-WRAPPERS.md#base-결합)에 있다.
- 문자열 보간은 모든 생산자가 같은 규칙을 쓴다. 보간이 세그먼트 전체를 덮으면 `{}`다. 끝
  보간이 query임을 증명하면(값이 빈 문자열이거나 `?`로 시작) 떼어 내고 `queryTailStripped`를
  단다. 증명하지 못하면 dynamic과 `channelPrefix`다. 선언된 래퍼 호출은 `http-wrappers` v1
  선언의 `pathAnchor`를 따른다.

### 조인 규칙 (http)

- 세그먼트 단위로 맞춘다. 리터럴 세그먼트는 정확히 같아야 한다. decl의 `{}`는 비어 있지 않은
  단일 세그먼트와, `{**}`는 세그먼트 1개 이상과 맞는다. call의 `{}`(마스킹된 세그먼트 포함)가
  decl 리터럴에만 맞으면 `param-to-literal` 품질이다. "에만"은 호출 파라미터를 decl 리터럴·부분
  세그먼트에 기대지 않는 후보가 하나라도 있으면 그 후보들만 비교한다는 뜻이다. 그래서
  `/users/{}` 호출은 `/users/{}` decl이 있으면 `/users/me`에 붙지 않는다.
- 남은 것이 빈 끝 세그먼트 하나뿐인 경로(`/files/` ↔ `/files/{**}`)는 증명 불가 후보다. match는
  되지만(거짓 `route-call-without-decl` 방지) 구체성 비교·error 근거로 쓰지 않는다.
- `paramConstraints`의 닫힌 종류(`int`·`uuid`·`slug`)는 call 리터럴이 명백히 어길 때 후보에서
  뺀다. `regex`는 방언 차이와 ReDoS 위험 때문에 평가하지 않고 `param-to-literal-constrained`
  후보로 둔다. 호출 자리가 리터럴이든 `{}`든 부분 세그먼트든 같다. 이 후보는 구체성 비교에서 빼고 error 근거로 쓰지 않는다.
- method는 정확히 같아야 한다. 예외는 decl `ANY`(`any-method`), call HEAD ↔ decl
  GET(`head-as-get`), call OPTIONS ↔ 같은 경로의 decl(`options-any`)이다. `methodDynamic` call은
  경로만으로 잇되 error 근거가 되지 않는다. method가 맞는 후보를 **먼저** 거른 뒤 구체성을
  비교한다. 경로를 먼저 고르는 프레임워크(파일 라우터 등)에서는 거짓 match가 될 수 있지만 거짓
  error는 만들지 않는 쪽이다. 경로 후보가 있는데 method가 맞는 후보가 없을 때만 method 불일치다.
- 구체성 최상위가 한 템플릿이면 그 템플릿의 후보가 모두 match 대상이다(narrowed·경로 제약만
  다른 decl 포함). 단 catch-all 접두사 decl은 같은 템플릿의 명시적 decl이 이기면 대상이 아니다.
  최상위가 서로 다른 템플릿으로 동률이면 `ambiguous-route-call`이다. 증명 불가 후보(정규식 제약,
  호출 부분 세그먼트↔decl 리터럴, 빈 끝 세그먼트↔`{**}`)만 있으면 모두 match 대상이고 모호함으로
  보지 않는다.
- 부분 세그먼트 `p{}s`(p·s는 리터럴, 둘 중 하나는 비어도 됨):
  - decl의 `p{}s`는 call 리터럴 세그먼트가 p로 시작하고 s로 끝나며 그 사이가 비어 있지 않을
    때 맞는다. 품질은 `param-to-literal`이고 구체성 순위는 "부분 세그먼트"다.
  - call의 `p{}s`는 같은 골격의 decl과 정확 매칭이고, decl의 세그먼트 전체 `{}`와도 맞는다.
    decl 리터럴 세그먼트와는 증명할 수 없으므로 `param-to-literal` 후보로만 잇고 error 근거로
    쓰지 않는다.
- 끝 슬래시만 다르면 `route-trailing-slash-mismatch`(decl이 `trailingSlash: "optional"`이면
  match), 대소문자만 다르면 `route-case-mismatch`(decl이 `caseInsensitive`면 match)다. 이 둘은
  경로 후보가 전혀 없을 때만 보고하며 그때는 `route-call-without-decl`을 대신한다(contract
  쪽도 같아 `route-call-without-contract`를 대신한다). 슬래시·대소문자를 바꿔 닿는 후보가 증명
  불가(정규식 제약, 빈 끝 세그먼트↔`{**}` 등)여도 불일치 warning이다. 거르면 증명하지 못한 근거
  위에서 error가 된다. 그래서 접두사 decl 없이 `/files/{**}`만 있을 때 `/files` 호출은
  `route-trailing-slash-mismatch`다.
- suffix 후보에서도 `caseInsensitive` decl은 대소문자를 접어 맞추고, `trailingSlash: "optional"` decl은 끝 슬래시 하나의
  차이를 허용한다.
- pathAnchor 조합은 넷이다. decl 자리의 contract(서버 변수를 해석하지 못해 base인 contract
  포함)도 같은 규칙을 쓴다.
  - root call ↔ root decl: 정확 매칭이다.
  - base call ↔ root decl: 세그먼트 경계 suffix 후보다. call에 리터럴 세그먼트가 1개 이상
    있어야 한다.
  - root call ↔ base decl: decl 템플릿이 call 템플릿의 세그먼트 경계 suffix이면 후보다. decl에
    리터럴 세그먼트가 1개 이상 있어야 한다. root decl과 정확 매칭되는 call에는 이 후보를 붙이지
    않는다. 이 후보 위의 method 불일치는 error 근거가 아니며 `route-method-mismatch-unverified`다.
    후보를 찾지 못한 call이 error가 되는지는 아래 error 전제 (c)의 `unresolved-route-prefix:`
    스코프가 정한다.
  - base call ↔ base decl: 잇지 않는다. 두 앵커가 모두 미상이라 꼬리가 같아도 같은 경로라는
    근거가 없다. 이 call은 error 전제 (b)가 거짓이라 `-unverified`로만 남는다.
- 두 suffix 후보 모두 호출당 서로 다른 선언 64개까지다. 후보는 한 scope의 한 선언 측(decl들 또는 contract들)
  안에서만 모인다. suffix 후보에는 등록 순서를 쓰지 않는다 — 알 수 없는 base 때문에 후보들이 서로 다른 요청일 수
  있어 "먼저 등록한 것이 받는다"가 성립하지 않는다. 대신 registration-order decl 중 앞선 등록에 경로와 method가
  모두 가려진 decl(`route-decl-shadowed`)은 어떤 base에서도 요청을 받지 않으므로 후보에서 빼고 64개에도 세지 않는다.
  같은 템플릿의 명시적 decl이 이긴 catch-all 접두사 decl도 대상이 아니다. 그 밖의 후보에는
  dispatch와 무관하게 root↔root와 같은 구체성 선택을 적용한다: method가 맞는 후보 중 증명 가능한 후보, 그중 호출 파라미터를 decl 리터럴에 기대지 않은
  후보를 먼저 보고, 구체성 순위는 **호출 세그먼트에 맞춰** 왼쪽부터 비교한다. root 호출↔base 선언
  에서는 알 수 없는 base가 차지한 호출 앞자리를 어떤 세그먼트 순위보다 낮게 둔다. 최상위가 한
  템플릿일 때만 `suffix` match이고, 서로 다른 템플릿이 동률이면 ambiguous다(`/a/items/{}`와
  `/b/items/{}`는 base 호출 `/items/{}`에 대해 여전히 모호하다). root↔root와 같이, 평가하지 않은 정규식 제약
  decl이 이긴 decl보다 구체적이면 값에 따라 요청을 먼저 받을 수 있으므로 함께 대상에 넣고, 순위가 같고 템플릿이 다르면
  모호하다. 증명 불가 후보만 남으면 템플릿이
  하나일 때만 match다. 64개를 넘으면 모호함이다. 다른 scope나 decl과 contract의 후보는 함께 순위를
  매기지 않는다. 품질은 항상 `suffix`이고, suffix 후보 위의 method 불일치가 error 근거가 아니라는
  규칙은 그대로다. 한 조인의 suffix 비교는 (호출, 선언, 오프셋) 5,000,000번까지이며 넘으면 부분
  결과 대신 입력 오류다. 길이가 맞지 않아 비교하지 않은 (호출, 선언) 방문은 64번마다 한 번으로 세고, 비교할 선언이 하나도
  없는 base 호출의 조회도 한 번으로 센다. 64번에 못 미친 나머지는 예산과 함께 이어지므로, 뺀 서비스를 차례로 비교하는
  workspace link(`docs/HTTP-DIFF.md`의 `after-service-ambiguous`)에서도 서비스마다 0으로 돌아가지 않는다. root↔root 정확 매칭도 같은 방식으로 한 조인의 trie 노드 방문과 후보 평가를
  10,000,000 단위까지 센다. 호출의 `{}`는 모든 리터럴 자식으로 퍼지므로 `/{}/{}` 같은 동적 호출과 많은
  선언이 만나면 호출×선언만큼 일하기 때문이다. 넘으면 부분 결과 대신 입력 오류다. 모호 결과의 targets는
  후보마다 평가 단위를 쓰므로 조인 전체에서 이 예산이 상한이다.
  base decl·base contract의 `route-decl-without-call`·`route-contract-without-call`은 항상
  `-unverified`다. 잇지 않은 base call이 그 경로를 불렀을 수 있기 때문이다.
- root로 승격(`declared-base`)되는 것은 workspace link의 `match.baseRefs`에 `pathPrefix`가
  선언된 baseRef의 호출뿐이다.
- dynamic이거나 `channel`이 null인 사실은 조인하지 않고 소비자가 `unjoined-dynamic-routes`·
  `unjoined-dynamic-route-calls`로 센다. `channelPrefix`는 query에 `prefix-candidate`로만
  보인다(trace는 개수만 `dynamic-route-calls` gap으로 싣는다). dynamic 선언의 `dynamicScope`는 매칭 후보를 만들지 않고
  그 선언이 공백으로 작용하는 호출만 좁힌다([dynamic 선언의 스코프](#dynamic-선언의-스코프-dynamicscope)).
- 매칭 품질(`exact`·`suffix`·`declared-base`·`declared-wrapper`·`any-method`·`head-as-get`·
  `options-any`·`catch-all`·`param-to-literal`·`param-to-literal-constrained`·`prefix-candidate`)은
  `check --pairs`와 query에만 싣는다. info 심각도는 새로 만들지 않는다.

### 디스패치 모델

> **구현(Phase 6).** `registration-order`·`order`·가림 진단을 check·query·trace·`diff --http`에서 소비한다. 규칙은
> 거짓 error를 만들지 않는 쪽으로 정했다: 등록 순서는 **match 대상을 고르는 데만** 쓰고, error 판정(`missing`·
> 증명 가능한 method 불일치)은 순서와 무관하게 이전과 같다. 규칙 벡터는 [`http-dispatch`](#공유-적합성-벡터)다.

- `route-decl` 문서는 `dispatch`를 선언한다. `specificity`에서는 여러 decl이 맞을 때 구체성
  (리터럴 > 부분 세그먼트 > 제약 있는 `{}` > `{}` > `{**}`, 왼쪽 세그먼트부터 비교) 최상위가
  유일할 때만 match이고, 동률이면 `ambiguous-route-call`이다. `registration-order`는 먼저 등록한 decl이
  요청을 받는 프레임워크(Django `urlpatterns` 등)를 위한 선언이다.
- narrowed decl과 경로 제약만 다른 decl은 모두 match 대상이며 충돌로 보지 않는다.

**`order` 필드(생산자 의무·검증).** registration-order 문서의 `route-decl`은 `order: {group, index}`를 싣는다.

- `group`: 한 라우터 체인의 이름(pythograph는 `django:<ROOT_URLCONF>`). 제어 문자·앞뒤 공백 없는 비어 있지 않은
  문자열, 256자 이하. `index`: 그 체인 안의 등록 순번, 0 이상의 안전 정수. 두 키 외의 키는 입력 오류다.
- **한 index는 한 등록이다.** 한 등록(소스 위치 하나)에서 나온 사실(method별 사실, optional·대안을 펼친 템플릿,
  catch-all 접두사 decl)은 같은 index를 공유한다. 같은 (group, index)의 사실이 서로 다른 `location`(path·줄·열)이면
  입력 오류다 — 다른 등록이 index를 공유하면 소비자가 둘 다 같은 등록으로 읽어 순서를 잃는다. index는 연속일 필요가
  없다(조건부 등록처럼 사실을 내지 않은 등록이 번호를 차지해도 된다).
- **한 group은 한 서비스다.** 같은 group의 사실은 유효 service가 같아야 한다(다르면 입력 오류).
- `order`는 registration-order 문서의 `route-decl`에만 올 수 있다. specificity 문서의 decl, `route-call`·
  `route-contract`, 다른 target 문서의 사실에 실리면 입력 오류다. dynamic decl에도 실을 수 있다(판정에는 쓰지 않는다).
- 순서를 증명하지 못한 decl은 `order`를 생략하고, 생산자는 `route-dispatch-order-unknown:`(서버 측 공백 접두사)을
  낸다. `order` 없는 decl은 어느 decl과도 순서를 비교하지 않는다.
- `order`는 "먼저 맞는 등록이 그 요청을 끝까지 받는다"는 선언이다. 핸들러가 요청을 다음 등록으로 넘길 수 있는
  등록(Express `next()` 위임 등)에는 `order`를 싣지 않는다 — 실으면 소비자가 뒤 등록을 가려졌다고 판정한다.

**match(소비자).** 경로 후보 찾기·경로 제약·끝 슬래시·대소문자·앵커 규칙은 위 조인 규칙 그대로다.

1. method가 맞는 후보를 **먼저** 거른다(이전과 같다). 없으면 method 불일치이고 error 조건도 이전과 같다(모든 경로
   후보가 증명 가능하고 suffix가 아닐 때). 경로를 먼저 고르는 프레임워크(Django는 첫 경로 매치의 뷰가 method를 받지
   않으면 405)에서는 거짓 match가 될 수 있지만, method가 맞는 후보가 하나도 없으면 어느 쪽이 먼저든 405라서 거짓
   error는 없다.
2. 아래 가림 판정에서 경로와 method가 모두 가려진 decl(`route-decl-shadowed`)은 어떤 요청도 받지 못하므로 후보에서
   뺀다(가린 앞 decl이 이 호출에 증명 불가 후보라 순서 걷기가 뒤까지 닿는 경우에도 대상이 되지 않게). 남은 후보를
   **디스패치 단위**로 나눈다: 구체성 decl 전체가 한 단위, registration-order decl은 (문서, `group`)마다 한
   단위, `order` 없는 registration-order decl은 decl마다 한 단위. 순서는 **같은 문서의 같은 group 안에서만** 비교한다 —
   다른 문서의 같은 group 문자열(모노레포의 두 Django 앱이 모두 `config.urls`를 쓰는 경우 등)은 다른 체인이다.
3. 후보의 근거 강도를 본다: **반드시 닿음**(증명 가능하고, 호출 쪽 미정 값 `{}`·부분 세그먼트가 decl 리터럴·부분
   세그먼트에 기대지 않음) > **정규식 직접 후보**(평가하지 않은 정규식 제약만 증명하지 못했고, 호출 쪽 미정 값이 decl
   리터럴·부분 세그먼트에 기대지 않음) > **조건부**(증명 가능하지만 호출 파라미터 값이 특정 리터럴일 때만 닿음) > **증명 불가**
   (그 밖의 정규식 제약, 호출 부분 세그먼트↔decl 리터럴, 빈 끝 세그먼트↔`{**}`). 가장 강한 후보를 가진 단위만 남긴다 — 한
   단위 안에서 "호출 파라미터는 decl 파라미터가 있으면 리터럴에 붙지 않는다"와 같은 방향이다.
4. 남은 단위가 하나면 그 단위의 규칙으로 정한다. 구체성 단위는 위 구체성 규칙이다. registration-order 단위는 index
   오름차순으로 걸으며 **반드시 닿는 narrowed 아닌** 후보가 처음 나오는 index에서 멈춘다. 그 index의 후보(같은 등록)가
   match다. 그 앞 index의 증명 불가 후보(평가하지 않은 정규식 등)와 narrowed 후보(조건이 맞지 않는 요청은 다음
   등록으로 넘어감)는 요청을 먼저 받았을 수 있어 함께 match 대상에 넣는다. 앞의 증명 불가 후보가 있으면 품질은
   `param-to-literal-constrained`(정규식) 또는 `param-to-literal`로 낮춘다(증명된 결합이 아님). 앞 index의 조건부 후보는
   건너뛴다. 멈출 후보가 없으면 지나온 후보(narrowed·증명 불가) 전부, 그것도 없으면 모든 후보가 match 대상이며, 이때
   조건부 후보의 템플릿이 둘 이상이면 호출 값에 따라 받는 decl이 달라지므로 `ambiguous-route-call`이다.
5. 남은 단위가 둘 이상이면 순서를 비교할 근거가 없으므로 `ambiguous-route-call`이다(대상은 각 단위가 고른 decl의
   합집합). 모두 증명 불가 후보뿐이면 구체성 규칙처럼 모호함으로 보지 않고 전부 match 대상이다.
6. suffix 후보(앵커 한쪽이 base)에는 등록 순서를 쓰지 않는다([조인 규칙](#조인-규칙-http)): 가려진 decl을 뺀 뒤 구체성
   선택을 적용하고, suffix는 여전히 error 근거가 아니다.

이 규칙은 match 대상만 바꾸므로 `route-call-without-decl`·`route-method-mismatch`의 error 판정은 dispatch와 무관하다.
dispatch가 바꾸는 것은 `--pairs`·query·trace의 결합 대상, `route-decl-without-call`의 호출 여부, 모호함 warning, 그리고
아래 가림 진단이다.

**가림(consumer 진단).** 같은 문서·같은 group에서 index가 더 작은 decl E가 뒤 decl D가 받을 수 있는 **모든 경로**를
받으면 D는 가려졌다. 판정은 건전하게만 한다 — 증명할 수 있을 때만 가렸다고 말하고, 모르면 가리지 않았다고 본다.

- 대상: D는 `order`가 있는 root 앵커의 비테스트 decl(catch-all 접두사 decl 제외 — 원본 `{**}` decl이 대표한다), E는
  `order`가 있는 root 앵커의 비테스트·비 narrowed decl이다. 같은 index는 같은 등록이라 서로 가리지 않는다. 대소문자
  무시 decl은 판정하지 않는다.
- 세그먼트 덮음: E 리터럴은 같은 D 리터럴만, 제약 없는(또는 `path`) E `{}`는 비어 있지 않은 D 리터럴·D `{}`·D 부분
  세그먼트를, 닫힌 제약(`int`·`uuid`·`slug`)의 E `{}`는 같은 제약의 D `{}`만 덮는다(프레임워크마다 정의가 달라 리터럴
  값의 통과를 확정할 수 없다). 정규식 제약의 E는 아무것도 덮지 않는다(같은 패턴이라도 변환기가 다를 수 있다). 제약
  없는 E 부분 세그먼트 `p{}s`는 골격에 맞는 D 리터럴(가운데가 비지 않음)과 골격을 넓힌 D 부분 세그먼트를 덮는다. E의 끝
  `{**}`는 D의 남은 세그먼트(1개 이상, 빈 세그먼트 없음)를 덮는다.
- 끝 슬래시: D가 strict이거나 `{**}`로 끝나면 비교하지 않는다. D가 optional·미상이면 E가 optional이어야 한다(E가 `{**}`로
  끝나면 D는 strict여야 한다).
- E가 D의 method까지 받으면(`ANY`이거나 같은 method) **`route-decl-shadowed`**(warning)다. D는 method를 먼저 거르는
  isthmus 매처에서도, 경로를 먼저 고르는 프레임워크(Django)와 method를 보고 다음 등록으로 넘어가는 라우터(Express)
  어디서도 요청을 받지 않는다. 이 decl은 `route-decl-without-call`·`route-decl-conflict` 대신 이 진단으로만 보고하고,
  root·suffix 어느 호출의 match 대상도 되지 않는다.
- 경로만 덮고 method가 다르면 **`route-decl-path-shadowed`**(warning)다. 경로 우선 프레임워크에서는 D에 닿는 요청이
  E에서 405로 끝나고, method를 보는 라우터에서는 D가 다른 method로 여전히 닿는다. 계약이 이 차이를 싣지 않으므로
  구분해 보고하고, 미호출 진단은 그대로 둔다.
- 증거는 D와, D를 가린 decl 중 가장 먼저 등록한 것이다. 여러 E의 합집합으로만 덮이는 경우는 판정하지 않는다.
- 한 조인의 가림 판정은 trie 노드 방문·비교 5,000,000번까지이며 넘으면 부분 결과 대신 입력 오류다.

**프레임워크.** Django(+DRF)는 registration-order다(pythograph가 Django 5.2 `URLResolver.resolve` 소스로 확인). Flask/
Werkzeug는 specificity로 낸다(규칙 가중치가 isthmus 구체성과 완전히 같지는 않지만 method를 먼저 거르므로 차이는 거짓
match 쪽이다). 나머지는 착수할 때 공식 소스로 확인해 벡터로 고정한다. 현재 추정: Spring PathPattern·Fastify·Next는
specificity, Express·Koa·Hono·NestJS(Express 어댑터)는 registration-order. Express의 `next()` 위임은 모델링하지 않고
limitation 문구에 적는다.

### 귀속 게이트

- route-call은 다음 중 하나일 때만 그 link의 서버·계약과 비교한다: `authority` ∈
  `match.hosts`, `baseRef` ∈ `match.baseRefs[].ref`, 유효 service ∈ `match.services`, 호출을 감싸는
  선언의 소유 타입 ∈ `match.interfaces`. `interfaces`는 Retrofit·Feign 서비스 인터페이스나 생성
  클라이언트 타입의 생산자 class id다. DI로 빌더와 `create`를 나눈 앱처럼 baseRef를 얻지 못하는
  경우를 위한 사용자 선언이며, 선언으로 귀속한 증거에는 declared 출처를 표시한다.
- 매니페스트가 없으면 call의 유효 service가 선언 측 문서의 service(문서 값이나 그 문서 사실의
  유효 service)와 정확히 같을 때만 자동 귀속한다. 이때 그 선언 측 문서들이 아래 "서버 측"이다.
- 매니페스트가 없고 call에 유효 service가 없으면, 입력의 어떤 선언 측 문서·사실도 service를
  선언하지 않았을 때만(단일 서비스 입력) 그 선언 측 문서 전체에 귀속한다. 한쪽에만 service가
  있으면 귀속하지 않는다. 서비스가 둘 이상일 수 있는 입력에서 이름 없는 호출을 추측해 잇지
  않기 위해서다.
- 귀속되지 않은 호출은 판정 전제에서 빼고 `unjoined-unbound-route-calls`로 개수만 센다. host
  휴리스틱으로 귀속하지 않는다. dynamic 호출은 귀속과 무관하게 `unjoined-dynamic-route-calls`로 센다.
- 위 매니페스트 기반 귀속(`hosts`·`baseRefs`·`interfaces`)은 초안이다. 이 버전은 매니페스트가
  없는 규칙(service 일치, 단일 서비스)만 구현한다.
- 호출 측 문서·호출이 scope에 닿을 수 있는지는 같은 규칙으로 정한다: 둘 다 service가 있고 서로
  다를 때만 닿지 않는다. 호출 측 문서의 한계와 귀속되지 않은 호출은 닿을 수 있는 scope의 호출 측
  공백이 된다(그래서 단일 서비스 입력에서는 service가 붙은 미귀속 호출도 공백이다).

### check 진단 (http)

| 코드 | 심각도 | 조건 |
|---|---|---|
| `route-call-without-decl` | error | 아래 (a)~(f)가 모두 증명될 때만. (f)가 거짓이면 평가하지 않는다. 그 밖에 하나라도 빠지면 `route-call-without-decl-unverified` warning |
| `route-method-mismatch` | error | (a)~(f)에 더해 method가 확정됨. (f)가 거짓이면 평가하지 않고, 그 밖에는 `-unverified` warning |
| `route-call-without-contract` | error | `link.contract.authoritative`, (a), (b), contract 측 `unresolved-contract-servers:`·`contract-coverage:` 없음, (e)가 모두 성립할 때만. 아니면 `-unverified` warning. 매니페스트가 없는 이 버전은 항상 `-unverified`다. 경로만 맞고 method가 다른 operation도 이 코드이며 증거에 그 operation을 싣는다 |
| `route-decl-without-call`, `route-contract-without-call` | warning | 문구는 "스캔한 클라이언트 기준 미관찰". 호출 측 공백(호출 측 접두사 한계, dynamic 호출, 이 scope를 불렀을 수 있는 미귀속 호출)이 있거나 이 scope에 닿을 수 있는 client roles 문서가 없거나 base 앵커면 `-unverified`. catch-all 접두사 decl과 테스트 소스 decl, `route-decl-shadowed` decl은 싣지 않으며, 접두사 decl로 닿은 호출은 원본 `{**}` decl도 부른 것으로 본다 |
| `route-contract-without-decl`, `route-decl-without-contract` | warning | 같은 link에 decl과 contract가 모두 있을 때의 드리프트. root 앵커 정적 사실만 같은 템플릿 문자열과 method(decl `ANY`는 모든 method)로 비교한다. catch-all 접두사·테스트 소스 decl은 뺀다 |
| `ambiguous-route-call`, `route-trailing-slash-mismatch`, `route-case-mismatch`, `route-decl-conflict`, `route-decl-shadowed`, `route-decl-path-shadowed` | warning | `route-decl-conflict`는 narrowed도 제약 차이도 아닌 같은 키(앵커·method·템플릿) decl의 중복(`catchAllPrefix`·테스트 소스 decl과 `route-decl-shadowed` decl은 제외 — 같은 group의 중복은 먼저 등록한 쪽이 받아 가림 진단이 대신한다). `route-decl-shadowed`·`route-decl-path-shadowed`는 registration-order 전용 가림 진단이다([디스패치 모델](#디스패치-모델)). decl과 contract가 같은 신원의 진단을 내면 하나로 합친다 |

error 전제는 다음과 같다. "서버 측"은 link의 server member이고, 매니페스트가 없으면 귀속 게이트가
고른 선언 측 문서들이다.

- (a) 호출이 link에 귀속됐다.
- (b) `pathAnchor`가 `root`이거나 `declared-base`로 승격됐다.
- (c) 서버 측에 이 호출에 적용되는 서버 측 limitation이 없다. 스코프가 있는 한계는 스코프가 이 호출과 겹칠 수 있을
  때만, 스코프가 없는 한계는 항상 적용된다([http limitation 스코프](#http-limitation-스코프)). base 앵커 선언이 알 수 없는
  접두사 뒤에서 이 호출을 받을 수 있으면 `unresolved-route-prefix:` 신고가 없어도 같은 공백으로 본다(contract도 같다).
- (d) 이 호출에 적용되는 dynamic 선언이 없다. `dynamicScope`가 없는 dynamic decl은 항상, 있는 decl은 스코프가 이 호출과
  겹칠 수 있을 때만 적용된다([dynamic 선언의 스코프](#dynamic-선언의-스코프-dynamicscope)). contract 측은 dynamic contract가 같은
  방식으로 `route-call-without-contract`의 전제가 된다.
- (e) 테스트 소스 사실(`testSource`)이 아니다. 테스트 소스 decl은 decl↔contract 드리프트에도 넣지 않고, `diff --http`는 두 시점의 결합에서 모두 빼므로 표면과 호출 판정 모두 보지 않는다(그 decl의 `service`는 scope를 정하는 데 쓴다). 마스킹된 호출(`maskedSegments`)과 동사가 동적인
  호출(`methodDynamic`)도 error 근거가 아니다. method 불일치는 모든 경로 후보가 증명 가능하고
  suffix 후보가 아닐 때만 error다.
- (f) 서버 측에 route-decl을 스캔한 문서가 하나 이상 있다. platform이 `openapi`가 아니고
  roles에 server가 있는 http 문서를 말하며, 사실이 0건이어도 센다("스캔했으나 없음").

(f)가 거짓인 link, 곧 선언 측이 contract뿐인 link는 decl을 스캔하지 않은 것이다. 이런 link에서는
`route-call-without-decl`·`route-method-mismatch`와 그 `-unverified` 변형을 내지 않고 contract
코드만 평가한다. 서버 측 문서가 없으면 (c)·(d)가 공허하게 참이 되어, 스펙과 클라이언트만 있는
구성의 귀속된 root 호출이 전부 거짓 error가 되는 것을 막기 위해서다.

진단 신원: http 진단은 기존 code·target·channel·method에 5번째 원소 `scope`(link 이름,
매니페스트가 없으면 service 문자열, service도 없는 단일 서비스 입력이면 고정값 `"default"`)를
더한다. 선언 측 진단(`route-decl-conflict`·`route-decl-shadowed`·`route-decl-path-shadowed`)도 같은 규칙을 쓴다. 두 link가 같은 (method, template)에 진단을 내도
baseline 억제와 codequality 지문이 섞이지 않게 하기 위해서다. scope가 없는 기존 키는 바이트
단위로 유지한다. 베이스라인 항목의 `scope`는 target `http` 항목에 필수이고 다른 target 항목에
있으면 입력 오류다. SARIF는 `properties.scope`와 메시지에, Code Quality는 설명에 scope를 싣는다.
SARIF 규칙 목록은 http 입력이 있을 때만 http 규칙을 싣는다(http 없는 입력의 SARIF 바이트 유지).

### limitation 접두사와 측

http 문서의 측은 platform이 아니라 **접두사**로 정한다. 한 문서가 서버와 클라이언트를 겸할 수
있기 때문이다. 목록은 닫혀 있다. 모르는 접두사는 공백으로 읽지 않으므로 그 진단은 error로
남는다(안전한 방향). 목록은 계획의 Phase 0에서 기계 판독용 `docs/limitation-prefixes.json`으로
추출할 예정이다. 그 전까지 정본은 이 표와 `src/report/route-issues.ts`의 목록이다.
소비자 계수(`unjoined-*`)는 문구가 아니라 isthmus가 사실에서 직접 센 값으로 판정하므로 생산자가
같은 접두사를 신고해도 효과가 없다.

| 측 | 접두사 | 완화하는 진단 |
|---|---|---|
| 서버(수신) | `route-coverage:`, `unresolved-route-prefix:`, `route-framework-version-unknown:`, `framework-provided-routes:`, `route-dispatch-order-unknown:`, `route-template-expansion-capped:` | `route-call-without-decl`, `route-method-mismatch` |
| 계약 | `unresolved-contract-servers:`, `contract-coverage:` | `route-call-without-contract` |
| 호출 측 | `route-call-coverage:`, `unresolved-base-url:`, `url-rewrite-interceptors:`, `ambiguous-base-join:`, `http-wrapper-undeclared:`, `http-wrapper-unresolved:`, `generated-client-unscanned:`, `unbound-route-calls-omitted:` | `route-decl-without-call`, `route-contract-without-call` |
| 체인 전용 | `missing-route-usrs:`, `missing-relation-usrs:`, `framework-dispatch-unmodeled:` | check 심각도에 영향 없음. trace는 한계로 그대로 싣고, usr가 빠진 hop은 `*-without-symbol` gap으로 드러난다 |
| 소비자 계수(`origin: "consumer"`) | `unjoined-dynamic-routes`, `unjoined-dynamic-route-calls`, `unjoined-unbound-route-calls` | 앞의 둘은 각각 서버 측·호출 측 공백. 셋째는 개수 공개용. `unjoined-dynamic-routes`의 선언별 적용 범위는 `dynamicScope`가 정한다 |

- `framework-provided-routes:`는 프로젝트 코드에 선언이 없는 경로(Spring Security의
  `/login`·`/logout`, actuator, springdoc, `/error`, Spring Data REST, 정적 리소스, Next
  `public/`·rewrites·middleware, Flask static 등)를 생산자가 starter·의존성으로 감지했을 때
  낸다. 합성 decl은 내지 않는다. 설정 조합을 정확히 흉내 내지 못하면 거짓 match가 생기기
  때문이다. 제공 경로를 증명할 수 있으면 스코프로 좁힌다([뜻과 예시](#framework-provided-routes의-스코프)).
  스코프가 없으면 그 문서의 모든 호출이 error를 증명할 수 없다.
- `http-wrapper-unresolved:`는 `http-wrappers` 선언의 owner·name이 실제 심볼과 맞지 않거나
  선언된 래퍼의 호출이 0건일 때 낸다. 낡은 선언이 조용히 0건을 내어 "호출 없음"으로 읽히지
  않게 하기 위해서다.

### http limitation 스코프

> **구현(Phase 4).** http 문서는 `limitationScopes`로 한계 하나가 가릴 수 있는 요청(method, 경로)의 보수적 상한을
> 선언할 수 있다. 스코프가 없는 한계는 이전처럼 문서의 해당 측 전체에 적용된다(하위 호환).

```json
"limitations": [
  "framework-provided-routes: error controller serves /error for every method",
  "framework-provided-routes: static resource handler may serve GET/HEAD under /**"
],
"limitationScopes": [
  {"limitationIndex": 0, "templates": ["/error"]},
  {"limitationIndex": 1, "templatePrefixes": ["/"], "methods": ["GET", "HEAD"]}
]
```

**형태.** 기존 `limitationScopes`를 쓴다. 항목은 `{limitationIndex, templates?, templatePrefixes?,
templateSuffixes?, methods?}`이고 경로 필드 셋 중 하나 이상이 있어야 한다.

- `templates`: 정확한 정규 템플릿 집합. `{**}`도 쓸 수 있다.
- `templatePrefixes`: 세그먼트 경계의 root 접두사. `/actuator`는 `/actuator`와 그 아래 모든 경로를 덮고 `/actuators`는
  덮지 않는다. `/`는 모든 경로다. `{**}`를 쓸 수 없고, 루트가 아닌 접두사는 `/`로 끝날 수 없다.
- `templateSuffixes`: 알 수 없는 앞부분(0개 이상 세그먼트) 뒤의 세그먼트 경계 접미사. base 앵커 decl처럼 접두사를
  모르는 경로의 알려진 꼬리다. `{**}`를 쓸 수 없고 `/` 하나는 쓸 수 없다(모든 경로는 접두사 `/`로 쓴다).
- `methods`: 선택. 중복 없는 HTTP 동사(`ANY` 제외)의 비어 있지 않은 배열. 생략하면 모든 method다.

**검증(입력 오류, 종료 코드 2).** 잘못된 스코프를 빈 공백으로 읽고 error를 만들지 않도록 다음을 모두 거부한다:
http 문서의 `channels`, 다른 target 문서의 경로 필드·`methods`, 경로 필드 없음(`methods`만 있는 항목 포함), 모르는 키,
빈 배열, 문자열이 아닌 원소, 정규 문법을 어긴 원소(거부 사유 코드를 오류 문구에 싣는다 — 제어 문자·소문자 hex·
2,048자 초과 포함), 위 접두사·접미사 제한 위반, 잘못된 `methods`. 인덱스 규칙(0부터, 항목별 하나)과 상한(문서당
스코프 1,000개, 채널·경로 원소 합계 10,000개)은 [선택적 limitation 스코프](#선택적-limitation-스코프-v1-확장) 절과
같다. isthmus는 원소를 중복 제거하고 문자열 순으로 정규화한다.

**적용 규칙.** 한계의 측은 여전히 접두사로 정한다([limitation 접두사와 측](#limitation-접두사와-측)).

- 서버·계약 측 한계는 **호출**에 적용된다. 스코프가 있으면 그 호출이 스코프 안의 요청일 수 있을 때만 적용되고,
  없으면 그 scope의 모든 호출에 적용된다. error 전제 (c)는 "이 호출에 적용되는 서버 측 공백 한계가 없다"이고,
  계약 측 한계는 `route-call-without-contract`와 `diff --http` contract 측 깨짐에 같은 방식으로 적용된다.
- 호출 측 한계는 **선언**(decl·contract)에 적용된다. 스코프가 있으면 스코프 안의 숨은 호출이 그 선언에 닿을 수
  있을 때만 `route-decl-without-call`·`route-contract-without-call`을 `-unverified`로 내린다.
- 한 호출·선언에 스코프 없는 공백 한계가 하나라도 적용되면 그것이 우선한다(문서 전체 효과). 스코프는 신고한 문서의
  그 한계에만 붙고, 같은 접두사의 다른 항목이나 다른 문서의 한계를 좁히지 않는다.
- dynamic decl·contract(`unjoined-dynamic-routes`)는 limitation 스코프로 좁히지 않는다 — 한계가 아니라 사실이라 사실 자신의
  `dynamicScope`가 좁힌다([아래](#dynamic-선언의-스코프-dynamicscope)). dynamic 호출·미귀속
  호출·client 문서 없음도 선언과 무관한 호출 측 공백이다. 체인 전용·모르는 접두사의 스코프는 판정에 쓰이지 않는다.

**비교(보수적 근사).** "스코프 안일 수 있다"는 두 경로 집합의 교집합이 비어 있지 않을 수 있다는 뜻이다. 겹친다고
잘못 보면 error 하나가 `-unverified`로 내려갈 뿐이지만, 반대면 거짓 error가 되므로 항상 넓게 근사한다.

- 세그먼트 단위로 비교한다. 리터럴은 ASCII 대소문자를 접어 비교하고, 끝 슬래시 하나(빈 끝 세그먼트)는 있어도
  없어도 같다고 본다. 그래서 생산자는 대소문자·끝 슬래시 변형을 나열하지 않아도 된다.
- 양쪽의 `{}`와 부분 세그먼트의 파라미터는 빈 값을 포함한 어떤 값도 될 수 있다고 본다. 부분 세그먼트끼리는 항상
  겹친다고 본다. 스코프 원소의 `{**}`는 0개 이상의 세그먼트다.
- base 앵커 호출·선언은 알 수 없는 앞부분(0개 이상 세그먼트) 뒤의 템플릿으로 본다.
- `methods`: 호출은 동사가 같으면 적용되고, 동적 동사 호출은 항상, HEAD 호출은 `GET`이 있어도, OPTIONS 호출은 경로만
  맞으면 적용된다(조인의 `head-as-get`·`options-any`와 같은 방향). 선언은 `ANY`면 항상, 같은 method면, GET 선언은
  `HEAD`가 있어도, 모든 선언은 `OPTIONS`가 있으면 적용된다.
- 한 조인의 스코프 비교는 5,000,000칸까지이며 넘으면 부분 결과 대신 입력 오류다. 첫·끝 리터럴 색인으로 비교
  대상을 줄인다. 규칙 벡터는 [`http-limitation-scope`](#공유-적합성-벡터)다.

**생산자 의무.** 스코프는 그 한계가 가릴 수 있는 **모든** 요청을 포함하는 상한이어야 한다. 일부 경로를 발견한
것만으로 스코프를 만들지 않는다. 동적 설정·해석하지 못한 플레이스홀더·읽지 못한 파일 때문에 상한을 증명할 수
없으면 그 항목의 스코프를 생략한다(문서 전체 효과). 서버 템플릿과 같은 접두사 규칙(context-path 등)을 적용한
요청 경로로 적는다. 호출 측 문서의 스코프 원소에도 route-call 원문과 같은 제거·마스킹을 적용한다(아래 보안).

**출력.** 조인 한계(`check`·`query`·`trace`·`diff --http`의 `limitations`)는 스코프를 `routeScope`로 싣는다. 서버·계약
측 공백 접두사의 한계는 원소를 그대로 싣고, 그 밖의 한계(호출 측·모르는 접두사)는 귀속되지 않은 호출의 경로를
담을 수 있어 `{"withheldElements": N, "methods"?: [...]}`로 원소 수만 싣는다. `diff --http`의
`declaration-coverage-gap`·`client-coverage-gap` 상세는 스코프 있는 한계로만 신고된 접두사에 ` (scoped)`를 붙인다.
이 절을 구현하기 전의 isthmus(미발행 개발 빌드)는 http 문서의 `limitationScopes`를 입력 오류로 거부하므로 조용히
오독하지 않는다.

#### `framework-provided-routes:`의 스코프

이 한계의 뜻은 "프레임워크가 프로젝트 코드에 선언이 없는 **추가 경로**를 서비스할 수 있다"이다. 추가 경로는
"선언이 없는 호출"과 "선언과 method가 다른 호출"의 판정에만 영향을 준다 — 그 경로에 닿을 수 있는 호출만 error를
증명할 수 없다. 그래서 스코프는 프레임워크가 **받을 수 있는** 요청의 상한이다. 선언이 있는 경로를 가리거나
`route-decl-without-call`을 바꾸지 않는다(서버 측 한계는 선언에 적용되지 않는다).

- 합성 decl은 여전히 내지 않는다. 스코프는 거짓 match를 만들지 않고, 스코프 안의 미결합 호출을 `-unverified`로
  둘 뿐이다.
- 경로가 설정값에 기대면 기본값을 쓰되 저장소 안 어느 프로필에서도 재정의하지 않았을 때만이다(base 접두사 규칙과
  같다). 해석하지 못하면 그 항목의 스코프를 생략한다.
- "아래 전부"를 받는 핸들러(정적 리소스 `/**` 등)는 접두사 `/`가 되어 그 method의 모든 호출을 덮는다. 그래서
  **`methods`로 좁히는 것이 핵심이다.** 받을 수 있는 경로를 열거할 수 있으면(파일 목록 등) 정확 템플릿으로 좁힌다.

Spring Boot(Spring MVC) 예시. 값의 근거는 공식 소스(Spring Boot 3.5.5, Spring Framework 6.2.10)로 확인했다.

| 제공 경로 | 조건 | 스코프 |
|---|---|---|
| 오류 컨트롤러 | `BasicErrorController`의 `@RequestMapping("${server.error.path:${error.path:/error}}")`, method 제한 없음 | `templates: ["/error"]`(재정의된 리터럴이면 그 값, 해석 불가면 스코프 생략) |
| 정적 리소스 | `spring.mvc.static-path-pattern` 기본 `/**`, 위치 `classpath:/META-INF/resources/`·`/resources/`·`/static/`·`/public/`, `ResourceHttpRequestHandler`는 GET·HEAD만 받는다 | 위치의 모든 파일(의존성 jar의 `META-INF/resources` 포함)을 열거할 수 있으면 파일 경로 `templates`(+`index.html`이 있으면 `/`)와 `methods: ["GET","HEAD"]`, 아니면(빌드 생성물·리소스 체인 버전 경로 등) `templatePrefixes: ["/"]`, `methods: ["GET","HEAD"]`. `spring.web.resources.add-mappings=false`면 한계 없음 |
| webjars | `spring.mvc.webjars-path-pattern` 기본 `/webjars/**` | `templatePrefixes: ["/webjars"]`, `methods: ["GET","HEAD"]` |
| actuator | `management.endpoints.web.base-path` 기본 `/actuator` | `templatePrefixes: ["/actuator"]`(method는 엔드포인트마다 달라 생략) |
| Spring Security 기본 로그인 | 폼 로그인·로그아웃 기본 경로 | `templates: ["/login", "/logout"]` (경로·method를 설정에서 증명하지 못하면 스코프 생략) |

이 구성이면 GET·HEAD가 아닌 호출은 `/error`를 부르지 않는 한 error 판정이 가능하고, GET 호출은 정적 리소스를
열거한 경우에만 판정할 수 있다. 오류 컨트롤러·정적 리소스 외 행(webjars·actuator·Security)의 기본값은 이번에
소스로 다시 확인한 것이 아니라 설계 추정이며, 생산자가 착수할 때 공식 소스로 확인한다.

Next.js 예시(추정 — 생산자가 착수할 때 공식 소스로 확인한다): `public/` 파일은 파일 경로 `templates`와
`methods: ["GET","HEAD"]`, 빌드 자산은 `templatePrefixes: ["/_next"]`, `next.config`의 `rewrites`·`redirects`는
`source`가 리터럴 경로면 그 템플릿(파라미터는 `{}`, `:path*`는 접두사), middleware는 `config.matcher`가 리터럴
경로 목록이면 그 접두사·템플릿이다. 그 밖(동적 matcher, 조건부 rewrite 등)은 스코프를 생략한다.

### dynamic 선언의 스코프 (`dynamicScope`)

> **구현(Phase 8).** 템플릿을 정규화하지 못한 dynamic 선언은 그동안 scope 전체의 서버 측 공백이었다. 생산자가 그 선언이 받을 수
> 있는 요청의 상한(정적 접두사, 알려진 method 집합 등)을 증명하면 `dynamicScope`로 적고, 소비자는 그 상한과 겹칠 수 있는 호출에만
> 공백을 적용한다. `dynamicScope`가 없는 dynamic 선언은 이전처럼 scope 전체의 공백이다(하위 호환).

```json
{ "kind": "route-decl", "method": "ANY", "channel": null, "dynamic": true, "pathAnchor": "root",
  "location": { "path": "shop/urls.py", "line": 12, "column": 5 },
  "dynamicScope": { "templatePrefixes": ["/admin"], "methods": ["GET", "POST"] } }
```

**형태.** `{templates?, templatePrefixes?, templateSuffixes?, methods?}`. 경로 필드 셋 중 하나 이상이 있어야 한다. 각 필드의 뜻·
원소 문법·접두사/접미사 제한은 [http limitation 스코프](#http-limitation-스코프)의 같은 이름 필드와 같다(원소는 요청 경로 기준 정규
템플릿이고, 서버 템플릿과 같은 접두사 규칙 — context-path·mount·prefix — 을 적용한 값이다). `limitationIndex`는 없다.

**검증(입력 오류, 종료 코드 2).** 좁히는 선언이 틀리면 거짓 error가 되므로 다음을 모두 거부한다.

- `dynamicScope`는 `dynamic: true`인 `route-decl`·`route-contract`에만 온다. 정적 사실(템플릿이 이미 상한), `route-call`(호출은
  `channelPrefix`를 쓴다), 다른 target 문서의 사실에 실리면 입력 오류다.
- 객체가 아님, 모르는 키(`limitationIndex`·`channels` 포함), 경로 필드 없음(`methods`만 있는 항목·빈 객체 포함), 빈 배열, 문자열이
  아닌 원소, 정규 문법 위반 원소(거부 사유 코드를 문구에 싣는다), 끝이 `/`인 루트 아닌 접두사, `{**}`가 든 접두사·접미사, 접미사
  `/`, 잘못된 `methods`(중복·`ANY`·모르는 동사), 원소 1,000개 초과.
- `methods`는 method가 `ANY`인 `route-decl`에만 쓴다. 다른 method의 decl은 그 method가 이미 상한이라 적으면 중복이고 다르면
  모순이다. contract는 method가 항상 확정이라 쓰지 않는다.
- `pathAnchor: "base"` 사실은 알 수 없는 base 뒤의 요청이라 root 기준 원소를 증명할 수 없다. `templateSuffixes`와
  `templatePrefixes: ["/"]`만 받는다(`templates`나 `/`가 아닌 접두사는 입력 오류).
- isthmus는 원소를 중복 제거하고 문자열 순으로 정규화해 보존한다(surface 내보내기에도 그대로 싣는다).

**선언의 상한.** 스코프가 있으면 선언의 요청 상한은 (경로 필드의 합집합) × (method)다. method는 `ANY` decl이면 `methods`(없으면
모든 method), 그 밖에는 선언 자신의 method다 — 이 method 경계는 스코프를 실은 선언에만 쓴다(옛 문서의 dynamic 선언을 method로
좁히면 하위 호환이 깨진다). 비교는 limitation 스코프와 같은 보수적 근사다: 대소문자·끝 슬래시 하나를 무시하고, `{}`·부분 세그먼트는
빈 값도 받으며, base 앵커 호출은 알 수 없는 앞부분 뒤로 본다. method는 호출 동사가 같거나, 동적 동사 호출이거나, HEAD 호출과 GET
상한이거나, OPTIONS 호출이면 적용된다. 같은 위치의 같은 사실 사본이 여럿이면 스코프 없는 사본이 하나라도 있을 때 스코프 없는
선언 하나로 합치고, 아니면 서로 다른 스코프를 모두 공백으로 본다. 비교 예산은 limitation 스코프와 같은 조인당 5,000,000칸을 함께
쓰며 넘으면 부분 결과 대신 입력 오류다.

**소비자 사용.**

| 사용처 | 규칙 |
|---|---|
| check error 전제 (d) | 호출마다 본다. 스코프 없는 dynamic decl이 scope에 하나라도 있거나 스코프가 호출과 겹치는 dynamic decl이 있으면 (d)가 거짓이다. 스코프 밖 호출은 다른 전제가 모두 증명되면 `route-call-without-decl`·`route-method-mismatch` error다 |
| `-unverified` | (d)가 거짓인 호출만 `route-call-without-decl-unverified`·`route-method-mismatch-unverified`다. contract 측은 dynamic contract로 같은 판정을 `route-call-without-contract`에 적용한다. `route-decl-without-call`·`route-contract-without-call`에는 영향이 없다(서버 측 공백은 선언에 적용되지 않는다) |
| `diff --http` `after-declaration-gap` | head에서 귀속된 호출은 그 호출에 적용되는 head의 dynamic 선언만 본다. head에서 귀속되지 않은 호출은 이전처럼 그 측의 모든 dynamic 선언을 본다. `declarations-dynamic` 개수 finding은 그대로다 |
| trace | dynamic 선언은 템플릿을 몰라 체인에 싣지 않는다. 선언 측 키가 없는 route 선택(`route-without-decl`)에서, 그 (method, 템플릿)과 겹칠 수 있는 dynamic 선언이 있는 scope마다 `route-dynamic-decls` gap을 더한다(스코프 없는 dynamic 선언은 항상 겹친다) |
| 조인 한계 | `unjoined-dynamic-routes` 문구 끝에 스코프를 실은 선언 수를 `; M of them declare a dynamicScope and only affect calls inside it`로 더한다(0이면 이전 문구와 바이트가 같다) |
| surface | `isthmus-http-surface` 사실에 `dynamicScope`를 그대로 싣고 가져오는 쪽이 같은 규칙으로 판정한다 |

**생산자 의무.** 스코프는 그 선언이 받을 수 있는 **모든** 요청을 포함해야 한다. 예:

- pythograph: 설정(프로필)에서만 정해지는 플레이스홀더 route는 플레이스홀더 앞 정적 접두사를 `templatePrefixes`로(`include()`
  접두사 포함), 옮기지 못한 `re_path` 정규식은 `^`로 고정된 리터럴 앞부분이 세그먼트 경계로 끝날 때만 그 접두사로. 정규식
  대안(`|`)·선택 그룹이 앞부분에 걸리면 생략한다.
- kartograph: 알려진 prefix 아래 functional router(`RouterFunctions.nest(path("/api"), …)`)의 내부 route를 옮기지 못하면
  `templatePrefixes: ["/api"]`, 플레이스홀더 매핑은 플레이스홀더 앞 정적 부분.
- tsograph: `next.config`의 rewrites 중 `source`가 리터럴 접두사로 시작하는 것은 그 접두사(`:path*` 앞까지).

접두사가 세그먼트 경계에서 끝나지 않으면(`/api/v1-` + 동적) 경계까지 잘라 적는다(`/api`). 증명하지 못하면 필드를 생략한다(scope
전체의 공백). 정규 템플릿 문법으로 쓸 수 없는 원소는 싣지 않는다 — 소비자는 다시 정규화하지 않고 거부한다. 선언과 함께 같은 원인의
서버 측 한계(`route-coverage:` 등)를 내면 그 한계도 [limitation 스코프](#http-limitation-스코프)로 같은 상한을 적어야 한다. 스코프
없는 한계는 여전히 그 문서의 모든 호출을 막는다.

규칙 벡터는 [`http-limitation-scope`](#공유-적합성-벡터)의 `scope.dynamic-validate`·`scope.dynamic-applies`다.

### 테스트 소스 정책

- 생산자는 기본으로 테스트 소스 세트의 `route-decl`·`route-call`을 내지 않고 문서에
  `sourceSets.tests: "excluded"`를 선언한다. 테스트 소스 세트의 경로 규칙(`src/test`,
  `src/androidTest`, `Tests/`, `*.test.ts`, `test_*.py` 등)은 벡터로 고정한다. JVM은 테스트 class
  root를 넘기지 않는 방식으로 제외한다.
- `--include-tests`로 포함하면 `sourceSets.tests: "included"`를 선언하고 사실에 `testSource: true`를
  단다. 이 사실은 check error 근거가 되지 않으며 trace에서도 기본 제외한다. 테스트 소스 호출도
  match 대상이다(선언을 "호출됨"으로 만든다). 테스트 소스 decl은 match 대상이지만 미호출·충돌·
  드리프트 진단에서는 뺀다.
- 테스트의 가짜 host 호출과 목 객체가 authoritative contract 아래에서 거짓 error가 되는 것을
  막기 위한 정책이다. persistence 사실에도 같은 정책을 적용할지는 persistence 절을 개정할 때
  합의한다.

### 보안: route-call 원문

- 생산자는 URL의 userinfo·query·fragment를 제거한다.
- 고엔트로피 세그먼트와 알려진 웹훅 host(예: `hooks.slack.com`)의 경로 세그먼트는 `{}`로
  마스킹하고 `maskedSegments`에 수를 싣는다. 고엔트로피 기준(길이, 문자 종류 수 등)은 url-compose
  벡터로 고정해 생산자 사이에서 같게 읽는다. 마스킹된 세그먼트는 파라미터처럼 취급되어 error
  근거가 되지 않는다.
- 위 제거·마스킹은 `channel`뿐 아니라 리터럴 경로 문자열을 싣는 모든 필드에 똑같이 적용한다:
  `channelPrefix`, 클라이언트 측 문서의 `limitationScopes`(`templates`·`templatePrefixes`·
  `templateSuffixes`), limitation 문구. 한 필드에서 가린 세그먼트가 다른 필드로 새면 안 된다. isthmus는 호출 측·
  모르는 접두사 한계의 스코프 원소를 출력에 싣지 않고 원소 수만 싣는다.
- 선택 옵션 `--route-call-hosts <목록>`을 주면, 목록 밖 authority의 호출은 사실 대신
  `unbound-route-calls-omitted:` 개수로만 낸다.
- 귀속은 소비자가 매니페스트로 판정하므로 생산자는 어떤 호출이 귀속될지 모른다. 그래서
  isthmus의 **모든 출력**은 귀속되지 않은 호출의 `channel`과 `authority`를 싣지 않고 개수만
  낸다. check(json·SARIF·codequality), baseline 파일, query, `--pairs`, graph, diff, impact,
  trace, `serve`(MCP) 응답, 입력 오류 문구가 모두 대상이고 앞으로 추가하는 출력도 같다. 입력
  오류는 원문 대신 문서 경로와 사실 순번으로 가리킨다. dynamic 원문에는 길이 상한을 둔다.
  이 버전에서 http를 소비하는 check·query·`--pairs`·SARIF·codequality·baseline·MCP check/query·trace·
  `diff --http`가 이 규칙을 지키고, 나머지 명령은 http 문서를 거부한다(`diff --http`는 base 조인에서 귀속된
  호출만 끝점으로 싣는다). query는 요청 문자열만 되돌려 싣는다.
- 스펙 입력은 크기·YAML alias 확장·깊이에 상한을 두고, 외부 `$ref`와 네트워크를 쓰지 않는다.
  오류와 증거에는 스펙 원문과 절대경로를 넣지 않는다.

### 다중 저장소: workspace 매니페스트 예외

> **초안(check·query) / 구현(trace·`diff --http`).** check·query는 `format: "isthmus-workspace"` 파일을 원인 문구와 함께
> 입력 오류로 거부한다. `diff --http`는 맨 매니페스트를 base·head 두 개로 받는다(같은 member·link 파서, member
> `analyses`는 받지 않음, [HTTP-DIFF](HTTP-DIFF.md#workspace-모드)). trace는 같은 member·link 모양을 [workspace trace context](TRACE.md#입력-workspace-저장소가-나뉜-서버클라이언트)
> 안에서 받는다(member별 `analyses`를 더하고, `match.interfaces`·`baseRefs[].pathPrefix`는 거부한다). trace의
> link 조인에서 link 이름이 scope다. `match.services`가 있으면 그 서비스의 선언만 잇고 다른 서비스로 확정된 호출은
> 귀속하지 않으며, 좁히지 않은 link의 선언 측이 여러 서비스면 선언을 잇지 않고 gap으로 밝힌다. revision 검사·사전 계산 분석·
> 카탈로그 기록의 trace 규칙은 TRACE에 있다. surface member와 `libraries`는 trace·`diff --http` 모두 같은 파서로 받는다
> ([HTTP-SURFACE](HTTP-SURFACE.md), [TRACE library](TRACE.md#library-공유-sdk-저장소)).

기존 "한 조인의 모든 문서는 정확히 같은 `project`" 규칙은 **문서·member 단위로 유지**한다.
예외는 하나다. `isthmus-workspace` 매니페스트가 선언한 link에 한해 http 도메인만 member 사이
조인을 허용한다.

```jsonc
{
  "format": "isthmus-workspace", "version": 1,
  "members": [
    { "name": "api", "project": "/abs/api", "revision": "<git sha>",
      "documents": ["api.http.json", "api.persistence.json", "db.sql.json"],
      "catalog": { "graphSha": "<sha256>", "source": "db-repo@<sha>" } },
    { "name": "android", "project": "/abs/android", "revision": "<git sha>",
      "documents": ["android.http.json"] },
    { "name": "contracts", "project": "/abs/api", "revision": "<git sha>",
      "documents": ["api.openapi.json"] }
  ],
  "links": [
    { "name": "android->api", "client": "android", "server": "api",
      "match": { "hosts": ["api.example.com"],
                 "baseRefs": [{ "ref": "<생산자 id>", "pathPrefix": "/v1" }],
                 "services": ["example-mobile"], "interfaces": ["<생산자 class id>"] },
      "contract": { "member": "contracts", "documents": ["api.openapi.json"],
                    "authoritative": true } }
  ]
}
```

- 각 문서의 `project`는 자기 member의 `project`와 정확히 같아야 한다. 문자열 일치만 보고 경로를
  스스로 해결하지 않는 기존 규칙과 같다. contract 문서는 `contract.member`의 project를 가진다.
- 두 member가 같은 project를 공유할 수 있다. 모노레포에서 서버 DB와 클라이언트 로컬 DB를
  나누거나, 릴리스 태그 worktree의 구버전 클라이언트를 별도 member로 넣을 때 쓴다.
- persistence·bridge 조인은 member 밖으로 나가지 않는다. http 조인은 link에 선언된 쌍(client
  member의 `route-call` ↔ server member의 `route-decl`·contract)에서만 한다. link가 없는 member끼리는
  잇지 않는다.
- `contract.authoritative`는 "이 클라이언트는 이 스펙에 있는 것만 부른다"는 사용자 선언이며,
  증거에는 선언 출처(workspace)를 표시한다.
- **surface member** `{name, surface: {path, sha256}}`는 다른 조직이 게시한 [`isthmus-http-surface`](HTTP-SURFACE.md) artifact다.
  문서 member 자리(link `server`, `contract.member`)에 쓸 수 있고, project·revision·문서는 artifact가 대신한다. 이 경우 각 문서의
  project 규칙은 적용하지 않는다 — artifact에는 project가 없고, 파일 sha256 고정과 내용 digest가 신원을 대신한다.
  `contract.member`가 surface면 `documents`를 쓰지 않고 surface의 openapi 문서 전체가 계약이다.
- **`libraries[{name, consumer, provider, ids, publicSymbols?, symbolMap?}]`**는 공유 SDK 저장소(provider — route-call을 담은
  client member)와 그것을 쓰는 앱(consumer)의 선언이다. provider의 호출은 link에 여느 호출처럼 귀속되고, trace가 SDK 역방향
  영향에서 consumer 역방향 분석으로 이어 간다. 두 저장소의 생산자 id가 어떻게 맞는지를 `ids`(`shared` — 같은 문자열,
  `symbol-map` — 대응표)로 반드시 선언하고, 맞지 않으면 gap으로 밝힌다([TRACE](TRACE.md#library-공유-sdk-저장소)). consumer
  member는 bridge-facts 문서 없이 분석만 가질 수 있다. `diff --http`는 선언을 검증만 하고 쓰지 않는다(깨짐은 SDK 호출부에서
  보고한다).
- 상세 규칙(revision 검사, 사전 계산 분석, 카탈로그 기록)의 trace 쪽은 [TRACE](TRACE.md)로 옮겼다. 카탈로그
  재발행과 check 쪽 규칙은 check가 매니페스트를 받을 때 정한다.

### 출력 (check·`--pairs`·query)

- check 진단은 `target: "http"`, `channel`(호출 측 코드는 호출 템플릿, 선언 측 코드는 선언
  템플릿), `method`(호출 동사, 동적이면 없음), `scope`를 싣는다. 증거 끝점은 `route: {kind,
  method?, template?, pathAnchor, testSource?}`를 함께 싣는다. 요약에는 http 입력이 있을 때만
  `matchedRoutes`(선언 측과 match된 귀속 호출 키 수)가 실린다.
- `check --pairs`의 http 매치는 `{domain: "http", scope, key: {method, template}, quality, uses,
  decls, contracts}`다. `key`는 호출이 닿은 선언 측 사실의 (method, 템플릿)이고, 같은 scope·키·
  품질의 호출끼리 묶는다. 모호·불일치·미매치 호출은 check 진단에만 있다. 끝점 총상한은 persistence와
  같은 100,000개다.
- `query route:[<METHOD> ]<template>[ <scope>]`: METHOD는 동사·`ANY`·`?`(동적 동사 호출)이며 생략하면
  모든 method다. 템플릿은 정규 문법이어야 하고(아니면 사용 오류 64) 공백을 담을 수 없어 뒤의 나머지
  전체가 scope다. 요청 템플릿과 정확히 같은 선언 측 키와 귀속 호출 키를 (scope, method)별 주체로 모으고
  여럿이면 `route:<METHOD> <template> <scope>` qualifiedName 후보로 모호함(64)을 돌려준다. 결과는
  `usedBy`(귀속 호출), `dependsOn`(decl·contract), 그 키의 `issues`, `prefixCandidates`(요청 템플릿이
  `channelPrefix`로 시작하는 귀속 dynamic 호출)다. route로 찾지 못하면 이전처럼 요청 문자열 그대로의
  bridge 키를 찾는다.

### 공유 적합성 벡터

`conformance/`는 여러 생산자와 isthmus가 공유하는 규칙 벡터다. 파일과 sha256 목록
(`conformance/SHA256SUMS`)은 npm 패키지에도 실린다. 생산자는 파일을 벤더링하고
`conformance.lock`에 isthmus 커밋과 파일별 sha256을 적어 CI에서 대조한다.

```jsonc
{
  "format": "isthmus-conformance", "version": 1,
  "suite": "http-template",                 // 파일 이름과 같다
  "contract": "docs/GRAPH-EXCHANGE.md#…",   // 정본 절
  "cases": [{
    "id": "match/call-param-prefers-decl-param",   // 파일 안에서 유일, 바꾸지 않는다
    "ruleId": "match.param",                        // 규칙 식별자(러너 선택 기준)
    "provenance": "contract",       // contract > verified-run > verified-source > verified-doc > unverified
    "source": "docs/GRAPH-EXCHANGE.md#조인-규칙-http",   // 근거(문서 절 또는 공식 출처 URL)
    "versionRange": ">=2.0",        // 선택: 프레임워크 버전 범위
    "appliesTo": ["consumer"],      // consumer | producer | producer:<이름>
    "input": { … },
    "expect": { … },                // 적힌 키만 비교한다. 배열은 순서 없이 비교한다
    "expectDynamic": true,          // 선택: dynamic으로 내야 한다
    "expectLimitation": "ambiguous-base-join:"   // 선택: 이 접두사의 한계를 내야 한다
  }]
}
```

- `contract` 등급은 이 문서가 정한 규범 규칙이다. 프레임워크 동작은 실행(`verified-run`)·소스
  (`verified-source`)·공식 문서(`verified-doc`) 순으로 근거를 적는다. `unverified` 케이스는 구체적인
  결과(`expect`)를 주장할 수 없고 `expectDynamic`·`expectLimitation`만 쓴다.
- `http-template`: 정규 문법(`template.grammar`), 생산자 정규화(`template.normalize`), 프레임워크
  변환(`framework.*`), 소비자 매칭(`match.*`). `url-compose`: 호출 조립·base 결합·제거·마스킹·래퍼
  인자 바인딩([HTTP-WRAPPERS](HTTP-WRAPPERS.md)). `http-limitation-scope`: 스코프 적용(`scope.applies`, 호출·선언
  하나에 한계가 적용되는지)과 스코프 항목 검증(`scope.validate`), dynamic 선언의 `dynamicScope` 검증(`scope.dynamic-validate`)·
  적용(`scope.dynamic-applies`)을 제품 조인 층·파서로 실행한다. `http-dispatch`:
  `order` 검증(`dispatch.validate`, 생산자도 적용), 등록 순서·dispatch 단위를 넘는 match(`dispatch.match`), 건전한
  가림 판정(`dispatch.shadow`)을 제품 파서·매처·가림 판정기로 실행한다.
- `sql-relations`: persistence 호출 측 생산자가 SQL 텍스트에서 관계 이름을 읽는 규칙
  ([SQL 텍스트의 관계 이름](#sql-텍스트의-관계-이름)) 14케이스 — 함수 인자 안의 `FROM`(`relations.function-from`, 하위
  질의 안의 `FROM`은 그대로 낸다는 3건 포함), 문장 단위 CTE 이름(`relations.cte`), `IS [NOT] DISTINCT FROM`(`relations.distinct-from`).
  모두 `producer`이고 입력은 `sql`, 기대값 `relations`는 이름 집합이다(순서·중복 없이 비교한다). 참조 구현은 세 규칙을
  확인하는 데 필요한 만큼만 읽으며 생산자 스캐너 전체가 아니다. persistence 생산자(cartograph·kartograph·dartograph·
  gartograph·rustograph·tsograph·pythograph)는 이 suite를 벤더링해 `conformance.lock`에 새 항목으로 더한다.
- isthmus `npm run verify`는 SHA256SUMS를 대조하고, 소비자 케이스를 제품 파서·매처로, 생산자
  케이스를 `scripts/verify-conformance.mjs`의 참조 구현으로 실행한다.
- 생산자 사본의 드리프트는 `node scripts/conformance-drift.mjs [--json] [--strict] <producer>=<checkout-or-record> ...`로
  본다. checkout에서는 루트 `conformance.lock`(사본은 `conformance/`), `conformance/conformance.lock`,
  `fixtures/isthmus-conformance/`·`fixtures/isthmus_conformance/`의 lock, lock 없이 복사한 `conformance/SHA256SUMS`
  순으로 기록을 찾는다(기록 파일 경로를 직접 줄 수도 있다). 사본은 루트 lock(옆에 `conformance/`가 있는
  `conformance.lock`)이면 `conformance/`, 그 밖에는 기록 옆에서 찾는다. lock의 isthmus 커밋은 `commit`·`isthmus.commit`·
  `source.commit` 중 있는 값을 쓴다. 기록과 실제 사본 파일을 이 커밋의 정본과 대조해 suite별로 `current`·`stale`
  (이전 정본)·`modified`(사본이 기록과 다름)·`missing`(기록만 있고 사본 없음)·`unknown`(정본에 없는 suite)·
  `not-vendored`를 Markdown 표(GitHub step summary용) 또는 JSON으로 낸다. 생산자에게 필요 없는 suite가 있으므로
  `not-vendored`는 드리프트가 아니다. 기록이 이전 정본이어도 손대지 않은 사본과 정본에서 그 생산자에게 적용되는
  케이스(`appliesTo`가 `producer`이거나 `producer:<그 생산자>`, 계열 이름이 아닌 한정자는 보수적으로 적용)와 벡터
  머리(`format`·`version`·`suite`)가 id별로 같으면 `stale-consumer-only`로 구분한다. 이것도 드리프트다 — 생산자가
  consumer 전용 케이스를 자기 테스트에서 실행할 수 있어(tsograph의 `dispatch.validate`) 생산자 동작 영향 여부를
  이 스크립트가 알 수 없다. 생산자 이름은 인자의 `<producer>`이고, 계열 생산자 이름이 아니면(오타 포함) 케이스 단위로
  구분하지 않고 `stale`로 둔다. 기본 종료 코드는 0이고 `--strict`만 드리프트나 기록이 없는 생산자에 1을 낸다
  (경로 없음·읽기 실패·예기치 않은 오류 2, 사용 오류 64). 생산자 테스트는 실행하지 않는다. 이 스크립트는 npm
  패키지에도 들어 있어 생산자가 설치본으로 실행할 수 있다(정본은 같은 패키지의 `conformance/`).
  `.github/workflows/conformance-drift.yml`은 주 1회와 수동 실행으로 벡터를 쓰는 생산자 일곱 곳의 기본 브랜치
  HEAD를 sparse checkout해 `--strict`로 대조하고, 각 생산자 SHA를 요약에 남긴다
- 프레임워크별 변환표(Spring·Express·Django 등)는 착수할 때 공식 소스로 확인해 추가한다. 현재는
  OpenAPI 경로 템플릿과 Spring MVC PathPattern(`framework.spring.path-pattern`, Spring Framework v6.2.10 소스 확인,
  `producer:kartograph`)이 있다. Spring 케이스: 끝 `**`·`{*x}`의 0세그먼트 매칭(접두사 decl), 루트 `/**`, 중간 `**`
  거부, 6.x 끝 슬래시 strict 기본(명시적 `setMatchOptionalTrailingSeparator(true)`만 optional), 빈 메서드 매핑 `""`
  (클래스 경로 그대로)과 `/`(끝 슬래시 추가), 둘 다 빈 매핑(루트), 끝 `*`·부분 세그먼트 변수·세그먼트 안 `*`의 빈 값
  변형, 세그먼트 전체 변수와 중간 `*`의 비어 있지 않은 값, 변형 16개 상한. 케이스의 `source`·`note`가 공식 소스
  파일·줄을 가리킨다.
- 벡터 파일이 바뀌면 생산자는 다시 벤더링하고 `conformance.lock`의 isthmus 커밋과 파일별 sha256을 갱신한다. 새
  suite 파일은 lock에 새 항목으로 더한다. isthmus는 생산자 저장소를 직접 고치지 않는다.

### Phase 1 결정 (초안 개정 기록)

초안의 모호하거나 충돌하는 문장은 안전한 쪽(거짓 error를 만들지 않는 쪽, 모르는 입력을 거부하는
쪽)으로 정하고 위 본문을 고쳤다.

- openapi 문서의 roles는 `["server"]`다. 사실 0건 스펙 문서도 이 roles로 contract 문서가 된다.
- 선언 측 service는 전부 있거나 전부 없어야 한다. 섞이면 scope를 정할 수 없어 입력 오류다.
- 다른 target 문서의 route 필드는 거부하되 `channelPrefix`는 기존 계약 필드라 버린다.
- `authority`는 소문자 `host[:port]`만 받는다(대소문자 미결 해소, 기본 포트는 미결).
- 빈 끝 세그먼트↔`{**}`는 증명 불가 후보다(미결 해소). 증명 불가 후보로만 닿는 끝 슬래시·대소문자
  차이도 error가 아니라 불일치 warning이다.
- 이 scope를 불렀을 수 있는 `unjoined-unbound-route-calls`는 미호출 진단을 `-unverified`로 내린다(미결 해소).
- method를 먼저 거르고, 호출 파라미터는 decl 파라미터가 있으면 리터럴에 붙지 않는다.
- suffix 후보에도 같은 scope·같은 선언 측 안에서 구체성을 적용한다(초안은 "suffix에는 구체성을
  적용하지 않고 여럿이면 모호"였다). 생산자 실측에서 base 호출 `/companies/tech`가 root 선언
  `…/companies/tech`와 `…/companies/{}` 사이에서 모호해져, 같은 선언 측의 디스패치 규칙이 이미 가리는
  후보를 가리지 못했다. 동률은 여전히 모호하고 suffix는 여전히 error 근거가 아니다.
- 끝 슬래시·대소문자 불일치는 경로 후보가 없을 때만이며 미매치 진단을 대신한다.
- 호출 쪽 부분 보간은 dynamic이다(서버 템플릿의 부분 세그먼트와 다르다, HTTP-WRAPPERS).
- 마스킹·동적 동사 호출은 error 근거가 아니다.
- registration-order·workspace 매니페스트(check·query)는 구현 전까지 입력 오류로 거부한다(http limitationScopes는
  Phase 4에서, registration-order는 Phase 6에서 구현했다).

### Phase 4 결정 (http limitation 스코프)

- 초안의 세 경로 필드에 선택 `methods`를 더해 확정했다. 정적 리소스처럼 "아래 전부"를 받는 제공 경로는 경로만으로
  좁힐 수 없어, method가 없으면 Spring 웹 앱의 모든 호출이 error를 증명할 수 없었다.
- 한계는 서버·계약 측이면 호출에, 호출 측이면 선언에 적용한다. 스코프 비교는 겹칠 수 있음(교집합)으로 정하고
  대소문자·끝 슬래시·빈 파라미터·`{**}` 0세그먼트를 넓게 읽는다(초안은 "대소문자 접기는 하지 않는다" — 좁히는
  쪽이 아니라 넓히는 쪽이라 안전하므로 뒤집었다).
- 스코프 없는 한계는 문서 전체 효과를 유지한다. 채널 형태 스코프를 http 문서에 쓰면 입력 오류다.
- 호출 측·모르는 접두사 한계의 스코프 원소는 출력에 싣지 않는다(귀속되지 않은 호출 경로 비노출 규칙).
- `unjoined-dynamic-routes`를 dynamic decl의 증명된 접두사로 좁히는 초안 문장은 보류한다. decl에는 `channelPrefix`
  필드가 없다(Phase 8에서 `dynamicScope`로 해소).
- Spring의 빈 값 매칭(끝 `*`, 부분 세그먼트)은 소비자 매칭 규칙을 바꾸지 않고 생산자의 빈 값 변형 decl로 처리한다.

### Phase 6 결정 (platform python과 registration-order)

pythograph(`bc87783`)가 Django 문서를 registration-order로 내면서 초안을 확정했다. 모호한 곳은 거짓 error를 만들지
않는 쪽으로 정했다.

- **platform `python`**: target은 `null`·`persistence`·`http`. http에서는 `route-decl`만 받는다. Python 클라이언트의
  `route-call`은 생산자 구현과 url-compose 벡터가 생길 때 더한다(검증되지 않은 호출 사실을 error 근거로 받지 않는다).
  persistence `relation-use`는 기존 규칙(sql 외 플랫폼은 호출 측)으로 받는다. `language-traversal` platform에도 더해
  trace가 python forward·reverse 분석을 받는다.
- **순서는 match 대상만 고른다.** method를 먼저 거르는 규칙과 error 전제는 바꾸지 않았다. Django처럼 경로를 먼저
  고르는 프레임워크에서 405가 날 호출을 뒤 decl에 잇는 거짓 match가 남지만, method가 맞는 후보가 없을 때만 error라서
  거짓 error는 없다. 초안의 "group이 다르거나 order가 없으면 ambiguous"는 유지하되, 근거가 더 약한(조건부·증명 불가)
  단위는 먼저 떨어뜨려 구체성 규칙의 param-to-literal 처리와 같은 방향으로 맞췄다.
- **group은 문서 안에서만 비교한다.** 초안은 group 범위를 정하지 않았다. 문서를 넘어 합치면 모노레포의 두 앱이 같은
  `ROOT_URLCONF` 이름을 쓸 때 다른 앱의 decl이 먼저 등록한 것처럼 보여 거짓 가림 warning이 나므로 막았다. 같은 문서를
  두 번 주면 사실 중복 제거가 한쪽으로 합친다.
- **한 index = 한 등록 = 한 위치.** pythograph는 한 패턴의 method·펼친 템플릿에 같은 index를 준다. 그래서 index의
  전역 유일성 대신 "같은 (group, index)는 같은 `location`"을 검증한다.
- **가림은 두 코드로 나눴다.** 초안은 `route-decl-shadowed` 하나였다. 경로 우선(Django)과 method 우선(Express)
  라우터의 차이를 계약이 싣지 않으므로, 두 모델 모두에서 참인 경로+method 가림만 `route-decl-shadowed`로 하고 경로만
  가린 경우를 `route-decl-path-shadowed`로 분리했다. 둘 다 warning이다(판정이 건전하므로 거짓 가림은 없지만, 가림은
  호출 깨짐이 아니라 죽은 선언의 신호다).
- **suffix 후보에는 순서를 쓰지 않는다.** base가 미상이면 후보들이 같은 요청을 다툰다는 보장이 없다. 어떤 요청도
  받지 못하는 가려진 decl만 뺀다.
- **`diff --http`**: `order` 값은 비교하지 않는다(앞에 등록 하나를 더하면 뒤 index가 모두 바뀐다). 순서 변화는 같은
  호출의 결합 변화(`rebound-route-calls`·`changed-bound-route*`)와 새 surface finding `route-shadowing-changed`로 본다.
  두 시점의 dispatch가 다르면 인벤토리 불일치로 입력 오류다([HTTP-DIFF](HTTP-DIFF.md#등록-순서-registration-order)).

### Phase 7a 결정 (조직 경계)

- **surface는 선언 측 bridge-facts의 부분집합이다.** 새 매칭 규칙을 만들지 않으려고 문서 모양을 거의 그대로 두고, 가져오는 쪽이
  같은 파서로 검증한다. 위치·핸들러 이름·호출·테스트 소스·dynamic 원문·group 이름은 빼고, 핸들러는 불투명 토큰으로 묶는다
  (catch-all 접두사 짝짓기와 핸들러 구분). usr는 게시자가 골랐을 때만 싣는다.
- **한계는 서버·계약 측 공백 접두사만 싣고 기본은 원문을 가린다.** 판정은 닫힌 접두사로만 하므로 원문이 없어도 error 전제는
  같다. 호출 측·체인 전용·모르는 접두사의 한계는 소비자 link 조인에서 서버 문서의 것이 판정에 쓰이지 않으므로 싣지 않는다.
- **continuation은 v1에서 불투명이다.** 게시자의 정방향·DB 분석을 실으면 비공개 원칙이 무너지고 소비자가 그 revision 일치를
  증명할 수 없다. trace는 `server-surface-opaque`로 멈춘다.
- **서명 없는 무결성**: 내용 digest(정규 JSON SHA-256)와 소비자가 고정한 파일 sha256. 진위는 배포 채널이 맡는다.
- **library id는 선언으로만 맞춘다**(`shared`·`symbol-map`). 선언이 틀려 하나도 맞지 않으면 `library-ids-unmatched`, root로 받지
  않은 id는 `library-continuation-unrooted`다. root-not-found는 생산자가 밝힌 "노드 없음"이라 개수만 싣는다. v1은 한 단계만 잇는다.

### Phase 7 결정 (upstream route, root-not-found, go·rust http, Spring 결합)

- **go·rust http는 `route-decl`만(Phase 8에서 `route-call`도 열었다).** 서버 route 생산자(gartograph·rustograph)를 받기 위해
  target `http`와 `route-decl`을 열었다. `route-call`은 python과 같은 이유로 보류한다 — 두 생산자 모두 클라이언트 호출을 내지 않고, 그 결합 규칙의
  url-compose 벡터도 없다.
- **Spring 결합은 다섯 번째 갈래다.** kartograph가 Spring Framework 6.2.19·Boot 3.5.16 소스와 합성 앱 오라클(32개 호출 일치)로
  확인한 `DefaultUriBuilderFactory`·`rootUri`·`@HttpExchange` 결합을 [HTTP-WRAPPERS](HTTP-WRAPPERS.md#base-결합)에 적고
  url-compose 벡터(`producer:kartograph`)로 고정했다. 다른 JVM 생산자가 같은 라이브러리를 읽을 때 해석이 갈리지 않게 한다.
- **trace의 upstream route와 root 단위 root-not-found**는 [TRACE](TRACE.md#upstream-route-호출-member-자신의-route)·
  [TRACE](TRACE.md#root-not-found는-root-단위)에 적었다. 교환 형식은 바뀌지 않고 LANGUAGE-TRAVERSAL에 root-not-found가
  요청 root만의 사유라는 생산자 보장을 명시했다.

### Phase 8 결정 (dynamic 선언 스코프, python·go·rust route-call)

- **스코프는 한계가 아니라 사실에 싣는다.** `unjoined-dynamic-routes`는 소비자가 사실에서 센 값이라 생산자 한계의 스코프로는
  좁힐 수 없다(소비자 계수는 문구가 아니라 사실로 판정한다). 그래서 dynamic decl·contract에 `dynamicScope`를 두고, 같은 원인의
  생산자 한계는 기존 `limitationScopes`로 따로 좁힌다. 한쪽만 좁히면 다른 쪽이 여전히 문서 전체의 공백이다.
- **limitation 스코프와 같은 모양·비교를 쓴다.** 새 비교 규칙을 만들면 생산자마다 해석이 갈린다. 다른 점은 사실과의 관계
  규칙 둘(`methods`는 `ANY` decl 전용, base 앵커는 root 기준 원소 금지)과, 스코프를 실은 선언은 자기 method로도 좁힌다는 것이다.
- **스코프 없는 dynamic 선언은 그대로 scope 전체의 공백이다.** 옛 생산자 문서의 판정이 바뀌지 않는다. 이전 isthmus는
  정의되지 않은 route 필드를 버리므로 새 문서의 dynamic 선언을 스코프 없는 공백으로 읽는다 — 좁히지 못할 뿐 거짓 error는 없다.
- **python·go·rust `route-call`을 연다.** 보류 사유였던 결합 규칙을 각 라이브러리의 공식 소스와 실행 기록으로 확인해
  [HTTP-WRAPPERS](HTTP-WRAPPERS.md#go-rust-python-클라이언트)에 결합 방식 이름(`rfc3986`·`go-join-path`·`resty-base-url`·
  `httpx-base-url`·`aiohttp-base-url`)으로 적고 url-compose 벡터(`producer:<이름>`)로 고정했다. isthmus 매칭·귀속·심각도에는
  플랫폼별 분기가 없다 — 받은 템플릿만 본다. 이름을 붙인 이유는 같은 "base URL"이라도 라이브러리마다 앞 `/`·끝 `/`·점 세그먼트·
  `//` 처리가 달라(`…/api` + `/users`가 Go `ResolveReference`와 aiohttp는 `/users`, `JoinPath`·resty·httpx는 `/api/users`) 생산자가
  라이브러리 이름이 아니라 방식 이름으로 같은 규칙을 공유하게 하기 위해서다.
- **trace upstream 전이 추적은 교환 형식을 바꾸지 않는다.** `upstreamDepth`는 trace context·CLI 선택이고 출력 모양만 더한다
  ([TRACE](TRACE.md#전이-추적-upstreamdepth)).
- **trace는 선언 없는 route 선택에만 쓴다.** 정적으로 match된 호출에 dynamic 선언이 겹쳐도 그 호출이 선택한 route를 부른다는
  근거는 그대로라 체인을 바꾸지 않고, 선언이 없어 체인을 만들지 못한 선택에서만 "dynamic 선언이 받을 수 있음"을 gap으로 밝힌다.

### 미결 항목

- `authority`의 기본 포트 정규화.
- workspace 매니페스트(check·query)의 구현 시점 세부 규칙.
- 경로 우선·method 우선 등록 순서를 문서가 선언하는 필드(있으면 `route-decl-path-shadowed`를 확정 가림으로 올리고
  Django의 405 호출을 method 불일치로 판정할 수 있다).
- 빈 값 변형 decl을 미호출·드리프트 진단에서 원본과 묶는 표식(catch-all 접두사 decl의 `catchAllPrefix`와 같은 역할).
- `docs/limitation-prefixes.json` 추출.
