import {
	createInMemoryDB,
	DatasetRepository,
	EvalResultRepository,
	EvalRunRepository,
	initializeDB,
	ProjectRepository,
	ProviderRepository,
	ScoreRepository,
	TestCaseRepository,
} from "@llmbench/db";
import { describe, expect, it, vi } from "vitest";
import { RunComparator } from "../comparison/run-comparator.js";

function setupDB() {
	const db = createInMemoryDB();
	initializeDB(db);
	return {
		db,
		projectRepo: new ProjectRepository(db),
		datasetRepo: new DatasetRepository(db),
		testCaseRepo: new TestCaseRepository(db),
		providerRepo: new ProviderRepository(db),
		evalRunRepo: new EvalRunRepository(db),
		evalResultRepo: new EvalResultRepository(db),
		scoreRepo: new ScoreRepository(db),
	};
}

describe("RunComparator", () => {
	it("should detect regressions per provider in multi-provider runs and include providerId", async () => {
		const repos = setupDB();
		const project = await repos.projectRepo.create({ name: "Compare Project" });
		const dataset = await repos.datasetRepo.create({ projectId: project.id, name: "DS" });
		const tc1 = await repos.testCaseRepo.create({
			datasetId: dataset.id,
			input: "Q1",
			expected: "A1",
		});

		const prov1 = await repos.providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "ModelA",
			model: "model-a",
		});
		const prov2 = await repos.providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "ModelB",
			model: "model-b",
		});

		const baseConfig = {
			providerIds: [prov1.id, prov2.id],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 5000,
		};

		const runA = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: baseConfig,
			totalCases: 2,
		});
		await repos.evalRunRepo.updateProgress(runA.id, {
			completedCases: 2,
			totalCost: 0.1,
			avgLatencyMs: 150,
		});

		const runB = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: baseConfig,
			totalCases: 2,
		});
		await repos.evalRunRepo.updateProgress(runB.id, {
			completedCases: 2,
			totalCost: 0.12,
			avgLatencyMs: 250,
		});

		// Run A: prov1 scores 1.0 (100ms), prov2 scores 0.8 (200ms)
		const rA1 = await repos.evalResultRepo.create({
			runId: runA.id,
			testCaseId: tc1.id,
			providerId: prov1.id,
			input: "Q1",
			output: "A1",
			expected: "A1",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		const rA2 = await repos.evalResultRepo.create({
			runId: runA.id,
			testCaseId: tc1.id,
			providerId: prov2.id,
			input: "Q1",
			output: "A1",
			expected: "A1",
			latencyMs: 200,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		await repos.scoreRepo.create(rA1.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
		});
		await repos.scoreRepo.create(rA2.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 0.8,
		});

		// Run B: prov1 regresses to 0.5 (200ms), prov2 improves to 0.9 (300ms)
		const rB1 = await repos.evalResultRepo.create({
			runId: runB.id,
			testCaseId: tc1.id,
			providerId: prov1.id,
			input: "Q1",
			output: "partial",
			expected: "A1",
			latencyMs: 200,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		const rB2 = await repos.evalResultRepo.create({
			runId: runB.id,
			testCaseId: tc1.id,
			providerId: prov2.id,
			input: "Q1",
			output: "A1",
			expected: "A1",
			latencyMs: 300,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		await repos.scoreRepo.create(rB1.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 0.5,
		});
		await repos.scoreRepo.create(rB2.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 0.9,
		});

		// Verify batch score query is used (no N+1 findByResultId calls)
		const findByResultIdSpy = vi.spyOn(repos.scoreRepo, "findByResultId");
		const findByRunIdSpy = vi.spyOn(repos.scoreRepo, "findByRunId");

		const comparator = new RunComparator(repos.evalRunRepo, repos.evalResultRepo, repos.scoreRepo);
		const comparison = await comparator.compare(runA.id, runB.id);

		expect(findByResultIdSpy).not.toHaveBeenCalled();
		expect(findByRunIdSpy).toHaveBeenCalledTimes(2);

		// Only prov1 regressed (1.0 -> 0.5, delta -0.5, high)
		expect(comparison.regressions).toHaveLength(1);
		expect(comparison.regressions[0]).toMatchObject({
			testCaseId: tc1.id,
			providerId: prov1.id,
			scorerName: "Exact Match",
			scoreA: 1.0,
			scoreB: 0.5,
			delta: -0.5,
			severity: "high",
		});

		// Latency percentiles populated from non-error results
		expect(comparison.latencyComparison.p50LatencyA).toBeCloseTo(150, 6);
		expect(comparison.latencyComparison.p95LatencyA).toBeCloseTo(195, 6);
		expect(comparison.latencyComparison.p50LatencyB).toBeCloseTo(250, 6);
		expect(comparison.latencyComparison.p95LatencyB).toBeCloseTo(295, 6);
	});

	it("should support single-provider cross-provider comparisons without losing matches", async () => {
		const repos = setupDB();
		const project = await repos.projectRepo.create({ name: "Cross Provider" });
		const dataset = await repos.datasetRepo.create({ projectId: project.id, name: "DS" });
		const tc1 = await repos.testCaseRepo.create({
			datasetId: dataset.id,
			input: "Q1",
			expected: "A1",
		});

		const provGpt = await repos.providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "GPT",
			model: "gpt",
		});
		const provClaude = await repos.providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "Claude",
			model: "claude",
		});

		const runA = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provGpt.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 5000,
			},
			totalCases: 1,
		});
		const runB = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provClaude.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 5000,
			},
			totalCases: 1,
		});

		const rA = await repos.evalResultRepo.create({
			runId: runA.id,
			testCaseId: tc1.id,
			providerId: provGpt.id,
			input: "Q1",
			output: "A1",
			expected: "A1",
			latencyMs: 100,
			inputTokens: 1,
			outputTokens: 1,
			totalTokens: 2,
		});
		const rB = await repos.evalResultRepo.create({
			runId: runB.id,
			testCaseId: tc1.id,
			providerId: provClaude.id,
			input: "Q1",
			output: "wrong",
			expected: "A1",
			latencyMs: 120,
			inputTokens: 1,
			outputTokens: 1,
			totalTokens: 2,
		});

		await repos.scoreRepo.create(rA.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
		});
		await repos.scoreRepo.create(rB.id, {
			scorerId: "exact",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 0.7,
		});

		const comparator = new RunComparator(repos.evalRunRepo, repos.evalResultRepo, repos.scoreRepo);
		const comparison = await comparator.compare(runA.id, runB.id);

		expect(comparison.regressions).toHaveLength(1);
		expect(comparison.regressions[0].testCaseId).toBe(tc1.id);
		expect(comparison.regressions[0].providerId).toBe(provGpt.id);
		expect(comparison.regressions[0].delta).toBeCloseTo(-0.3, 6);
	});

	it("should aggregate multi-trial scores per group so permuted trials produce 0 regressions and genuine regressions emit once", async () => {
		const repos = setupDB();
		const project = await repos.projectRepo.create({ name: "Multi-Trial Project" });
		const dataset = await repos.datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcPermuted = await repos.testCaseRepo.create({
			datasetId: dataset.id,
			input: "Q-permuted",
			expected: "A1",
		});
		const tcRegressed = await repos.testCaseRepo.create({
			datasetId: dataset.id,
			input: "Q-regressed",
			expected: "A2",
		});

		const prov = await repos.providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "ModelA",
			model: "model-a",
		});

		const baseConfig = {
			providerIds: [prov.id],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 5000,
			trials: 3,
		};

		const runA = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: baseConfig,
			totalCases: 6,
		});
		const runB = await repos.evalRunRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: baseConfig,
			totalCases: 6,
		});

		const insertTrials = async (runId: string, testCaseId: string, values: number[]) => {
			for (let trialIndex = 0; trialIndex < values.length; trialIndex++) {
				const res = await repos.evalResultRepo.create({
					runId,
					testCaseId,
					providerId: prov.id,
					trialIndex,
					input: "Q",
					output: values[trialIndex] === 1 ? "A" : "wrong",
					expected: "A",
					latencyMs: 50,
					inputTokens: 1,
					outputTokens: 1,
					totalTokens: 2,
				});
				await repos.scoreRepo.create(res.id, {
					scorerId: "exact",
					scorerName: "Exact Match",
					scorerType: "exact-match",
					value: values[trialIndex],
				});
			}
		};

		// Identical pass rate (2/3) in permuted trial order: [1, 1, 0] vs [0, 1, 1] -> 0 regressions
		await insertTrials(runA.id, tcPermuted.id, [1, 1, 0]);
		await insertTrials(runB.id, tcPermuted.id, [0, 1, 1]);

		// Genuine regression across trials: [1, 1, 1] (mean 1.0) vs [0, 1, 0] (mean 1/3) -> 1 regression
		await insertTrials(runA.id, tcRegressed.id, [1, 1, 1]);
		await insertTrials(runB.id, tcRegressed.id, [0, 1, 0]);

		const comparator = new RunComparator(repos.evalRunRepo, repos.evalResultRepo, repos.scoreRepo);
		const comparison = await comparator.compare(runA.id, runB.id);

		expect(comparison.regressions).toHaveLength(1);
		expect(comparison.regressions[0].testCaseId).toBe(tcRegressed.id);
		expect(comparison.regressions[0].providerId).toBe(prov.id);
		expect(comparison.regressions[0].scorerName).toBe("Exact Match");
		expect(comparison.regressions[0].scoreA).toBeCloseTo(1, 6);
		expect(comparison.regressions[0].scoreB).toBeCloseTo(1 / 3, 6);
		expect(comparison.regressions[0].delta).toBeCloseTo(-2 / 3, 6);
		expect(comparison.regressions[0].severity).toBe("high");
	});
});
