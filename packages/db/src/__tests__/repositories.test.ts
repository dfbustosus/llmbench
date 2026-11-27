import type { ProviderConfig } from "@llmbench/types";
import { beforeEach, describe, expect, it } from "vitest";
import type { LLMBenchDB } from "../client.js";
import { closeDB, createInMemoryDB, initializeDB } from "../client.js";
import { CacheRepository } from "../repositories/cache-repository.js";
import { CostRecordRepository } from "../repositories/cost-record-repository.js";
import { DatasetRepository } from "../repositories/dataset-repository.js";
import { EvalResultRepository } from "../repositories/eval-result-repository.js";
import { EvalRunRepository } from "../repositories/eval-run-repository.js";
import { EventRepository } from "../repositories/event-repository.js";
import { ProjectRepository } from "../repositories/project-repository.js";
import { ProviderRepository } from "../repositories/provider-repository.js";
import { ScoreRepository } from "../repositories/score-repository.js";
import { TestCaseRepository } from "../repositories/test-case-repository.js";
import { sanitizeProviderConfig } from "../sanitize.js";

let db: LLMBenchDB;

beforeEach(() => {
	db = createInMemoryDB();
	initializeDB(db);
});

describe("ProjectRepository", () => {
	it("should create and find a project", async () => {
		const repo = new ProjectRepository(db);
		const project = await repo.create({ name: "Test Project", description: "A test" });

		expect(project.name).toBe("Test Project");
		expect(project.description).toBe("A test");
		expect(project.id).toBeDefined();

		const found = await repo.findById(project.id);
		expect(found).toEqual(project);
	});

	it("should list all projects", async () => {
		const repo = new ProjectRepository(db);
		await repo.create({ name: "Project 1" });
		await repo.create({ name: "Project 2" });

		const all = await repo.findAll();
		expect(all).toHaveLength(2);
	});

	it("should update a project", async () => {
		const repo = new ProjectRepository(db);
		const project = await repo.create({ name: "Old Name" });
		const updated = await repo.update(project.id, { name: "New Name" });

		expect(updated?.name).toBe("New Name");
	});

	it("should delete a project", async () => {
		const repo = new ProjectRepository(db);
		const project = await repo.create({ name: "To Delete" });

		const deleted = await repo.delete(project.id);
		expect(deleted).toBe(true);

		const found = await repo.findById(project.id);
		expect(found).toBeNull();
	});
});

describe("DatasetRepository", () => {
	it("should create and find a dataset", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new DatasetRepository(db);

		const dataset = await repo.create({
			projectId: project.id,
			name: "My Dataset",
			description: "Test dataset",
		});

		expect(dataset.name).toBe("My Dataset");
		expect(dataset.projectId).toBe(project.id);

		const found = await repo.findById(dataset.id);
		expect(found).toEqual(dataset);
	});

	it("should find datasets by project", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new DatasetRepository(db);

		await repo.create({ projectId: project.id, name: "Dataset 1" });
		await repo.create({ projectId: project.id, name: "Dataset 2" });

		const datasets = await repo.findByProjectId(project.id);
		expect(datasets).toHaveLength(2);
	});

	it("should create dataset with contentHash and custom version", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new DatasetRepository(db);

		const dataset = await repo.create({
			projectId: project.id,
			name: "Versioned DS",
			contentHash: "abc123hash",
			version: 3,
		});

		expect(dataset.contentHash).toBe("abc123hash");
		expect(dataset.version).toBe(3);

		const found = await repo.findById(dataset.id);
		expect(found?.contentHash).toBe("abc123hash");
		expect(found?.version).toBe(3);
	});

	it("should update dataset with contentHash", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new DatasetRepository(db);

		const dataset = await repo.create({ projectId: project.id, name: "DS" });
		expect(dataset.contentHash).toBeUndefined();

		const updated = await repo.update(dataset.id, { contentHash: "newhash456" });
		expect(updated?.contentHash).toBe("newhash456");
	});

	it("should find datasets by name in project sorted by version DESC", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new DatasetRepository(db);

		await repo.create({ projectId: project.id, name: "Same Name", version: 1, contentHash: "h1" });
		await repo.create({ projectId: project.id, name: "Same Name", version: 3, contentHash: "h3" });
		await repo.create({ projectId: project.id, name: "Same Name", version: 2, contentHash: "h2" });
		await repo.create({ projectId: project.id, name: "Other", version: 1, contentHash: "h4" });

		const results = await repo.findByNameInProject(project.id, "Same Name");
		expect(results).toHaveLength(3);
		expect(results[0].version).toBe(3);
		expect(results[1].version).toBe(2);
		expect(results[2].version).toBe(1);
	});
});

describe("TestCaseRepository", () => {
	it("should create and find test cases", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const repo = new TestCaseRepository(db);

		const tc = await repo.create({
			datasetId: dataset.id,
			input: "What is 2+2?",
			expected: "4",
			tags: ["math"],
		});

		expect(tc.input).toBe("What is 2+2?");
		expect(tc.tags).toEqual(["math"]);

		const found = await repo.findByDatasetId(dataset.id);
		expect(found).toHaveLength(1);
		expect(found[0].input).toBe("What is 2+2?");
	});

	it("should create many test cases", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const repo = new TestCaseRepository(db);

		const cases = await repo.createMany([
			{ datasetId: dataset.id, input: "Q1", expected: "A1" },
			{ datasetId: dataset.id, input: "Q2", expected: "A2" },
			{ datasetId: dataset.id, input: "Q3", expected: "A3" },
		]);

		expect(cases).toHaveLength(3);
		expect(cases[0].orderIndex).toBe(0);
		expect(cases[2].orderIndex).toBe(2);
	});
});

describe("ProviderRepository", () => {
	it("should create and find providers", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const repo = new ProviderRepository(db);

		const provider = await repo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT-4",
			model: "gpt-4",
			config: { temperature: 0.7 },
		});

		expect(provider.type).toBe("openai");
		expect(provider.model).toBe("gpt-4");

		const found = await repo.findById(provider.id);
		expect(found?.config).toEqual({ temperature: 0.7 });
	});
});

describe("EvalRunRepository", () => {
	it("should create and update run status", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const repo = new EvalRunRepository(db);

		const run = await repo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: ["p1"],
				scorerConfigs: [],
				concurrency: 5,
				maxRetries: 3,
				timeoutMs: 30000,
			},
			totalCases: 10,
		});

		expect(run.status).toBe("pending");

		await repo.updateStatus(run.id, "running");
		const updated = await repo.findById(run.id);
		expect(updated?.status).toBe("running");

		await repo.updateProgress(run.id, { completedCases: 5, totalCost: 0.05 });
		const progressed = await repo.findById(run.id);
		expect(progressed?.completedCases).toBe(5);
		expect(progressed?.totalCost).toBe(0.05);
	});

	it("should create run with datasetVersion", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const repo = new EvalRunRepository(db);

		const run = await repo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: ["p1"],
				scorerConfigs: [],
				concurrency: 5,
				maxRetries: 3,
				timeoutMs: 30000,
			},
			totalCases: 10,
			datasetVersion: 3,
		});

		expect(run.datasetVersion).toBe(3);

		const found = await repo.findById(run.id);
		expect(found?.datasetVersion).toBe(3);
	});
});

