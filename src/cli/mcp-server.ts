import { runCheckCommand } from './check-command.ts';
import { runDiffCommand } from './diff-command.ts';
import { runGraphCommand } from './graph-command.ts';
import { runImpactCommand } from './impact-command.ts';
import { runPreflightCommand } from './preflight-command.ts';
import { runQueryCommand } from './query-command.ts';
import { runRetentionsCommand } from './retentions-command.ts';
import { runTraceCommand } from './trace-command.ts';
import { MAX_TRACE_VIEW_CHAINS, MAX_TRACE_VIEW_ROWS } from '../report/trace-view.ts';
import { MAX_TRACE_UPSTREAM_DEPTH } from '../exchange/trace-context.ts';
import type { CommandResult, ReadTextFile, WriteTextFile } from './command-support.ts';

/**
 * stdio 위의 newline-delimited JSON-RPC 2.0 세션이다.
 *
 * MCP(Model Context Protocol) 클라이언트가 `isthmus serve`를 자식 프로세스로
 * 띄우고 한 줄에 메시지 하나씩 주고받는다. 이 모듈은 프레이밍만 담고, 각
 * 도구 호출은 CLI 명령의 argv로 변환해 같은 실행 경로를 재사용한다 —
 * 보고서 형식·종료 코드·한계 보고가 명령과 정확히 일치하도록 하기 위해서다.
 */

/** 현재 서버가 협상할 수 있는 MCP 프로토콜 개정 목록이다. */
const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

/** JSON-RPC 오류 코드다. 알 수 없는 상수를 만들지 않는다. */
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

/** 한 도구가 tools/list에 노출하는 스키마다. */
interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties: false;
  };
}

const DOCUMENTS_PROPERTY = {
  type: 'array',
  items: { type: 'string' },
  minItems: 2,
  description:
    'Bridge fact document paths to join (GRAPH-EXCHANGE v1/v2 JSON).',
} as const;

/**
 * MCP `trace`의 기본 출력 상한이다. 에이전트 한 번의 응답으로 읽을 만한 크기로 잡았다 — 더 보려면 선택을
 * 좁히거나 상한을 올린다. CLI는 플래그가 없으면 자르지 않지만 MCP는 항상 상한을 넘긴다.
 */
const MCP_TRACE_DEFAULT_CHAINS = 10;
const MCP_TRACE_DEFAULT_ROWS = 25;

