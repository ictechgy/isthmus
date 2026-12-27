/**
 * 1 MiB를 넘는 출력을 낸 수정 전 worker를 native dispatcher가 어떻게 기록했는지 나눈다.
 *
 * 같은 입력에서도 dispatcher는 판정을 그대로 읽거나('preserved') worker를 SIGTERM으로 끝내고 판정 없이 `script-error: external-sigterm`만
 * 남긴다('killed'). 제한시간보다 훨씬 이른 종료라 출력이 캡처 상한을 넘은 때문으로 보인다. 둘 다 blocking 게이트를 막는다.
 * 그 밖의 기록은 'unexpected'다.
 */
export function unboundedOutputOutcome(audit) {
  const failed = audit.includes('**Event**: SENSOR_FAILED');
  const errors = audit.match(/^\*\*Note\*\*: script-error: .*$/gm) ?? [];
  if (audit.includes('**Event**: STAGE_AWAITING_APPROVAL')) return 'unexpected';
  if (failed && errors.length === 0) return 'preserved';
  return !failed && errors.length === 1 && errors[0] === '**Note**: script-error: external-sigterm' ? 'killed' : 'unexpected';
}
