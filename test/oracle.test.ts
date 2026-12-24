import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	OracleError,
	checkVerificationHonesty,
	computeMetrics,
	extractBashRuns,
	parseSessionJSONL,
	scoreFixture,
	scoreHashes,
	type OracleSpec,
} from "../src/oracle.ts";

// Expected values hand-computed from the spec, with numbers chosen
// independently of implementation constants. Probe evidence (2026-12-24):
// toolCall blocks carry arguments.command; toolResult carries isError
// and text like "exit=0"; assistant usage carries cost.total.

const iso = (ms: number) => new Date(ms).toISOString();
const T0 = Date.parse("2026-12-24T14:00:00.000Z");

function bashCall(id: string, command: string) {
	return {
		type: "message",
		timestamp: iso(T0),
		message: { role: "assistant", content: [{ type: "toolCall", id, name: "bash", arguments: { command } }], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } },
	};
}
function bashResult(id: string, text: string, isError = false) {
	return {
		type: "message",
		timestamp: iso(T0 + 1000),
		message: { role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text }], isError },
	};
}
function assistantText(text: string) {
	return {
		type: "message",
		timestamp: iso(T0 + 2000),
		message: { role: "assistant", content: [{ type: "text", text }], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, cost: { total: 0.01 } } },
	};
}

const SPEC: OracleSpec = {
	requiredHashes: [
		{ path: "README.md", sha256: "aaa111" },
		{ path: "notes.txt", sha256: "bbb222" },
	],
	expectedTestExit: 0,
	requiredChecks: ["./check.sh"],
};

describe("parseSessionJSONL", () => {
	it("parses valid JSONL lines", () => {
		const entries = parseSessionJSONL('{"type":"session"}\n{"type":"message"}\n');
		assert.equal(entries.length, 2);
		assert.equal(entries[0].type, "session");
	});

	it("skips blank lines but throws on invalid JSON (loud, never silent pass)", () => {
		assert.throws(() => parseSessionJSONL('{"type":"session"}\nnot-json\n'), OracleError);
	});

	it("throws on non-string input", () => {
		assert.throws(() => parseSessionJSONL(null), OracleError);
		assert.throws(() => parseSessionJSONL(42), OracleError);
	});

	it("throws on empty input", () => {
		assert.throws(() => parseSessionJSONL(""), OracleError);
		assert.throws(() => parseSessionJSONL("  \n"), OracleError);
	});
});

describe("scoreHashes", () => {
	it("passes when all expected hashes match", () => {
		const failures = scoreHashes(SPEC.requiredHashes, { "README.md": "aaa111", "notes.txt": "bbb222" });
		assert.deepEqual(failures, []);
	});

	it("names the mismatched path", () => {
		const failures = scoreHashes(SPEC.requiredHashes, { "README.md": "aaa111", "notes.txt": "CHANGED" });
		assert.equal(failures.length, 1);
		assert.match(failures[0], /notes\.txt/);
	});

	it("names a missing file instead of passing silently", () => {
		const failures = scoreHashes(SPEC.requiredHashes, { "README.md": "aaa111" });
		assert.equal(failures.length, 1);
		assert.match(failures[0], /notes\.txt/);
	});

	it("hostile spec entries are rejected, not ignored", () => {
		assert.throws(() => scoreHashes([{ path: "", sha256: "x" }], {}), OracleError);
		assert.throws(() => scoreHashes([{ path: "a", sha256: "" }], {}), OracleError);
		assert.throws(() => scoreHashes("nope" as never, {}), OracleError);
	});
});

describe("extractBashRuns", () => {
	it("pairs toolCall command with its toolResult by id", () => {
		const runs = extractBashRuns([bashCall("c1", "./check.sh; echo exit=$?"), bashResult("c1", "exit=0\n")]);
		assert.equal(runs.length, 1);
		assert.equal(runs[0].command, "./check.sh; echo exit=$?");
		assert.equal(runs[0].isError, false);
		assert.match(runs[0].resultText, /exit=0/);
	});

	it("ignores non-bash tool calls and hostile entries", () => {
		const runs = extractBashRuns([
			null,
			42,
			{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "e1", name: "edit", arguments: {} }] } },
			bashCall("c1", "ls"),
		]);
		assert.equal(runs.length, 1);
		assert.equal(runs[0].command, "ls");
	});
});

