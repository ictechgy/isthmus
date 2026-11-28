# Handoff

_Last updated: 2026-11-28_

현재 재개 정보다. 규칙은 [AGENTS.md](AGENTS.md), 이전 발행·검증 원장은
[HANDOFF-HISTORY.md](HANDOFF-HISTORY.md)에 보존한다(2026-09-20 인계 원문은 그 파일 끝 절). 과거 Next Steps는
현재 실행 지시가 아니다.

## 현재 상태

- 발행본은 isthmus-cli **0.14.0**(npm `latest`, 2026-11-03)이다. 0.14.0 tarball의 `compatibility.json`은
  저장소 HEAD와 같고 producer 핀은 0.13.0 세트(cartograph 0.25.0·kartograph 0.20.0·dartograph 0.16.1·
  schemagraph 0.7.0·gartograph 0.9.1·rustograph 0.4.1·tsograph 0.10.0·pythograph 0.2.1)다.
- 공개 감시 세트 `compatibility.released.json`은 isthmus 0.13.0이다. 0.14.0으로 올리려면 cold-cache
  workflow(예약·수동 전용)를 0.14.0으로 실행한 기록이 먼저 필요하다. producer 최신 발행본
  (2026-11-03 기준 cartograph 0.30.0·kartograph 0.26.0·dartograph 0.17.0·schemagraph 0.9.0·gartograph 0.11.0·
  rustograph 0.7.0·tsograph 0.11.0·pythograph 0.3.1)의 공식 설치·호환 검증도 아직 없다
  ([COMPATIBILITY](docs/COMPATIBILITY.md)).
- 2026-11-03 계열 검토 후속은 #162(`4f6a874`, 2026-11-04 squash 머지)로 main에 들어갔고 아직 발행되지 않았다
  (CHANGELOG `[Unreleased]`). 독립 Claude 리뷰와 재검증을 거쳤다 — AGENTS.md의 GLM 리뷰는 `packet-ask`가 없는
  환경이라 실행하지 못했다. 포함 내용:
  - http root↔root 정확 매칭 작업 예산(조인당 10,000,000 단위, 넘으면 exit 2)
  - bridge 구성 요건의 target 단위 검사
  - `conformance-drift.mjs`의 케이스 `appliesTo` 판정(`stale-consumer-only`도 드리프트로 셈), 패키지 포함, 주간·수동 드리프트 workflow
  - extract-js `NativeModules` 출처·가림 규칙, 별칭·모듈 객체 접근
  - persistence `case-folded-relations:` 한계와 3부 이름 규칙 명시
  - COMPATIBILITY 발행 상태·설치 예제 핀 정정과 그 핀의 자동 검사
  - 계약 표·README·스킬 현행화, git 2.45 미만에서도 맞는 lazy fetch 격리 테스트
- 2026-11-15~16 js-binding-scope 측정과 그 후속 extract-js 수정·리뷰 반영은 PR #164로 main에 squash 머지됐다
  (`c9549e6`, 2026-11-16, 미발행, CHANGELOG `[Unreleased]`). 커밋별 내용·실제 패키지 비교·적대 입력 시간은
  [HANDOFF-HISTORY](HANDOFF-HISTORY.md)의 "완료 — js-binding-scope 측정과 extract-js 후속 (PR #164)" 절에 옮겼다.
- 2026-11-22 extract-js 블록 범위 바인딩·초기값 본문 수집과 그 네 차례 독립 리뷰 반영은 PR #165로 main에 squash 머지됐다
  (`33cc631`, 미발행, CHANGELOG `[Unreleased]` `### Fixed`). 파서를 지금은 교체하지 않는다는 결정은 PR #166(`30285f9`)으로
  아래 후속 후보에 적었다. 커밋·리뷰 회차별 근거(되돌림 변형, 오라클 시드, 12개 패키지 비교, 시간)는
  [HANDOFF-HISTORY](HANDOFF-HISTORY.md)의 "완료 — extract-js 블록 범위 바인딩 (PR #165)" 절에 옮겼다.
