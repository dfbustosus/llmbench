import { ErrorCode, LLMBenchError } from "./errors.js";
import type { ToolCall } from "./provider.js";
import type { ScorerConfig } from "./scoring.js";

export type EvalStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

export class CancellationError extends LLMBenchError {
	constructor(message = "Operation cancelled", options?: ErrorOptions) {
		super(ErrorCode.CANCELLED, message, options);
		this.name = "CancellationError";
	}
}

export interface LatencyPercentiles {
	p50: number;
	p95: number;
	p99: number;
	min: number;
	max: number;
	mean: number;
	count: number;
}

export interface PassAtKMetrics {
	trials: number;
	passThreshold: number;
	passAtK: Record<number, number>;
	passPowerK: Record<number, number>;
	meanPassRate: number;
}

export interface EvalRun {
	id: string;
	projectId: string;
	datasetId: string;
	status: EvalStatus;
	config: EvalRunConfig;
	totalCases: number;
	completedCases: number;
	failedCases: number;
	totalCost?: number;
	totalTokens?: number;
	avgLatencyMs?: number;
	tags?: string[];
	datasetVersion?: number;
	createdAt: string;
	updatedAt: string;
	completedAt?: string;
}

export interface EvalRunConfig {
	providerIds: string[];
	scorerConfigs: ScorerConfig[];
	concurrency: number;
	maxRetries: number;
	timeoutMs: number;
	trials?: number;
	passThreshold?: number;
}

export interface EvalResult {
	id: string;
	runId: string;
	testCaseId: string;
	providerId: string;
	trialIndex?: number;
	input: string;
	output: string;
	expected: string;
	error?: string;
	latencyMs: number;
	timeToFirstTokenMs?: number;
	tokenUsage: {
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
	};
	cost?: number;
	toolCalls?: ToolCall[];
	rawResponse?: unknown;
	createdAt: string;
}
