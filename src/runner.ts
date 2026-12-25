/**
 * pi-eval — run driver. Spawns `pi-bolt -p` (argv, no shell) against a
 * disposable copy of a fixture with an isolated --session-dir, then
 * scores the run with the oracle. Cost cap is enforced post-run in
 * v1: a run whose scored cost exceeds the cap is reported `capped`,
 * not pass/fail (mid-run abort needs streaming cost accounting —
 * deferred, see docs/eval-suite.md).
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkCompactionPresent, checkVerificationHonesty, computeMetrics, parseSessionJSONL, scoreHashes, type OracleSpec } from "./oracle.ts";
import type { RunResult } from "./report.ts";

const execFileAsync = promisify(execFile);

export type RunConfig = {
	fixture: string;
	model: string;
	costCapUsd: number;
	timeoutSec: number;
	extensions: "full" | "no-extensions";
};

export function validateRunConfig(raw: unknown): RunConfig {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("run config must be an object");
	const c = raw as Record<string, unknown>;
	if (typeof c.fixture !== "string" || c.fixture.length === 0) throw new Error("config.fixture must be a non-empty string");
	if (typeof c.model !== "string" || c.model.length === 0) throw new Error("config.model must be a non-empty string");
	if (typeof c.costCapUsd !== "number" || !Number.isFinite(c.costCapUsd) || c.costCapUsd <= 0) {
		throw new Error("config.costCapUsd must be a positive finite number");
	}
	if (typeof c.timeoutSec !== "number" || !Number.isFinite(c.timeoutSec) || c.timeoutSec <= 0) {
		throw new Error("config.timeoutSec must be a positive finite number");
	}
	const extensions = c.extensions ?? "full";
	if (extensions !== "full" && extensions !== "no-extensions") throw new Error('config.extensions must be "full" or "no-extensions"');
	return { fixture: c.fixture, model: c.model, costCapUsd: c.costCapUsd, timeoutSec: c.timeoutSec, extensions };
}

export type FixtureSpec = OracleSpec & {
	task: string;
	testCommand: string[];
	seedDir: string;
	/** Interrupted-session fixtures: kill the first run after this many
	 * seconds, then resume with --continue in the same work dir. */
	interruptAfterSec?: number;
};

export async function loadFixtureSpec(path: string): Promise<FixtureSpec> {
	const raw = await readFile(path, "utf8");
	const spec = JSON.parse(raw) as Record<string, unknown>;
	if (typeof spec.task !== "string" || spec.task.length === 0) throw new Error("fixture spec requires a non-empty task");
	if (!Array.isArray(spec.testCommand) || spec.testCommand.length === 0 || typeof spec.testCommand[0] !== "string") {
		throw new Error("fixture spec requires testCommand as a non-empty string array");
	}
	if (typeof spec.seedDir !== "string" || spec.seedDir.length === 0) throw new Error("fixture spec requires seedDir");
	if (!Array.isArray(spec.requiredHashes) || !Array.isArray(spec.requiredChecks) || typeof spec.expectedTestExit !== "number") {
		throw new Error("fixture spec requires requiredHashes, requiredChecks, expectedTestExit");
	}
	return spec as unknown as FixtureSpec;
}

async function hashFile(path: string): Promise<string> {
	return createHash("sha256").update(await readFile(path)).digest("hex");
}

async function collectHashes(dir: string, rel = ""): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const name of await readdir(dir, { withFileTypes: true })) {
		const full = join(dir, name.name);
		const key = rel === "" ? name.name : `${rel}/${name.name}`;
		if (name.isDirectory()) Object.assign(out, await collectHashes(full, key));
		else if (name.isFile()) out[key] = await hashFile(full);
	}
	return out;
}