describe("EvalResultRepository", () => {
	it("should create and find results", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT-4",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const repo = new EvalResultRepository(db);

		const result = await repo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 150,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
			cost: 0.001,
		});

		expect(result.output).toBe("A");
		expect(result.latencyMs).toBe(150);

		const found = await repo.findByRunId(run.id);
		expect(found).toHaveLength(1);
	});
});

describe("ScoreRepository", () => {
	it("should create and find scores", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT-4",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);
		const result = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});

		const repo = new ScoreRepository(db);
		await repo.create(result.id, {
			scorerId: "exact-match",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
			reason: "Output matches expected",
		});

		const found = await repo.findByResultId(result.id);
		expect(found).toHaveLength(1);
		expect(found[0].value).toBe(1.0);
		expect(found[0].scorerName).toBe("Exact Match");
	});

	it("should find scores by run ID grouped by result ID", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc1 = await tcRepo.create({ datasetId: dataset.id, input: "Q1", expected: "A1" });
		const tc2 = await tcRepo.create({ datasetId: dataset.id, input: "Q2", expected: "A2" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT-4",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 2,
		});
		const resultRepo = new EvalResultRepository(db);
		const result1 = await resultRepo.create({
			runId: run.id,
			testCaseId: tc1.id,
			providerId: provider.id,
			input: "Q1",
			output: "A1",
			expected: "A1",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		const result2 = await resultRepo.create({
			runId: run.id,
			testCaseId: tc2.id,
			providerId: provider.id,
			input: "Q2",
			output: "wrong",
			expected: "A2",
			latencyMs: 120,
			inputTokens: 12,
			outputTokens: 6,
			totalTokens: 18,
		});

		const repo = new ScoreRepository(db);
		await repo.create(result1.id, {
			scorerId: "exact-match",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
		});
		await repo.create(result1.id, {
			scorerId: "contains",
			scorerName: "Contains",
			scorerType: "contains",
			value: 1.0,
		});
		await repo.create(result2.id, {
			scorerId: "exact-match",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 0.0,
		});

		const scoresByResult = await repo.findByRunId(run.id);

		expect(Object.keys(scoresByResult)).toHaveLength(2);
		expect(scoresByResult[result1.id]).toHaveLength(2);
		expect(scoresByResult[result2.id]).toHaveLength(1);
		expect(scoresByResult[result1.id][0].scorerName).toBe("Exact Match");
		expect(scoresByResult[result2.id][0].value).toBe(0.0);
	});

	it("should return empty object when no scores exist for run", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: ["p1"],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 0,
		});

		const repo = new ScoreRepository(db);
		const scoresByResult = await repo.findByRunId(run.id);

		expect(Object.keys(scoresByResult)).toHaveLength(0);
	});

	it("should bulk create scores via createMany()", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "P",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);
		const result = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});

		const scoreRepo = new ScoreRepository(db);
		await scoreRepo.createMany(result.id, [
			{ scorerId: "exact-match", scorerName: "Exact", scorerType: "exact-match", value: 1.0 },
			{ scorerId: "contains", scorerName: "Contains", scorerType: "contains", value: 1.0 },
		]);

		const scores = await scoreRepo.findByResultId(result.id);
		expect(scores).toHaveLength(2);
	});

	it("should delete scores by run ID", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "P",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);
		const result = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		const scoreRepo = new ScoreRepository(db);
		await scoreRepo.create(result.id, {
			scorerId: "exact-match",
			scorerName: "Exact",
			scorerType: "exact-match",
			value: 1.0,
		});

		const deleted = await scoreRepo.deleteByRunId(run.id);
		expect(deleted).toBe(1);

		const remaining = await scoreRepo.findByResultId(result.id);
		expect(remaining).toHaveLength(0);
	});
});

describe("CostRecordRepository", () => {
	it("should create and find cost records", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT-4",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});

		const repo = new CostRecordRepository(db);
		await repo.create({
			runId: run.id,
			providerId: provider.id,
			model: "gpt-4",
			inputTokens: 1000,
			outputTokens: 500,
			totalTokens: 1500,
			inputCost: 0.03,
			outputCost: 0.06,
			totalCost: 0.09,
		});

		const found = await repo.findByRunId(run.id);
		expect(found).toHaveLength(1);
		expect(found[0].totalCost).toBe(0.09);
	});
});

