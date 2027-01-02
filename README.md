# isthmus

<img src="https://raw.githubusercontent.com/ictechgy/isthmus/main/icon.png" alt="isthmus's heron mascot" width="112" height="112" align="right">

**Your agent greps. `isthmus` catches what grep can't see — broken App ↔ API ↔ DB contracts before commit.**

[한국어 문서](README.ko.md)

A server route changes from `DELETE /api/v1/orders/:id` to `POST /api/v1/orders/:id/cancel`, while a web ``fetch(`/api/v1/orders/${id}`)`` and an iOS/Android client keep calling the old one. Type checkers (`tsc`, `swiftc`, `kotlinc`) and `grep` all pass. `isthmus` joins per-language graph facts across string boundaries — HTTP routes, mobile native bridges, SQL/ORM tables — and reports the break before you commit.

## 30-Second Quickstart

> **Note:** the npm package is `isthmus-cli`. Bare `npx isthmus` resolves to an unrelated package.

```bash
# 1. Check the HTTP contract between a server and a client directory — no workspace manifest, no config
npx isthmus-cli try ./server ./web

# 2. Guard every edit: silent on safe edits, a short warning when a client call breaks
npx isthmus-cli guard --claude-hook   # prints a ready-to-paste Claude Code PostToolUse hook
```

When an edit breaks a client caller, `guard` prints a compact packet of 5–12 lines:

```text
[isthmus-guard] BREAKS 2 client call(s) (2 proven)
  ✗ [js] DELETE /api/v1/orders/{} (method-mismatch) <- src/ordersApi.ts:5  | return fetch(`/api/v1/orders/${id}`, { method: 'DELETE' });
  ✗ [swift] DELETE /api/v1/orders/{} (method-mismatch) <- ios/Orders/OrdersEndpoint.swift:44  (OrdersEndpoint.cancel)
unknown: 1 coverage gap(s) (run isthmus diff --http for full evidence)
Action: update the broken caller(s) above or restore the previous route.
```

`try` and `guard` choose the language producer for each directory from its manifest and run it, so that producer must be installed and on `PATH`:

| Manifest in the directory | Producer |
| --- | --- |
| `go.mod` | gartograph |
| `Cargo.toml` | rustograph |
| `pyproject.toml`, `requirements.txt`, `manage.py` | pythograph |
| `pubspec.yaml` | dartograph (client only) |
| `Package.swift` | cartograph (client only) |
| `build.gradle.kts`, `build.gradle` | kartograph |
| `package.json` | tsograph (`--tsograph <bin>` overrides the executable) |

When several manifests exist, the first row that matches wins. A directory without a supported manifest exits 2. Saved `bridge-facts` JSON files are accepted in place of directories.

## Output for agents: `--format agent`

`try` and `guard` default to `--format agent`: short plain text sized for a coding agent's context.

| Flag | Output | Use it for |
| --- | --- | --- |
| `--format agent` (default) | One status line, up to 8 broken calls with `file:line` and the source line, and an `unknown:` line when coverage gaps remain | Agent hooks and terminals |
| `--format json` | `try`: an `isthmus-try` v1 document. `guard`: the full `isthmus-http-diff` v1 document | Scripts, CI and complete evidence |
| `--strict` | Same output; exit code 1 when a call is broken | Failing a hook or a CI step |

How to read it:

- **Silence is the normal case.** `guard` prints 0 bytes and exits 0 when the edited file is not one of the server's route-declaring files recorded in the cache, when its content hash is unchanged, or when no client call breaks.
- **Markers.** `✗` is a call that matched its route exactly before the edit and no longer binds. `?` is a call that bound through a looser match. `~ … REBOUND` is a call that now binds a different route.
- **`unknown:` is not "nothing breaks".** It counts coverage gaps. Re-run with `--format json`, or run `isthmus diff --http`, before you rely on the result.
- **Exit codes.** Without `--strict` both commands exit 0 even when they report breaks, so read the text. Usage errors exit 64 and tool failures exit 2.
- **Hook setup.** `guard --claude-hook` prints the hook JSON. Adjust its `--server`, `--client` and `--cache` paths to your repository. The first run, or `--init`, records the current routes in the cache file; later runs compare against it.

Agents that speak MCP can call the other commands through [`isthmus serve`](docs/MCP.md), and [`Skills/isthmus/SKILL.md`](Skills/isthmus/SKILL.md) teaches an agent when to query before it deletes or renames a bridge handler.

## When to use `grep` vs `isthmus`

| Task | Best tool | Why |
| --- | --- | --- |
| Symbol lookup or 1-hop callers inside one repository | **`grep` / LSP** | Faster (`~10ms`), no setup, and accurate for unique names |
| A server route or HTTP method change that may break web, iOS or Android callers | **`isthmus try` / `isthmus guard`** | Each language and repository spells the URL template differently, so `grep` misses callers without telling you |
| Mobile native bridges (`MethodChannel`, Pigeon, RN/Expo) and dead-code false positives | **`isthmus check` / `retentions`** | Compilers cannot see handlers dispatched by string |
| A DB column or view change → backend ORM/SQL → API → app | **`isthmus trace` / `diff --contracts`** | One query joins SQL, server handlers and clients |

## One Front Door, Eight Language Engines

