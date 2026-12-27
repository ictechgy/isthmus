/** 감사 기록의 절 하나에서 `**이름**: 값` 줄의 값들을 읽는다. */
const fieldValues = (section, name) => section.split(/\r?\n/).filter(line => line.startsWith(`**${name}**: `)).map(line => line.slice(name.length + 6).trim());

/** 센서 실행 하나를 끝내는 이벤트다. */
const terminalEvents = new Set(['SENSOR_PASSED', 'SENSOR_FAILED']);

/**
 * 1 MiB를 넘는 출력을 낸 수정 전 worker를 native dispatcher가 어떻게 기록했는지 나눈다.
 *
 * 같은 입력에서도 dispatcher는 판정을 그대로 읽거나('preserved') worker를 SIGTERM으로 끝내고 판정 없이 `script-error: external-sigterm`만
 * 남긴다('killed'). 제한시간보다 훨씬 이른 종료라 출력이 캡처 상한을 넘은 때문으로 보인다. 둘 다 blocking 게이트를 막는다.
 * 센서 실행이 하나이고 같은 `Fire id`의 결과 이벤트도 하나일 때만 그렇게 나눈다. 'preserved'는 오류 메모가 없는 SENSOR_FAILED,
 * 'killed'는 그 메모를 같은 절에 둔 SENSOR_PASSED다. 그 밖의 기록은 'unexpected'다.
 */
export function unboundedOutputOutcome(audit) {
  // 절은 `---` 줄로 나뉜다. 이벤트가 없는 절(머리말)은 판정에 쓰지 않는다.
  const sections = audit.split(/^---\s*$/m).map(text => ({
    events: fieldValues(text, 'Event'), fires: fieldValues(text, 'Fire id'), notes: fieldValues(text, 'Note').filter(note => note.startsWith('script-error:')),
  }));
  if (sections.some(({ events }) => events.length > 1 || events[0] === 'STAGE_AWAITING_APPROVAL')) return 'unexpected';
  const fired = sections.filter(({ events }) => events[0] === 'SENSOR_FIRED');
  const ended = sections.filter(({ events }) => terminalEvents.has(events[0]));
  if (fired.length !== 1 || ended.length !== 1) return 'unexpected';
  const [{ events: [event], fires, notes }] = ended;
  if (fires.length !== 1 || fired[0].fires.length !== 1 || fires[0] !== fired[0].fires[0]) return 'unexpected';
  // 오류 메모는 결과 이벤트의 절에만 있어야 한다.
  if (sections.reduce((total, section) => total + section.notes.length, 0) !== notes.length) return 'unexpected';
  if (event === 'SENSOR_FAILED') return notes.length === 0 ? 'preserved' : 'unexpected';
  return notes.length === 1 && notes[0] === 'script-error: external-sigterm' ? 'killed' : 'unexpected';
}