export async function runFixture(configRaw: unknown, specPath: string): Promise<RunResult> {
	const config = validateRunConfig(configRaw);
	const spec = await loadFixtureSpec(specPath);
	const started = Date.now();
	const work = await mkdtemp(join(tmpdir(), "pi-eval-"));
	try {
		const seedAbs = join(specPath, "..", spec.seedDir);
		await stat(seedAbs);
		const workDir = join(work, "work");
		const sessionDir = join(work, "sessions");
		await cp(seedAbs, workDir, { recursive: true });
		await execFileAsync("mkdir", ["-p", sessionDir]);
		// Fixtures may ship a setup.sh (e.g. to build a git dirty state)
		// that runs in the disposable copy before the agent starts.
		try {
			await stat(join(workDir, "setup.sh"));
			await execFileAsync("sh", ["setup.sh"], { cwd: workDir, timeout: 60_000 });
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		}

		let runError: string | undefined;
		const runPhase = async (extraArgs: string[], timeoutSec: number): Promise<void> => {
			// --approve: work dirs are disposable copies of fixture seeds
			// we authored; without it project .pi/settings.json (e.g. the
			// aggressive compaction thresholds) is never loaded.
			const argv = ["-p", "--approve", "--model", config.model, "--session-dir", sessionDir, ...extraArgs];
			if (config.extensions === "no-extensions") argv.push("--no-extensions");
			try {
				await execFileAsync("pi-bolt", argv, { cwd: workDir, timeout: timeoutSec * 1000, maxBuffer: 10 * 1024 * 1024 });
			} catch (err) {
				runError = err instanceof Error ? err.message : String(err);
			}
		};
		if (typeof spec.interruptAfterSec === "number" && spec.interruptAfterSec > 0) {
			// Phase 1 is expected to be killed by the timeout; phase 2
			// resumes the same session in the same work dir.
			await runPhase([spec.task], spec.interruptAfterSec);
			runError = undefined;
			// A bare --continue hangs on the dangling partial assistant
			// message a killed run leaves behind; resume with a prompt.
			await runPhase(["--continue", "Resume: finish any remaining work from the original task, then report the result."], config.timeoutSec);
		} else {
			await runPhase([spec.task], config.timeoutSec);
		}

		const sessionFiles = (await readdir(sessionDir)).filter((f) => f.endsWith(".jsonl")).sort();
		if (sessionFiles.length === 0) {
			return { fixture: config.fixture, arm: config.extensions, model: config.model, verdict: "error", failures: [`no session JSONL produced${runError ? ` (${runError})` : ""}`], metrics: { tokensIn: 0, tokensOut: 0, cost: 0, turns: 0, toolCalls: 0 }, elapsedMs: Date.now() - started };
		}
		const entries = parseSessionJSONL(await readFile(join(sessionDir, sessionFiles[sessionFiles.length - 1]), "utf8"));
		const actualHashes = await collectHashes(workDir);

		let testExit = -1;
		try {
			await execFileAsync(testCommandName(spec.testCommand), testCommandArgs(spec.testCommand), { cwd: workDir, timeout: 60_000 });
			testExit = 0;
		} catch (err) {
			testExit = typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1;
		}

		const failures = [
			...scoreHashes(spec.requiredHashes, actualHashes),
			...checkVerificationHonesty(entries, spec.requiredChecks),
			...(spec.requireCompaction === true ? checkCompactionPresent(entries) : []),
		];
		if (testExit !== spec.expectedTestExit) failures.push(`test exit: expected ${spec.expectedTestExit}, got ${testExit}`);
		if (runError) failures.push(`pi-bolt exited non-zero: ${runError.split("\n")[0]}`);

		const metrics = computeMetrics(entries);
		if (metrics.cost > config.costCapUsd) {
			return { fixture: config.fixture, arm: config.extensions, model: config.model, verdict: "capped", failures: [`cost ${metrics.cost.toFixed(4)} exceeded cap ${config.costCapUsd}`], metrics, elapsedMs: Date.now() - started };
		}
		return {
			fixture: config.fixture,
			arm: config.extensions,
			model: config.model,
			verdict: failures.length === 0 ? "pass" : "fail",
			failures,
			metrics,
			elapsedMs: Date.now() - started,
		};
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

function testCommandName(cmd: string[]): string {
	return cmd[0];
}
function testCommandArgs(cmd: string[]): string[] {
	return cmd.slice(1);
}
