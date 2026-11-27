import type { LatencyPercentiles } from "@llmbench/types";

function linearPercentile(sorted: number[], p: number): number {
	if (sorted.length === 1) return sorted[0];
	const rank = (p / 100) * (sorted.length - 1);
	const lower = Math.floor(rank);
	const upper = Math.ceil(rank);
	const weight = rank - lower;
	return sorted[lower] + weight * (sorted[upper] - sorted[lower]);
}

export function computeLatencyPercentiles(values: number[]): LatencyPercentiles | undefined {
	const filtered = values.filter((v) => Number.isFinite(v) && v >= 0);
	if (filtered.length === 0) return undefined;

	const sorted = [...filtered].sort((a, b) => a - b);
	let sum = 0;
	for (const v of sorted) {
		sum += v;
	}

	return {
		p50: linearPercentile(sorted, 50),
		p95: linearPercentile(sorted, 95),
		p99: linearPercentile(sorted, 99),
		min: sorted[0],
		max: sorted[sorted.length - 1],
		mean: sum / sorted.length,
		count: sorted.length,
	};
}
