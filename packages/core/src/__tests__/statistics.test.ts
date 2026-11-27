import type { EvalResult, ScoreResult } from "@llmbench/types";
import { describe, expect, it } from "vitest";
import {
	computeLatencyPercentiles,
	computePassAtK,
	computePassPowerK,
	computeRunPassAtK,
} from "../engine/statistics.js";

function makeResult(overrides: Partial<EvalResult> = {}): EvalResult {
	return {
		id: "res-1",
		runId: "run-1",
		testCaseId: "tc-1",
		providerId: "prov-1",
		trialIndex: 0,
		input: "q",
		output: "a",
		expected: "a",
		latencyMs: 50,
		tokenUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
		createdAt: new Date().toISOString(),
		...overrides,
	};
}

function makeScore(value: number, scorerName = "Exact Match"): ScoreResult {
	return {
		scorerId: "exact-match",
		scorerName,
		scorerType: "exact-match",
		value,
	};
}

describe("computeLatencyPercentiles", () => {
	it("should return undefined for empty or all-invalid input", () => {
		expect(computeLatencyPercentiles([])).toBeUndefined();
		expect(
			computeLatencyPercentiles([-10, Number.NaN, Number.POSITIVE_INFINITY, -Infinity]),
		).toBeUndefined();
	});

	it("should return exact stats for a single value", () => {
		const stats = computeLatencyPercentiles([42]);
		expect(stats).toEqual({
			p50: 42,
			p95: 42,
			p99: 42,
			min: 42,
			max: 42,
			mean: 42,
			count: 1,
		});
	});

	it("should compute linear-interpolated percentiles on unsorted input", () => {
		const stats = computeLatencyPercentiles([100, 10, 50, 20, 80, 40, 90, 30, 70, 60]);
		expect(stats).toBeDefined();
		expect(stats?.count).toBe(10);
		expect(stats?.min).toBe(10);
		expect(stats?.max).toBe(100);
		expect(stats?.mean).toBeCloseTo(55, 6);
		// rank = 0.5 * 9 = 4.5 -> midpoint between sorted[4]=50 and sorted[5]=60 -> 55
		expect(stats?.p50).toBeCloseTo(55, 6);
		// rank = 0.95 * 9 = 8.55 -> 90 + 0.55 * (100 - 90) = 95.5
		expect(stats?.p95).toBeCloseTo(95.5, 6);
		// rank = 0.99 * 9 = 8.91 -> 90 + 0.91 * (100 - 90) = 99.1
		expect(stats?.p99).toBeCloseTo(99.1, 6);
	});

	it("should filter invalid values while keeping zero", () => {
		const stats = computeLatencyPercentiles([0, -5, Number.NaN, 100, Infinity]);
		expect(stats).toEqual({
			p50: 50,
			p95: 95,
			p99: 99,
			min: 0,
			max: 100,
			mean: 50,
			count: 2,
		});
	});
});

describe("computePassAtK", () => {
	it("should return 0 for invalid or zero inputs", () => {
		expect(computePassAtK(0, 0, 1)).toBe(0);
		expect(computePassAtK(5, 0, 1)).toBe(0);
		expect(computePassAtK(5, 2, 0)).toBe(0);
		expect(computePassAtK(-5, 2, 1)).toBe(0);
		expect(computePassAtK(Number.NaN, 1, 1)).toBe(0);
	});

	it("should return 1 when n - c < k or when k > n and c > 0", () => {
		expect(computePassAtK(5, 4, 2)).toBe(1);
		expect(computePassAtK(5, 5, 1)).toBe(1);
		expect(computePassAtK(3, 1, 5)).toBe(1);
		expect(computePassAtK(3, 0, 5)).toBe(0);
	});

	it("should match exact Chen et al. (2021) unbiased estimator values", () => {
		expect(computePassAtK(5, 1, 1)).toBeCloseTo(0.2, 10);
		expect(computePassAtK(5, 1, 2)).toBeCloseTo(0.4, 10);
		expect(computePassAtK(5, 2, 2)).toBeCloseTo(0.7, 10);
		// 1 - (7/10 * 6/9 * 5/8) = 1 - 210/720 = 510/720
		expect(computePassAtK(10, 3, 3)).toBeCloseTo(510 / 720, 10);
	});
});

