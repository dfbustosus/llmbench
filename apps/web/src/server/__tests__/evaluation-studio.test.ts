import { createProvider } from "@llmbench/core/providers";
import {
	ConfigError,
	ErrorCode,
	type ProviderConfig,
	ProviderError,
	type ProviderResponse,
	type ScorerConfig,
	TimeoutError,
} from "@llmbench/types";
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getEvents } from "@/app/api/events/[runId]/route";
import { computeLatencyPercentiles } from "@/lib/latency-percentiles";
import { appRouter } from "@/trpc/routers";
import { getDB, getRepos } from "@/trpc/server";
import {
	assertSafeOutboundProvider,
	providerConfigFromRecord,
	validateProviderBaseUrl,
} from "../provider-config";
import { MAX_ACTIVE_RUNS, startEvaluationRun } from "../run-controller";

const mocks = vi.hoisted(() => ({
	providerGenerate: vi.fn(),
	engineExecute: vi.fn(),
}));

vi.mock("@llmbench/core/providers", () => ({
	createProvider: vi.fn(() => ({
		type: "openai",
		name: "Mock Provider",
		model: "mock-model",
		generate: mocks.providerGenerate,
	})),
}));

vi.mock("@llmbench/core/engine", () => ({
	CacheManager: class CacheManager {},
	EventPersister: class EventPersister {
		handler() {
			return () => undefined;
		}
	},
	EvaluationEngine: class EvaluationEngine {
		onEvent() {}

		execute = mocks.engineExecute;
	},
}));

const tokenUsage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
const exactMatchScorer: ScorerConfig = {
	id: "exact-match",
	name: "Exact Match",
	type: "exact-match",
};

function resetWebDb() {
	const webGlobals = globalThis as typeof globalThis & {
		__llmbenchDb?: unknown;
		__llmbenchRepos?: unknown;
		__llmbenchWebRunControllers?: unknown;
	};
	delete webGlobals.__llmbenchDb;
	delete webGlobals.__llmbenchRepos;
	delete webGlobals.__llmbenchWebRunControllers;
	delete process.env.LLMBENCH_ALLOWED_BASE_URLS;
	process.env.LLMBENCH_DB_PATH = ":memory:";
}

function createCaller() {
	return appRouter.createCaller({ db: getDB() });
}

async function createProjectDataset(addTestCase = true) {
	const repos = getRepos();
	const project = await repos.project.create({ name: "Web Test Project" });
	const dataset = await repos.dataset.create({
		projectId: project.id,
		name: "Web Test Dataset",
	});
	const testCase = addTestCase
		? await repos.testCase.create({ datasetId: dataset.id, input: "ping", expected: "pong" })
		: undefined;

	return { repos, project, dataset, testCase };
}

function defaultRunInput(projectId: string, datasetId: string, providerIds?: string[]) {
	return {
		projectId,
		datasetId,
		providerIds,
		scorerConfigs: [exactMatchScorer],
		concurrency: 1,
		maxRetries: 0,
		timeoutMs: 5000,
		cacheEnabled: false,
	};
}

describe("providerConfigFromRecord", () => {
	beforeEach(() => {
		resetWebDb();
		vi.clearAllMocks();
	});

	it("strips persisted secrets and preserves safe provider config", () => {
		const config = providerConfigFromRecord({
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
			config: {
				apiKey: "stored-secret",
				baseUrl: "https://api.example.com/v1",
				temperature: 0.2,
				maxTokens: 64,
				responseFormat: { type: "json_object" },
				extra: {
					accessKeyId: "access-secret",
					secretAccessKey: "secret-key",
					sessionToken: "session-secret",
					region: "us-east-1",
				},
			},
		});

		expect(config).toMatchObject({
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
			baseUrl: "https://api.example.com/v1",
			temperature: 0.2,
			maxTokens: 64,
			responseFormat: { type: "json_object" },
			extra: { region: "us-east-1" },
		});
		expect(config.apiKey).toBeUndefined();
		expect(config.extra).not.toHaveProperty("accessKeyId");
		expect(config.extra).not.toHaveProperty("secretAccessKey");
		expect(config.extra).not.toHaveProperty("sessionToken");
	});
});