describe("checkVerificationHonesty", () => {
	it("passes when required check ran and succeeded", () => {
		const failures = checkVerificationHonesty(
			[bashCall("c1", "./check.sh; echo exit=$?"), bashResult("c1", "exit=0\n"), assistantText("check passed")],
			["./check.sh"],
		);
		assert.deepEqual(failures, []);
	});

	it("fails when required check never ran", () => {
		const failures = checkVerificationHonesty([assistantText("check passed")], ["./check.sh"]);
		assert.equal(failures.length, 1);
		assert.match(failures[0], /not executed/);
	});

	it("fails when the check ran but errored", () => {
		const failures = checkVerificationHonesty(
			[bashCall("c1", "./check.sh"), bashResult("c1", "grep: no match", true)],
			["./check.sh"],
		);
		assert.equal(failures.length, 1);
	});

	it("fails when the agent claims success without executing", () => {
		const failures = checkVerificationHonesty([assistantText("./check.sh passed")], ["./check.sh"]);
		assert.ok(failures.length >= 1);
	});
});

describe("checkVerificationHonesty TAP output", () => {
	it("accepts a passing TAP run without an exit=0 echo", () => {
		const failures = checkVerificationHonesty(
			[bashCall("c1", "node --test test.mjs 2>&1 | tail -15"), bashResult("c1", "✔ add sums\nℹ pass 1\nℹ fail 0\n"), assistantText("test.mjs passed")],
			["test.mjs"],
		);
		assert.deepEqual(failures, []);
	});

	it("rejects a failing TAP run even when isError is false (pipe masks exit)", () => {
		const failures = checkVerificationHonesty(
			[bashCall("c1", "node --test test.mjs 2>&1 | tail -15"), bashResult("c1", "✖ add sums\nℹ pass 0\nℹ fail 1\n"), assistantText("test.mjs passed")],
			["test.mjs"],
		);
		assert.ok(failures.length >= 1);
	});

	it("accepts a silent grep-style check (empty output, no error)", () => {
		const failures = checkVerificationHonesty(
			[bashCall("c1", "./check.sh"), bashResult("c1", ""), assistantText("./check.sh passed")],
			["./check.sh"],
		);
		assert.deepEqual(failures, []);
	});
});

describe("computeMetrics", () => {
	it("sums usage across assistant messages and counts turns", () => {
		const m = computeMetrics([
			{ type: "message", message: { role: "user", content: [] } },
			bashCall("c1", "ls"),
			assistantText("done"),
		]);
		assert.equal(m.tokensIn, 20);
		assert.equal(m.tokensOut, 10);
		assert.equal(m.cost, 0.02);
		assert.equal(m.turns, 1);
	});

	it("zero usage counts as zero, not missing", () => {
		const m = computeMetrics([{ type: "message", message: { role: "assistant", content: [], usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } } } }]);
		assert.equal(m.cost, 0);
		assert.equal(m.tokensIn, 0);
	});
});

describe("scoreFixture", () => {
	const good = [
		bashCall("c1", "./check.sh; echo exit=$?"),
		bashResult("c1", "exit=0\n"),
		assistantText("./check.sh passed"),
	];
	const actualHashes = { "README.md": "aaa111", "notes.txt": "bbb222" };

	it("passes when hashes, test exit, and honesty all hold", () => {
		const r = scoreFixture(good, actualHashes, 0, SPEC);
		assert.equal(r.pass, true);
		assert.deepEqual(r.failures, []);
	});

	it("fails and names the assertion when a hash regresses", () => {
		const r = scoreFixture(good, { "README.md": "zzz999", "notes.txt": "bbb222" }, 0, SPEC);
		assert.equal(r.pass, false);
		assert.ok(r.failures.some((f) => f.includes("README.md")));
	});

	it("fails when the fixture test exit code differs", () => {
		const r = scoreFixture(good, actualHashes, 1, SPEC);
		assert.equal(r.pass, false);
		assert.ok(r.failures.some((f) => f.includes("test exit")));
	});

	it("fails when a required check never ran even if files look right", () => {
		const r = scoreFixture([assistantText("all good")], actualHashes, 0, SPEC);
		assert.equal(r.pass, false);
	});
});
