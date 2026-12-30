# Lean Harness 허브와 첫 E2E 영속 조인

Tier 2 · 2026-12-30 · 소유 저장소: isthmus · 규칙 정본: [HARNESS.md](../HARNESS.md)

## 문제

9개 저장소에서 리뷰와 수정이 종료 조건 없이 반복됐다. 같은 파일을 한 반례씩 고치면서 회귀가 새로 생겼고, 기존 결함과 이번
PR의 회귀가 섞였다. 완료 근거는 사람이 쓴 보고였다. 호출 추출과 DB 선언을 실제 도구로 잇는 검사도 없었다.

## 불변식

1. 변경 경로가 요구하는 Tier보다 낮은 선언은 통과하지 못한다.
2. 세 번째 리뷰 라운드와, 최근 30일 fix가 3건인 파일의 Tier 2 없는 네 번째 수정은 통과하지 못한다.
3. 호출 측 저장소의 공유 벡터 사본은 액션과 같은 commit의 정본과 같다.
4. PR 본문은 데이터로만 읽는다. 증거는 CI가 만들고 Git에 들어가지 않는다.
5. 교환 형식, `conformance/` 벡터와 해시, npm 패키지 내용, 루트 `action.yml`은 바뀌지 않는다.
6. `verify-db-contracts.mjs`를 두 인자로 부르면 이전과 같은 검사와 출력을 낸다.

## 비목표

- 언어별 테스트 실행, 성능 배율 판정, base/head 사례 재생. 각 저장소의 기존 CI가 맡거나 이후 단계에서 정한다.
- 전체 생산자 × 소비자 조합, 라이브 오라클, 다른 저장소로의 자동 push.
- 브랜치 보호 설정. 필수 검사 지정은 소유자가 GitHub에서 한다.

## 결정

- 판정기는 composite action 하나다. 벤더링하면 판정 로직을 고칠 때마다 8개 동기화 PR이 생긴다. 로컬에서는 옆 checkout의
  같은 스크립트를 실행한다.
- Node 내장 API만 쓰고, 사본 대조는 기존 `conformance-drift.mjs`의 `runDrift`를 다시 쓴다.
- `+40 LoC`는 경고다. 줄 수만으로는 반례 하나를 막는 수정인지 새 기능인지 구분할 수 없다.

## 수용 기준

| 대상 | 확인 |
|---|---|
| Tier 하향, 빠진 항목, 라운드 3, fix 3건, 손댄 사본 | `scripts/graph-harness.test.mjs`에서 실패로 끝난다 |
| 라운드 2, fix 2건, +40줄 | 같은 테스트에서 통과한다 |
| 이 PR 자신 | `graph-harness.yml`이 이 문서로 Tier 2를 통과한다 |
| 영속 조인 세 사례 | `data-contracts.yml`이 고정 commit의 생산자로 실행한다 |

영속 조인은 `better-sqlite3` 호출의 SQL을 tsograph로 추출하고, 같은 SQL을 SQLite로 실행하고, schemagraph가 읽은 카탈로그와
`isthmus check --pairs --strict`로 잇는다.

| SQL | SQLite | 조인 |
|---|---|---|
| `WITH Accounts AS (SELECT Id FROM Users) SELECT Id FROM Accounts` | 1 | `main.Users` 한 쌍, 종료 0 |
| `SELECT Id FROM Accounts` | 7 | `main.Accounts` 한 쌍, 종료 0 |
| `SELECT Id FROM missing_table` | 테이블 없음 | 0쌍, `relation-use-without-decl`, 종료 1 |

## 도입과 복구

1. 이 PR을 병합한다. 2. tsograph와 pythograph가 병합 SHA로 액션을 고정해 시범 적용한다. 3. 나머지 6곳에 적용한다.
4. 오경보가 없음을 확인한 뒤 필수 검사로 지정한다.

문제가 생기면 저장소별로 액션 SHA를 이전 값으로 되돌리거나 `graph-harness.yml`을 지운다. 제품 코드와 벡터는 영향받지 않는다.