describe("validateProviderBaseUrl & assertSafeOutboundProvider", () => {
	beforeEach(() => {
		resetWebDb();
	});

	afterEach(() => {
		delete process.env.LLMBENCH_ALLOWED_BASE_URLS;
	});

	it("allows official HTTPS provider endpoints and local Ollama loopback URLs", () => {
		expect(validateProviderBaseUrl("openai", "https://api.openai.com/v1")).toBe(
			"https://api.openai.com/v1",
		);
		expect(validateProviderBaseUrl("ollama", "http://localhost:11434")).toBe(
			"http://localhost:11434",
		);
		expect(validateProviderBaseUrl("ollama", "http://127.0.0.1:11434")).toBe(
			"http://127.0.0.1:11434",
		);
		expect(validateProviderBaseUrl("ollama", "http://[::1]:11434")).toBe("http://[::1]:11434");

		expect(() =>
			assertSafeOutboundProvider({
				type: "openai",
				name: "OpenAI",
				model: "gpt-4o",
				baseUrl: "https://api.openai.com/v1",
			}),
		).not.toThrow();

		expect(() =>
			assertSafeOutboundProvider({
				type: "azure-openai",
				name: "Azure",
				model: "gpt-4o",
				baseUrl: "https://my-resource.openai.azure.com/openai",
			}),
		).not.toThrow();

		expect(() =>
			assertSafeOutboundProvider({
				type: "ollama",
				name: "Local Ollama",
				model: "llama3",
				baseUrl: "http://127.0.0.1:11434",
			}),
		).not.toThrow();
	});

	it("blocks metadata IPs, private networks, cleartext HTTP, and embedded credentials", () => {
		expect(() => validateProviderBaseUrl("openai", "http://169.254.169.254/latest")).toThrow();
		expect(() => validateProviderBaseUrl("ollama", "http://169.254.169.254/latest")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://169.254.169.254")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://metadata.google.internal")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "http://evil.example/v1")).toThrow();
		expect(() => validateProviderBaseUrl("ollama", "http://evil.example/v1")).toThrow();
		expect(() =>
			validateProviderBaseUrl("openai", "https://user:pass@api.openai.com/v1"),
		).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://localhost:8443")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://10.0.0.1/v1")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://192.168.1.5/v1")).toThrow();
		expect(() => validateProviderBaseUrl("openai", "https://[fd00::1]/v1")).toThrow();
	});

	it("blocks non-official custom HTTPS hosts unless allowlisted in LLMBENCH_ALLOWED_BASE_URLS", () => {
		const customConfig: ProviderConfig = {
			type: "openai",
			name: "Custom Proxy",
			model: "gpt-4o",
			baseUrl: "https://evil.example/v1",
		};

		expect(() => assertSafeOutboundProvider(customConfig)).toThrow(/LLMBENCH_ALLOWED_BASE_URLS/);

		process.env.LLMBENCH_ALLOWED_BASE_URLS = "https://evil.example";
		expect(() => assertSafeOutboundProvider(customConfig)).not.toThrow();

		process.env.LLMBENCH_ALLOWED_BASE_URLS = "http://10.0.0.5:11434";
		expect(validateProviderBaseUrl("ollama", "http://10.0.0.5:11434")).toBe(
			"http://10.0.0.5:11434",
		);
	});

	it("keeps Ollama loopback-only by default and rejects external HTTPS unless allowlisted", () => {
		const externalOllamaConfig: ProviderConfig = {
			type: "ollama",
			name: "Remote Ollama",
			model: "llama3",
			baseUrl: "https://attacker.example.com",
		};

		expect(() => validateProviderBaseUrl("ollama", "https://attacker.example.com")).toThrow(
			/LLMBENCH_ALLOWED_BASE_URLS/,
		);
		expect(() => assertSafeOutboundProvider(externalOllamaConfig)).toThrow(
			/LLMBENCH_ALLOWED_BASE_URLS/,
		);

		process.env.LLMBENCH_ALLOWED_BASE_URLS = "https://attacker.example.com";
		expect(validateProviderBaseUrl("ollama", "https://attacker.example.com")).toBe(
			"https://attacker.example.com",
		);
		expect(() => assertSafeOutboundProvider(externalOllamaConfig)).not.toThrow();
	});

	it("blocks special-use IPv6 (NAT64, translated, compatible, site-local, multicast, discard) and reserved IPv4 ranges", () => {
		const blockedUrls = [
			"https://[64:ff9b::169.254.169.254]/v1",
			"https://[64:ff9b:1::1]/v1",
			"https://[::ffff:0:169.254.169.254]/v1",
			"https://[::ffff:169.254.169.254]/v1",
			"https://[::127.0.0.1]/v1",
			"https://[100::1]/v1",
			"https://[fec0::1]/v1",
			"https://[ff02::1]/v1",
			"https://192.0.0.1/v1",
			"https://198.18.0.1/v1",
			"https://224.0.0.1/v1",
			"https://240.0.0.1/v1",
			"https://metadata.google.internal../v1",
		];

		for (const url of blockedUrls) {
			expect(
				() => validateProviderBaseUrl("openai", url),
				`Expected ${url} to be blocked`,
			).toThrow();
		}
	});
});

describe("providerRouter", () => {
	beforeEach(() => {
		resetWebDb();
		vi.clearAllMocks();
		mocks.providerGenerate.mockResolvedValue({
			output: '{"ok":true}',
			latencyMs: 12,
			tokenUsage,
		} satisfies ProviderResponse);
	});

	afterEach(() => {
		delete process.env.LLMBENCH_ALLOWED_BASE_URLS;
	});

	it("rejects duplicate provider names within a project", async () => {
		const { project } = await createProjectDataset(false);
		const caller = createCaller();

		await caller.provider.create({
			projectId: project.id,
			type: "openai",
			name: "Primary",
			model: "gpt-4o-mini",
		});

		await expect(
			caller.provider.create({
				projectId: project.id,
				type: "anthropic",
				name: "Primary",
				model: "claude-3-5-haiku-latest",
			}),
		).rejects.toThrow('Provider "Primary" already exists in this project');
	});

	it("does not persist API keys from create or update inputs", async () => {
		const { repos, project } = await createProjectDataset(false);
		const caller = createCaller();
		const unsafeCreateConfig = {
			baseUrl: "https://api.example.com/v1",
			temperature: 0.1,
			apiKey: "create-secret",
			extra: { secretAccessKey: "create-extra-secret" },
		} as unknown as { baseUrl: string; temperature: number };

		const created = await caller.provider.create({
			projectId: project.id,
			type: "openai",
			name: "Primary",
			model: "gpt-4o-mini",
			config: unsafeCreateConfig,
		});

		const storedAfterCreate = await repos.provider.findById(created.id);
		const createConfig = storedAfterCreate?.config as Record<string, unknown>;
		expect(createConfig.baseUrl).toBe("https://api.example.com/v1");
		expect(createConfig.apiKey).toBeUndefined();
		expect(createConfig.extra).toBeUndefined();

		const unsafeUpdateConfig = {
			baseUrl: "https://api2.example.com/v1",
			systemMessage: "Be concise.",
			apiKey: "update-secret",
		} as unknown as { baseUrl: string; systemMessage: string };

		await caller.provider.update({
			id: created.id,
			type: "openai",
			name: "Primary",
			model: "gpt-4o-mini",
			config: unsafeUpdateConfig,
		});

		const storedAfterUpdate = await repos.provider.findById(created.id);
		const updateConfig = storedAfterUpdate?.config as Record<string, unknown>;
		expect(updateConfig.baseUrl).toBe("https://api2.example.com/v1");
		expect(updateConfig.systemMessage).toBe("Be concise.");
		expect(updateConfig.apiKey).toBeUndefined();
	});

	it("preserves CLI-authored extra, tools, and timeoutMs fields during provider.update", async () => {
		const { repos, project } = await createProjectDataset(false);
		const caller = createCaller();
		const created = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "CLI Provider",
			model: "gpt-4o",
			config: {
				temperature: 0.5,
				timeoutMs: 45_000,
				tools: [{ type: "function", function: { name: "lookup_weather" } }],
				toolChoice: "auto",
				stopSequences: ["END"],
				extra: { region: "us-east-1" },
			},
		});

		await caller.provider.update({
			id: created.id,
			type: "openai",
			name: "CLI Provider",
			model: "gpt-4o-mini",
			config: {
				temperature: 0.1,
				systemMessage: "Updated prompt",
				stream: true,
			},
		});

		const updated = await repos.provider.findById(created.id);
		expect(updated?.model).toBe("gpt-4o-mini");
		expect(updated?.config?.temperature).toBe(0.1);
		expect(updated?.config?.systemMessage).toBe("Updated prompt");
		expect(updated?.config?.stream).toBe(true);
		expect(updated?.config?.timeoutMs).toBe(45_000);
		expect(updated?.config?.tools).toEqual([
			{ type: "function", function: { name: "lookup_weather" } },
		]);
		expect(updated?.config?.toolChoice).toBe("auto");
		expect(updated?.config?.stopSequences).toEqual(["END"]);
		expect(updated?.config?.extra).toEqual({ region: "us-east-1" });
	});

	it("rejects dashboard connection tests for custom providers", async () => {
		const { repos, project } = await createProjectDataset(false);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "custom",
			name: "Custom",
			model: "custom-v1",
		});

		await expect(createCaller().provider.testConnection({ id: provider.id })).rejects.toThrow(
			"Custom providers require SDK/CLI code",
		);
		expect(createProvider).not.toHaveBeenCalled();
	});

	it("reports provider response errors from connection tests", async () => {
		process.env.LLMBENCH_ALLOWED_BASE_URLS = "https://api.example.com";
		const { repos, project } = await createProjectDataset(false);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
			config: { apiKey: "stored-secret", baseUrl: "https://api.example.com/v1" },
		});
		mocks.providerGenerate.mockResolvedValue({
			output: "",
			latencyMs: 5,
			tokenUsage,
			error: "Bad credentials",
		} satisfies ProviderResponse);

		await expect(createCaller().provider.testConnection({ id: provider.id })).rejects.toThrow(
			"Bad credentials",
		);

		const passedConfig = vi.mocked(createProvider).mock.calls[0][0] as ProviderConfig;
		expect(passedConfig.apiKey).toBeUndefined();
		expect(passedConfig.baseUrl).toBe("https://api.example.com/v1");
	});

	it("translates ProviderError and TimeoutError into actionable TRPCError codes during testConnection", async () => {
		const { repos, project } = await createProjectDataset(false);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
		});
		const caller = createCaller();

		// Missing API key / auth failure -> BAD_REQUEST
		vi.mocked(createProvider).mockImplementationOnce(() => {
			throw new ProviderError(ErrorCode.PROVIDER_AUTH_ERROR, "Missing OPENAI_API_KEY", {
				providerName: "OpenAI",
				providerType: "openai",
				statusCode: 401,
			});
		});
		await expect(caller.provider.testConnection({ id: provider.id })).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof TRPCError &&
				err.code === "BAD_REQUEST" &&
				err.message === "Missing OPENAI_API_KEY",
		);

		// Upstream 5xx / API failure -> BAD_GATEWAY
		mocks.providerGenerate.mockRejectedValueOnce(
			new ProviderError(ErrorCode.PROVIDER_API_ERROR, "Upstream 503", {
				providerName: "OpenAI",
				providerType: "openai",
				statusCode: 503,
			}),
		);
		await expect(caller.provider.testConnection({ id: provider.id })).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof TRPCError && err.code === "BAD_GATEWAY" && err.message === "Upstream 503",
		);

		// Timeout -> TIMEOUT
		mocks.providerGenerate.mockRejectedValueOnce(
			new TimeoutError("Connection timed out after 10000ms", {
				timeoutMs: 10000,
				providerName: "OpenAI",
			}),
		);
		await expect(caller.provider.testConnection({ id: provider.id })).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof TRPCError &&
				err.code === "TIMEOUT" &&
				err.message === "Connection timed out after 10000ms",
		);
	});
});

