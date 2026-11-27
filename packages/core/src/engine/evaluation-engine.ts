import type {
	CostRecordRepository,
	EvalResultRepository,
	EvalRunRepository,
	ScoreRepository,
} from "@llmbench/db";
import {
	CancellationError,
	type ChatMessage,
	type EvalEvent,
	type EvalRun,
	type IProvider,
	type IScorer,
	type ProviderConfig,
	type ProviderResponse,
	type ScoreResult,
	type TestCase,
} from "@llmbench/types";
import type { CostCalculator } from "../cost/cost-calculator.js";
import type { CacheManager } from "./cache-manager.js";
import { ConcurrencyManager } from "./concurrency-manager.js";
import { EventBus } from "./event-bus.js";
import { RetryHandler } from "./retry-handler.js";
import { createScorersFromAssertions } from "./scorer-utils.js";
import { interpolate, interpolateMessages } from "./template-engine.js";

export interface EngineOptions {
	providers: Map<string, IProvider>;
	scorers: IScorer[];
	evalRunRepo: EvalRunRepository;
	evalResultRepo: EvalResultRepository;
	scoreRepo: ScoreRepository;
	costRecordRepo: CostRecordRepository;
	costCalculator: CostCalculator;
	cacheManager?: CacheManager;
}

interface CaseScorerEntry {
	scorer: IScorer;
	expected: string;
}

type PreparedCaseScorers = { ok: true; items: CaseScorerEntry[] } | { ok: false; error: unknown };

interface RunCounters {
	completedCases: number;
	failedCases: number;
	totalCost: number;
	totalTokens: number;
	uncachedCompleted: number;
	uncachedLatencySum: number;
	scoreSum: number;
	scoreCount: number;
}

interface ExecuteCaseParams {
	run: EvalRun;
	testCase: TestCase;
	providerId: string;
	provider: IProvider;
	trialIndex: number;
	totalCount: number;
	preparedScorers: PreparedCaseScorers;
	retry: RetryHandler;
	counters: RunCounters;
	outputIndependentCache: Map<string, Promise<ScoreResult>>;
	signal?: AbortSignal;
}

export class EvaluationEngine {
	private eventBus = new EventBus();
	private providers: Map<string, IProvider>;
	private scorers: IScorer[];
	private evalRunRepo: EvalRunRepository;
	private evalResultRepo: EvalResultRepository;
	private scoreRepo: ScoreRepository;
	private costRecordRepo: CostRecordRepository;
	private costCalculator: CostCalculator;
	private cacheManager?: CacheManager;
	private cacheHits = 0;

	constructor(options: EngineOptions) {
		this.providers = options.providers;
		this.scorers = options.scorers;
		this.evalRunRepo = options.evalRunRepo;
		this.evalResultRepo = options.evalResultRepo;
		this.scoreRepo = options.scoreRepo;
		this.costRecordRepo = options.costRecordRepo;
		this.costCalculator = options.costCalculator;
		this.cacheManager = options.cacheManager;
	}

	getCacheHits(): number {
		return this.cacheHits;
	}

	onEvent(handler: (event: EvalEvent) => void): () => void {
		return this.eventBus.on(handler);
	}