`isthmus` is the single entry point. Eight language producers export standardized `bridge-facts` documents into it:
[tsograph](https://github.com/ictechgy/tsograph) (TS/JS) ·
[pythograph](https://github.com/ictechgy/pythograph) (Python) ·
[gartograph](https://github.com/ictechgy/gartograph) (Go) ·
[rustograph](https://github.com/ictechgy/rustograph) (Rust) ·
[dartograph](https://github.com/ictechgy/dartograph) (Dart/Flutter) ·
[cartograph](https://github.com/ictechgy/cartograph) (Swift/iOS) ·
[kartograph](https://github.com/ictechgy/kartograph) (Kotlin/Java) ·
[schemagraph](https://github.com/ictechgy/schemagraph) (SQL/DB).

This checkout targets **isthmus-cli 0.17.0**. Its compatible producer set is
cartograph **0.25.0**, kartograph **0.20.0**, dartograph **0.16.1**, schemagraph **0.7.0**,
gartograph **0.9.1**, rustograph **0.4.1**, tsograph **0.10.0**, and pythograph **0.2.1**.
Install commands, a fixed end-to-end example and a CI sketch are in
[compatible versions](docs/COMPATIBILITY.md) (Korean). The npm release and the set verified for
public installs are tracked separately, so confirm the published version on
[npm](https://www.npmjs.com/package/isthmus-cli).

## Install

Requires Node.js 22.18.0 or later.

```bash
npm install --global isthmus-cli   # the CLI is then available as `isthmus`
isthmus --help
isthmus --version

npx isthmus-cli --help             # one-off run without installing
```

Producers install separately; the pinned commands are in [compatible versions](docs/COMPATIBILITY.md).

## Commands

| Command | What it answers | Details |
| --- | --- | --- |
| `try` | Do the client calls match the server routes right now, with no config? | [Quickstart](#30-second-quickstart) |
| `guard` | Did this edit break a client call? | [Agent output](#output-for-agents---format-agent) |
| `check` | Which bridge calls, routes and relations have no counterpart? | [What `check` reports](#what-check-reports) |
| `query` | Where are both sides of one channel, method, `relation:<name>` or `route:<template>`? | [Query and graph](#query-and-graph) |
| `graph` | What are the matched boundary edges (JSON, DOT, Mermaid)? | [Query and graph](#query-and-graph) |
| `diff` | What changed between two snapshots: bridge connections, `--http` route surface, `--contracts` fields? | [Diff](#comparing-before-and-after-a-change), [HTTP-DIFF](docs/HTTP-DIFF.md), [CONTRACT-DIFF](docs/CONTRACT-DIFF.md) |
| `trace` | From a route, relation, symbol or file, which DB dependents and client code are affected? | [TRACE](docs/TRACE.md) |
| `trace-navigation` | Which HTTP calls and backend routes does a screen URL reach? | [NAVIGATION](docs/NAVIGATION.md) |
| `task` | What does one trace task look like with input evidence and recorded tests? (experimental) | [TASK-EVIDENCE](docs/TASK-EVIDENCE.md) |
| `impact` | Which bridge dependencies does a file or symbol change touch? | [IMPACT](docs/IMPACT.md) |
| `preflight` | What is the cross-language impact of a change, from producer analysis context? | [PREFLIGHT](docs/PREFLIGHT.md) |
| `verify-runtime` | Do recorded calls meet the declared scenario expectations? | [RUNTIME](docs/RUNTIME.md) |
| `retentions` | Which native handlers must cartograph or kartograph keep? | [Retention evidence](#retention-evidence) |
| `extract-js` | Which native modules and components does React Native JS/TS call? | [React Native](#react-native-caller-facts) |
| `surface export` | How do I publish a server's routes to another organization without its internals? | [HTTP-SURFACE](docs/HTTP-SURFACE.md) |
| `init` / `doctor` | Scaffold a capture config / validate it and its executable paths | [PREFLIGHT](docs/PREFLIGHT.md) |
| `serve` | The same commands as MCP tools over stdio | [MCP](docs/MCP.md) |

`isthmus help <command>` prints one command's usage.

## How it works

Some calls cross a boundary **by string name**, where a compiler index cannot follow them:
`MethodChannel('com.example/camera')`, `NativeModules.CameraModule`, a URL template, a table name.
As a result:

- cartograph reports a Swift handler that Flutter calls as **unused** — a false positive
- per-language analysis alone struggles to catch "Dart calls `invokeMethod('takePhoto')` but
  no Swift handler exists" **before the build** — a runtime crash
- "this channel exists in Swift but nothing in Dart calls it" is a cross-boundary fact that no
  single per-language tool can judge

isthmus joins the **facts** each language tool exports (channel and method names, registration
and invocation sites, route declarations and calls, relation declarations and uses) by key,
builds the edges that cross the boundary, and answers those questions. It then hands the result
**back to cartograph and kartograph as retention evidence** — "keep Swift
`CameraHandler.takePhoto`, because `lib/camera.dart:42` calls it over channel
`com.example/camera`".

There are three join domains:

```
bridge        cartograph · kartograph · dartograph · JS/TS extractor (extract-js)  ─┐
http          tsograph · pythograph · gartograph · rustograph                       │
              kartograph · cartograph · dartograph                                  ├─▶ isthmus
persistence   gartograph · rustograph · kartograph · cartograph · dartograph        │
              schemagraph (SQL catalog)                                            ─┘

isthmus ──▶ boundary edges · mismatch reports · retention evidence
```

isthmus itself is small. The heavy lifting — interpreting each language — falls to the
sister tools.

## Usage

The CLI reads JSON files produced by the sister tools. Only `try`, `guard` and the optional
capture workflows run producers themselves.

### Checking a native bridge

```bash
isthmus check dart-bridges.json swift-bridges.json            # report
isthmus check dart-bridges.json swift-bridges.json --strict   # exit 1 on bridge errors, for CI
```

Every consuming command requires at least one caller-side (dart/js) and one receiver-side
(swift/kotlin) platform document. Given only one side, it refuses with exit code 2 rather than
misreading a one-sided observation as a boundary mismatch.

<details>
<summary>Option parsing and input file rules</summary>

Options may appear before or after the input files in any command (`isthmus graph --format dot
dart-bridges.json swift-bridges.json` works). Because a value that starts with `-` is always
read as the next option, paths or names that begin with `-` go after a `--` separator, which
ends option parsing: `isthmus query -- -unusual-name dart-bridges.json swift-bridges.json`.
`-h`/`--help` shows help from any position, `isthmus help <command>` names a command's usage,
and an unknown command prints the root help.

Input failure messages state the cause (read failure, JSON error, exchange contract violation,
project mismatch, missing platform composition, size limit), the input position, and how to
resolve it, and never expose input bodies or paths.

Input paths must name regular files. FIFOs, devices, and directories, including process
substitution `<(...)` and a piped `/dev/stdin`, are refused as a read failure (exit code 2)
without being opened; save such input to a file first. A file larger in bytes than three times
the text size limit for that input ([input limits](docs/GRAPH-EXCHANGE.md#입력-자원-상한)) is
refused with the same size-limit message without being read, and a file that grows while it is
read stops one byte past that bound.

</details>

### React Native caller facts

For a React Native app, `isthmus extract-js` produces the caller-side document
itself — pass JS/TS files or directories, and feed the result to `check`
alongside the Swift and Kotlin documents the sister tools emit:

```bash
isthmus extract-js src/ --project . > js-bridges.json
isthmus check js-bridges.json ios-bridges.json android-bridges.json
```

The output is the same `bridge-facts` version 1 document the sister tools
produce, so every consuming command accepts it unchanged.

`extract-js` reads `NativeModules.*`, `TurboModuleRegistry.get*`,
`requireNativeComponent`/`codegenNativeComponent`, `requireNativeModule`-family calls, and
resolved member calls. Module and component facts join by name inside the `react-native` target.
An optional `mechanism` field keeps the core and Expo resolution paths apart — cartograph and
kartograph scan the Expo Modules DSL and mark those exports `mechanism: "expo"` — and
`optional: true` marks absence-tolerant lookups such as `requireOptionalNativeModule`. The
resolution rules and the token-scan observation scope are in
[`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md).

<details>
<summary>Which directories `extract-js` skips</summary>

Directory inputs skip `node_modules`, VCS and tool-cache directories anywhere, and
`dist`/`build`/`coverage`/`out` and hidden directories directly under the root given with
`--project`. The same names deeper in the tree, or anywhere when `--project` is omitted, may hold
sources, so skipping them, like skipping a symbolic link, is reported as `skipped-js-sources:`, and
`check` then reports unused native handlers, exports and events as `-unverified`. Pass such a
directory as an extra input to have it read. More than 10,000 files, 200,000 directory entries,
64 levels, or 100,000 facts exits 2.

</details>

**RN event boundaries.** `extract-js --events` and the sister tools' `bridges --rn-events`
produce a separate v2 transport for core RN global events. `--events` selects an event-only
document; run a separate `extract-js` command without that flag for v1 module, component and
method facts. `check`, `query`, `graph`, and `diff` join literal names, and unmatched
subscriptions or emissions are warnings. Expo module events and preflight/runtime comparison are
outside this scope. See the [contract and scan scope](docs/BRIDGE-RN-EVENTS.md).

### HTTP routes (in development)

`try` and `guard` are the short path. For saved documents, `check` and `query` consume
`target: "http"` facts: server `route-decl`, client `route-call` and OpenAPI `route-contract`
join by (HTTP method, canonical path template) with segment matching, specificity, path
constraints, and four path-anchor combinations.

```bash
isthmus check server-routes.json openapi.json android-calls.json ios-calls.json --pairs
isthmus query 'route:GET /api/v1/items/{}' server-routes.json android-calls.json
```

Calls are attributed to a declaration side only by exact `service` strings, or when nobody
declares one; unattributed calls are counted, never printed. Errors are reported only when every
precondition is proven, and a spec-only side never produces `route-call-without-decl`. Request
and response fields, query parameters and headers are not compared here.

<details>
<summary>Issue identity, match quality, limitation scopes and dispatch models</summary>

- **Identity.** http issues add a fifth identity element, `scope` (the `service` string, or
  `default` when no declaration side declares one), to code, target, channel, and method.
  Baseline entries, SARIF `partialFingerprints`, and Code Quality fingerprints of other domains
  are unchanged.
- **`--pairs`.** Each http match is `{domain: "http", scope, key: {method, template}, quality,
  uses, decls, contracts}`. `key` is the declaration-side route a call reached, and `quality` is
  one of `exact`, `suffix`, `any-method`, `head-as-get`, `options-any`, `catch-all`,
  `param-to-literal`, or `param-to-literal-constrained`.
- **`query route:[<METHOD> ]<template>[ <scope>]`** finds one scoped route key, its attributed
  callers, declarations and contracts, and proven prefix candidates of dynamic calls.
- **Limitation scopes.** An http document may scope a limitation to the requests it can hide
  (`limitationScopes` entries with `templates`, `templatePrefixes`, `templateSuffixes`, and
  optional `methods`). A server- or contract-side gap then blocks error judgement only for calls
  that may fall inside the scope, and a client-side gap only for declarations such hidden calls
  may reach. Unscoped limitations keep their document-wide effect
  ([contract](docs/GRAPH-EXCHANGE.md#http-limitation-스코프)).
- **Dispatch.** Server documents declare how routes dispatch: `specificity` (most specific
  template wins) or `registration-order` (Django, via pythograph's `platform: "python"`
  documents: within one document's `order.group` the earliest matching registration receives the
  call). Order only selects match targets, so it never creates a new error. An earlier
  registration that covers every path and method of a later one reports `route-decl-shadowed`,
  and one that covers only its paths reports `route-decl-path-shadowed` (both warnings,
  [contract](docs/GRAPH-EXCHANGE.md#디스패치-모델)).
- **Not consumed yet.** `graph`, `impact`, `retentions`, `preflight`, and `diff` without `--http`
  reject http documents, and documents that use not-yet-implemented draft fields (workspace
  manifests) fail with exit code 2.

See the HTTP section of [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md) and
[`docs/HTTP-WRAPPERS.md`](docs/HTTP-WRAPPERS.md).

</details>

#### Route surface diff: `diff --http`

```bash
isthmus diff --http --before base.http.json --after head.http.json \
  --clients clients.http.json --fail-on error,incomplete
isthmus diff --http --before base.workspace.json --after head.workspace.json --strict
```

`diff --http` compares one server's (or spec's) routes at two revisions and evaluates one fixed
set of client calls against both. It reports the calls that bound at base and no longer bind at
head. Unattributed, dynamic or unscanned calls always produce explicit incompleteness findings,
so an empty result never claims that no client breaks.

<details>
<summary>Modes, findings and `--fail-on`</summary>

- **Modes.** Client calls come from `--clients` (surface mode), or from the client members of
  the head `isthmus-workspace` manifest (workspace mode, when server and clients live in
  separate repositories).
- **Findings** (`isthmus-http-diff` v1): added and removed routes (method + canonical template);
  changed path constraints, trailing slash, catch-all, and case sensitivity; and, per removed or
  changed route, `removed-bound-route` and `changed-bound-route` (with `-unverified` variants
  that list the unproven preconditions per call) or `rebound-route-calls` for calls that now
  bind a different route.
- **`--fail-on`** takes finding codes, `error`, `warning`, or `incomplete`; unknown tokens are a
  usage error (64). The `--http` flag must directly follow `diff`.

See [`docs/HTTP-DIFF.md`](docs/HTTP-DIFF.md) for the design, the CI procedure, and a sample
workflow.

</details>

The repository root is also a composite GitHub Action (in development) that runs this on every pull
request: it captures base and head in the same checkout with your capture config (producer installation
stays your workflow's job), runs `diff --http`, traces the routes with non-info findings, and posts the
broken calls, affected tables and client code as a job summary or a sticky comment, with incompleteness
stated first. See [`docs/CI.md`](docs/CI.md) (Korean) for single-repository and two-repository setups.

#### Field-level changes: `diff --contracts`

```bash
isthmus diff --contracts --before base.facts.json --after head.facts.json \
  --clients released-client.facts.json --limit 100 --compact
```

For explicit HTTP or DB field changes at the same route or relation, `diff --contracts` keeps
independent before/after caller evidence, unknown freshness and bounded coverage. See
[`docs/CONTRACT-DIFF.md`](docs/CONTRACT-DIFF.md).

### Persistence: code ↔ database schema

The `persistence` domain joins code-side `relation-use` facts with catalog `relation-decl`
facts. `check` reports uses without declarations, ambiguous unqualified names, column references
missing from the catalog, and declarations no code references.

```bash
isthmus check code-facts.json sql-facts.json --pairs
isthmus query relation:users code-facts.json sql-facts.json
```

By default `check` only counts matched relations and columns. `--pairs` lists which code use
met which catalog declaration as a top-level `matches` array, and `query relation:<name>`
resolves one relation with the same join rules.

<details>
<summary>Producers, `--pairs` contract and `query relation:` rules</summary>

`gartograph schema` exports Go-side `relation-use` facts (typed `database/sql`, sqlx, and gorm
calls; SQL literals; `TableName()` bindings; `db`/`sql`/`gorm` column tags) and
`schemagraph facts` exports catalog `relation-decl` facts. `rustograph schema`,
`kartograph schema`, `cartograph schema`, and `dartograph schema` export the same
`relation-use` facts for Rust, Kotlin/Java, Swift, and Dart (sqflite, sqlite3, postgres, drift,
floor). `catalog-coverage:` and `unjoined-dynamic-relations:` limitations downgrade findings to
`*-unverified` when a producer saw less than the whole schema. See the persistence section of
[`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md) for the contract.

Each match is `{domain: "persistence", key: {relation, column?}, uses, decls}`. `key.relation` is
the declaration the join resolved to, so an unqualified `users` and a qualified `public.users`
that resolve to the same table merge into one match; endpoints copy the fact's `platform`,
`location`, and `symbol` unchanged (a use's `symbol.usr` is the producer's impact id, a
declaration's `symbol.qualifiedName` is the schemagraph vertex id). Everything else in the report —
summary, issues, baseline suppression, and the `--strict` decision — is byte-identical to a run
without the flag. `--pairs` is valid only with the default `--format json` (with `sarif` or
`codequality` it is a usage error, exit 64), and more than 100,000 use and declaration endpoints
fail with exit code 2 instead of a partial list. `query relation:<name>` resolves one relation with
the same join rules (qualified names exactly, unqualified names by their last segment only when one
declaration matches, several candidates reported as `ambiguous`) and returns its uses,
declarations, per-column evidence, and check issues. A bridge channel or method whose own name
starts with `relation:` is still found by that name when no relation of that name exists; when a
relation also matches, the relation wins and the bridge key is queried by its qualifiedName (for
example `flutter:relation%3Afoo`). See the
[manual persistence round trip](docs/PERSISTENCE-TRACE.md) for feeding these ids to
kartograph/cartograph `impact` and `schemagraph impact`, or `trace` below to join saved producer
traversals in one step.

</details>

### Route impact trace (in development)

```bash
isthmus trace trace-context.json --strict --compact
```

`trace` reads an `isthmus-trace-context` v1 file with one selection — routes, relations,
symbols or files — and joins saved producer traversals by exact producer ids. From a route it
follows the handler to the tables it uses and their database dependents, and the attributed
calls to the affected client code. Relations and symbols go the other way. The report is always
`complete: false`: anything it could not follow is a `gap`, never "not reached", and `--strict`
exits 1 while a gap remains.

<details>
<summary>Inputs, workspaces, evidence tiers, output caps and one-run capture</summary>

- **Inputs.** The context lists one project's http and persistence documents or, when the
  server and clients live in separate repositories, workspace `members` (each with its own
  project root, revision, documents, and analyses) joined by `links`. Producer traversals are
  `language-traversal` v1, or the existing `schemagraph-impact`, `kartograph-impact`, cartograph
  `change-impact`, and dartograph impact reports through adapters. An artifact precomputed
  elsewhere (for example on a client macOS CI) is accepted with its declared `sha256` and source
  revision.
- **File selections** select every symbol located in the files — a file-level
  over-approximation, reported as the `file-selection-coarse` notice, which does not fail
  `--strict`.
- **Entry points.** With a producer that reports `symbol.entries` (tsograph
  `impact --entry-points`), relation, symbol, and file selections also list observed pages and
  server actions under `chains[].entryPoints`, with witness paths and evidence tiers. They stay
  separate from HTTP routes, and page marks do not prove RSC rendering. isthmus-cli 0.12.0+
  supports this optional extension; 0.11.0 rejects it.
- **Workspaces.** Persistence and language traversals stay inside a member and http joins only
  along declared links, so a table change reaches client code in another repository. When a
  calling member also declares routes, a call whose reverse reach hits one of that member's own
  route handlers lists that route under `upstreamRoutes` — one hop by default;
  `--upstream-depth` (context `upstreamDepth`, up to 8) follows those callers transitively
  (cycles become a notice, stops stay gaps).
- **Evidence.** Every id in the output comes from a producer, unattributed calls are only
  counted, and reruns are byte-identical. Each reach carries the producer's evidence tier
  (`direct`, `bound`, `candidate`, or `unassessed`). Missing symbols or analyses, truncation,
  stale revisions, unclassified entry points, hops that rest only on possible-implementation
  dispatch edges, and handlers whose forward reach passes unlinked call sites are `gaps`;
  notices alone do not fail `--strict`.
- **Output caps.** `--max-chains` and `--max-rows` cap the output lists and record every cut in
  `truncation`; the summary and exit code still describe the full report. The MCP `trace` tool
  always applies these caps.
- **One-run capture.** `node scripts/capture-trace.mjs capture.json` (shipped in the npm
  package) runs the producer fact commands, `isthmus check --pairs`, and the producer
  traversals, copies precomputed artifacts with their `sha256`, and writes the trace context
  plus a manifest of producer versions and revisions. Children run from argument arrays without
  a shell, with a timeout per step, and every path must stay inside the declared roots. Its git
  queries do not run the analysed repository's filter drivers, fsmonitor, external diff or
  textconv, do not enter submodules, and never lazy-fetch, so a partial clone missing a needed
  object fails instead of fetching it (git older than 2.45 cannot turn lazy fetch off and fails
  first). A file that git-lfs or another filter normalizes can therefore appear changed, and set
  the capture's `dirty`, when its stat data is stale; run `git update-index --refresh` on a
  trusted checkout before collecting.

The full contract, including capture, is in [`docs/TRACE.md`](docs/TRACE.md) (Korean; see
[capture](docs/TRACE.md#capture로-한-번에-수집하기)).

</details>

Related commands:

- `isthmus task trace-context.json --evidence evidence.json --limit 20` is an experimental,
  read-only [task summary with an optional evidence manifest](docs/TASK-EVIDENCE.md). It reuses
  trace paths and check rules, prioritizes explicitly mapped recorded tests, and preserves
  unknowns when output is bounded. Manual input claims remain unverified, including when artifact
  bytes match; this is not compiler or execution attestation.
- `isthmus trace-navigation <context.json>` follows configured screen URLs through exact JS
  forward reach to observed HTTP callers and backend matches ([NAVIGATION](docs/NAVIGATION.md)).
- The optional [AI-DLC adapter](docs/AI-DLC-ADAPTER.md) forwards existing `task` results to
  planning and validation through a separately composed experimental plugin. Recorded capture
  evidence does not verify the current checkout.

### Change preflight and runtime verification

- **`impact --file` / `--symbol` / `--changes`** lists the bridge dependencies a change touches,
  with lossless `--compact` JSON and a gap-aware `--strict` gate. See
  [change preflight](docs/IMPACT.md) for the build command, contract, and current bridge-only scope.
- **`preflight <context.json> --strict --compact`** composes producer impact paths across the
  bridge. Read `--summary` first for a bounded overview (20 items per collection by default,
  `--limit 1..100`; omitted items still affect review status), then
  `--explain <exact-producer-symbol-id>` for the complete path to one symbol. See
  [cross-language preflight](docs/PREFLIGHT.md) for the contract and CI setup.
- **`isthmus init [capture.json]`** scaffolds the capture config; `--toolchain` fills real
  producer commands from a built `toolchain.json`. **`isthmus doctor <capture.json>`** validates
  the config and checks that the referenced executables resolve on `PATH` or at the given path,
  without running them. The capture workflow caches declared input content and has passed a
  synthetic source test with real producers; real-application validation remains.
- **`verify-runtime --expectations`** checks recorded calls by revision, scenario, platform, and
  engine instance ([runtime contract](docs/RUNTIME.md)). To combine it with preflight, pass
  runtime JSON files and `--expectations <checks.json>`: preflight then reports revision
  alignment, native candidates, and static boundaries missing observations or declared
  scenarios, while existing static gaps remain visible.
- **Android** uses `selection.kotlin` and a kartograph snapshot. It connects Kotlin Method/Basic
  facts to Dart consumers and matches Android observations only to Kotlin candidates. See
  [Android capture](docs/PREFLIGHT.md#android-수집).
- **Basic/Pigeon v2 inputs** are optional ([contract](docs/BRIDGE-MESSAGES.md)). They connect
  literal addresses and proven prefix candidates; prefix matches preserve unresolved suffix and
  instance wiring. Producers emit them with `bridges --messages`.
- **Pinned toolchain.** To reproduce a verified development combination or audit the tools, build
  them from pinned local Git commits with the
  [toolchain build workflow (Korean)](docs/TOOLCHAIN.md). It produces a standalone Dart
  executable, a cartograph executable with both impact and message support, and an isolated
  installation of the isthmus package.

The optional [Flutter recorder](packages/isthmus_runtime/README.md) has been exercised in real
macOS and Android apps, including the Pigeon-generated APIs of `url_launcher_macos 3.2.2` and
`shared_preferences_android 2.4.1`. Transitive producer impact and snapshot capture are
implemented; broader application coverage and first-time setup remain under validation.

### MCP server

Agent clients can call the same commands over `isthmus serve`, an MCP stdio server that exposes
check, query, graph, diff, impact, preflight, retentions, and trace (with output caps) as tools.
Frames are capped at 1 MiB before decoding; malformed UTF-8 and oversized frames return a safe
error, and output writes respect slow consumers. See the [MCP server contract](docs/MCP.md).

### Baselines

To accept the current findings once and fail only on new ones:

```bash
isthmus check dart-bridges.json swift-bridges.json --update-baseline isthmus-baseline.json
isthmus check dart-bridges.json swift-bridges.json --strict --baseline isthmus-baseline.json
```

`--baseline` suppresses only issues whose logical identity matches an entry, so moving source
lines never breaks suppression and a new mismatch is never hidden. Suppressed issues stay in the
report with a `suppressed` marker.

<details>
<summary>Baseline file contract</summary>

`--update-baseline` does not suppress the run that writes it; it rewrites the whole file — an
isthmus-owned `isthmus-baseline` version 1 document — from the current issues, so resolved
items drop out automatically. `--baseline` suppresses only the issues whose logical identity
(code, target, channel, method, plus `scope` for http and `platform` for
`invocation-unhandled-on-platform*`) matches an entry, so moving source lines never breaks
suppression and a new channel or method mismatch is never suppressed. Suppressed issues are
not deleted: they keep their facts, evidence, and severity, gain a `suppressed` marker, and
are excluded only from the summary error/warning counts and the `--strict` decision. Entries
that match no issue are counted in `staleBaselineEntries`, so a baseline hiding a future
regression stays visible in the report. An unreadable, non-JSON, or contract-violating
baseline file fails with exit code 2. The two flags cannot be combined in one run, and a value
starting with `-` is rejected (including legitimate file names that start with `-`).
`--update-baseline` combined with `--strict` still writes the file, and the exit code follows
that run's unsuppressed
errors. If more than 10,000 entries would be recorded, the command fails with exit code 2
instead of leaving an artifact it cannot consume. Writes go through a temporary file in the
same directory (atomic rename), so an interrupted run cannot corrupt an existing baseline.

</details>

### Retention evidence

To return matched native handlers to the dead-code tools as retention evidence:

```bash
isthmus retentions \
  dart-bridges.json swift-bridges.json \
  --for cartograph > external-retentions.json

cartograph dead --external-retentions external-retentions.json
```

```bash
isthmus retentions dart.json kotlin.json --for kartograph > kotlin-retentions.json
# Add --external-retentions kotlin-retentions.json to your normal kartograph dead arguments.
```

`--for cartograph` requires a Swift platform document and `--for kartograph` a Kotlin platform
document. Use cartograph 0.20.0+ for indexed Clang declarations and kartograph 0.11.0+ for
external retentions.

<details>
<summary>Identities, caller caps, mixed targets and provenance</summary>

`retentions` uses compiler identities; Swift declarations may fall back to `qualifiedName`.
When a method is invoked from several caller locations, the evidence carries all of them in
`callers` (the
representative first `caller` stays for older consumers) and counts any entries beyond the
100-per-retention cap in `callersOmitted` instead of dropping them silently. A
`mixed-targets` document cannot have per-fact targets restored in v1, so every consuming
command defers the join with exit code 2, reporting how many observed facts across how many
documents could not be joined; split such a document per target at production time
first.

Kotlin needs an actual JVM node ID, and Objective-C implementations need an actual Clang `c:`
USR; missing identities fail with code 2. Kartograph also rejects IDs absent from its graph.

The unreleased producer also attaches document-level `provenance` with original input headers and joined
limitations, even when no retention matches. Missing source context remains unknown; conversion time does
not refresh the captured evidence. Roots and caller evidence are unchanged. Older consumers may ignore this
optional field, so those minimum versions do not promise provenance preservation. Coordinated Cartograph/
Kartograph consumer validation remains a release gate. See the [shared contract](docs/GRAPH-EXCHANGE.md#선택적-문서-수준-출처-provenance-v1-미발행).

</details>

### Query and graph

To see which locations on the other side of the boundary a channel or method connects to:

```bash
isthmus query takePhoto dart-bridges.json swift-bridges.json
```

To emit only the boundary edges as JSON, Graphviz DOT, or Mermaid:

```bash
isthmus graph dart-bridges.json swift-bridges.json
isthmus graph dart-bridges.json swift-bridges.json --format dot
isthmus graph dart-bridges.json swift-bridges.json --format mermaid
```

<details>
<summary>Disambiguation, `qualifiedName` format and limits</summary>

When the same method exists on several channels, `query` returns candidates instead of picking
one; feed a returned `qualifiedName` back into the same subject position to disambiguate. A
`qualifiedName` is `target:` followed by percent-escaped components — `%`, `#`, and `:` are
escaped — so splitting on the first `:` and on `#` and decoding the parts always recovers the
channel and method names. Module and component subjects carry a `module:`/`component:` kind
segment before the name so a channel, a module, and a component that share a name stay
resolvable. A `notFound` or `ambiguous` query exits 64 and prints a one-line
cause on stderr, so a script can tell a bad invocation from a missing name without parsing
stdout.
`graph` emits matched edges only and preserves the input `limitations` as a JSON field or as
DOT/Mermaid comments. If the Cartesian product of evidence would exceed 100,000 edges, the
command fails with exit code 2 to prevent a memory blowup.

</details>

### Comparing before and after a change

To compare the Dart and Swift exchange files of one project before and after a change:

```bash
isthmus diff \
  --before before-dart.json before-swift.json \
  --after after-dart.json after-swift.json --strict
```

`isthmus-diff` v1 reports added and removed logical method connections, newly observed and
no-longer-observed issues, and the analysis limitations at both snapshots. `--strict` exits 1
only when a newly observed error exists, so a success code never means "safe to delete" or
"fully analyzed".

<details>
<summary>Output contract and input requirements</summary>

`isthmus-diff` v1 outputs, as JSON: added and removed logical method connections, newly
observed and no-longer-observed issues, the analysis limitations at both snapshots and their
difference, and producer versions and generation times. Connections include caller and handler
locations. Line moves do not count as connection changes, and renames are never inferred.
Caller/handler replacement under the same logical key, and per-call-site additions or
removals, are outside this comparison.

`--strict` exits 1 only when a newly observed error exists. With only pre-existing errors,
warnings, or limitations, it exits 0, so a success code never means "safe to delete" or "fully
analyzed". `resolvedIssues` likewise means a previous mismatch is no longer observed — check
the limitations to see whether a dynamic transition or an extractor change caused it.
`--strict` is recognized at any argument position and cannot be given more than once.

`diff` accepts caller documents (Flutter Dart or React Native JS) plus either Swift or Kotlin
receiver documents. Keep one native language per comparison, across v1 and v2 documents. Both
sender and receiver documents are required at each point in time, and the two snapshots must
agree on `project`, on the observed set of bridge targets, and on the per-platform, per-tool
document counts (per transport for v2 documents). Build each revision from the same checkout
path and keep the JSON. Do not compare a partial extraction against a full one; use the same
analysis settings. Input
files are capped at 256 total, and the text size limits match the rest of the CLI. Mixed
targets or incomparable inputs are refused with exit code 2. `generatedAt` is the fact
extraction time, not an indicator of revision order — the comparison direction comes from the
`--before` and `--after` arguments, so you must point them at the right revisions.

</details>

### CI output formats: SARIF and GitLab Code Quality

```bash
isthmus check dart-bridges.json swift-bridges.json --format sarif > isthmus.sarif
isthmus check dart-bridges.json swift-bridges.json --format codequality > gl-code-quality-report.json
```

The default `--format json` keeps the versioned isthmus-check document. `--format sarif` targets
GitHub code scanning or any SARIF 2.1.0 consumer, and `--format codequality` targets GitLab merge
request widgets. `--strict`, `--baseline`, and `--update-baseline` combine with any format and
keep their documented exit-code behavior.

<details>
<summary>How issues map to SARIF results and Code Quality findings</summary>

**SARIF** is an additive, isthmus-owned rendering of the same join: every issue becomes a
result with its `check` issue code as the rule id, the first evidence endpoint as the primary
location (project-relative paths become percent-encoded, repository-relative URIs), remaining
endpoints as related locations, and baseline-suppressed issues carry an `external` suppression.
Results include a `partialFingerprints` hash of the logical issue identity (code, target,
channel, method, plus `scope` for http and `platform` for `invocation-unhandled-on-platform*`),
so deduplication survives source line moves exactly like baseline suppression.

**Code Quality.** Every unsuppressed issue becomes one finding at its first evidence endpoint:
`check_name` is `isthmus:` plus the issue code, `severity` maps errors to `major` and warnings to
`minor`, and `fingerprint` reuses the same logical-issue hash as SARIF, so GitLab merges
findings across runs. The format has no suppression concept, so baseline-accepted issues
are left out rather than resurfaced as new findings — note that when the baseline is
applied on merge request pipelines but not on the default branch, GitLab's comparison
can present those accepted issues as "fixed" by the merge request.

</details>

## What `check` reports

The output is `isthmus-check` version 1 JSON. Each boundary is reported in both directions: a
caller with no counterpart is an error, and a native side with no caller is a warning.

| Boundary | Error | Warning |
| --- | --- | --- |
| MethodChannel | `unhandled-invocation`, `unregistered-channel-creation` | `handler-without-invocation`, `registration-without-creation`, `invocation-unhandled-on-platform` |
| React Native modules and components | `module-import-without-export`, `component-require-without-export` | `module-export-without-import`, `component-export-without-require`, `*-mechanism-mismatch`, `module-import-without-export-optional` |
| BasicMessageChannel and EventChannel (v2) | `unhandled-message-send`, `unhandled-stream-listen` | `message-handler-without-send`, `stream-handler-without-listen` |

- An **`-unverified`** suffix means a producer reported that it may have missed the counterpart,
  so "absent" and "not seen" cannot be told apart. The finding becomes a warning and does not
  fail `--strict`.
- Every issue carries its observed locations as `evidence`. Dynamic names, unresolved receivers
  or handler bodies, missing USRs, input generation-time differences, and mixed targets stay in
  `limitations` with their provenance.
- This tool never decides whether code is safe to delete.

<details>
<summary>Full issue code reference</summary>

- `unhandled-invocation` (error): an invocation exists but no native handler does
- `unregistered-channel-creation` (error): a caller-side channel creation exists but no
  native registration does
- `registration-without-creation` (warning): a native channel registration exists but no
  caller-side creation does
- `handler-without-invocation` (warning): a native handler exists but no caller-side use does.
  `-unverified` (warning) means the JS document reported `skipped-js-sources:`
- `unhandled-invocation-unverified` (warning): the same fact as the first item, but the
  receiver reported that it may have missed handlers, so "absent" and "not seen" cannot be
  distinguished
- `unregistered-channel-creation-unverified` (warning): registration undecidable for the same
  reason
- `invocation-unhandled-on-platform` (warning): the method is handled on one receiver platform,
  but another receiver platform registers the same channel without a handler for it (for
  example iOS-only implementations that surface as `MissingPluginException` on Android). The
  issue's `platform` field names the platform without the handler; the match itself is
  unchanged. A platform that never registers the channel is not reported, because the channel
  may be platform-specific. `-unverified` (warning) means that platform reported a handler
  analysis gap. `platform` is part of the issue identity (baseline, SARIF and Code Quality
  fingerprints), so accepting a missing Android handler does not hide a later missing iOS one.
  Evidence carries at most 3 of that platform's channel registrations;
  `omittedRegistrations` (also SARIF `properties.omittedRegistrations`) counts the rest

React Native name boundaries follow the same pairing — a `require`/`import` with no
matching `export` is an error, an `export` with no caller is a warning:

- `module-import-without-export` (error) / `-unverified` (warning)
- `module-import-without-export-optional` (warning): every caller used an absence-tolerant
  API, so the app degrades rather than crashes when the export is missing
- `module-export-without-import` / `-unverified` (warnings)
- `component-require-without-export` (error) / `-unverified` (warning)
- `component-export-without-require` / `-unverified` (warnings)
- `module-import-mechanism-mismatch`, `module-export-mechanism-mismatch`,
  `component-require-mechanism-mismatch`, `component-export-mechanism-mismatch` (warnings):
  the name exists on the other side but only through an incompatible core/Expo
  resolution path

`check` also consumes BasicMessageChannel and EventChannel bridge-facts v2 documents and
reports transport-specific diagnostics with the same pairing:

- `unhandled-message-send` (error) / `-unverified` (warning): a Dart Basic send has no
  native message handler
- `message-handler-without-send` (warning): a native Basic handler has no Dart send
- `unhandled-stream-listen` (error) / `-unverified` (warning): a Dart Event stream listener
  has no native stream handler
- `stream-handler-without-listen` (warning): a native Event handler has no Dart listener

A dynamic `channelPrefix` route is a candidate, not a verdict — it is carried as the
`dynamic-message-address`/`dynamic-stream-address` consumer limitation and, with no observed
counterpart, additionally as `unmatched-message-boundary`/`unmatched-stream-boundary`; a
dynamic address with no proven prefix is counted as `unresolved-message-addresses`. A literal
boundary whose missing side is covered by a prefix candidate is downgraded the same way
rather than reported as an error. The summary adds `matchedMessages`/`matchedStreams` (literal
matches only) when v2 inputs are present. `query` resolves v2 boundaries as `message`/`stream`
kind subjects (a dynamic prefix as `message-prefix`/`stream-prefix`), `graph` emits `message`/`stream` edges for literal matches, and `diff` reports
added/removed literal v2 boundaries plus v2 diagnostics. `retentions --for cartograph` keeps
literal v2 Swift handlers with method-less evidence; `impact` still requires v1 inputs and
rejects version 2.

</details>

<details>
<summary>Summary counts, `-unverified` rules, `limitationScopes` and consumer limitations</summary>

- **Summary.** `summary` carries the issue counts plus observation volume: `observedFacts` is the
  total number of facts across all input documents and `observedLimitations` counts the reported
  analysis limitations. An `observedFacts` of 0 means the producers saw nothing to describe, so
  a project with no bridges and a run that observed nothing do not produce the same report.
- **Where `-unverified` comes from.** Limitations in receiver-side documents. In a plugin whose
  Flutter handler is written in Objective-C, cartograph reports `objective-c-sources:` and may
  fail to enumerate the handler facts completely. Asserting "unhandled invocation" as an error
  there would recreate the very false positive this tool exists to remove, so the facts and
  evidence are still reported but `--strict` does not fail.
- **How far a gap reaches.** A channel registration with a non-literal name downgrades channel
  diagnostics only, never method diagnostics. Facts join per target, so a gap reported by another
  target's receiver document never downgrades the current target's diagnostics, and a gap from a
  receiver document with no facts applies to all targets because nothing can be attributed.
  Caller-side limitations never hide native code, so they do not affect severity, and unknown
  limitation wording is never interpreted as a gap.
- **`limitationScopes`** (optional v1 field, read since 0.2.0). `{ limitationIndex, channels }`
  is a conservative channel upper bound for that limitation as a whole — never merely a list of
  literals that happened to be found. Without scopes, or when a scoped entry coexists with
  another unscoped gap, the whole-target mitigation stands. An empty channel set or an invalid
  index is an input error. Scopes are preserved as `channels` through check/query/graph/diff.
- **Consumer-counted limitations.** `limitations` holds both producer-reported and
  isthmus-counted entries. Each states its provenance with `platform`, `target`, and `tool`, and
  entries with `origin: "consumer"` were observed at the join stage. Facts that could not be
  joined are re-counted per platform and target, whatever the producers reported:
  `unjoined-dynamic-channels` (channel create/register facts with a non-literal name),
  `unjoined-dynamic-methods` (invoke/handle facts with a non-literal name), and
  `unjoined-unattributed-handlers` (handler facts that belong to no known channel). Duplicate
  facts at the same location are counted once, and a handler that is both dynamic and
  unattributed is counted as dynamic only. A producer's tool name alone never drives mitigation:
  `unjoined-*` counts mitigate only when they carry `origin: "consumer"`.
- **Objective-C.** The optional `sourceLanguage: "objective-c"` field identifies implementations
  in `.m`/`.mm` files. Their actual Clang USRs can be exported as retentions with cartograph
  0.20.0+ and isthmus 0.8.0+. A matched Objective-C declaration without a Clang USR fails with
  code 2, and so does a Swift declaration without any symbol. The legacy
  `omittedObjectiveCHandlers` field remains a limitation in older documents; new exports do not
  silently omit these matches.
- **Output compatibility.** Added fields and new issue codes within version 1 are compatible
  changes. The document version is raised only when an existing field's meaning changes or the
  field is removed.

The shared contract is [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md).

</details>

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success. In default mode, issues are reported but do not fail the run |
| `1` | `--strict` found error issues (for `diff`: newly observed errors only; for `diff --http`: any finding matched by `--fail-on`/`--strict`; for `trace`: any remaining gap). `-unverified` warnings and baseline-suppressed errors do not fail |
| `2` | Tool failure: file read, JSON, exchange contract, project mismatch, missing platform composition, deferred join, size limits (input text, graph edges, baseline entries, persistence or http pair endpoints, http suffix comparisons), baseline file or write errors, retention evidence that cannot be built, http documents passed to a command that does not consume them yet. stderr distinguishes the cause |
| `64` | Bad command, option, or input count (including a malformed `route:` subject); or `query` `notFound`/`ambiguous` |

## Status and measured limits

- **Bridge.** Flutter MethodChannel, Pigeon/BasicMessageChannel and EventChannel v2 facts join
  across Dart ↔ Swift/Kotlin, with change preflight, declared runtime scenarios and
  content-based capture reuse. React Native module and component facts, Expo Modules and core RN
  global events join by name. Retention export targets cartograph (Swift/Objective-C) and
  kartograph (Kotlin/JVM).
- **Persistence.** Go, Rust, Kotlin/Java, Swift and Dart code joins against the schemagraph SQL
  catalog.
- **HTTP.** Available since isthmus-cli 0.10.0. Producers exist for Swift, Kotlin, Dart, Go,
  Rust, JS/TS, Python and OpenAPI; supported frameworks are listed in
  [COMPATIBILITY.md](docs/COMPATIBILITY.md). This does not imply complete source coverage.
- **Measured precision.** Change predictions are measured against a pinned public corpus —
  `battery_plus`, `shared_preferences_foundation`, `url_launcher_macos`, and the **LocalSend**
  app — over 15 file/symbol/version-diff cases. The latest run recorded **TP 83 / FN 0 / FP 0**,
  including the first app-level Dart↔Swift↔Kotlin join
  ([`experiments/real-corpus/`](experiments/real-corpus/)). That run used isthmus 0.8.0,
  cartograph 0.20.0, dartograph 0.15.0 and kartograph 0.12.0
  ([`results.json`](experiments/real-corpus/results/results.json)) and has not been repeated
  with the current compatibility set. These are static bridge-boundary numbers over
  stub-compiled Swift and source-scanned Kotlin; runtime execution and full-app precision are
  not measured.
- **Not yet verified.** Full application coverage and first-time external setup.

Release history is in [CHANGELOG.md](CHANGELOG.md), and per-version producer sets are in
[COMPATIBILITY.md](docs/COMPATIBILITY.md).

<details>
<summary>Notes on earlier versions</summary>

- Features by first version: `diff` 0.1.4, `limitationScopes` 0.2.0, `preflight` 0.6.0,
  `retentions --for kartograph` and Objective-C Clang USR export 0.8.0, the `http` domain 0.10.0,
  `trace` entry points 0.12.0, `task` 0.14.0, `try`/`guard` 0.16.0, and common MCP/CLI v1 standard 0.17.0.
- Actual macOS and Android fixture apps have exercised public plugin APIs for change preflight
  and runtime verification.
- Earlier npm archives keep the manifest they were published with. tsograph was added to the
  repository manifest after the isthmus-cli npm 0.10.0 tarball was published, so that tarball
  does not list it, and the 0.11.0 tarball includes tsograph 0.2.0.
- MethodChannel joins and the retention round trip are supported from cartograph 0.5.3+ and
  dartograph 0.1.1+ — exercised on a public battery plugin — and the round trip was re-verified
  on a previous public set (cartograph 0.17.0, dartograph 0.10.0, isthmus 0.6.0).
- EventChannel v2 transport is implemented across the sister repositories, and `check` consumes
  the v2 Bridge/Event documents directly with transport-specific diagnostics.

</details>

## Documentation

| Document | Contents |
|---|---|
| [`docs/COMPATIBILITY.md`](docs/COMPATIBILITY.md) | Compatible public versions, fixed example, and CI setup |
| [`docs/GRAPH-EXCHANGE.md`](docs/GRAPH-EXCHANGE.md) | The bridge-facts format the sister tools export — the contract shared across the sister repositories |
| [`docs/BRIDGE-MESSAGES.md`](docs/BRIDGE-MESSAGES.md) · [`BRIDGE-EVENTS.md`](docs/BRIDGE-EVENTS.md) · [`BRIDGE-RN-EVENTS.md`](docs/BRIDGE-RN-EVENTS.md) | bridge-facts v2 contracts: BasicMessageChannel, EventChannel, and React Native native → JS events |
| [`docs/HTTP-WRAPPERS.md`](docs/HTTP-WRAPPERS.md) | `http-wrappers` v1 schema and the shared rules producers use to turn wrapper calls into `route-call` facts (with the `conformance/` vectors) |
| [`docs/HTTP-DIFF.md`](docs/HTTP-DIFF.md) | `diff --http` (in development): base vs head route surface of one server/spec or a workspace, calls that bound at base and no longer bind at head, `--fail-on` exit codes, and a base..head CI example |
| [`docs/CONTRACT-DIFF.md`](docs/CONTRACT-DIFF.md) | `diff --contracts`: explicit HTTP field and DB column/constraint changes with before/after caller evidence |
| [`docs/HTTP-SURFACE.md`](docs/HTTP-SURFACE.md) | `isthmus-http-surface` v1 and `surface export` (in development): a server's route declarations published across an organization boundary without handler paths, names or internals, imported by `trace` and `diff --http` as a sha256-pinned surface member |
| [`docs/CI.md`](docs/CI.md) | GitHub Action (in development, `action.yml` at the repository root): per pull request, capture base and head, run `diff --http` and `trace` on the changed routes, and post a sticky comment listing broken client calls, affected tables and client code (Korean) |
| [`docs/TRACE.md`](docs/TRACE.md) | `trace` (in development): route → handler → tables → DB dependents, and route → call sites → affected client code, joined by exact producer ids with explicit gaps |
| [`docs/LANGUAGE-TRAVERSAL.md`](docs/LANGUAGE-TRAVERSAL.md) | `language-traversal` v1, the shared forward/reverse traversal format producers emit for `trace` |
| [`docs/NAVIGATION.md`](docs/NAVIGATION.md) | `trace-navigation`: configured screen URLs → exact JS forward reach → observed HTTP callers and backend matches; gaps and producer limits are preserved |
| [`docs/PERSISTENCE-TRACE.md`](docs/PERSISTENCE-TRACE.md) | Manual code → table → DB dependents round trip with `check --pairs` |
| [`docs/TASK-EVIDENCE.md`](docs/TASK-EVIDENCE.md) · [`AI-DLC-ADAPTER.md`](docs/AI-DLC-ADAPTER.md) | Experimental `task` summary, evidence manifest, and the AI-DLC adapter |
| [`docs/IMPACT.md`](docs/IMPACT.md) · [`PREFLIGHT.md`](docs/PREFLIGHT.md) · [`RUNTIME.md`](docs/RUNTIME.md) · [`TOOLCHAIN.md`](docs/TOOLCHAIN.md) | Change preflight, cross-language preflight and capture, runtime verification, and building tools from pinned commits |
| [`docs/MCP.md`](docs/MCP.md) | The `isthmus serve` MCP server contract |
| [`docs/PRD.md`](docs/PRD.md) · [`PLAN.md`](docs/PLAN.md) | What, for whom, how far; and the step-by-step plan |
| [`docs/API-IMPACT-PLAN.md`](docs/API-IMPACT-PLAN.md) | Implementation history of the API-change impact plan (API → DB tables, API → client call sites) over the HTTP boundary domain |
| [`docs/RESEARCH.md`](docs/RESEARCH.md) | Confirmed facts vs. unconfirmed claims |
| [`experiments/real-corpus/`](experiments/real-corpus/) | Pinned public-plugin/app precision corpus (TP/FN/FP counts) |
| [`experiments/phase-0/`](experiments/phase-0/) | Temporary Dart/Swift extractors, pinned JSON, hand-join verification |

Internal documents are maintained in Korean, the maintainer's working language.

## Development

Run `npm ci` first. Development verification runs the type check and a clean build, enforces 90%
product-code coverage, and exercises the real CLI and package contract checks together:

```bash
npm run verify
```

<details>
<summary>Manual checks that need real producers</summary>

To verify the external retention round trip with the two real producers, pass cartograph
0.5.3+, the dartograph binary, and a fixture root both tools can analyze. This needs producer
binaries and a compiler index, so it is not part of `npm run verify` or public CI; run it
manually before a release.

```bash
node scripts/verify-cartograph-roundtrip.mjs \
  /path/to/cartograph \
  /path/to/dartograph \
  /path/to/FalsePositiveCorpus
```

To verify that producer-emitted `limitationScopes` reach the consumer and relax diagnostics at
channel granularity, run the self-contained scope dogfood. It synthesizes a minimal Swift
package with a delegated handler registration — a literal channel whose handler body the
scanner cannot inspect, the one shape whose channel upper bound is provable — plus a Dart
caller, and checks that only the scoped channel's unhandled invocation becomes an unverified
warning while an adjacent unhandled invocation and an unregistered channel creation stay
errors. It needs cartograph 0.9.0+, dartograph 0.1.1+, and Swift 6, and performs no network
access.

```bash
node scripts/verify-limitation-scopes.mjs \
  /path/to/cartograph \
  /path/to/dartograph
```

To verify the whole path from production to consumption on a real public Flutter plugin, run
this from the repository root. The script does a sparse checkout of a pinned `plus_plugins`
commit, confirms the retention evidence for three methods in the battery plugin's original
Dart and Swift sources, and removes the temporary checkout. It needs network access, Git
2.26+, Swift 6, cartograph 0.5.3+, and dartograph 0.1.1+. isthmus is rebuilt from the current
sources automatically; a third argument can point at a separate isthmus JavaScript artifact.

```bash
npm run build
node scripts/verify-public-flutter-plugin.mjs \
  /path/to/cartograph \
  /path/to/dartograph
```

The public plugin verification checks the Swift USRs from the original `addMethodCallDelegate`
implementation and the three original Dart call sites, and verifies that cartograph
`--explain` reads the representative evidence for those symbols. It does not force a
dead-state transition on an already-public plugin handler; that transition and the
`setMethodCallHandler` path are covered separately by the synthetic corpus in
`verify-cartograph-roundtrip.mjs`.

</details>

## Coding-agent skill

[`Skills/isthmus/SKILL.md`](Skills/isthmus/SKILL.md) provides a skill that teaches agents to
check other languages' callers with `query` before deleting or renaming a native bridge
handler. Copy it into your agent's project skill directory.

Codex discovers the same text through the `.agents/skills/isthmus` link in this checkout.
Edit only `Skills/isthmus/SKILL.md`; the npm package includes it. Skill content verification
and per-model tuning rationale are in the [agent audit record](docs/AGENT-AUDIT.md).

## License

[MIT](LICENSE). Free forever, including commercial use.
