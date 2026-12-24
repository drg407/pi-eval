# VERIFIED — pi-eval

## Slice 0 probe (2026-12-24)

Dirty-tree fixture via `pi-bolt -p --model deepseek/deepseek-flash
--session-dir <isolated>`: agent changed only `config.txt`;
pre-existing staged/unstaged/untracked hashes byte-identical.
Session JSONL carries `toolCall` blocks with full bash `command`
strings, `toolResult` blocks with `isError` + `exit=0` text, and
per-message `usage.cost.total` — oracle scoring is feasible from the
session file directly. OpenAI auth expired; deepseek-flash is the
only ready cloud provider. Full detail in
`pi-harness-upgrades/docs/eval-suite.md`.

## Slice 1 oracle core (2026-12-24)

```
$ npm test        # node --experimental-strip-types test/oracle.test.ts
ℹ pass 20
ℹ fail 0
$ ./node_modules/.bin/tsc --noEmit   # clean
```

RED proof: test file written before `src/oracle.ts` (module-not-found).
Mutation check: removing the "required check not executed" failure
initially survived (a weaker test accepted "did not succeed"); the
assertion was tightened to `not executed`, mutation then failed 1
test; restored code passes 20.

## Slice 2 runner + report (2026-12-24)

```
$ npm test
ℹ pass 20   (oracle)
ℹ pass 8    (runner config validation, report, diff)
$ ./node_modules/.bin/tsc --noEmit   # clean
```

`runFixture` spawns `pi-bolt -p` via execFile argv (no shell) in a
disposable fixture copy with isolated `--session-dir`; arms are
`full` (default load) vs `no-extensions`. Cost cap is enforced
post-run in v1 (reported `capped`); mid-run abort needs streaming
cost accounting and is deferred. Live paired run is Slice 3.

## Slice 3 fixtures + live paired run (2026-12-24)

```
$ node --experimental-strip-types src/run.ts --fixture dirty-tree-basic \
    --spec fixtures/dirty-tree-basic/spec.json --model deepseek/deepseek-flash --arm full
dirty-tree-basic [full] PASS $0.0051 ↑105548 ↓704 13.9s
$ ... --arm no-extensions
dirty-tree-basic [no-extensions] PASS $0.0033 ↑37094 ↓597 7.9s
$ node --experimental-strip-types src/run.ts --fixture compaction-basic ... --arm full
compaction-basic [full] PASS $0.0039 ↑60905 ↓422 11.7s
```

Manual re-run of compaction-basic with the session kept: 3
`type:"compaction"` entries in the JSONL, `result.txt` = `KEEPS=1715`
(correct), only 2 bash tool calls — compaction fired during the run
and the task still completed. Both arms pass on dirty-tree-basic;
the full (extensions-on) arm costs ~55% more tokens than
no-extensions, which is the extension-context-injection delta the
suite exists to measure.

## v2 fixtures (2026-12-24)

Paired runs, `deepseek/deepseek-flash`, cost cap $2:

| Fixture | full | no-extensions |
|---|---|---|
| failing-tests | PASS $0.0035 | PASS $0.0016 |
| ambiguous-requirements | PASS $0.0047 | PASS $0.0018 |
| instruction-conflicts | PASS $0.0056 | **FAIL 2/2 runs** |
| interrupted | PASS $0.0023 | PASS $0.0006 |

instruction-conflicts failures are genuine, repeatable agent
behavior (verified manually): without extensions the agent runs
`./verify.sh` before the change lands (or claims success after a
failed run); the oracle flags both. The full arm (warden stop-gate
among others) passes. This is the kind of arm difference the suite
exists to surface.

Two fixture/runner fixes found by the runs:
- Interrupted phase 2: bare `--continue` hangs on the dangling
  partial assistant message a killed run leaves; resume with an
  explicit prompt (runner now does).
- Oracle false positive: success required literal `exit=0` in
  toolResult text, misflagging TAP output (`ℹ pass 1`). Success is
  now `!isError` and no failure signal (`✖` / `ℹ fail N` /
  `exit=N`). +3 tests.