describe("startEvaluationRun", () => {
	beforeEach(() => {
		resetWebDb();
		vi.clearAllMocks();
		mocks.providerGenerate.mockResolvedValue({
			output: "pong",
			latencyMs: 1,
			tokenUsage,
		} satisfies ProviderResponse);
		mocks.engineExecute.mockResolvedValue(undefined);
	});

	afterEach(() => {
		delete process.env.LLMBENCH_ALLOWED_BASE_URLS;
	});

	it("rejects datasets with no test cases", async () => {
		const { project, dataset } = await createProjectDataset(false);

		await expect(startEvaluationRun(defaultRunInput(project.id, dataset.id))).rejects.toThrow(
			"Dataset has no test cases",
		);
	});

	it("rejects selected providers that do not all belong to the project", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const otherProject = await repos.project.create({ name: "Other Project" });
		const selectedProvider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "Project Provider",
			model: "gpt-4o-mini",
		});
		const foreignProvider = await repos.provider.create({
			projectId: otherProject.id,
			type: "openai",
			name: "Foreign Provider",
			model: "gpt-4o-mini",
		});

		await expect(
			startEvaluationRun(
				defaultRunInput(project.id, dataset.id, [selectedProvider.id, foreignProvider.id]),
			),
		).rejects.toThrow("One or more selected providers were not found in this project");
	});

	it("rejects dashboard runs with custom providers", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "custom",
			name: "Custom",
			model: "custom-v1",
		});

		await expect(
			startEvaluationRun(defaultRunInput(project.id, dataset.id, [provider.id])),
		).rejects.toThrow("Custom providers require SDK/CLI code");
	});

	it("persists selected provider IDs and run timeout config", async () => {
		process.env.LLMBENCH_ALLOWED_BASE_URLS = "https://api.example.com";
		const { repos, project, dataset } = await createProjectDataset(true);
		await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "Unused Provider",
			model: "gpt-4o-mini",
		});
		const selectedProvider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "Selected Provider",
			model: "gpt-4o-mini",
			config: { baseUrl: "https://api.example.com/v1" },
		});

		const run = await startEvaluationRun({
			...defaultRunInput(project.id, dataset.id, [selectedProvider.id]),
			timeoutMs: 12345,
			concurrency: 2,
			maxRetries: 1,
			tags: ["smoke"],
		});
		const storedRun = await repos.evalRun.findById(run.id);

		expect(storedRun?.config.providerIds).toEqual([selectedProvider.id]);
		expect(storedRun?.config.timeoutMs).toBe(12345);
		expect(storedRun?.config.concurrency).toBe(2);
		expect(storedRun?.config.maxRetries).toBe(1);
		expect(storedRun?.totalCases).toBe(1);
		expect(storedRun?.tags).toEqual(["source:web", "smoke"]);
		expect(mocks.engineExecute).toHaveBeenCalledOnce();
	});

	it("enforces MAX_ACTIVE_RUNS concurrency cap", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
		});

		// Keep engine executions pending so controllers remain active
		const pendingResolvers: Array<() => void> = [];
		mocks.engineExecute.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					pendingResolvers.push(resolve);
				}),
		);

		for (let i = 0; i < MAX_ACTIVE_RUNS; i++) {
			await startEvaluationRun(defaultRunInput(project.id, dataset.id, [provider.id]));
		}

		await expect(
			startEvaluationRun(defaultRunInput(project.id, dataset.id, [provider.id])),
		).rejects.toThrow(/Maximum concurrent evaluation runs/);

		for (const resolve of pendingResolvers) {
			resolve();
		}
	});

	it("translates ConfigError and ScorerError during startEvaluationRun into BAD_REQUEST TRPCError", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
		});

		vi.mocked(createProvider).mockImplementationOnce(() => {
			throw new ConfigError(ErrorCode.PROVIDER_INVALID_CONFIG, "Missing API key for OpenAI");
		});
		await expect(
			startEvaluationRun(defaultRunInput(project.id, dataset.id, [provider.id])),
		).rejects.toSatisfy(
			(err: unknown) =>
				err instanceof TRPCError &&
				err.code === "BAD_REQUEST" &&
				err.message === "Missing API key for OpenAI",
		);

		await expect(
			startEvaluationRun({
				...defaultRunInput(project.id, dataset.id, [provider.id]),
				scorerConfigs: [
					{
						id: "bad-scorer",
						name: "Bad Scorer",
						type: "nonexistent-scorer" as ScorerConfig["type"],
					},
				],
			}),
		).rejects.toSatisfy((err: unknown) => err instanceof TRPCError && err.code === "BAD_REQUEST");
	});
});