	async execute(run: EvalRun, testCases: TestCase[], signal?: AbortSignal): Promise<void> {
		const config = run.config;
		const concurrency = new ConcurrencyManager(config.concurrency);
		const retry = new RetryHandler(config.maxRetries);
		const rawTrials = config.trials;
		const trials =
			rawTrials !== undefined && Number.isFinite(rawTrials)
				? Math.max(1, Math.floor(rawTrials))
				: 1;
		const totalCount = testCases.length * config.providerIds.length * trials;

		await this.evalRunRepo.updateStatus(run.id, "running");

		this.eventBus.emit({
			type: "run:started",
			runId: run.id,
			totalCases: totalCount,
			timestamp: new Date().toISOString(),
		});

		const counters: RunCounters = {
			completedCases: 0,
			failedCases: 0,
			totalCost: 0,
			totalTokens: 0,
			uncachedCompleted: 0,
			uncachedLatencySum: 0,
			scoreSum: 0,
			scoreCount: 0,
		};

		const outputIndependentCache = new Map<string, Promise<ScoreResult>>();
		const tasks: Promise<void>[] = [];

		for (const testCase of testCases) {
			// Pre-create assertion scorers once per test case to avoid redundant
			// instantiation and prevent duplicate-ID SQLite UNIQUE collisions.
			const preparedScorers = this.prepareCaseScorers(testCase);

			for (const providerId of config.providerIds) {
				const provider = this.providers.get(providerId);

				for (let trialIndex = 0; trialIndex < trials; trialIndex++) {
					if (signal?.aborted) {
						continue;
					}

					if (!provider) {
						counters.failedCases++;
						this.eventBus.emit({
							type: "case:failed",
							runId: run.id,
							testCaseId: testCase.id,
							providerId,
							error: `Provider "${providerId}" not found`,
							timestamp: new Date().toISOString(),
						});
						await this.reportProgress(run.id, totalCount, counters);
						continue;
					}

					const task = concurrency.run(
						() =>
							this.executeCase({
								run,
								testCase,
								providerId,
								provider,
								trialIndex,
								totalCount,
								preparedScorers,
								retry,
								counters,
								outputIndependentCache,
								signal,
							}),
						signal,
					);

					tasks.push(task);
				}
			}
		}

		await Promise.allSettled(tasks);

		const finalStatus: "completed" | "failed" | "cancelled" = signal?.aborted
			? "cancelled"
			: counters.failedCases === totalCount && totalCount > 0
				? "failed"
				: "completed";
		await this.evalRunRepo.updateStatus(run.id, finalStatus);

		if (finalStatus === "cancelled") {
			this.eventBus.emit({
				type: "run:cancelled",
				runId: run.id,
				completedCases: counters.completedCases,
				totalCases: totalCount,
				failedCases: counters.failedCases,
				timestamp: new Date().toISOString(),
			});
		} else if (finalStatus === "completed") {
			this.eventBus.emit({
				type: "run:completed",
				runId: run.id,
				totalCases: totalCount,
				failedCases: counters.failedCases,
				avgScore: counters.scoreCount > 0 ? counters.scoreSum / counters.scoreCount : 0,
				totalCost: counters.totalCost,
				timestamp: new Date().toISOString(),
			});
		} else {
			this.eventBus.emit({
				type: "run:failed",
				runId: run.id,
				error: `All ${totalCount} cases failed`,
				timestamp: new Date().toISOString(),
			});
		}
	}

	private prepareCaseScorers(testCase: TestCase): PreparedCaseScorers {
		if (testCase.assert && testCase.assert.length > 0) {
			try {
				const assertionScorers = createScorersFromAssertions(testCase.assert);
				return {
					ok: true,
					items: testCase.assert.map((assertion, idx) => ({
						scorer: assertionScorers[idx],
						expected: assertion.value,
					})),
				};
			} catch (error) {
				return { ok: false, error };
			}
		}

		return {
			ok: true,
			items: this.scorers.map((scorer) => ({
				scorer,
				expected: testCase.expected,
			})),
		};
	}

	private resolveInputs(
		testCase: TestCase,
		context: Record<string, unknown>,
		hasContext: boolean,
	): { providerInput: string | ChatMessage[]; resolvedInput: string } {
		if (testCase.messages) {
			const providerInput = hasContext
				? interpolateMessages(testCase.messages, context)
				: testCase.messages;
			const resolvedInput =
				testCase.input.length > 0
					? hasContext
						? interpolate(testCase.input, context)
						: testCase.input
					: providerInput.map((m) => `${m.role}: ${m.content}`).join("\n");
			return { providerInput, resolvedInput };
		}

		const providerInput = hasContext ? interpolate(testCase.input, context) : testCase.input;
		return { providerInput, resolvedInput: providerInput };
	}