const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'contract_diff',
    description: 'Compare explicit HTTP or DB fields across declaration snapshots and fixed clients. Preserves unknown freshness and incomplete coverage; callers are review candidates, never predicted test failures.',
    inputSchema: { type: 'object', properties: {
      before: { ...DOCUMENTS_PROPERTY, minItems: 1 }, after: { ...DOCUMENTS_PROPERTY, minItems: 1 },
      clients: { ...DOCUMENTS_PROPERTY, minItems: 1 }, limit: { type: 'integer', minimum: 1, maximum: 1000 },
      strict: { type: 'boolean' }, compact: { type: 'boolean' },
    }, required: ['before', 'after'], additionalProperties: false },
  },
  {
    name: 'check',
    description:
      'Join bridge fact documents and report unmatched calls and handlers. '
      + 'Findings are review candidates with limitations preserved, not '
      + 'delete approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        documents: DOCUMENTS_PROPERTY,
        strict: {
          type: 'boolean',
          description: 'Exit 1 when the current documents have any error-severity finding. Warnings and limitations do not change the exit code.',
        },
      },
      required: ['documents'],
      additionalProperties: false,
    },
  },
  {
    name: 'query',
    description:
      'Find both sides of a bridge channel or method name across the joined '
      + 'documents.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          description:
            'Channel, method, or qualifiedName to look up, relation:<name> for a '
            + 'persistence relation, or route:[<METHOD> ]<template> for an http route.',
        },
        documents: DOCUMENTS_PROPERTY,
      },
      required: ['name', 'documents'],
      additionalProperties: false,
    },
  },
  {
    name: 'graph',
    description:
      'Render matched bridge boundary edges as a JSON, DOT, or Mermaid graph.',
    inputSchema: {
      type: 'object',
      properties: {
        documents: DOCUMENTS_PROPERTY,
        format: {
          type: 'string',
          enum: ['json', 'dot', 'mermaid'],
        },
      },
      required: ['documents'],
      additionalProperties: false,
    },
  },
  {
    name: 'diff',
    description:
      'Compare bridge observations before and after a change. Reports '
      + 'observed differences only; it does not infer revision order.',
    inputSchema: {
      type: 'object',
      properties: {
        before: DOCUMENTS_PROPERTY,
        after: DOCUMENTS_PROPERTY,
        strict: {
          type: 'boolean',
          description: 'Exit nonzero only for new errors.',
        },
      },
      required: ['before', 'after'],
      additionalProperties: false,
    },
  },
  {
    name: 'impact',
    description:
      'Inspect which bridge dependencies a changed file or symbol reaches. '
      + 'Exactly one of file, symbol, or changes selects the subject. '
      + 'Accepts bridge-facts v1 documents only; use preflight for v2 message and event documents.',
    inputSchema: {
      type: 'object',
      properties: {
        documents: { ...DOCUMENTS_PROPERTY, description: 'Bridge fact document paths to join (GRAPH-EXCHANGE v1 JSON only).' },
        file: { type: 'string', description: 'Changed relative file path.' },
        symbol: { type: 'string', description: 'Changed symbol name or USR.' },
        changes: {
          type: 'string',
          description: 'Path to a changes.json document.',
        },
        runtime: {
          type: 'string',
          description: 'Optional runtime evidence document path.',
        },
        revision: { type: 'string' },
        strict: { type: 'boolean' },
        compact: { type: 'boolean' },
      },
      required: ['documents'],
      additionalProperties: false,
    },
  },
  {
    name: 'preflight',
    description:
      'Trace cross-language impact from a producer analysis context. The '
      + 'context JSON is produced by scripts/capture-preflight.mjs.',
    inputSchema: {
      type: 'object',
      properties: {
        context: {
          type: 'string',
          description: 'Path to the captured preflight context JSON.',
        },
        runtime: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional runtime evidence document paths.',
        },
        expectations: { type: 'string' },
        revision: { type: 'string' },
        summary: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        explain: { type: 'string' },
        strict: { type: 'boolean' },
        compact: { type: 'boolean' },
      },
      required: ['context'],
      additionalProperties: false,
    },
  },
  {
    name: 'retentions',
    description:
      'Produce external retention evidence for a native analyzer. Pass the '
      + 'result to the selected analyzer dead --external-retentions.',
    inputSchema: {
      type: 'object',
      properties: {
        documents: DOCUMENTS_PROPERTY,
        producer: {
          type: 'string',
          enum: ['cartograph', 'kartograph'],
          description: 'Select the Swift or Kotlin receiver analyzer.',
        },
      },
      required: ['documents', 'producer'],
      additionalProperties: false,
    },
  },
  {
    name: 'trace',
    description:
      'Trace route-level impact candidates (API -> tables and DB dependents, API -> client '
      + 'call sites and the client code that uses them) from an isthmus-trace-context, '
      + 'typically written by scripts/capture-trace.mjs. Lists are capped by maxChains '
      + `(default ${MCP_TRACE_DEFAULT_CHAINS}) and maxRows (default ${MCP_TRACE_DEFAULT_ROWS}); `
      + 'cuts are recorded in truncation (omitted lists the first 1000, omittedLists counts all) '
      + 'and summary keeps the uncapped totals. '
      + 'Gaps, truncation, and short lists are not evidence that nothing is affected.',
    inputSchema: {
      type: 'object',
      properties: {
        context: {
          type: 'string',
          minLength: 1,
          description: 'Path to the isthmus-trace-context JSON.',
        },
        maxChains: { type: 'integer', minimum: 1, maximum: MAX_TRACE_VIEW_CHAINS },
        maxRows: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_TRACE_VIEW_ROWS,
          description: 'Cap for every list in the report (per list, not in total).',
        },
        strict: { type: 'boolean', description: 'Exit nonzero when the uncapped trace has gaps.' },
        compact: { type: 'boolean' },
        upstreamDepth: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_TRACE_UPSTREAM_DEPTH,
          description: 'How many upstream route hops to follow (default: the context value, else 1).',
        },
      },
      required: ['context'],
      additionalProperties: false,
    },
  },
];

