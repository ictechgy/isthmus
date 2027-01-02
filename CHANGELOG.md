# Changelog

이 프로젝트의 주요 변경 사항을 기록한다.

## [Unreleased]

## [0.17.0] - 2027-01-02

### Added

- 9-tool common MCP/CLI v1 specification (`docs/MCP-CLI-STANDARD.md`) and conformance harness (`scripts/verify-mcp-conformance.mjs`).
- `isthmus mcp` canonical subcommand (`serve` kept as alias), 4-version negotiation (`2025-11-25`..`2024-11-05`), strict `initialize.params` validation, and dual `content` + `structuredContent` JSON responses.

## [0.16.0] - 2027-01-01

### Added

- `isthmus try <server> <client> [more-clients...]`: zero-config HTTP contract check across separate
  server/client directories or `bridge-facts` JSON files without writing a workspace manifest, emitting a
  compact agent/human summary by default (`--format agent|json`, `--strict`).
- `isthmus guard`: no-daemon file-hash post-edit HTTP contract breakage hook (`--server`, `--client`,
  `--extra-clients`, `--cache`, `--edited`, `--init`, `--strict`, `--format agent|json`, `--claude-hook`).
  Stays silent (0 bytes) on non-boundary or safe edits and emits a compact 5–12 line warning packet when
  a server route change breaks client callers.
- `isthmus try` and `isthmus guard` pick the producer for a directory from its manifest: gartograph, rustograph, pythograph, dartograph (client only), cartograph (client only), kartograph or tsograph; a directory without a supported manifest exits 2.

## [0.15.1] - 2026-12-30

### Fixed

- `extract-js` (and `--events`) follows JSX while it tokenizes. The `/` of a closing tag such as `</Text>`
  no longer starts a regular expression that swallows the rest of the line, so calls in one-line
  sibling elements are found, and a swallowed `}` no longer attributes another object's call to a native
  module (a false `unhandled-invocation` error). Text between tags is not code: an apostrophe, a backtick,
  `//` or `/*` in it no longer hides the calls that follow, and words in it are no longer read as
  declarations, reassignments or `import` statements, so `js-binding-scope:` counts can drop. A member
  read in a later sibling child (`{a} text {NativeModules.Info.version}`) is counted instead of being
  treated as a discarded statement. Elements whose tags never balance (broken sources) are read as before,
  except that their closing tags still do not start a regular expression. After eight such elements the
  scan stops recognizing JSX from there on; text of elements already closed stays text. JSX text inside a template interpolation is unchanged.
- `.ts`, `.mts` and `.cts` files (also with `--events`) are read without JSX, and a generic arrow such as
  `<T>(x: T) => x` is not an element in any file, so a `</T>` in a later string or comment cannot turn the
  code in between into text and drop its calls and subscriptions.
- A regular expression right after a comparison (`n</a+/.source`) is read as one. It neither hides the
  calls after it nor turns its own body into a call.
- The JSX scan takes linear time on closing tags without an opener, on text that repeats `<//` or `</*`,
  and on tags with a long comment after the name.
- `extract-js` no longer reads a JSX attribute name as a reassignment of the variable with the same name.
  `<Preview camera={camera} />` dropped every `camera.…()` call in the file, which reported live handlers
  as unused and removed their retention evidence.
- A name destructured from `NativeModules` that is reassigned or redeclared with another value is counted
  in `js-binding-scope:`, as a directly initialized binding already was. Its calls were dropped without a limitation.
- `export default Cam && {…}`, `Cam || mock`, `Cam ? a : b` and `Cam.sub` no longer export the module `Cam`.
  Calls through the import are counted in `unattributed-js-relative-calls:` instead of becoming static
  native calls. `export default Cam`, `Cam!` and `Cam as Spec` are still attributed.
- A shift operator on the line after a module initializer (`NativeModules.Bits as number⏎ >> 1`) continues
  the expression, so methods of the shifted number are not attributed to the module.
- `extract-js` keeps the binding of a module initializer followed only by complete assertions:
  `NativeModules.X as Spec`, `NativeModules.X!`, `… satisfies Spec` and
  `TurboModuleRegistry.get<Spec>('X')!`. Calls through it are attributed instead of being reported as unused
  handlers. An initializer that continues with a value operator (`X as Spec || mock`) is still counted
  in `js-binding-scope:`.
- `extract-js` without `--project` reports every skipped build-output or hidden directory in
  `skipped-js-sources:`, including those directly under the input. The project root is unknown then, so
  `src/build` was skipped silently and unused-handler diagnostics stayed definite. Pass `--project` to
  keep skipping root-level build output quietly.

## [0.15.0] - 2026-12-27

- `extract-js` measures the `js-binding-scope:` limitation instead of always emitting a fixed
  sentence. The line now starts with the number of native module references the scan recognized whose
  value leaves the bindings it follows: passed to a function, returned, stored in instance state or in
  another value, reassigned or destructured, read as a member without a call, or used where the scan
  cannot decide (an unbalanced bracket). Attributed member calls,
  recorded declarations and exports, and value-free tests (`if`/`while` conditions, `!`, `typeof`,
  comparisons, `in`, the left side of `&&`, a ternary test, an assignment target, a statement that
  discards the value) do not count. Imports that do not resolve to a native module binding (other than
  `NativeModules`, `TurboModuleRegistry` and the lookup and component APIs the scan reads by name),
  namespace imports, value-producing `require()` calls, dynamic `import()` calls, `import` words that do
  not form an import statement (JSX text, a broken statement), and template literals whose interpolation
  mentions a bridge API (the scan does not read inside `${…}`) are entries the scan cannot trace; when
  any are present the line adds their number and states that the first number is a lower bound, and it
  is kept even when the first number is 0. The line is omitted only when both numbers are 0. Output
  changes accordingly:
  a scan in which every native module value is tracked and every import is traced (for example a
  directory of codegen specs) no longer reports the line, so `impact --strict` (CLI and MCP) on such
  inputs can exit 0 instead of 1 when no other relevant limitation remains. Anything matching the old
  fixed text must match the `js-binding-scope:` prefix instead. Real app sources nearly always import
  packages and keep the line, now with counts. The count also surfaces gaps that were silent before:
  the `NativeModules.X ? NativeModules.X : fallback` library template,
  `new NativeEventEmitter(NativeModules.X)`, `NativeModules.X!.m()` and `NativeModules.X?.m?.()` calls.
  (Declarations inside function bodies of `const`/`let`/`var` initializers, which this count first
  surfaced, are now collected; see Fixed.)

- persistence joins report `case-folded-relations:` (consumer limitation) when relation-level
  declarations with different spellings fold into one join key, such as `public.Users` and
  `public.users`, with the group count and up to three representative spellings. Where the database
  folds unquoted identifiers the merge is right; a case-sensitive quoted identifier, however, is
  otherwise joined silently as the same relation, so one spelling's unused declaration hides behind
  the other's uses. The message states both cases. Repeated identical spellings stay quiet. The contract
  now states that a qualified use joins only a declaration with the same number of segments: a
  three-part name such as `mydb.public.orders` does not join `public.orders`.

- `extract-js` reads `NativeModules` only as the react-native registry. A same-name parameter, an
  import from another module, or a local non-react-native declaration (a test shim) no longer
  produces `module-import`/`method-invoke` facts that surfaced as false
  `module-import-without-export` and `unhandled-invocation` errors. The name inside an `import`
  clause or a declaration destructuring pattern is no longer counted as a dynamic bare reference.
  An aliased import (`import { NativeModules as NM }`) and access through the react-native module
  object (`import * as RN`, `import RN`, `const RN = require('react-native')`, then
  `RN.NativeModules.X`) now produce the same facts as `NativeModules.X` instead of none, and so does
  destructuring from that object (`const { NativeModules } = RN`, with or without an alias). A file with
  no import or declaration of the name keeps the previous global reading. A parameter default
  (`(native = NativeModules.Camera) => …`) reads the outer binding instead of being hidden by the
  parameter list, and the name inside a re-export clause (`export { NativeModules } from
  'react-native'`) is no longer a dynamic bare reference. `NativeModules` imported from another module
  (a barrel re-export or a stand-in) is not read as the registry; its member accesses are counted in a
  new `unattributed-js-native-modules:` limitation instead of disappearing.

- `docs/COMPATIBILITY.md` records that isthmus-cli 0.14.0 is published and why the producer pins
  and both manifests stay at the 0.13.0 producer set (the newer producer releases have no official
  install and cold-cache verification yet; cold-cache runs only on schedule or dispatch). Its
  installation and CI examples now use the released set that the cold-cache workflow installs
  instead of 0.10.0-era pins, and `scripts/verify-compatibility.mjs` fails when an install command
  outside the table drifts from `compatibility.released.json`.

- `scripts/conformance-drift.mjs` reads each case's `appliesTo`. When a producer's record names an
  older canonical file but its untouched copy and the canonical file agree on every case that applies
  to that producer (`producer`, `producer:<that producer>`, or a qualifier that is not a family
  producer name) and on the behavioral header (`format`, `version`, `suite`), the suite is reported as
  `stale-consumer-only`. It still counts as drift and fails `--strict`: a producer may run consumer
  cases in its own tests (tsograph runs the `dispatch.validate` cases), so the script cannot tell that
  the producer is unaffected. A producer name outside the family (including a typo) is not compared
  case by case and stays `stale`. The script now ships in the npm package, and the
  `conformance-drift` workflow runs it weekly and on demand with `--strict` against the default
  branch of the seven producers that vendor vectors, recording each producer SHA in the summary.

- Bridge input composition is now checked per target: every bridge target that has facts needs a
  caller platform (dart, js) document and a receiver platform (swift, kotlin) document. A flutter
  caller document with only a react-native receiver document used to pass the platform-level check
  and then report every flutter invocation as unhandled and every react-native export as unused;
  it is now an input error (exit 2) that names each target's missing side. Zero-fact documents
  (`target: null`) still count for every target, and `mixed-targets` inputs are still deferred.

- http root-to-root exact matching now counts trie node visits and candidate evaluations against a
  per-join budget of 10,000,000 steps and fails with exit 2 and a cause/remedy message instead of
  running for minutes or exhausting the heap (exit 134). A dynamic call such as `/{}/{}` fans out to
  every literal child, so 8,000 declarations x 8,000 such calls previously ran out of memory; the
  same input now fails in seconds. The case-insensitive trie is no longer walked when the index has
  no case-insensitive declarations, which roughly halves the work of every root call. Results under
  the budget are unchanged. Ambiguous targets cost one evaluation each, so the budget also bounds
  how many targets one join retains.

- `check` adds four warning codes for receiver facts whose caller may sit in JavaScript that was not
  scanned: `handler-without-invocation-unverified`, `module-export-without-import-unverified`,
  `component-export-without-require-unverified` and `event-emit-without-listen-unverified`. They replace
  the plain code for React Native targets when a JS document reports the new `skipped-js-sources:`
  limitation. A baseline entry that accepts the plain code does not accept the `-unverified` one.

- `extract-js` reports `skipped-js-sources:` with the number of build-output (`dist`, `build`, `coverage`,
  `out`) or hidden directories it skipped below the project root and the number of symbolic links it did
  not follow, including every link whose target cannot be checked. The
  same directories directly under the project root, and `node_modules`, VCS and tool-cache
  directories anywhere, stay silent; a skipped directory passed as an input is read.

- `extract-js` fails with exit code 2 instead of writing a document its consumers reject: more than
  100,000 facts, output over the document size limit, or a file path the contract does not accept (a drive
  prefix such as `A:photo.js`, a control character). The fact and size limits apply while facts are collected,
  before the document is sorted and serialized, and the size counts indentation, separators and header fields. Directory traversal stops at 200,000 entries or 64
  levels.

- `diff` refuses v2 snapshots whose receiver language or per-transport, per-platform, per-tool document
  counts differ, and lists v2 documents in `producers` with their `transport`. Limitations reported by v2
  documents carry `transport` in every output, and `diff` reports one that moves between transports as added
  and removed. One native language is
  required across v1 and v2 documents together.

- `query` names a dynamic prefix subject `<target>:message-prefix:<prefix>` (`stream-prefix` for
  EventChannel) and sets `subject.matching`, so it no longer shares a `qualifiedName` with the literal
  channel of the same spelling. Limitations for unresolved v2 addresses are the same in `check`, `query`,
  `graph` and `retentions`.

- `check --update-baseline` and `init` refuse a symbolic link target and keep the permissions of
  an existing file. New files are still created with mode 0600.

- MCP `tools/call` answers -32602 for `arguments` that is not an object, for arrays below the advertised
  `minItems`, and for inherited names such as `toString`. The `check.strict` and `impact` descriptions now
  state what the commands do.

- The GitHub Action and `capture-preflight` run git and producer processes in isolation. See
  [docs/CI.md](docs/CI.md) and [docs/PREFLIGHT.md](docs/PREFLIGHT.md) for the environment they receive.
  The Action deletes files that the base capture created before it captures head, and fails when that
  capture changed an untracked file it cannot restore. Untracked files that a producer adds to the index are
  kept, and the original index is restored even after a failure. Tracked files are restored after both captures; a
  cleanup failure or a change it cannot undo is added to the capture error. `capture-preflight` requires the output, its
  `.sources.json` and the cache to be three different files.

### Fixed

- The GitHub Action no longer lets a hook or git configuration written by a producer run in later git
  calls, no longer passes `GITHUB_ENV`/`GITHUB_PATH` to git, and stops a child that ignores SIGTERM with
  SIGKILL after five seconds. The comment request times out after 30 seconds.

- `capture-preflight` recomputes the `since` selection after `prepare` and before publishing, so files that
  `prepare` generates are analyzed. An inherited `GIT_DIR` no longer redirects it to another repository,
  and a rebuilt Swift index store no longer reuses the previous cache.

- HTTP joins treat an unevaluated regex constraint, and a base-anchored declaration that could receive the
  call, as unproven, so neither supports an error. Partial segments keep their specificity rank, trailing
  slashes are honored in suffix matches and in limitation scopes, unreachable declarations no longer fill the
  64-candidate limit, and the result does not depend on document order. Test-source declarations no longer
  take part in OpenAPI drift or in either side of `diff --http`, where their `service` still defines the scope of a surface comparison. In a workspace link
  a test-only service does not push out production declarations without a service, and a call is not a proven break when a head
  declaration that was left out because its service is unknown could receive it, or when the call itself names no service and the
  server declares services outside `match.services` (new reason `after-service-ambiguous`). Left-out declarations are compared
  one service at a time, so a route of one service does not hide a slash or case near miss of another. Only calls that lost their
  binding are compared, a call found ambiguous is not compared with the remaining services, one result is held at a time, and all left-out services of a link share one comparison limit; exceeding it is an
  input error. Other calls keep their errors even
  if the link reports `link-service-ambiguous`. A suffix match keeps a regex-constrained
  declaration that is more specific than the winner, and a declaration found through both trailing-slash forms
  counts once toward the limit.

- A v2 dynamic prefix lowers only literals on the opposite side of the same transport, and a receiver gap
  affects only the transport that reported it, except `objective-c-sources:`. A `catalog-coverage:`
  limitation with channel scopes applies only to those relations.

- Persistence relation names decode consecutive `%XX` as UTF-8, so `%C3%A4` joins `ä`. Column names are raw and
  are no longer decoded, so the columns `price%C3%A4` and `priceä` stay distinct. A Dart column use containing
  `%25` or `%2E` may be raw or escaped by older producers; it is never counted as a match, is reported as
  `column-use-without-decl-unverified`, and is counted in the new `ambiguous-column-encoding:` limitation, whose `channels` name the relations it affects. The candidates of an
  ambiguous unqualified use are reported as `relation-decl-without-use-unverified`.

- Observations at the same location that differ in optionality, mechanism or handler completeness are no
  longer merged, `graph` links only compatible mechanisms, `retentions` merges callers of both targets, and
  `impact` finds gaps for a selected React Native name or relation. `preflight` narrows a boundary only when
  every attributable handler is complete.

- `extract-js` no longer attributes calls it cannot prove: a shadowed, redeclared, imported or reassigned `require` (including
  `TurboModuleRegistry`, `requireNativeModule` and the component APIs taken from it), a computed
  name built from a constant that is reassigned (also through an alias or a closure), a comma expression in a
  computed member, and a method that is overwritten in place (counted in `js-binding-scope:`), also when the overwrite goes through
  another binding or alias of the same module (including a local alias of an import, also inside parentheses, a fallback, an assignment expression, a generic type
  assertion or a destructuring default, and a namespace import), or happens in the
  exporting file or a barrel on the import path; the module's other methods stay attributed. A rejected `require` affects only the
  bindings that hold its result (also through a destructuring default), not the same name in another function, and a nested
  `function require() {}` hides the loader only in its own scope. The document size limit counts the whole serialized
  document, including the `target` value and `limitations`, before sorting. Unicode and
  escaped identifiers are read whole, `import { type A as B }` is skipped whole, and every ECMAScript line terminator ends a line comment. Untraced
  `import()`/`require()` entries are counted per call.

- `extract-js` decides whether a name is a module object from the declaration that covers each position, in addition
  to the name. This covers the react-native module object (`import * as RN`, `import RN`,
  `const RN = require('react-native')`, the Babel and TypeScript forms `_interopRequireWildcard(…)`/`__importStar(…)`,
  and `_interopRequireDefault(…)` read through `.default`) and a module object from `require()` of another package
  (`const Core = require('expo-modules-core')` for `Core.requireNativeModule`). These were read by name only. So one
  such declaration or import anywhere in a file made every same-name binding the module object. That covered a
  `const RN = mock` in a test helper, a `let RN` without a value, a reassigned binding (`RN = mock`, also from another
  function), a `for (const RN of xs)` loop variable and an undeclared global `RN` in another function. They produced
  false `module-import`, `method-invoke` and `component-require` facts through `RN.NativeModules.X.m()`,
  `RN.TurboModuleRegistry.get('X')`, `RN.requireNativeComponent('X')` and `Core.requireNativeModule('X')`. A
  `const { NativeModules } = RN` destructured from such a binding was read as the registry. A position is now a module
  object only when the name-level reading says so (unchanged) and the position agrees. The position agrees when the
  declaration that covers it holds that module object, or when no declaration of the file covers it and the name is
  the import. The block scope, `var` hoisting, parameter and reassignment rules of module bindings apply. Requiring
  both keeps the facts a subset of the previous ones. Expression-body arrow parameters, `catch` parameters and
  function or class declaration names are not in the block scope table (a recorded gap). They stay read as before
  instead of newly reaching an inner `require()` declaration where the name-level reading said no. Positions where the
  scan cannot tell which declaration applies are no longer read as the module object either. These are a `var` read
  outside its declaring block or declared in a label block or another block the scan cannot classify, a name after a
  `for` header declaration whose body is not a block, and a reassigned binding. The scan also reads a same-name class
  field (`class K { RN = 1 }`) or JSX attribute (`<View RN={1} />`) as a reassignment, so true calls through that
  binding are counted too. Some of these are true at runtime. Nothing that is no longer read disappears silently. Each property
  access (`RN.NativeModules`, as for any untraced object, except an assignment target) is counted in
  `unattributed-js-native-modules:`. A `NativeModules` destructured from such a binding
  (`const { NativeModules } = RN`, also under an alias) is not read as the registry. Each of its uses that used to
  produce a fact is counted in `js-binding-scope:`, the rule for an undecided registry declaration: member and
  computed accesses, the bare name passed as a value, and the uses of a binding made from it. If it is reassigned, the
  declaration itself is counted once, as before. The same counting now also covers a destructuring source that only an
  undecided parameter list hides (`wrap(RN)` followed by a block on the next line), or a source where an inner
  `require()` declaration wins over a named function expression's name. Main read neither a fact nor a count there. A
  source that a parameter certainly holds is the argument and stays uncounted, as before. Some of those accesses used
  to be counted elsewhere and move one for one: from `js-binding-scope:` when the module value left the tracked
  bindings (`const C = RN.NativeModules.Camera`, `use(RN.NativeModules.A)`), from `dynamic-module-names:`
  (`RN.NativeModules[name]`, or `NativeModules[name]` after such a destructuring) and from `dynamic-component-names:`
  (`RN.requireNativeComponent(viewName)`). So `dynamic-module-names:` and `dynamic-component-names:` can go down, and
  `js-binding-scope:` can go down or up. For the 12 published packages listed below and six more
  (react-native-permissions 5.7.0, react-native-image-picker 8.3.0, react-native-maps 1.29.11,
  @react-native-community/datetimepicker 9.3.0, react-native-share 12.3.1, react-native-fs 2.20.0), facts, limitations
  and `--events` output are unchanged. Their module objects are bound at module scope.

