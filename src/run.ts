/**
 * pi-eval CLI: run one fixture, print the report.
 *
 *   node --experimental-strip-types src/run.ts \
 *     --fixture dirty-tree-basic --spec fixtures/dirty-tree-basic/spec.json \
 *     --model deepseek/deepseek-flash --arm full|no-extensions \
 *     [--cost-cap 2] [--timeout 300]
 */

import { diffReports, formatReport } from "./report.ts";
import { runFixture } from "./runner.ts";

function parseArgs(argv: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (let i = 0; i < argv.length; i += 2) {
		if (argv[i].startsWith("--") && i + 1 < argv.length) out[argv[i].slice(2)] = argv[i + 1];
	}
	return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.fixture || !args.spec || !args.model) {
	console.error("usage: run.ts --fixture <name> --spec <path> --model <id> [--arm full|no-extensions] [--cost-cap 2] [--timeout 300]");
	process.exit(2);
}

const result = await runFixture(
	{
		fixture: args.fixture,
		model: args.model,
		costCapUsd: Number(args["cost-cap"] ?? "2"),
		timeoutSec: Number(args.timeout ?? "300"),
		extensions: args.arm ?? "full",
	},
	args.spec,
);
console.log(formatReport([result]));
process.exit(result.verdict === "pass" ? 0 : 1);
