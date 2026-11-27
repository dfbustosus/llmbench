import type { EvalResult, ToolCall } from "@llmbench/types";
import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { LLMBenchDB } from "../client.js";
import { DEFAULT_LIMITS } from "../constants.js";
import { evalResults } from "../schema/index.js";

export class EvalResultRepository {
	constructor(private db: LLMBenchDB) {}

	async create(data: {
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
		inputTokens: number;
		outputTokens: number;
		totalTokens: number;
		cost?: number;
		toolCalls?: ToolCall[];
		rawResponse?: unknown;
	}): Promise<EvalResult> {
		const now = new Date().toISOString();
		const record = {
			id: nanoid(),
			runId: data.runId,
			testCaseId: data.testCaseId,
			providerId: data.providerId,
			trialIndex: data.trialIndex ?? 0,
			input: data.input,
			output: data.output,
			expected: data.expected,
			error: data.error ?? null,
			latencyMs: data.latencyMs,
			timeToFirstTokenMs: data.timeToFirstTokenMs ?? null,
			inputTokens: data.inputTokens,
			outputTokens: data.outputTokens,
			totalTokens: data.totalTokens,
			cost: data.cost ?? null,
			toolCalls: data.toolCalls ? JSON.stringify(data.toolCalls) : null,
			rawResponse: data.rawResponse ? JSON.stringify(data.rawResponse) : null,
			createdAt: now,
		};

		this.db.insert(evalResults).values(record).run();

		return {
			id: record.id,
			runId: record.runId,
			testCaseId: record.testCaseId,
			providerId: record.providerId,
			trialIndex: record.trialIndex,
			input: record.input,
			output: record.output,
			expected: record.expected,
			error: record.error ?? undefined,
			latencyMs: record.latencyMs,
			timeToFirstTokenMs: data.timeToFirstTokenMs,
			tokenUsage: {
				inputTokens: record.inputTokens,
				outputTokens: record.outputTokens,
				totalTokens: record.totalTokens,
			},
			cost: record.cost ?? undefined,
			toolCalls: data.toolCalls,
			rawResponse: data.rawResponse,
			createdAt: record.createdAt,
		};
	}

	async findByRunId(
		runId: string,
		options?: { limit?: number; offset?: number },
	): Promise<EvalResult[]> {
		const rows = this.db
			.select()
			.from(evalResults)
			.where(eq(evalResults.runId, runId))
			.limit(options?.limit ?? DEFAULT_LIMITS.OPERATIONAL)
			.offset(options?.offset ?? 0)
			.all();
		return rows.map(this.toEvalResult);
	}

	async findById(id: string): Promise<EvalResult | null> {
		const row = this.db.select().from(evalResults).where(eq(evalResults.id, id)).get();
		if (!row) return null;
		return this.toEvalResult(row);
	}

	private toEvalResult(row: typeof evalResults.$inferSelect): EvalResult {
		return {
			id: row.id,
			runId: row.runId,
			testCaseId: row.testCaseId,
			providerId: row.providerId,
			trialIndex: row.trialIndex,
			input: row.input,
			output: row.output,
			expected: row.expected,
			error: row.error ?? undefined,
			latencyMs: row.latencyMs,
			timeToFirstTokenMs: row.timeToFirstTokenMs ?? undefined,
			tokenUsage: {
				inputTokens: row.inputTokens,
				outputTokens: row.outputTokens,
				totalTokens: row.totalTokens,
			},
			cost: row.cost ?? undefined,
			toolCalls: row.toolCalls ? JSON.parse(row.toolCalls) : undefined,
			rawResponse: row.rawResponse ? JSON.parse(row.rawResponse) : undefined,
			createdAt: row.createdAt,
		};
	}
}