- `extract-js` skips regular expression literals inside template interpolations when it looks for the end of a
  template. A quote, backtick, brace or `//` inside such a literal (`` `${s.replace(/"/g, '')}` ``, `/\//g`, `/{/`) was
  read as the start of a string, a nested template, a brace or a line comment, so the template ran on into the code
  after it, often to the end of the file. The facts and counts in that code disappeared; the template was counted once
  as an untraced entry only when that code mentioned a bridge API name. The hidden code could also hide a same-name inner
  declaration, which left a false `method-invoke` for a call after the template ended. Inside an interpolation, a `/`
  now starts a regular expression only when three things hold. First, the code before it is the start of the
  interpolation, `(`, `[`, `{`, or another operator or punctuation mark (`=`, `=>`, `,`, `;`, `:`, `?`, `+`, `&&`, a prefix
  `!` and so on), or one of the reserved words `case`, `delete`, `do`, `else`, `in`, `instanceof`, `new`, `return`,
  `throw`, `typeof` and `void` (not after `.` or `#`). Second, the next character is not `>` (`/>` ends a JSX tag such as
  `<Fade in />`). Third, the literal closes on the same line. Everywhere else the `/` stays a division, as before. That
  covers names (contextual keywords such as `get` and `of`, `await` and `yield`, reserved words after `.` or `#`, and
  names with non-ASCII letters), numbers, literals, regular expressions, `)`, `]`, the `}` of a nested block, `++`/`--`,
  a postfix `!` (TypeScript non-null), every `<` and every `>` except the one in `=>` (type arguments such as
  `` `${n as Fixed<2> / 100}` ``). A candidate that does not close on its line is a division, and so is a `/` that
  directly follows it. Known gaps, all read as on main: a regular expression right after `)` or `}` (`if (x) /re/`, `while (x)
  /re/`, `for (;;) /re/`, a block `}`), after `of` (`for (m of /re/)`), `...` (`[.../re/]`), `<` (`a < /re/`), `++`/`--`
  (`++/re/.lastIndex`) or `>` (a TypeScript assertion `<RegExp>/x/`), after `await` or `yield` inside an async function or
  generator, a regular expression that starts with `>` (`/>"/`), JSX text that starts with `/` after `>`, and quotes in
  JSX text. Where main misread two regular expressions in one interpolation and the two errors cancelled out
  (`` `${f(/"/g, />"/)}` ``), this change may correct one and not the other, so such a template can now run on where
  main ended it correctly. For the 12 published packages, facts and
  `--events` output are unchanged, and so is every limitation count except one: react-native 0.88.1's
  `js-binding-scope:` untraced-entry number goes from 2563 to 2562 (its first count stays 66). In
  `scripts/spm/scaffold-package-swift.js` such a template ran on, and the word `import` inside a JSDoc comment
  further down was read as code and counted as an unparsed `import` word.

- `extract-js` decides whether `NativeModules` (or an alias destructured as `{ NativeModules: NM }`) is the
  react-native registry from the declaration that covers each position instead of by name. One
  `const { NativeModules } = require('react-native')` (or `const { NativeModules } = RN` from the react-native
  module object) anywhere in a file used to make every same-name declaration the registry: a jest-style stand-in
  `const NativeModules = { Camera: { take() {} } }` in a test helper, a `var NativeModules = mock` in a block,
  a local `const NM = mock`, and `const { Torch } = NativeModules` destructured from such a stand-in produced
  false `module-import`/`method-invoke` facts (which surface as false `module-import-without-export` and
  `unhandled-invocation` errors), and an alias read in another function where it is not declared was read as
  the registry too. A declaration is now the registry only when its own initializer or destructuring source is
  `require('react-native')` (for the name `NativeModules`, or the property `NativeModules` destructured under
  another name — `const { NativeModules: NM } = require('react-native')` yielded no facts before) or the
  react-native module object (for the property `NativeModules`), and a position reads the registry only when
  the declaration that covers it is one. The same block scope, `var` hoisting, parameter and reassignment rules
  as module bindings apply. Where a registry declaration applies undecidedly, the access is counted in
  `js-binding-scope:` instead of attributed (each used to yield facts): a `var` read outside its declaring block,
  a name after a `for` header declaration whose body is not a block, and a reassigned registry binding
  (`NativeModules = mock` — the scan does not know what was assigned; this case also used to yield a dynamic
  `NativeModules` fact for the assignment target), and a registry declaration whose value does not survive (a
  same-scope `var` redeclaration with another value) is counted once. A function or class named `NativeModules`
  hides the global registry reading in the whole file.

  Bindings made from a registry member follow the same decision. `const Camera = NativeModules['Camera']` (or
  `.Camera`) was bound without checking where `NativeModules` came from, so the jest stand-in above still gave
  an orphaned false `method-invoke Camera.take`. Such bindings and registry destructurings
  (`const { Camera } = NativeModules`) are now checked once all declarations, reassignments and imports are
  known — while collecting, a later hoisted `var NativeModules = mock`, a reassignment in another function, a
  later `import RN`, `import { NativeModules } from 'other-lib'` or `function NativeModules` is not yet seen.
  When the position is not the registry, the binding, its aliases (`const D = Camera`), its exports and the
  destructuring facts are withdrawn. A same-scope `var` declared twice keeps the first value it saw, and aliases
  and exports receive that value, so withdrawing one declaration's value also withdraws the group's value (a
  stand-in `var C = NativeModules.Camera` inside a block used to leave `const D = C; D.take()` and an exported
  `C` as false facts, in another file too). This also withdraws a true call made before the stand-in
  redeclaration (`var C = NativeModules.Camera; const D = C; D.take(); { const NativeModules = mock; var C =
  NativeModules.Camera; }` — at runtime `D.take()` reaches the native module): the `var` holds two values, and,
  as for any redeclared value, the first initializer is counted instead. When the position may be the registry — an undecided registry
  declaration, or a `NativeModules` taken from another module by an ES import or by a `require` of a module
  other than react-native (inside react-native, `require('../BatchedBridge/NativeModules').default` is the
  registry) — each use of the binding is counted in `js-binding-scope:`. A registry destructuring after a late
  `import RN from 'react-native'` or after an undecided same-name `var` in another function now keeps its true
  facts.

  A `NativeModules` taken by a `require` of a module other than react-native (`const NativeModules =
  require('…').default`, `const { NativeModules } = require('other-lib')`) is now counted like the ES-import form:
  each member access and each destructured name in `unattributed-js-native-modules:`. It was read as a local
  stand-in and its accesses were not counted at all. For a `NativeModules` from another module, a read counts
  once in `unattributed-js-native-modules:` and each later use of a binding made from it counts once in
  `js-binding-scope:` — no position is counted twice, but the two lines overlap for such sources and should not
  be added together to count unattributed calls. Compared with main, the ES-import form changes too:
  `import { NativeModules } from 'other-lib'; const v = NativeModules.Camera; v.take();` gave a `method-invoke
  Camera.take` without any `module-import`, and `const { Camera, Torch } = NativeModules` gave nothing for its
  uses. Both are now counted: the scan cannot tell whether another module's `NativeModules` is the registry
  re-exported (as inside react-native) or a stand-in, so a fact would claim a native module the document cannot
  back.

  The new `const { NativeModules: NM } = require('react-native')` origin is not trusted when the same name is
  also used where the scan does not shadow (an expression-bodied arrow parameter, including one with a
  TypeScript return type such as `(NM): Promise<void> => …`; a `catch` parameter; a function, generator
  (`function* NM`, `async function* NM`) or class declaration name — a known gap for every registry name): its
  positions are counted in `js-binding-scope:` instead of yielding facts, so `items.forEach(NM =>
  NM.Camera.take())` does not yield a false `Camera.take`. The check is broad on purpose: a TypeScript function
  type `type F = (NM: string) => void` or a default `(x = NM) => x` also turns true `NM` calls elsewhere in the
  file into counts.

  For registry alias names, object and type literal keys (`{ NM: 1 }`) and object or class method names written
  with their body on the same line (`NM() {`, `*NM() {`, `get NM() {`) are names, not values; they used to be
  read as the bare registry and yielded a dynamic `module-import NativeModules`. The literal name `NativeModules`
  keeps its behavior (react-native's own `index.js` defines `get NativeModules() { … }`, which still yields that
  dynamic fact).

  The registry names (`NativeModules` and every `{ NativeModules: X }` alias in the file, plus react-native
  import aliases) used to send every same-name position down the registry path, which dropped the position
  without a count when it was not the registry. A local module binding with the name of an alias elsewhere
  (`const Cam = requireNativeModule('Cam'); Cam.take()` next to `const { NativeModules: Cam } = RN` in another
  function, or next to `import { NativeModules as Cam }`) and a local `const NativeModules =
  requireNativeModule('Torch')` lost their true `method-invoke`, and the last destructuring of a name decided
  for the whole file (`const { NM } = props` in one function erased `NM.A.a()` through a registry alias in
  another). Each position is now decided on its own: when it is not the registry, it is read like any other
  name. For the 12 published packages listed below, facts, `--events` output and every limitation count are
  unchanged apart from the `js-binding-scope:` wording, except react-native 0.88.1: its `js-binding-scope:`
  first count goes from 63 to 66 and it gains `unattributed-js-native-modules: 3`. Two internal files read
  members of `const NativeModules = require('../BatchedBridge/NativeModules').default`; those 3 reads are now
  counted like reads from an imported module, and each use of the values bound from them is counted (8 uses,
  where 5 escapes were counted before).

- `extract-js` reads names inside template interpolations. The lexer keeps a template as one token, so
  `` `${M = other}` `` followed by `M.take()` yielded a false `method-invoke`, and `` `${M.take()}` `` disappeared
  without a count (only an interpolation that mentions a bridge API name was counted, as a lower-bound entry).
  Each interpolation body is now tokenized again. When it contains an assignment or increment operator or a
  loop-head `for` (a `for…of`/`for…in` target needs no `=`; a property `x.for` or an object key `{ for: … }` is
  not a loop head), every name in it that could be the target (not a property
  name such as the `M` of `o.M = 1`, and not a member, call or tag base such as the `M` of `M.count++` or
  `` M`t` ``) is treated as a reassignment whose target is uncertain, so that binding is not attributed and its
  module uses are counted. Uses of module bindings, relative imports and registry aliases (`import
  { NativeModules as NM }`, `{ NativeModules: NM } = RN`) inside an interpolation are counted in
  `js-binding-scope:`; calls there are not attributed. The literal registry and lookup API names inside an
  interpolation stay lower-bound entries. The message now also names uses inside a template interpolation (the
  prefix is unchanged). Deeply nested templates stay linear.

- `extract-js` no longer reads a property name as a function head. `foo.function(M)` followed by a `{` on the
  next line was read as a certain `function` head: the block's `M` was hidden as a parameter (a true call there
  disappeared without a count) and a `var` in that block was confined to it (a false fact after the block). A
  name after `.` or `?.` followed by `(…)` is a member call — function and method names never follow a `.` — so
  `foo.bar(M)` followed by a `{` line is no longer a tentative parameter list either, and the call inside that
  block is attributed instead of counted.

- `extract-js` resolves declaration bindings and one-level string constants by block scope instead of
  one file-wide map. When two function bodies, blocks or methods bound the same name to different
  native modules (`function A() { const M = NativeModules.A; M.x(); }` and
  `function B() { const M = NativeModules.B; M.y(); }`), the last declaration won and A's call became a
  false `B.x` `method-invoke`; the same happened to `const name = 'Alpha'` /
  `requireNativeModule(name)` in sibling functions (a false `module-import Beta`). A non-module
  declaration of the same name in an inner scope (a local fake, a destructured or array-destructured
  name, a `for…of` variable, a parameter) was ignored, so its calls were attributed to the outer binding
  or to an import (a false `Outer.fake` or `Camera.take`). Each use now resolves to the innermost
  declaration or parameter list that covers it: `const`/`let` apply in their block (a `for` header
  declaration in its loop), and `var` applies its value in the block that declares it while claiming the
  name in the whole enclosing function body. A function body or parameter list is treated as certain
  only when a token proves it: a `function` head (generic parameters with defaults such as
  `<T = {}>`, return type annotations and conditional types included), an arrow (`) =>`, or `(…): T =>`
  where an arrow function can start — not after a call or an operator such as `c ? !(p) : M => {…}`,
  where `M` is the arrow's parameter — and only when no unmatched `?` or `case` precedes it at the same
  depth, so `a ? b ? c : (x) : M => {…}` and `case 1, (x): M => {…}` stay tentative), a class static
  block or a TS namespace. A method shorthand body
  and its parameters (`run(M) {…}`, `catch(M) {…}`, `run?(M): void {…}`) are inferred only from the
  following `{`, so they are tentative. Parameters of certain functions hide outer bindings, including
  parameters of functions nested in a single-parameter arrow body (`items => { function f(M) {…} }`);
  parameter names are only the names after modifiers, decorators (`@Inject<Svc>()` included) and `...`,
  plus pattern binding names, so type annotations, defaults and pattern keys no longer hide outer
  bindings. A named function expression's name hides outer bindings inside its body
  (`const x = function M() { M.take(); }`); a named class expression's name does so tentatively. `case`/`default` clause blocks are blocks even when the clause expression ends in `)`
  (`case kind(): {` used to be read as a function body). These are not parameter lists: a call in a
  conditional branch (`busy ? wrap(x) : e => {…}`) and a class heritage call (`class A extends
  withEvents(M) {`). A return type annotation also ends at a line break after a complete type, so a
  semicolon-less overload or abstract signature (`open(Camera: string): void` followed by another method)
  is no longer read up to the next method's `{`. `var` hoists past every block that is not a
  certain function body. When it passes a block whose kind the scan cannot decide — a method shorthand
  body, a labeled block, a block after `}` or after a line without a semicolon (including a call line),
  a class or object body — its value is applied nowhere. Its uses are counted in `js-binding-scope:`
  instead of attributed to it or to an outer binding, and so are uses of a same-name block declaration
  between it and the function body (the `var` would win over that declaration if the block were a
  function body). A `var` that redeclares a parameter of its function is treated the same way (before
  the declaration the value is the argument).
  A tentative parameter list hides outer bindings only tentatively. Examples are a method shorthand,
  `wrap(M)` followed by a `{` line and `c ? (x): T => {`. Uses that would otherwise reach a module
  binding, an import or the `NativeModules` registry are counted. A name redeclared in the same scope
  with a different module, or reassigned, is not attributed (its initializers are counted in
  `js-binding-scope:`, as before for reassignment).
  Reassignment now also covers compound assignment (`&&=`, `||=`, `+=` and the rest), `++`/`--`,
  destructuring assignment (`({ M } = mocks)`, `[a, M] = pair`, `if (c) [M, N] = [N, M]`,
  `case 'x': [M] = mocks`, `for ([k, M] of pairs)`, nested patterns), a parenthesized target (`(M) = x`),
  a bare `for (M of xs)` target and assignments inside a declaration's initializer (`const r = (M = x)`)
  or inside a declaration pattern's defaults and computed keys (`const [a = (M = x)] = arr`,
  `let { [M = 'k']: v } = o`), which used to leave a false `A.go`. A parameter pattern's default
  (`function f({ M } = {})`) and an enum member initializer (`enum E { M = 1 }`) are not assignments,
  but an assignment inside an enum initializer (`enum E { A = M++ }`) is. A reassignment in a function
  declared earlier in the file now also clears a later declaration, and reassignments are resolved
  again once all declarations are known, so
  an assignment taken by a `var` hoisted later in the same function no longer clears the outer binding.
  An assignment to a parameter of a certain function does not clear outer bindings. Where the target is
  not certain, the outer binding is cleared and its uses are counted. The uncertain cases are:
  - after a `for` header declaration whose body is not a block (the scan widens that declaration to the
    enclosing block instead of finding the end of the body statement);
  - inside an undecided block;
  - beyond a tentative parameter list, such as a method's.

  Uses whose value the scope cannot decide are not attributed and are counted in `js-binding-scope:`:
  a `var` read outside its declaring block, or a name after such a widened `for` declaration, including
  a call that may go through an import. The message now also names redeclared bindings, uses outside
  the block a declaration is scoped to, and uses where the scan cannot tell which declaration or
  parameter applies. A name whose scope ranges cannot be told apart (overlapping or too deeply widened)
  has its module uses counted instead of dropped.
  Escape counting follows the same scopes, so a same-name use in another function is no longer counted
  as a module reference. A local `NativeModules`, Expo lookup API or `require` stand-in declared with
  `const`/`let`/`var` now changes the global reading only inside its scope (function and class
  declaration names still apply to the whole file), and inside that scope it wins over a react-native
  `NativeModules` import: a test helper's `const NativeModules = mock` used to yield a bare registry fact
  for its own declarator and false facts for its accesses. `const { A } = NativeModules` now produces
  `module-import` facts and bindings only when `NativeModules` at that position is the react-native
  registry and the initializer's value is the registry itself (`= NativeModules`, a `|| {}`/`?? {}`
  fallback, an `as` assertion or a `satisfies` check): destructuring a same-name parameter or local stand-in yields nothing
  (it used to yield false facts), destructuring a `NativeModules` imported from another module counts
  each name in `unattributed-js-native-modules:` like a member access, and `const { getConstants } =
  NativeModules.PlatformConstants` destructures members of that module — the member access yields the
  `PlatformConstants` fact and the destructured module value is counted (it used to yield a false
  `module-import getConstants`, and `t2.x()` after `const { take: t2 } = NativeModules.Camera` a false
  `take.x`). In a registry pattern, a nested target
  (`{ Camera: { take } }`) keeps the `Camera` fact and counts the destructured module in
  `js-binding-scope:`, and a computed key (`{ [name]: M }`) is a dynamic fact like `NativeModules[name]`.
  Lookups stay near-linear for many same-name declarations, blocks and nesting levels, and for deeply
  nested destructuring assignments. Bridge facts and
  `js-binding-scope:` counts of 12 published packages (react-native 0.88.1, react-native-screens 4.30.1,
  react-native-vision-camera 5.2.4, expo-haptics 14.1.4, expo-camera 58.0.14, react-native-svg 15.16.1
  and six others) are unchanged; they bind native modules at module scope. One other count changes:
  react-native-gesture-handler 3.5.0's `unattributed-js-package-calls` goes 78 → 80, because parameter
  type annotations no longer declare names, so two `React.cloneElement` calls whose parameter type
  mentions `React` are now counted as package calls (they were hidden by the annotation before this
  change, too).

- `extract-js` collects declarations, reassignments and exports inside function bodies, object literals
  and class bodies of `const`/`let`/`var` initializers. `const Screen = () => { const Camera =
  NativeModules.Camera; Camera.take(); }` used to skip the body: the call was not attributed (it was
  counted in `js-binding-scope:`), `const { Torch } = NativeModules` inside it produced no `module-import`
  fact, and a reassignment inside it (`const reset = () => { M = other(); }`) did not invalidate the outer
  binding. Function components and hooks now yield the same facts as `function` declarations. The scan
  pauses the declaration at the body and resumes it after the closing brace without recursion, so deeply
  nested bodies do not exhaust the call stack. A `const`/`let`/`var` keyword starts a declaration only
  when a declarator follows (a name followed by `=`, `,`, `;`, `:`, `!`, `of`, `in`, a closing bracket or
  a line break, or a pattern followed by `=`, `:`, `of`, `in`), so an object key (`{ var: 1 }`),
  `as const`, `const enum` and JSX text (`We will let you know when {name} is ready`) no longer declare
  names that hide an outer binding; `const enum` member names are not counted as module references. Destructuring patterns declare only their binding names: property
  keys of nested patterns (`{ Haptics: { enabled } }` declares `enabled`) and a pattern's type
  annotation (`const { a }: { Haptics?: boolean } = props`) are not declarations.

- `extract-js` no longer records names inside a declaration's initializer as local declarations. An
  object literal or function body in an initializer (`const api = { cam: NativeModules.Camera }`,
  `const run = () => { load(a, NativeModules.Camera) }`) used to be read as a destructuring pattern, so
  `NativeModules` became a "local shim" and every `NativeModules` fact in a file that reads the
  registry without an import silently disappeared. The same misreading made an object key such as
  `{ requireNativeModule: mock }` hide the `expo` mechanism of real calls, and treated names after a
  comma in a type annotation (`Map<string, T>`) as declarators. A `{` is now a pattern only before the
  declarator's `=` (or `of`/`in`), and the type annotation of a name declarator (`const x: T = …`) is
  skipped; an annotation on a destructuring pattern (`const { a }: { … } = x`) is skipped too (see the
  initializer-body entry above). Destructuring patterns, including
  object patterns inside array patterns, and local shim declarations are still local.