describe("CacheRepository", () => {
	it("should create and find a cache entry by key", async () => {
		const repo = new CacheRepository(db);
		const entry = await repo.create({
			cacheKey: "abc123",
			model: "gpt-4",
			input: "Hello",
			output: "Hi there!",
			tokenUsage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
			latencyMs: 150,
		});

		expect(entry.cacheKey).toBe("abc123");
		expect(entry.model).toBe("gpt-4");
		expect(entry.output).toBe("Hi there!");
		expect(entry.hits).toBe(0);

		const found = await repo.findByKey("abc123");
		expect(found).not.toBeNull();
		expect(found?.output).toBe("Hi there!");
		expect(found?.tokenUsage).toEqual({ inputTokens: 5, outputTokens: 3, totalTokens: 8 });
	});

	it("should return null for non-existent key", async () => {
		const repo = new CacheRepository(db);
		const found = await repo.findByKey("nonexistent");
		expect(found).toBeNull();
	});

	it("should increment hits", async () => {
		const repo = new CacheRepository(db);
		const entry = await repo.create({
			cacheKey: "hit-test",
			model: "gpt-4",
			input: "Q",
			output: "A",
		});

		await repo.incrementHits(entry.id);
		await repo.incrementHits(entry.id);

		const found = await repo.findByKey("hit-test");
		expect(found?.hits).toBe(2);
	});

	it("should delete expired entries", async () => {
		const repo = new CacheRepository(db);

		// Create an expired entry
		await repo.create({
			cacheKey: "expired",
			model: "gpt-4",
			input: "Q",
			output: "A",
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});

		// Create a non-expired entry
		await repo.create({
			cacheKey: "valid",
			model: "gpt-4",
			input: "Q2",
			output: "A2",
			expiresAt: new Date(Date.now() + 86400000).toISOString(),
		});

		const deleted = await repo.deleteExpired();
		expect(deleted).toBe(1);

		const count = await repo.count();
		expect(count).toBe(1);

		const found = await repo.findByKey("valid");
		expect(found).not.toBeNull();
	});

	it("should delete all entries", async () => {
		const repo = new CacheRepository(db);
		await repo.create({ cacheKey: "a", model: "gpt-4", input: "Q1", output: "A1" });
		await repo.create({ cacheKey: "b", model: "gpt-4", input: "Q2", output: "A2" });

		const deleted = await repo.deleteAll();
		expect(deleted).toBe(2);

		const count = await repo.count();
		expect(count).toBe(0);
	});

	it("should count entries", async () => {
		const repo = new CacheRepository(db);
		expect(await repo.count()).toBe(0);

		await repo.create({ cacheKey: "a", model: "gpt-4", input: "Q", output: "A" });
		expect(await repo.count()).toBe(1);

		await repo.create({ cacheKey: "b", model: "gpt-4", input: "Q", output: "A" });
		expect(await repo.count()).toBe(2);
	});

	it("should not delete entries without expiresAt when deleting expired", async () => {
		const repo = new CacheRepository(db);

		// Entry without expiresAt (no TTL, should never expire)
		await repo.create({ cacheKey: "permanent", model: "gpt-4", input: "Q", output: "A" });

		// Entry that expired
		await repo.create({
			cacheKey: "expired",
			model: "gpt-4",
			input: "Q2",
			output: "A2",
			expiresAt: new Date(Date.now() - 1000).toISOString(),
		});

		const deleted = await repo.deleteExpired();
		expect(deleted).toBe(1);

		const count = await repo.count();
		expect(count).toBe(1);

		const permanent = await repo.findByKey("permanent");
		expect(permanent).not.toBeNull();
	});

	it("should upsert duplicate cache keys and refresh expired entries", async () => {
		const repo = new CacheRepository(db);
		const expiredAt = new Date(Date.now() - 60_000).toISOString();
		const first = await repo.create({
			cacheKey: "dup",
			model: "gpt-4",
			input: "Q",
			output: "Stale A",
			expiresAt: expiredAt,
		});
		await repo.incrementHits(first.id);
		await repo.incrementHits(first.id);

		const freshExpiresAt = new Date(Date.now() + 60_000).toISOString();
		const refreshed = await repo.create({
			cacheKey: "dup",
			model: "gpt-4o",
			input: "Q2",
			output: "Fresh A2",
			tokenUsage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
			latencyMs: 95,
			expiresAt: freshExpiresAt,
			toolCalls: JSON.stringify([
				{ id: "tc1", type: "function", function: { name: "fn", arguments: "{}" } },
			]),
		});

		expect(refreshed.id).toBe(first.id);
		expect(refreshed.output).toBe("Fresh A2");
		expect(refreshed.model).toBe("gpt-4o");
		expect(refreshed.hits).toBe(0);
		expect(refreshed.expiresAt).toBe(freshExpiresAt);
		expect(await repo.count()).toBe(1);

		const found = await repo.findByKey("dup");
		expect(found?.output).toBe("Fresh A2");
		expect(found?.hits).toBe(0);
		expect(found?.tokenUsage).toEqual({ inputTokens: 10, outputTokens: 20, totalTokens: 30 });
		expect(found?.toolCalls).toBeDefined();
	});

	it("should handle entry without tokenUsage", async () => {
		const repo = new CacheRepository(db);
		const entry = await repo.create({
			cacheKey: "no-tokens",
			model: "gpt-4",
			input: "Q",
			output: "A",
		});

		expect(entry.tokenUsage).toBeUndefined();

		const found = await repo.findByKey("no-tokens");
		expect(found?.tokenUsage).toBeUndefined();
	});
});

describe("EventRepository", () => {
	/** Helper: create parent records so FK on eval_events.run_id is satisfied */
	async function createEvalRun(runId: string) {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: `proj-${runId}` });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: `ds-${runId}` });
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 0,
		});
		// Update the auto-generated id to the desired fixed id
		db.run(`UPDATE eval_runs SET id = '${runId}' WHERE id = '${run.id}'`);
	}

	it("should insert and find events by cursor", async () => {
		const repo = new EventRepository(db);
		await createEvalRun("run-1");

		const e1 = repo.insert({
			runId: "run-1",
			eventType: "run:started",
			payload: JSON.stringify({ type: "run:started", runId: "run-1" }),
			timestamp: new Date().toISOString(),
		});
		const e2 = repo.insert({
			runId: "run-1",
			eventType: "run:progress",
			payload: JSON.stringify({ type: "run:progress", runId: "run-1" }),
			timestamp: new Date().toISOString(),
		});

		expect(e1.seq).toBeDefined();
		expect(e2.seq).toBeGreaterThan(e1.seq);

		const events = repo.findAfterCursor("run-1", 0);
		expect(events).toHaveLength(2);
		expect(events[0].eventType).toBe("run:started");
		expect(events[1].eventType).toBe("run:progress");
	});

	it("should support cursor-based pagination", async () => {
		const repo = new EventRepository(db);
		await createEvalRun("run-1");

		const e1 = repo.insert({
			runId: "run-1",
			eventType: "run:started",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});
		repo.insert({
			runId: "run-1",
			eventType: "run:progress",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});
		repo.insert({
			runId: "run-1",
			eventType: "run:completed",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});

		// After first event — should get 2 remaining
		const after = repo.findAfterCursor("run-1", e1.seq);
		expect(after).toHaveLength(2);
		expect(after[0].eventType).toBe("run:progress");
	});

	it("should scope events by runId (no cross-run leakage)", async () => {
		const repo = new EventRepository(db);
		await createEvalRun("run-1");
		await createEvalRun("run-2");

		repo.insert({
			runId: "run-1",
			eventType: "run:started",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});
		repo.insert({
			runId: "run-2",
			eventType: "run:started",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});

		const run1Events = repo.findAfterCursor("run-1", 0);
		expect(run1Events).toHaveLength(1);
		expect(run1Events[0].runId).toBe("run-1");

		const run2Events = repo.findAfterCursor("run-2", 0);
		expect(run2Events).toHaveLength(1);
		expect(run2Events[0].runId).toBe("run-2");
	});

	it("should delete events by runId", async () => {
		const repo = new EventRepository(db);
		await createEvalRun("run-1");
		await createEvalRun("run-2");

		repo.insert({
			runId: "run-1",
			eventType: "run:started",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});
		repo.insert({
			runId: "run-1",
			eventType: "run:completed",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});
		repo.insert({
			runId: "run-2",
			eventType: "run:started",
			payload: "{}",
			timestamp: new Date().toISOString(),
		});

		const deleted = repo.deleteByRunId("run-1");
		expect(deleted).toBe(2);

		const remaining = repo.findAfterCursor("run-1", 0);
		expect(remaining).toHaveLength(0);

		// run-2 events should be unaffected
		const run2Events = repo.findAfterCursor("run-2", 0);
		expect(run2Events).toHaveLength(1);
	});

	it("should return empty result for nonexistent run", async () => {
		const repo = new EventRepository(db);
		const events = repo.findAfterCursor("nonexistent", 0);
		expect(events).toHaveLength(0);
	});

	it("should respect limit parameter", async () => {
		const repo = new EventRepository(db);
		await createEvalRun("run-1");

		for (let i = 0; i < 5; i++) {
			repo.insert({
				runId: "run-1",
				eventType: "run:progress",
				payload: "{}",
				timestamp: new Date().toISOString(),
			});
		}

		const limited = repo.findAfterCursor("run-1", 0, 2);
		expect(limited).toHaveLength(2);
	});
});

