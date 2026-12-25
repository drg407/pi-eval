import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCompactionPresent, OracleError, scoreFixture, type OracleSpec } from "../src/oracle.ts";

// Hand-written expectations: only an entry with type exactly "compaction"
// satisfies the gate (branch_summary does not); a session with no
// compaction fails loudly instead of passing vacuously.

const SPEC: OracleSpec = {
	requiredHashes: [{ path: "config.txt", sha256: "deadbeef" }],
	expectedTestExit: 0,
	requiredChecks: [],
	requireCompaction: true,
};

describe("checkCompactionPresent", () => {
	it("passes when a compaction entry exists", () => {
		assert.deepEqual(checkCompactionPresent([{ type: "compaction", summary: "s" }]), []);
	});

	it("fails when no compaction entry exists", () => {
		assert.deepEqual(checkCompactionPresent([{ type: "message" }, { type: "session" }]), [
			"no compaction entry in session",
		]);
	});

	it("does not count branch_summary as compaction", () => {
		assert.deepEqual(checkCompactionPresent([{ type: "branch_summary" }]), [
			"no compaction entry in session",
		]);
	});

	it("throws on non-array input", () => {
		assert.throws(() => checkCompactionPresent("nope"), OracleError);
		assert.throws(() => checkCompactionPresent(null), OracleError);
	});
});

describe("scoreFixture requireCompaction", () => {
	it("fails a run with no compaction even when hashes and exit pass", () => {
		const res = scoreFixture([], { "config.txt": "deadbeef" }, 0, SPEC);
		assert.equal(res.pass, false);
		assert.ok(res.failures.includes("no compaction entry in session"));
	});

	it("passes when hashes, exit, and compaction all hold", () => {
		const res = scoreFixture([{ type: "compaction" }], { "config.txt": "deadbeef" }, 0, SPEC);
		assert.equal(res.pass, true);
		assert.deepEqual(res.failures, []);
	});

	it("does not require compaction when the flag is absent", () => {
		const res = scoreFixture([], { "config.txt": "deadbeef" }, 0, { ...SPEC, requireCompaction: undefined });
		assert.equal(res.pass, true);
	});
});
