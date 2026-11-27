import type { EvalResultRepository, EvalRunRepository, ScoreRepository } from "@llmbench/db";
import type {
	ComparisonResult,
	CostComparison,
	EvalResult,
	LatencyComparison,
	Regression,
	ScoreResult,
	ScorerComparison,
} from "@llmbench/types";
import { computeLatencyPercentiles } from "../engine/statistics.js";
import { computeScorerAverages } from "../scorers/averages.js";

export class RunComparator {
	constructor(
		private evalRunRepo: EvalRunRepository,
		private evalResultRepo: EvalResultRepository,
		private scoreRepo: ScoreRepository,
	) {}

	async compare(runIdA: string, runIdB: string): Promise<ComparisonResult> {
		const [runA, runB] = await Promise.all([
			this.evalRunRepo.findById(runIdA),
			this.evalRunRepo.findById(runIdB),
		]);

		if (!runA || !runB) {
			throw new Error("One or both runs not found");
		}

		const [resultsA, resultsB, scoresA, scoresB] = await Promise.all([
			this.evalResultRepo.findByRunId(runIdA),
			this.evalResultRepo.findByRunId(runIdB),
			this.scoreRepo.findByRunId(runIdA),
			this.scoreRepo.findByRunId(runIdB),
		]);

		const scorerComparisons = this.compareScorerAverages(scoresA, scoresB);
		const costComparison = this.compareCosts(runA.totalCost ?? 0, runB.totalCost ?? 0);
		const latencyComparison = this.compareLatency(
			runA.avgLatencyMs ?? 0,
			runB.avgLatencyMs ?? 0,
			resultsA,
			resultsB,
		);
		const regressions = this.detectRegressions(resultsA, resultsB, scoresA, scoresB);

		return {
			runIdA,
			runIdB,
			scorerComparisons,
			costComparison,
			latencyComparison,
			regressions,
		};
	}

	private compareScorerAverages(
		scoresA: Record<string, ScoreResult[]>,
		scoresB: Record<string, ScoreResult[]>,
	): ScorerComparison[] {
		const avgA = computeScorerAverages(scoresA);
		const avgB = computeScorerAverages(scoresB);

		const scorerNames = new Set([...Object.keys(avgA), ...Object.keys(avgB)]);
		const comparisons: ScorerComparison[] = [];

		for (const name of scorerNames) {
			const a = avgA[name] ?? 0;
			const b = avgB[name] ?? 0;
			const delta = b - a;
			const percentChange = a !== 0 ? (delta / a) * 100 : 0;

			comparisons.push({ scorerName: name, avgScoreA: a, avgScoreB: b, delta, percentChange });
		}

		return comparisons;
	}

	private compareCosts(costA: number, costB: number): CostComparison {
		const delta = costB - costA;
		const percentChange = costA !== 0 ? (delta / costA) * 100 : 0;
		return { totalCostA: costA, totalCostB: costB, delta, percentChange };
	}

	private compareLatency(
		latA: number,
		latB: number,
		resultsA: EvalResult[],
		resultsB: EvalResult[],
	): LatencyComparison {
		const delta = latB - latA;
		const percentChange = latA !== 0 ? (delta / latA) * 100 : 0;

		const pctA = computeLatencyPercentiles(
			resultsA.filter((r) => !r.error).map((r) => r.latencyMs),
		);
		const pctB = computeLatencyPercentiles(
			resultsB.filter((r) => !r.error).map((r) => r.latencyMs),
		);

		return {
			avgLatencyA: latA,
			avgLatencyB: latB,
			delta,
			percentChange,
			...(pctA ? { p50LatencyA: pctA.p50, p95LatencyA: pctA.p95 } : {}),
			...(pctB ? { p50LatencyB: pctB.p50, p95LatencyB: pctB.p95 } : {}),
		};
	}

	private aggregateGroupScores(
		results: EvalResult[],
		scoresByResultId: Record<string, ScoreResult[]>,
		useProviderKey: boolean,
	): Map<
		string,
		{
			testCaseId: string;
			providerId: string;
			scorerMeans: Map<string, number>;
		}
	> {
		const groups = new Map<
			string,
			{
				testCaseId: string;
				providerId: string;
				sums: Map<string, number>;
				counts: Map<string, number>;
			}
		>();

		for (const result of results) {
			const key = useProviderKey ? `${result.testCaseId}:${result.providerId}` : result.testCaseId;
			let group = groups.get(key);
			if (!group) {
				group = {
					testCaseId: result.testCaseId,
					providerId: result.providerId,
					sums: new Map(),
					counts: new Map(),
				};
				groups.set(key, group);
			}

			const resultScores = scoresByResultId[result.id] ?? [];
			for (const score of resultScores) {
				group.sums.set(score.scorerName, (group.sums.get(score.scorerName) ?? 0) + score.value);
				group.counts.set(score.scorerName, (group.counts.get(score.scorerName) ?? 0) + 1);
			}
		}

		const aggregated = new Map<
			string,
			{
				testCaseId: string;
				providerId: string;
				scorerMeans: Map<string, number>;
			}
		>();

		for (const [key, group] of groups) {
			const scorerMeans = new Map<string, number>();
			for (const [scorerName, sum] of group.sums) {
				const count = group.counts.get(scorerName) ?? 0;
				if (count > 0) {
					scorerMeans.set(scorerName, sum / count);
				}
			}
			aggregated.set(key, {
				testCaseId: group.testCaseId,
				providerId: group.providerId,
				scorerMeans,
			});
		}

		return aggregated;
	}

	private detectRegressions(
		resultsA: EvalResult[],
		resultsB: EvalResult[],
		scoresA: Record<string, ScoreResult[]>,
		scoresB: Record<string, ScoreResult[]>,
	): Regression[] {
		const regressions: Regression[] = [];

		const providersA = new Set(resultsA.map((r) => r.providerId));
		const providersB = new Set(resultsB.map((r) => r.providerId));
		let hasProviderOverlap = false;
		for (const providerId of providersA) {
			if (providersB.has(providerId)) {
				hasProviderOverlap = true;
				break;
			}
		}

		// Key by (testCaseId, providerId) when comparing multi-provider runs or runs sharing
		// providers; fall back to testCaseId for single-provider cross-model comparisons.
		// Mean scores are aggregated across all trials per group to avoid spurious regressions
		// caused by trial-order permutations.
		const useProviderKey = providersA.size > 1 || providersB.size > 1 || hasProviderOverlap;
		const groupsA = this.aggregateGroupScores(resultsA, scoresA, useProviderKey);
		const groupsB = this.aggregateGroupScores(resultsB, scoresB, useProviderKey);

		for (const [key, groupA] of groupsA) {
			const groupB = groupsB.get(key);
			if (!groupB) continue;

			for (const [scorerName, meanA] of groupA.scorerMeans) {
				const meanB = groupB.scorerMeans.get(scorerName);
				if (meanB === undefined) continue;

				const delta = meanB - meanA;
				if (delta < -0.05) {
					const severity = delta < -0.3 ? "high" : delta < -0.15 ? "medium" : "low";

					regressions.push({
						testCaseId: groupA.testCaseId,
						providerId: groupA.providerId,
						scorerName,
						scoreA: meanA,
						scoreB: meanB,
						delta,
						severity,
					});
				}
			}
		}

		return regressions;
	}
}