	private buildCallConfig(
		provider: IProvider,
		context: Record<string, unknown>,
		hasContext: boolean,
		timeoutMs: number,
	): Partial<ProviderConfig> {
		const configOverrides: Partial<ProviderConfig> = {};

		if (provider.generationConfig) {
			for (const [key, value] of Object.entries(provider.generationConfig)) {
				if (value !== undefined) {
					(configOverrides as Record<string, unknown>)[key] = value;
				}
			}
		}

		if (provider.systemMessage !== undefined && configOverrides.systemMessage === undefined) {
			configOverrides.systemMessage = provider.systemMessage;
		}
		if (provider.responseFormat !== undefined && configOverrides.responseFormat === undefined) {
			configOverrides.responseFormat = provider.responseFormat;
		}
		if (provider.tools !== undefined && configOverrides.tools === undefined) {
			configOverrides.tools = provider.tools;
		}
		if (provider.toolChoice !== undefined && configOverrides.toolChoice === undefined) {
			configOverrides.toolChoice = provider.toolChoice;
		}

		if (hasContext && configOverrides.systemMessage) {
			configOverrides.systemMessage = interpolate(configOverrides.systemMessage, context);
		}

		configOverrides.timeoutMs = timeoutMs;
		return configOverrides;
	}

	private scoreOutput(
		caseScorers: CaseScorerEntry[],
		output: string,
		input: string,
		scorerContext: Record<string, unknown>,
		testCaseId: string,
		outputIndependentCache: Map<string, Promise<ScoreResult>>,
	): Promise<ScoreResult[]> {
		return Promise.all(
			caseScorers.map(({ scorer, expected }) => {
				if (scorer.outputIndependent) {
					const memoKey = `${testCaseId}:${scorer.id}`;
					let pending = outputIndependentCache.get(memoKey);
					if (!pending) {
						pending = scorer.score(output, expected, input, scorerContext);
						pending.catch(() => {
							if (outputIndependentCache.get(memoKey) === pending) {
								outputIndependentCache.delete(memoKey);
							}
						});
						outputIndependentCache.set(memoKey, pending);
					}
					return pending;
				}
				return scorer.score(output, expected, input, scorerContext);
			}),
		);
	}

