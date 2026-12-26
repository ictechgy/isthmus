import type { SpawnSyncReturns } from 'node:child_process';

export interface RunChildOptions {
  readonly cwd?: string;
  /** 생략하면 저장소를 바꾸는 `GIT_*`, 러너 파일 명령, 인증 토큰을 뺀 현재 환경이다. */
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string | Uint8Array;
  readonly maxBuffer?: number;
  readonly timeout?: number;
  /** 시간 제한·출력 상한에서 먼저 보내는 신호다(기본 SIGTERM). */
  readonly killSignal?: NodeJS.Signals;
  /** 첫 신호 뒤 SIGKILL까지의 유예(ms)다. */
  readonly killGrace?: number;
  readonly stdio?: 'inherit';
}

export type RunChildResult = SpawnSyncReturns<string> & {
  readonly error?: NodeJS.ErrnoException;
};

export function runChild(
  command: string,
  arguments_: readonly string[],
  options?: RunChildOptions,
): RunChildResult;
