import type { LLMBenchDB } from "@llmbench/db";
import {
	CacheRepository,
	CostRecordRepository,
	closeDB,
	createDB,
	createInMemoryDB,
	DatasetRepository,
	EvalResultRepository,
	EvalRunRepository,
	EventRepository,
	initializeDB,
	ProjectRepository,
	ProviderRepository,
	ScoreRepository,
	sanitizeProviderConfig,
	TestCaseRepository,
} from "@llmbench/db";
import type {
	ChatMessage,
	EvalEvent,
	EvalResult,
	EvalRun,
	IProvider,
	LatencyPercentiles,
	PassAtKMetrics,
	ProviderConfig,
	ScoreResult,
	ScorerConfig,
	TestCaseAssertion,
} from "@llmbench/types";
import { CostCalculator } from "../cost/cost-calculator.js";
import { CacheManager } from "../engine/cache-manager.js";
import { EvaluationEngine } from "../engine/evaluation-engine.js";
import { EventPersister } from "../engine/event-persister.js";
import { computeLatencyPercentiles, computeRunPassAtK } from "../engine/statistics.js";
import type { CustomGenerateFn } from "../providers/custom-provider.js";
import { createProvider } from "../providers/index.js";
import { computeScorerAverages } from "../scorers/averages.js";
import type { CreateScorerOptions } from "../scorers/index.js";
import { createScorer } from "../scorers/index.js";

export type { CustomGenerateFn } from "../providers/custom-provider.js";

// ── Types ────────────────────────────────────────────────────────────

/** Simplified test case — no id, datasetId, orderIndex. */
export interface SimpleTestCase {
	input: string;
	expected?: string;
	messages?: ChatMessage[];
	context?: Record<string, unknown>;
	tags?: string[];
	/** Per-test-case assertions. When present, these override global scorers for this case. */
	assert?: TestCaseAssertion[];
}

/** Full options for evaluate(). */
export interface EvaluateOptions {
	testCases: SimpleTestCase[];
	providers: ProviderConfig[];
	/** Defaults to [exact-match] if undefined; [] = no scoring. */
	scorers?: ScorerConfig[];
	onEvent?: (event: EvalEvent) => void;
	concurrency?: number;
	maxRetries?: number;
	timeoutMs?: number;
	/** Number of repeated trials per (testCase, provider) pair for pass@k / pass^k. Defaults to 1. */
	trials?: number;
	/** Score threshold (0-1) above which a trial counts as passing for pass@k. Defaults to 0.5. */
	passThreshold?: number;
	/** Pre-existing DB handle. Caller manages initialization and lifecycle. */
	db?: LLMBenchDB;
	/** Create/open a DB at this path. Ignored when `db` is provided. Omit both for in-memory. */
	dbPath?: string;
	projectName?: string;
	datasetName?: string;
	/** For type:"custom" providers. */
	customProviders?: Map<string, CustomGenerateFn>;
	/** Options for scorers that need external dependencies (llm-judge, RAG scorers, embedding-similarity). */
	scorerOptions?: CreateScorerOptions;
	/** Enable response caching. Only effective with a persistent DB. */
	cache?: { ttlHours?: number };
	/** AbortSignal for cooperative cancellation. */
	signal?: AbortSignal;
}

/** Quick eval options — single prompt. */
export interface EvaluateQuickOptions {
	prompt: string;
	expected?: string;
	providers: ProviderConfig[];
	scorers?: ScorerConfig[];
	onEvent?: (event: EvalEvent) => void;
	concurrency?: number;
	maxRetries?: number;
	timeoutMs?: number;
	trials?: number;
	passThreshold?: number;
	db?: LLMBenchDB;
	dbPath?: string;
	projectName?: string;
	datasetName?: string;
	customProviders?: Map<string, CustomGenerateFn>;
	/** Options for scorers that need external dependencies (llm-judge, RAG scorers, embedding-similarity). */
	scorerOptions?: CreateScorerOptions;
	cache?: { ttlHours?: number };
	/** AbortSignal for cooperative cancellation. */
	signal?: AbortSignal;
}

/** Result with scores paired together. */
export interface ResultWithScores {
	result: EvalResult;
	scores: ScoreResult[];
}

/** Summary stats. */
export interface EvaluateSummary {
	totalCases: number;
	completedCases: number;
	failedCases: number;
	totalCost: number;
	totalTokens: number;
	avgLatencyMs: number;
	durationMs: number;
	latencyPercentiles?: LatencyPercentiles;
	ttftPercentiles?: LatencyPercentiles;
	passAtK?: PassAtKMetrics;
}

