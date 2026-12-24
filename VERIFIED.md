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
