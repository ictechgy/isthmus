# route 단위 영향 추적 (`isthmus trace`)

_기록: 2026-09-27 · 상태: 개발 중(Phase 3 소비자 — 단일 project와 workspace) · [API 변경 영향 계획](API-IMPACT-PLAN.md)_

```bash
isthmus trace trace-context.json [--strict] [--compact] [--max-chains <1..1000>] [--max-rows <1..10000>] [--upstream-depth <1..8>]
node scripts/capture-trace.mjs capture.json   # 생산자 실행부터 context·trace까지 한 번에(아래 capture 절)
```

한 project — 또는 서버와 클라이언트가 다른 저장소에 있는 workspace의 여러 member — 의 bridge-facts(http·
persistence)와 생산자 순회([`language-traversal` v1](LANGUAGE-TRAVERSAL.md) 또는 옛 형식)를 받아 route 단위
영향 후보를 경로 증거와 함께 잇는다. "이 API를 바꾸면 이 테이블들과 이 클라이언트 호출부, 그리고 그 호출부를
쓰는 클라이언트 코드가 영향받는다"를 한 명령으로 보여 주는 것이 목표다. 제품은 JSON만 읽고 생산자를
실행하지 않는다. 결과는 항상 `complete: false`이고, 끊긴 곳은 `gaps`로만 보고한다. **gap이나 빈 목록은
"닿지 않는다"의 증거가 아니다.** 요청·응답 본문 필드, query 파라미터, 헤더 호환성은 판정하지 않는다
(`scope.fieldCompatibility`·`scope.queryAndHeaders`가 `not-assessed`).

세 방향을 지원한다.