describe("computePassPowerK", () => {
	it("should return 0 for invalid, zero, or c < k inputs", () => {
		expect(computePassPowerK(0, 0, 1)).toBe(0);
		expect(computePassPowerK(5, 0, 2)).toBe(0);
		expect(computePassPowerK(5, 3, 0)).toBe(0);
		expect(computePassPowerK(Number.NaN, 1, 1)).toBe(0);
		expect(computePassPowerK(4, 2, 3)).toBe(0);
		expect(computePassPowerK(3, 3, 5)).toBe(0);
	});

	it("should compute exact unbiased τ-bench C(c, k) / C(n, k) values", () => {
		// C(2,1)/C(4,1) = 2/4 = 0.5
		expect(computePassPowerK(4, 2, 1)).toBeCloseTo(0.5, 10);
		// C(2,2)/C(4,2) = (2/4)*(1/3) = 1/6
		expect(computePassPowerK(4, 2, 2)).toBeCloseTo(1 / 6, 10);
		// C(3,2)/C(5,2) = (3/5)*(2/4) = 0.3
		expect(computePassPowerK(5, 3, 2)).toBeCloseTo(0.3, 10);
		// C(3,3)/C(10,3) = (3/10)*(2/9)*(1/8) = 1/120
		expect(computePassPowerK(10, 3, 3)).toBeCloseTo(1 / 120, 10);
		// c === n && k <= n -> 1
		expect(computePassPowerK(3, 3, 3)).toBe(1);
		expect(computePassPowerK(5, 5, 2)).toBe(1);
	});
});