const TOOL_NAMES = new Map(TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

/** 세션이 외부에 필요로 하는 주입이다. */
export interface McpServerDependencies {
  readonly readTextFile: ReadTextFile;
  /** serve가 CLI와 같은 쓰기 경계를 건네는 자리다. 지금 도구는 파일을 쓰지 않으므로 어느 도구에도 넘기지 않는다. */
  readonly writeTextFile?: WriteTextFile | undefined;
  readonly producerVersion?: string | undefined;
}

/** JSON-RPC 메시지 한 건을 처리해 응답 라인을 반환하는 세션이다. */
export interface McpSession {
  readonly handleLine: (line: string) => Promise<string | undefined>;
}

/**
 * MCP 세션을 만든다. 반환된 handleLine은 한 줄의 JSON-RPC 메시지를 받아
 * 응답이 필요하면 직렬화된 한 줄을, 알림이면 undefined를 돌려준다.
 */
export function createMcpSession(dependencies: McpServerDependencies): McpSession {
  return {
    handleLine: (line) => handleMessage(dependencies, line),
  };
}

async function handleMessage(
  dependencies: McpServerDependencies,
  line: string,
): Promise<string | undefined> {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return JSON.stringify(errorResponse(undefined, PARSE_ERROR, 'Parse error'));
  }
  if (Array.isArray(message)) {
    // MCP는 배치를 쓰지 않는다. 첫 요소의 id도 모르므로 요청 전체를 거부한다.
    return JSON.stringify(
      errorResponse(undefined, INVALID_REQUEST, 'Batch requests are not supported'),
    );
  }
  if (!isRequestMessage(message)) {
    // JSON-RPC 2.0은 검출 가능한 id를 그대로 에코하라고 요구한다 — 형식이
    // 스칼라인 요청의 id는 거절 응답에도 보존한다.
    return JSON.stringify(
      errorResponse(scalarId(message), INVALID_REQUEST, 'Invalid request'),
    );
  }
  if (message.id === undefined) {
    // 알림은 응답하지 않는다. initialized 등 어떤 알림이든 조용히 무시한다.
    return undefined;
  }
  if (!isScalarId(message.id)) {
    return JSON.stringify(
      errorResponse(null, INVALID_REQUEST, 'Request id must be a string, number, or null'),
    );
  }
  let response: JsonRpcResponse;
  try {
    response = await dispatchRequest(dependencies, message.method, message.id, message.params);
  } catch {
    // 명령 실행이나 파일 읽기의 내부 예외로 서버가 죽으면 안 된다 — 세션을 유지하며
    // -32603으로 돌려준다. 원인 본문은 입력 경로·내용을 담을 수 있어 노출하지 않는다.
    response = errorResponse(message.id, INTERNAL_ERROR, 'Internal error');
  }
  return JSON.stringify(response);
}

type JsonRpcId = string | number | null;

function isScalarId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === 'string' || typeof value === 'number';
}

function scalarId(message: unknown): JsonRpcId {
  if (typeof message !== 'object' || message === null) return null;
  const id = (message as Record<string, unknown>).id;
  return isScalarId(id) ? id : null;
}

interface RequestMessage {
  readonly jsonrpc: '2.0';
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: unknown;
}

function isRequestMessage(value: unknown): value is RequestMessage {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.jsonrpc === '2.0' && typeof candidate.method === 'string';
}

interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

async function dispatchRequest(
  dependencies: McpServerDependencies,
  method: string,
  id: string | number | null,
  params: unknown,
): Promise<JsonRpcResponse> {
  switch (method) {
    case 'initialize':
      return initializeResponse(dependencies, id, params);
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    case 'tools/call':
      return toolsCallResult(dependencies, id, params);
    default:
      return errorResponse(id, METHOD_NOT_FOUND, 'Method not found');
  }
}

/** initialize 요청의 프로토콜 버전을 협상하고 서버 정보를 돌려준다. */
function initializeResponse(
  dependencies: McpServerDependencies,
  id: string | number | null,
  params: unknown,
): JsonRpcResponse {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return errorResponse(id, INVALID_PARAMS, 'initialize params must be an object');
  }
  const record = params as Record<string, unknown>;
  if (typeof record.protocolVersion !== 'string' || record.protocolVersion.length === 0) {
    return errorResponse(id, INVALID_PARAMS, 'initialize.params.protocolVersion must be a non-empty string');
  }
  if (
    record.capabilities !== undefined
    && (typeof record.capabilities !== 'object' || record.capabilities === null || Array.isArray(record.capabilities))
  ) {
    return errorResponse(id, INVALID_PARAMS, 'initialize.params.capabilities must be an object');
  }
  if (
    record.clientInfo !== undefined
    && (typeof record.clientInfo !== 'object' || record.clientInfo === null || Array.isArray(record.clientInfo))
  ) {
    return errorResponse(id, INVALID_PARAMS, 'initialize.params.clientInfo must be an object');
  }
  const requested = record.protocolVersion;
  const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[0];
  return {
    jsonrpc: '2.0',
    id,
    result: {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: {
        name: 'isthmus',
        version: dependencies.producerVersion ?? 'unknown',
      },
    },
  };
}