- **route 선택**: route-decl → 핸들러 usr → 정방향 순회(`forward`)의 도달 집합과 핸들러 자신 →
  그 usr를 `symbol.usr`로 가진 relation-use → persistence 조인 → relation-decl VertexId →
  schemagraph 의존자(`db-dependents`). 그리고 route → 귀속된 route-call → 호출을 감싼 심볼의
  클라이언트 역방향 순회(`reverse`) → 그 도달이 호출 member 자신의 route 핸들러에 닿으면 그 route
  ([upstream route](#upstream-route-호출-member-자신의-route), 기본 한 단계, `upstreamDepth`로 최대 8단계).
- **relation·심볼 선택**: relation-use를 감싼 심볼(또는 선택한 심볼) → 역방향 순회 → route-decl
  핸들러 → route → 클라이언트. relation 선택은 그 relation의 VertexId 의존자도 싣는다.
- **파일 선택**: 파일에 놓인 심볼(분석 위치, 없으면 사실 위치) → 심볼 선택과 같은 역방향 체인. 파일에 놓인
  relation-use는 hop과 DB 의존자로 싣는다([아래](#파일-선택)).

### 페이지·서버 액션의 영향

relation·심볼·파일 선택의 역방향 분석이 [`symbol.entries`](LANGUAGE-TRAVERSAL.md#선택적-진입점-표식-symbolentries)를
신고하면, 생산자가 표시한 비HTTP 진입점을 `chains[].entryPoints`에 추가한다. 예를 들어 공유 DB 조회 함수를 바꾸면
API의 `routes`·`handlers`와 함께 페이지·서버 액션의 영향 후보를 볼 수 있다. HTTP route를 합성하거나 렌더링 경로를
추측하지 않는다. route 선택과 그 HTTP 호출 hop은 기존 규칙을 유지한다.

각 항목은 `{platform, usr, member?, qualifiedName?, location?, entries, reachedFrom}`이다. `entries`에서
`route-handler`는 제외하며, 같은 member·platform·usr를 합친다. `reachedFrom`은 시작 심볼별 가장 강한 관찰 근거를
보존한다(depth·목격 경로·analysis·근거 등급·다른 root 목격). 선택한 진입점 자신은 depth 0이다. 여러 분석이 부가
이름·위치를 달리 신고하면 결정적 순서로 하나를 고르고, revision 공백은 유지한다.

알려진 HTTP 핸들러나 비HTTP 진입점 어느 쪽에도 닿지 않으면 기존 `non-http-entry` gap을 남긴다. 표식이 없는 예전
순회와 옛 어댑터의 출력·공백은 그대로다. candidate·잘림·stale·분석 없음 공백은 표식이 있어도 유지한다. 빈 목록은
영향 없음의 증거가 아니다. `page`는 페이지 계열 분류이며 전부 RSC라는 뜻이 아니다.

같은 심볼이 `route-handler`와 `scheduled` 등 다른 역할을 함께 가지면 핸들러와 진입점 양쪽에 표시한다.
`summary.evidence`는 간선이나 고유 심볼 수가 아니라 출력 hop별 근거 수이므로 양쪽 도달을 각각 센다.

관찰된 항목이 있을 때만 `entryPoints`와 `summary.entryPoints`를 싣는다. 도달 근거는 `summary.evidence`에도 포함하고,
`--max-rows`는 진입점 목록과 그 `reachedFrom` 목록을 자른 뒤 `truncation.omitted`에 기록한다. 상한 전 요약은 유지한다.
tsograph 역방향 명령에 `--entry-points`를 더하면 사용할 수 있다. **기존 발행 isthmus-cli 0.11.0은 이 선택적 필드를
받지 않으므로 새 소비자 구현을 먼저 사용한다.**

## 입력: `isthmus-trace-context` v1 (단일 project)

```json
{
  "format": "isthmus-trace-context",
  "version": 1,
  "project": "/work/trace-example",
  "revision": "rev-1",
  "documents": ["server.http.json", "server.persistence.json", "db.sql.json", "android.http.json"],
  "analyses": [
    { "id": "server-forward", "platform": "js", "role": "forward", "path": "server-forward.json" },
    { "id": "server-reverse", "platform": "js", "role": "reverse", "path": "server-reverse.json" },
    { "id": "db", "platform": "sql", "role": "db-dependents", "path": "db-dependents.json" },
    { "id": "android-reverse", "platform": "kotlin", "role": "reverse", "path": "android-reverse.json" }
  ],
  "selection": { "routes": [{ "method": "GET", "template": "/api/users/{}" }] }
}
```

- 상대 경로는 **context 파일이 있는 디렉터리** 기준이고 절대 경로는 그대로 쓴다. 모든 문서의
  `project`는 context `project`와 정확히 같아야 한다. 문서는 1~256개, 분석은 0~256개, 입력 텍스트는
  파일당 16Mi·전체 64Mi(UTF-16) 상한이다.
- `documents`: target `http`·`persistence` 문서(사실 0건 `target: null` 문서는 받되 아무것도 잇지
  않는다). bridge target(flutter·react-native·capacitor) 문서와 mixed-targets 입력은 거부한다.
  check와 달리 한쪽 측만 있어도 조인하며, 빠진 측은 gap으로 밝힌다.
- `analyses[].role`: `forward`(dependencies 순회), `reverse`(dependents 순회),
  `db-dependents`(platform `sql` 전용 dependents 순회). 형식은 문서의 표식으로 고른다 —
  `language-traversal` v1, 그리고 역할별 옛 형식([어댑터 표](LANGUAGE-TRAVERSAL.md#옛-형식-어댑터-trace)).
  같은 역할·플랫폼·root id의 분석이 여럿이면 합치고, 같은 정점은 한 근거만 싣는다. `analyses[].platform`은
  `language-traversal`의 platform(dart·swift·kotlin·js·go·rust·python·sql)이다. python(pythograph)의 forward·reverse는
  `language-traversal` v1로만 받는다(옛 형식 어댑터가 없다).
- `revision`(선택): 분석의 `revision`과 비교한다. 다르면 `stale-analysis`, 분석에 없으면
  `analysis-revision-unknown`이다. context에 없으면 분석끼리 다를 때 `stale-analysis`, 일부 분석에만
  revision이 있으면 없는 쪽이 `analysis-revision-unknown`이다. 같은
  플랫폼 분석의 `graphRevision`이 다르면 역시 `stale-analysis`다.
- `selection`: 정확히 하나. 목록은 1~1,000개이고 중복은 거부한다.
  - `routes: [{method, template, scope?}]` — method는 동사 또는 `ANY`, template은 정규 경로 템플릿
    (다시 정규화하지 않는다). check·query와 같이 **정확히 같은 선언 측 키**만 찾는다. scope를 생략하면
    그 키가 있는 모든 scope다.
  - `relations: [name]` — `query relation:`과 같은 해석(한정 이름 정확, 비한정은 마지막 세그먼트가
    유일할 때만). 모호하면 추측하지 않는다.
  - `symbols: [{platform, usr}]` — 언어 심볼(sql 제외)에서 역방향으로 route를 찾는다.
  - `files: [path]` — 사실 위치와 같은 project 상대 경로([파일 선택](#파일-선택)).
- `analyses[].precomputed`(선택): 다른 곳에서 미리 계산해 내려받은 artifact다([사전 계산 분석](#사전-계산-분석)).
- `fileSymbols`(선택, 파일 선택 전용): `[{path, platform, usrs}]`(workspace는 `member`도) — 선택한 파일에 생산자 심볼
  목록이 놓은 심볼이다. capture가 채운다([2단계 수집](#파일-선택의-2단계-수집)). 선택하지 않은 파일, sql platform,
  (member, path, platform) 중복, 항목당 usr 1~10,000개(중복 없음)·전체 100,000개를 벗어나면 입력 오류다.
- `upstreamDepth`(선택, 1..8 정수, workspace context도 같다): upstream route를 몇 단계까지 따라갈지다. 생략하면 1(한 단계)이고
  CLI `--upstream-depth`(MCP `upstreamDepth`)가 있으면 그 값이 우선한다. 범위 밖이면 입력 오류(CLI 값이면 사용 오류 64)다
  ([전이 추적](#전이-추적-upstreamdepth)).
- 맨 `format: "isthmus-workspace"` 매니페스트는 원인 문구와 함께 거부한다. 매니페스트의 member·link를 아래
  workspace context로 옮기고 member별 `analyses`와 `selection`을 더한다.

## 입력: workspace (저장소가 나뉜 서버·클라이언트)

```json
{
  "format": "isthmus-trace-context",
  "version": 1,
  "members": [
    { "name": "server", "project": "/work/example-server", "revision": "srv-7f3c2a1",
      "catalog": { "graphSha": "<schemagraph graph.json sha256>", "source": "server/migrations" },
      "documents": ["server/server.http.json", "server/server.persistence.json", "server/db.sql.json"],
      "analyses": [
        { "id": "server-forward", "platform": "js", "role": "forward", "path": "server/server-forward.json" },
        { "id": "server-reverse", "platform": "js", "role": "reverse", "path": "server/server-reverse.json" },
        { "id": "server-db", "platform": "sql", "role": "db-dependents", "path": "server/db-dependents.json" }
      ] },
    { "name": "server-spec", "project": "/work/example-server", "revision": "srv-7f3c2a1",
      "documents": ["server/api.openapi.json"] },
    { "name": "client", "project": "/work/example-client", "revision": "cli-41d9e0b",
      "documents": ["client/android.http.json", "client/ios.http.json"],
      "analyses": [
        { "id": "android-reverse", "platform": "kotlin", "role": "reverse", "path": "client/android-reverse.json" },
        { "id": "ios-reverse", "platform": "swift", "role": "reverse", "path": "client/ios-reverse.change-impact.json",
          "precomputed": { "sha256": "<artifact sha256>", "revision": "cli-41d9e0b", "generatedAt": "2026-09-26T21:00:00Z" } }
      ] }
  ],
  "links": [
    { "name": "mobile->api", "client": "client", "server": "server",
      "match": { "hosts": ["api.example.com"], "services": ["example-api"], "baseRefs": [{ "ref": "kt:NetworkModule.baseUrl" }] },
      "contract": { "member": "server-spec", "documents": ["server/api.openapi.json"], "authoritative": true } }
  ],
  "selection": { "routes": [{ "method": "GET", "template": "/api/orders/{}" }] }
}
```

전체 합성 예제는 `fixtures/trace-workspace/`(서버 저장소 `server/`, 클라이언트 저장소 `client/`)에 있다.

- **형식 결정 — v1 추가 필드.** `members`·`links`는 단일 project 필드(`project`·`revision`·`documents`·
  `analyses`)와 **서로 배타적인** 추가 필드다. 섞으면 원인 문구와 함께 거부한다. v2를 만들지 않은 이유: 옛
  isthmus는 모르는 context 필드를 거부하므로 workspace context를 단일 project로 조용히 오독할 수 없고(버전을
  올려 얻는 성질을 이미 가진다), 단일 project context와 그 출력은 바이트 단위로 그대로라 옮길 것이 없다.
  단일 project를 workspace로 옮기려면 `project`·`revision`·`documents`·`analyses`를 member 하나로 옮기고
  link를 선언한다.
- **모양 재사용.** member·link는 [GRAPH-EXCHANGE의 `isthmus-workspace` 초안](GRAPH-EXCHANGE.md#다중-저장소-workspace-매니페스트-예외)을
  그대로 쓰고 member에 `analyses`를 더했다. link 이름이 route scope(진단 신원의 `scope`)가 된다.
- **member**: `name`(유일), `project`, `revision`(필수 — member 사이에는 context revision이 없으므로 분석 신선도를
  member마다 검사하려면 있어야 한다), `documents`(1개 이상), `analyses`(선택), `catalog`(선택, `graphSha`·
  `source`). member는 1~64개, 문서·분석 경로는 workspace 전체에서 유일하고 합계 256개 이하, 분석 id도 전체에서
  유일하다. 두 member가 같은 project를 공유할 수 있다(예: 같은 서버 저장소의 스펙만 담은 member, 릴리스 태그
  worktree의 구버전 클라이언트). 각 문서의 `project`는 자기 member의 `project`와 같아야 하고(아니면 종료 코드 2),
  분석의 `project`도 member와 같아야 한다.
- **link**: `name`(유일), `client`·`server`(member 이름), `match`(필수), `contract`(선택). link는 0~256개다.
  - `match`는 `hosts`(route-call `authority`와 같은 소문자 `host[:port]` 문법), `services`(유효 service),
    `baseRefs: [{ref}]` 중 하나 이상에 항목이 있어야 한다. 호출은 하나라도 맞으면 그 link에 귀속되고, 아니면
    개수만 센다(`unattributed-calls-omitted`). host 휴리스틱은 쓰지 않는다. 초안의 `interfaces`와
    `baseRefs[].pathPrefix`(declared-base 승격)는 아직 구현하지 않아 **거부**한다(조용히 무시하지 않는다).
  - 선언 측은 server member의 http 문서, 호출 측은 client member의 http 문서다(문서 신원으로 정한다). link 하나가
    scope 하나다.
  - **서비스 범위**: `match.services`가 있으면 선언 측 선언 중 그 서비스(유효 service)의 것만 잇고, 다른 서비스로
    확정된 호출은 host·baseRef가 맞아도 귀속하지 않는다. service 없는 호출은 선언 측에 좁힌 범위 밖의 서비스가 없을
    때만 host·baseRef로 귀속하고, 그런 서비스가 있으면 귀속하지 않고 `link-service-ambiguous`를 남긴다. 선언 측이
    서비스를 하나도 밝히지 않았으면(단일 서비스) 이름 없는 선언도 잇고, 이름 있는 선언과 섞인 이름 없는 선언은 빼고
    `link-service-ambiguous`를 남긴다. `match.services`가 없는데 선언 측 서비스 신원(이름 없음 포함)이 둘 이상이면
    다른 서비스의 선언에 조용히 잇지 않도록 선언을 하나도 잇지 않고 `link-service-ambiguous`를 남긴다. `diff --http`는
    테스트 소스 선언을 뺀 뒤 이 규칙을 적용하므로 테스트 전용 서비스는 범위를 바꾸지 않는다.
  - `contract: {member, documents, authoritative?}`: `documents`는 그 member의 문서 중 openapi 문서다(아니면
    종료 코드 2). contract가 있으면 server member의 openapi 문서는 그 link에서 빼고 계약 끝점은 contract
    member에서만 온다. contract가 없으면 server member의 openapi 문서가 계약이다. `authoritative`는 되싣기만
    하고 trace 판정에는 쓰지 않는다(check용 선언).
- **조인 경계**: persistence 조인과 언어 순회(분석)는 member 안에서만 잇는다 — 클라이언트 로컬 DB와 서버 DB가
  섞이지 않는다. http는 link에 선언된 쌍에서만 잇는다. 체인 키는 `[member, platform, id]`다. 그래서 호출부의
  클라이언트 영향은 client member의 역방향 분석에서만, 핸들러의 정방향 도달과 DB 의존자는 server member의
  분석에서만 찾는다.
- **revision 검사**: 분석 revision을 그 member의 `revision`과 비교한다. 다르면 `stale-analysis`, 분석에 없으면
  `analysis-revision-unknown`이다. member 사이에서는 비교하지 않는다(저장소가 다르면 revision도 다르다). 같은
  member·플랫폼 분석의 `graphRevision`이 다르면 `stale-analysis`다. member `catalog.graphSha`가 있으면 그
  member의 sql 분석은 소스 revision 대신 `graphRevision`을 그 값과 비교한다(다르면 `stale-analysis`, 없으면
  `analysis-revision-unknown`). 새 코드(`analysis-revision-mismatch`)를 만들지 않은 이유: 뜻이 `stale-analysis`와
  같고, 기존 소비자가 쓰는 코드를 둘로 나누지 않기 위해서다. 출력 gap의 `member`가 어느 기준과 비교했는지 밝힌다.
- **선택**: `routes`의 `scope`는 link 이름이다(생략하면 모든 link). persistence가 member 밖으로 나가지 않으므로
  `relations: [{member, name}]`, `symbols: [{member, platform, usr}]`, `files: [{member, path}]`처럼 member를
  밝혀야 한다. 단일 project context는 member를 받지 않는다.
- bridge-facts 문서에는 revision 필드가 없어 문서의 신선도는 검사하지 못한다. link 조인의 문서 `generatedAt`이
  하루 넘게 벌어지면 조인 한계 `input-freshness`(link 출처)로만 보인다.
- **surface member**(`{name, surface: {path, sha256}}`): 다른 조직이 게시한 [`isthmus-http-surface`](HTTP-SURFACE.md)
  artifact를 link의 server·contract로 가져온다. CLI가 파일 sha256을 대조하고(다르면 2) digest·계약을 검증한다. 그 route는
  핸들러·DB hop이 게시되지 않아 `server-surface-opaque` gap에서 멈춘다([HTTP-SURFACE](HTTP-SURFACE.md#trace)). surface
  member에는 project·revision·문서·분석이 없고, 선택·`fileSymbols`·library가 가리킬 수 없다.
- **`libraries`**(선택): 공유 SDK 저장소(provider member)를 쓰는 앱(consumer member)의 선언이다([아래](#library-공유-sdk-저장소)).
  consumer member는 bridge-facts 문서 없이 역방향 분석만 가질 수 있다(`documents: []`는 library consumer에만 허용).

### library (공유 SDK 저장소)

여러 앱이 쓰는 사내 API 클라이언트 라이브러리(Kotlin·Swift·TS SDK)는 route-call을 **SDK 저장소**에 담는다. 그 SDK member는
여느 client member처럼 link에 귀속되고, trace는 SDK 호출부의 역방향 영향(SDK 심볼)에서 **앱 저장소의 역방향 분석**으로 이어
간다 — "이 API를 바꾸면 SDK의 이 호출부, 그리고 그 SDK 함수를 부르는 앱 A·B의 코드가 영향받는다".

```jsonc
"libraries": [
  { "name": "app-a<-sdk", "consumer": "app-a", "provider": "sdk", "ids": "shared",
    "publicSymbols": ["kt:com.example.sdk.OrdersSdk#order(String)", "kt:com.example.sdk.OrdersSdk#placeOrder(Order)"] },
  { "name": "app-b<-sdk", "consumer": "app-b", "provider": "sdk", "ids": "symbol-map",
    "symbolMap": [{ "provider": "kt:com.example.sdk.OrdersSdk#order(String)", "consumer": "kt:shaded.orders.OrdersSdk#order(String)" }] }
]
```

**id 연속성.** 앱 분석이 SDK 심볼에 주는 id(외부 의존성 심볼의 id)와 SDK member 분석이 자기 심볼에 주는 id가 같다는 보장은
없다. Swift USR·JVM 기술자처럼 모듈과 시그니처로 정해지는 id는 같을 수 있지만, 파일 경로 기반 id(`node_modules/…` 대
`src/…`)나 재배치·난독화된 패키지는 다르다. 그래서 isthmus는 id를 **추측해 맞추지 않고** 선언을 요구한다.

- `ids: "shared"`: 사용자가 "같은 생산자가 두 저장소에서 SDK 심볼에 같은 id를 준다"고 선언한다. 문자열이 정확히 같을 때만
  잇는다. 선택 `publicSymbols`는 앱이 부를 수 있는 SDK 공개 API id다 — 있으면 그 id에서만 잇고, 없으면 호출에서 닿은 모든 SDK
  id(호출을 감싼 심볼 포함)를 후보로 본다. SDK 내부 심볼은 앱 분석의 root가 아니므로, 공개 API를 밝히지 않으면 아래
  `library-continuation-unrooted`가 나기 쉽다.
- `ids: "symbol-map"`: id가 다를 때 사용자가 준 대응표다. 표에 있는 provider id만 잇는다(표가 공개 API다). provider id는
  한 번만 나올 수 있다.
- 생략하거나 다른 값이면 입력 오류다. consumer·provider는 서로 다른 문서 member여야 하고, 한 member가 provider이면서 consumer일
  수 없다 — v1은 library 사슬(SDK가 쓰는 core SDK)을 따라가지 않는다. library는 64개, `symbolMap`·`publicSymbols` 항목은 합계
  100,000개까지다.

**잇는 규칙.** route → 귀속된 SDK 호출 → SDK 역방향 영향(`affected`)은 전과 같다. 호출 member가 provider인 library마다:

1. 후보 = 호출을 감싼 SDK 심볼 + SDK 역방향 영향 심볼. 선언대로 consumer id로 옮긴다(공개 API 밖이면 `notPublic`으로 센다).
2. consumer member의 같은 platform 역방향 분석이 그 id를 root로 받아 **심볼로 찾았으면** 잇는다(`entries`, 앱 영향은 그 root에서
   닿은 정점).
3. root로 받았지만 생산자가 앱 그래프에서 찾지 못했으면(root-not-found — symbol 없는 root) 생산자가 밝힌 "그 노드 없음"이라
   잇지 않고 `notInConsumerGraph`로 센다. gap은 남기지 않는다. root-not-found는 그 root만의 사유라 같은 분석의 찾은 root hop에도
   `analysis-truncated`가 남지 않는다(다른 잘림 사유가 함께 있을 때만 남는다, [root-not-found는 root 단위](#root-not-found는-root-단위)).
4. 어느 분석도 root로 받지 않았으면 앱이 그 SDK 심볼을 부르는지 모르는 곳이라 `library-continuation-unrooted` gap이다.
5. library 전체에서 provider가 아는 SDK id(provider 분석의 root·도달 정점과 route-call usr)를 옮긴 것 중 consumer 분석이 심볼로
   찾은 root가 하나도 없으면 `library-ids-unmatched` gap이다 — `shared` 선언이 틀렸거나 consumer 분석을 SDK id로 root하지 않은
   것이라, 어느 쪽이든 앱 영향이 조용히 빈다. 선택과 무관하게 선언마다 한 번 판정한다.

**선언의 책임.** `shared`는 사용자 선언이다. id가 **전부** 어긋나면 5가 잡지만, 일부만 어긋나면(같은 생산자의 id가 제네릭·
확장 등 일부 심볼에서만 다름) 어긋난 id는 consumer 그래프에 없다고 신고되어(3) 개수로만 남는다 — isthmus는 "앱이 부르지
않음"과 "id가 다름"을 구분할 수 없다. 생산자가 id 안정성을 보장하지 않으면 `symbol-map`을 쓴다.

consumer 분석은 SDK 공개 API id(또는 대응표의 consumer id)를 root로 넘겨 만든다. capture 설정의 `libraries`가 그 root를
provider 순회에서 계산해 넘긴다([capture의 surface와 library](#capture의-surface-member와-library)). 반대 방향
(앱 심볼 → SDK → route) 선택은 v1에 없다 — 앱 심볼의 심볼 선택은 앱 member 안에서 route 핸들러에 닿지 않아 `non-http-entry`다.

### 사전 계산 분석

`analyses[].precomputed: {sha256, revision, generatedAt?}`는 다른 곳(예: iOS 분석을 돌리는 클라이언트 macOS
CI)에서 미리 계산해 내려받은 artifact를 받는다. 단일 project·workspace 모두 쓸 수 있다.

- `sha256`(소문자 hex 64자)은 artifact 파일 바이트의 SHA-256이다. CLI가 읽은 내용과 대조하고 다르면 부분 결과
  없이 종료 코드 2다(다른 빌드의 artifact이거나 내려받다 깨졌다). sha256 없는 증언은 파일과 묶이지 않으므로
  받지 않는다. CLI는 UTF-8로 읽은 내용을 다시 UTF-8로 부호화해 해시한다. JSON 텍스트는 UTF-8이어야 하므로 올바른
  artifact에서는 파일 바이트 해시와 같고, UTF-8이 아닌 바이트가 섞인 파일은 해시가 달라져 항상 2다(안전한 쪽).
- `revision`은 artifact를 만든 쪽이 증언한 소스 revision이다. 분석 문서가 revision을 싣지 않는 옛 형식
  (`change-impact` v1 등)이면 이 증언으로 revision을 비교하고 출력 분석 요약에 `revisionSource: "attested"`를
  단다. 증언은 생산자 신고가 아니므로 **보수적으로** 기준과 같아도 `analysis-revision-unknown`(문구: context가
  증언했고 CLI가 sha256을 대조함)을 남기고, 기준과 다르면 `stale-analysis`다. 그래서 옛 형식 artifact를 쓴
  trace는 `--strict`에서 1이다 — 생산자가 revision을 싣는 `language-traversal` v1 artifact를 쓰면 gap이 없다.
  문서가 revision을 싣는데 증언과 다르면 입력 오류(종료 코드 2)다.
- `generatedAt`은 정보용으로 분석 요약에 되싣는다.
- 옛 cartograph `change-impact`는 절대 경로 위치를 project 기준으로 되돌린다. CI checkout 경로가 member
  `project`와 다르면 위치가 빠지고 `cartograph-location-outside-project:` 분석 한계가 남는다.

### 파일 선택

파일 선택은 **파일 단위 과대 근사**다. 바뀐 줄을 모르므로 파일에 놓인 모든 심볼을 바뀐 것으로 본다.

- 심볼: 그 member(단일 project면 전체)의 언어 분석(sql 제외)이 이 파일에 위치시킨 root·도달 심볼, context
  `fileSymbols`가 이 파일에 놓은 심볼(생산자 목록 — 분석 위치와 같은 근거로 본다), 그리고 이 파일에 위치한 bridge
  사실(route-decl·route-call·relation-use, sql·openapi 제외)의 `symbol.usr`(**사실 위치 fallback**)다. 이 심볼들로
  심볼 선택과 같은 역방향 체인을 만든다. 핸들러가 파일에 있으면 그 route도 잇는다. 알림 문구는 `fileSymbols`가 더한
  수를 따로 센다. 역방향 분석이 그 심볼을 root로 받지 않았으면 조용히 비우지 않고 `analysis-missing`이다.
- 파일에 놓인 relation-use는 hop(도달 근거 없음)과 VertexId 의존자로 싣는다. dynamic 사용은 hop이 아니라 gap이다.
- 무엇이든 찾으면 항상 **알림** `file-selection-coarse`를 남긴다(아래 [gap과 알림](#gap과-알림)). 과대 근사는 영향을
  숨기지 않으므로 `--strict`를 실패시키지 않는다.
- 분석도 `fileSymbols`도 이 파일에 심볼을 하나도 두지 않아 사실 위치로만 대신했으면 gap `file-selection-fact-fallback`을 남긴다.
  이쪽은 사실 없는 심볼이 빠져 **영향을 숨길 수 있으므로** 알림이 아니라 gap이다. 아무것도 찾지 못하면 체인 없이
  gap `file-without-symbols`다.
- 클라이언트 파일을 고르면 그 심볼에서 서버 핸들러에 닿지 않으므로 `non-http-entry`가 남는다(클라이언트 member가 자기 route도
  선언했고 그 핸들러에 닿으면 `route-decl-unlinked` — 아래 upstream route 절). 파일 선택은 서버 변경 영향용이며, 클라이언트
  내부 영향은 호출부의 `affected`로 본다.

### upstream route (호출 member 자신의 route)

서비스 A가 B를 부르면서 자기 route도 가질 때(A는 B link의 client이자 자기 route의 server), B route에서 시작한 체인은 A의 호출
지점과 그 역방향 도달(`affected`)까지 간다. 그 도달 심볼이 **A 자신의 route-decl 핸들러 usr와 정확히 같으면** 그 route를 호출
hop의 `upstreamRoutes`에 싣는다 — B의 변경이 A의 어떤 API로 드러나는지다(예: B `GET /api/users/{}` → A `UserGateway.fetchUser` →
`OrderService.describe` → `OrdersController.order`가 A `GET /orders/{}`의 핸들러).

- **보수적 일치**: 같은 member·같은 platform 안의 정확한 usr 일치만 쓴다. 호출을 감싼 심볼 자신(depth 0)과 그 역방향 도달 정점이
  후보다. 이름·경로로 추측하지 않고 다른 member의 핸들러와는 잇지 않는다. library consumer hop도 같은 규칙으로 consumer member의
  route를 싣는다(consumer root는 SDK 심볼 id라 도달 정점만 본다).
- **모양**: `{method, template, member?, handler: {platform, usr, qualifiedName?}, depth, declarations, scopes}`. 도달 근거(path·
  등급·목격)는 같은 hop `affected`의 그 핸들러 행이다. `scopes`는 이 route를 server 선언으로 잇는 link 이름(단일 project면 service
  scope)이고, 선언은 link가 잇는 decl과 link 없는 자기 decl 모두에서 모은다. `summary.upstreamRoutes`가 hop별 수를 센다.
- **기본 한 단계(v1 동작)**: `upstreamDepth`가 1(기본)이면 upstream route의 호출자로는 올라가지 않는다. 멈춘 곳을
  gap으로 밝힌다: `scopes`가 있으면 scope마다 `upstream-route-callers-not-followed`(`route`에 그 scope 키 — 그 route를 선택하면
  이어 간다), 비었으면 어떤 link도 이 member를 server로 잇지 않아 호출자를 모르므로 `route-decl-unlinked`다. 이 체인이 이미
  싣는 route(재귀 호출 — 선택한 route의 다른 scope 포함)가 upstream이면 그 호출자가 이미 체인에 있어 gap을 만들지 않는다.

#### 전이 추적 (`upstreamDepth`)

`upstreamDepth` N(2..8)이면 upstream route를 N단계까지 따라간다(opt-in — 기본 1의 출력은 v1과 바이트가 같다). 선택한 route의
호출 hop이 1단계이고, 그 호출에서 닿은 upstream route의 호출자가 2단계, 그 호출자에서 닿은 upstream route의 호출자가 3단계다.
예: D `GET /d/items/{}` ← C 호출(`c.fetchItem`) → C `GET /c/items/{}` ← B 호출 → B `GET /b/view/{}` ← A 호출 → A `POST /a/page`.

- **따라가기**: 단계 L의 호출 hop에서 닿은 upstream route는, L < N이면 그 route를 server 선언으로 잇는 scope(link)마다 route
  선택과 같은 규칙으로 route hop을 만들어(그 scope의 귀속 호출 중 이 route에 match된 것, 테스트 소스 제외) upstream route의
  `callers: [{scope, calls}]`에 싣는다. `calls`는 선택한 route의 `calls`와 같은 모양(`affected`·`upstreamRoutes`·`consumers`)이라
  다음 단계가 같은 식으로 이어진다. 호출이 없어도 따라갔으면 빈 `calls`를 싣고, route hop의 scope 공백(`http-clients-unscanned`·
  `unattributed-calls-omitted`·`dynamic-route-calls`·`ambiguous-route-call`·`test-source-omitted`)은 그 upstream route 키로 남는다.
  library consumer hop의 upstream route도 같은 규칙으로 따라간다.
- **순환**: 방문 집합은 경로의 조상 키 (member, scope, method, template)다 — 선택한 route(모든 scope)와 이 경로에서 이미 따라간
  upstream route. upstream route가 조상이면 따라가지 않고(그 호출자는 체인 앞쪽에 이미 있다) 알림 `upstream-route-cycle`을
  남긴다. 알림이라 `--strict`를 실패시키지 않는다. 조상은 경로마다 따로 본다 — 두 갈래가 같은 route에 닿으면 각 갈래에서
  따라간다(아래 상한이 전체 크기를 묶는다).
- **멈춤**: L = N이면 `upstream-route-callers-not-followed`(깊이에 멈췄다는 문구)다. 체인마다 따라간 단계(2단계 이상)의 호출 hop과
  그 `affected`를 합쳐 10,000행까지 싣고, 다 쓰면 남은 upstream route는 같은 코드(상한에 멈췄다는 문구)로 멈춘다. 1단계 호출
  hop은 상한을 쓰지 않는다(v1과 같다). 보고서 전체 1,000,000항목 상한은 그대로다.
- **순서**: upstream route는 (template, method, platform, 핸들러) 순, scope는 이름 순, 호출 hop은 끝점 순으로 깊이 우선으로
  만든다. 행 상한도 이 순서로 쓰므로 같은 입력이면 같은 곳에서 멈춘다.
- **요약·출력**: `summary.calls`·`clientSymbols`·`upstreamRoutes`·`evidence`는 따라간 호출 hop까지 센다. 2 이상이면 보고서에
  `upstreamDepth`를 싣는다. `--max-rows`는 `callers`와 그 `calls`(와 그 아래 목록)도 목록마다 자른다.
- **link 없는 자기 route**: 어떤 link도 server로 잇지 않은 member의 선언 문서에서 핸들러 usr가 있는 정적 route-decl을 이 판정에
  쓴다. 역방향 선택(relation·심볼·파일)이 그런 핸들러에 닿으면 `non-http-entry` 대신 `route-decl-unlinked`, route 선택(scope
  미지정)이 그런 route와 정확히 같으면 `route-without-decl` 대신 member마다 `route-decl-unlinked`다. 그래서 member 단위
  `http-member-unlinked`(server 측)는 체인이 따라갈 수 없는 선언(contract, usr 없는·dynamic route-decl)을 담은 문서에만 남는다.

## 출력: `isthmus-trace` v1

모든 출력은 알림 목록 `notices`와 `summary.notices`를 싣는다([gap과 알림](#gap과-알림)). workspace 출력은 아래
모양에 다음을 더한다(단일 project 출력의 나머지 필드는 그대로다): 최상위 `project`·`revision` 대신
`workspace: {members: [{name, project, revision, catalog?}], links: [{name, client, server, match, contract?:
{member, authoritative?}}]}`(문서 경로는 싣지 않는다), 모든 끝점(`declarations`·`contracts`·`calls[].call`·`use`·
`decls`)과 `handlers[]`·`database[]`·`affected[]`·gap의 `member`, 분석 요약의 `member`, 조인 한계의 출처
(`member` 또는 `link`). 사전 계산 분석 요약은 `precomputed`와(증언 revision을 썼으면) `revisionSource: "attested"`를
싣는다. 파일 선택 체인의 selector는 `{file, member?}`, workspace relation 선택은 `{relation, member}`다.

```jsonc
{
  "format": "isthmus-trace", "version": 1, "project": "/work/trace-example", "revision": "rev-1",
  "complete": false,
  "scope": { "granularity": "route", "fieldCompatibility": "not-assessed", "queryAndHeaders": "not-assessed" },
  "selection": { "routes": [{ "method": "GET", "template": "/api/users/{}" }] },
  "chains": [{
    "selector": { "route": { "method": "GET", "template": "/api/users/{}" } },
    "routes": [{ "scope": "default", "method": "GET", "template": "/api/users/{}",
      "declarations": [ /* route-decl 끝점: platform·location·symbol·route */ ], "contracts": [],
      "calls": [{ "call": { /* route-call 끝점 */ }, "side": "decl", "quality": "exact",
        "affected": [{ "platform": "kotlin", "usr": "kt:UsersRepository.load", "analysis": "android-reverse",
                       "depth": 1, "path": ["kt:UsersApi.get", "kt:UsersRepository.load"], "evidence": "unassessed" }] }] }],
    "handlers": [{ "platform": "js", "usr": "ts:api/users.get", "qualifiedName": "users.get",
                   "routes": [{ "scope": "default", "method": "GET", "template": "/api/users/{}" }], "reachedFrom": [] }],
    "relationUses": [{ "use": { /* relation-use 끝점 */ }, "relation": "users",
      "resolved": { "relation": "main.users" }, "decls": [ /* relation-decl 끝점 */ ],
      "reachedFrom": [{ "from": "ts:api/users.get", "analysis": "server-forward", "depth": 2, "evidence": "bound",
                        "path": ["ts:api/users.get", "ts:service/users.load", "ts:repo/users.findById"] }] }],
    "database": [{ "vertex": "main.users", "dependents": [{ "platform": "sql", "usr": "main.active_users",
      "kind": "view", "analysis": "db", "depth": 1, "path": ["main.users", "main.active_users"], "evidence": "direct" }] }]
  }],
  "gaps": [],
  "notices": [],
  "limitations": [ /* 조인 한계(check와 같은 모양 — http 스코프는 routeScope) */ ],
  "analysisLimitations": [{ "analysis": "…", "message": "…" }],
  "analyses": [{ "id": "db", "platform": "sql", "role": "db-dependents", "source": "language-traversal",
                 "direction": "dependents", "tool": { "…": "…" }, "revision": "rev-1", "graphRevision": "catalog-1",
                 "truncated": false, "rootsTruncated": false, "rootProvenance": "complete",
                 "evidenceReported": false, "unresolvedCallsReported": false, "roots": 2, "reached": 2 }],
  "summary": { "chains": 1, "routes": 1, "handlers": 1, "relationUses": 2, "databaseVertices": 2,
               "databaseDependents": 3, "calls": 1, "clientSymbols": 2, "upstreamRoutes": 0, "gaps": 0, "notices": 0,
               "evidence": { "direct": 3, "bound": 2, "candidate": 0, "unassessed": 2 } }
}
```

- **library 연속(`calls[].consumers`)**: 호출 member가 library provider일 때만 호출 hop에 consumer 앱마다
  `{library, member, ids, entries: [{provider, consumer}], notInConsumerGraph, notPublic?, affected}`를 싣는다. `entries`는 실제로
  이어 간 (SDK id, 앱 root id) 쌍이고, `affected`는 앱 member 분석의 도달 정점이다(경로는 앱 root id부터). `notPublic`은 공개
  API를 선언한 library(`publicSymbols`·`symbolMap`)에만 있다. consumer 영향은 `summary.clientSymbols`·`summary.evidence`에 함께
  세고, candidate 근거는 `library`를 밝힌 `candidate-dispatch` gap을 남긴다. workspace 요약에는 선언이 있을 때만
  `libraries: [{name, consumer, provider, ids, publicSymbols?, symbolMapEntries?}]`(목록은 개수만)가 실린다.
- **surface member 끝점**: 가져온 선언 끝점은 `location`이 없고, 게시자가 usr를 공개했을 때만 `symbol`(`qualifiedName`도 usr
  값)을 싣는다. workspace 요약의 surface member는 `{name, surface: {name, revision, sha256, privacy}}`다.
- 끝점(`declarations`·`calls[].call`·`use`·`decls`)은 `check --pairs`와 같은 투영(platform·
  location·symbol·route)이다. 모든 id는 생산자가 준 문자열이다. 체인 키는 `[platform, id]`이며
  다른 생산자의 id를 섞지 않는다.
- `path`·`depth`는 생산자의 via 목격을 따른다. 목격 경로가 이 hop의 시작 root가 아닌 다른 root에서
  시작하면 `witnessRoot`를 싣는다 — 그때 depth·path는 그 root 기준이고, 시작 root에서의 거리는 depth
  이상이라는 것만 안다(경로를 지어내지 않는다). 같은 정점에 근거가 여럿이면 더 강한 근거 등급(direct,
  bound, candidate, unassessed 순), 시작 root 자신의 경로, depth, 분석 id 순으로 하나만 싣는다 — 한 분석이라도
  더 강한 근거로 닿으면 그 hop은 약한 근거에만 기대지 않기 때문이다.
- root 항목의 via 목격이 그 root 자신으로 돌아오면(순환) 돌아오기 직전까지의 경로만 싣고
  `witnessPartial: true`를 단다(`witnessRoot`는 싣지 않는다). depth는 생산자 값을 그대로 쓴다.
- 순회에서 다른 root에서 닿은 root 항목도 도달 정점으로 쓴다. 그래서 테이블 A의 DB 의존자에는 B가
  함께 root로 주어졌어도 B가 실린다. B 너머의 정점은 B에서 시작하는 목격 경로와 `witnessRoot: B`를 싣는다.
- **근거 등급**: 모든 도달 근거(`relationUses[].reachedFrom`·`handlers[].reachedFrom`·`calls[].affected`·
  `database[].dependents`)는 `evidence`를 싣는다. 값은 도달한 정점의 등급(`direct`·`bound`·`candidate`)이며,
  생산자 정의상 그 정점에 닿는 root마다 성립하는 하한이라 목격 경로에서 가장 약한 등급과 같다. 시작점 자신
  (depth 0)은 `direct`다. 생산자가 등급을 분류하지 않은 언어 분석은 `unassessed`, 분류하지 않은 sql 분석은
  `direct`다([필드가 없을 때](LANGUAGE-TRAVERSAL.md#필드가-없을-때-문서-수준-규칙)). `candidate` hop은 빼지 않고
  싣되 `candidate-dispatch` gap을 남긴다. `bound`는 품질 표시일 뿐 gap이 아니다. `summary.evidence`는 이 도달
  근거들의 등급별 수다. `analyses[]`는 `dispatch`(있으면), `evidenceReported`, `unresolvedCallsReported`를 싣는다.
- **완전성 신호**: route 선택에서 핸들러를 root로 한 정방향 분석마다, 핸들러 root나 그 핸들러에서 닿은 정점
  (`roots`에 핸들러 인덱스가 있는 도달 정점)에 `unresolvedCalls`가 있으면 `reach-possibly-incomplete`를
  남긴다 — 문구에 합계, 정점 수, 예시 id 5개(핸들러 먼저, 그다음 문서 순서)를 싣는다. 분석이 잇지 못한
  호출을 아예 신고하지 않으면 0인지 모르므로 `reach-completeness-unknown`을 남긴다. 역방향·DB 분석의
  `unresolvedCalls`는 특정 hop에 귀속할 수 없어 이 gap을 만들지 않는다.
- **의도한 보수 규칙**: 같은 핸들러를 root로 한 정방향 분석이 여럿이면 분석마다 따로 판정한다. 한 분석이
  잇지 못한 호출을 신고하고 이 핸들러에서 닿는 곳에 하나도 없어도, 신고하지 않는 다른 분석이 있으면 그 분석의
  `reach-completeness-unknown`은 그대로 남고 `--strict`는 1이다. 합친 relation-use hop은 신고하지 않는 분석에서만
  올 수 있고(생산자·버전이 달라 도달 집합이 다를 수 있다), 신고하는 분석의 "0"은 그 분석이 본 그래프에 대한
  말일 뿐 다른 분석의 정점·간선을 보증하지 않기 때문이다. 이 gap을 없애려면 신고하지 않는 분석을 context에서
  빼거나 그 생산자가 신고하게 한다.
- `summary.evidence.direct`가 0보다 크다고 생산자가 direct 등급을 선언했다는 뜻은 아니다. 시작점 자신(depth 0)의
  도달(예: 핸들러가 직접 감싼 relation-use)은 간선이 없어 분석과 무관하게 `direct`로 세기 때문이다. 생산자의
  신고 여부는 `analyses[].evidenceReported`로 본다.
- 호출은 귀속된 정적 호출만 싣는다(check 귀속 게이트와 같다). decl에 match된 호출은 `side: "decl"`,
  decl 쪽이 없거나 맞지 않고 선택 키의 contract에 match된 호출은 `side: "contract"`다. 품질 표기는
  `check --pairs`와 같다.
- 테스트 소스 사실(`testSource`)은 기본으로 체인에서 뺀다(`test-source-omitted`).
- http 문서의 limitation 스코프([http limitation 스코프](GRAPH-EXCHANGE.md#http-limitation-스코프))는 trace의 gap·체인을
  바꾸지 않는다. trace는 한계를 심각도 판정에 쓰지 않고 `limitations`에 `routeScope`와 함께 그대로 싣는다(호출 측
  한계의 스코프는 원소 수만).
- 정렬·키 순서가 고정돼 같은 입력이면 바이트 단위로 같은 출력이다. hop·정점·gap 합계가 1,000,000을
  넘으면 부분 결과 없이 종료 코드 2다.
- **출력 상한(`--max-chains`·`--max-rows`)**: 주면 `chains`를 앞에서 N개, 그 밖의 행 목록(최상위 `gaps`·`notices`·
  `limitations`·`analysisLimitations`·`analyses`, chain의 `routes`·`handlers`·`relationUses`·`database`, route의
  `declarations`·`contracts`·`calls`, 호출의 `affected`·`upstreamRoutes`·`consumers`, consumer hop의 `entries`·`affected`·
  `upstreamRoutes`, upstream route의 `declarations`·`callers`와 따라간 `calls`(같은 규칙으로 재귀), 핸들러의 `routes`·`reachedFrom`, relation 사용의 `decls`·
  `reachedFrom`, DB 정점의 `dependents`)을 **목록마다** M개로 자른다. 하나만 주면 다른 하나는 범위 상한이다. 출력에
  `truncation: {maxChains, maxRows, truncated, omittedLists, omitted: [{path, total, shown}]}`(자른 목록의 JSON 경로,
  최대 1,000개 — 넘으면 `omittedLists`로 전체 수만)를 더한다. hop 증거인 `path`·`relationships`와 `selection`은 자르지
  않는다. `summary`·종료 코드(`--strict`)는 자르기 전 보고서로 정한다 — 잘린 목록이 짧다고 영향이 적다는 뜻이 아니다.
  플래그가 없으면 출력은 이전과 바이트 단위로 같다. MCP `trace` 도구는 항상 상한(기본 10·25)을 넘긴다.

## gap 코드

| 코드 | 뜻 |
|---|---|
| `route-without-decl` | 선택한 (method, template)과 정확히 같은 route-decl·route-contract가 선택 scope에 없다(link 없는 자기 route가 같으면 대신 `route-decl-unlinked`) |
| `handler-without-symbol` | route-decl에 `symbol.usr`가 없다 |
| `route-contract-only` | route가 contract로만 선언돼 따라갈 핸들러가 없다 |
| `relation-use-without-symbol` | relation-use에 `symbol.usr`가 없다(route 선택은 플랫폼별 개수, relation 선택은 사실별 증거) |
| `relation-decl-without-symbol` | relation-decl에 VertexId(`symbol.usr`)가 없다 |
| `call-without-symbol` | 귀속된 route-call에 `symbol.usr`가 없다 |
| `analysis-missing` | 필요한 역할·플랫폼·root id의 분석이 없다(`symbol`에 찾은 id) |
| `analysis-root-not-found` | 분석이 이 id를 root로 받았지만 생산자가 그래프에서 찾지 못했다고 신고했다(root-not-found, `symbol` 없는 root). 그 root를 따라가야 하는 hop만 받는다(`analysis`·`symbol`) |
| `analysis-truncated` | 분석이 잘렸거나(`truncationReasons` 포함 — 사유가 `root-not-found`뿐이면 제외), root 귀속 64개 상한 때문에 이 root의 도달이 빠졌을 수 있다 |
| `witness-partial` | root 항목의 via 목격이 그 root로 돌아와(순환) 다른 root에서의 경로를 알 수 없다. depth는 유효하다 |
| `roots-provenance-partial` | 옛 형식의 다중 root 분석이라 root 출처를 대표 root 하나로만 안다 |
| `candidate-dispatch` | hop이 가능성만 있는 구현 간선(`candidate`)으로만 뒷받침된다. hop은 그대로 싣는다. relation-use(`evidence`에 사용 사실, `symbol`에 핸들러)·핸들러 도달은 hop마다, 클라이언트·DB 영향 목록은 시작 심볼·분석별 개수와 예시 5개로 묶는다 |
| `reach-possibly-incomplete` | 핸들러나 그 핸들러에서 닿은 정점에 생산자가 잇지 못한 호출이 있어 그 너머의 relation-use가 빠졌을 수 있다(합계·정점 수·예시 id) |
| `reach-completeness-unknown` | 핸들러의 정방향 분석이 잇지 못한 호출을 신고하지 않아 도달이 끊겼는지 알 수 없다(분석·체인별 하나) |
| `stale-analysis` | 분석 revision이 context(workspace면 member)나 다른 분석과 다르거나, 같은 플랫폼(workspace면 같은 member·플랫폼) 분석의 graphRevision이 다르거나, sql 분석 graphRevision이 member `catalog.graphSha`와 다르다 |
| `analysis-revision-unknown` | context(workspace면 member)가 revision을 선언했는데(또는 context에 없고 다른 분석에는 있는데) 이 분석에 revision이 없다. member `catalog.graphSha`가 있는데 sql 분석에 graphRevision이 없어도 같다 |
| `non-http-entry` | 역방향 순회가 어느 route-decl 핸들러나 생산자가 표시한 비HTTP 진입점에도 닿지 않았다(진입점 분류 미신고이거나 순회 불완전). link 없는 자기 route 핸들러에 닿았으면 대신 `route-decl-unlinked`다 |
| `route-decl-unlinked` | 체인이 어떤 link도 server로 잇지 않은 member 자신의 route-decl에 닿았다 — upstream route(호출자를 모름), 역방향 선택이 닿은 핸들러, 또는 scope 없이 선택한 route. 그 route의 호출자·핸들러 체인은 따라가지 않았다(`member`, 핸들러면 `symbol`) |
| `upstream-route-callers-not-followed` | upstream route를 link가 server로 잇지만 그 호출자를 따라가지 않았다 — 그 route의 단계가 `upstreamDepth`(기본 1)에 닿았거나 체인의 upstream 행 상한(10,000)을 다 썼다(문구가 어느 쪽인지 밝힌다). `route`의 scope 키로 선택하거나 깊이를 늘리면 이어 간다(`member`·`symbol`) |
| `upstream-route-cycle` | **알림(notice)**. `upstreamDepth` 2 이상에서 upstream route가 이미 체인에 있는 route(선택한 route나 얕은 단계에서 따라간 route)라 다시 따라가지 않았다. 그 호출자는 체인 앞쪽에 이미 있다(`route`·`member`·`symbol`) |
| `unattributed-calls-omitted` | 이 scope를 불렀을 수 있는 귀속되지 않은 호출 수. 경로·host는 싣지 않는다 |
| `dynamic-route-calls` | 이 scope에 귀속됐지만 템플릿이 리터럴이 아니라 매칭하지 못한 호출 수 |
| `route-dynamic-decls` | 선언 측 키가 없는 route 선택(`route-without-decl`)에서, 이 scope의 dynamic 선언 중 선택한 (method, 템플릿)을 받을 수 있는 것의 수. `dynamicScope`가 없는 dynamic 선언은 항상 센다([dynamic 선언의 스코프](GRAPH-EXCHANGE.md#dynamic-선언의-스코프-dynamicscope)) |
| `ambiguous-route-call` | 이 route와 다른 선언 사이에서 모호한 귀속 호출(따라가지 않음) |
| `test-source-omitted` | 체인에서 뺀 테스트 소스 route 사실 수 |
| `http-clients-unscanned` | 이 scope에 닿을 수 있는 client roles 문서가 없다 |
| `http-server-unscanned` | 역방향 선택인데 route-decl을 스캔한 server 문서가 없다 |
| `persistence-unscanned` | persistence 호출 측 문서나 sql 선언 문서가 없다(workspace는 link server이거나 persistence 문서가 있는 member마다) |
| `relation-use-without-decl` | 닿은 relation-use가 선언과 조인되지 않았다 |
| `column-use-without-decl` | 관계는 해석됐지만 컬럼 사용에 맞는 컬럼 선언이 없다 |
| `relation-use-ambiguous` | 비한정 relation-use가 여러 선언 후보와 맞는다 |
| `dynamic-relation-use` | relation-use의 이름이 리터럴이 아니다(원문은 증거로만). route 선택은 닿은 것만, relation 선택은 어느 relation을 가리키는지 모르므로 문서의 모든 dynamic 사용을 싣는다 |
| `relation-selection-ambiguous` | 선택한 relation 이름이 여러 선언과 맞는다 |
| `relation-without-decl` | 선택한 relation의 선언이 없다 |
| `relation-without-use` | 선택한 relation의 리터럴 사용이 관찰되지 않았다(없다는 증거가 아님). dynamic 사용이 있으면 문구에 그 수를 싣는다 |
| `file-selection-coarse` | **알림(notice)**. 파일 선택은 파일 단위 과대 근사다 — 파일에 놓인 모든 심볼을 바뀐 것으로 본다. `notices`에 실리고 `--strict`를 실패시키지 않는다 |
| `file-selection-fact-fallback` | 분석이 선택한 파일에 심볼을 두지 않아 사실 위치로만 대신했다. 사실 없는 심볼은 빠졌을 수 있다 |
| `file-without-symbols` | 선택한 파일에 놓인 분석 심볼·사실이 없다(없다는 증거가 아님). 체인을 만들지 않는다 |
| `link-service-ambiguous` | link의 선언 측이 여러 서비스를 내는데 `match.services`가 좁히지 않아 선언을 하나도 잇지 않았거나, 좁혔지만 service 없는 선언이 섞여 그 선언을 뺐거나, 좁힌 범위 밖 서비스가 있어 service 없는 호출을 귀속하지 않았다(`link`·`member`) |
| `http-member-unlinked` | workspace member의 http 문서가 어느 link에도 그 역할(client, 또는 server 선언·link가 고른 contract 문서)로 들지 않아 잇지 않았다. 문서 단위로 세므로 link가 contract 문서를 골라 쓸 때 빠진 같은 member의 다른 openapi 문서도 드러난다. server 측은 체인이 따라갈 수 없는 선언(contract, usr 없는·dynamic route-decl)을 담은 문서만 센다 — 핸들러 usr가 있는 정적 route-decl은 체인이 닿는 곳마다 `route-decl-unlinked`로 밝힌다(surface member는 모든 선언 문서) |
| `server-surface-opaque` | route의 선언 측이 가져온 http surface(surface member)라 핸들러·정방향 도달·DB hop이 게시되지 않았다. 체인은 route 선언에서 멈춘다. 게시자가 핸들러 usr를 공개했으면 `symbol`에 싣는다(`member`·`route`) |
| `library-continuation-unrooted` | library provider(SDK)의 호출에서 닿은 SDK id 중 consumer로 옮길 수 있는 id를 consumer의 역방향 분석이 root로 받지 않아, 그 SDK 심볼을 부르는 앱 코드를 따라가지 못했다(개수·예시 id, `library`·`member`) |
| `library-ids-unmatched` | provider가 아는 SDK id를 library 선언(`ids`)대로 옮긴 것 중 consumer 역방향 분석이 심볼로 찾은 root가 하나도 없다 — id 체계가 두 저장소에서 다르거나(`symbol-map`을 쓴다) consumer 분석을 SDK id로 root하지 않았다(`library`·`member`) |

### gap과 알림

gap은 과소 보고일 수 있는 공백(따라가지 못한 hop, 빠진 입력, 증명하지 못한 신선도)이고, **알림(notice)**은 영향을
숨길 수 없고 과대 보고만 할 수 있는 표시다. 알림 등급 코드는 지금 `file-selection-coarse` 하나다
(`TRACE_NOTICE_CODES`). 알림은 같은 모양으로 최상위 `notices`에 싣고 `summary.notices`로 세며, `gaps`·
`summary.gaps`·`--strict` 실패에는 들지 않는다. 새 코드를 알림으로 두려면 "과대 보고만 가능"을 문서로 보여야 한다.

gap은 `selector`(체인)·`member`(workspace)·`route`·`symbol`·`analysis`·`evidence` 중 해당하는 필드를 싣는다.
모든 코드의 음성 fixture는 `src/report/trace-workspace.test.ts`가 이 표와 대조한다. 귀속되지 않은
호출은 어떤 gap에도 경로·host·심볼을 싣지 않고 개수만 싣는다.

## 종료 코드

`0` 보고서 생성, `1` `--strict`이고 gap이 하나 이상(보고서는 stdout에 그대로), `2` 입력·계약·읽기
오류(원인과 입력 순번만, 원문·경로 없음, stdout은 비움), `64` 사용 오류.

- `--strict` 없이는 gap이 있어도 0이다. gap은 보고서의 `gaps`로만 읽는다.
- 알림(`notices`)만 있으면 `--strict`에서도 0이다. 예: 분석이 파일의 심볼을 모두 위치시키는 파일 선택.
- 사전 계산 artifact의 sha256 불일치, 증언과 다른 문서 revision, member project와 다른 문서·분석, 구현하지 않은
  link match 필드, surface 파일의 sha256 불일치·digest 불일치·계약 위반, 계약 문서가 없는 surface를 계약으로 쓴 link는 gap이
  아니라 2다(입력이 선언과 다르다).
- 이 의미는 `src/cli/trace-command.test.ts`가 실제 CLI 프로세스로 고정한다.

## capture로 한 번에 수집하기

`scripts/capture-trace.mjs`는 생산자 명령을 차례로 실행해 trace 입력 전체를 한 디렉터리에 모은다. 제품(`isthmus`)은
JSON만 읽고 생산자를 실행하지 않으므로 이것은 `isthmus` 하위 명령이 아니라 capture-preflight와 같은 배포 스크립트다
(npm 패키지에 포함, `node node_modules/isthmus-cli/scripts/capture-trace.mjs capture.json`).

```bash
node scripts/capture-trace.mjs capture.json
```

1. **(a) 사실**: member마다 생산자 사실 명령(routes·schema·openapi·facts)을 실행하거나 미리 만든 사실 문서를 복사하고
   bridge-facts 계약과 member `project`로 즉시 검증한다.
2. **(b) 쌍**: member마다 `isthmus check --pairs`를 실행해 조인이 계약대로 서는지 확인하고 `pairs/<member>.json`에
   남긴다. 한쪽 측만 있는 도메인(workspace의 서버·클라이언트 member)은 check가 거부하므로 양쪽 측이 있는 도메인의
   문서만 넘기고, 없으면 건너뛴 이유를 manifest에 적는다.
3. **(c) 순회**: 사실 문서에서 뽑은 root로 생산자 순회를 실행한다. 파일 선택이면 이 단계를 두 번에 나눈다
   ([아래](#파일-선택의-2단계-수집)). root는 **선택과 무관한 상위 집합**이다 —
   forward는 그 platform의 route-decl 핸들러 usr 전체, reverse는 route-call·relation-use를 감싼 심볼 usr 전체와
   선택한 심볼, db-dependents는 sql relation-decl VertexId 전체(테이블과 컬럼)다. 테스트 소스 사실은 뺀다. 쌍을 root
   원천으로 쓰지 않는 이유: 쌍은 호출이 없는 핸들러, 사용이 없는 relation, member 사이 호출을 싣지 않고, 선택으로
   좁히려면 정방향 도달이 끝나야 어떤 relation이 닿는지 알 수 있어 순서가 생기며 link 귀속·파일 선택 규칙을 다시
   구현해야 한다. 상위 집합은 한 번의 다중 root 순회라 비용이 작고 같은 artifact로 다른 선택도 trace할 수 있다.
   root가 많으면 `maxRootsPerRun`(기본 2,000, 상한 10,000)과 인자 바이트 상한(128KiB)으로 나눠 `<id>.1`, `<id>.2`…
   분석으로 싣는다(trace가 같은 역할·플랫폼·member 분석을 합친다). 순회 출력은 trace와 같은 파서로 검증한다.
   root에는 그 생산자 그래프의 노드가 될 수 있는 id만 넣는다([root 위생](#root-위생과-root-not-found)).
4. **(d) 기록**: `trace-context.json`(member 하나에 links가 없으면 단일 project, 아니면 workspace), 모든 artifact,
   `capture-manifest.json`을 쓴다. 사전 계산 분석은 복사한 바이트의 sha256과 revision 증언을 `precomputed`에 싣는다.
5. **(e) trace**: `trace`가 false가 아니면 `isthmus trace`를 실행해 `trace.json`을 쓰고 요약·gap 코드별 수를 manifest에
   싣는다.

### 설정 (`isthmus-trace-capture` v1)

```jsonc
{
  "format": "isthmus-trace-capture", "version": 1,
  "roots": { "app": "/work/example-app", "ci": "/work/ci-artifacts", "work": "/work/capture" },
  "output": { "root": "work", "path": "out" },            // 없거나 빈 디렉터리여야 한다
  "generatedAt": "2026-09-27T00:00:00Z",                  // 선택: {generatedAt} 값을 고정해 재실행 출력을 같게 한다
  "tools": {
    "tsograph": { "command": ["tsograph"] },
    "schemagraph": { "command": ["schemagraph"] },
    "kartograph": { "command": ["kartograph"], "source": { "root": "work", "path": "src/kartograph" } }
  },
  "members": [{
    "name": "app", "project": { "root": "app" }, "revision": { "git": true },
    "documents": [
      { "name": "routes.json", "tool": "tsograph", "args": ["routes", "--role", "server", "--project", "{project}"] },
      { "name": "schema.json", "tool": "tsograph", "args": ["schema", "--project", "{project}"] },
      { "name": "sql-facts.json", "tool": "schemagraph",
        "args": ["facts", "--document", { "root": "work", "path": "catalog.json" }, "--project", "{project}"] },
      { "name": "android.json", "tool": "kartograph", "args": ["routes", "--role", "client", "--project", "{project}",
        "--wrappers", { "root": "app", "path": "http-wrappers.json" }, "--graph-file", { "root": "work", "path": "graph.snapshot.json" }] },
      { "name": "ios.json", "precomputed": { "root": "ci", "path": "ios.http.json" } }
    ],
    "listings": [                                         // 선택: 파일 선택일 때만 실행하는 심볼 목록(platform마다 하나)
      { "platform": "js", "tool": "tsograph", "args": ["graph", "--project", "{project}"] }
    ],
    "analyses": [
      { "id": "server-forward", "platform": "js", "role": "forward", "tool": "tsograph",
        "args": ["reach", "--project", "{project}", "--generated-at", "{generatedAt}"], "roots": "arguments" },
      { "id": "db", "platform": "sql", "role": "db-dependents", "tool": "schemagraph",
        "args": ["impact", "--graph", { "root": "work", "path": "graph.json" }, "--format", "language-traversal",
                 "--project", "{project}", "--revision", "{revision}", "--generated-at", "{generatedAt}"], "roots": "arguments" },
      { "id": "android-reverse", "platform": "kotlin", "role": "reverse", "tool": "kartograph",
        "args": ["impact", "--format", "language-traversal", "--graph-file", { "root": "work", "path": "graph.snapshot.json" },
                 "--project", "{project}"], "roots": "roots-from" },
      { "id": "ios-reverse", "platform": "swift", "role": "reverse",
        "precomputed": { "path": { "root": "ci", "path": "ios-reverse.json" }, "generatedAt": "2026-09-26T21:00:00Z" } }
    ]
  }],
  "selection": { "routes": [{ "method": "GET", "template": "/api/users/{}" }] }
}
```

- **경로는 선언한 root 아래로만** 쓴다. 모든 경로는 `{root, path?}`이고 path는 root 상대 POSIX 경로다. 생산자 인자의
  경로 참조도 실행 전에 존재해야 한다(capture는 생산자 stdout만 받고, 생산자가 쓸 출력 경로는 열지 않는다). `..`·절대 경로·
  역슬래시·제어 문자는 설정 검증에서, 심링크로 root 밖을 가리키는 경로는 실행 전 realpath 검사에서 거부한다. `.env`·
  키·인증 파일 같은 이름(`.env*`, `.npmrc`, `.netrc`, `.pgpass`, `.git`(원격 URL에 토큰이 박힌 `.git/config`), `.ssh`, `.aws`, `.kube`, `id_rsa*`, `*.pem`·`*.key` 등)은 읽지도
  생산자에 넘기지도 않는다. 출력 디렉터리는 없거나 비어 있어야 한다 — capture는 아무것도 지우지 않는다. 사전 계산 파일은
  한 번 연 핸들로 종류(일반 파일)·크기(64MiB)를 확인하고 그 핸들에서만 읽으며, 출력 파일을 쓸 때마다 부모 디렉터리의
  realpath가 출력 디렉터리 안인지 다시 본다. root 자체(예: `/`)를 넓게 선언하면 그만큼 넓어진다 — 설정 작성자가 정한다.
- **명령은 인자 배열**이고 셸을 거치지 않는다(자식은 spawn 인자 배열로 실행). 문자열 인자의 `{project}`(member project의
  realpath)·`{revision}`·`{generatedAt}`만 자리표시자다 — route 템플릿의 `{}` 같은 다른 중괄호는 그대로 넘긴다.
- **root 전달**(`roots`): `arguments`(인자 끝, `-`로 시작하는 id는 플래그로 읽힐 수 있어 거부), `separator`(`--` 뒤),
  `roots-from`(JSON 문자열 배열 파일을 `<member>/roots/`에 쓰고 `--roots-from <file>` — argv 상한을 피한다).
  kartograph `impact --format language-traversal`과, `--roots-from`을 가진 cartograph(`cartograph impact --help`에
  `--roots-from`이 보이는 판, cartograph PR #150)가 이 파일을 받는다. capture는 생산자 버전이나 `--help`를 보고 전달 방식을
  바꾸지 않는다 — 아직 발행되지 않은 동작에 기대지 않도록 분석 항목마다 설정으로 고른다. 옛 cartograph는 `arguments`·`separator`다.
- **단계별 시간 제한**: 시간이 지나면 자식을 SIGKILL로 끝낸다. `timeoutSeconds`(기본 600, 1~7,200)와 `acceptExitCodes`(기본 `[0]`)를 문서·분석마다 준다.
  순회 분석의 64는 예외다 — root-not-found를 기록한 순회 문서면 `acceptExitCodes` 없이도 부분 성공으로 받는다([아래](#root-위생과-root-not-found)).
  `git` 조회는 60초, `check`·`trace`는 600초다. 실패는 `Capture step <단계> failed: <도구> <하위 명령> exited with
  status N; stderr saved to logs/<단계>.stderr.txt.`처럼 단계와 명령을 밝히고, 자식 stderr는 터미널에 옮기지 않고
  출력 디렉터리의 `logs/`에만 저장한다(경로·비밀이 섞일 수 있다). 실패해도 `capture-manifest.json`에 `status: "failed"`와
  실패 단계가 남는다. 종료 코드는 성공 0, 실패 2다.
- **revision**: member `revision`은 문자열 또는 `{"git": true}`(`git rev-parse --verify HEAD`, workspace member는 필수).
  git 조회(이것과 도구 `source`)는 `GIT_OPTIONAL_LOCKS=0`으로 저장소의 index를 고치지 않고, 작업 트리가 더러운지를
  manifest `dirty`에 적는다. 조회는 분석 대상 저장소의 설정이 명령을 실행하지 않게 격리한다(`scripts/git-isolation.mjs`):
  조회마다 바로 앞의 `<단계>:config` 단계에서 `git config -z --name-only --list`(키 이름만)로 그 순간 설정된 filter 드라이버를
  모아 `-c filter.<이름>.clean=`·`smudge=`·`process=`·`required=false`로 덮고(전역 설정의 git-lfs도 포함)
  `core.fsmonitor`·서명 표시를 끄며, `status`는 서브모듈에서 git을 띄우지 않는다(`--ignore-submodules=dirty`). 그래서
  git-lfs처럼 filter로 정규화되던 파일은 stat 정보가 낡았으면 `dirty: true`로 보일 수 있고(깨끗하다고 주장하지 않는 쪽),
  서브모듈은 기록된 commit과 다를 때만 `dirty`에 들어가며 서브모듈 안의 커밋하지 않은 변경은 보지 않는다. 이름에 `=`가
  들었거나 UTF-8이 아닌 filter 드라이버는 명령줄로 덮을 수 없어 조회하지 않고 그 단계 실패로 끝낸다 — 그 드라이버를 설정에서
  지우거나 이름을 바꾼다. 조회는 `GIT_NO_LAZY_FETCH=1`로 promisor remote의 lazy fetch도 꺼(저장소 설정의
  `remote.<이름>.uploadpack`·`core.sshCommand`·`credential.helper`가 실행되지 않게), 분석 대상이 부분 clone이고 조회에
  필요한 객체가 로컬에 없으면 내려받지 않고 그 단계 실패로 끝낸다. 이 변수를 모르는 git 2.45 미만을 위해 키 목록에
  promisor 설정(`extensions.partialClone`, `remote.<이름>.promisor`·`partialCloneFilter`)이 보이면 `--no-lazy-fetch`도 붙이므로,
  그 git은 부분 clone에서 조회를 시작하지 않고 그 단계 실패로 끝난다(부분 clone이 아닌 저장소는 그대로 조회한다). 그래서
  부분 clone은 git 2.45 이상으로, 필요한 객체가 로컬에 있는 checkout에서 수집한다 — 부분 clone이 아닌 checkout을 쓰거나
  신뢰하는 checkout이면 수집 전에 빠진 객체를 받아 둔다(예: git 2.49 이상의 `git backfill`, commit만 fetch해서는 빠진
  blob이 들어오지 않는다). 사전 계산 분석의 revision 증언은 `precomputed.revision`, 없으면 문서의 `revision`이다.
  둘 다 없는 옛 형식 artifact(`change-impact` 등)는 받지 않는다.
- **catalog**(workspace member만): `catalog.graph`의 파일 sha256을 `catalog.graphSha`로 싣는다(schemagraph
  `graphRevision`과 같은 규칙).
- **links·selection**: trace context와 같은 모양이다. link `contract.documents`는 contract member의 **문서 이름**으로
  쓰면 출력 경로로 바꿔 싣는다. selection·links는 생산자를 실행하기 전에 trace 규칙으로 미리 검증한다.
- **manifest**(`isthmus-trace-capture-manifest` v1): isthmus 버전, 호스트(node·platform·arch), 도구마다 `--version`
  출력과(`source`를 주면) 소스 checkout의 revision·dirty, member의 project·revision·출처, 단계마다 전체 argv·종료 코드·
  시간·root 수·check 쌍 수, 모든 artifact의 경로·sha256·바이트·출처(`captured`·`precomputed`·`isthmus`)와 문서가 밝힌
  생산자 신원, 파일 선택이면 `fileSelection`([아래](#파일-선택의-2단계-수집)), trace 요약을 싣는다. root 위생이 뺀 id가
  있으면 `rootFilters`, 생산자가 못 찾은 root가 있으면 그 단계의 `rootsNotFound`, 알릴 것이 있으면 `warnings`
  ([아래](#root-위생과-root-not-found))를 싣는다. 시간 값이 있어 manifest는 재실행마다 다르다. context와 artifact는 생산자가 결정적이고
  `generatedAt`을 고정하면 같다.

### root 위생과 root-not-found

언어 순회(forward·reverse)의 root는 **그 생산자 그래프의 노드가 될 수 있는 사용 측 심볼**뿐이다 — route-decl 핸들러,
route-call·relation-use를 감싼 심볼, 선택한 심볼. 선언 측 심볼은 sql relation-decl VertexId만 root가 되고 그것은
schemagraph db-dependents의 root다. 그런데 persistence 도메인의 비sql 문서는 계약상 `relation-use`만 실을 수 있어서, 스키마
선언 자체를 사실로 내는 생산자는 그것을 사용 측 kind로 싣고 usr를 그래프 노드가 아닌 이름공간에 둔다(tsograph `schema`의
Prisma model·field `<schema path>#model:<Model>[.<field>]`와 TypedSQL `<sql path>#typedsql:<name>` — tsograph README가 "not graph
nodes"라고 밝힌다). kind와 역할만으로는 이것과 코드의 사용을 가를 수 없어 capture는 사실에서 뽑은 id에 두 규칙을 더한다.

1. **선언 이름공간**: 생산자가 README로 밝힌 표식의 relation-use usr는 root로 넘기지 않는다. 표식은 생산자(`tool.name`)마다
   고정한 표로만 쓴다 — 지금은 tsograph의 `#model:`·`#typedsql:`뿐이고, 다른 생산자의 같은 문자열은 추측해 빼지 않는다.
   표식은 usr의 마지막 `#`에서만 본다(파일 경로에 표식 문자열이 든 소스 심볼을 빼지 않도록). 이 규칙이 놓치는 선언 id(이름에
   `#`가 든 TypedSQL 파일 등)는 root로 넘어가 아래의 root-not-found로 드러난다.
   노드가 아님을 이미 아는 id라 manifest `rootFilters`에 수(`declarationNamespace`)만 싣고 경고하지 않는다. trace는 어느
   순회에도 없는 id를 "닿지 않음"으로 읽으므로 체인은 달라지지 않는다.
2. **생산자 목록과 대조**: 그 platform의 심볼 목록(`listings` — 그래프 노드 전체)을 이미 받았으면(파일 선택의 2단계에서
   실행하는 역방향 순회) 목록에 없는 사실 usr도 넘기지 않는다. 생산자 사실과 그래프가 어긋난 것이라 id 전체를
   `rootFilters[].notInListing`에 싣고 `roots-not-in-listing` 경고를 낸다. 목록의 id에는 위치를 확정하지 못한 노드(외부
   심볼 등)도 들어간다. 목록이 없는 실행(파일 선택이 아님, 목록 없는 platform, 1단계 분석)에는 이 규칙이 없다.

선택한 심볼과 파일 심볼은 거르지 않는다 — 사용자가 밝힌 id가 노드가 아니면 생산자의 root-not-found로 드러나야 한다.

**root-not-found를 기록한 종료 코드 64는 기본으로 부분 성공이다.** tsograph(origin/main `107bba2`부터)와 cartograph는
README대로 모르는 root가 섞여도 나머지 root로 순회한 문서를 출력한 뒤 64로 끝난다(문서가 없는 순수 사용법 오류도 64). 순회
분석의 종료 코드가 64이고 `acceptExitCodes`에 64가 없으면 capture는 다음을 모두 만족할 때만 받는다: stdout이 trace와 같은
파서를 통과하는 `language-traversal` 문서이고, `truncationReasons`에 `root-not-found`가 있으며, `symbol` 없는 root가 하나
이상이고 그 id가 모두 이번 실행에 넘긴 root다. 하나라도 어긋나면(빈 stdout, 계약 위반, 기록 없음, 넘기지 않은 id를 못
찾았다는 항목) 이전과 같이
`exited with status 64`로 실패하고 이유를 덧붙인다. 받았으면 그 단계 항목에 `rootsNotFound`(id 전체)와
`acceptedPartial: "root-not-found"`를 싣고 `warnings`에 `root-not-found`를 더한다. 종료 코드가 0이거나 설정이 64를 받은
경우에도 문서가 기록한 root-not-found는 같은 방식으로 싣고 경고한다. 그때 넘기지 않은 id를 못 찾았다는 항목이 있으면
문서는 받되 `rootsNotFoundUnrequested`에 싣고 경고 문구에 계약 위반으로 적는다. 경고는 capture 결과 JSON의 `warnings`와 stderr
(`Capture warning (<단계>, <코드>): …`)에도 나오며 종료 코드는 0이다. trace는 문서의 `root-not-found:` limitation을
`analysisLimitations`로, 못 찾은 root를 따라가야 하는 hop을 `analysis-root-not-found` gap으로 드러낸다. 찾은 root의 hop은
root-not-found 때문에 잘린 것으로 보지 않는다(아래).

#### root-not-found는 root 단위

trace는 사유가 `root-not-found`뿐인 잘림을 분석 전체의 잘림으로 보지 않는다. 근거는 [LANGUAGE-TRAVERSAL](LANGUAGE-TRAVERSAL.md#필드-의미)
계약이다: 해석하지 못한 요청은 원문 id의 `symbol` 없는 root로 남고, trace는 `symbol`이 있는 root만 잇는다. 그 요청에는 순회할
노드가 없으므로 다른 root의 도달은 생산자가 그 요청 없이 계산한 것과 같다 — root-not-found는 순회를 자른 것이 아니라 요청
하나를 거절한 것이다(다른 이유로 잘렸으면 생산자가 그 사유를 함께 싣는다). 그래서:

- 찾은 root에서 시작한 hop은 다른 사유(`depth`·`output` 등)가 없으면 gap이 없다. 다른 사유가 있으면 `analysis-truncated`에 그
  사유만 싣는다.
- 못 찾은 root를 따라가야 하는 hop만 분석마다 `analysis-root-not-found`를 받는다(이전에는 `analysis-missing`). library 연속의
  `notInConsumerGraph`는 "앱이 그 SDK 심볼을 부르지 않음"이라 gap이 아니다(위 library 절).
- 사유 목록 없이 잘렸거나, `symbol` 없는 root 없이 `root-not-found`만 신고한 문서는 계약 밖이라 이전처럼 분석 전체를 잘린 것으로
  본다.

이 규칙으로 library 공개 API를 root로 넘긴 분석(앱이 쓰지 않는 API가 root-not-found)이 찾은 root의 체인까지 `--strict`에서
실패시키던 잡음이 사라진다.

기본을 엄격(실패)으로 두지 않은 이유: 다른 root의 도달은 온전한데 문서를 버리면 순회 전체를 잃는다. 그 손실을 피하려고
설정에 `acceptExitCodes: [0, 64]`를 두게 하면 64의 두 뜻(문서 있는 root-not-found와 문서 없는 사용법 오류)을 가리지 않고
받게 되고, 못 찾은 root는 manifest에 남지 않는다. 기본 규칙은 문서가 스스로 root-not-found를 기록했을 때만 받고, 못 찾은
id를 manifest·경고·trace gap 세 곳에 남긴다. 64를 받지 않으려면 파이프라인이 capture 결과의 `warnings`나 manifest를 확인한다.

### 파일 선택의 2단계 수집

파일 선택에서 root의 상위 집합은 사실이 놓인 심볼뿐이다. 파일에 있지만 사실이 없는 심볼(핸들러가 부르는 헬퍼 등)은
순회가 돌기 전에는 알 수 없어, 한 번에 수집하면 trace가 `file-selection-fact-fallback`(분석이 파일에 심볼을 두지 않음)이나
`analysis-missing`(파일 심볼이 역방향 root가 아님)을 남긴다. 그래서 파일 선택이면 capture가 순회를 두 단계로 나눈다.

1. **1단계**: 역방향이 아닌 분석(정방향·db-dependents)과 사전 계산 분석을 먼저 모은다. 이어서 member `listings`의
   생산자 심볼 목록을 실행하거나 복사한다(`<member>/listings/<platform>.json`에 artifact로 남긴다). 각 생산자의 origin/main
   README가 밝힌 목록만 받는다.

   | 생산자 | 명령 | 읽는 값 |
   |---|---|---|
   | tsograph (js) | `graph --project {project}` | `nodes[].id`와 project 상대 `location.path`. 문서 `project`가 member와 같아야 한다 |
   | kartograph (kotlin) | `snapshot --include-paths`(v1·compact v2) | `graph.nodes[].usr`·`location.path`(v2는 `stringTable`로 푼다). `/` 없는 경로(파일 이름만 남음)는 뺀다 |
   | cartograph (swift) | `graph --level symbol --format json` | `nodes[].usr`와 절대 `location.path`. member project(realpath) 아래만 상대 경로로 바꾸고 외부 심볼은 뺀다. 인덱스가 심링크 경로를 기록했으면 빠지고 `skipped`로 센다 |

   schemagraph 정점은 소스 파일이 없고(sql은 파일 선택에서 빠진다) dartograph는 목록을 내지 않는다. 모르는 형식은 추측하지
   않고 그 단계의 오류다.
2. **2단계**: 선택한 파일을 platform마다 심볼 id로 바꾼다. 목록이 있으면 목록이 그 파일에 둔 심볼 전부(**완전**), 없으면
   1단계 순회가 그 파일에 위치시킨 root·도달 심볼(**부분** — 정방향에서 닿지 않은 심볼은 빠진다)이다. 이미 root인 것을 뺀
   나머지를 역방향 root에 더해 역방향 순회를 한 번 실행한다(다시 돌리지 않는다 — 처음부터 미뤘다). 목록이 찾은 심볼은 context
   `fileSymbols`에도 싣는다.

설계 결정:

- **`fileSymbols`를 추가 필드로 둔 이유**: trace는 분석이 파일에 위치시킨 심볼을 이미 쓴다. 그런데 tsograph는 순회 root에
  위치를 싣지 않아서, 목록에서 찾은 헬퍼를 root로 넣어도 trace는 그 심볼이 파일에 있는지 알 수 없다. 사실 위치 fallback은
  그대로 남는다. 그래서 capture가 목록의 결과를 context에 옮기고, trace는 그것을 분석 위치와 같은 생산자 근거로 쓴다(새 해석은
  없다). 분석 위치로 이미 보이는 부분 출처(`traversal`)는 싣지 않는다. 필드는 파일 선택에서만, 선택한 파일만 가리킬 수 있어
  다른 선택용 context를 붙이면 입력 오류다. 필드가 없는 context와 그 출력은 바이트 단위로 그대로다.
- **정방향은 다시 돌리지 않는다**: trace의 파일 체인은 파일 심볼의 역방향 도달(route·클라이언트)과 파일에 놓인 relation-use만
  쓴다. 파일 심볼에서 시작한 정방향 도달은 소비되지 않으므로 순회 비용만 늘린다.
- **역방향만 미룬다**: 파일 선택이 아니면 실행 순서도 출력도 이전과 같다. 목록은 실행하지 않고 manifest에 건너뛴 이유를
  남긴다. 파일 선택에서도 context의 분석 순서는 설정 순서다.

manifest `fileSelection`에는 member·platform마다 `source`(`listing`·`traversal`), `listing`(형식), `complete`, `files`,
`symbols`(찾은 파일 심볼), `reverseRoots`(더한 root), `skipped`(목록에서 위치를 확정하지 못해 뺀 심볼)가 들어간다. 남은 한계는
`notes`에 적는다. 목록이 없으면 fallback이 남을 수 있다. 생산자 명령으로 실행하는 역방향 분석이 없으면(사전 계산 artifact뿐)
root를 더할 수 없어 trace가 `analysis-missing`을 남긴다.

한계: 목록이 완전해도 trace는 목록을 검증하지 않는다(생산자 신고다). 목록이 없는 platform은 정방향에서 닿지 않은 파일
심볼을 놓칠 수 있다. dartograph는 아직 `language-traversal`과 route 사실을 내지 않아 사전 계산 artifact(옛 dartograph
impact)로만 쓴다. `--roots-from`이 없는 cartograph는 `arguments`/`separator`로 넘긴다(root가 많으면 나눠 실행).

### capture의 surface member와 library

capture 설정은 trace context의 조직 경계 입력([surface member](#입력-workspace-저장소가-나뉜-서버클라이언트)·
[`libraries`](#library-공유-sdk-저장소))도 만든다. surface member나 `libraries`가 있으면 workspace context다.

```jsonc
"members": [
  { "name": "api", "surface": { "path": { "root": "vendor", "path": "example-api-2.4.surface.json" }, "sha256": "<파일 sha256>" } },
  { "name": "published", "surface": { "export": { "member": "server", "name": "example-api", "revision": "v2.4",
                                                   "includeHandlerUsrs": false, "includeLimitationText": false } } },
  { "name": "sdk", "project": { "root": "sdk" }, "revision": { "git": true }, "documents": [ /* route-call 문서 */ ],
    "analyses": [{ "id": "sdk-reverse", "platform": "kotlin", "role": "reverse", "tool": "kartograph", "args": ["impact", "…"],
                   "roots": "roots-from" }] },
  { "name": "app-a", "project": { "root": "apps", "path": "a" }, "revision": { "git": true }, "documents": [],
    "analyses": [{ "id": "app-a-reverse", "platform": "kotlin", "role": "reverse", "tool": "kartograph", "args": ["impact", "…"],
                   "roots": "roots-from" }] }
],
"libraries": [
  { "name": "app-a<-sdk", "consumer": "app-a", "provider": "sdk", "ids": "shared",
    "publicSymbols": { "root": "sdk", "path": "build/public-api.json" } },
  { "name": "app-b<-sdk", "consumer": "app-b", "provider": "sdk", "ids": "symbol-map",
    "symbolMap": [{ "provider": "kt:…OrdersSdk#order(String)", "consumer": "kt:shaded…OrdersSdk#order(String)" }],
    "publicSymbols": ["kt:…OrdersSdk#order(String)", "kt:…OrdersSdk#placeOrder(Order)"] }
]
```

- **surface 가져오기**(`surface: {path, sha256}`): member는 `name`과 `surface`만 받는다. 사실 단계 뒤, 순회 전에 파일을 읽어
  (사전 계산 파일과 같은 root·realpath·크기 검사) 바이트 sha256을 고정 값과 대조하고(다르면 `surface:<member>` 단계 오류 —
  긴 순회를 돌기 전에 실패한다) digest·계약을 trace와 같은 파서로 검증한 뒤 `<member>/http-surface.json`에 복사한다. context의
  surface member는 복사본 경로와 같은 sha256을 싣고 trace가 다시 대조한다.
- **surface 내보내기**(`surface: {export: {...}}`): 같은 설정의 문서 member(`member`)가 capture한 문서 중 선언 측 http 문서와
  openapi 문서(CLI `--workspace`·`--member`와 같은 규칙)로 `isthmus surface export --name <name> --revision <revision> [공개
  플래그] -- <문서…>`를 실행한다. `name`의 기본값은 surface member 이름, `revision`은 원본 member의 revision이다(값은 CLI
  인자이므로 `-`로 시작할 수 없다). `includeHandlerUsrs`·`includeLimitationText`는 `--include-handler-usrs`·
  `--include-limitation-text`로 그대로 옮긴다(기본은 가장 좁은 공개). 결과는 가져오기와 같이 검증해 `<member>/http-surface.json`에
  쓰고 context의 surface member로 싣는다 — 이 파일이 게시할 artifact다. 원본 member에 선언 측 문서가 없으면 그 단계의 오류다.
- manifest `members`의 surface 항목은 `{name, surface: {source: "imported"|"exported", member?, sha256, name, revision, privacy}}`이고
  artifact 출처는 가져오기 `precomputed`, 내보내기 `isthmus`다.
- **libraries**: `name`·`consumer`·`provider`·`ids`는 trace context와 같다. `publicSymbols`·`symbolMap`은 목록을 직접 쓰거나 root 아래
  JSON 파일(`{root, path}` — 문자열 배열, `{provider, consumer}` 배열)로 준다. 파일은 다른 입력과 같은 경로 규칙(선언한 root 안,
  제어 문자·비밀 이름 거부, 심링크 realpath 검사)으로 읽고, 원문 대신 sha256·항목 수를 manifest `libraries[].inputs`에 적는다.
  `symbol-map`의 `publicSymbols`는 capture만 쓰는 점검 값이라 context에 싣지 않는다(trace는 symbol-map에서 받지 않는다).
  library consumer인 문서 member는 `documents: []`일 수 있다.

**consumer root 계산.** library consumer의 생산자 명령 역방향 순회는 다른 모든 순회(파일 선택이면 2단계까지) 뒤로 미룬다.
root가 provider 순회의 도달에서 나오기 때문이다. platform마다:

1. 후보 = provider 문서의 route-call `symbol.usr`(테스트 소스 제외 — 호출을 감싼 SDK 심볼)와, provider의 같은 platform 역방향
   분석(생산자 명령·사전 계산 모두)에서 **그 호출부 root로부터** 닿은 정점이다. relation-use root에서만 닿은 정점은 SDK 호출의
   영향이 아니라 넣지 않는다. root 목록이 잘린 문서(`rootsTruncated`)는 도달 정점 전부를 넣는다(넘치는 쪽).
2. 선언대로 옮긴다 — `shared`는 같은 문자열(`publicSymbols`가 있으면 그 안만), `symbol-map`은 대응표에 있는 것만. trace의
   [잇는 규칙](#library-공유-sdk-저장소)과 같은 후보·옮김이라, 이 root로 순회하면 trace에 `library-continuation-unrooted`가 남지 않는다.
   link 귀속과 무관한 상위 집합이다(capture root 원칙).
3. 옮긴 id를 consumer의 같은 platform 역방향 순회(생산자 명령) root에 더한다(`--roots-from`·`separator`·`arguments`는 분석
   설정대로). 선택·파일 root처럼 root 위생으로 거르지 않는다 — 앱 그래프에 없는 id는 생산자의 root-not-found(부분 성공)로
   드러나고 trace가 `notInConsumerGraph`로 센다.

조용히 비는 곳은 모두 capture `warnings`(결과 JSON·stderr·manifest)로 드러난다. 이것은 trace gap 코드가 아니라 capture 경고다.

- `library-no-roots`: provider에 route-call 심볼이 없거나, 후보 중 선언으로 옮길 수 있는 id가 하나도 없다(공개 API 밖 개수를
  문구에 싣는다). consumer 분석은 다른 root가 없으면 `no roots`로 건너뛰고, trace는 `library-ids-unmatched`를 남긴다.
- `library-map-entry-missing`: `symbol-map`에서 `publicSymbols`의 SDK id가 호출부에서 닿았는데 대응표에 없다(id는
  `libraries[].platforms[].missingMapEntries`). trace는 그 id를 `notPublic`으로만 세므로 이 경고가 유일한 표시다.
- `library-roots-undelivered`: 옮긴 root가 있는데 consumer에 그 platform의 생산자 명령 역방향 분석이 없고, 사전 계산 분석도 그
  root를 갖지 않는다. trace는 `library-continuation-unrooted`를 남긴다.

manifest `libraries[]`는 `{name, consumer, provider, ids, inputs, platforms: [{platform, callSites, candidates, roots, notPublic,
providerAnalyses, delivered?, undelivered?, missingMapEntries?, notes?}]}`다. provider에 그 platform의 역방향 분석이 없으면 호출부 심볼만
후보라 `notes`에 적는다(공개 API 함수까지 닿지 않는다).

## 현재 범위와 남은 일

- 구현: 단일 project, workspace(member·link·catalog·사전 계산 분석), routes·relations·symbols·files 선택, 조직 경계
  (surface member — [HTTP-SURFACE](HTTP-SURFACE.md), 공유 SDK `libraries` 한 단계 연속).
- **형제 전파 opt-in은 보류**한다. 계획은 이름만 적고(`형제 전파 opt-in`) 무엇을 형제로 볼지(같은 핸들러의 다른
  route, 같은 테이블의 다른 컬럼, 같은 인터페이스의 다른 구현 등)와 전파 범위를 정의하지 않는다. 정의 없이 넣으면
  과대 근사의 크기를 소비자가 가늠할 수 없으므로 계획이 정의할 때까지 넣지 않는다.
- 남은 일: link match의 `interfaces`와 `baseRefs[].pathPrefix`
  (declared-base), check·query의 workspace 매니페스트 수용(지금은 여전히 입력 오류).
  http diff는 [HTTP-DIFF](HTTP-DIFF.md)(`diff --http`)로 들어갔고 workspace member·link 파서와 link 조인을 이 명령과 공유한다.
- upstream route의 전이 추적은 `upstreamDepth`(opt-in, 최대 8단계)로 들어갔다([전이 추적](#전이-추적-upstreamdepth)). 기본은
  여전히 한 단계다.
- 조직 경계의 남은 일: surface의 사전 계산 continuation(게시자 정방향·DB 분석), library 사슬(여러 단계 SDK), 앱 심볼 → SDK →
  route 방향 선택. capture 설정은 surface member(가져오기·내보내기)와 library를 지원한다([위](#capture의-surface-member와-library)).
- 입력 수집은 [`scripts/capture-trace.mjs`](#capture로-한-번에-수집하기)가 맡는다. MCP `trace` 도구는 출력 상한과 함께
  노출했다([MCP](MCP.md)). 합성 예제는 `fixtures/trace/`(단일 project)와 `fixtures/trace-workspace/`(분리된 두 저장소)에
  있다(실제 앱 입력으로 쓸 수 없다). 조직 경계 예제는 `fixtures/http-surface/client/`(가져온 surface)와
  `fixtures/trace-library/`(surface로 가져온 API, SDK provider, `shared`·`symbol-map` consumer 앱 둘)다.
- 구현 공유: 옛 역방향 형식 어댑터와 영향 계약(`LanguageImpact`), JSON 검사, 최단 경로 continuation 탐색, gap 신원·나열,
  context 파일 읽기를 [preflight](PREFLIGHT.md#trace와-공유하는-구현)와 같은 모듈로 쓴다(출력 바이트 변화 없음).
- 생산자 쪽: TS 생산자의 route-decl·relation-use usr와 `reach`/impact의 language-traversal 출력,
  schemagraph impact의 language-traversal 출력은 각 저장소에서 진행 중이다. 옛 schemagraph-impact v1은
  어댑터로 받는다.

### 사전 계산 심볼 목록의 복사 생략

큰 사전 계산 Kotlin snapshot 등은 listing에 `"artifact": "digest-only"`를 지정하면 읽기·파싱·위치 검증과
파일 심볼 선택은 그대로 수행하고 출력 디렉터리의 목록 사본을 생략한다. 기본값은 `"copy"`이며
`digest-only`는 `precomputed` 목록에만 허용한다. capture manifest의 `listingInputs`에 member·platform·
SHA-256·바이트 수·출처와 도구 신원(있으면)을 남긴다. 존재하지 않는 경로를 `artifacts`에 넣지 않는다.
이 옵션은 디스크 복사만 줄이며 목록 읽기·검증 메모리를 줄이지 않는다.

```json
{"platform":"kotlin","precomputed":{"root":"ci","path":"snapshot.json"},"artifact":"digest-only"}
```