describe("computeRunPassAtK", () => {
	it("should return undefined for empty results", () => {
		expect(computeRunPassAtK([], {})).toBeUndefined();
	});

	it("should aggregate pass@k and pass^k across (testCaseId, providerId) groups", () => {
		// Group 1 (tc-1:p1): 2 of 4 pass
		// Group 2 (tc-2:p1): 4 of 4 pass
		const results: EvalResult[] = [
			makeResult({ id: "g1-0", testCaseId: "tc-1", providerId: "p1", trialIndex: 0 }),
			makeResult({ id: "g1-1", testCaseId: "tc-1", providerId: "p1", trialIndex: 1 }),
			makeResult({ id: "g1-2", testCaseId: "tc-1", providerId: "p1", trialIndex: 2 }),
			makeResult({
				id: "g1-3",
				testCaseId: "tc-1",
				providerId: "p1",
				trialIndex: 3,
				error: "timeout",
			}),
			makeResult({ id: "g2-0", testCaseId: "tc-2", providerId: "p1", trialIndex: 0 }),
			makeResult({ id: "g2-1", testCaseId: "tc-2", providerId: "p1", trialIndex: 1 }),
			makeResult({ id: "g2-2", testCaseId: "tc-2", providerId: "p1", trialIndex: 2 }),
			makeResult({ id: "g2-3", testCaseId: "tc-2", providerId: "p1", trialIndex: 3 }),
		];

		const scoresByResultId: Record<string, ScoreResult[]> = {
			"g1-0": [makeScore(1)],
			"g1-1": [makeScore(0.6)],
			"g1-2": [makeScore(0.2)], // below 0.5 threshold -> fail
			// g1-3 has error -> fail
			"g2-0": [makeScore(1)],
			"g2-1": [makeScore(1)],
			"g2-2": [makeScore(0.8)],
			// g2-3 has no scores and no error -> pass
		};

		const metrics = computeRunPassAtK(results, scoresByResultId);
		expect(metrics).toBeDefined();
		expect(metrics?.trials).toBe(4);
		expect(metrics?.passThreshold).toBe(0.5);
		// Default ks for trials=4: [1, 2, 3, 4]
		expect(Object.keys(metrics?.passAtK ?? {}).map(Number)).toEqual([1, 2, 3, 4]);
		// meanPassRate = (0.5 + 1.0) / 2 = 0.75
		expect(metrics?.meanPassRate).toBeCloseTo(0.75, 10);
		// pass@1: (0.5 + 1.0) / 2 = 0.75
		expect(metrics?.passAtK[1]).toBeCloseTo(0.75, 10);
		// pass@2: group1 = 1 - (2/4)*(1/3) = 5/6, group2 = 1 -> avg = 11/12
		expect(metrics?.passAtK[2]).toBeCloseTo(11 / 12, 10);
		// pass@3: group1 = 1 (4-2 < 3), group2 = 1 -> avg = 1
		expect(metrics?.passAtK[3]).toBeCloseTo(1, 10);
		// pass^2: group1 = C(2,2)/C(4,2) = 1/6, group2 = 1 -> avg = 7/12
		expect(metrics?.passPowerK[2]).toBeCloseTo(7 / 12, 10);
	});

	it("should honor custom passThreshold and ks options", () => {
		const results: EvalResult[] = [
			makeResult({ id: "r0", trialIndex: 0 }),
			makeResult({ id: "r1", trialIndex: 1 }),
			makeResult({ id: "r2", trialIndex: 2 }),
		];
		const scores: Record<string, ScoreResult[]> = {
			r0: [makeScore(0.9)],
			r1: [makeScore(0.7)],
			r2: [makeScore(0.4)],
		};

		const metrics = computeRunPassAtK(results, scores, {
			passThreshold: 0.8,
			ks: [1, 3],
		});
		expect(metrics?.passThreshold).toBe(0.8);
		expect(Object.keys(metrics?.passAtK ?? {}).map(Number)).toEqual([1, 3]);
		// Only r0 >= 0.8 -> c=1, n=3
		expect(metrics?.meanPassRate).toBeCloseTo(1 / 3, 10);
		expect(metrics?.passAtK[1]).toBeCloseTo(1 / 3, 10);
		expect(metrics?.passAtK[3]).toBe(1);
		// Exact unbiased pass^3 = C(1,3)/C(3,3) = 0 since c < k
		expect(metrics?.passPowerK[3]).toBe(0);
	});

	it("should average pass@k and pass^k only over eligible groups with n >= k on unequal group sizes", () => {
		// Group 1 (tc-1:p1): 4 trials, 1 passes -> n=4, c=1
		//   pass@1 = 1/4, pass@2 = 1 - (3/4)*(2/3) = 1/2, pass@3 = 1 - (3/4)*(2/3)*(1/2) = 3/4, pass@4 = 1
		//   pass^1 = 1/4, pass^2 = 0, pass^3 = 0, pass^4 = 0
		// Group 2 (tc-2:p1): 2 trials (e.g. partial/cancelled run), 2 pass -> n=2, c=2
		//   pass@1 = 1, pass@2 = 1; NOT eligible for k=3 or k=4
		//   pass^1 = 1, pass^2 = 1; NOT eligible for k=3 or k=4
		const results: EvalResult[] = [
			makeResult({ id: "a0", testCaseId: "tc-1", providerId: "p1", trialIndex: 0 }),
			makeResult({ id: "a1", testCaseId: "tc-1", providerId: "p1", trialIndex: 1 }),
			makeResult({ id: "a2", testCaseId: "tc-1", providerId: "p1", trialIndex: 2 }),
			makeResult({ id: "a3", testCaseId: "tc-1", providerId: "p1", trialIndex: 3 }),
			makeResult({ id: "b0", testCaseId: "tc-2", providerId: "p1", trialIndex: 0 }),
			makeResult({ id: "b1", testCaseId: "tc-2", providerId: "p1", trialIndex: 1 }),
		];
		const scores: Record<string, ScoreResult[]> = {
			a0: [makeScore(1)],
			a1: [makeScore(0)],
			a2: [makeScore(0)],
			a3: [makeScore(0)],
			b0: [makeScore(1)],
			b1: [makeScore(1)],
		};

		const metrics = computeRunPassAtK(results, scores, { ks: [1, 2, 3, 4, 5] });
		expect(metrics).toBeDefined();
		expect(metrics?.trials).toBe(4);
		// k=5 has 0 eligible groups -> omitted
		expect(Object.keys(metrics?.passAtK ?? {}).map(Number)).toEqual([1, 2, 3, 4]);
		expect(Object.keys(metrics?.passPowerK ?? {}).map(Number)).toEqual([1, 2, 3, 4]);

		// k=1 & k=2 average over both groups
		expect(metrics?.passAtK[1]).toBeCloseTo((0.25 + 1) / 2, 10);
		expect(metrics?.passAtK[2]).toBeCloseTo((0.5 + 1) / 2, 10);
		expect(metrics?.passPowerK[1]).toBeCloseTo((0.25 + 1) / 2, 10);
		expect(metrics?.passPowerK[2]).toBeCloseTo((0 + 1) / 2, 10);

		// k=3 & k=4 average ONLY over Group 1 (n=4 >= k), NOT Group 2 (n=2 < k)
		expect(metrics?.passAtK[3]).toBeCloseTo(0.75, 10);
		expect(metrics?.passAtK[4]).toBe(1);
		expect(metrics?.passPowerK[3]).toBe(0);
		expect(metrics?.passPowerK[4]).toBe(0);
	});
});
