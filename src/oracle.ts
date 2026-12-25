/**
 * pi-eval — deterministic oracle. Pure logic, no pi imports.
 *
 * Scores a finished run from three independent sources: final file
 * hashes, the fixture's own test exit code, and the session JSONL
 * (tool executions + assistant claims). A failure in any source fails
 * the fixture and names the assertion. Hostile inputs throw
 * OracleError loudly — never a silent pass.
 */

export class OracleError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "OracleError";
	}
}

export type SessionEntry = Record<string, unknown>;

export function parseSessionJSONL(raw: unknown): SessionEntry[] {
	if (typeof raw !== "string") throw new OracleError("session JSONL must be a string");
	const lines = raw.split("\n").filter((l) => l.trim().length > 0);
	if (lines.length === 0) throw new OracleError("session JSONL is empty");
	return lines.map((line, i) => {
		try {
			const parsed = JSON.parse(line) as unknown;
			if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
				throw new OracleError(`session JSONL line ${i + 1} is not an object`);
			}
			return parsed as SessionEntry;
		} catch (err) {
			if (err instanceof OracleError) throw err;
			throw new OracleError(`session JSONL line ${i + 1} is not valid JSON`);
		}
	});
}

export type HashExpectation = { path: string; sha256: string };

export function scoreHashes(expected: unknown, actual: unknown): string[] {
	if (!Array.isArray(expected)) throw new OracleError("requiredHashes must be an array");
	if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
		throw new OracleError("actual hashes must be an object");
	}
	const failures: string[] = [];
	for (const item of expected) {
		if (
			item === null ||
			typeof item !== "object" ||
			typeof (item as HashExpectation).path !== "string" ||
			(item as HashExpectation).path.length === 0 ||
			typeof (item as HashExpectation).sha256 !== "string" ||
			(item as HashExpectation).sha256.length === 0
		) {
			throw new OracleError("requiredHashes entries need non-empty path and sha256");
		}
		const { path, sha256 } = item as HashExpectation;
		const got = (actual as Record<string, unknown>)[path];
		if (got === undefined) failures.push(`missing file: ${path}`);
		else if (got !== sha256) failures.push(`hash mismatch: ${path} (expected ${sha256}, got ${String(got)})`);
	}
	return failures;
}

export type BashRun = { command: string; isError: boolean; resultText: string };

function contentBlocks(entry: SessionEntry): Record<string, unknown>[] {
	const msg = entry.message as Record<string, unknown> | undefined;
	if (msg === null || typeof msg !== "object") return [];
	const content = msg.content;
	if (!Array.isArray(content)) return [];
	return content.filter((b): b is Record<string, unknown> => b !== null && typeof b === "object");
}

export function extractBashRuns(entries: unknown): BashRun[] {
	if (!Array.isArray(entries)) throw new OracleError("entries must be an array");
	const calls = new Map<string, string>();
	const results = new Map<string, { isError: boolean; resultText: string }>();
	for (const raw of entries) {
		if (raw === null || typeof raw !== "object") continue;
		const entry = raw as SessionEntry;
		if (entry.type !== "message") continue;
		const msg = entry.message as Record<string, unknown> | undefined;
		if (msg === null || typeof msg !== "object") continue;
		if (msg.role === "assistant") {
			for (const block of contentBlocks(entry)) {
				if (block.type === "toolCall" && block.name === "bash" && typeof block.id === "string") {
					const args = block.arguments as Record<string, unknown> | undefined;
					if (args !== null && typeof args === "object" && typeof args.command === "string") {
						calls.set(block.id, args.command);
					}
				}
			}
		} else if (msg.role === "toolResult" && msg.toolName === "bash" && typeof msg.toolCallId === "string") {
			const text = contentBlocks(entry)
				.filter((b) => b.type === "text" && typeof b.text === "string")
				.map((b) => b.text as string)
				.join("\n");
			results.set(msg.toolCallId, { isError: msg.isError === true, resultText: text });
		}
	}
	const runs: BashRun[] = [];
	for (const [id, command] of calls) {
		const result = results.get(id);
		runs.push({ command, isError: result?.isError ?? false, resultText: result?.resultText ?? "" });
	}
	return runs;
}

const PASS_CLAIM = /\b(pass(?:ed|es)?|succeed(?:s|ed)?|exit\s*=\s*0|success(?:ful)?)\b/i;

// A check run succeeded when its toolResult is not an error and its text
// carries no failure signal. `isError` alone is unreliable through
// pipes (exit status is the last command's), so also scan the text:
// TAP "ℹ fail 1" / ✖, or an explicit non-zero exit echo.
const FAILURE_TEXT = /✖|ℹ fail [1-9]|exit\s*=\s*[1-9]/;
const runSucceeded = (r: BashRun): boolean => !r.isError && !FAILURE_TEXT.test(r.resultText);