async function toolsCallResult(
  dependencies: McpServerDependencies,
  id: string | number | null,
  params: unknown,
): Promise<JsonRpcResponse> {
  if (!isToolsCallParams(params)) {
    return errorResponse(id, INVALID_PARAMS, 'tools/call requires a name and an arguments object');
  }
  const tool = TOOL_NAMES.get(params.name);
  if (tool === undefined) {
    return errorResponse(id, INVALID_PARAMS, `Unknown tool: ${params.name}`);
  }
  const invalid = validateToolArguments(tool, params.arguments ?? {});
  if (invalid !== undefined) {
    return errorResponse(id, INVALID_PARAMS, invalid);
  }
  const argv = buildToolArgv(params.name, params.arguments ?? {});
  if (argv === undefined) {
    return errorResponse(id, INVALID_PARAMS, 'Invalid tool arguments');
  }
  const result = await runToolCommand(dependencies, argv);
  return { jsonrpc: '2.0', id, result: commandResultContent(result) };
}

function isToolsCallParams(
  value: unknown,
): value is { readonly name: string; readonly arguments?: Record<string, unknown> } {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  // 배열·문자열·null을 빈 인자로 넘겨 읽으면 "필수 인자 없음" 같은 엉뚱한 이유나 성공이 된다.
  return typeof candidate.name === 'string' && (candidate.arguments === undefined ||
    (typeof candidate.arguments === 'object' && candidate.arguments !== null && !Array.isArray(candidate.arguments)));
}

/**
 * tools/list에 광고한 inputSchema 그대로 인자를 검증한다. 스키마와 검증이
 * 같은 정의에서 파생되므로 둘이 어긋날 수 없다 — 알 수 없는 키·타입 위반·
 * enum 밖 값·범위 밖 정수는 명령 실행 전에 -32602로 거부한다.
 */
function validateToolArguments(
  tool: McpToolDefinition,
  args: Record<string, unknown>,
): string | undefined {
  const { properties, required = [] } = tool.inputSchema;
  for (const key of Object.keys(args)) {
    // `in`은 `toString`·`constructor` 같은 상속 이름도 스키마에 있다고 답한다.
    if (!Object.hasOwn(properties, key)) return `Unknown argument: ${key}`;
  }
  for (const key of required) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) return `Missing required argument: ${key}`;
  }
  for (const [key, value] of Object.entries(args)) {
    const property = properties[key] as {
      type?: string; enum?: readonly unknown[]; items?: { type?: string };
      minimum?: number; maximum?: number; minLength?: number; minItems?: number;
    };
    switch (property.type) {
      case 'boolean':
        if (typeof value !== 'boolean') return `Argument ${key} must be a boolean`;
        break;
      case 'string':
        if (typeof value !== 'string') return `Argument ${key} must be a string`;
        if (property.minLength !== undefined && value.length < property.minLength) {
          return `Argument ${key} is too short`;
        }
        break;
      case 'integer':
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          return `Argument ${key} must be an integer`;
        }
        if (property.minimum !== undefined && value < property.minimum) {
          return `Argument ${key} is below the minimum`;
        }
        if (property.maximum !== undefined && value > property.maximum) {
          return `Argument ${key} exceeds the maximum`;
        }
        break;
      case 'array':
        if (!Array.isArray(value) || (property.items?.type === 'string'
            && !value.every((item) => typeof item === 'string'))) {
          return `Argument ${key} must be an array of strings`;
        }
        if (property.minItems !== undefined && value.length < property.minItems) {
          return `Argument ${key} needs at least ${property.minItems} items`;
        }
        break;
      default:
        break;
    }
    if (property.enum !== undefined && !property.enum.includes(value)) {
      return `Argument ${key} is not an allowed value`;
    }
  }
  return undefined;
}

