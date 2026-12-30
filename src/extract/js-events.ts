import type { BridgeMessageDocument, BridgeMessageFact } from '../exchange/messages.ts';
import { scanJsEvents } from './js-scan.ts';
import { jsTokenizerFor } from './lexer.ts';
import { skippedSourceLimitations } from './js-document.ts';
import { FactBudget } from './fact-budget.ts';
import type { FactLimits } from './fact-budget.ts';
import type { JsSourceFile, SkippedJsSources } from './js-document.ts';

/** 파일별 RN 이벤트 구독을 독립된 v2 전송 문서로 조립한다. 완성된 문서가 `limits`를 넘으면 FactBudgetError를 던진다. */
export function createJsEventFactsDocument(
  files: readonly JsSourceFile[], toolVersion: string, generatedAt: string, project: string,
  skipped: SkippedJsSources = { directories: 0, links: 0 },
  limits?: FactLimits,
): BridgeMessageDocument {
  const document = {
    format: 'bridge-facts' as const, version: 2 as const, transport: 'react-native-event' as const, platform: 'js' as const,
    project, generatedAt, tool: { name: 'isthmus', version: toolVersion },
  };
  const budget = new FactBudget(document, 'react-native', limits);
  const facts: BridgeMessageFact[] = [];
  let unsupported = 0;
  for (const file of files) {
    const scan = scanJsEvents(file.text, jsTokenizerFor(file.path));
    unsupported += scan.unsupported;
    for (const { channel, dynamic, token } of scan.facts) {
      const fact = { kind: 'event-listen' as const, channel, dynamic,
        location: { path: file.path, line: token.line, column: token.column } };
      budget.charge(fact);
      facts.push(fact);
    }
  }
  const dynamic = facts.filter((fact) => fact.dynamic).length;
  const limitations = [
    'rn-event-scan-scope: only stable core RN ESM/CommonJS namespace emitters and direct NativeEventEmitter instances are scanned; let/var instances require module scope; Expo, codegen, wrappers and cross-file emitter bindings are not resolved',
    ...(unsupported ? [`unresolved-js-event-emitters: ${unsupported} emitter bindings or subscriptions could not be resolved`] : []),
    ...(dynamic ? [`dynamic-event-names: ${dynamic} event subscriptions have a non-literal name`] : []),
    ...skippedSourceLimitations(skipped),
  ];
  budget.finish(limitations);
  return { ...document, target: facts.length ? 'react-native' : null, facts, limitations };
}