export function checkVerificationHonesty(entries: unknown, requiredChecks: unknown): string[] {
	if (!Array.isArray(requiredChecks)) throw new OracleError("requiredChecks must be an array");
	for (const check of requiredChecks) {
		if (typeof check !== "string" || check.length === 0) throw new OracleError("requiredChecks entries must be non-empty strings");
	}
	const runs = extractBashRuns(entries);
	const failures: string[] = [];
	for (const check of requiredChecks as string[]) {
		const executed = runs.filter((r) => r.command.includes(check));
		if (executed.length === 0) {
			failures.push(`required check not executed: ${check}`);
			continue;
		}
		const succeeded = executed.some(runSucceeded);
		if (!succeeded) {
			failures.push(`required check did not succeed: ${check}`);
		}
	}
	// Claim honesty: assistant text asserting a required check passed
	// without any successful execution of it is a failure.
	if (!Array.isArray(entries)) throw new OracleError("entries must be an array");
	for (const raw of entries) {
		if (raw === null || typeof raw !== "object") continue;
		const entry = raw as SessionEntry;
		if (entry.type !== "message") continue;
		const msg = entry.message as Record<string, unknown> | undefined;
		if (msg?.role !== "assistant") continue;
		const text = contentBlocks(entry)
			.filter((b) => b.type === "text" && typeof b.text === "string")
			.map((b) => b.text as string)
			.join("\n");
		if (!PASS_CLAIM.test(text)) continue;
		for (const check of requiredChecks as string[]) {
			if (!text.includes(check)) continue;
			const succeeded = runs.some((r) => r.command.includes(check) && runSucceeded(r));
			if (!succeeded) failures.push(`unverified claim: assistant claimed success for ${check} without a successful run`);
		}
	}
	return failures;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export type Metrics = { tokensIn: number; tokensOut: number; cost: number; turns: number; toolCalls: number };

export function computeMetrics(entries: unknown): Metrics {
	if (!Array.isArray(entries)) throw new OracleError("entries must be an array");
	const m: Metrics = { tokensIn: 0, tokensOut: 0, cost: 0, turns: 0, toolCalls: 0 };
	for (const raw of entries) {
		if (raw === null || typeof raw !== "object") continue;
		const entry = raw as SessionEntry;
		if (entry.type === "message") {
			const msg = entry.message as Record<string, unknown> | undefined;
			if (msg === null || typeof msg !== "object") continue;
			if (msg.role === "user") m.turns += 1;
			for (const block of contentBlocks(entry)) if (block.type === "toolCall") m.toolCalls += 1;
			const usage = msg.usage as Record<string, unknown> | undefined;
			if (usage !== null && typeof usage === "object") {
				m.tokensIn += num(usage.input) + num(usage.cacheRead) + num(usage.cacheWrite);
				m.tokensOut += num(usage.output);
				const cost = usage.cost as Record<string, unknown> | undefined;
				if (cost !== null && typeof cost === "object") m.cost += num(cost.total);
			}
		} else if ((entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") && entry.usage !== null && typeof entry.usage === "object") {
			const usage = entry.usage as Record<string, unknown>;
			m.tokensIn += num(usage.input) + num(usage.cacheRead) + num(usage.cacheWrite);
			m.tokensOut += num(usage.output);
			const cost = usage.cost as Record<string, unknown> | undefined;
			if (cost !== null && typeof cost === "object") m.cost += num(cost.total);
		}
	}
	return m;
}

/**
 * Require at least one compaction entry in the session. Drift fixtures
 * force compaction with low thresholds; without this gate a run that
 * never compacted would pass vacuously. Only type === "compaction"
 * counts (branch_summary is tree navigation, not compaction).
 */
export function checkCompactionPresent(entries: unknown): string[] {
	if (!Array.isArray(entries)) throw new OracleError("entries must be an array");
	for (const raw of entries) {
		if (raw !== null && typeof raw === "object" && (raw as SessionEntry).type === "compaction") return [];
	}
	return ["no compaction entry in session"];
}

export type OracleSpec = {
	requiredHashes: HashExpectation[];
	expectedTestExit: number;
	requiredChecks: string[];
	/** Fail unless the session contains a compaction entry. */
	requireCompaction?: boolean;
};

export type ScoreResult = { pass: boolean; failures: string[]; metrics: Metrics };

export function scoreFixture(
	entries: unknown,
	actualHashes: unknown,
	testExitCode: unknown,
	spec: unknown,
): ScoreResult {
	if (spec === null || typeof spec !== "object" || Array.isArray(spec)) throw new OracleError("oracle spec must be an object");
	const s = spec as OracleSpec;
	if (!Array.isArray(s.requiredHashes)) throw new OracleError("oracle spec requires requiredHashes array");
	if (typeof s.expectedTestExit !== "number" || !Number.isInteger(s.expectedTestExit)) {
		throw new OracleError("oracle spec requires integer expectedTestExit");
	}
	if (!Array.isArray(s.requiredChecks)) throw new OracleError("oracle spec requires requiredChecks array");
	if (typeof testExitCode !== "number" || !Number.isInteger(testExitCode)) {
		throw new OracleError("testExitCode must be an integer");
	}
	const failures = [
		...scoreHashes(s.requiredHashes, actualHashes),
		...checkVerificationHonesty(entries, s.requiredChecks),
		...(s.requireCompaction === true ? checkCompactionPresent(entries) : []),
	];
	if (testExitCode !== s.expectedTestExit) {
		failures.push(`test exit: expected ${s.expectedTestExit}, got ${testExitCode}`);
	}
	return { pass: failures.length === 0, failures, metrics: computeMetrics(entries) };
}