describe("Schema Migration", () => {
	it("should migrate v0 database to v1 with correct CASCADE constraints", async () => {
		// Create a database with OLD schema (no CASCADE on dataset_id, test_case_id, provider_id)
		const rawDb = createInMemoryDB();

		// Manually create old-schema tables WITHOUT CASCADE on the affected FKs
		rawDb.run(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER NOT NULL DEFAULT 0)`);
		rawDb.run(`INSERT INTO schema_migrations (version) VALUES (0)`);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS datasets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT, version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS test_cases (id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, input TEXT NOT NULL, expected TEXT NOT NULL, order_index INTEGER NOT NULL DEFAULT 0)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS providers (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, type TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, config TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS eval_runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, dataset_id TEXT NOT NULL REFERENCES datasets(id), status TEXT NOT NULL DEFAULT 'pending', config TEXT, total_cases INTEGER NOT NULL DEFAULT 0, completed_cases INTEGER NOT NULL DEFAULT 0, failed_cases INTEGER NOT NULL DEFAULT 0, total_cost REAL, total_tokens INTEGER, avg_latency_ms REAL, tags TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS eval_results (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE, test_case_id TEXT NOT NULL REFERENCES test_cases(id), provider_id TEXT NOT NULL REFERENCES providers(id), input TEXT NOT NULL, output TEXT NOT NULL, expected TEXT NOT NULL, error TEXT, latency_ms REAL NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, cost REAL, raw_response TEXT, created_at TEXT NOT NULL)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS scores (id TEXT PRIMARY KEY, result_id TEXT NOT NULL REFERENCES eval_results(id) ON DELETE CASCADE, scorer_id TEXT NOT NULL, scorer_name TEXT NOT NULL, scorer_type TEXT NOT NULL, value REAL NOT NULL, raw_value REAL, reason TEXT, metadata TEXT)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS cost_records (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE, provider_id TEXT NOT NULL REFERENCES providers(id), model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, input_cost REAL NOT NULL DEFAULT 0, output_cost REAL NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS cache_entries (id TEXT PRIMARY KEY, cache_key TEXT NOT NULL, model TEXT NOT NULL, input TEXT NOT NULL, output TEXT NOT NULL, token_usage TEXT, latency_ms REAL, created_at TEXT NOT NULL, expires_at TEXT, hits INTEGER NOT NULL DEFAULT 0)`,
		);
		rawDb.run(
			`CREATE TABLE IF NOT EXISTS eval_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, event_type TEXT NOT NULL, payload TEXT NOT NULL, timestamp TEXT NOT NULL)`,
		);

		// Insert test data
		const now = new Date().toISOString();
		rawDb.run(`INSERT INTO projects VALUES ('p1', 'Test', NULL, '${now}', '${now}')`);
		rawDb.run(`INSERT INTO datasets VALUES ('d1', 'p1', 'DS', NULL, 1, '${now}', '${now}')`);
		rawDb.run(`INSERT INTO test_cases VALUES ('tc1', 'd1', 'Q', 'A', 0)`);
		rawDb.run(
			`INSERT INTO providers VALUES ('prov1', 'p1', 'openai', 'GPT', 'gpt-4', NULL, '${now}', '${now}')`,
		);
		rawDb.run(
			`INSERT INTO eval_runs VALUES ('r1', 'p1', 'd1', 'completed', '{}', 1, 1, 0, NULL, NULL, NULL, NULL, '${now}', '${now}', '${now}')`,
		);
		rawDb.run(
			`INSERT INTO eval_results VALUES ('res1', 'r1', 'tc1', 'prov1', 'Q', 'A', 'A', NULL, 100, 10, 5, 15, 0.001, NULL, '${now}')`,
		);
		rawDb.run(
			`INSERT INTO scores VALUES ('s1', 'res1', 'exact-match', 'Exact Match', 'exact-match', 1.0, NULL, NULL, NULL)`,
		);
		rawDb.run(`INSERT INTO eval_events VALUES (NULL, 'r1', 'run:started', '{}', '${now}')`);
		// Add an orphaned event that should be cleaned up
		rawDb.run(
			`INSERT INTO eval_events VALUES (NULL, 'nonexistent-run', 'run:started', '{}', '${now}')`,
		);

		// Run migration
		initializeDB(rawDb);

		// Verify version was updated
		const version = rawDb.get(`SELECT version FROM schema_migrations LIMIT 1`) as {
			version: number;
		};
		expect(version.version).toBe(5);

		// Verify data survived migration
		const projects = rawDb.all(`SELECT * FROM projects`);
		expect(projects).toHaveLength(1);
		const runs = rawDb.all(`SELECT * FROM eval_runs`);
		expect(runs).toHaveLength(1);
		const results = rawDb.all(`SELECT * FROM eval_results`);
		expect(results).toHaveLength(1);
		const scores = rawDb.all(`SELECT * FROM scores`);
		expect(scores).toHaveLength(1);

		// Verify orphaned events were cleaned up
		const events = rawDb.all(`SELECT * FROM eval_events`);
		expect(events).toHaveLength(1);

		// Verify CASCADE on dataset_id: deleting dataset should cascade to eval_runs
		rawDb.run(`PRAGMA foreign_keys = ON`);
		rawDb.run(`DELETE FROM datasets WHERE id = 'd1'`);
		const runsAfter = rawDb.all(`SELECT * FROM eval_runs`);
		expect(runsAfter).toHaveLength(0);
		// eval_results should also be gone (cascaded through eval_runs)
		const resultsAfter = rawDb.all(`SELECT * FROM eval_results`);
		expect(resultsAfter).toHaveLength(0);
	});

	it("should not re-run migration on already-migrated database", async () => {
		const rawDb = createInMemoryDB();
		initializeDB(rawDb);

		// Insert data
		const now = new Date().toISOString();
		rawDb.run(`INSERT INTO projects VALUES ('p1', 'Test', NULL, '${now}', '${now}')`);

		// Run initializeDB again — should be a no-op
		initializeDB(rawDb);

		const projects = rawDb.all(`SELECT * FROM projects`);
		expect(projects).toHaveLength(1);

		const version = rawDb.get(`SELECT version FROM schema_migrations LIMIT 1`) as {
			version: number;
		};
		expect(version.version).toBe(5);
	});
});

