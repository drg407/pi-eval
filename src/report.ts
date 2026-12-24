/**
 * pi-eval — report formatting. Pure logic, no I/O.
 */

import type { Metrics } from "./oracle.ts";

export type Verdict = "pass" | "fail" | "capped" | "error";

export type RunResult = {
	fixture: string;
	arm: "full" | "no-extensions";
	model: string;
	verdict: Verdict;
	failures: string[];
	metrics: Metrics;
	elapsedMs: number;
};

const fmtCost = (c: number): string => `$${c.toFixed(4)}`;

export function formatReport(results: readonly RunResult[]): string {
	if (!Array.isArray(results) || results.length === 0) return "pi-eval: no runs";
	const lines: string[] = [];
	for (const r of results) {
		const tag = r.verdict === "pass" ? "PASS" : r.verdict.toUpperCase();
		lines.push(`${r.fixture} [${r.arm}] ${tag} ${fmtCost(r.metrics.cost)} ↑${r.metrics.tokensIn} ↓${r.metrics.tokensOut} ${(r.elapsedMs / 1000).toFixed(1)}s model=${r.model}`);
		for (const f of r.failures) lines.push(`  - ${f}`);
	}
	return lines.join("\n");
}

export function diffReports(baseline: RunResult, changed: RunResult): string {
	const dCost = changed.metrics.cost - baseline.metrics.cost;
	const dIn = changed.metrics.tokensIn - baseline.metrics.tokensIn;
	const lines = [
		`${changed.fixture}: baseline=${baseline.verdict} changed=${changed.verdict}`,
		`  cost delta ${dCost >= 0 ? "+" : ""}${fmtCost(dCost)}  in delta ${dIn >= 0 ? "+" : ""}${dIn}  elapsed ${changed.elapsedMs - baseline.elapsedMs}ms`,
	];
	if (baseline.verdict === "pass" && changed.verdict !== "pass") lines.push("  REGRESSION: changed arm does not pass where baseline did");
	else if (baseline.verdict === "pass" && changed.verdict === "pass") lines.push("  both pass");
	else if (baseline.verdict !== "pass" && changed.verdict === "pass") lines.push("  improvement: changed arm passes where baseline did not");
	return lines.join("\n");
}
