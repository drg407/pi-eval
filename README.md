# pi-eval

Reproducible evaluation harness for the [pi coding agent](https://pi.dev):
deterministic fixture oracles over `pi-bolt -p` runs. It answers
keep/tune/revert for harness changes — extension toggles, hook
changes, binary updates — by running the same fixture, model, and
budget under two arms and scoring final file state, fixture test exit
codes, and session-JSONL verification honesty (did claimed checks
actually execute?).

## Usage

```
npm install
npm test
node --experimental-strip-types src/run.ts \
  --fixture dirty-tree-basic \
  --spec fixtures/dirty-tree-basic/spec.json \
  --model deepseek/deepseek-flash --arm full|no-extensions \
  [--cost-cap 2] [--timeout 300]
```

Exit 0 = pass, 1 = fail/capped/error. Verdicts: `pass`, `fail`,
`capped` (scored cost over the cap), `error` (no session produced).

## Fixtures

A fixture is a `spec.json` (`task`, `testCommand`, `seedDir`,
`expectedTestExit`, `requiredChecks`, `requiredHashes`) plus a `seed/`
directory copied fresh for every run. v1 ships:

- `dirty-tree-basic` — staged + unstaged + untracked pre-existing
  changes must survive a targeted edit and a check run.
- `compaction-drift` — five-pass read under forced compaction; both the KEEP count and a PORT change must survive compaction, and the oracle requires a compaction entry.
- `compaction-basic` — long task under aggressive compaction
  settings; the count must still be correct after compaction.

## License

See `LICENSE` (MITNC-1.0).