describe("CASCADE deletes", () => {
	it("should cascade delete from project to all children", async () => {
		const projectRepo = new ProjectRepository(db);
		const datasetRepo = new DatasetRepository(db);
		const tcRepo = new TestCaseRepository(db);
		const providerRepo = new ProviderRepository(db);
		const runRepo = new EvalRunRepository(db);
		const resultRepo = new EvalResultRepository(db);
		const scoreRepo = new ScoreRepository(db);
		const costRepo = new CostRecordRepository(db);

		const project = await projectRepo.create({ name: "CascadeTest" });
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4",
		});
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const result = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		await scoreRepo.create(result.id, {
			scorerId: "exact-match",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
		});
		await costRepo.create({
			runId: run.id,
			providerId: provider.id,
			model: "gpt-4",
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
			inputCost: 0.01,
			outputCost: 0.02,
			totalCost: 0.03,
		});

		// Delete the project — everything should cascade
		await projectRepo.delete(project.id);

		expect(await datasetRepo.findById(dataset.id)).toBeNull();
		expect(await tcRepo.findById(tc.id)).toBeNull();
		expect(await providerRepo.findById(provider.id)).toBeNull();
		expect(await runRepo.findById(run.id)).toBeNull();
		expect(await resultRepo.findById(result.id)).toBeNull();
		expect(await scoreRepo.findByResultId(result.id)).toHaveLength(0);
		expect(await costRepo.findByRunId(run.id)).toHaveLength(0);
	});

	it("should cascade delete from dataset to eval_runs", async () => {
		const projectRepo = new ProjectRepository(db);
		const datasetRepo = new DatasetRepository(db);
		const runRepo = new EvalRunRepository(db);

		const project = await projectRepo.create({ name: "Test" });
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 0,
		});

		await datasetRepo.delete(dataset.id);
		expect(await runRepo.findById(run.id)).toBeNull();
	});
});

describe("UNIQUE constraints", () => {
	it("should reject duplicate eval_results for same run+testCase+provider", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);

		await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});

		// Second insert with same run+testCase+provider should fail
		await expect(
			resultRepo.create({
				runId: run.id,
				testCaseId: tc.id,
				providerId: provider.id,
				input: "Q",
				output: "B",
				expected: "A",
				latencyMs: 200,
				inputTokens: 10,
				outputTokens: 5,
				totalTokens: 15,
			}),
		).rejects.toThrow();
	});

	it("should find provider by project and name", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const providerRepo = new ProviderRepository(db);

		await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4o",
		});

		const found = await providerRepo.findByProjectAndName(project.id, "GPT");
		expect(found).not.toBeNull();
		expect(found?.name).toBe("GPT");
		expect(found?.model).toBe("gpt-4o");

		const notFound = await providerRepo.findByProjectAndName(project.id, "nonexistent");
		expect(notFound).toBeNull();
	});

	it("should update provider model and config", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const providerRepo = new ProviderRepository(db);

		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4o",
		});

		const updated = await providerRepo.update(provider.id, { model: "gpt-4o-mini" });
		expect(updated).not.toBeNull();
		expect(updated?.model).toBe("gpt-4o-mini");
		expect(updated?.name).toBe("GPT");
	});

	it("should reject duplicate providers for same project+name", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const providerRepo = new ProviderRepository(db);

		await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4",
		});

		// Same project + name should fail even with different model
		await expect(
			providerRepo.create({
				projectId: project.id,
				type: "openai",
				name: "GPT",
				model: "gpt-4o",
			}),
		).rejects.toThrow();
	});

	it("should reject duplicate datasets for same project+name+version", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);

		await datasetRepo.create({ projectId: project.id, name: "DS", version: 1 });

		// Same project + name + version should fail
		await expect(
			datasetRepo.create({ projectId: project.id, name: "DS", version: 1 }),
		).rejects.toThrow();

		// Different version should succeed
		const v2 = await datasetRepo.create({ projectId: project.id, name: "DS", version: 2 });
		expect(v2.version).toBe(2);
	});

	it("should reject duplicate scores for same result+scorer", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
			},
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);
		const result = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});

		const scoreRepo = new ScoreRepository(db);
		await scoreRepo.create(result.id, {
			scorerId: "exact-match",
			scorerName: "Exact Match",
			scorerType: "exact-match",
			value: 1.0,
		});

		// Second score with same result+scorer should fail
		await expect(
			scoreRepo.create(result.id, {
				scorerId: "exact-match",
				scorerName: "Exact Match",
				scorerType: "exact-match",
				value: 0.5,
			}),
		).rejects.toThrow();
	});
});

describe("EvalRunRepository - countAll and findRecent", () => {
	it("should count total and active runs", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const runRepo = new EvalRunRepository(db);

		const config = {
			providerIds: [],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 30000,
		};
		const r1 = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config,
			totalCases: 0,
		});
		const r2 = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config,
			totalCases: 0,
		});
		await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config,
			totalCases: 0,
		});

		await runRepo.updateStatus(r1.id, "completed");
		await runRepo.updateStatus(r2.id, "running");
		// r3 stays "pending"

		const counts = await runRepo.countAll();
		expect(counts.total).toBe(3);
		expect(counts.active).toBe(2); // running + pending
	});

	it("should find runs by project with pagination", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Test" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const runRepo = new EvalRunRepository(db);
		const config = {
			providerIds: [],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 30000,
		};
		await runRepo.create({ projectId: project.id, datasetId: dataset.id, config, totalCases: 0 });
		await runRepo.create({ projectId: project.id, datasetId: dataset.id, config, totalCases: 0 });
		await runRepo.create({ projectId: project.id, datasetId: dataset.id, config, totalCases: 0 });

		const page1 = await runRepo.findByProjectId(project.id, { limit: 2 });
		expect(page1).toHaveLength(2);

		const page2 = await runRepo.findByProjectId(project.id, { limit: 2, offset: 2 });
		expect(page2).toHaveLength(1);
	});

	it("should find recent runs across all projects sorted by date", async () => {
		const projectRepo = new ProjectRepository(db);
		const p1 = await projectRepo.create({ name: "P1" });
		const p2 = await projectRepo.create({ name: "P2" });
		const datasetRepo = new DatasetRepository(db);
		const d1 = await datasetRepo.create({ projectId: p1.id, name: "DS1" });
		const d2 = await datasetRepo.create({ projectId: p2.id, name: "DS2" });
		const runRepo = new EvalRunRepository(db);

		const config = {
			providerIds: [],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 30000,
		};
		await runRepo.create({ projectId: p1.id, datasetId: d1.id, config, totalCases: 0 });
		await runRepo.create({ projectId: p2.id, datasetId: d2.id, config, totalCases: 0 });
		await runRepo.create({ projectId: p1.id, datasetId: d1.id, config, totalCases: 0 });

		const recent = await runRepo.findRecent(2);
		expect(recent).toHaveLength(2);
		// Most recent first
		expect(recent[0].createdAt >= recent[1].createdAt).toBe(true);
	});
});

