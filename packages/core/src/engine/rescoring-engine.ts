import type { EvalResultRepository, EvalRunRepository, ScoreRepository } from "@llmbench/db";
import {
	CancellationError,
	type EvalEvent,
	type EvalResult,
	type IScorer,
	type ScoreResult,
	type ScorerConfig,
	type TestCase,
} from "@llmbench/types";
import { computeScorerAverages } from "../scorers/averages.js";
import { ConcurrencyManager } from "./concurrency-manager.js";
import { EventBus } from "./event-bus.js";
import { createScorersFromAssertions } from "./scorer-utils.js";

export interface RescoreEngineOptions {
	scorers: IScorer[];
	evalRunRepo: EvalRunRepository;
	evalResultRepo: EvalResultRepository;
	scoreRepo: ScoreRepository;
	concurrency?: number;
}

export interface RescoreEngineResult {
	totalResults: number;
	scoredResults: number;
	failedResults: number;
	scoresByResultId: Record<string, ScoreResult[]>;
}

interface CaseScorerEntry {
	scorer: IScorer;
	expected: string;
}

/**
 * Applies scorers to existing evaluation results without re-calling providers.
 *
 * Workflow: load stored outputs -> compute all new scores in memory -> atomically
 * replace existing scores in a single SQLite transaction.
 * Honors per-test-case assertions when a testCase map is provided.
 */
export class RescoringEngine {
	private eventBus = new EventBus();
	private scorers: IScorer[];
	private evalRunRepo: EvalRunRepository;
	private evalResultRepo: EvalResultRepository;
	private scoreRepo: ScoreRepository;
	private concurrency?: number;

	constructor(options: RescoreEngineOptions) {
		this.scorers = options.scorers;
		this.evalRunRepo = options.evalRunRepo;
		this.evalResultRepo = options.evalResultRepo;
		this.scoreRepo = options.scoreRepo;
		this.concurrency = options.concurrency;
	}

	onEvent(handler: (event: EvalEvent) => void): () => void {
		return this.eventBus.on(handler);
	}

	/**
	 * Re-scores all results for the given run.
	 *
	 * @param runId       The evaluation run to rescore.
	 * @param testCases   Optional map of testCaseId -> TestCase for assertion support.
	 * @param newConfigs  Optional new scorer configs to persist on the run.
	 * @param signal      Optional AbortSignal for cooperative cancellation.
	 */
	async execute(
		runId: string,
		testCases?: Map<string, TestCase>,
		newConfigs?: ScorerConfig[],
		signal?: AbortSignal,
	): Promise<RescoreEngineResult> {
		if (signal?.aborted) {
			throw new CancellationError();
		}

		// 1. Validate run exists and is completed
		const run = await this.evalRunRepo.findById(runId);
		if (!run) {
			throw new Error(`Run "${runId}" not found`);
		}
		if (run.status !== "completed" && run.status !== "failed") {
			throw new Error(
				`Run "${runId}" has status "${run.status}". Only completed or failed runs can be rescored.`,
			);
		}

		// 2. Load results, filter out failed ones (no output to score)
		const allResults = await this.evalResultRepo.findByRunId(runId);
		if (allResults.length === 0) {
			throw new Error(`No results found for run "${runId}"`);
		}

		const scorableResults = allResults.filter((r) => !r.error);
		const concurrency = new ConcurrencyManager(this.concurrency ?? run.config.concurrency ?? 5);

		this.eventBus.emit({
			type: "rescore:started",
			runId,
			totalResults: scorableResults.length,
			timestamp: new Date().toISOString(),
		});

		// 3. Stage all new scores in memory first (existing DB scores remain intact
		//    until every result finishes and the atomic transaction commits).
		const stagedEntries: Array<{ resultId: string; scores: ScoreResult[] }> = [];
		const scoresByResultId: Record<string, ScoreResult[]> = {};
		const outputIndependentCache = new Map<string, Promise<ScoreResult>>();
		const assertionScorerCache = new Map<string, CaseScorerEntry[]>();
		let scoredResults = 0;
		let failedResults = 0;

		const tasks = scorableResults.map((result) =>
			concurrency.run(async () => {
				if (signal?.aborted) {
					throw new CancellationError();
				}

				try {
					const scores = await this.scoreResult(
						result,
						testCases,
						assertionScorerCache,
						outputIndependentCache,
					);
					if (signal?.aborted) {
						throw new CancellationError();
					}
					stagedEntries.push({ resultId: result.id, scores });
					scoresByResultId[result.id] = scores;
					scoredResults++;
				} catch (error) {
					if (error instanceof CancellationError) {
						throw error;
					}
					failedResults++;
				}

				this.eventBus.emit({
					type: "rescore:progress",
					runId,
					completedResults: scoredResults + failedResults,
					totalResults: scorableResults.length,
					timestamp: new Date().toISOString(),
				});
			}, signal),
		);

		await Promise.allSettled(tasks);

		// 4. Bail before touching the DB if cancelled during scoring
		if (signal?.aborted) {
			throw new CancellationError();
		}

		// 4b. Preserve existing scores if every scorable result failed during rescoring
		if (scorableResults.length > 0 && scoredResults === 0 && failedResults > 0) {
			throw new Error(
				`Rescoring failed for all ${failedResults} result(s); existing scores preserved.`,
			);
		}

		// 5. Atomically replace all scores for this run in one transaction
		await this.scoreRepo.replaceRunScores(runId, stagedEntries);

		// 6. Update run config with new scorer configs (if provided)
		if (newConfigs) {
			await this.evalRunRepo.updateConfig(runId, {
				...run.config,
				scorerConfigs: newConfigs,
			});
		}

		// 7. Compute averages for the completed event
		const scorerAverages = computeScorerAverages(scoresByResultId);

		this.eventBus.emit({
			type: "rescore:completed",
			runId,
			totalResults: scorableResults.length,
			scorerAverages,
			timestamp: new Date().toISOString(),
		});

		return {
			totalResults: scorableResults.length,
			scoredResults,
			failedResults,
			scoresByResultId,
		};
	}

