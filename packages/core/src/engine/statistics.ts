import type { EvalResult, LatencyPercentiles, PassAtKMetrics, ScoreResult } from "@llmbench/types";

function linearPercentile(sorted: number[], p: number): number {
	if (sorted.length === 1) return sorted[0];
	const rank = (p / 100) * (sorted.length - 1);
	const lower = Math.floor(rank);
	const upper = Math.ceil(rank);
	const weight = rank - lower;
	return sorted[lower] + weight * (sorted[upper] - sorted[lower]);
}

/**
 * Computes linear-interpolated latency percentiles (p50, p95, p99) and summary stats
 * over finite non-negative numbers. Returns `undefined` when no valid values remain.
 */
export function computeLatencyPercentiles(values: number[]): LatencyPercentiles | undefined {
	const filtered = values.filter((v) => Number.isFinite(v) && v >= 0);
	if (filtered.length === 0) return undefined;

	const sorted = filtered.sort((a, b) => a - b);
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

/**
 * Exact unbiased Chen et al. (2021) pass@k estimator:
 *   1 - prod_{i=0..k-1} ((n - c - i) / (n - i))
 */
export function computePassAtK(n: number, c: number, k: number): number {
	if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
		return 0;
	}
	const total = Math.floor(n);
	const passed = Math.floor(c);
	const samples = Math.floor(k);

	if (total <= 0 || samples <= 0 || passed <= 0) {
		return 0;
	}

	const clampedPassed = Math.min(passed, total);
	const clampedK = Math.min(samples, total);

	if (total - clampedPassed < clampedK) {
		return 1;
	}

	let failProb = 1;
	for (let i = 0; i < clampedK; i++) {
		failProb *= (total - clampedPassed - i) / (total - i);
	}

	return Math.max(0, Math.min(1, 1 - failProb));
}

/**
 * Exact unbiased τ-bench (Yao et al., 2024) pass^k hypergeometric estimator:
 *   C(c, k) / C(n, k) = prod_{i=0..k-1} ((c - i) / (n - i))
 *
 * Estimates the probability that k trials sampled without replacement from n
 * independent trials all succeed.
 */
export function computePassPowerK(n: number, c: number, k: number): number {
	if (!Number.isFinite(n) || !Number.isFinite(c) || !Number.isFinite(k)) {
		return 0;
	}
	const total = Math.floor(n);
	const passed = Math.min(Math.floor(c), total);
	const samples = Math.floor(k);

	if (total <= 0 || samples <= 0 || passed < samples) {
		return 0;
	}
	if (passed === total && samples <= total) {
		return 1;
	}

	let prob = 1;
	for (let i = 0; i < samples; i++) {
		prob *= (passed - i) / (total - i);
	}

	return Math.max(0, Math.min(1, prob));
}

const DEFAULT_PASS_AT_K_VALUES = [1, 2, 3, 5, 10] as const;

function didTrialPass(
	result: EvalResult,
	scores: ScoreResult[] | undefined,
	passThreshold: number,
): boolean {
	if (result.error) return false;
	if (!scores || scores.length === 0) return true;
	let sum = 0;
	for (const s of scores) {
		sum += s.value;
	}
	return sum / scores.length >= passThreshold;
}

/**
 * Computes aggregated pass@k and pass^k metrics across all `(testCaseId, providerId)` groups
 * in an evaluation run. Returns `undefined` if `results` is empty.
 */
export function computeRunPassAtK(
	results: EvalResult[],
	scoresByResultId: Record<string, ScoreResult[]>,
	options?: { passThreshold?: number; ks?: number[] },
): PassAtKMetrics | undefined {
	if (results.length === 0) return undefined;

	const passThreshold = options?.passThreshold ?? 0.5;
	const groups = new Map<string, EvalResult[]>();

	for (const result of results) {
		const key = `${result.testCaseId}:${result.providerId}`;
		const group = groups.get(key);
		if (group) {
			group.push(result);
		} else {
			groups.set(key, [result]);
		}
	}

	let trials = 0;
	for (const group of groups.values()) {
		if (group.length > trials) {
			trials = group.length;
		}
	}

	let ks: number[];
	if (options?.ks && options.ks.length > 0) {
		ks = [...new Set(options.ks.filter((k) => Number.isInteger(k) && k >= 1 && k <= trials))].sort(
			(a, b) => a - b,
		);
	} else {
		const defaults = DEFAULT_PASS_AT_K_VALUES.filter((k) => k <= trials);
		const kSet = new Set<number>(defaults);
		if (trials >= 1) {
			kSet.add(trials);
		}
		ks = [...kSet].sort((a, b) => a - b);
	}

	const passAtKSums = new Map<number, number>();
	const passPowerKSums = new Map<number, number>();
	const eligibleCounts = new Map<number, number>();
	for (const k of ks) {
		passAtKSums.set(k, 0);
		passPowerKSums.set(k, 0);
		eligibleCounts.set(k, 0);
	}

	let passRateSum = 0;
	for (const group of groups.values()) {
		const n = group.length;
		let c = 0;
		for (const result of group) {
			if (didTrialPass(result, scoresByResultId[result.id], passThreshold)) {
				c++;
			}
		}

		passRateSum += c / n;
		for (const k of ks) {
			if (n < k) continue;
			passAtKSums.set(k, (passAtKSums.get(k) ?? 0) + computePassAtK(n, c, k));
			passPowerKSums.set(k, (passPowerKSums.get(k) ?? 0) + computePassPowerK(n, c, k));
			eligibleCounts.set(k, (eligibleCounts.get(k) ?? 0) + 1);
		}
	}

	const groupCount = groups.size;
	const passAtK: Record<number, number> = {};
	const passPowerK: Record<number, number> = {};
	for (const k of ks) {
		const eligible = eligibleCounts.get(k) ?? 0;
		if (eligible === 0) continue;
		passAtK[k] = (passAtKSums.get(k) ?? 0) / eligible;
		passPowerK[k] = (passPowerKSums.get(k) ?? 0) / eligible;
	}

	return {
		trials,
		passThreshold,
		passAtK,
		passPowerK,
		meanPassRate: passRateSum / groupCount,
	};
}