- 2026-11-22 extract-js 레지스트리 출처·템플릿 보간·속성 자리 호출 수정(기록된 결함 B2·S2·b07)과 그 세 차례 독립 리뷰 반영은
  PR #167로 main에 squash 머지됐다(`4a3e99d`, 2026-11-23, 미발행, CHANGELOG `[Unreleased]` `### Fixed`). 커밋·리뷰 회차별 근거(되돌림
  변형, 오라클 모드·시드, 12개 패키지 비교, 시간)는 [HANDOFF-HISTORY](HANDOFF-HISTORY.md)의 "완료 — extract-js 레지스트리 출처·템플릿
  보간·속성 자리 호출 (PR #167)" 절에 옮겼다.
- 2026-11-25 extract-js 템플릿 보간 안 정규식 리터럴 수정(후속 후보 "extract-js 보간 경계")과 그 독립 리뷰 반영은 PR #168로 main에
  squash 머지됐다(`4dc8e33`, 2026-11-26, 미발행, CHANGELOG `[Unreleased]` `### Fixed`). 커밋·리뷰 회차별 근거(되돌림 변형, TS 파서
  오라클, 실제 파일 948개, 12개 패키지 비교, 시간)는 [HANDOFF-HISTORY](HANDOFF-HISTORY.md)의 "완료 — extract-js 보간 안 정규식 리터럴
  (PR #168)" 절에 옮겼다.
- 2026-11-28 브랜치 `ccr-37904670-hxdjsx`(main `4dc8e33`에서 다시 시작, 조정자가 PR #169로 열었다 — 헤드 `91a9298`까지 푸시됨, 리뷰
  반영 커밋은 미푸시): 계열 6차 배치
  "더 개선할 것을 찾아 개선하라"로 후속 후보에 있던 "extract-js 남은 파일 전역 지도"(기록된 결함 B2의 남은 부분 — react-native 모듈
  객체 출처가 이름 단위, 지금은 "extract-js 모듈 객체 출처" 항목)를 고쳤다(CHANGELOG `[Unreleased]` `### Fixed` 첫 항목, `src/extract/js-scan.ts`).
  - 결함: 모듈 객체 판정(`isReactNativeNamespace`·`propertyBaseSpecifier`)이 이름별 지도(`requireSpecifiers`·`requireModules`·
    `interopDefaultModules`·import)만 봐서, 한 범위의 `const RN = require('react-native')`나 import가 다른 범위의 같은 이름(대역,
    값 없는 `let`, 재대입, for 머리 변수, 선언 없는 전역)을 모듈 객체로 만들었다.
  - 재현(main `4dc8e33`, `node src/cli/main.ts extract-js <file> --project .`): `function f() { const RN = require('react-native'); }`
    뒤 `function g() { const RN = mock; RN.NativeModules.B.b(); }` → 거짓 `module-import B@2`·`method-invoke B.b@2`, 한계는
    js-binding-scope 입구 하나뿐이다. 같은 `g`의 `const { NativeModules } = RN` 뒤 접근, `import * as RN`·`import RN` 뒤 지역 대역·값
    없는 `let RN`, `let RN = require(…); RN = mock;`, 다른 함수의 재대입, `_interopRequireDefault`·`_interopRequireWildcard` 대역,
    `RN.TurboModuleRegistry.get`·`RN.requireNativeComponent`, Expo `Core.requireNativeModule`, for 머리 변수도 같다. 고친 뒤 모두 사실
    없이 센다 — 속성 자리 접근은 `unattributed-js-native-modules:`에, 구조 분해한 `NativeModules`의 쓰임은 `js-binding-scope:`에 하나씩
    (아래 PR #169 리뷰 반영).
  - 고침: 블록 범위 표와 같은 `ScopedBindingTable`을 하나 더 둔다(모듈 객체 출처 표). 수집 중에는 모든 이름의 선언·재대입을
    기록만 하고(`bindingEvents` — 어느 이름이 모듈 객체 이름인지는 수집이 끝나야 안다), 동결 뒤 이름 판정이 모듈 객체로 아는 이름의
    기록만 넣는다. 선언의 모듈 객체 출처(`require()`로 시작하는 초기값의 specifier, 모듈 객체 하나, 기본 import 변환)는 그 선언의
    `literal`로 싣는다 — 같은 출처의 `var` 재선언만 값을 지킨다. 위치 판정과 이름 판정이 둘 다 모듈 객체일 때만 읽어, 결과는 이름
    판정(main)의 부분집합이다(식 본문 화살표·`catch` 매개변수·함수/클래스 이름은 표에 없어 위치만 보면 새 거짓 사실이 날 수 있다).
    이름 판정이 react-native인 이름은 위치가 아니라고 다른 모듈(`requireModules`)로 넘어가지 않는다. 읽지 않게 된 속성 자리 접근은
    기존 경로가 `unattributed-js-native-modules:`로 센다. `{ NativeModules } = RN` 구조 분해는 처음에 `nameOnlyRegistrySource`가 한 번만
    셌다 — 리뷰 반영(아래)에서 쓰임마다 세게 바꿨다.
  - 근거: 새 테스트(`js-document.test.ts` 1개 — 거짓 사실 18꼴, 유지 사실 21개, 부분집합 가드 3꼴; 오라클 `moduleObject` 두 모드
    `imported`·`global`, 시드 1·2)는 main에서 실패한다. 되돌림 변형 14종이 모두 테스트에 잡힌다(처음 보고한 "16종"은
    잘못 센 수다 — 모듈 객체를 이름으로만, `requireModules`를
    이름으로만, 기본 import 변환을 이름으로만, 구조 분해 계수 없음, 이름 판정 생략, 재대입 미반영, 선언 없는 위치를 이름으로, 네임스페이스
    변환 선언을 react-native로 보지 않음, 표에서 `require()` 이름·기본 import 이름 누락, 네임스페이스 변환·`require()` 모듈 출처 누락,
    정하지 못한 위치를 바깥으로, 이름이 react-native인데 다른 모듈로 넘어감). 수집 중 잠정 답을 바꾼 변형은 관찰할 수 없다 — 그 답은
    수집 중 레지스트리 출처 표에만 들어가고, 그 표는 읽히지 않은 채 동결 뒤 다시 만들어진다.
  - 오라클 넓은 실행(이 브랜치, × 1,500회): 모듈 객체 `imported`·`global` 시드 1~60(각 65,345개)에서 문제 0이다. main은 시드 1~3
    (3,242개)에서 679·1,423개가 틀린다. 기존 모드(기본·확장·레지스트리·별칭·충돌·충돌+확장) 시드 1~10은 판정·귀속·계수 합이 main과
    같다. 생성 프로그램 105,000개(7모드 × 시드 1~10 × 1,500)에서 이 브랜치의 사실은 main 사실의 부분집합이다(새 사실 0). 모듈 객체
    두 모드 시드 1~10에서 main의 거짓 method-invoke 3,197·6,956개를 모두 거두고, 오라클 기준이 참인 호출 488·235개(라벨 블록·분류하지
    못한 블록의 `var`, 블록 밖 `var`, 넓게 잡힌 for 머리 뒤 — 오라클은 끌어올린 `var`를 선언 앞에서도 값으로 본다)는 사실 대신 센다.
  - 손으로 쓴 적대 입력 54개(재현 꼴, 유지 꼴, 식 본문 화살표·`catch` 매개변수, import와 같은 이름의 안쪽 `require()`, 같은 이름의
    마지막 선언이 다른 모듈, 형제 함수 각자의 선언, 같은 출처 `var` 재선언, 타입 주석, `__importDefault`, 대입 대상·`typeof`·인자·
    계산 접근·중첩 패턴)를 main과 비교했다: 새 사실 0, 거둔 사실은 모두 거짓이거나 정하지 못한 위치이고 센다. 거둔 접근에서
    나온 값을 main이 `js-binding-scope:`(`const C = RN.NativeModules.Camera`)·`dynamic-module-names:`(`RN.NativeModules[name]`)·
    `dynamic-component-names:`(`RN.requireNativeComponent(viewName)`)로 세던 것은 하나씩 `unattributed-js-native-modules:`로 옮는다(리뷰
    SF2 — 그 셋이 그만큼 줄 수 있다). 깊이 5,000·10,000으로 중첩한 함수(홀수 단계마다
    대역)에서 main은 접근 5,000·10,000개를 모두 사실로 냈고, 이 브랜치는 참인 맨 바깥 하나만 사실로 내고 나머지를 센다.
  - 공개 패키지 18개(PR #165 목록 12개와 react-native-permissions 5.7.0·react-native-image-picker 8.3.0·react-native-maps 1.29.11·
    @react-native-community/datetimepicker 9.3.0·react-native-share 12.3.1·react-native-fs 2.20.0): 사실·한계·`--events` 출력이 main과
    바이트 단위로 같다(생성 시각 제외). 그중 17개 파일이 `_reactNative.NativeModules` 같은 모듈 객체 속성 접근을 쓴다 — 모두 모듈 범위
    바인딩이다.
  - 시간(CPU 시간, 세 번의 최솟값, main/이 브랜치, 부하 13~17): typescript.js 추출 3.44/3.40초. 형제 함수 2만·4만 개(`const RN =
    require('react-native')`와 대역을 번갈아) 1.62/1.60·2.74/2.74초, 재대입·구조 분해 2만·4만 개 2.14/2.17·3.44/3.03초, 모듈 객체가
    아닌 선언 2만·4만 개 1.53/1.51·2.35/2.72초(노드 시작 약 0.5초 포함). 중첩 5,000·10,000단계 0.94/0.91·1.15/1.04초이고 호출 스택을
    넘기지 않는다.
  - 검증(`12da1f0`·`8de8f9d`, 부하 20~31): `npm run verify`의 타입 검사·호환성·conformance 352는 통과했다. 제품 테스트 1,439개 중
    1,438개가 통과하고 커버리지는 라인 99.22·분기 95.34·함수 98.43이다(`js-scan.ts` 99.55/93.53/99.53). 실패 하나는 템플릿·모듈 객체가
    없는 벽시계 선형 시간 테스트(`js-scan.test.ts` "같은 범위의 var 재선언…", 상한 6초)로, 세 번 모두 8.6~9.2초였다(그중 한 번은
    `--test-concurrency=2`). 같은 부하에서 main 워크트리의 `npm test`도 같은 테스트가 9.1초로 실패했다. 그 입력의 CPU 시간은
    main/이 브랜치 0.56/0.55초로 같고, 이 브랜치에서 따로 돌리면 2.1초로 통과한다. 그 실패로 건너뛴 뒤 단계(Phase 0 조인 15, clean
    build, 스크립트 225, CLI 0/1/2/64·패키지 계약)는 따로 돌려 통과했다. 부하가 없는 CI에서 전체 게이트를 다시 확인해야 한다. GLM
    리뷰는 `packet-ask`가 없어 실행하지 못했다.
  - 2026-11-28 PR #169(헤드 `91a9298`) 독립 리뷰 반영(같은 브랜치, 그 위에 커밋, 미푸시). 차단 없음, 고칠 것 2·잔소리 2 — 모두 계수
    쪽이다. 리뷰는 부분집합 성질·표와 `scopes`의 일치·새 시드 61~160·선형성·벽시계 테스트 설명을 확인했다.
    - SF1 구조 분해 계수 붕괴: 이름으로만 모듈 객체인 원천에서 구조 분해한 `NativeModules`를 `nameOnlyRegistrySource`가 한 번만
      세고, 거기서 만든 읽기는 `validateRegistryReads`가 세지 않고 거뒀다. 그래서 `use(NativeModules.A)` 셋(main 사실 셋·js-binding-scope
      3)이 unattributed 1로, `NativeModules[a]` 셋(dynamic-module-names 3)도 1로 줄었다. 고침: 그 선언에 `REGISTRY_AT_RISK_VALUE`를 줘
      정하지 못한 레지스트리 선언 규칙(`registryUndecided`)으로 쓰임마다 js-binding-scope 첫 수로 센다 — 멤버·계산 접근, 값으로 넘긴
      이름, 거기서 만든 바인딩의 쓰임이다. 재대입하면 값이 살아남지 못한 그 선언도 전처럼 하나 센다. 리뷰가 권한 배럴 import 경로
      (멤버 접근만 셈)는 쓰지 않았다 — 값으로 넘긴 이름(main은 동적 사실)과 재대입 뒤 접근이 조용히 사라진다. 재현(main → 이
      커밋): 위 셋 → js-binding-scope 3, 계산 접근 셋 → 3, `use(NativeModules); if (NativeModules) {}` → 2(main dynamic 2), `let` 재대입
      → 3(main 3), 쓰임 없음 → 0(main 0).
    - 넓은 오라클이 찾은 기존 조용한 누락: 모듈 객체 모드에 구조 분해 별칭 호출(`const { NativeModules: K1 } = RN; K1.Cam.go();`)을
      더하자 시드 1~60에서 모드마다 31개가 "귀속도 계수도 아님"이었다(`91a9298`도 같다). 원천을 정하지 못한 매개변수 목록(`wrap(RN)`
      뒤 다음 줄 블록)이나 이름 있는 함수식 이름이 가린다고 본 위치(안쪽 `const RN = require('react-native')`가 이긴다)다 — main도
      사실도 계수도 없었다. 확실한 매개변수가 차지할 때만 세지 않고(`certainlyParameter`), 나머지는 같은 규칙으로 센다.
    - SF2: `RN.requireNativeComponent(viewName)`의 `dynamic-component-names:`도 하나씩 unattributed로 옮는다(main 1 → 0·unattributed 1,
      세 접근 섞은 꼴 dynamic 2+1 → unattributed 3). CHANGELOG·GRAPH-EXCHANGE·이 문서의 줄 수 있는 계수 목록에 더했다.
    - 잔소리: 클래스 필드·JSX 속성을 재대입으로 읽는 꼴을 CHANGELOG에, 이름 단위 구조 분해 잔여와 `_rn.default` 구조 분해를 후속
      후보에 적었다.
    - 근거: 문서 테스트에 구조 분해 8꼴·매개변수 원천 3꼴·옮는 계수 3꼴(동적·컴포넌트·값 넘김)을 더했고, `91a9298`·main에서 실패한다.
      되돌림 변형 17종이 잡힌다 — 앞 14종 중 "구조 분해 계수 없음"을 새 넷(원천을 AT_RISK로 두지 않음, 재대입 선언 미계수, 한
      번만 셈, `isShadowed`로 매개변수 판정)으로 바꿨다. 수집 중 잠정 답 변형은 여전히 관찰할 수 없다. 오라클 모듈 객체 두 모드는 시드 1~60(각 65,664개)·새 시드 61~100(각 43,999개)에서 문제
      0이고, 기존 모드 시드 1~10은 main과 같다. 구조 분해 꼴을 포함한 생성 프로그램 105,000개에서 새 사실 0이다. 손으로 쓴 입력 88개도
      새 사실 0이고, 거둔 접근은 접근마다 센다(main이 사실과 값 탈출로 두 번 세던 접근은 한 번). 공개 패키지 18개 출력은 main과
      같다.
    - 검증(`6a300d2`, 부하 6~12): `npm run verify` 전체 통과 — 타입 검사, 호환성, conformance 352, 제품 테스트 1,439개 모두 통과(커버리지
      라인 99.22·분기 95.31·함수 98.43, `js-scan.ts` 99.55/93.60/99.53, 위 벽시계 선형 시간 테스트 3.1초), Phase 0 조인 15, clean build,
      스크립트 225, CLI 0/1/2/64·패키지 계약. GLM 리뷰는 `packet-ask`가 없어 실행하지 못했다.
- 생산자 사본 드리프트는 `node scripts/conformance-drift.mjs <producer>=<checkout> ...`로 본다. 이 후속 직전에는
  cartograph·kartograph의 `http-limitation-scope.json`만 생산자 케이스 차이였고, 나머지는 consumer 전용 케이스 차이
  (`stale-consumer-only`, 드리프트로 셈)였다. tsograph는 그 consumer 전용 `dispatch.validate` 케이스를 실행한다.

## 후속 후보 (사용자가 고르기 전에는 착수하지 않는다)

- 생산자 버전 경보: 검증 세트보다 오래된 생산자 문서를 알리는 소비자 한계를 시도했지만, 한계가 `impact --strict`
  등 엄격 게이트의 "분석 공백"으로 세어져 종료 코드가 0→1로 바뀌었다. 게이트에 들지 않는 별도 notice 채널이
  필요하며 출력 계약 설계가 먼저다.
- 새 공유 suite(열 인코딩, persistence 이름, limitation 접두사 목록): 생산자 8곳이 함께 바뀐다.
- bridge 문서가 스캔한 target을 밝히는 선택 필드(`scannedTargets` 초안, GRAPH-EXCHANGE)의 생산자 합의.
- extract-js 모듈 객체 출처: `NativeModules` 레지스트리 출처(PR #167)에 이어 react-native·Expo **모듈 객체** 출처도 2026-11-28
  브랜치에서 위치를 덮는 선언으로 판정한다(위 현재 상태). 남은 것: 이름 판정을 함께 요구하므로 같은 이름의 마지막 선언이 다른
  모듈이면(`function f() { const RN = require('react-native'); RN.NativeModules.A.a(); } function g() { const RN = require('other'); }`)
  f의 참 호출도 전처럼 센다 — 위치만 보려면 먼저 가림 공백(아래)을 메워야 한다. 정하지 못한 위치(라벨 블록·분류하지 못한 블록의
  `var`, 블록 밖 `var`, 넓게 잡힌 for 머리 뒤, 재대입)의 참 호출은 사실 대신 센다. 원천이 이름으로도 모듈 객체가 아닌 구조 분해
  (`const { NativeModules } = mock`, 확실한 매개변수 원천 포함)는 전처럼 세지 않는다 — `mock.NativeModules.X` 속성 접근은 세는 것과
  비대칭이다(기존 동작). 같은 이름의 클래스 필드(`class K { RN = 1 }`)·JSX 속성(`<View RN={1} />`)을 재대입으로 읽어(`reassignsName`)
  그 바인딩의 참 호출도 센다. 구조 분해 이름 판정의 이름 단위 잔여(PR #169 리뷰가 기록만 하라고 함, 기존 동작): 원천이 무엇이든
  `const { TurboModuleRegistry } = mock`·`const { requireNativeComponent } = mock`·Expo `const { requireNativeModule } = Core`(대역 `Core`)
  뒤 호출은 이름으로 API로 읽어 거짓 사실을 낸다. Babel 기본 import 변환의 `const { NativeModules } = _rn.default` 구조 분해는
  레지스트리로 읽지 않고 따로 세지도 않는다(그 뒤 `NativeModules.A.a()`가 사실도 계수도 없다).
- extract-js 가림 공백(기존 동작): 블록 범위 표에 넣지 않는 이름 — `catch (M)` 매개변수, 함수·클래스 선언 이름, 식 본문
  화살표 매개변수(`M => M.x()`, `(M) => M.x()`) — 은 같은 이름의 바깥 모듈 바인딩을 가리지 않아 그 안의 호출이 바깥 모듈로 귀속될 수
  있다. 레지스트리 이름도 같다(전역 `NativeModules`, import 별칭, `= RN` 별칭 — `(NativeModules) => NativeModules.Camera.take()`가 거짓
  사실). PR #167이 새로 연 `require('react-native')` 별칭 출처만 그 이름이 이런 자리에 쓰이면 사실 대신 센다. JSX 속성 `name={…}`은 재대입으로 읽혀 같은 이름 바인딩을 지운다(사실이 줄 뿐이다).
  속성 자리 API로 만든 초기값(`var M = _reactNative.NativeModules.A`)은 바인딩이 아니어서 Babel 출력의 `M.x()`는 귀속되지
  않는다(초기값을 js-binding-scope로 센다).
- extract-js 4차 리뷰가 기록만 하라고 한 기존 결함 중 B2(레지스트리 출처가 이름 단위)·S2(템플릿 보간)·`b07`(`foo.function(M)` 뒤
  다음 줄 `{`)은 PR #167에서 고쳤다(위 현재 상태). 남은 것: JSX 글자 `<View>a M = 1</View>`의 `M = 1`을 재대입으로 읽는다(사실이
  계수가 될 뿐이다).
- extract-js 보간 경계: 보간 안 정규식 리터럴(`` `${s.replace(/"/g, '')}` ``)은 2026-11-25 브랜치에서 고쳤다(위 현재 상태). main처럼
  나눗셈으로 남는 자리: `)`·`}` 바로 뒤(`if (x) /re/`·`while (x) /re/`·`for (;;) /re/`·블록 `}`), `of`·`...`·`<`·`++`/`--`·`>` 뒤
  (`for (m of /re/)`·`[.../re/]`·`a < /re/`·`++/re/.lastIndex`·`<RegExp>/x/`), async 함수·생성기 안 `await`·`yield` 뒤, `>`로 시작하는
  정규식(`/>"/`), `>` 뒤 `/`로 시작하는 JSX 글자. 보간 안 JSX 글자의 따옴표는 문자열 시작으로 읽는다(기존 동작). main에서 정규식 둘의
  오인이 상쇄되던 보간(`` `${f(/"/g, />"/)}` ``)은 하나만 고쳐져 템플릿이 이어질 수 있다. 보간 밖 코드의 정규식 판정(`isRegexPosition`)은 바꾸지 않았다 — 문맥 키워드(`get`·
  `of` 등)·TS non-null `!` 뒤 나눗셈을 정규식으로 읽어 다음 `/`나 줄 끝까지를 한 토큰으로 삼킨다(기존 동작).
- extract-js 보간 안 이름(PR #167에서 넣은 근사): 보간은 이름을 찾는 데만 다시 토큰화한다. 대입·증감·`for`가 있는 보간은 대입
  대상이 될 수 있는 이름을 모두 대상이 확실하지 않은 재대입으로 보고(`${a ? M : (N = 1)}`의 M도), 보간 안 함수의 매개변수·선언과 TS
  템플릿 리터럴 타입 안 이름도 템플릿 위치의 바인딩으로 센다 — 과다 계수 쪽이다. 보간 안 호출은 귀속하지 않는다.
- extract-js 레지스트리 별칭에서 만든 바인딩(기존 동작): 모듈 식 판정은 이름 그대로인 `NativeModules.X`만 바인딩한다. 별칭의
  `const C = NM.Cam`(`import { NativeModules as NM }`·`{ NativeModules: NM } = RN`)과 `const NM = require('react-native').NativeModules`·
  `const NM = RN.NativeModules`는 사실·계수는 내지만(초기값을 한 번 센다) 바인딩하지 않아 그 뒤 `C.go()`·`NM.Cam.go()`는 쓰임마다
  세지 않는다. 오라클 `alias` 모드는 이 꼴을 내지 않는다. 같은 쪽 기존 부정확: `const NativeModules = require('react-native')`(모듈
  객체 전체)와 `const { NativeModules } = require('react-native').Foo`도 레지스트리로 읽는다(specifier만 본다).
- extract-js 객체 키·메서드 이름 자리의 `NativeModules`(기존 동작, main부터): `{ NativeModules: 1 }`의 키와 `class K { *NativeModules()
  {} }`·`get NativeModules() {}`의 이름을 베어 레지스트리 값으로 읽어 동적 `module-import NativeModules`를 낸다(`dynamic-module-names:`로
  센다 — 정적 거짓 사실은 아니다). react-native 0.88.1 `index.js:307`의 게터 `get NativeModules() { return require(…).default; }`가 이
  꼴이다 — 그 자리는 실제로 레지스트리를 내보내므로 사실을 지울지(공개 패키지 출력이 바뀐다) 대신 셀지를 정해야 한다. 레지스트리
  별칭(`NM`)은 PR #167에서 이름 자리로 건너뛴다.
- extract-js require 별칭 위험 판정의 과다 발동(PR #167, 세는 쪽): `const { NativeModules: NM } = require('react-native')`의 이름이
  표가 가리지 않는 자리에도 쓰이는지를 넓게 본다 — TS 함수 타입 `type F = (NM: string) => void;`, 기본값 `(x = NM) => x`, 괄호로 감싼
  반환 타입을 읽지 못한 목록도 위험으로 본다. 그 파일의 참 `NM.Camera.open()`은 사실 대신 계수가 된다(main은 이 출처를 읽지 않아
  사실이 없었다). 좁히려면 타입 별칭·타입 주석 자리의 함수 타입과 기본값 식을 가르면 된다.
- extract-js 같은 범위 `var` 재선언 앞의 참 호출(PR #167 S1의 결과, 기존 규칙): `var C = NativeModules.Camera; const D = C; D.take();
  { const NativeModules = mock; var C = NativeModules.Camera; }`의 `D.take()`는 실행하면 네이티브 Camera를 부르지만, 그 `var`가 두 값을
  가져 묶음 전체를 거두므로 사실 없이 첫 초기값만 센다(main·`55aef42`는 `Camera.take`, `af6e204`는 `Camera.take`와 계수 1). 같은 범위의
  다른 값 재선언은 초기값을 세는 기존 규칙이다. 위치마다 그때까지의 선언만 보면 살릴 수 있지만 `var` 끌어올림 때문에 앞 위치도 뒤
  선언의 값일 수 있어(함수 안 재대입) 지금은 하지 않는다.
- extract-js 잠정 분류의 과다 계수(3차 리뷰 반영, 건전성은 오라클로 확인): 메서드 약칭의 매개변수가 바깥 모듈 바인딩과 같은
  이름이면 그 쓰임을 세고, 메서드 본문의 `var`는 범위를 정하지 못한 선언이라 그 쓰임과 바깥 같은 이름 블록 선언의 쓰임을 센다.
  추상·오버로드 시그니처의 매개변수 이름은 값 쓰임으로 세어질 수 있다. JSX 글자 안의 `NAME = …`은 선언 초기값 안에서도 재대입으로
  읽혀 그 바인딩의 쓰임이 사실 대신 계수가 된다(JSX를 토큰으로 나누지 않는 렉서의 기존 한계, 리뷰 u02). `if`·`for`·`while`·
  `switch`·`with` 이름의 메서드는 제어문으로 읽는다(`catch` 메서드만 `try` 뒤가 아닌 것으로 가른다).
- extract-js 수집 중 값 포착(2026-11-22 2차 리뷰 반영 중 확인, 기존 동작 — main부터): 별칭 `const N = M`·`export { M }`은 수집 순서대로
  그때의 해석을 포착한다. 같은 함수에서 뒤에 끌어올린 `var M`(`function g() { const N = M; var M = fake; N.go(); }` — 실행하면
  `undefined.go()`로 죽는 코드)이나 다른 함수의 뒤 재대입(`function f() { const N = M; N.go(); } function g() { M = fake; }`, 호출 순서에
  따라 거짓)을 반영하지 않아 거짓 `A.go`가 남는다. 동결 뒤 별칭·export 원천을 다시 해석해 달라지면 그 값을 거두고 세면 고칠 수 있다.
- extract-js JSX 글자의 선언 오인(2차 리뷰 n20, 인위적 입력): JSX 글자 `We will let Camera: know`의 `let Camera:`를 타입 주석이 붙은
  선언으로 읽어 같은 이름 바깥 바인딩의 `Camera.take()`가 조용히 사라진다. JSX를 토큰으로 나누지 않는 렉서라 가르려면 JSX 인식이
  필요하다.
- extract-js 정하지 못한 범위의 정밀도(2차 리뷰 반영, 건전성은 오라클로 확인): 사이 묶음은 그 var를 감싼 블록뿐 아니라 묶음 전체의
  모듈 쓰임을 세고, 대상이 확실하지 않은 재대입은 바깥 묶음의 쓰임을 센다 — 진실이 귀속 가능한 호출도 세어질 수 있다(과다 계수).
- extract-js 남은 관찰 공백(리뷰 반영 중 확인, 모두 js-binding-scope로 셈): 중첩 제네릭 인수를 둔 API 호출
  (`requireNativeModule<A<B>>('X')`, `>>` 한 토큰)은 호출로 읽지 않는다. JSX는 토큰으로 나누지 않아 `</Text>`의 `/`가
  정규식으로 읽힐 수 있고, 줄 끝 JSX `>`·`/>`는 ASI 피연산자 끝으로 보지 않는다(비교 `>`와 구분 불가). JSX 형제 자식
  `{a}{NativeModules.Info.version}`의 두 번째 `{…}`는 블록으로 보여 그 값이 버려지는 식 문장으로 분류된다(재검토 N-d).
  타입 매개변수 기본값이 있는 제네릭 화살표 `<T = X,>(x) => {…}`는 `=` 때문에 한 덩어리로 건너뛰지 못해, 쉼표가
  선언자 목록을 다시 열고 뒤 객체 리터럴을 패턴으로 읽는다(재검토 N-c, import 없이 전역 NativeModules를 읽는 파일만 영향).
- extract-js 파서 교체(2026-11-22 사용자가 판단을 맡김 → 지금은 하지 않는다): 손으로 쓴 토큰 스캐너라 PR #165의 독립 리뷰
  네 번마다 새 오인 형태가 나왔다. TypeScript 컴파일러 API·acorn 같은 실제 파서로 바꾸면 이 계열이 사라지지만 의존성과
  설계가 크게 바뀐다. 지금은 "토큰이 증명할 때만 확실, 나머지는 센다" 원칙과 정적 범위 오라클로 거짓 사실을 막는다. 위에 기록한
  결함(B2·S2 등)을 고치다 같은 계열의 오인이 다시 나오면 교체를 먼저 검토한다.
- 발행 workflow·npm provenance(외부 권한 필요), 파일별 커버리지 하한.

## 머지 뒤 바로 알아 둘 것

- 새 주간 `conformance-drift` workflow는 생산자 7곳이 isthmus `c76e105` 벡터를 다시 벤더링한 PR을 머지하기
  전까지 실패한다(예상된 신호). 그 PR들은 같은 계열 검토 배치(각 저장소 브랜치 `ccr-37904670-hxdjsx`)로 열려 있다.
- 다음 릴리스(0.15.0 후보)는 `[Unreleased]`를 발행한다. `compatibility.json` 생산자 핀은 공식 설치·cold-cache
  검증 기록이 생긴 뒤에만 올린다.
- js-binding-scope 줄의 문구가 바뀌었다. 고정 문구 전체를 맞추던 사용처는 `js-binding-scope:` 접두사로 바꿔야 한다
  (저장소 안 사용처는 없다. `experiments/real-corpus/results`의 옛 문구는 0.7.0 실행 기록이라 그대로 둔다).
  `unattributed-js-native-modules:`(미발행) 메시지도 추적되지 않는 객체의 속성 접근까지 설명하도록 바뀌었다.
- extract-js 수정으로 사실이 늘거나 줄 수 있다: 세미콜론 없는 코드·for-of 뒤·import 없는 전역 NativeModules
  파일은 사실이 늘고, 출처 모를 객체의 속성 API(`jest.requireActual('react-native').NativeModules.X` 포함)와 홀수
  체인 위치의 거짓 귀속은 사라진다. `check --strict` 결과가 바뀔 수 있다.
- (PR #165, 머지됨) js-binding-scope 문구에 "redeclared", "used outside the block a declaration is scoped to", "where the scan cannot
  tell which declaration or parameter applies"가 더해졌다(접두사
  그대로). 함수형 컴포넌트·훅에서 바인딩하는 앱 소스는 method-invoke·module-import 사실이 늘고, 형제 범위의 같은 이름·안쪽
  대역으로 생긴 거짓 귀속은 사라진다. 라벨·맨 블록·다음 줄 `{` 메서드 안 var, 복합·구조 분해 재대입, 모듈 멤버 구조 분해는
  사실 대신 계수가 되고, 매개변수 타입 주석이 가리던 import 호출은 미귀속 계수(`unattributed-js-*-calls`)에 다시 든다.
  `check --strict`·`impact --strict` 결과가 바뀔 수 있다.
- (PR #167, 머지됨) js-binding-scope 문구에 "or used inside a template interpolation"이 더해졌다(접두사·수 위치 그대로). 테스트 도우미의
  `NativeModules` 대역·다른 함수의 별칭이 내던 거짓 module-import·method-invoke는 사라지고, 블록 밖 `var`·재대입한 레지스트리
  바인딩의 접근, 템플릿 보간 안의 모듈 쓰임은 사실 대신 계수가 된다. `foo.bar(M)` 뒤 다음 줄 블록 안 호출은 계수 대신 사실이 된다.
  PR #167 리뷰 반영으로 대역에서 꺼낸 바인딩(`const Camera = NativeModules['Camera']`)의 거짓 method-invoke도 사라지고(정하지 못하면
  쓰임마다 센다), 레지스트리 별칭과 이름이 같은 로컬 모듈 바인딩·`require('react-native')` 별칭 구조 분해의 호출은 사실이 되며,
  보간 안 레지스트리 별칭 쓰임은 첫 수에 든다. 델타 리뷰 반영으로 react-native가 아닌 모듈의 require로 가져온 `NativeModules`의 접근이
  `unattributed-js-native-modules:`에 들고(react-native 0.88.1에 새 줄, 3), 다른 모듈에서 가져온 원천에서 꺼낸 바인딩의 쓰임이 첫 수에
  든다. `check --strict`·`impact --strict` 결과가 바뀔 수 있다.

- (PR #168, 머지됨) 템플릿 보간 안 정규식 리터럴 뒤 코드를 읽는다 — 그 템플릿에 삼켜졌던 뒤 코드의 사실·계수가 나타나고(사실이 늘 수
  있다), 삼킨 구간이 가리던 안쪽 선언 때문에 생긴 거짓 사실은 사라진다. 삼킨 구간의 주석·문자열을 코드로 읽어 센 입구(`import` 낱말
  등)와 "브리지 API를 언급하는 템플릿" 입구가 줄 수 있다. main에서 정규식 둘의 오인이 상쇄되던 보간(`` `${f(/"/g, />"/)}` ``)만은
  템플릿이 뒤 코드로 이어질 수 있다. `check --strict`·`impact --strict` 결과가 바뀔 수 있다.

- (이 브랜치) react-native·Expo 모듈 객체(`RN.NativeModules.X.m()`·`RN.TurboModuleRegistry.get()`·`RN.requireNativeComponent()`·
  `Core.requireNativeModule()`, `const { NativeModules } = RN`)는 그 위치를 차지한 선언이 모듈 객체일 때만 읽는다. 같은 이름의 대역·
  재대입·선언 없는 전역에서 나던 거짓 사실이 사라지고, 정하지 못한 위치의 참 호출도 사실 대신 센다. 거둔 속성 자리 접근은
  `unattributed-js-native-modules:`(새 줄일 수 있다)로, 그런 원천에서 구조 분해한 `NativeModules`의 쓰임은 `js-binding-scope:` 첫 수로
  하나씩 센다. `dynamic-module-names:`·`dynamic-component-names:`는 줄 수 있고 `js-binding-scope:`는 줄거나 늘 수 있다. 사실은 늘지
  않는다. `check --strict`·`impact --strict` 결과가 바뀔 수 있다.

## Resume Prompt

HANDOFF.md와 적용 AGENTS.md를 읽고 branch/status를 확인해줘. isthmus-cli 0.14.0은 발행됐고, 2026-11-03 계열
검토 후속(#162)과 js-binding-scope 측정·extract-js 후속(#164)은 main에 머지됐으나 미발행(`[Unreleased]`)이다.
2026-11-22 extract-js 블록 범위 바인딩(#165)과 레지스트리 출처·템플릿 보간·속성 자리 호출 수정(#167), 2026-11-25 템플릿 보간 안
정규식 리터럴 수정(#168)도 main에 머지됐다(미발행). 모듈 객체 출처를 위치로 판정하는 수정은 브랜치 `ccr-37904670-hxdjsx`(main
`4dc8e33`에서 시작)에 있다 — 푸시·PR 여부는 `git status`와 GitHub로 확인한다. 발행 여부는 npm registry로 확인하고, 위 후속 후보와 릴리스는 내가 고르기 전에 착수하지 마.