	private resolveCaseScorers(
		result: EvalResult,
		testCase: TestCase | undefined,
		assertionScorerCache: Map<string, CaseScorerEntry[]>,
	): CaseScorerEntry[] {
		if (testCase?.assert && testCase.assert.length > 0) {
			const cached = assertionScorerCache.get(testCase.id);
			if (cached) return cached;

			const scorers = createScorersFromAssertions(testCase.assert);
			const entries = testCase.assert.map((assertion, idx) => ({
				scorer: scorers[idx],
				expected: assertion.value,
			}));
			assertionScorerCache.set(testCase.id, entries);
			return entries;
		}

		return this.scorers.map((scorer) => ({
			scorer,
			expected: result.expected,
		}));
	}

	private scoreResult(
		result: EvalResult,
		testCases: Map<string, TestCase> | undefined,
		assertionScorerCache: Map<string, CaseScorerEntry[]>,
		outputIndependentCache: Map<string, Promise<ScoreResult>>,
	): Promise<ScoreResult[]> {
		const testCase = testCases?.get(result.testCaseId);
		const caseScorers = this.resolveCaseScorers(result, testCase, assertionScorerCache);

		// Merge stored toolCalls into context so agent scorers can access them
		const scorerContext = testCase?.context
			? { ...testCase.context, toolCalls: result.toolCalls }
			: result.toolCalls
				? { toolCalls: result.toolCalls }
				: undefined;

		return Promise.all(
			caseScorers.map(({ scorer, expected }) => {
				if (scorer.outputIndependent) {
					const memoKey = `${result.testCaseId}:${scorer.id}`;
					let pending = outputIndependentCache.get(memoKey);
					if (!pending) {
						pending = scorer.score(result.output, expected, result.input, scorerContext);
						pending.catch(() => {
							if (outputIndependentCache.get(memoKey) === pending) {
								outputIndependentCache.delete(memoKey);
							}
						});
						outputIndependentCache.set(memoKey, pending);
					}
					return pending;
				}
				return scorer.score(result.output, expected, result.input, scorerContext);
			}),
		);
	}
}