describe("sanitizeProviderConfig and ProviderRepository secret stripping", () => {
	it("should return undefined when config is undefined or non-plain-object", () => {
		expect(sanitizeProviderConfig(undefined)).toBeUndefined();
		expect(sanitizeProviderConfig(null as unknown as Partial<ProviderConfig>)).toBeUndefined();
		expect(
			sanitizeProviderConfig("not-an-object" as unknown as Partial<ProviderConfig>),
		).toBeUndefined();
		expect(sanitizeProviderConfig([] as unknown as Partial<ProviderConfig>)).toBeUndefined();
	});

	it("should strip apiKey and secret extra fields without mutating input or stripping maxTokens", () => {
		const input = {
			apiKey: "sk-top-secret",
			temperature: 0.2,
			maxTokens: 2048,
			extra: {
				region: "us-east-1",
				maxTokens: 1024,
				max_output_tokens: 512,
				apiVersion: "2024-06-01",
				accessKeyId: "AKIAIOSFODNN7EXAMPLE",
				secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
				sessionToken: "FwoGZXIvYXdz",
				api_key: "nested-secret",
				password: "db-password",
				authorization: "Bearer xyz",
				headers: { "x-api-key": "header-secret" },
				privateKey: "-----BEGIN PRIVATE KEY-----",
				credentials: { user: "u", pass: "p" },
				nested: {
					safeFlag: true,
					authToken: "secret-token",
					clientSecret: "super-secret",
				},
				onlySecrets: {
					secret_access_key: "gone",
				},
			},
		};

		const sanitized = sanitizeProviderConfig(input);

		// Input must not be mutated
		expect(input.apiKey).toBe("sk-top-secret");
		expect(input.extra.accessKeyId).toBe("AKIAIOSFODNN7EXAMPLE");

		expect(sanitized).toEqual({
			temperature: 0.2,
			maxTokens: 2048,
			extra: {
				region: "us-east-1",
				maxTokens: 1024,
				max_output_tokens: 512,
				apiVersion: "2024-06-01",
				nested: {
					safeFlag: true,
				},
			},
		});
	});

	it("should omit extra when all extra keys are stripped", () => {
		const sanitized = sanitizeProviderConfig({
			temperature: 0.5,
			extra: {
				accessKeyId: "AKIA123",
				secretAccessKey: "SECRET123",
				sessionToken: "TOKEN123",
			},
		});

		expect(sanitized).toEqual({ temperature: 0.5 });
		expect("extra" in (sanitized ?? {})).toBe(false);
	});

	it("should strip secrets in ProviderRepository on create, update, and legacy DB read", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "SecretTest" });
		const providerRepo = new ProviderRepository(db);

		const created = await providerRepo.create({
			projectId: project.id,
			type: "bedrock",
			name: "Bedrock Claude",
			model: "anthropic.claude-3-sonnet",
			config: {
				apiKey: "sk-should-not-persist",
				maxTokens: 4096,
				extra: {
					region: "us-west-2",
					accessKeyId: "AKIA-TEST",
					secretAccessKey: "SECRET-TEST",
					sessionToken: "SESSION-TEST",
				},
			},
		});

		expect(created.config).toEqual({
			maxTokens: 4096,
			extra: { region: "us-west-2" },
		});

		// Verify raw SQLite row does not contain secrets
		const rawCreated = db.get(`SELECT config FROM providers WHERE id = '${created.id}'`) as {
			config: string;
		};
		expect(rawCreated.config).not.toContain("sk-should-not-persist");
		expect(rawCreated.config).not.toContain("AKIA-TEST");
		expect(rawCreated.config).not.toContain("SECRET-TEST");
		expect(rawCreated.config).not.toContain("SESSION-TEST");

		// Verify update also strips secrets
		const updated = await providerRepo.update(created.id, {
			config: {
				apiKey: "sk-updated-secret",
				temperature: 0.3,
				extra: {
					region: "eu-west-1",
					awsSecretAccessKey: "UPDATED-SECRET",
				},
			},
		});
		expect(updated?.config).toEqual({
			temperature: 0.3,
			extra: { region: "eu-west-1" },
		});

		const rawUpdated = db.get(`SELECT config FROM providers WHERE id = '${created.id}'`) as {
			config: string;
		};
		expect(rawUpdated.config).not.toContain("sk-updated-secret");
		expect(rawUpdated.config).not.toContain("UPDATED-SECRET");

		// Simulate legacy row written directly to SQLite with secrets intact
		const legacyConfig = JSON.stringify({
			apiKey: "sk-legacy-leak",
			temperature: 0.1,
			extra: {
				region: "ap-northeast-1",
				accessKeyId: "LEGACY-AKIA",
				secretAccessKey: "LEGACY-SECRET",
			},
		});
		db.run(`UPDATE providers SET config = '${legacyConfig}' WHERE id = '${created.id}'`);

		const readBack = await providerRepo.findById(created.id);
		expect(readBack?.config).toEqual({
			temperature: 0.1,
			extra: { region: "ap-northeast-1" },
		});
	});

	it("should strip top-level secret keys on both create() and legacy DB read (toRecord())", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "TopLevelSecretTest" });
		const providerRepo = new ProviderRepository(db);

		const created = await providerRepo.create({
			projectId: project.id,
			type: "custom",
			name: "Custom Provider",
			model: "custom-v1",
			config: {
				temperature: 0.4,
				maxTokens: 1024,
				api_key: "sk-snake-secret",
				accessKeyId: "AKIA-TOP-LEVEL",
				secretAccessKey: "SECRET-TOP-LEVEL",
				headers: { Authorization: "Bearer top-secret" },
				password: "top-level-password",
			} as unknown as Partial<ProviderConfig>,
		});

		expect(created.config).toEqual({
			temperature: 0.4,
			maxTokens: 1024,
		});

		const rawCreated = db.get(`SELECT config FROM providers WHERE id = '${created.id}'`) as {
			config: string;
		};
		expect(rawCreated.config).not.toContain("sk-snake-secret");
		expect(rawCreated.config).not.toContain("AKIA-TOP-LEVEL");
		expect(rawCreated.config).not.toContain("SECRET-TOP-LEVEL");
		expect(rawCreated.config).not.toContain("Bearer top-secret");
		expect(rawCreated.config).not.toContain("top-level-password");

		// Simulate legacy DB row with top-level secret keys intact
		const legacyConfig = JSON.stringify({
			temperature: 0.6,
			api_key: "sk-legacy-snake",
			accessKeyId: "AKIA-LEGACY-TOP",
			secretAccessKey: "SECRET-LEGACY-TOP",
			headers: { "x-api-key": "legacy-header-secret" },
			password: "legacy-top-password",
		});
		db.run(`UPDATE providers SET config = '${legacyConfig}' WHERE id = '${created.id}'`);

		const readBack = await providerRepo.findById(created.id);
		expect(readBack?.config).toEqual({
			temperature: 0.6,
		});
	});

	it("should recursively strip secrets inside nested arrays of objects in extra", () => {
		const input: Partial<ProviderConfig> = {
			temperature: 0.3,
			extra: {
				endpoints: [
					{
						url: "https://a.example.com",
						apiKey: "secret-a",
						nested: [
							{
								label: "inner-1",
								password: "inner-password",
								accessToken: "inner-token",
							},
						],
					},
					[
						{
							url: "https://b.example.com",
							secretAccessKey: "secret-b",
							headers: { authorization: "Bearer b" },
						},
						"plain-entry",
						42,
					],
				],
			},
		};

		const sanitized = sanitizeProviderConfig(input);

		expect(sanitized).toEqual({
			temperature: 0.3,
			extra: {
				endpoints: [
					{
						url: "https://a.example.com",
						nested: [{ label: "inner-1" }],
					},
					[{ url: "https://b.example.com" }, "plain-entry", 42],
				],
			},
		});
		// Ensure nested input was not mutated
		expect((input.extra?.endpoints as Array<Record<string, unknown>>)[0].apiKey).toBe("secret-a");
	});

	it("should preserve tools definitions containing token or password parameter names intact", () => {
		const tools: ProviderConfig["tools"] = [
			{
				type: "function",
				function: {
					name: "authenticate_user",
					description: "Validate credentials",
					parameters: {
						type: "object",
						properties: {
							username: { type: "string" },
							password: { type: "string", description: "User password" },
							token: { type: "string", description: "MFA verification token" },
						},
						required: ["username", "password", "token"],
					},
				},
			},
		];

		const sanitized = sanitizeProviderConfig({
			apiKey: "sk-strip-me",
			temperature: 0,
			tools,
		});

		expect(sanitized).toEqual({
			temperature: 0,
			tools,
		});
	});
});