- `extract-js` ends a `const`/`let`/`var` declaration at the end of its statement. It used to end only
  at a `;` at depth 0, so in code without semicolons (`const a = 1⏎const Camera = …`), after a
  `for (const x of list)` header, or before an unterminated block's `}`, the first declaration ran to
  the end of the file and every later binding and export was never collected; member calls through
  them and imports of them were not attributed. A declaration now also ends at the `)`/`]`/`}` that
  closes an enclosing bracket or block, and at a line break where the previous line ends an operand and
  the next line does not continue the expression or the declaration list (ASI); a line ending in a TS
  non-null `!` or `as const` also ends an operand. Code without semicolons now yields the method-invoke
  facts it was missing, and so does code with semicolons that contains a `for (const x of …)` or
  `for (var k in …)` header — Babel's `_extends` helper has one, so the rest of many compiled files used
  to be skipped (react-native-screens 4.30.1: `unattributed-js-package-calls` 123 → 231 and
  `unattributed-js-relative-calls` 36 → 48 against 0.14.0, from this fix alone). A line that ends in a
  JSX closing `>` or `/>` is not treated as an operand end, because a line-final `>` can be a comparison,
  so the next statement is still read as part of the declaration (the references it hides are counted
  in `js-binding-scope:`).

- `extract-js` keeps the default name of `import X, * as NS from 'spec'`. The namespace's `as` used to
  rename the preceding default entry, so `X` vanished from the import list (its member calls were
  neither attributed nor counted) and `NS` was recorded as a default import. `NS` is now recognized as
  a namespace import in both forms, so `import RN, * as All from 'react-native'` reads `RN.NativeModules`
  and `All.NativeModules` alike.