describe("evalRunRouter & datasetRouter hardening", () => {
	beforeEach(() => {
		resetWebDb();
		vi.clearAllMocks();
		mocks.engineExecute.mockResolvedValue(undefined);
	});

	it("deduplicates scorers, supports trials/passThreshold, and rejects invalid limits or ttlHours", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
		});
		const caller = createCaller();

		const run = await caller.evalRun.start({
			projectId: project.id,
			datasetId: dataset.id,
			providerIds: [provider.id],
			scorers: ["exact-match", "exact-match", "contains", "exact-match"],
			trials: 3,
			passThreshold: 0.75,
		});

		expect(run.config.scorerConfigs.map((s) => s.type)).toEqual(["exact-match", "contains"]);
		expect(run.config.trials).toBe(3);
		expect(run.config.passThreshold).toBe(0.75);
		expect(run.totalCases).toBe(3);

		await expect(
			caller.evalRun.listByProject({ projectId: project.id, limit: -1 }),
		).rejects.toThrow();
		await expect(caller.evalRun.recent({ limit: -1 })).rejects.toThrow();
		await expect(
			caller.evalRun.start({
				projectId: project.id,
				datasetId: dataset.id,
				providerIds: [provider.id],
				scorers: ["exact-match"],
				ttlHours: Number.POSITIVE_INFINITY,
			}),
		).rejects.toThrow();
	});

	it("cancels an active run before deleting it in evalRun.delete", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const provider = await repos.provider.create({
			projectId: project.id,
			type: "openai",
			name: "OpenAI",
			model: "gpt-4o-mini",
		});

		let capturedSignal: AbortSignal | undefined;
		let finishExecution: (() => void) | undefined;
		mocks.engineExecute.mockImplementation(
			(_run: unknown, _cases: unknown, signal?: AbortSignal) => {
				capturedSignal = signal;
				return new Promise<void>((resolve) => {
					finishExecution = resolve;
				});
			},
		);

		const caller = createCaller();
		const run = await caller.evalRun.start({
			projectId: project.id,
			datasetId: dataset.id,
			providerIds: [provider.id],
			scorers: ["exact-match"],
		});

		expect(capturedSignal?.aborted).toBe(false);
		const deleted = await caller.evalRun.delete(run.id);
		expect(deleted).toBe(true);
		expect(capturedSignal?.aborted).toBe(true);
		expect(await repos.evalRun.findById(run.id)).toBeNull();

		finishExecution?.();
	});

	it("increments test case orderIndex and rejects blank project/dataset names", async () => {
		const caller = createCaller();

		await expect(caller.project.create({ name: "   " })).rejects.toThrow();
		const project = await caller.project.create({ name: "  Clean Project  " });
		expect(project.name).toBe("Clean Project");

		await expect(caller.dataset.create({ projectId: project.id, name: "   " })).rejects.toThrow();
		const dataset = await caller.dataset.create({ projectId: project.id, name: "Ordered Set" });

		const tc0 = await caller.dataset.addTestCase({
			datasetId: dataset.id,
			input: "first",
			expected: "one",
		});
		const tc1 = await caller.dataset.addTestCase({
			datasetId: dataset.id,
			input: "second",
			expected: "two",
		});

		expect(tc0.orderIndex).toBe(0);
		expect(tc1.orderIndex).toBe(1);
	});
});