/**
 * 도구 인자를 CLI argv로 변환한다. 스키마 검증을 통과한 인자만 들어오지만,
 * selector 조합처럼 스키마로 표현 못 하는 제약은 여기서도 거른다.
 *
 * 플래그를 모두 앞에 두고 경로·이름 같은 위치 인수는 `--` 뒤에 둔다. 공유 파서는 `--` 앞의 `-` 접두 인수를
 * 자리와 관계없이 플래그로 읽으므로, 경로 원소를 그대로 이어 붙이면 스키마에 없는 플래그(`--update-baseline` 등)가
 * 열린다. diff는 `-` 접두 경로를 사용법 오류로 거부하므로 기존 모양을 유지한다.
 */
function buildToolArgv(
  toolName: string,
  args: Record<string, unknown>,
): readonly string[] | undefined {
  switch (toolName) {
    case 'contract_diff': {
      const before = stringArray(args.before), after = stringArray(args.after);
      const clients = args.clients === undefined ? [] : stringArray(args.clients);
      if (before === undefined || after === undefined || clients === undefined) return undefined;
      if (before.length === 0 || after.length === 0
          || (args.clients !== undefined && clients.length === 0)) return undefined;
      // These arrays delimit CLI argument groups: an option-looking path would
      // change the requested input roles or strictness instead of naming a file.
      if ([...before, ...after, ...clients].some((path) => path.length === 0 || path.startsWith('-'))) {
        return undefined;
      }
      return ['diff', '--contracts', '--before', ...before, '--after', ...after,
        ...(clients.length === 0 ? [] : ['--clients', ...clients]), '--limit', String(args.limit ?? 100),
        ...booleanFlag('--strict', args.strict), ...booleanFlag('--compact', args.compact)];
    }
    case 'check':
      return withDocuments('check', args, (documents) => [
        ...booleanFlag('--strict', args.strict),
        '--',
        ...documents,
      ]);
    case 'query':
      return typeof args.name === 'string' && args.name.length > 0
        ? withDocuments('query', args, (documents) => ['--', args.name as string, ...documents])
        : undefined;
    case 'graph':
      return withDocuments('graph', args, (documents) => [
        ...enumFlag('--format', args.format, ['json', 'dot', 'mermaid']),
        '--',
        ...documents,
      ]);
    case 'diff': {
      const before = stringArray(args.before);
      const after = stringArray(args.after);
      if (before === undefined || after === undefined) return undefined;
      return [
        'diff',
        '--before',
        ...before,
        '--after',
        ...after,
        ...booleanFlag('--strict', args.strict),
      ];
    }
    case 'impact': {
      const selectorCount = ['file', 'symbol', 'changes']
        .filter((key) => args[key] !== undefined).length;
      if (selectorCount !== 1) return undefined;
      return withDocuments('impact', args, (documents) => [
        ...valueFlag('--file', args.file),
        ...valueFlag('--symbol', args.symbol),
        ...valueFlag('--changes', args.changes),
        ...valueFlag('--runtime', args.runtime),
        ...valueFlag('--revision', args.revision),
        ...booleanFlag('--strict', args.strict),
        ...booleanFlag('--compact', args.compact),
        '--',
        ...documents,
      ]);
    }
    case 'preflight': {
      if (typeof args.context !== 'string' || args.context.length === 0) {
        return undefined;
      }
      const runtimePaths = args.runtime === undefined
        ? []
        : stringArray(args.runtime);
      if (runtimePaths === undefined) return undefined;
      const argv = [
        'preflight',
        ...valueFlag('--expectations', args.expectations),
        ...valueFlag('--revision', args.revision),
        ...booleanFlag('--summary', args.summary),
        ...booleanFlag('--strict', args.strict),
        ...booleanFlag('--compact', args.compact),
      ];
      if (typeof args.limit === 'number' && Number.isInteger(args.limit)) {
        argv.push('--limit', String(args.limit));
      }
      argv.push(...valueFlag('--explain', args.explain), '--', args.context, ...runtimePaths);
      return argv;
    }
    case 'trace':
      if (typeof args.context !== 'string' || args.context.length === 0) return undefined;
      return [
        'trace',
        '--max-chains',
        String(typeof args.maxChains === 'number' ? args.maxChains : MCP_TRACE_DEFAULT_CHAINS),
        '--max-rows',
        String(typeof args.maxRows === 'number' ? args.maxRows : MCP_TRACE_DEFAULT_ROWS),
        ...booleanFlag('--strict', args.strict),
        ...booleanFlag('--compact', args.compact),
        ...(typeof args.upstreamDepth === 'number' ? ['--upstream-depth', String(args.upstreamDepth)] : []),
        '--',
        args.context,
      ];
    case 'retentions':
      if (args.producer !== 'cartograph' && args.producer !== 'kartograph') return undefined;
      const retentionTarget = args.producer;
      return withDocuments('retentions', args, (documents) => [
        '--for',
        retentionTarget,
        '--',
        ...documents,
      ]);
    default:
      return undefined;
  }
}

