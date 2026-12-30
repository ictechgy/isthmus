# Lean Harness — 9개 저장소 공통 PR 판정 규칙

적용 대상은 isthmus(허브)와 cartograph·kartograph·dartograph·gartograph·rustograph·tsograph·pythograph·schemagraph다.
판정기는 이 저장소의 `scripts/graph-harness.mjs` 하나이고, 각 저장소는 `.github/actions/graph-harness`를
40자 commit SHA로 고정해 부른다. 저장소마다 다른 값은 `.github/harness.json`에만 둔다.

우선순위는 **정답 > 신고된 한계 > 침묵 오답**이다. 모르는 입력은 `dynamic`·`limitations`로 드러낸다.

## Tier와 스펙 카드

| Tier | 대상 | PR 본문에 적는 것 |
|---|---|---|
| 0 | 문서만 | `Tier: 0`과 `Invariant:`(또는 `Summary:`) 한 줄 |
| 1 | 한 저장소의 동작·테스트·빌드 | `Tier:` `Class:` `Invariant:` `Non-Goals:` `Out: fix` 또는 `Out: limitation` |
| 2 | 교환 계약·공유 벡터·판정 규칙·핫스팟 | Tier 1 카드 + `Spec: docs/specs/<slug>.md`(80줄 이하) |

- 변경 경로가 최저 Tier를 정한다. 어느 glob에도 맞지 않는 파일은 Tier 1이다. 낮춰 선언하면 실패한다.
  주석만 바꾼 소스도 경로로는 구분할 수 없어 Tier 1이다.
- 스펙 문서는 PR head에 있어야 한다. 여러 저장소에 걸친 변경은 isthmus에 한 건만 쓰고, 동반 PR은
  `https://github.com/ictechgy/isthmus/blob/<액션과 같은 SHA>/docs/specs/<slug>.md`로 링크한다.
- `.github/harness.json`과 `.github/workflows/graph-harness.yml` 변경은 설정과 무관하게 Tier 2다.

## Hard Gate와 Soft Gate

| 검사 | 판정 |
|---|---|
| `spec-card` | Tier 하향, 빠진 항목, 없는 스펙은 **실패** |
| `review-round` | `Review-Round: 3` 이상은 **실패** |
| `hotspot-30d` | 최근 30일 fix가 3건 이상인 제품 파일을 Tier 2 없이 고치면 **실패** |
| `conformance` | 필수 suite가 하나라도 `current`가 아니면 **실패**. isthmus는 `SHA256SUMS`, 선언 측 schemagraph는 `skipped` |
| `loc-valve` | Tier 2가 아닌데 제품 순증이 +40줄을 넘으면 **경고** |

**AI 리뷰는 Soft Gate다.** 리뷰는 반례 후보를 낼 뿐 머지를 막지 않는다. 지적을 merge-base와 PR head에서 실행해 나눈다.

- base 통과 → head 실패: 이 PR의 회귀다. 고친다.
- 양쪽 실패: 기존 결함이다. 이슈로 옮긴다.
- 재현되지 않음: 사유만 남기고 닫는다.

## 루프 차단

- **최대 2라운드.** R1은 전체 변경, R2는 수정분과 영향받은 불변식만 본다. 제품 코드가 바뀌지 않았으면 다시 리뷰하지 않는다.
  R2 뒤에도 회귀가 남으면 되돌리기·범위 축소·측정된 한계 중 하나를 사람이 정한다. 모델을 바꿔도 R3는 없다.
- **30일 3-Fix 핫스팟.** 기준 브랜치의 비병합 `fix:`·`fix(scope):` 커밋을 파일별로 센다. 네 번째 수정은 근본 원인 스펙이나
  측정된 `limitation`이어야 한다. PR 자신의 커밋은 세지 않는다. 기준 브랜치에서 이름이 바뀐 파일은 새 이름부터 센다.
- **+40 LoC 건전성 밸브.** 반례 하나를 막는 데 제품 코드가 41줄 이상 늘면 예외 분기를 더하지 말고 근본 수정과 한계 신고를
  비교한다. 줄 수는 재검토 신호이며, 지원하던 동작을 버릴 근거가 아니다.
- **측정된 한계**는 발생 건수, `limitations` 방출 테스트, 인접한 정상 입력의 보존 테스트를 함께 낸다.

테스트·문서·fixture·설정 데이터는 핫스팟과 순증에서 뺀다. 더 뺄 경로는 `nonProduction`에 적는다.

## 증거

CI가 PR head에서 만든 `evidence.json`(artifact, 7일 보관)과 job summary만 판정 근거다. Git에 커밋하지 않는다.
필드는 `baseSha`(merge-base)·`headSha`·`testedSha`(실제 checkout)·`runId`·`tier`·`minTier`·`specSha256`·`actionSha`·
`loop`·`checks[]`·`verdict`다. `specSha256`은 카드와 스펙 문서의 해시이고 리뷰 라운드는 넣지 않는다.
이 판정기는 언어별 테스트를 실행하지 않는다. PASS는 위 다섯 검사의 통과이며 제품 정확도의 증거가 아니다.

로컬에서는 변경을 커밋한 뒤 같은 명령으로 확인한다. 종료 코드는 0 PASS, 1 FAIL, 2 사용·설정 오류다.

```bash
node ../isthmus/scripts/graph-harness.mjs --base origin/main --head HEAD --pr-body-file /tmp/pr-body.md
```

## Cut List — 만들지 않는 것

판정기 사본 벤더링, 저장소별 스키마·정책 파일 묶음, 교차 저장소 push 봇, 커밋하는 증거·리뷰 장부, PR마다 도는 전체 조합
매트릭스와 라이브 오라클, 저장소별로 나눈 스킬, AI 만장일치와 R3.