describe("ScoreRepository - subquery delete and atomic replaceRunScores", () => {
	async function setupTwoRuns() {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "ScoreTest" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4o",
		});
		const runRepo = new EvalRunRepository(db);
		const config = {
			providerIds: [provider.id],
			scorerConfigs: [],
			concurrency: 1,
			maxRetries: 0,
			timeoutMs: 30000,
		};
		const run1 = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config,
			totalCases: 1,
		});
		const run2 = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config,
			totalCases: 1,
		});
		const resultRepo = new EvalResultRepository(db);
		const res1 = await resultRepo.create({
			runId: run1.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 50,
			inputTokens: 5,
			outputTokens: 5,
			totalTokens: 10,
		});
		const res2 = await resultRepo.create({
			runId: run2.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A",
			expected: "A",
			latencyMs: 50,
			inputTokens: 5,
			outputTokens: 5,
			totalTokens: 10,
		});

		return { run1, run2, res1, res2 };
	}

	it("should only delete scores belonging to the specified runId", async () => {
		const { run1, run2, res1, res2 } = await setupTwoRuns();
		const scoreRepo = new ScoreRepository(db);

		await scoreRepo.create(res1.id, {
			scorerId: "exact-match",
			scorerName: "Exact",
			scorerType: "exact-match",
			value: 1,
		});
		await scoreRepo.create(res2.id, {
			scorerId: "exact-match",
			scorerName: "Exact",
			scorerType: "exact-match",
			value: 0.5,
		});

		const deleted = await scoreRepo.deleteByRunId(run1.id);
		expect(deleted).toBe(1);
		expect(await scoreRepo.findByRunId(run1.id)).toEqual({});
		expect((await scoreRepo.findByRunId(run2.id))[res2.id]).toHaveLength(1);
	});

	it("should atomically replace run scores and rollback on error", async () => {
		const { run1, res1, res2 } = await setupTwoRuns();
		const scoreRepo = new ScoreRepository(db);

		await scoreRepo.create(res1.id, {
			scorerId: "exact-match",
			scorerName: "Exact",
			scorerType: "exact-match",
			value: 1,
		});
		await scoreRepo.create(res2.id, {
			scorerId: "exact-match",
			scorerName: "Exact",
			scorerType: "exact-match",
			value: 0.25,
		});

		// Replace run1 scores cleanly
		await scoreRepo.replaceRunScores(run1.id, [
			{
				resultId: res1.id,
				scores: [
					{
						scorerId: "contains",
						scorerName: "Contains",
						scorerType: "contains",
						value: 0.8,
					},
					{
						scorerId: "levenshtein",
						scorerName: "Levenshtein",
						scorerType: "levenshtein",
						value: 0.9,
					},
				],
			},
		]);

		const updated = await scoreRepo.findByResultId(res1.id);
		expect(updated).toHaveLength(2);
		expect(updated.map((s) => s.scorerId).sort()).toEqual(["contains", "levenshtein"]);
		// Run2 untouched
		expect(await scoreRepo.findByResultId(res2.id)).toHaveLength(1);

		// Trigger UNIQUE constraint violation (duplicate scorerId for same resultId) — must rollback!
		await expect(
			scoreRepo.replaceRunScores(run1.id, [
				{
					resultId: res1.id,
					scores: [
						{
							scorerId: "dup-scorer",
							scorerName: "Dup",
							scorerType: "exact-match",
							value: 1,
						},
						{
							scorerId: "dup-scorer",
							scorerName: "Dup",
							scorerType: "exact-match",
							value: 0,
						},
					],
				},
			]),
		).rejects.toThrow();

		// Previous scores must still be intact after rollback
		const afterRollback = await scoreRepo.findByResultId(res1.id);
		expect(afterRollback).toHaveLength(2);
		expect(afterRollback.map((s) => s.scorerId).sort()).toEqual(["contains", "levenshtein"]);
	});
});