	private async executeCase(params: ExecuteCaseParams): Promise<void> {
		const {
			run,
			testCase,
			providerId,
			provider,
			trialIndex,
			totalCount,
			preparedScorers,
			retry,
			counters,
			outputIndependentCache,
			signal,
		} = params;

		if (signal?.aborted) {
			throw new CancellationError();
		}

		this.eventBus.emit({
			type: "case:started",
			runId: run.id,
			testCaseId: testCase.id,
			providerId,
			timestamp: new Date().toISOString(),
		});

		const context = testCase.context ?? {};
		const hasContext = Object.keys(context).length > 0;
		const { providerInput, resolvedInput } = this.resolveInputs(testCase, context, hasContext);
		let resultPersisted = false;

		try {
			if (!preparedScorers.ok) {
				throw preparedScorers.error;
			}

			const configOverrides = this.buildCallConfig(
				provider,
				context,
				hasContext,
				run.config.timeoutMs,
			);

			let response: ProviderResponse;
			let cached = false;

			if (this.cacheManager) {
				const cachedResponse = await this.cacheManager.get(
					providerId,
					provider.model,
					providerInput,
					configOverrides,
					trialIndex,
				);
				if (cachedResponse) {
					response = cachedResponse;
					cached = true;
					this.cacheHits++;
				} else {
					response = await retry.execute(
						() => provider.generate(providerInput, { ...configOverrides, signal }),
						signal,
					);
					if (response.error) {
						throw new Error(response.error);
					}
					await this.cacheManager.set(
						providerId,
						provider.model,
						providerInput,
						configOverrides,
						response,
						trialIndex,
					);
				}
			} else {
				response = await retry.execute(
					() => provider.generate(providerInput, { ...configOverrides, signal }),
					signal,
				);
				if (response.error) {
					throw new Error(response.error);
				}
			}

			// Compute scores BEFORE persisting the result row so scorer failures
			// cleanly fall into the catch block and insert a single failed row.
			const scorerContext = {
				...testCase.context,
				toolCalls: response.toolCalls,
			};
			const scores = await this.scoreOutput(
				preparedScorers.items,
				response.output,
				resolvedInput,
				scorerContext,
				testCase.id,
				outputIndependentCache,
			);

			const cost = cached
				? { inputCost: 0, outputCost: 0, totalCost: 0 }
				: this.costCalculator.calculate(provider.model, provider.type, response.tokenUsage);

			const result = await this.evalResultRepo.create({
				runId: run.id,
				testCaseId: testCase.id,
				providerId,
				trialIndex,
				input: resolvedInput,
				output: response.output,
				expected: testCase.expected,
				latencyMs: response.latencyMs,
				timeToFirstTokenMs: response.timeToFirstTokenMs,
				inputTokens: response.tokenUsage.inputTokens,
				outputTokens: response.tokenUsage.outputTokens,
				totalTokens: response.tokenUsage.totalTokens,
				cost: cost.totalCost,
				toolCalls: response.toolCalls,
			});
			resultPersisted = true;

			await this.scoreRepo.createMany(result.id, scores);

			if (!cached) {
				await this.costRecordRepo.create({
					runId: run.id,
					providerId,
					model: provider.model,
					inputTokens: response.tokenUsage.inputTokens,
					outputTokens: response.tokenUsage.outputTokens,
					totalTokens: response.tokenUsage.totalTokens,
					inputCost: cost.inputCost,
					outputCost: cost.outputCost,
					totalCost: cost.totalCost,
				});
			}

			counters.completedCases++;
			counters.totalCost += cost.totalCost;
			counters.totalTokens += response.tokenUsage.totalTokens;
			if (!cached) {
				counters.uncachedCompleted++;
				counters.uncachedLatencySum += response.latencyMs;
			}
			for (const score of scores) {
				counters.scoreSum += score.value;
				counters.scoreCount++;
			}

			this.eventBus.emit({
				type: "case:completed",
				runId: run.id,
				testCaseId: testCase.id,
				providerId,
				latencyMs: response.latencyMs,
				timeToFirstTokenMs: response.timeToFirstTokenMs,
				cached,
				scores: scores.map((s) => ({
					scorerName: s.scorerName,
					value: s.value,
				})),
				timestamp: new Date().toISOString(),
			});
		} catch (error) {
			if (error instanceof CancellationError) {
				return;
			}

			counters.failedCases++;
			const errorMessage = error instanceof Error ? error.message : String(error);

			if (!resultPersisted) {
				await this.evalResultRepo.create({
					runId: run.id,
					testCaseId: testCase.id,
					providerId,
					trialIndex,
					input: resolvedInput,
					output: "",
					expected: testCase.expected,
					error: errorMessage,
					latencyMs: 0,
					inputTokens: 0,
					outputTokens: 0,
					totalTokens: 0,
				});
			}

			this.eventBus.emit({
				type: "case:failed",
				runId: run.id,
				testCaseId: testCase.id,
				providerId,
				error: errorMessage,
				timestamp: new Date().toISOString(),
			});
		}

		await this.reportProgress(run.id, totalCount, counters);
	}

	private async reportProgress(
		runId: string,
		totalCount: number,
		counters: RunCounters,
	): Promise<void> {
		const avgLatencyMs =
			counters.uncachedCompleted > 0
				? counters.uncachedLatencySum / counters.uncachedCompleted
				: counters.completedCases > 0
					? 0
					: undefined;

		this.eventBus.emit({
			type: "run:progress",
			runId,
			completedCases: counters.completedCases,
			totalCases: totalCount,
			failedCases: counters.failedCases,
			timestamp: new Date().toISOString(),
		});

		await this.evalRunRepo.updateProgress(runId, {
			completedCases: counters.completedCases,
			failedCases: counters.failedCases,
			totalCost: counters.totalCost,
			totalTokens: counters.totalTokens,
			avgLatencyMs,
		});
	}
}