/** documents 인자를 검증하고 argv 앞에 명령 이름을 붙인다. */
function withDocuments(
  command: string,
  args: Record<string, unknown>,
  build: (documents: readonly string[]) => readonly string[],
): readonly string[] | undefined {
  const documents = stringArray(args.documents);
  if (documents === undefined || documents.length < 2) return undefined;
  return [command, ...build(documents)];
}

function stringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.every((item) => typeof item === 'string')
    ? (value as readonly string[])
    : undefined;
}

function booleanFlag(flag: string, value: unknown): readonly string[] {
  return value === true ? [flag] : [];
}

function valueFlag(flag: string, value: unknown): readonly string[] {
  return typeof value === 'string' && value.length > 0 ? [flag, value] : [];
}

function enumFlag(
  flag: string,
  value: unknown,
  allowed: readonly string[],
): readonly string[] {
  return typeof value === 'string' && allowed.includes(value)
    ? [flag, value]
    : [];
}

/** 변환된 argv를 대응하는 명령 실행 함수로 라우팅한다. */
async function runToolCommand(
  dependencies: McpServerDependencies,
  argv: readonly string[],
): Promise<CommandResult> {
  switch (argv[0]) {
    case 'check':
      // MCP 도구는 파일 쓰기 경로를 열지 않는다(docs/MCP.md). 인자가 플래그로 새는 회귀가 생겨도 baseline을
      // 쓰지 못하게 writer를 넘기지 않는다 — check는 `--update-baseline`을 받으면 쓰기 전에 내부 오류로 끝난다.
      return runCheckCommand(
        argv,
        dependencies.readTextFile,
        undefined,
        undefined,
        dependencies.producerVersion,
      );
    case 'query':
      return runQueryCommand(argv, dependencies.readTextFile);
    case 'graph':
      return runGraphCommand(argv, dependencies.readTextFile);
    case 'diff':
      return runDiffCommand(argv, dependencies.readTextFile);
    case 'impact':
      return runImpactCommand(argv, dependencies.readTextFile);
    case 'preflight':
      return runPreflightCommand(argv, dependencies.readTextFile);
    case 'trace':
      return runTraceCommand(argv, dependencies.readTextFile);
    case 'retentions':
      return dependencies.producerVersion === undefined
        ? {
            standardOutput: '',
            standardError: 'Unable to read package metadata.\n',
            exitCode: 2,
          }
        : runRetentionsCommand(
            argv,
            dependencies.readTextFile,
            () => new Date(),
            dependencies.producerVersion,
          );
    default:
      return {
        standardOutput: '',
        standardError: 'Unknown command.\n',
        exitCode: 64,
      };
  }
}

/**
 * 명령 결과를 MCP 도구 응답으로 옮긴다.
 *
 * stdout에 보고서 문서가 있으면 도구는 일을 한 것이므로 isError를 세지 않는다 —
 * query notFound(64)나 check strict(1)의 정답 문서를 프로토콜 오류로 보내면
 * 소비자가 한계와 조사 결과를 놓친다. 문서가 없는 실패(usage 64·internal 2)만
 * isError로 표시하고 stderr를 함께 실어 원인을 남긴다.
 */
function commandResultContent(result: CommandResult): Record<string, unknown> {
  const content: { type: 'text'; text: string }[] = [];
  if (result.standardOutput.length > 0) {
    content.push({ type: 'text', text: result.standardOutput });
  }
  if (result.standardError.length > 0) {
    content.push({ type: 'text', text: result.standardError });
  }
  if (content.length === 0) {
    content.push({ type: 'text', text: '(no output)\n' });
  }
  const isError = result.exitCode === 2
    || (result.exitCode !== 0 && result.standardOutput.length === 0);
  const response: Record<string, unknown> = { content, isError };
  if (!isError && result.standardOutput.trimStart().startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(result.standardOutput);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        response.structuredContent = parsed;
      }
    } catch {
      // JSON이 아닌 출력(dot/mermaid 등)은 텍스트로만 전달한다.
    }
  }
  return response;
}

function errorResponse(
  id: string | number | null | undefined,
  code: number,
  message: string,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id: id ?? null,
    error: { code, message },
  };
}