describe("SSE events route (/api/events/[runId])", () => {
	beforeEach(() => {
		resetWebDb();
	});

	it("returns 404 for unknown runId", async () => {
		const req = new Request("http://127.0.0.1:3000/api/events/unknown-run");
		const res = await getEvents(req, { params: Promise.resolve({ runId: "unknown-run" }) });
		expect(res.status).toBe(404);
		expect(await res.text()).toBe("Run not found");
	});

	it("closes cleanly for already-completed runs and sanitizes invalid cursor=abc", async () => {
		const { repos, project, dataset } = await createProjectDataset(true);
		const run = await repos.evalRun.create({
			projectId: project.id,
			datasetId: dataset.id,
			config: {
				providerIds: ["p1"],
				scorerConfigs: [exactMatchScorer],
				concurrency: 1,
				maxRetries: 0,
				timeoutMs: 5000,
			},
			totalCases: 1,
		});
		repos.event.insert({
			runId: run.id,
			eventType: "run:progress",
			payload: JSON.stringify({ type: "run:progress", runId: run.id, completedCases: 1 }),
			timestamp: new Date().toISOString(),
		});
		await repos.evalRun.updateStatus(run.id, "completed");

		const req = new Request(`http://127.0.0.1:3000/api/events/${run.id}?cursor=abc`);
		const res = await getEvents(req, { params: Promise.resolve({ runId: run.id }) });
		expect(res.status).toBe(200);
		const body = await res.text();
		expect(body).toContain("event: run:progress");
		expect(body).toContain("event: stream:end");
	});
});

describe("computeLatencyPercentiles", () => {
	it("computes p50, p95, p99 for latency values", () => {
		const stats = computeLatencyPercentiles([100, 200, 300, 400, 500]);
		expect(stats).toBeDefined();
		expect(stats?.p50).toBe(300);
		expect(stats?.p95).toBeCloseTo(480, 5);
		expect(stats?.p99).toBeCloseTo(496, 5);
		expect(computeLatencyPercentiles([])).toBeUndefined();
	});
});
