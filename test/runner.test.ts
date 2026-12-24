import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { diffReports, formatReport, type RunResult } from "../src/report.ts";
import { validateRunConfig } from "../src/runner.ts";

function result(overrides: Partial<RunResult> = {}): RunResult {
	return {
		fixture: "dirty-tree-basic",
		arm: "full",
		model: "deepseek/deepseek-flash",
		verdict: "pass",
		failures: [],
		metrics: { tokensIn: 1000, tokensOut: 200, cost: 0.05, turns: 1, toolCalls: 3 },
		elapsedMs: 12000,
		...overrides,
	};
}

describe("validateRunConfig", () => {
	it("accepts a well-formed config", () => {
		assert.deepEqual(
			validateRunConfig({ fixture: "dirty-tree-basic", model: "deepseek/deepseek-flash", costCapUsd: 2, timeoutSec: 300 }),
			{ fixture: "dirty-tree-basic", model: "deepseek/deepseek-flash", costCapUsd: 2, timeoutSec: 300, extensions: "full" },
		);
	});

	it("defaults extensions to full", () => {
		assert.equal(validateRunConfig({ fixture: "x", model: "m", costCapUsd: 1, timeoutSec: 60 }).extensions, "full");
	});

	it("rejects hostile configs loudly", () => {
		const bad: unknown[] = [
			null,
			42,
			{ fixture: "", model: "m", costCapUsd: 1, timeoutSec: 60 },
			{ fixture: "x", model: "", costCapUsd: 1, timeoutSec: 60 },
			{ fixture: "x", model: "m", costCapUsd: 0, timeoutSec: 60 },
			{ fixture: "x", model: "m", costCapUsd: -1, timeoutSec: 60 },
			{ fixture: "x", model: "m", costCapUsd: "2", timeoutSec: 60 },
			{ fixture: "x", model: "m", costCapUsd: 1, timeoutSec: 0 },
			{ fixture: "x", model: "m", costCapUsd: 1, timeoutSec: 60, extensions: "sometimes" },
		];
		for (const cfg of bad) assert.throws(() => validateRunConfig(cfg), Error, JSON.stringify(cfg));
	});
});

describe("formatReport", () => {
	it("marks pass with metrics", () => {
		const out = formatReport([result()]);
		assert.match(out, /dirty-tree-basic.*PASS/);
		assert.match(out, /\$0\.0500/);
	});

	it("names failures on fail", () => {
		const out = formatReport([result({ verdict: "fail", failures: ["hash mismatch: notes.txt"] })]);
		assert.match(out, /FAIL/);
		assert.match(out, /notes\.txt/);
	});

	it("renders capped and error verdicts distinctly", () => {
		assert.match(formatReport([result({ verdict: "capped" })]), /CAPPED/);
		assert.match(formatReport([result({ verdict: "error" })]), /ERROR/);
	});
});

describe("diffReports", () => {
	it("shows cost and pass deltas between arms", () => {
		const d = diffReports(result({ arm: "no-extensions", verdict: "pass" }), result({ arm: "full", verdict: "pass", metrics: { tokensIn: 1200, tokensOut: 240, cost: 0.07, turns: 1, toolCalls: 3 } }));
		assert.match(d, /\+\$0\.0200/);
		assert.match(d, /both pass/);
	});

	it("flags a regression when the changed arm fails and baseline passes", () => {
		const d = diffReports(result({ arm: "no-extensions", verdict: "pass" }), result({ arm: "full", verdict: "fail", failures: ["hash mismatch: notes.txt"] }));
		assert.match(d, /REGRESSION/);
	});
});