- `extract-js` decides bridge API names in property position (`OBJ.NativeModules`, `OBJ.TurboModuleRegistry`,
  `OBJ.requireNativeModule(…)`, …) by what `OBJ` is, not by the length of the chain before it. The
  member-call collector used to swallow every other link of a chain, so `foo.NativeModules.Camera` was
  ignored while `foo.bar.NativeModules.Camera` was read as the registry; `RN.TurboModuleRegistry.get(…)`
  through a react-native namespace was ignored; and at odd positions a property such as `a.b.Camera.take()`
  was attributed to a file binding `Camera`, and `a.b.load('X')` was read as an Expo lookup alias, producing
  false facts. Now a property name is read as the API only when `OBJ` is the module that exports it: a
  react-native module object (`import * as RN`, `import RN`, `const RN = require('react-native')`, or an
  inline `require('react-native')`) for `NativeModules`, `TurboModuleRegistry`, `requireNativeComponent` and
  `codegenNativeComponent`; an Expo namespace import or `require` binding for the Expo lookups, which then
  carry `mechanism: "expo"`. Any other object (`foo`, a longer chain, another call's result such as
  `jest.requireActual(…)`, another module's namespace, a shadowed parameter) yields no fact, and its
  accesses are counted in `unattributed-js-native-modules:`, whose message now covers both barrel imports
  and untraced objects. A property name is never read as a file binding or an import alias. Babel and TS
  CommonJS output is traced too: `X = _interopRequireDefault(require('react-native'))` (or `__importDefault`)
  makes `X.default` the react-native module object, and `_interopRequireWildcard`/`__importStar` make `X`
  a namespace, so `_reactNative.default.NativeModules.Camera` keeps its facts. Only react-native's default
  export is a module object (the same rule as `import RN from 'react-native'`), so a lookup under the
  default-interop `.default` of an ESM package such as expo-modules-core is counted like
  `import Core from 'expo-modules-core'` instead of being read; 0.14.0 read it only at odd chain positions. A bridge API call in property
  position is no longer also counted as an unattributed package member call.

- `extract-js` ends a type-annotated declaration without an initializer at the end of its statement.
  `let timer: Timer⏎const Haptics = requireNativeModule('Haptics')` used to skip the annotation up to the
  next line's `=` and bind `timer` to `Haptics`: `timer.cancel()` became a false `Haptics.cancel` and
  `Haptics.impact()` was not attributed. Because the misbound initializer counted as tracked, the measured
  `js-binding-scope:` line could disappear and `impact --strict` could pass on the false fact. Annotation
  skipping now stops at an ASI line break (the previous line ends a type: a name, a literal, a closing
  bracket, a generic `>` or `void`, and the next line does not continue it). The annotation skip
  introduced earlier in this release also no longer runs to the end of the file on nested generics
  (`Map<string, Array<number>>`, whose `>>` is a single token), which had dropped every later binding.

- `extract-js` stops looking for the end of type arguments at tokens that cannot occur in them (an
  operator or `;` outside inner brackets, an unmatched closing bracket) and after 512 tokens. A comparison
  such as `M.x < 1 && M.y < 2` used to be scanned to the end of the file for a closing `>`, which made
  files with many comparisons take time quadratic in their length, and could pair with an unrelated `>`
  later in the file so that `if (M.x < y) { z = a > (b) }` read `M.x` as a generic call. Type arguments that
  can occur in a call are matched as before. A `>` inside an inner bracket closes only generics opened in
  that bracket, so `if (M.x < f(a > (b)))` no longer reads `M.x` as a generic call (0.14.0 did), and
  generic-call type arguments in an initializer (below) no longer pair `width < 320` with a `> (limit)` in a
  later function body and swallow the statements in between. Classifying `M[…]` accesses for
  `js-binding-scope:` no longer rescans the bracket argument, which was quadratic for deeply nested
  accesses, and template literals are checked for bridge API names in one pass rather than once per
  interpolation.

- `extract-js` reads an `import` word as an import statement only when its clause (names, `{`, `}`, `,`,
  `*`) reaches a specifier string. `import.meta`, an object key `{ import: X }` and the word in JSX text
  used to be read up to the next string in the file, so the code in between — `NativeModules` accesses
  and declarations — was skipped for facts and bindings. An `import` word that reaches no specifier is
  counted as an untraced entry of `js-binding-scope:`; `import.meta` and object keys are not. TS
  `import X = require('spec')` records `X` alone instead of also recording `require` as an import name.

- `extract-js` skips the type arguments of a generic call or arrow in an initializer
  (`useMemo<Record<string, unknown>>(…)`, `<T,>(x) => …`) when looking for declarators. Their commas used to
  reopen the declarator list, so a following object literal was read as a destructuring pattern again and,
  in a file without an import of `NativeModules`, hid every registry fact as in the object-literal fix
  above.

## [0.14.0] - 2026-11-03

- `scripts/conformance-drift.mjs` compares producer checkouts' vendored conformance vectors
  (the producer's `conformance.lock` at its known locations, or a copied `SHA256SUMS`) and the
  vendored files against this commit's canonical `SHA256SUMS`, and reports per-suite
  `current`/`stale`/`modified`/`missing`/`unknown`/`not-vendored` as a Markdown table or JSON.
  It only reports by default; `--strict` exits 1 on drift or when a producer has no record.

- React Native module/component name classification compares each caller and receiver with the
  mechanisms observed on the other side instead of every evidence pair, so one name with many
  imports and exports no longer costs O(callers x receivers). Output is byte-identical; the
  consumer benchmark gains a 20,000 x 20,000 mismatched-mechanism `check` case.

- `check` reports `invocation-unhandled-on-platform` (warning) when a method is handled on one
  receiver platform but another receiver platform registers the same channel without a handler
  for it, and `-unverified` when that platform reported a handler analysis gap. The issue carries
  `platform`, which is part of its baseline/SARIF/Code Quality identity, and at most 3 of that
  platform's channel registrations as evidence; `omittedRegistrations` (also in SARIF
  `properties`) counts the rest. SARIF adds the rule only when such an issue exists, and inputs
  with a single receiver platform keep byte-identical check and SARIF output. Matches, errors and
  exit codes are unchanged.

- Public cold-cache installation uses a separate pinned released manifest, selected explicitly by `--released`; source candidate/package version equality remains mandatory.

- Accept strict trailing-slash catch-all prefixes emitted by tsograph, and count a
  prefix call against its original handler without weakening missing-original validation.


### Added

- `diff --contracts`와 MCP `contract_diff`가 같은 HTTP route/DB relation의 명시 필드 변경을
  비교한다. 전후 조인을 분리해 삭제 호출자를 보존하고 데이터 타입·nullability·필수 여부,
  미수집·동적 경로·내용 신원·범위·출력 제한을 남긴다. 정적 검토 후보이며 런타임 실패 예측은 아니다.
  [계약과 이전 버전 호환성](docs/CONTRACT-DIFF.md)을 참고한다.

- 선택적 AI-DLC plugin adapter가 `delivery-planning`·`build-and-test`에 기존 task 근거를 전달한다.
  원본 bounded task·해시와 stale/unknown/unverified/잘림을 보존하며 현재 checkout의 pass로
  승격하지 않는다. 기본 advisory와 명시적 blocking의 실제 gate 경계는 고정 v2.11.1로 검사한다.
- 선택적 Kartograph capture receipt가 동일 snapshot의 native `verify-snapshot` 전후 결과와
  생성 facts/traversal 바이트를 묶는다. task는 수집 당시 판독·오프라인 무결성·현재 재검증 부재를
  구분하며 수동 manifest의 unverified는 유지한다. 고정 생산자/JDK의 실제 compiler fixture를 CI에 둔다.
- 실험적 `task` 명령이 단일 project의 trace 경로·기존 check 규칙·명시적 심볼별 테스트 관찰을
  bounded summary로 묶는다. 선택적 `isthmus-evidence-manifest` v1은 capture/repository/commit,
  dirty 소스 내용·membership 지문, 도구 체인·build configuration 및 실제 입력 artifact 해시를
  대조한다. 수동 선언 일치는 compiler receipt나 테스트 실행 증명이 아니며 `unverified`와
  unknown을 유지한다. 기존 교환 문서·명령·종료 코드는 그대로다([계약·범위](docs/TASK-EVIDENCE.md)).
- 외부 보존 문서에 원본 v1/v2 입력 헤더와 조인 한계를 제한된 `provenance` v1로 보존한다.
  빈 보존 목록에서도 문맥을 남기며 기존 root 선택은 유지한다. Cartograph/Kartograph 실제
  소비·snapshot 조합 검증은 발행 전 게이트이며, 현재 배포본 지원을 뜻하지 않는다.
- 공유 적합성 벡터 `conformance/sql-relations.json`(14케이스, `producer`)과 참조 구현을 더했다. SQL 텍스트의 CTE
  이름(같은 문장 안), 함수 인자 안의 `FROM`(`EXTRACT`·`TRIM`·`SUBSTRING` 등), `IS [NOT] DISTINCT FROM` 피연산자는
  관계 이름이 아니므로 `relation-use`로 내지 않는다([계약](docs/GRAPH-EXCHANGE.md#sql-텍스트의-관계-이름)). 기존 벡터와
  그 sha256은 그대로이며, persistence 생산자(cartograph·kartograph·dartograph·gartograph·rustograph·tsograph·
  pythograph)는 이 suite를 벤더링해 `conformance.lock`에 새 항목으로 더해야 한다.

### Fixed

- AI-DLC adapter가 capture matched인 receipt의 현재 artifact stale/missing을 normalized 상태에서
  누락하던 문제를 고쳤다. 입력 1 MiB 근처의 task에 wrapper가 붙으며 1 MiB 캡처 예산을 넘는
  경우도 256 KiB 출력 예산과 명시적 truncated summary로 바꿔 unknown·limitations 계수를 보존한다.
- task가 legacy 영향 어댑터가 무시한 원시 `tool` 필드를 다시 신뢰해 `tool: null`에서 내부 오류를
  만들던 문제를 고쳤다. 기존 정규화 결과를 재사용하고 미신고 생산자 메타데이터는 unverified로 남긴다.
- MCP 도구의 `documents`·`context`·`runtime[]` 경로와 `query` 이름이 `-`로 시작하면 CLI 플래그로 읽혀, `check`가
  `--update-baseline`으로 파일을 덮어쓰거나 `--baseline`·`--format sarif`·`--pairs`가 열리던 결함을 고쳤다. 이제 이
  인자들은 `--` 뒤 위치 인수로 넘겨 경로·이름으로만 다룬다. 값으로 받는 인자와 `diff`의 before·after는 전처럼 CLI
  인수 규칙을 따른다([MCP](docs/MCP.md#도구)).
- `isthmus serve`가 FIFO 경로에서 열기를 끝내지 못해 세션 전체가 멈추고, 장치 경로는 문자열 상한까지 읽은
  뒤에야 실패하던 결함을 고쳤다. 도구는 일반 파일만 읽고 그 밖의 경로는 바로 읽기 실패(`isError`)로 답한다.
  입력 상한(UTF-16 길이)의 3배 바이트를 넘는 일반 파일도 통째로 메모리에 올리지 않고 바로 크기 상한 오류로 답해,
  큰 파일 하나가 힙이 작은 세션을 메모리 부족으로 끝내지 않는다.
- CLI 명령이 입력 경로의 FIFO를 열다가 멈추고, 상한을 넘을 수밖에 없는 큰 파일도 통째로 메모리에 올린 뒤에야 크기
  상한 문구로 끝나던 결함을 고쳤다(200 MiB 파일의 최대 RSS 322 MB → 103 MB, 힙이 작으면 메모리 부족으로 종료 코드
  134였다). CLI도 이제 MCP serve와 같은 경계 리더로 입력을 읽는다 — 달라진 입력 규칙은 아래 Changed에 적었다.
- bridge `diff`가 before·after에 입력 합계 상한(UTF-16 64Mi)을 따로 적용하고, after 쪽 입력 오류를 before
  기준 순번(`input 1`)으로 알리던 결함을 고쳤다. 이제 두 목록이 상한 하나와 전체 인수 순번을 함께 쓴다.
- http 조인이 길이로 맞을 수 없는 suffix 오프셋까지 비교 예산(5,000,000)에 세어, REST 모양 선언 1,200개 ×
  base 호출 1,500개 같은 규모의 `check`·`query`·`trace`·`diff --http`가 결과 없이 종료 코드 2로 끝나던 결함을
  고쳤다. 상한 값·단위·문구는 그대로이며, 선언·호출이 각각 수천을 넘는 입력은 여전히 상한에 걸릴 수 있다.
- service가 많은 http 조인이 service마다 입력 전체를 다시 훑던 것을 한 번에 scope별로 나누게 고쳐, 사실
  10만 개·service 1,000개에서 7초 넘던 조인이 0.4초 안팎으로 끝난다. 조인 결과는 그대로다.
- `trace`가 출력 상한(1,000,000항목)을 넘는 입력에서 GB 단위 메모리를 쓴 뒤에야 실패하거나 힙 부족(종료
  코드 134)으로 죽던 결함을 고쳤다. 영향 행을 만들 때마다 상한을 검사해 같은 입력 오류(종료 코드 2)로 끝난다.
- `trace`가 capture 기본 모양의 다중 root 분석 색인, 파일·route 선택, 잘린 root 판정, 같은 핸들러·진입점
  합치기에서 목록을 복사하거나 입력을 다시 훑어 수 초~수 분 걸리던 것을 고쳤다. 같은 키 선언이 많은
  `check`·`diff --http` 진단 묶음도 같은 방식으로 고쳤고, 출력은 바이트 단위로 같다.
- `trace-navigation`이 화면마다 모든 분석·호출을 다시 훑는 데 1,000,000 link-work 예산을 써, 문서대로 화면
  수십~수백 개를 root로 넣은 분석도 거부하던 결함을 고쳤다. 이제 실제 연결 작업만 센다(상한·문구 그대로).
- `trace-navigation`이 mixed-targets 문서·http 쌍 상한 초과·분류하지 못한 예외에서 설치 경로가 든 스택과
  함께 종료 코드 1(strict gap)로 끝나던 결함을 고쳤다. 이제 종료 코드 2와 원인 문구(미분류는 내부 오류 문구)다.
- `preflight` context에 호출·수신 측 문서가 빠지면 일반 문구 대신 join의 해결 안내
  (`run a producer for the missing side`)를 그대로 낸다. mixed-targets 거부 문구는
  `Preflight cannot use mixed-target bridge documents.`로 바뀐다(종료 코드 2는 같다).
- `extract-js`가 파일 끝의 닫히지 않은 `\u{` 이스케이프(`"\u{41"` 등) 하나로 힙 소진(종료 코드 134)까지
  멈추지 않고, 수천 단계 중첩 템플릿 파일에서 호출 스택 초과(설치 경로가 든 스택, 종료 코드 1)로 끝나던
  결함을 고쳤다. 문서 생성 중 분류하지 못한 예외도 이제 내부 오류(종료 코드 2)다.
- `extract-js` 스캔이 함수·import·괄호가 많은 생성 코드나 조작한 파일에서 이차로 느려지던 것을 고쳤다
  (4.9 MB 생성 파일 7초 → 0.4초). 토큰화 비용도 줄였고 출력은 그대로다.
- `extract-js` 토큰화가 닫히지 않은 `\u{` 이스케이프마다 파일 끝까지 `}`를 찾아, `'\u{'`가 반복된 파일에서
  입력 크기의 이차로 느려지던 것을 고쳤다(200만 자 파일 6.5초 → 0.2초). 출력은 그대로다.
- `extract-js` 출력의 facts·파일 순서가 실행 환경 로캘에 따라 달라지던 결함을 고쳤다. 이제 UTF-16 코드 단위
  순서라, 대소문자가 섞이거나 비ASCII 문자가 든 경로의 순서가 이전과 다를 수 있다.
- `graph --format mermaid`가 채널·메서드 이름, 위치 경로, limitations 문구의 Mermaid 지시문 `%%{...}%%`를 그대로
  실어, 렌더할 때 다이어그램 설정(themeCSS 등)이 바뀌거나 노드·간선이 모두 사라지던 결함을 고쳤다. 라벨의
  `%`는 `#37;`(화면에는 `%`), 한계 주석의 `%`는 `%25`로 쓴다. `%`가 없는 입력과 DOT·JSON 출력은 그대로다.
- GitHub Action이 잘못된 `comment-key`를 capture·diff를 마친 뒤에야 거부하던 것을 시작 전 입력 오류로 바꿨다.
  댓글 렌더링이 실패하면 `failed` 출력 없이 단계가 예외로 끝나던 결함도 고쳐, `meta.json`에 `render` 오류를
  남기고 `failed=true`로 끝난다(댓글은 게시하지 않는다).
- `scripts/capture-preflight.mjs`의 `since`와 `scripts/capture-trace.mjs`의 git 판독(member `revision: {"git": true}`·
  도구 `source`)이 분석 대상 저장소(와 서브모듈) 설정의 filter 드라이버(clean·process)·`core.fsmonitor` 명령과,
  `since`의 diff가 index를 고쳐 쓸 때 도는 post-index-change hook을 실행하던 결함을 고쳤다. 이제 조회마다 그 순간
  설정된 filter 드라이버를 빈 명령으로 덮고 fsmonitor·서명 표시·외부 diff·textconv를 끄며, index를 고쳐 쓰지 않고
  서브모듈에서 git을 띄우지 않는다([PREFLIGHT](docs/PREFLIGHT.md#자동-수집과-ci)·
  [TRACE](docs/TRACE.md#설정-isthmus-trace-capture-v1)).
- 같은 `since`와 git 판독의 git 조회가, 분석 대상이 부분 clone이고 조회에 필요한 객체가 로컬에 없으면 promisor remote의
  lazy fetch를 띄워 저장소 설정의 `remote.<이름>.uploadpack`(로컬 경로 전송은 셸로 실행)·`core.sshCommand`·
  `credential.helper`를 실행하던 결함도 고쳤다. 이제 그 조회에 `GIT_NO_LAZY_FETCH=1`을 주어 빠진 객체를 내려받지 않고,
  이 변수를 모르는 git 2.45 미만도 막도록 promisor 설정이 보이는 저장소에는 `--no-lazy-fetch`도 붙인다
  ([PREFLIGHT](docs/PREFLIGHT.md#자동-수집과-ci)·[TRACE](docs/TRACE.md#설정-isthmus-trace-capture-v1)).

### Changed

- 업그레이드 전에 확인: CLI도 입력 경로로 일반 파일만 받는다. FIFO·장치·디렉터리는 열지 않고 각 명령의 기존 읽기
  실패 문구와 종료 코드 2로 끝나며, 프로세스 치환 `<(...)`와 파이프에 연결된 `/dev/stdin`도 여기에 들어간다 — 이런
  입력은 파일로 저장해 넘긴다.
- 입력 크기 상한(UTF-16 길이)의 3배 바이트를 넘는 파일은 CLI에서도 읽지 않고 기존 크기 상한 문구로 거부하고, 읽는
  중 커지는 파일은 그 바이트+1에서 읽기를 멈춘다(MCP serve 포함). `check --baseline`·`doctor`의 capture 설정·
  `init --toolchain`·`diff --http`의 before·after·`surface export --workspace` 매니페스트·`extract-js` 소스 읽기도 이
  상한을 쓴다. 일반 파일의 출력과 문구·종료 코드 분류는 그대로다([입력 자원 상한](docs/GRAPH-EXCHANGE.md#입력-자원-상한)).
- capture git 조회를 격리한 결과로 `since`는 stat 정보만 바뀐 파일과 git-lfs처럼 filter로 정규화되던 파일도 변경으로
  고를 수 있다(빠뜨리지 않는 쪽이다. 신뢰하는 checkout이면 수집 전에 `git update-index --refresh`를 실행하면 줄어든다).
  capture-trace manifest `dirty`도 filter로 정규화되던 파일의 stat 정보가 낡았으면 `true`일 수 있다. 서브모듈은 기록된
  commit과 다를 때만 변경·`dirty`로 보고 서브모듈 안의 커밋하지 않은 변경은 보지 않는다. capture-trace manifest
  `steps`에는 git 조회마다 바로 앞의 `<단계>:config`가, preflight 수집기 출력 `timings`에는 `<단계>-config`가 더해진다.
- 업그레이드 전에 확인: 이름에 `=`가 들었거나 이름이 UTF-8이 아닌 filter 드라이버가 설정된 저장소에서는 그 드라이버를
  명령줄로 덮을 수 없어, git을 조회하지 않고 `since` 수집과 git 판독을 쓰는 capture-trace가 실패(종료 코드 2)한다.
  그 드라이버를 설정에서 지우거나 이름을 바꾼다.
- 업그레이드 전에 확인: 분석 대상이 부분 clone(promisor remote)이고 `since` 수집이나 git 판독의 조회에 필요한 객체가 로컬에
  없으면, 이제 그 객체를 내려받지 않고 수집이 실패(종료 코드 2)한다. git 2.45 미만은 lazy fetch를 끌 수 없어 promisor 설정이
  있는 저장소면 조회 전에 실패한다. 부분 clone은 git 2.45 이상으로, 부분 clone이 아닌 checkout이나 빠진 객체를 미리 받아 둔
  신뢰하는 checkout(예: git 2.49 이상의 `git backfill`)에서 수집한다 — commit만 fetch해서는 빠진 blob이 들어오지 않는다.

### Incorporated 0.13.1 source candidate (never published)

아직 npm에 발행하지 않은 릴리스 후보이다.

- Python 생산자를 호환 manifest에 포함하고, 공개 설치본의 HTTP 조인·순회·route trace와 음성 대조를 cold-cache CI에서 검증한다.

### Fixed

- navigation trace가 다중 root 목격 경로·분석 출처·모든 근거 등급을 보존하고, 후보 도달·revision 충돌·미신고를 strict gap으로 남긴다. HTTP 생산자가 없다는 오래된 시작 안내를 현재 호환 문서에 맞춘다.

- MCP stdio 입력을 1 MiB 프레임으로 제한하고, 잘못된 UTF-8·초과 프레임 뒤 정상 요청을 복구한다. stdout 쓰기 완료를 기다려 응답 누적을 막는다.

## [0.13.0] - 2026-10-09

### Added

- HTTP wrapper v2에 bounded path suffix 계약과 합성 conformance를 추가했다.
- `trace-navigation`으로 별도 화면 URL 사실과 JS 정방향 분석을 실제 HTTP 호출에 연결한다.
  근거가 없는 순회·잘림·미해결 호출·조인 gap과 HTTP 분석 한계를 보존하며 입력 바이트 상한을 적용한다.

## [0.12.0] - 2026-10-01

### Added

- language-traversal v1의 선택적 `symbol.entries`를 검증하고, DB·공유 서버 코드의 역방향 trace에
  페이지·서버 액션 등 비HTTP 진입점의 `entryPoints`를 목격 경로·근거 등급과 함께 보고한다.
  옛 입력 모양과 미확인 순회 공백을 유지하며 새 목록에도 출력 상한을 적용한다.
- GitHub Action의 선택적 `trace-files` JSON 입력이 변경 파일의 역방향 영향을 API 표면 변화 없이도
  추적한다. capture의 파일 목록·2단계 root 수집을 연결하고 PR 댓글에 페이지·서버 액션 진입점을 표시한다.

## [0.11.0] - 2026-10-01

### Added

- capture의 사전 계산 심볼 목록에 `artifact: "digest-only"` 옵션을 추가했다. 검증·선택을 유지하면서
  큰 목록의 사본을 생략하고 SHA-256·바이트 수를 manifest `listingInputs`에 남긴다.
- JS 생산자 axios·ky 1/2 URL 결합을 공식 소스·오라클로 구분하고 공유 벡터 38개를 추가했다.

### Fixed

- capture가 cartograph graph의 문자열 `tool`·최상위 `version`도 도구 신원으로 기록한다.
- GRAPH-EXCHANGE의 HTTP v1 상태를 0.10.0 발행 기준으로 확정하고 남은 초안 필드는 구분했다.

### Changed

- 현재 저장소의 호환 producer 세트에 tsograph 0.1.0(npm)을 더했다. npm 0.10.0 아카이브의 manifest에는
  tsograph가 없으며 재발행하지 않는다. cold-cache `api-producers` job이 npm 설치본의 `--version`을 대조한다.

## [0.10.0] - 2026-09-30

호환 릴리스 세트: cartograph 0.23.0 · kartograph 0.18.0 · dartograph 0.16.0 · schemagraph 0.7.0 ·
gartograph 0.9.0 · rustograph 0.4.0.

0.9.0 이후 #104–#135를 담는다. bridge 전용이던 isthmus가 persistence(코드↔스키마 relation)와 http(route 선언↔호출↔
OpenAPI) 도메인을 받고, route·테이블에서 핸들러·DB 의존자·클라이언트 코드까지 잇는 `trace`와 API 변경의 클라이언트
영향을 보는 `diff --http`, 그리고 PR마다 그 결과를 보고하는 GitHub Action을 더한다. 먼저 아래 "동작 변경"을 읽는다.
그 아래 요약 뒤의 세부 절은 개발 중 기록한 그대로다(최근 PR이 위).

### 동작 변경 — 업그레이드 전에 확인할 것

0.9.0은 target `http`·`persistence`와 platform `go`·`rust`·`python`·`sql`·`openapi` 문서를 모두
`Unsupported bridge target.`/`Unsupported bridge platform.`(종료 코드 2)으로 거부했다. 0.10.0은 http 문서를
`check`·`query`·`trace`·`diff --http`·`surface export`에서, persistence 문서를 `check`·`query`·`trace`·`impact`에서 받고,
받지 않는 명령은 원인을 밝혀 거부한다. bridge 문서만 넣는 기존 입력의 대표 명령 출력과 종료 코드는 바이트 단위로
고정해 두었다(#115). 0.9.0에서도 코드 2였던 입력은 대개 거부 문구만 원인을 밝히게 바뀐다. 결과나 종료 코드가 새로
달라질 수 있는 곳은 persistence를 받는 `impact`의 `--strict`·`--runtime`과 `query`의 `relation:`·`route:` 이름이다.

- **http 문서는 `graph`·`diff`·`impact`·`retentions`·preflight context에서 계속 종료 코드 2**: 0.9.0의
  `Unsupported bridge target.` 대신 그 명령이 http 문서를 받지 않는다는 원인 문구로 거부한다(개발 빌드 한때의 빈 정상
  결과는 발행되지 않았다). bridge `diff`는 `isthmus diff --http`를 안내한다. http 비교는 `diff --http`, 영향 추적은
  `trace`를 쓴다(#118, #122).
- **persistence 입력**(#109–#116, 0.9.0은 모두 코드 2였다):
  - `retentions --for kartograph|cartograph`: 같은 플랫폼의 persistence 문서만 수신 측으로 들어오면 원인 문구와 종료
    코드 2다(개발 빌드의 빈 목록·0을 고쳤다).
  - `diff`: persistence·sql 문서를 "persistence 비교를 아직 지원하지 않는다"는 원인 문구로 거부한다(2). preflight
    context도 persistence 문서를 원인 문구로 거부한다.
  - `impact`: 비한정 사용(`users`)이 닿는 한정 선언(`public.users`)의 `column-use-without-decl`을 조인과 같은 규칙으로
    귀속하고, 선택한 persistence 사실의 진단은 경고도 `--strict` blocker다 — `--strict` 결과가 1로 바뀔 수 있다.
  - `impact --runtime`: persistence 문서만 있는 native 플랫폼 주소의 `staticStatus`가 `unobserved` 대신
    `unsupported`다(두 값 모두 런타임 공백이라 `--strict` 종료 코드는 같다).
  - bridge 문서 판정은 한 규칙이다: target이 flutter·react-native·capacitor이거나 `target: null`이고 platform이
    dart·js·swift·kotlin인 문서만 bridge 문서다. 관계 사용이 0건인 kotlin·swift·dart persistence 문서(`target: null`)는
    bridge 문서로 세지며, 오류 문구가 그 원인을 밝힌다.
- **다른 target 문서의 route 필드는 입력 오류(2)**: http 전용 필드(경로 스코프, `dynamicScope`, `order` 등)가 bridge·
  persistence 문서에 실리면 거부한다. `channelPrefix`는 기존 계약 필드라 예외로 버린다.
- **`query` 이름 접두사**: `relation:<name>`·`route:[<METHOD> ]<template>`로 시작하는 이름이 관계·route 질의가 된다.
  같은 이름의 관계가 있으면 bridge 키보다 우선하므로 그 bridge 키는 qualifiedName으로 질의한다. `relation:`만 있는
  이름과 형식이 맞지 않는 `route:` 이름은 사용 오류(64)다.

### 요약 — 새 기능

- **GitHub Action**(#135, [CI](docs/CI.md)): 저장소 루트 composite Action을 `uses: ictechgy/isthmus@v0.10.0`(실제로는 그
  태그의 commit SHA)으로 쓴다. Action과 CLI가 같은 태그로 나가며, `action.yml`의 `isthmus-version` 기본값은 Action ref의
  `package.json` 버전이라 태그를 따른다(`@v0.10.0`이면 `isthmus-cli@0.10.0`). PR마다 base·head를 수집해 `diff --http`와
  바뀐 route의 `trace`를 돌리고 job summary·artifact·선택적 스티키 댓글로 남긴다. 렌더러 `scripts/render-pr-comment.mjs`는
  npm 패키지에 들어 있어 다른 CI에서도 쓴다.
- **persistence 도메인**(#108–#116): platform `go`·`rust`·`sql` 문서, 코드 `relation-use`↔스키마 `relation-decl` 조인,
  `check --pairs`(사용↔선언 쌍), `query relation:<name>`, [수동 왕복 추적](docs/PERSISTENCE-TRACE.md).
- **http 도메인**(#118, #126–#128, #131, #133): route 사실 검증과 세그먼트 매처·진단, `query route:`, http limitation
  스코프와 Spring PathPattern 벡터, platform `python`과 `registration-order` 디스패치, go·rust 서버 `route-decl`,
  python·go·rust 클라이언트 `route-call`과 결합 방식, dynamic 선언의 `dynamicScope`.
- **`trace`**(#119–#121, #123–#125, #130–#131, #133): route·relation·심볼·파일에서 핸들러 → 테이블 → DB 의존자, 호출부 →
  영향받는 클라이언트 코드를 생산자 id 정확 일치와 명시적 gap으로 잇는다. 입력은 생산자의 `language-traversal`
  문서다. 근거 등급, 다중 저장소 workspace, `files` 선택, `scripts/capture-trace.mjs`와 MCP `trace`, upstream route와
  `upstreamDepth` 전이 추적을 포함한다.
- **`diff --http`**(#122): 한 서버·스펙 또는 workspace의 base·head route 표면을 비교해 base에서 결합하던 호출이 head에서
  결합하지 않는 곳을 찾는다(`--fail-on`).
- **조직 경계**(#129–#130): `isthmus-http-surface` v1과 `surface export`, sha256으로 고정한 surface member, 공유 SDK
  `libraries`.
- **적합성 벡터**: http-template·url-compose·http-limitation-scope에 케이스를 더하고 http-dispatch suite를 새로 냈다.
  `SHA256SUMS`가 바뀌었지만 기존 케이스의 기대값은 그대로라 옛 벤더본도 통과한다(#134는 aiohttp 두 케이스의
  `versionRange`만 적었다).
- **검증 하네스**(#104–#107): RN build witness, iPhone release, RN 새 아키텍처 lifecycle 검사. 제품 동작 변화는 없다.
- **내부**(#132): preflight를 trace 공유 모듈 위로 수렴했다. 출력·종료 코드는 바이트 단위로 같다.

### Changed — 호환 세트와 cold-cache (릴리스 준비)

- `compatibility.json`과 [호환 버전](docs/COMPATIBILITY.md)·README의 producer 세트를 cartograph 0.23.0·kartograph
  0.18.0·dartograph 0.16.0으로 올리고 schemagraph 0.7.0·gartograph 0.9.0·rustograph 0.4.0 행을 더했다. tsograph와
  pythograph 행은 발행 뒤 저장소 manifest만 바꾸는 후속으로 더한다.
- cold-cache workflow가 cartograph를 `brew install` 대신 manifest 버전의 GitHub Release 아카이브로 받는다. tap에는 최신
  formula 하나뿐이라 버전을 고정할 수 없어 cartograph를 발행할 때마다 이 job이 깨졌다(2026-09-28부터 실패). formula의
  `url`이 같은 아카이브라 설치되는 실행 파일은 같고, 무결성은 GitHub release asset digest(sha256)로 대조한다.
- cold-cache에 `api-producers` job을 더했다: schemagraph·gartograph·rustograph 발행 아카이브를 manifest 버전으로 받아
  발행 checksum과 `--version`을 대조한다(설치·버전만 — trace e2e는 아니다).

### Added — PR마다 HTTP route 영향을 보고하는 GitHub Action (Phase 3 CI)

- **위치**([CI](docs/CI.md)): 저장소 루트 composite Action `action.yml`(`uses: ictechgy/isthmus@<tag>`). Action과 CLI가 같은
  태그·버전으로 나가고, `isthmus-version` 기본값이 Action ref의 버전이다(npm 설치는 정확한 버전·`--ignore-scripts`,
  시험용 `isthmus-path`).
- **흐름**: capture 설정(`isthmus-trace-capture` v1, head commit에서 읽음)으로 base·head를 **같은 checkout 경로**에서 차례로
  수집하거나 미리 만든 문서를 받아 `diff --http`(surface·workspace)를 돌리고, non-info finding의 route만 `trace`한다(기본 base
  capture — 모든 non-info route가 base에 있다). base commit 기본값은 PR 병합 commit의 첫째 부모다. 결과는 job summary·
  artifact(`diff.json`·`trace.json`·`meta.json`·`comment.md`)와 선택적 스티키 댓글로 남고 `fail-on`으로 job을 실패시킨다.
- **렌더러** `scripts/render-pr-comment.mjs`(npm 패키지 포함, CLI 하위 명령 아님 — 제품은 JSON만 쓴다): 불완전성 배너를
  맨 앞에, 끊기는 호출을 client `file:line`·심볼로, 바뀐 route의 핸들러·테이블·DB 의존자·클라이언트 코드를 싣는다. 빈
  결과를 안전으로 쓰지 않는다. 사실 문자열은 코드 스팬·HTML 엔티티로만 싣고 65,000자로 줄 단위로 자른다. 결정적 출력.
- **보안**: `pull_request_target` 없음, 분석 job `contents: read`·댓글 job만 `pull-requests: write`, 토큰은 댓글 단계에만,
  `run`에 식을 끼워 넣지 않음, 생산자 환경에서 `GITHUB_ENV` 등 파일 명령 경로·토큰 제거, 신뢰하지 않는 로그는
  `::stop-commands::`, `comment` 명령은 artifact JSON을 다시 렌더링(comment.md를 그대로 올리지 않음), artifact에서 온 PR
  번호는 PR head의 commit·저장소·브랜치 대조(workflow_run — head SHA만으로는 PR 신원이 아니다), bidi·폭 없는 문자 제거,
  서드파티 Action SHA 고정.
- **자체 시험** `.github/workflows/action-self-test.yml`: 합성 fixture로 미리 만든 문서(surface·workspace)와 합성 git 저장소의
  capture 모드를 job summary 모드로 돌린다(댓글은 저장소 변수로 opt-in). 로컬은 `npm run verify`의 세 스크립트 테스트.

### Fixed — aiohttp base 미상 벡터의 `versionRange`

- url-compose `base-join/aiohttp-unknown-base-relative`에 `>=3.11`(`/` 없는 상대 경로는 3.11부터),
  `base-join/aiohttp-unknown-base-rooted`에 `>=3.8`(`base_url` 도입)을 적었다. 기대값은 그대로이고 SHA256SUMS를 갱신했다.
- [HTTP-WRAPPERS](docs/HTTP-WRAPPERS.md#go-rust-python-클라이언트)에 `urllib.parse.urljoin`을 `rfc3986`으로 묶지 않는 이유(상대
  병합에서 빈 세그먼트를 지운다)를 적었다.

### Added — trace upstream route 전이 추적 `upstreamDepth` (Phase 8)

- **opt-in**([TRACE](docs/TRACE.md#전이-추적-upstreamdepth)): CLI `--upstream-depth <1..8>`, MCP `upstreamDepth`, context
  `upstreamDepth`(CLI 값 우선). 기본 1은 v1과 출력 바이트가 같다.
- **따라가기**: upstream route를 server로 잇는 link마다 그 route에 match된 호출 hop을 `callers: [{scope, calls}]`에 싣고, 그 호출
  hop이 다시 자기 upstream route를 싣는다. library consumer hop도 같다.
- **순환·상한**: (member, scope, method, template) 조상 집합으로 순환을 끊고 알림 `upstream-route-cycle`을 남긴다. 따라간 단계의
  호출 hop·`affected`는 체인마다 10,000행까지이고, 깊이·상한에 멈춘 곳은 기존 `upstream-route-callers-not-followed`(문구로 구분)다.
  순서는 깊이 우선·정렬 순서로 결정적이다.
- **요약·상한**: `summary.calls`·`clientSymbols`·`upstreamRoutes`·`evidence`가 따라간 호출 hop까지 세고, `--max-rows`가 `callers`
  아래 목록도 자른다.

### Added — python·go·rust 클라이언트 `route-call`과 결합 방식 (Phase 8)

- **계약**: platform `python`·`go`·`rust`의 http 문서가 `route-call`을 낼 수 있다(이전에는 입력 오류). 조인·귀속·심각도 규칙은
  다른 호출 측 플랫폼과 같다([GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#target과-kind)).
- **결합 방식**([HTTP-WRAPPERS](docs/HTTP-WRAPPERS.md#go-rust-python-클라이언트)): 공식 소스와 실행 기록으로 확인한 규칙을 이름으로
  적었다 — `rfc3986`(Go `ResolveReference`, Rust `Url::join`; base 리터럴이면 RFC 3986 해석 결과), `go-join-path`(Go 1.19+
  `url.JoinPath`), `resty-base-url`(go-resty v2·v3), `httpx-base-url`(httpx 0.28), `aiohttp-base-url`(aiohttp 3.11+, 버전 제약 포함).
  base 없는 net/http·reqwest·requests는 전체 URL 규칙을 쓴다. `http-wrappers` 선언의 `language`에 `go`·`rust`·`python`을 더했다.
- **벡터**: url-compose에 `compose.base-join` 39건(`producer:gartograph`·`producer:rustograph`·`producer:pythograph`)을 더하고
  SHA256SUMS를 갱신했다. 참조 구현은 `scripts/verify-conformance.mjs`에 있다.

### Added — dynamic 선언의 스코프 `dynamicScope` (Phase 8)

- **계약**([GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#dynamic-선언의-스코프-dynamicscope)): dynamic `route-decl`·`route-contract`가
  `dynamicScope: {templates?, templatePrefixes?, templateSuffixes?, methods?}`로 받을 수 있는 요청의 증명된 상한을 싣는다. 모양·원소
  문법·비교는 http limitation 스코프와 같고, `methods`는 `ANY` decl 전용, base 앵커는 `templateSuffixes`·`templatePrefixes: ["/"]`만
  받는다. 정적 사실·`route-call`·다른 target 사실에 실리면 입력 오류다. 스코프를 실은 선언은 자기 method로도 좁힌다.
- **소비자**: check error 전제 (d)·`-unverified`, `diff --http` `after-declaration-gap`이 호출마다 겹치는 dynamic 선언만 본다.
  trace는 선언 없는 route 선택에 겹칠 수 있는 dynamic 선언이 있으면 `route-dynamic-decls` gap을 더한다. `unjoined-dynamic-routes`
  문구는 스코프를 실은 선언 수를 끝에 더하고(없으면 이전 바이트), surface는 `dynamicScope`를 그대로 싣는다.
- **하위 호환**: `dynamicScope` 없는 dynamic 선언은 이전처럼 scope 전체의 공백이다.
- **벡터**: `http-limitation-scope`에 `scope.dynamic-validate` 17건·`scope.dynamic-applies` 14건을 더했다(SHA256SUMS 갱신 —
  이 파일을 벤더링한 생산자는 다시 벤더링한다).

### Changed — preflight를 trace 공유 모듈 위로 수렴 (Phase 7d, 내부 리팩터)

- 사용자에게 보이는 변화는 없다. `isthmus preflight`·`isthmus trace`의 입력 계약, JSON 출력 바이트, 종료 코드, stderr 문구가
  그대로다(녹화한 테스트 입력 12,145건·결정적 변이 합성 입력 32,786건의 함수 결과와 실제 프로세스 preflight 2,624건의
  stdout·stderr·종료 코드를 리팩터 전과 바이트 단위로 대조).
- preflight와 trace가 따로 갖던 부분을 공유 모듈로 옮겼다: 옛 역방향 영향 계약과 검증(`exchange/language-impact.ts`, depth
  128·관계 32 상한 한 곳), 영향·순회 파서의 JSON 검사(`exchange/json-guards.ts`), Kotlin·순회 부분 위치 규칙, 역방향
  continuation의 최단 경로 탐색(`breadth-first.ts`, kartograph 어댑터와 preflight 보고서), gap·limitation 신원과 결정적 나열
  (`report/sorted-json.ts`), context 파일 읽기(`cli/command-support.ts`). 기존 import 경로(`dist/exchange/preflight-context.js`의
  `PreflightValidationError`·`validateLanguageImpact`·`MAX_PREFLIGHT_*`)는 다시 내보내 유지한다.

### Added — capture 설정의 surface member와 library (`scripts/capture-trace.mjs`)

- **surface 가져오기**([TRACE capture](docs/TRACE.md#capture의-surface-member와-library)): member `{name, surface: {path, sha256}}`.
  사실 단계 뒤·순회 전에 파일 바이트 sha256을 고정 값과 대조하고(다르면 `surface:<member>` 단계 오류) digest·계약을 trace와 같은
  파서로 검증한 뒤 `<member>/http-surface.json`에 복사해 context surface member로 싣는다. manifest `members`에 출처·sha256·
  이름·revision·공개 수준을 남긴다.
- **surface 내보내기**: member `{name, surface: {export: {member, name?, revision?, includeHandlerUsrs?, includeLimitationText?}}}`.
  같은 capture의 문서 member가 모은 선언 측 http·openapi 문서로 `isthmus surface export`를 실행하고 공개 수준 플래그를 그대로
  넘긴다. 결과는 게시할 artifact이자 context surface member다.
- **libraries**: trace context와 같은 선언(`ids: "shared" | "symbol-map"`)을 받고 `publicSymbols`·`symbolMap`은 직접 쓰거나 root 아래
  JSON 파일로 준다(기존 경로 규칙). consumer 역방향 순회는 모든 순회 뒤로 미루고, provider route-call 심볼과 provider 역방향
  분석이 그 호출부에서 닿은 SDK 심볼을 선언대로 옮긴 id를 root로 더한다(`--roots-from` 등 분석 설정대로). context에
  `libraries`를 싣고, library consumer는 `documents: []`일 수 있다. `symbol-map`의 `publicSymbols`는 capture 전용 점검 값이다.
- **새 경고**: `library-no-roots`(consumer가 그 library에서 root를 하나도 받지 못함 → trace `library-ids-unmatched`),
  `library-map-entry-missing`(호출부에서 닿은 공개 SDK id가 대응표에 없음), `library-roots-undelivered`(옮긴 root를 받을 생산자
  명령 역방향 분석이 없음 → trace `library-continuation-unrooted`). manifest `libraries[]`에 platform별 후보·root·공개 API 밖 수를
  남긴다.
- surface member·library가 없는 설정의 실행 순서·context·manifest는 그대로다.

### Added — trace upstream route, root 단위 root-not-found, go·rust http, Spring 결합 (Phase 7 후속)

- **upstream route**([TRACE](docs/TRACE.md#upstream-route-호출-member-자신의-route)): 서비스 A가 B를 부르면서 자기 route도 가질 때,
  B route → A 호출의 역방향 도달이 A 자신의 route-decl 핸들러 usr와 정확히 같으면 호출 hop(과 library consumer hop)에
  `upstreamRoutes: [{method, template, member?, handler, depth, declarations, scopes}]`를 싣는다. 같은 member·platform 안의 정확한
  usr 일치만 쓴다. v1은 한 단계다 — route를 link가 server로 이으면 scope마다 **`upstream-route-callers-not-followed`**(그 route를
  선택해 이어 간다), 잇는 link가 없으면 **`route-decl-unlinked`**다. `summary.upstreamRoutes`를 더했다(항상 실리는 새 키).
- **link 없는 자기 route의 gap 정리**: 역방향 선택이 link 없는 자기 route 핸들러에 닿으면 `non-http-entry` 대신, scope 없는 route
  선택이 그런 route와 같으면 `route-without-decl` 대신 `route-decl-unlinked`다. 그래서 server 측 **`http-member-unlinked`**는
  체인이 따라갈 수 없는 선언(contract, usr 없는·dynamic route-decl)을 담은 문서만 센다(surface member는 이전처럼 모든 선언 문서).
  kartograph #124 e2e의 A(`orders-service`)처럼 핸들러 usr가 있는 route만 가진 member에는 member 단위 gap 대신 route 단위 gap이 남는다.
- **root-not-found는 root 단위**([TRACE](docs/TRACE.md#root-not-found는-root-단위)): 사유가 `root-not-found`뿐인 순회 문서는
  찾은 root의 hop에 `analysis-truncated`를 남기지 않는다. 못 찾은 root를 따라가야 하는 hop만 새 **`analysis-root-not-found`**
  (이전 `analysis-missing`)를 받는다. 다른 사유가 함께 있으면 그 사유만 `analysis-truncated`에 싣고, `symbol` 없는 root 없이
  root-not-found만 신고한 문서는 이전처럼 전체 잘림이다. library 공개 API를 root로 넘긴 분석이 `--strict`를 실패시키던 잡음이
  사라진다(#129의 열린 질문). LANGUAGE-TRAVERSAL에 root-not-found가 요청 root만의 사유라는 생산자 보장을 적었다.
- **platform `go`·`rust`의 http**([GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#gorust의-http-v1-확장)): target `http`와 서버
  `route-decl`(`specificity`·`registration-order`)을 받는다. 이전에는 `Go/Rust documents may only carry a null or persistence
  target.`(2)이었고 문구가 `… a null, persistence, or http target.`로 바뀌었다. `route-call`은 생산자와 url-compose 벡터가 생길
  때까지 입력 오류다. language-traversal·capture의 go·rust는 이미 받는다.
- **Spring 클라이언트 base 결합**([HTTP-WRAPPERS](docs/HTTP-WRAPPERS.md#base-결합)): `DefaultUriBuilderFactory`(연결 + 경로 전체
  `//` 축약, 점 세그먼트 유지, host 뒤 `/` 삽입), Boot `RestTemplateBuilder.rootUri`(`/` 접두 템플릿에만), `@HttpExchange` 타입·메서드
  url 결합을 표와 본문에 더하고 GRAPH-EXCHANGE의 "네 갈래"를 다섯 갈래로 고쳤다. url-compose 벡터 13개(`base-join/spring-*`,
  `producer:kartograph`, join `spring-uri-builder`·`spring-root-uri`·`spring-http-exchange`)를 더했다 — `url-compose.json` sha256이
  바뀌었다. **kartograph는 다시 벤더링하고 러너에 세 join을 더해야 한다.** cartograph·dartograph·tsograph·pythograph는 이 케이스를
  고르지 않으므로 코드 변경 없이 새 해시로 다시 벤더링만 하면 된다(옛 벤더본도 계속 통과한다).
- **합성 fixture**: `fixtures/trace-workspace/context-upstream.json`·`client/bff.http.json`(client member의 BFF route). CLI 계약이
  upstream route와 `route-decl-unlinked`의 `--strict` 1을 확인한다.

### Added — 조직 경계: http surface와 공유 SDK library (Phase 7a)

- **`isthmus-http-surface` v1**([HTTP-SURFACE](docs/HTTP-SURFACE.md)): 한 workspace 매니페스트로 묶을 수 없는 조직(서버·클라이언트
  저장소 권한이 다름)을 위한 자기 완결 서버 표면이다. 선언 측 bridge-facts의 부분집합이라 새 매칭 규칙이 없고, 가져오는 쪽이 같은
  파서로 검증한다. 내용 `digest`(digest를 뺀 정규 JSON의 SHA-256, 서명 아님)와 `revision`·`exporter`·`privacy`를 싣는다.
  `continuation`은 v1에서 `"opaque"`만 받는다(게시자의 정방향·DB 분석은 싣지 않는다).
- **`isthmus surface export`**: 서버·스펙 문서 목록 또는 `--workspace`·`--member`에서 surface를 만든다. 위치(핸들러 소스 경로)·
  핸들러 이름·문서 project·route-call(BFF가 부르는 서비스)·테스트 소스·dynamic 원문·router group 이름은 싣지 않는다. 핸들러는
  불투명 토큰(`h1`…)으로 묶고, `--include-handler-usrs`면 usr만 더한다. 한계는 서버·계약 측 공백 접두사만 싣고 기본은
  `<접두사> detail withheld by the http surface publisher`(`--include-limitation-text`면 원문)다. 만든 artifact는 가져오는 쪽
  파서로 다시 검증한다.
- **surface member**(`{name, surface: {path, sha256}}`): trace context와 `isthmus-workspace` 매니페스트의 link `server`·
  `contract.member` 자리에 쓸 수 있다. CLI가 파일 sha256을 대조하고(다르면 2) digest·계약을 검증한다. trace는 surface가 선언한
  route에서 **`server-surface-opaque`** gap으로 멈추고(usr 공개 시 gap `symbol`과 도달 근거 없는 핸들러 hop), 그 member에
  `handler-without-symbol`·정방향 `analysis-missing`·`persistence-unscanned`를 더하지 않는다. surface member는 선택·`fileSymbols`·
  library가 가리킬 수 없다.
- **`diff --http`와 surface**: workspace 모드에서 surface member의 두 릴리스를 비교한다(두 시점 모두 surface이고 artifact 이름이
  같아야 한다). `--before`·`--after`에 surface artifact를 하나씩 주는 surface 모드도 받는다 — project 일치는 `--clients`끼리만
  보고 출력에 `surface: {name, before, after}`(revision·sha256)를 싣는다. 두 시점의 입력 종류가 섞이면 2다(이전 문구 "two
  workspace manifests or two document lists"는 "two workspace manifests, two http surfaces or two document lists"로 바뀌었다).
- **workspace `libraries`**([TRACE](docs/TRACE.md#library-공유-sdk-저장소)): 공유 SDK 저장소(provider, route-call을 담은 client
  member)와 그 SDK를 쓰는 앱(consumer)의 선언이다. trace는 SDK 호출의 역방향 영향에서 consumer의 역방향 분석으로 이어 가
  호출 hop에 `consumers`(`entries`·`affected`·`notInConsumerGraph`·`notPublic`)를 싣는다. id는 `ids: "shared"`(같은 문자열,
  선택 `publicSymbols`) 또는 `"symbol-map"`(대응표)으로만 맞추고, 생략하면 입력 오류다. consumer 분석이 root로 받지 않은 id는
  **`library-continuation-unrooted`**, provider가 아는 SDK id가 하나도 consumer 그래프에 없으면 **`library-ids-unmatched`**다.
  root-not-found는 생산자가 밝힌 "노드 없음"이라 개수만 싣는다. v1은 한 단계만 잇는다(provider이면서 consumer인 member는 입력
  오류). library consumer는 bridge-facts 문서 없이 분석만 가질 수 있다.
- **출력 호환**: surface member·library가 없는 입력의 trace·`diff --http` 출력은 바이트 단위로 같다. MCP `trace`는 같은 context를
  읽는다(새 도구 없음).
- **합성 fixture**: `fixtures/http-surface/`(서버 조직 문서 두 릴리스, 내보낸 surface, 클라이언트 조직 trace context·diff
  매니페스트), `fixtures/trace-library/`(surface로 가져온 API, SDK provider, `shared`·`symbol-map` consumer 앱 둘).

### Added — platform `python`과 `registration-order` 디스패치 (Phase 6 소비자)

- **platform `python`**([GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#platform-python-v1-확장)): pythograph 문서를 받는다. 이전
  버전은 `Unsupported bridge platform.`(2)으로 거부했다. target은 `null`·`persistence`·`http`이고 그 밖은 입력 오류다.
  http에서는 `route-decl`만 받는다 — Python 클라이언트(requests·httpx)의 `route-call`은 생산자 구현과 url-compose 벡터가
  생길 때 더한다. persistence에서는 기존 규칙대로 호출 측(`relation-use`)이다. `language-traversal` platform에도 더해
  trace context가 `platform: "python"` forward·reverse 분석을 받는다(capture 설정 포함). `compatibility.json`에는 발행본이
  없어 행을 더하지 않았다.
- **`dispatch: "registration-order"`와 `order: {group, index}`**([디스패치 모델](docs/GRAPH-EXCHANGE.md#디스패치-모델)):
  초안이라 거부하던 값을 확정·구현한다. 같은 문서·같은 group 안에서 먼저 등록한 decl이 호출을 받는다. method를 먼저
  거르는 규칙과 error 전제는 그대로라 순서는 match 대상만 고르고 새 error를 만들지 않는다. group·문서·dispatch가 다른
  후보는 근거가 더 강한(반드시 닿는) 단위만 남긴 뒤 둘 이상이면 `ambiguous-route-call`이다. 앞 index의 정규식 등 증명
  불가 후보와 narrowed 후보는 함께 match 대상에 넣고, suffix 후보에는 순서를 쓰지 않는다.
- **엄격한 검증(입력 오류 2)**: `order`는 registration-order 문서의 `route-decl`에만, `{group, index}` 두 키만 받는다.
  group은 제어 문자·앞뒤 공백 없는 256자 이하 문자열, index는 0 이상의 안전 정수다. 같은 (group, index)는 같은 소스
  위치(한 등록)여야 하고, 같은 group은 같은 유효 service여야 하며, catch-all 접두사 decl은 원본의 `order`를 물려받아야 한다.
- **가림 진단**: `route-decl-shadowed`(warning — 앞선 등록이 뒤 decl의 모든 경로와 method를 받아 어떤 라우터에서도 호출을
  받지 못함, 이 decl은 `route-decl-without-call`·`route-decl-conflict` 대신 이것으로만 보고하고 어느 호출의 match 대상도 되지 않음)와 `route-decl-path-shadowed`(warning — 경로만
  덮음: Django 같은 경로 우선 프레임워크에서는 405, method 우선 라우터에서는 다른 method로 닿음). 판정은 건전하게만
  한다(정규식·닫힌 제약의 리터럴·narrowed·대소문자 무시·base 앵커·미상 끝 슬래시는 덮는다고 보지 않음). 한 조인의 판정은
  5,000,000번까지이며 넘으면 입력 오류다. SARIF 규칙 목록에 두 코드가 더해졌다(http 입력이 있을 때만).
- **`diff --http`**([HTTP-DIFF](docs/HTTP-DIFF.md#등록-순서-registration-order)): `order` 값은 비교하지 않고, 순서 변화는
  교차 평가의 결합 변화(`rebound-route-calls` 등)와 새 surface finding `route-shadowing-changed`(warning)로 본다. 두 시점의
  문서별 `dispatch`가 다르면 인벤토리 불일치로 입력 오류다.
- **적합성 벡터**: 새 suite `conformance/http-dispatch.json` 45케이스(`dispatch.validate` — 생산자도 적용,
  `dispatch.match`·`dispatch.shadow` — 소비자). 기존 세 파일과 그 sha256은 그대로라 생산자가 **다시 벤더링할 필요는 없다**.
  registration-order를 내는 pythograph는 새 suite를 `conformance.lock`에 더해 `dispatch.validate`를 실행하길 권한다.
- **e2e 확인**: pythograph `origin/main`(`bc87783`)의 `fixtures/django/drf-shop`(기본 registration-order)과
  `fixtures/flask/blog-app`(specificity) 문서를 합성 Kotlin 클라이언트 문서와 check에 넣어 입력 오류가 없고, Django 쪽은
  fixture의 dynamic 패턴·스코프 없는 `route-coverage:` 때문에 error 없이 `-unverified`만, Flask 쪽은 기대한 error 4건
  (미선언 경로·int 제약 위반·method 불일치·static 스코프 밖 POST)만 나오며, 의도한 가림 패턴(`items/<str:key>/` 뒤의
  `items/featured/`)이 `route-decl-path-shadowed`로 보고됨을 확인했다.

### Fixed — retrofit.dart base 결합 계약

- [HTTP-WRAPPERS](docs/HTTP-WRAPPERS.md#base-결합) base 결합표와 [GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#base-접두사와-클라이언트-결합)가
  retrofit.dart를 "RFC 3986 상대 해석"으로 적던 것을 고친다. retrofit_generator 10.2.11 소스와 실제 dio 5.11.1 요청을 기록한
  모의 서버 오라클(dartograph)로 확인한 결과 두 단계다: ① 생성 코드 `_combineBaseUrls`가 `@RestApi(baseUrl)`을 dio base에
  RFC 3986으로 해석하고 ② 메서드 경로(`@Path` 치환 후)는 그 결과에 dio 단순 문자열 연결로 붙는다. 그래서
  `@RestApi(baseUrl: '…/rv1')` + `@GET('/users/{id}')`는 `/users/{}`가 아니라 `/rv1/users/{}`(root)다.
- dio 단순 연결의 정의(`baseUrl + path`, `:/`가 하나면 `//`→`/`, 점 세그먼트 제거, 슬래시 삽입 없음)와, 경로 없는 base
  리터럴 뒤 상대 경로가 host에 붙는 경우(`https://h` + `users`)를 dynamic + `ambiguous-base-join:`으로 두는 규칙을 명시한다.
- url-compose 벡터에는 retrofit.dart 전용 케이스가 없고 기존 `rfc3986`·`dio-concat` 케이스는 새 서술과 모순되지 않아
  벡터와 `SHA256SUMS`는 바뀌지 않는다(생산자 재벤더링 불필요).

### Added — http limitation 스코프 (Phase 4)

- **http 문서의 `limitationScopes`**([GRAPH-EXCHANGE](docs/GRAPH-EXCHANGE.md#http-limitation-스코프)): 초안이던 경로 스코프를
  계약으로 확정하고 구현한다. 항목은 `{limitationIndex, templates?, templatePrefixes?, templateSuffixes?, methods?}`이고
  경로 필드 하나 이상이 필요하다. 정규 템플릿·제어 문자·상한(스코프 1,000개, 원소 10,000개)·모르는 키·http 문서의
  `channels`·다른 target 문서의 경로 필드를 엄격히 검증해 입력 오류(2)로 거부한다. 이전 개발 빌드는 http 문서의
  `limitationScopes`를 거부했다.
- **판정 효과**: 서버·계약 측 공백 한계는 스코프와 겹칠 수 있는 **호출**에만, 호출 측 공백 한계는 스코프와 겹칠 수
  있는 **선언**에만 적용된다. `check`의 error 전제 (c)와 `route-call-without-contract`, `route-decl-without-call`·
  `route-contract-without-call`의 `-unverified`, `diff --http`의 `after-declaration-gap`이 호출·선언 단위로 판정된다.
  스코프 없는 한계는 이전처럼 문서 전체를 막는다(하위 호환). 비교는 보수적 교집합이다(ASCII 대소문자·끝 슬래시 하나·
  빈 파라미터·`{**}` 0세그먼트를 넓게 읽음, base 앵커는 알 수 없는 앞부분, HEAD→GET·OPTIONS·동적 동사). 한 조인의
  비교는 5,000,000칸까지이며 넘으면 입력 오류다.
- **출력**: 조인 한계(check·query·trace·`diff --http`)에 `routeScope`를 싣는다. 호출 측·모르는 접두사 한계는 귀속되지
  않은 호출 경로를 담을 수 있어 원소 수(`withheldElements`)만 싣는다. `diff --http`의 `declaration-coverage-gap`·
  `client-coverage-gap` 상세는 스코프 있는 한계로만 신고된 접두사에 ` (scoped)`를 붙인다.
- **`framework-provided-routes:` 스코프의 뜻**: "프레임워크가 선언 없는 추가 경로를 받을 수 있다" — 그 경로에 닿을 수 있는
  호출의 미결합 판정만 막는다. Spring Boot(`/error` 전체 method, 정적 리소스 GET·HEAD, webjars·actuator·Security)와
  Next.js 예시를 문서화했다.
- **적합성 벡터**: `conformance/http-template.json`에 Spring MVC PathPattern 변환 15케이스(`framework.spring.path-pattern`,
  Spring Framework v6.2.10 공식 소스로 확인 — 끝 `**`·`{*x}` 0세그먼트, 중간 `**` 거부, 6.x 끝 슬래시 strict 기본,
  빈 매핑 `""`와 `/`, 끝 `*`·부분 세그먼트의 빈 값 변형, 변형 16개 상한)를, 새 suite `conformance/http-limitation-scope.json`
  (스코프 적용·검증 27케이스)을 더했다. `SHA256SUMS`가 바뀌었으므로 벡터를 벤더링하는 생산자(kartograph·cartograph·
  tsograph)는 다시 벤더링하고 `conformance.lock`을 갱신해야 한다.
- 계약: Spring의 빈 값 매칭(끝 `*`, 부분 세그먼트 변수)은 소비자 매칭을 바꾸지 않고 생산자가 빈 값 변형 decl을 함께
  내는 규칙으로 정했다.

### Fixed — capture 순회 root 위생과 root-not-found 부분 성공

- **root 위생**: capture가 언어 순회(forward·reverse) root에 그 생산자 그래프의 노드가 될 수 없는 id를 넘기던 문제를
  고친다. persistence의 비sql 문서는 `relation-use`만 실을 수 있어, tsograph `schema`는 Prisma model·field와 TypedSQL 선언을
  사용 측 kind로 싣고 usr를 노드가 아닌 이름공간(`#model:`·`#typedsql:`)에 둔다. capture는 생산자가 README로 밝힌 이
  표식의 relation-use를 root에서 빼고(생산자 `tool.name`별 고정 표 — 추측하지 않는다), 파일 선택 2단계처럼 그 platform의
  심볼 목록(그래프 노드 전체)을 이미 받았으면 목록에 없는 사실 usr도 뺀다. 선택한 심볼·파일 심볼은 거르지 않는다. 뺀 id는
  manifest `rootFilters`에 싣고, 목록과 어긋난 id는 `roots-not-in-listing` 경고로도 알린다.
- **종료 코드 64의 부분 성공**: 순회 분석이 64로 끝났어도 stdout이 유효한 `language-traversal` 문서이고 root-not-found를
  계약대로 기록했으면(`truncationReasons`와 `symbol` 없는 root, 그 id가 넘긴 root) `acceptExitCodes` 없이 받는다. 못 찾은
  id는 그 단계의 `rootsNotFound`, manifest·결과 JSON의 `warnings`, stderr 경고에 남고, trace는 `analysisLimitations`와
  `analysis-missing`·`analysis-truncated` gap으로 드러낸다. 문서가 없거나 기록이 없으면 이전처럼 실패한다. 생산자 심볼
  목록 파서는 노드 id 전체(`ids`)를 함께 돌려준다([TRACE](docs/TRACE.md#root-위생과-root-not-found)).

### Added — http diff (개발 중, Phase 3 소비자)

- **`isthmus diff --http`**([HTTP-DIFF](docs/HTTP-DIFF.md)): 한 서버·스펙의 http route 표면을 두 시점에서 비교하고, base에서
  결합하던 클라이언트 호출이 head에서 결합하지 않게 되는 곳을 보고한다. 새 출력 형식 `isthmus-http-diff` v1(bridge
  `isthmus-diff` v1은 그대로). `--http`는 `diff` 바로 다음 인수여야 하며(경로 문자열이 모드를 바꾸지 못하게), `--http` 없는
  bridge diff와 MCP `diff` 도구는 바뀌지 않는다.
  - surface 모드: `--before`·`--after`의 선언 측 문서와 `--clients`로 한 번만 받은 호출을 교차 평가한다(같은 호출을 base·head
    선언 측에 따로 조인). workspace 모드: base·head `isthmus-workspace` 매니페스트 두 개 — link마다 base의 server·contract
    문서와 head의 client member 호출, head의 server·contract 문서와 같은 호출을 조인한다. 매니페스트 파싱과 link 조인(귀속·
    서비스 범위)은 trace와 같은 코드다(`parseWorkspaceManifest`, `joinWorkspaceLink`로 공유).
  - route 신원은 (scope, 측, pathAnchor, method, 정규 템플릿)이고 rename을 추론하지 않는다. 입력 구성 차이(project·선언 측
    인벤토리·link 정의)는 입력 오류(2)다.
  - finding 19종: surface(`route-added`·`route-removed`·`route-param-constraints-changed`·`route-trailing-slash-changed`·
    `route-catch-all-changed`·`route-case-sensitivity-changed`), impact(`removed-bound-route`·`changed-bound-route`와
    `-unverified` 변형, `rebound-route-calls`), incompleteness(`clients-unscanned`·`calls-unattributed`·`calls-dynamic`·
    `client-coverage-gap`·`declaration-coverage-gap`·`declarations-dynamic`·`link-service-ambiguous`·`http-member-unlinked`).
    error는 check의 전제를 옮긴 10가지 전제가 모두 증명될 때만이고, 빠진 전제는 호출마다 `reasons`로 싣는다. contract 측
    깨짐의 error는 link `contract.authoritative: true`에서만이다. 귀속되지 않은 호출은 개수만 싣는다.
  - `--fail-on <code|error|warning|incomplete>[,...]`와 `--strict`(= `--fail-on error`): 걸린 finding이 있으면 1, 모르는 토큰은 64.
  - base..head CI 절차와 GitHub Actions 예시(비밀값 없음), 합성 fixture `fixtures/http-diff/`(surface·분리된 두 저장소
    workspace), 코드마다의 음성 fixture·종료 코드·결정성 테스트, 문서 코드 표 대조 테스트, CLI 계약 스크립트 검사.
- bridge `diff`가 http 문서를 거부할 때 `isthmus diff --http`를 안내한다.

### Added — 파일 선택의 2단계 capture와 trace context `fileSymbols`

- **capture 2단계 수집**: 파일 선택이면 capture가 역방향 순회를 뒤로 미룬다. 1단계로 정방향·사전 계산 분석과 member
  `listings`(생산자 심볼 목록 — tsograph `graph`, kartograph `snapshot --include-paths`(v1·compact v2), cartograph `graph
  --level symbol --format json`)를 모으고, 선택한 파일에 놓인 심볼을 찾아 역방향 root에 더한 뒤 역방향을 실행한다. 그래서
  사실이 없는 헬퍼(핸들러가 부르는 함수 등)도 root가 되어 `file-selection-fact-fallback`·`analysis-missing` 없이 route에 닿는다.
  목록이 없는 platform은 1단계 순회가 파일에 위치시킨 심볼만 쓰고(부분), schemagraph·dartograph처럼 목록이 없으면 fallback을
  그대로 둔다. platform마다 출처(`listing`·`traversal`)·완전성·찾은 심볼·더한 root 수와 남은 한계를 manifest
  `fileSelection`에 싣는다. 파일 선택이 아니면 목록은 실행하지 않는다. context의 분석 순서는 설정 순서 그대로다.
- **trace context `fileSymbols`(선택, 추가 필드)**: `[{member?, path, platform, usrs}]` — 선택한 파일에 생산자 목록이 놓은
  심볼이다. tsograph는 순회 root에 위치를 싣지 않아 분석 위치만으로는 파일의 심볼을 알 수 없으므로, capture가 목록에서 찾은
  심볼을 여기 싣고 trace는 분석 위치와 같은 근거로 쓴다. 파일 선택에서만 받고 선택한 파일만 가리킬 수 있다(아니면 입력 오류).
  필드가 없는 context와 그 출력은 바이트 단위로 그대로다.
- capture 문서에 cartograph `impact --roots-from`(cartograph PR #150) 지원을 적었다. capture는 버전을 추측해 감지하지 않는다 —
  그 cartograph를 쓰면 분석 항목에 `roots: "roots-from"`을 준다.

### Added — trace capture와 MCP trace (Phase 3)

- **`scripts/capture-trace.mjs`(npm 패키지 포함)**: `isthmus-trace-capture` v1 설정 하나로 trace 입력 전체를 모은다 —
  (a) 생산자 사실 명령 또는 사전 계산 사실 문서(bridge-facts·member project 즉시 검증), (b) member마다 `isthmus check
  --pairs`(양쪽 측이 있는 도메인의 문서만, `pairs/<member>.json`), (c) 사실에서 뽑은 선택 무관 상위 집합 root(핸들러
  usr, route-call·relation-use를 감싼 usr와 선택한 심볼, sql VertexId)로 생산자 순회(`arguments`·`separator`·
  `roots-from` 전달, `maxRootsPerRun`·128KiB 인자 상한으로 나눠 실행, trace 파서로 검증), (d) 단일 project·workspace
  `trace-context.json`과 artifact(사전 계산 분석은 sha256·revision 증언을 `precomputed`에), 도구 `--version`·소스
  revision·member revision·단계별 argv·종료 코드·artifact sha256을 담은 `capture-manifest.json`, (e) 선택적
  `isthmus trace`. 자식은 셸 없이 인자 배열로 단계별 시간 제한 안에서 실행하고, 실패는 단계와 명령을 밝히며 stderr는
  `logs/`에만 남긴다. 모든 경로는 선언한 root 아래(`..`·심링크 탈출·제어 문자·`.env`·키 파일 이름 거부)이고 출력
  디렉터리는 없거나 비어 있어야 한다. 설정 검증·root 추출·context 조립은 `dist/report/trace-capture.js`에 있다.
- **trace 출력 상한**: `isthmus trace --max-chains <1..1000> --max-rows <1..10000>`이 chain과 모든 행 목록(목록마다)을
  자르고 `truncation: {maxChains, maxRows, truncated, omittedLists, omitted[{path, total, shown}]}`를 더한다. `summary`와
  종료 코드는 자르기 전 보고서 기준이고, 플래그가 없으면 출력은 그대로다.
- **MCP `trace` 도구**: `context`·`maxChains`(기본 10)·`maxRows`(기본 25)·`strict`·`compact`. 항상 출력 상한을 넘긴다.
  `check --pairs`는 MCP에 노출하지 않는다(API-IMPACT-PLAN 결정 표).

### Added

- **trace workspace(개발 중, Phase 3 소비자)**: 서버와 클라이언트가 다른 git 저장소에 있어도 `isthmus trace` 한
  번으로 route → 테이블·DB 의존자 → 호출부 → 클라이언트 영향 심볼을 잇는다. `isthmus-trace-context` v1에 서로
  배타적인 추가 필드 `members`·`links`를 더했다(v2 없음 — 옛 isthmus는 모르는 필드를 거부하고 단일 project
  context와 출력은 바이트 단위로 그대로다). member·link 모양은 GRAPH-EXCHANGE `isthmus-workspace` 초안을 재사용하고
  member에 `analyses`를 더한다. member `revision`은 필수이고 분석 revision은 member마다 비교하며(`stale-analysis`·
  `analysis-revision-unknown` 재사용), `catalog.graphSha`가 있으면 sql 분석 graphRevision과 비교한다. link `match`는
  `hosts`·`services`·`baseRefs[].ref`를 구현하고 `interfaces`·`baseRefs[].pathPrefix`는 거부한다. persistence·언어
  순회는 member 안에서만, http는 link 쌍에서만 잇고(체인 키 `[member, platform, id]`), 출력 끝점·hop·gap·분석 요약에
  `member`를 싣는다. `match.services`가 있으면 그 서비스의 선언만 잇고 다른 서비스로 확정된 호출은 귀속하지 않으며,
  좁히지 않은 link의 선언 측이 여러 서비스면 선언을 잇지 않는다. 새 gap `http-member-unlinked`·`link-service-ambiguous`. 조인에 `link` 선택 사항(trace 구성 전용)을 추가했다.
- **trace 사전 계산 분석**: 분석 참조의 `precomputed: {sha256, revision, generatedAt?}`로 다른 곳(예: 클라이언트
  macOS CI)에서 만든 artifact를 받는다. CLI가 파일 SHA-256을 대조하고(다르면 2), revision 없는 옛 형식은 증언
  revision으로 비교하되(`revisionSource: "attested"`) 보수적으로 `analysis-revision-unknown`을 남긴다. 문서 revision과
  증언이 다르면 입력 오류다.
- **trace files 선택**: `files: [path]`(workspace는 `[{member, path}]`)가 파일에 놓인 분석 심볼과 사실 위치
  fallback의 심볼로 역방향 체인을 만들고, 파일의 relation-use를 hop·DB 의존자로 싣는다. 파일 단위 과대 근사라
  항상 알림 `file-selection-coarse`를 남긴다. 분석 위치 없이 사실 위치로만 대신하면 gap
  `file-selection-fact-fallback`, 찾은 것이 없으면 `file-without-symbols`.
- **trace 알림(notice) 등급**: 과대 보고만 할 수 있고 영향을 숨기지 않는 코드(`TRACE_NOTICE_CODES`, 지금은
  `file-selection-coarse`)는 최상위 `notices`와 `summary.notices`에 싣고 `gaps`·`--strict` 실패에서 뺀다. 모든 trace
  출력에 `notices`·`summary.notices`가 추가된다. 형제 전파 opt-in은 계획이 정의하지 않아 보류했다.
- 분리된 두 저장소 합성 fixture(`fixtures/trace-workspace/`), TRACE.md gap 코드 전수(33종) 음성 fixture와 문서 대조
  테스트, 실제 CLI 프로세스로 고정한 `--strict` 종료 코드 의미, CLI 계약 스크립트의 workspace trace 검사.

- **`trace` 명령(개발 중, Phase 2 소비자)**: `isthmus trace <trace-context.json> [--strict] [--compact]`가
  `isthmus-trace-context` v1(단일 project의 http·persistence 문서, 역할별 생산자 순회, routes·relations·
  symbols 중 한 선택)을 읽어 `isthmus-trace` v1을 낸다. route 선택은 route-decl 핸들러 → 정방향 순회 →
  relation-use → persistence 조인 → relation-decl VertexId → schemagraph 의존자와, route → 귀속된 호출 →
  클라이언트 역방향 순회를 잇는다. relation·심볼 선택은 역방향 순회로 핸들러·route·클라이언트를 찾는다.
  조인·귀속은 check와 같은 코드(`check --pairs` 투영 포함)를 재사용하고, 한쪽 측만 있어도 조인하되 빠진
  측은 gap으로 밝힌다(조인에 `composition: "trace"` 선택 사항 추가, 기존 명령은 그대로). 결과는 항상
  `complete: false`이고 출력의 모든 id는 생산자 문자열이며, 귀속되지 않은 호출은 개수만 싣는다. gap 코드
  30종(`handler-without-symbol`·`relation-use-without-symbol`·`route-without-decl`·`analysis-missing`·
  `analysis-truncated`·`stale-analysis`·`non-http-entry`·`unattributed-calls-omitted` 등)과 `--strict`(gap이
  있으면 1). MCP에는 노출하지 않는다([TRACE](docs/TRACE.md)).
- **[`language-traversal` v1 계약](docs/LANGUAGE-TRAVERSAL.md)과 fail-closed 파서**: 정방향·역방향 순회,
  정점별 `via`·`depth`·root 인덱스 목록(64개 상한과 `rootsTruncated`), 결정적 순서. 다른 root에서 닿은
  root도 `reached`에 싣고 그 항목의 `roots`에는 자기 인덱스를 넣지 않는다(다중 root DB 순회에서 root
  테이블끼리의 FK 의존자가 사라지지 않게 하기 위해서다). root 항목의 depth는 기준값이고 via는 그 root를
  거쳐 돌아올 수 있는 목격이라 depth 관계를 검사하지 않으며, trace는 순환 목격을 `witness-partial`로 표시한다. trace는 새 형식을
  우선하고 `schemagraph-impact` v1과 preflight의 kartograph·cartograph·dartograph 어댑터를 대체 경로로 공유한다.
- **`language-traversal` v1 선택 필드 — 근거 등급과 잇지 못한 호출**: DI dispatch를 해석하는 생산자(tsograph)를 위해
  문서 `dispatch`(생산자 표식), `reached[].evidence`(`direct`·`bound`·`candidate`, 나열된 root마다 성립하는 하한),
  `reached[].unresolvedCalls`·`roots[].unresolvedCalls`(1~1,000,000, 0이면 생략)를 더한다. 파서는 열거값·정수
  범위와 root 항목의 `unresolvedCalls` 일치를 검사하고, via 사이 등급 관계는 via가 전체 그래프 목격이라 생산자
  보장으로 둔다. 없는 필드는 문서 단위로 읽는다 — `dispatch`나 필드를 실은 정점이 있으면 신고하는 문서(없는 등급은
  `direct`, 없는 수는 0), 아니면 sql은 `direct`, 언어 그래프는 `unassessed`, 잇지 못한 호출은 "알 수 없음"이다.
- **trace 근거 등급·완전성 gap**: 모든 도달 근거(relation-use·핸들러 `reachedFrom`, 클라이언트 `affected`, DB
  `dependents`)가 `evidence`를 싣고, 같은 정점의 근거가 여럿이면 더 강한 등급을 먼저 고른다. `summary.evidence`에
  등급별 수, `analyses[]`에 `dispatch`·`evidenceReported`·`unresolvedCallsReported`를 싣는다. 새 gap
  `candidate-dispatch`(가능성 구현 간선으로만 닿는 hop, hop은 유지), `reach-possibly-incomplete`(핸들러나 그
  도달 정점에 잇지 못한 호출 — 합계와 예시 id), `reach-completeness-unknown`(정방향 분석이 잇지 못한 호출을 신고하지
  않음). `bound`는 품질 표시일 뿐 gap이 아니다. 합성 fixture의 TS 순회는 `dispatch: "direct"`를 싣는다.

- **http 도메인 Phase 1(개발 중)**: `check`·`query`가 `target: "http"` 문서를 소비한다.
  platform `openapi`(`route-contract` 전용)와 kind `route-decl`·`route-call`·`route-contract`를
  받고, 역할은 kind로 정한다. `roles`로 사실 0건 http 문서도 "스캔했으나 없음"을 표현하며 이
  문서는 bridge·persistence 요건을 채우지 않는다. 정규 경로 템플릿 문법을 검증하고(다시 정규화하지
  않고 사유 코드로 거부), 세그먼트 trie 매처로 정확·`{}`·부분 세그먼트·`{**}`(catch-all 접두사
  decl)·구체성·닫힌 경로 제약·HEAD/OPTIONS·동적 동사·끝 슬래시/대소문자·경로 앵커 네 조합과
  suffix 후보(호출당 64개)를 판정한다. 매니페스트 없는 귀속 게이트(service 일치, 단일 서비스)를
  적용하고, 귀속되지 않은 호출은 `unjoined-unbound-route-calls` 개수로만 남긴다.
- http check 진단 16종(`route-call-without-decl`·`route-method-mismatch`·`route-call-without-contract`와
  `-unverified` 변형, 미호출·드리프트·모호·끝 슬래시·대소문자·충돌). error는 전제 (a)~(f)가 모두
  증명될 때만이고, 선언 측이 스펙뿐인 link는 decl 기반 진단을 내지 않는다. 이 버전은 매니페스트의
  `contract.authoritative`가 없어 `route-call-without-contract`가 항상 `-unverified`다.
- http 진단 신원의 5번째 원소 `scope`. 베이스라인·SARIF(`properties.scope`)·Code Quality에
  실리며, scope가 없는 기존 키·지문과 http가 없는 입력의 SARIF 규칙 목록은 바이트 단위로 같다.
- `check --pairs`의 http 매치(`{domain: "http", scope, key: {method, template}, quality, uses,
  decls, contracts}`)와 `query route:[<METHOD> ]<template>[ <scope>]` 주체(MCP `query`도 같은 경로).
- [`http-wrappers` v1 스키마와 공통 해석 규칙](docs/HTTP-WRAPPERS.md), 공유 적합성 벡터
  `conformance/http-template.json`·`conformance/url-compose.json`과 `SHA256SUMS`(패키지에 포함).
  `npm run verify`가 `scripts/verify-conformance.mjs`로 해시·형식을 대조하고 소비자 케이스는 제품
  매처로, 생산자 케이스는 참조 구현으로 실행한다.

- `check --pairs`(기본 `--format json` 전용)가 최상위 `matches`에 persistence 사용↔선언 쌍을
  싣는다. 키는 조인이 해석한 선언 관계(와 컬럼)이고, 끝점은 사실의 platform·location·symbol을
  그대로 복사한다. 플래그 없는 출력과 요약·이슈·베이스라인·`--strict` 판정은 바이트 단위로
  같다. `sarif`·`codequality`와 함께 쓰면 사용 오류(64), 끝점이 100,000개를 넘으면 부분 목록
  없이 종료 코드 2다. MCP `check` 도구에는 노출하지 않는다.
- `query relation:<name>`이 persistence 조인 규칙(한정 이름 정확 일치, 비한정 이름은 마지막
  세그먼트가 유일할 때만, 여럿이면 `ambiguous`)으로 관계 하나의 사용·선언·컬럼별 증거·진단을
  기존 query 외피(`level: "persistence"`)로 낸다. 미발견은 기존처럼 `notFound`와 64다.
  이름 자체가 `relation:`으로 시작하는 bridge 채널·메서드는 같은 이름의 관계가 없으면 이전처럼
  그 이름으로 찾는다. 관계와 겹치면 관계가 우선하므로 그 bridge 키는 qualifiedName
  (예: `flutter:relation%3Afoo`)으로 질의한다. `relation:`만 있는 이름은 사용 오류(64)다.
  MCP `query` 도구도 같은 경로라 `name`에 `relation:<name>`을 받는다.
- [persistence 수동 왕복 추적](docs/PERSISTENCE-TRACE.md) 문서: `--pairs`의 사용 `symbol.usr`를
  kartograph·cartograph impact에, 선언 VertexId를 `schemagraph impact`에 넘기는 절차와
  생산자별 usr 부착 현황. 이 연결은 아직 자동화하지 않았다.

### Verified

- RN 새 아키텍처 후속 하네스에서 Android 에뮬레이터 31개 검사와 강제 종료 후 31개,
  iOS 시뮬레이터 release 20개 검사와 종료 후 20개를 통과했다. Android는 실제 OS audio focus
  정지·복귀를, iOS는 원본 Sound 재생과 UIKit scene 시작 경로를 확인했다. 실기기 RN 확장과
  수신 전화·저메모리 종료는 이 결과에 포함하지 않는다.
- iPhone 실기기의 Flutter3.47.2/iOS27 release에서 Dart product 모드, Method/Basic 성공 2건,
  오류·미등록·timeout·pending과 Swift marker를 확인했다. 테스트 앱 제거까지 검증했다.
- 전용 Android 에뮬레이터의 RN0.81.4/Hermes 새 아키텍처 release에서 Fabric layout,
  Codegen TurboModule 왕복·오류, 공개 Sound 원본의 실제 무음 미디어 재생·구독 해제·
  background/foreground 뒤 호출과 이벤트 등 26개 검사를 통과했다. Android 실기기 legacy
  기록과 구분하며 iOS RN·모든 lifecycle·가청 출력의 검증을 주장하지 않는다.

### Changed

- `graph`·`diff`·`impact`·`retentions`·preflight context는 http 문서(target `http` 또는 platform
  `openapi`)를 빈 정상 결과로 읽지 않고 원인 문구와 종료 코드 2로 거부한다.
- 아직 구현하지 않은 http 초안 값(`dispatch: "registration-order"`, `order`, http 문서의
  `limitationScopes`, `isthmus-workspace` 매니페스트)과 다른 target 문서의 route 필드는 입력
  오류로 거부한다(`channelPrefix`는 기존 계약 필드라 예외로 버린다).

- persistence 도메인의 호출 측 생산자에 dartograph `schema`(`platform: "dart"`)를 추가했다.
  조인 로직은 이미 비sql `target: "persistence"` 문서를 받으므로 코드 변경은 없고, dart
  persistence 문서가 bridge 호출 측 요건을 채우지 않는다는 불변식과 persistence 단독·혼합
  입력 조인을 테스트로 고정했다. GRAPH-EXCHANGE 생산자 표·kind 표와 README 의존 관계도를
  다섯 개 코드 생산자(Go·Rust·Kotlin·Swift·Dart)에 맞췄다.

- RN iOS용 release/Codegen 하네스와 명시적 fmt consteval 우회 옵션을 추가했다.
  성공·실패 로그와 원본/수정 의존성 근거를 보존하고 소유한 시뮬레이터만 정리한다.
- 현재 저장소의 호환 producer pin을 kartograph 0.14.0으로 갱신했다. npm 0.9.0의
  원본 아카이브와 발행 당시 kartograph 0.13.0 manifest는 유지한다.
- iOS 하네스에 `--physical --release`와 선택적 `--team`, RN 하네스에 `--new-architecture`·
  `--new-emulator`를 추가했다. RN은 설치 전에 입력과 APK를 보존하고 소유한 앱·AVD 정리 실패를 전달한다.
- bridge 역할 판정을 platform 대신 한 가지 명시 규칙으로 통일했다: `target`이
  flutter·react-native·capacitor이거나, `target: null`이고 platform이 dart·js·swift·kotlin인
  문서만 bridge 문서다. 조인 구성, diff 스냅샷, retentions 수신 측, 수신 공백 완화,
  preflight context, impact runtime 후보가 같은 판정을 쓴다. bridge 전용·persistence 전용·
  혼합·사실 0건 bridge 문서 입력의 대표 명령 출력과 종료 코드는 바이트 단위로 고정했고
  (`UPDATE_DOMAIN_COMPOSITION=1`로 다시 캡처), 의도해서 달라진 동작은 아래 Fixed에 적었다.

### Fixed

- `retentions --for kartograph|cartograph`가 같은 플랫폼의 persistence 문서만 있는 입력을
  수신 측 근거로 세어 빈 목록과 종료 코드 0을 내던 결함을 고쳤다. 이제 종료 코드 2와 원인 문구다.
- `diff`가 persistence 문서나 sql 문서를 받으면 일반 스냅샷 구성 문구 대신 persistence 비교를
  아직 지원하지 않는다는 원인 문구로 거부한다(종료 코드 2는 같다). preflight context도
  persistence 문서를 조인 실패 문구 대신 원인 문구로 거부한다.
- `impact`가 persistence 진단을 원문 채널 문자열로 걸러, 비한정 사용(`users`)이 닿는 한정
  선언(`public.users`)의 `column-use-without-decl`을 빠뜨리던 결함을 고쳤다. 조인과 같은
  해석 규칙으로 귀속하며, 선택한 persistence 사실의 진단은 경고도 `--strict` blocker다.
- `impact --runtime`이 같은 플랫폼의 persistence 문서만 있는 native 플랫폼(예: android run에서
  kotlin persistence 문서만 있을 때)을 분석한 것으로 세어, 정적 핸들러를 찾지 않았는데도
  주소의 `staticStatus`를 `unobserved`(정적 핸들러 없음)로 내던 결함을 고쳤다. 이제
  `unsupported`다. 두 값 모두 런타임 공백이라 `--strict` 종료 코드는 같다.
- 관계 사용이 0건인 kotlin·swift·dart persistence 문서(`target: null`)만 bridge 쪽에 남은
  persistence 입력은 target null이 bridge 문서로 세진다는 원인을 오류 문구에 밝힌다.

## [0.9.0] - 2026-09-20

호환 릴리스 세트: cartograph 0.20.0 · kartograph 0.13.0 · dartograph 0.15.0.

### Added

- RN 이벤트 추출이 named/namespace ESM과 직접 CommonJS RN namespace의 안정적인
  모듈 범위 let/var NativeEventEmitter 초기화를 지원한다. 공개 react-native-sound 두 버전의
  source-fact 검사는 TP 4 / FN 0 / FP 0이며, 이전 0.8.0의 caller FN 기록도 보존한다.
- v1/v2의 선택적 `sourceModifiedAt`을 검증하고 impact/diff 입력 근거에 보존한다.
  `generatedAt`은 추출 시각이며 source mtime이나 compiler freshness를 대신하지 않는다.

### Verified

- 원본 Sound.kt의 실제 컴파일 JVM ID → retention → dead 억제·JS caller explain과
  무관한 메서드 미도달 대조를 추가했다. Android SDK+명시적인 RN API 스텁을 사용하며
  RN 엔진 실행이나 Gradle build witness 검증으로 해석하지 않는다.
- Flutter 3.47.2의 실제 macOS 앱·소유한 Android 에뮬레이터에서 Method/Basic/Pigeon의
  성공·오류·미등록·timeout·pending을 대조했다. 실기기·iOS·release·모든 lifecycle은 범위 밖이다.

### Fixed

- README에서 연결하는 호환 버전 문서를 npm 패키지에 포함하고 package 계약에서 확인한다.
- 초기화 전·재할당·escape·이름 가림·중괄호 없는 조건부 선언과 const 블록 밖 구독을
  확정하지 않는다. 직접 초기화 범위 밖의 알려진 constructor는 미해석 한계로 남기고,
  예약어 이름의 객체 메서드 호출 뒤 ASI 선언을 조건문 본문으로 오인하지 않는다.
- macOS 하네스가 이미 12.0인 deployment target과 새 Flutter의 프로젝트 단위 CocoaPods
  설정을 처리한다. Android 하네스의 `--new-emulator`는 전용 AVD를 선택한다.

### Changed

- 호환 producer 세트를 kartograph 0.13.0으로 갱신했다. 0.11.0의
  일반 RN target 필터 회귀를 수정한 producer이며, 기존 npm 0.8.0 아카이브의 발행 시점
  manifest와 구분한다.
- 공개 RN 이벤트·Kotlin 수신 측 코퍼스와 전체 Flutter 15케이스의 cache miss/hit·보고서
  동등성 검증을 추가했다. 발행본과 개발 소스의 기대값·결과 파일을 분리하고 관찰 한계를 보존한다.

## [0.8.0] - 2026-09-20

호환 릴리스 세트: cartograph 0.20.0 · kartograph 0.11.0 · dartograph 0.15.0.

### Added

- `retentions --for kartograph`가 실제 Kotlin/JVM 식별자와 Dart/JS 호출 근거를 내보낸다.
  cartograph 대상도 실제 Clang USR이 있는 ObjC 선언을 포함하며, 식별자 누락은 부분 보존
  대신 실패한다. 이전에 ObjC 제외 계수와 함께 성공하던 name-only 입력도 이제 코드 2로
  실패한다. cartograph 0.20.0·kartograph 0.11.0이 대응 소비자다.
- 코어 RN 전역 이벤트를 `extract-js --events`의 `event-listen`과 네이티브
  `bridges --rn-events`의 `event-emit`으로 연결한다. 별도 v2 transport이며 check의
  미대응 진단은 warning, query/graph kind는 event다. Expo·preflight/runtime은 범위 밖이다.
- `scripts/measure-preflight-cache.mjs`가 격리한 빈 캐시와 재사용 수집의 시간·문서 동등성을
  검사한다. 사용자 캐시·SDK·빌드 캐시는 지우지 않는다.

### Fixed

- JS 이벤트의 동명 객체 속성을 import된 emitter로 오인하지 않는다. v1·v2 JS 위치의 열은
  공통 어휘 단계에서 UTF-8 바이트로 계산한다.

- v1·v2를 함께 내보낼 때에도 보존 문서 전체의 호출 근거 상한을 적용한다.

## [0.7.0] - 2026-09-19

### Added

- `retentions --for cartograph`가 v2 Basic·Event 경계의 Swift 핸들러를 보존한다.
  literal로 확정된 `message-handle`·`stream-handle`의 심볼을 `evidence.channel`과
  호출자만으로 싣고 `method`를 생략한다 — cartograph의 `Evidence.method`도 선택
  필드라 실제 발행 소비자로 디코드·적용을 확인했다. dynamic prefix 후보와 ObjC v2
  핸들러는 v1과 같은 규칙으로 제외하고 ObjC 수는 `omittedObjectiveCHandlers`에
  더한다.
- `query`·`graph`·`diff`가 bridge-facts v2 경계를 소비한다. `query`는 Basic을
  `message`, Event를 `stream` kind 주체로 찾고(같은 이름의 v1 채널과도 kind로 구분),
  `graph`는 literal로 확정된 v2 경계를 `message`·`stream` 간선으로 낸다. `diff`는
  literal v2 경계의 추가·삭제와 v2 진단의 introduced/resolved를 보고하며, v2 입력은
  두 시점 모두에 있어야 하고 transport 집합이 같아야 한다. dynamic prefix 후보는
  확정 매치가 아니므로 graph·diff의 경계가 아니다. `impact`는 v1 전용으로
  남는다.
- `check`가 bridge-facts v2 문서(BasicMessageChannel·EventChannel)를 직접 소비한다.
  literal `message-send`에 대응 `message-handle`이 없으면 `unhandled-message-send`
  error(수신 측 `unattributed-message-handles:` 공백이면 `-unverified` warning),
  대응 send 없는 handler는 `message-handler-without-send` warning이다. EventChannel은
  `unhandled-stream-listen`·`-unverified`·`stream-handler-without-listen`으로 대칭
  보고한다. dynamic `channelPrefix`는 후보로만 다뤄 미대응을 error로 만들지 않고
  `dynamic-*-address`·`unmatched-*-boundary` 소비자 한계로 남기며, literal 경계가
  덮는 prefix 후보도 진단에서 제외한다. `summary`는 v2 입력이 있을 때만
  `matchedMessages`·`matchedStreams`를 더하고, SARIF·Code Quality·baseline이 새
  코드를 그대로 싣는다. `query`·`graph`·`diff`·`retentions`·`impact`는 v1 전용으로
  남아 version 2를 명시적으로 거부한다.
- `isthmus init [capture.json] [--project <dir>] [--toolchain <toolchain.json>] [--force]`:
  `scripts/capture-preflight.mjs`가 실행할 capture 설정 scaffold를 JSON으로 쓴다.
  `--toolchain`을 주면 `isthmus-built-toolchain` JSON의 실제 producer 명령을 채우고,
  앱별로 다른 `prepare`는 자리표시자로 남긴다. 기존 파일은 `--force` 없이는 덮어쓰지 않는다.
- `isthmus doctor <capture.json>`: capture 설정을 수집기와 같은 정본 규칙
  (`src/exchange/capture-config.ts`)으로 검증하고 producer·prepare 첫 토큰이 `PATH`나
  지정 경로에 실제로 있는지 확인한다. 제품은 producer를 실행하거나 버전을 조회하지 않는다.
  출력은 `isthmus-doctor` v1 JSON이며 정상 0, 미완성 1, 입력·계약 오류 2, 사용 오류 64다.
  capture 검증 규칙을 제품으로 이동해 `scripts/capture-preflight.mjs`와 단일 정본을 공유한다.
- `compatibility.json`: 공개 호환 버전 세트의 기계 판독 정본이다. `scripts/verify-compatibility.mjs`가
  `package.json`의 isthmus 버전과 `docs/COMPATIBILITY.md`·`README`의 producer 버전 표기가
  정본과 일치하는지 `npm run verify`에서 검사해 손으로 적은 표의 drift를 실패로 드러낸다.
  정본은 npm 패키지에 포함된다.

- React Native 모듈·컴포넌트 경계 조인: `module-import`↔`module-export`와
  `component-require`↔`component-export`를 `(target, channel=이름)`으로 연결한다.
  export 없는 호출 측 이름은 `module-import-without-export`·
  `component-require-without-export` error, 짝 없는 수신 측 이름은
  `module-export-without-import`·`component-export-without-require` warning이다.
  수신 측의 동적 export 계수(`unjoined-dynamic-exports:`)는 미수출 진단을
  `-unverified` warning으로 낮춘다. query의 `module`·`component` 주체, graph의
  `module`·`component` 간선, diff의 added/removed 모듈·컴포넌트와 SARIF 규칙을
  함께 제공한다. diff는 두 스냅샷의 target 집합이 다르면 코드 삭제로 오인하지
  않고 입력 오류로 거부한다.
- `isthmus extract-js <file-or-dir> [more...] [--project <dir>]`: React Native
  호출 측 bridge-facts 생산자다. 무의존 JS/TS 토큰 스캔으로 `NativeModules.X`·
  `NativeModules['X']`·`TurboModuleRegistry.get*`·`requireNativeModule`/
  `requireOptionalNativeModule`·`requireNativeComponent`·`codegenNativeComponent`·
  `requireNativeViewManager`를 읽고, 같은 파일 상수·바인딩·상대 import·배럴
  재수출을 해석해 멤버 호출을 `method-invoke`로 귀속한다. 비리터럴 이름은
  `dynamic: true`에 원문 표현을 실어 보존하고, 스캔 집합을 벗어난 바인딩은
  `unattributed-js-*` limitations로 보고한다. 출력은 `bridge-facts` v1 문서라
  기존 check·query·graph·diff 파이프라인에 그대로 들어간다.
- bridge-facts v1 확장 `optional`: 부재를 허용하는 모듈 조회 API
  (`requireOptionalNativeModule`, `TurboModuleRegistry.get`·`getNullable`)로
  관찰한 `module-import`가 `optional: true`를 싣는다. 미수출 그룹의 호출자가
  전부 optional이면 `module-import-without-export` error 대신
  `module-import-without-export-optional` warning으로 내린다 — 부재 시
  크래시가 아니라 호출자에게 `null`이 반환되는 정상 경로다. 던지는 호출자가
  섞이면 error를 유지한다.
- bridge-facts v1 확장 `mechanism`: 이름 경계 사실 네 종류(`module-import`·
  `module-export`·`component-require`·`component-export`)가 `react-native`
  target 안에서 `"core" | "expo"` 해석 경로를 선택적으로 싣는다(생략=core).
  Expo `requireNativeModule` 계열은 TurboModuleRegistry 폴백이 있어
  `expo` import가 core·expo export 모두와 잇고, `requireNativeViewManager`는
  폴백이 없어 mechanism 일치만 잇는다. 같은 이름이 mechanism만 다르면
  미수출 error 대신 `module-import-mechanism-mismatch`·
  `component-require-mechanism-mismatch` warning으로 보고하고(Expo
  component-require×core export는 폴백 부재로 error 유지), 불일치 export는
  `incompatibleReceivers` 증거로 보존한다. extract-js는 Expo 전용 API 호출을
  `mechanism: "expo"`로 표시하고, Expo가 아닌 specifier의 동명 래퍼는
  생략한다. Expo DSL 수신 측 스캔은 cartograph·kartograph에 포함됐다.
- `check --format codequality`: GitLab Code Quality 아티팩트 출력이다. 억제되지
  않은 이슈 하나가 첫 증거 끝점의 발견 하나가 되고, `check_name`은
  `isthmus:<진단 코드>`, `severity`는 error→`major`·warning→`minor`,
  `fingerprint`는 SARIF와 같은 논리 이슈 해시다. 형식에 억제 개념이 없어
  베이스라인이 받아들인 이슈는 목록에서 제외한다.

## [0.6.0] - 2026-09-16

### Added

- Android 개발 지원: Kotlin snapshot 기반 preflight·Method/Basic 브리지·플랫폼별 runtime
  후보 대조와 Kotlin-only diff. Swift 없이 고정 소스에서 Android 도구를 구축할 수 있다.
- 실제 Android 앱 검증 하네스: 자체 Kotlin 핸들러와 공개 Pigeon API, 기대 실패·pending,
  같은 capture의 정적 연결과 반복 빌드/캐시를 검사하고 원본 근거를 보존한다.
- `scripts/build-preflight-toolchain.mjs`: 선택한 저장소의 고정 commit만 별도 디렉터리에서
  구축하고 실행 명령·SDK·hash·단계별 시간을 기록한다. 기존 출력 디렉터리를 보호하고
  npm tarball의 격리 설치까지 수행한다.
- `preflight --summary [--limit 1..100]`와 `--explain <selector>`: 전체 검토 상태와 항목 수를
  보존하는 작은 요약, 정확한 key/producer ID/qualifiedName의 전체 원인 경로를 제공한다.
  모호하거나 없는 조회는 근거 JSON과 코드 64를 반환한다. 배포 skill에 이 질의 흐름을 연결했다.
- 선택적 preflight `messages` 입력과 수집 설정: BasicMessageChannel v2의 literal 주소·
  증명된 Pigeon prefix를 MethodChannel과 분리해 정적 후보 및 runtime 근거에 연결한다.
  prefix의 suffix/instance 불확실성을 보존한다. 양쪽 producer의 개발 버전이 필요하다.
- 실제 macOS 앱에서 원본 공개 Pigeon 소스를 명시된 입력에 포함해 정적/native runtime을
  같은 revision으로 검증한다. 소비자 대형 입력과 Basic handler 10,000개 성능 검사를 CI에 추가했다.
- `preflight --expectations <checks.json> [runtime.json ...]`: 전이 분석과 실행 기록을 같은
  revision에서 대조한다. 다른 주소·누락 시나리오·오래된 기대/실행·미완료를 공백으로 보존하고,
  동적 호출에서 찾은 native 후보의 위치를 공유 목록으로 제공한다. 후보를 실제 실행 신원으로 바꾸지 않는다.
- 실제 macOS Flutter 앱의 compiler index→producer→전이 분석→runtime 결합을 검증하고,
  전이 소비자의 호출과 동적 호출을 각각의 시나리오·호출 위치로 기록한다.
- `preflight <context.json>`: producer 전이 영향과 브리지 근거를 연결하고 가장 가까운
  변경 심볼까지의 경로·검토 파일·공백을 출력한다. 실제 Dartograph/Cartograph의 합성
  source→compiler index→전이 분석 연결을 검증했다. 앱 전체 탐지율 검증과는 구분한다.
- 별도 `scripts/capture-preflight.mjs`: 명시된 소스·설정·producer 입력의 내용 해시,
  수집 전후 일치 확인, 캐시 복원, Git 변경/rename/미추적 소스 선택, 원래 producer 근거 저장.
  workflow 회귀 검사를 npm verify에 포함하고 실행 스크립트와 사용 문서를 패키지에 넣었다.
- runtime 기대의 `allowedOutcomes`: 정상적인 실패 시나리오를 명시적으로 검증하며
  기대 실패·비기대 실패 집계를 나눈다. 미완료·pending·stale·유실의 검증 조건은 유지한다.
- `impact --file|--symbol|--changes`: 수정 대상에서 관련 브리지 호출·핸들러·배선과
  검토 파일·진단을 찾는다. 미관찰·동적/미귀속 선택을 보존하며 `--strict`는 관련
  오류뿐 아니라 분석 공백도 실패시킨다. `--compact`는 JSON 정보 손실 없이 공백만 줄인다.
- 배포 isthmus skill에 변경 사전 점검과 개발 소스/발행본 기능 구분을 추가했다.
- `verify-runtime --expectations`: revision·시나리오·플랫폼·엔진 인스턴스별 통신
  관찰을 독립 기대 목록과 대조한다. 실패·미구현·타임아웃·실행 중단·기록 유실·
  오래된 실행·미관찰 기대를 구분한다.
- `impact --runtime <json> --revision <revision>`: 동적 호출의 실제 관찰 주소로
  정적 핸들러 후보와 검토 파일을 넓히고 원래 미해석 사실은 보존한다. 다른 OS/transport를
  추측해 연결하지 않으며 런타임 실패·오래된 기록·유실과 후보 공백도 strict에서 실패한다.
- 선택적 Flutter 패키지 `isthmus_runtime`: 명시 codec·동적 resolver로 outgoing
  MethodChannel/BasicMessageChannel을 관찰한다. 앱 응답·예외·null Future를 보존하고
  인자·반환값·원문 오류를 저장하지 않는다. 실제 macOS Swift/Pigeon 왕복과 실패 경로를 검증했다.
- impact/runtime 보고서에 증거 위치의 기준 `project`를 명시하고 배포 skill의
  snapshot 위치·로컬 파일 링크 구분과 중복 조회 지침을 보강했다.

### Fixed

- Dart 영향 root에 선언 위치가 없어도 실제 query 바인딩의 위치·기존 심볼 종류를 보존한다.
  바인딩·분석 위치 또는 브리지 USR이 충돌하면 조인을 거부한다.
- 같은 이름의 Dart 호출자는 producer가 반환한 실제 ID를 재조회해 파일 위치로 구별한다.
  같은 파일의 상충하는 후보는 임의로 연결하지 않는다.
- 같은 위치에 다른 동적 채널 표현식이 관찰되면 prefix 후보와 미해석 근거에 모두 보존한다.
- Basic handler의 범위·참조·실제 dispatch 후보 근거가 있으면 공통 등록 함수에서 서로
  독립적인 handler로 영향이 퍼지는 것을 막는다. 등록 선언 자체와 공유 등록 의존 변경은
  모든 관련 채널에 전파하며, 근거가 없거나 불완전하면 넓은 후보와 정밀도 공백을 보존한다.
- Flutter recorder는 timeout 관찰 후 실제 Future가 끝나면 실행 완료를 허용한다.
  timeout 결과와 늦은 응답·예외 전달은 유지하고, 아직 응답 대기 중인 호출과 finish 후
  동결된 미완료 기록은 통과로 바뀌지 않는다.

## [0.5.0] - 2026-09-13

### Added

- 공유 인수 파서를 도입해 모든 명령의 옵션이 입력 파일 앞뒤 어디에 와도 동작한다
  (`isthmus graph --format dot a.json b.json`). `--` 구분자 뒤는 모두 위치 인수로
  읽어 `-`로 시작하는 경로·이름도 전달할 수 있다. `-h`/`--help`는 임의 위치에서
  도움말을 내고, `help <command>`가 명령별 사용법을 출력한다.
- 조인 보류(mixed-targets, 종료 코드 2) 메시지가 몇 개의 문서에서 관찰한 fact 몇
  개가 조인되지 못했는지 숫자로 함께 알린다. diff의 비교 보류 메시지도 양쪽
  스냅샷의 관찰량을 함께 알린다.
- query `notFound`·`ambiguous`가 원인 한 줄을 stderr에 출력한다(후보 수 포함).
  종료 코드 64와 stdout JSON 문서는 불변이다.

### Changed

- query `qualifiedName`이 채널·메서드 이름의 `:`까지 퍼센트 이스케이프한다
  (`%`·`#`와 함께). 첫 `:`와 `#` 기준으로 나눈 뒤 디코딩하면 이름이 항상
  되돌아온다. 값이 달라지는 것은 `:`를 이름에 포함하는 채널·메서드뿐이다.
- 공유 CLI 인프라(`readBridgeDocuments`, 입력 오류 분류, 결과 형태)를
  `src/cli/command-support.ts`로 분리했다. SARIF 지문 해싱도 cli 계층으로 옮겨
  `createSarifLog`이 지문 함수를 주입받는다 — report 계층이 더는 Node 내장
  모듈에 의존하지 않는다. `createBridgeDiff`의 반환 형태를 `BridgeDiffDocument`
  인터페이스로 명시했다. 출력은 모두 이전과 같다(위 qualifiedName 항목 제외).

## [0.4.1] - 2026-09-10

### Fixed

- mixed-targets 한계 탐지 시 단어 경계 토큰(`(?<![\w-])mixed-targets(?![\w-])/i`)을 적용해, "non-mixed-targets workspaces" 등 다른 의미의 산문이 포함된 경우 조인을 잘못 보류(exit 2)하던 문제를 수정했다.
- 유효하지 않은 짝 없는 서러게이트(lone surrogate, `\ud800` 등)가 경로·문자열에 포함될 경우 SARIF 리포터에서 `URIError`로 인해 "Internal isthmus error"(exit 2)가 발생하던 문제를 해결하기 위해, 입력 파싱 단계에서 `toWellFormed()` 검사로 사전 거부하도록 했다.
- `retentions` 생성 시 핸들러별 호출자 다중 실림으로 인한 메모리 폭증을 방지하기 위해 문서 전체 호출자 총 예산(`MAX_RETENTION_CALLER_ENTRIES` 1,000,000)을 도입하고 상한 밖 호출자를 사전에 slice하도록 했다.
- `--baseline ''`처럼 빈 문자열 인자가 전달될 때 종료 코드 2가 아닌 사용법 오류(exit 64)로 거부하도록 옵션 검증을 수정했다.
- 베이스라인 원자 쓰기(`writeTextAtomically`)에 모드 `0o600`을 적용하고 fsync 부재 및 심링크 동작 주석을 보강했다.
- 교환 문서 검증 오류 메시지의 고정 문구 "isthmus 0.1 only accepts..."를 현재 버전에 맞게 "this isthmus version only accepts..."로 갱신했다.

## [0.4.0] - 2026-09-10

### Changed

- bridge-facts v1 완화(호환): `sourceLanguage: objective-c` 사실이 `usr` 없는
  `qualifiedName`-only symbol을 가질 수 있다. 인덱스가 없는 환경의 ObjC 핸들러도
  구문 이름 신원을 유지하며, `usr`이 있는 경우 여전히 실제 Clang `c:` 접두만
  허용한다. Swift의 `missing-handler-usrs`와 대칭이고 소비자(isthmus) 선행 배포다.

### Added

- `retentions` 근거의 다중 호출자 확장(external-retentions v0 additive): 메서드를
  여러 위치에서 호출하면 `evidence.callers`에 전체 호출 위치(대표 포함)를 결정적
  순서로 실고, 근거당 100개 상한을 넘으면 `callersOmitted`로 계수를 밝힌다. 대표
  `caller`는 옛 소비자 호환을 위해 유지되고 호출이 하나인 근거의 출력은 기존과
  바이트가 같다. 소비 도구(cartograph)는 알 수 없는 필드를 무시하므로 생산자
  선행 배포가 안전하다(설치본 cartograph 0.10.1로 왕복 검증).
- `check` 문서 `summary`에 관찰량 추가(호환 변경): `observedFacts`(입력 문서 전체의
  fact 총수)와 `observedLimitations`(보고된 분석 한계 수). 브리지가 없는 프로젝트와
  아무것도 관찰하지 못한 실행이 같은 보고서를 내지 않게 한다. 조인 보류 결과도
  관찰량은 보존한다.
- `check --format sarif`: 같은 조인 결과를 SARIF 2.1.0으로 내는 additive 출력(기본값
  `json`은 그대로). 이슈 코드가 규칙 id, 첫 증거 끝점이 주 위치, 나머지 끝점이 관련
  위치가 되고 베이스라인 억제 이슈는 `external` suppression으로 전달된다. 논리 이슈
  식별자의 `partialFingerprints` 해시로 소스 줄 이동에도 중복 판정이 안정적으로
  유지된다. `--strict`·`--baseline`·`--update-baseline`과 조합 가능하다. GitHub code
  scanning 업로드용.

## [0.3.0] - 2026-09-09

### Added

- `check --baseline <file>`·`--update-baseline <file>` (PRD v0.1의 베이스라인 목표).
  인정된 이슈를 isthmus 소유 `isthmus-baseline` 버전 1 문서에 기록하고 다음 실행에서
  논리 이슈 식별자(code·target·channel·method)가 같은 이슈만 `suppressed`로 억제한다.
  사실·증거·심각도는 보존되고 요약 계수와 `--strict`에서만 빠진다. `--update-baseline`은
  파일을 전체 다시 써서 해결된 항목을 자동 정리하고, 맞지 않는 항목은
  `staleBaselineEntries`로 센다. 잘못된 베이스라인 파일은 종료 코드 2로 실패한다.
  설계 근거는 ESLint bulk suppressions·detekt baseline·Trivy `.trivyignore` 조사
  (docs/RESEARCH.md)

### Changed

- diff의 introduced/resolved 이슈 내부 비교 키를 베이스라인과 공유하는 평탄한 논리 키
  (code·target·channel·method)로 단일화. 내용과 결정성은 그대로지만 code가 서로의
  접두사인 경계에서 배열 순서는 이전 버전 출력과 한 번 달라질 수 있다
- 저장소와 npm의 대표 README를 영어로 전환하고, 퇴고한 한글본을 `README.ko.md`로
  분리해 상호 링크했다. npm 패키지에도 두 문서를 모두 싣는다

## [0.2.0] - 2026-09-08

### Added

- bridge-facts v1의 선택적 `limitationScopes`를 검증하고 특정 한계 전체의 채널 상한으로
  사용한다. 범위 불명 공백은 기존 target 전체 완화를 유지하고, 잘못된 범위는 입력 오류다.
  범위는 query/check/graph/diff에 보존되며 범위만 바뀌어도 diff에 나타난다.
- `.m`/`.mm` 구현의 `sourceLanguage: objective-c`를 조인 증거로 보존한다. Swift 그래프
  보존 대상에서 제외한 매치는 `omittedObjectiveCHandlers`로 세고, 표식 없는 Swift 핸들러의
  symbol 누락은 계속 실패한다. 실제 Clang `c:` USR은 증거에 보존하되 Swift 그래프
  포함 여부와 구분한다. 생산자보다 이 소비자 확장을 먼저 배포해야 한다.

### Fixed

- 생산자 tool 이름을 isthmus로 적어 자체 `unjoined-*` 계수를 사칭하는 경로를 막는다.
  소비자 내부에서만 붙인 `origin: consumer`로 직접 계수를 구분한다.
- flutter_local_notifications의 보존된 20건 중 분류 합계가 19건이라는 근거 한계를 정정한다.

## [0.1.7] - 2026-09-08

### Changed

- check·query·graph·diff 출력의 `limitations` 항목에 `target` 필드 추가. 생산 문서의 한계는
  그 문서의 target으로 귀속되고, isthmus가 직접 세는 조인 제외 사실은 플랫폼·target별로
  따로 센다. 텍스트 그래프(DOT·Mermaid)의 한계 주석도 `platform/target/tool` 형태가 된다

### Fixed

- 다른 target의 수신 문서가 신고한 분석 공백이 현재 target의 "핸들러 없는 호출"·
  "등록 없는 채널 생성"까지 경고로 낮추던 문제. 사실은 target별로만 조인되므로 완화
  단위를 진단의 target으로 좁혔다. 사실이 없는(`target: null`) 수신 문서의 공백은
  귀속 근거가 없어 종전대로 모든 target에 적용한다
- `unjoined-*` 접두사를 차용한 생산자 문자열을 공백 완화 근거로 인정하지 않는다.
  이 접두사들은 isthmus가 직접 세는 값이므로 `tool`이 `isthmus`인 항목만 유효하다
- mixed-targets 문서의 한계는 target 귀속 없이 보고한다. 선언한 target은 대표값이라
  신뢰할 수 없지만, 조인에서 제외한 사실 계수는 귀속만 잃고 관찰은 보존한다

## [0.1.6] - 2026-09-06

### Changed

- 수신 측이 분석 공백을 신고하면 "핸들러 없는 호출"·"등록 없는 채널 생성"을 error가 아니라
  `unhandled-invocation-unverified`·`unregistered-channel-creation-unverified` 경고로 보고.
  Flutter 핸들러가 Objective-C로 쓰인 플러그인에서 `check --strict`가 거짓 실패하지 않는다.
  사실과 증거, 한계는 그대로 보고하며 공백의 종류에 따라 채널·메서드 진단을 따로 판단한다

### Fixed

- 발행 사고 정정: npm에 올라간 0.1.5 tarball에는 위 변경이 이미 들어가 있었다. 저장소의
  0.1.5 태그 시점 코드와 달랐으므로 0.1.6이 두 상태를 다시 일치시킨다

## [0.1.5] - 2026-09-06

### Added

- 호출 측(dart·js)·수신 측(swift·kotlin) 플랫폼 문서가 모두 없는 조인 입력을 거부하는
  fail-closed 플랫폼 구성 검증. 한쪽 관찰이 경계 불일치 오류나 빈 보존 근거로 오독되지 않는다
- 조인하지 않은 사실을 isthmus가 직접 세어 `unjoined-dynamic-channels`·
  `unjoined-dynamic-methods`·`unjoined-unattributed-handlers` limitation으로 보고.
  생산자가 신고하지 않거나 신고한 개수가 실제와 달라도 관찰 공백이 보고서에서 사라지지 않는다

### Changed

- `retentions --for cartograph`가 수신 측 Swift 문서를 요구하고, 호출자가 있는데도
  `symbol`이 없어 근거를 만들 수 없는 매치 핸들러가 있으면 부분 보존 문서 대신 종료 코드 2로
  실패. 빈 보존 파일이 살아 있는 핸들러의 삭제 근거로 쓰이지 않는다
- 입력 실패 메시지를 원인(읽기·JSON·교환 계약 위반·project 불일치·크기 상한)과 입력 순서,
  해결 방향으로 구분. contract 위반은 입력 본문을 담지 않는 검증 이유를 함께 전달
- `diff --strict`을 임의의 인자 위치에서 인식하고 중복 `--strict`은 사용 오류로 거부
- `graph` 간선 상한·심볼 충돌 실패를 일반 입력 오류와 다른 메시지로 보고
- CI를 Ubuntu·macOS 매트릭스로 실행

## [0.1.4] - 2026-09-05

### Added

- `diff --before <files...> --after <files...> [--strict]`: 논리 연결·불일치·분석 한계의
  전후 비교와 새 오류에 한정한 CI 종료 코드

### Changed

- 실제 cartograph·dartograph `bridges` 출력을 isthmus와 cartograph 보존 근거까지 왕복 검증
- 왕복 검증에서 cartograph 0.5.3 미만의 stale 바이너리를 fail-closed로 거부
- 생산자 버전을 정확한 형식으로 검증하고 대상 심볼의 retention 근거와 실패 후 정리를 확인
- 격리된 Git 설정과 고정 `plus_plugins` 배터리 플러그인 소스로 USR·원본 위치·
  `--explain` 근거까지 생산·조인·보존 소비를 dogfood
- isthmus 계약을 완성한 dartograph 0.1.1 미만 생산자를 fail-closed로 거부

## [0.1.3] - 2026-09-04

### Changed

- 보류된 조인의 직접 report/query/graph 생성을 거부하고 retention dedup 키 공간 분리
- 생성 없는 채널 등록 경고와 null-channel handler limitation 계약 추가
- Phase 0 Dart·Swift scope/provenance/조건부 컴파일/금지 문자 경계 보강
- 해석하지 못한 Dart receiver와 Swift named-function handler를 limitation으로 보고

## [0.1.2] - 2026-09-04

### Changed

- 아직 조인하지 않는 RN module·component fact를 0.1에서 fail-closed로 거부
- 입력 문서·fact·텍스트 크기 상한과 Unicode 줄 구분자 검증 추가
- clean `dist` 빌드와 검증 subprocess 제한시간·출력 버퍼 적용
- 설치 예시, Phase 0 한계, agent skill의 실패 처리 안내 보강

## [0.1.1] - 2026-09-04

### Changed

- bridge-facts의 추가 필드 제거, 실제 달력 시각·안전한 정수·platform 역할 검증
- project 불일치와 `mixed-targets` 전체 조인을 fail-closed로 처리
- query의 cross-kind 모호성·qualifiedName 우선순위와 graph 간선 상한·심볼 병합 보강
- 임시 retention 파일과 배포 source map 계약 강화
- Dart·Swift Phase 0 추출기의 경로·구문·어휘 범위·오탐 경계 보강
- Phase 0 손 조인을 제품 파서와 동기화하고 표준 검증에 포함

## [0.1.0] - 2026-09-04

### Added

- bridge-facts 버전 1 계약과 Dart·Swift Phase 0 추출 코퍼스
- `channel: null`과 `mixed-targets`에서 조인을 보류하는 안전 규칙
- TypeScript exchange 파서, 논리 키 조인, 세 종류 `check` 진단
- 결정적 `isthmus-check` JSON과 입력 limitations·신선도 보고
- `check <files...> [--strict]` CLI와 종료 코드 `0/1/2/64` 검증
- `retentions <files...> --for cartograph`와 실제 `dead`·`--explain` 왕복 검증
- `query <channel|method> <files...>` 양방향 조회와 qualifiedName 모호성 해소·미발견 응답
- `graph <files...> [--format json|dot|mermaid]` 경계 그래프 출력
- 네이티브 핸들러 변경 전 경계 호출자 확인을 안내하는 배포용 isthmus skill
- 최소 Node 버전에서 전체 검증을 실행하는 SHA 고정 GitHub Actions CI
- 루트·명령별 `--help`와 package metadata 기반 `--version`
- 제품 코드 라인·함수·분기 90% 커버리지 게이트

### Changed

- locale과 입력 순서에 무관한 정렬, 중복 증거 제거, qualifiedName 구분자 이스케이프
- bridge-facts의 timezone 없는 시각과 이름 제어 문자를 거부하도록 입력 검증 강화
- cartograph 보존 문서의 생산 버전을 package metadata와 동기화