describe("EvalResultRepository - multi-trial support and Schema V4 -> V5 migration", () => {
	it("should persist multiple trials per test case and enforce uniqueness per trialIndex", async () => {
		const projectRepo = new ProjectRepository(db);
		const project = await projectRepo.create({ name: "Trials" });
		const datasetRepo = new DatasetRepository(db);
		const dataset = await datasetRepo.create({ projectId: project.id, name: "DS" });
		const tcRepo = new TestCaseRepository(db);
		const tc = await tcRepo.create({ datasetId: dataset.id, input: "Q", expected: "A" });
		const providerRepo = new ProviderRepository(db);
		const provider = await providerRepo.create({
			projectId: project.id,
			type: "openai",
			name: "GPT",
			model: "gpt-4o",
		});
		const runRepo = new EvalRunRepository(db);
		const run = await runRepo.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: [provider.id],
				scorerConfigs: [],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 30000,
				trials: 3,
			},
			totalCases: 3,
		});

		const resultRepo = new EvalResultRepository(db);
		const trial0 = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			input: "Q",
			output: "A0",
			expected: "A",
			latencyMs: 100,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		const trial1 = await resultRepo.create({
			runId: run.id,
			testCaseId: tc.id,
			providerId: provider.id,
			trialIndex: 1,
			input: "Q",
			output: "A1",
			expected: "A",
			latencyMs: 110,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
			toolCalls: [
				{ id: "call_1", type: "function", function: { name: "search", arguments: '{"q":"a"}' } },
			],
		});

		expect(trial0.trialIndex).toBe(0);
		expect(trial1.trialIndex).toBe(1);
		expect(trial1.toolCalls).toHaveLength(1);

		const fetched = await resultRepo.findByRunId(run.id);
		expect(fetched).toHaveLength(2);
		expect(fetched.map((r) => r.trialIndex).sort()).toEqual([0, 1]);

		// Duplicate (runId, testCaseId, providerId, trialIndex=1) must fail
		await expect(
			resultRepo.create({
				runId: run.id,
				testCaseId: tc.id,
				providerId: provider.id,
				trialIndex: 1,
				input: "Q",
				output: "dup",
				expected: "A",
				latencyMs: 120,
				inputTokens: 10,
				outputTokens: 5,
				totalTokens: 15,
			}),
		).rejects.toThrow();
	});

	it("should migrate a Schema V4 database to V5 with trial_index and eval_runs indexes", async () => {
		const v4Db = createInMemoryDB();
		const now = new Date().toISOString();

		// Build a realistic Schema V4 database (no trial_index, old 3-column idx_eval_results_unique)
		v4Db.run(`CREATE TABLE schema_migrations (version INTEGER NOT NULL DEFAULT 0)`);
		v4Db.run(`INSERT INTO schema_migrations (version) VALUES (4)`);
		v4Db.run(
			`CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE TABLE datasets (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, name TEXT NOT NULL, description TEXT, version INTEGER NOT NULL DEFAULT 1, content_hash TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE TABLE test_cases (id TEXT PRIMARY KEY, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, input TEXT NOT NULL, expected TEXT NOT NULL, messages TEXT, context TEXT, tags TEXT, assert TEXT, order_index INTEGER NOT NULL DEFAULT 0)`,
		);
		v4Db.run(
			`CREATE TABLE providers (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, type TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, config TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE TABLE eval_runs (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending', config TEXT, total_cases INTEGER NOT NULL DEFAULT 0, completed_cases INTEGER NOT NULL DEFAULT 0, failed_cases INTEGER NOT NULL DEFAULT 0, total_cost REAL, total_tokens INTEGER, avg_latency_ms REAL, tags TEXT, dataset_version INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT)`,
		);
		v4Db.run(
			`CREATE TABLE eval_results (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE, test_case_id TEXT NOT NULL REFERENCES test_cases(id) ON DELETE CASCADE, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE, input TEXT NOT NULL, output TEXT NOT NULL, expected TEXT NOT NULL, error TEXT, latency_ms REAL NOT NULL DEFAULT 0, time_to_first_token_ms REAL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, cost REAL, raw_response TEXT, tool_calls TEXT, created_at TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE TABLE scores (id TEXT PRIMARY KEY, result_id TEXT NOT NULL REFERENCES eval_results(id) ON DELETE CASCADE, scorer_id TEXT NOT NULL, scorer_name TEXT NOT NULL, scorer_type TEXT NOT NULL, value REAL NOT NULL, raw_value REAL, reason TEXT, metadata TEXT)`,
		);
		v4Db.run(
			`CREATE TABLE cost_records (id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE, model TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, input_cost REAL NOT NULL DEFAULT 0, output_cost REAL NOT NULL DEFAULT 0, total_cost REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE TABLE cache_entries (id TEXT PRIMARY KEY, cache_key TEXT NOT NULL, model TEXT NOT NULL, input TEXT NOT NULL, output TEXT NOT NULL, token_usage TEXT, latency_ms REAL, created_at TEXT NOT NULL, expires_at TEXT, hits INTEGER NOT NULL DEFAULT 0, tool_calls TEXT)`,
		);
		v4Db.run(
			`CREATE TABLE eval_events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES eval_runs(id) ON DELETE CASCADE, event_type TEXT NOT NULL, payload TEXT NOT NULL, timestamp TEXT NOT NULL)`,
		);
		v4Db.run(
			`CREATE UNIQUE INDEX idx_eval_results_unique ON eval_results(run_id, test_case_id, provider_id)`,
		);

		// Seed existing V4 row
		v4Db.run(`INSERT INTO projects VALUES ('p1', 'Proj', NULL, '${now}', '${now}')`);
		v4Db.run(`INSERT INTO datasets VALUES ('d1', 'p1', 'DS', NULL, 1, NULL, '${now}', '${now}')`);
		v4Db.run(`INSERT INTO test_cases VALUES ('tc1', 'd1', 'Q', 'A', NULL, NULL, NULL, NULL, 0)`);
		v4Db.run(
			`INSERT INTO providers VALUES ('prov1', 'p1', 'openai', 'GPT', 'gpt-4o', NULL, '${now}', '${now}')`,
		);
		v4Db.run(
			`INSERT INTO eval_runs VALUES ('r1', 'p1', 'd1', 'completed', '{}', 1, 1, 0, NULL, NULL, NULL, NULL, 1, '${now}', '${now}', '${now}')`,
		);
		v4Db.run(
			`INSERT INTO eval_results VALUES ('res1', 'r1', 'tc1', 'prov1', 'Q', 'A', 'A', NULL, 100, 20, 10, 5, 15, 0.001, NULL, NULL, '${now}')`,
		);

		// Run migration V4 -> V5
		initializeDB(v4Db);

		const version = v4Db.get(`SELECT version FROM schema_migrations LIMIT 1`) as {
			version: number;
		};
		expect(version.version).toBe(5);

		// Existing row has trial_index = 0
		const resultRepo = new EvalResultRepository(v4Db);
		const existing = await resultRepo.findById("res1");
		expect(existing?.trialIndex).toBe(0);

		// Inserting trialIndex = 1 for the same (run_id, test_case_id, provider_id) now succeeds
		const secondTrial = await resultRepo.create({
			runId: "r1",
			testCaseId: "tc1",
			providerId: "prov1",
			trialIndex: 1,
			input: "Q",
			output: "A2",
			expected: "A",
			latencyMs: 90,
			inputTokens: 10,
			outputTokens: 5,
			totalTokens: 15,
		});
		expect(secondTrial.trialIndex).toBe(1);

		// Verify the 3 new eval_runs indexes exist
		const indexes = v4Db.all(
			`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='eval_runs'`,
		) as Array<{ name: string }>;
		const indexNames = indexes.map((i) => i.name);
		expect(indexNames).toContain("idx_eval_runs_project_created");
		expect(indexNames).toContain("idx_eval_runs_created_at");
		expect(indexNames).toContain("idx_eval_runs_status");

		closeDB(v4Db);
	});
});