/** Return value from evaluate(). */
export interface EvaluateResult {
	status: "completed" | "failed" | "cancelled";
	run: EvalRun;
	results: ResultWithScores[];
	scoresByResultId: Record<string, ScoreResult[]>;
	summary: EvaluateSummary;
	scorerAverages: Record<string, number>;
}

// ── Helpers ──────────────────────────────────────────────────────────

const DEFAULT_SCORER_CONFIGS: ScorerConfig[] = [
	{ id: "exact-match", name: "Exact Match", type: "exact-match" },
];

function resolveDB(options: { db?: LLMBenchDB; dbPath?: string }): LLMBenchDB {
	if (options.db) return options.db;
	const db = options.dbPath ? createDB(options.dbPath) : createInMemoryDB();
	initializeDB(db);
	return db;
}

// ── evaluate() ───────────────────────────────────────────────────────

export async function evaluate(options: EvaluateOptions): Promise<EvaluateResult> {
	const startTime = performance.now();

	// 1. Validate inputs
	if (!options.testCases || options.testCases.length === 0) {
		throw new Error("testCases must not be empty");
	}
	if (!options.providers || options.providers.length === 0) {
		throw new Error("providers must not be empty");
	}

	for (const pc of options.providers) {
		if (pc.type === "custom" && !options.customProviders?.has(pc.name)) {
			throw new Error(
				`Custom provider "${pc.name}" requires a matching entry in customProviders map`,
			);
		}
	}

	// 2. Resolve DB (track ownership so we close internally-opened handles)
	const ownsDb = !options.db;
	const db = resolveDB(options);

	try {
		// 3. Instantiate repositories
		const projectRepo = new ProjectRepository(db);
		const datasetRepo = new DatasetRepository(db);
		const testCaseRepo = new TestCaseRepository(db);
		const providerRepo = new ProviderRepository(db);
		const evalRunRepo = new EvalRunRepository(db);
		const evalResultRepo = new EvalResultRepository(db);
		const scoreRepo = new ScoreRepository(db);
		const costRecordRepo = new CostRecordRepository(db);

		// 4. Reuse existing project by name (keeps provider IDs & cache keys stable across runs)
		const projectName = options.projectName ?? "sdk-eval";
		const existingProjects = await projectRepo.findAll();
		const project =
			existingProjects.find((p) => p.name === projectName) ??
			(await projectRepo.create({ name: projectName }));

		// 5. Create dataset (incrementing version if name already exists in project) + test cases
		const datasetName = options.datasetName ?? "sdk-dataset";
		const existingDatasets = await datasetRepo.findByNameInProject(project.id, datasetName);
		const nextVersion = existingDatasets.length > 0 ? existingDatasets[0].version + 1 : 1;
		const dataset = await datasetRepo.create({
			projectId: project.id,
			name: datasetName,
			version: nextVersion,
		});

		const testCases = await testCaseRepo.createMany(
			options.testCases.map((tc, i) => ({
				datasetId: dataset.id,
				input: tc.input,
				expected: tc.expected ?? "",
				messages: tc.messages,
				context: tc.context,
				tags: tc.tags,
				assert: tc.assert,
				orderIndex: i,
			})),
		);

		// 6. Create provider records + provider instances
		const providerMap = new Map<string, IProvider>();
		const providerIds: string[] = [];

		for (const pc of options.providers) {
			let provRecord = await providerRepo.findByProjectAndName(project.id, pc.name);
			if (!provRecord) {
				provRecord = await providerRepo.create({
					projectId: project.id,
					type: pc.type,
					name: pc.name,
					model: pc.model,
					config: sanitizeProviderConfig(pc),
				});
			}

			const customFn = pc.type === "custom" ? options.customProviders?.get(pc.name) : undefined;
			const provider = createProvider(pc, customFn);
			providerMap.set(provRecord.id, provider);
			providerIds.push(provRecord.id);
		}

		// 7. Create scorers
		const scorerConfigs = options.scorers === undefined ? DEFAULT_SCORER_CONFIGS : options.scorers;
		const scorers = scorerConfigs.map((sc) => createScorer(sc, options.scorerOptions));

		// 8. Create EvalRun
		const concurrency = options.concurrency ?? 5;
		const maxRetries = options.maxRetries ?? 3;
		const timeoutMs = options.timeoutMs ?? 30000;
		const rawTrials = options.trials;
		const trials =
			rawTrials !== undefined && Number.isFinite(rawTrials)
				? Math.max(1, Math.floor(rawTrials))
				: 1;
		const totalCases = testCases.length * providerIds.length * trials;

		const run = await evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds,
				scorerConfigs,
				concurrency,
				maxRetries,
				timeoutMs,
				...(options.trials !== undefined ? { trials } : {}),
				...(options.passThreshold !== undefined ? { passThreshold: options.passThreshold } : {}),
			},
			totalCases,
		});

		// 9. Set up cache (if requested)
		let cacheManager: CacheManager | undefined;
		if (options.cache) {
			const cacheRepo = new CacheRepository(db);
			await cacheRepo.deleteExpired();
			cacheManager = new CacheManager(cacheRepo, { ttlHours: options.cache.ttlHours });
		}

		// 10. Construct engine
		const engine = new EvaluationEngine({
			providers: providerMap,
			scorers,
			evalRunRepo,
			evalResultRepo,
			scoreRepo,
			costRecordRepo,
			costCalculator: new CostCalculator(),
			cacheManager,
		});

		// 11. Wire onEvent
		if (options.onEvent) {
			engine.onEvent(options.onEvent);
		}

		// 11b. Wire event persistence for persistent DBs (not in-memory)
		if (options.dbPath || options.db) {
			const eventRepo = new EventRepository(db);
			const persister = new EventPersister(eventRepo);
			engine.onEvent(persister.handler());
		}

		// 12. Execute
		await engine.execute(run, testCases, options.signal);

		// 13. Query results (single batch query — no N+1)
		const finalRun = await evalRunRepo.findById(run.id);
		if (!finalRun) {
			throw new Error("Run not found after execution");
		}

		const evalResults = await evalResultRepo.findByRunId(run.id);
		const scoresByResultId = await scoreRepo.findByRunId(run.id);

		const resultsWithScores: ResultWithScores[] = evalResults.map((result) => ({
			result,
			scores: scoresByResultId[result.id] ?? [],
		}));

		// 14. Compute summary + scorer averages + percentiles + pass@k
		const durationMs = Math.round(performance.now() - startTime);
		const scorerAverages = computeScorerAverages(scoresByResultId);

		const nonErrorResults = evalResults.filter((r) => !r.error);
		const latencyPercentiles = computeLatencyPercentiles(nonErrorResults.map((r) => r.latencyMs));
		const ttftValues = nonErrorResults
			.map((r) => r.timeToFirstTokenMs)
			.filter((v): v is number => v !== undefined);
		const ttftPercentiles = computeLatencyPercentiles(ttftValues);
		const passAtK =
			trials > 1
				? computeRunPassAtK(evalResults, scoresByResultId, {
						passThreshold: options.passThreshold,
					})
				: undefined;

		const status: "completed" | "failed" | "cancelled" =
			finalRun.status === "completed" ||
			finalRun.status === "failed" ||
			finalRun.status === "cancelled"
				? finalRun.status
				: "failed";

		const summary: EvaluateSummary = {
			totalCases: finalRun.totalCases,
			completedCases: finalRun.completedCases,
			failedCases: finalRun.failedCases,
			totalCost: finalRun.totalCost ?? 0,
			totalTokens: finalRun.totalTokens ?? 0,
			avgLatencyMs: finalRun.avgLatencyMs ?? 0,
			durationMs,
			...(latencyPercentiles ? { latencyPercentiles } : {}),
			...(ttftPercentiles ? { ttftPercentiles } : {}),
			...(passAtK ? { passAtK } : {}),
		};

		return {
			status,
			run: finalRun,
			results: resultsWithScores,
			scoresByResultId,
			summary,
			scorerAverages,
		};
	} finally {
		if (ownsDb) {
			closeDB(db);
		}
	}
}

// ── evaluateQuick() ──────────────────────────────────────────────────

export async function evaluateQuick(options: EvaluateQuickOptions): Promise<EvaluateResult> {
	const hasExpected = options.expected !== undefined;

	const testCases: SimpleTestCase[] = [{ input: options.prompt, expected: options.expected }];

	// If no expected provided and no explicit scorers, skip scoring
	const scorers =
		options.scorers !== undefined
			? options.scorers
			: hasExpected
				? undefined // use default (exact-match)
				: []; // no scoring

	return evaluate({
		testCases,
		providers: options.providers,
		scorers,
		onEvent: options.onEvent,
		concurrency: options.concurrency,
		maxRetries: options.maxRetries,
		timeoutMs: options.timeoutMs,
		trials: options.trials,
		passThreshold: options.passThreshold,
		db: options.db,
		dbPath: options.dbPath,
		projectName: options.projectName,
		datasetName: options.datasetName,
		customProviders: options.customProviders,
		scorerOptions: options.scorerOptions,
		cache: options.cache,
		signal: options.signal,
	});
}
