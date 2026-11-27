import { createHash } from "node:crypto";
import type { CacheRepository } from "@llmbench/db";
import type { CacheConfig, ChatMessage, ProviderConfig, ProviderResponse } from "@llmbench/types";

export class CacheManager {
	private ttlHours: number | undefined;

	constructor(
		private repo: CacheRepository,
		config?: CacheConfig,
	) {
		this.ttlHours = config?.ttlHours;
	}

	computeKey(
		providerId: string,
		model: string,
		input: string | ChatMessage[],
		config?: Partial<ProviderConfig>,
		trialIndex?: number,
	): string {
		const keyData: Record<string, unknown> = {
			providerId,
			model,
			input,
			temperature: config?.temperature,
			maxTokens: config?.maxTokens,
			topP: config?.topP,
			frequencyPenalty: config?.frequencyPenalty,
			presencePenalty: config?.presencePenalty,
			stopSequences: config?.stopSequences,
			systemMessage: config?.systemMessage,
			responseFormat: config?.responseFormat,
			tools: config?.tools,
			toolChoice: config?.toolChoice,
			// Intentionally excludes `stream` — same prompt produces same output regardless
		};

		if (trialIndex !== undefined && trialIndex > 0) {
			keyData.trialIndex = trialIndex;
		}

		return createHash("sha256").update(JSON.stringify(keyData)).digest("hex");
	}

	async get(
		providerId: string,
		model: string,
		input: string | ChatMessage[],
		config?: Partial<ProviderConfig>,
		trialIndex?: number,
	): Promise<ProviderResponse | null> {
		const key = this.computeKey(providerId, model, input, config, trialIndex);
		const entry = await this.repo.findByKey(key);

		if (!entry) return null;

		// Check expiry
		if (entry.expiresAt && new Date(entry.expiresAt) < new Date()) {
			return null;
		}

		await this.repo.incrementHits(entry.id);

		return {
			output: entry.output,
			latencyMs: 0,
			timeToFirstTokenMs: 0,
			tokenUsage: entry.tokenUsage ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
			toolCalls: entry.toolCalls ? JSON.parse(entry.toolCalls) : undefined,
		};
	}

	async set(
		providerId: string,
		model: string,
		input: string | ChatMessage[],
		config: Partial<ProviderConfig> | undefined,
		response: ProviderResponse,
		trialIndex?: number,
	): Promise<void> {
		const key = this.computeKey(providerId, model, input, config, trialIndex);

		let expiresAt: string | undefined;
		if (this.ttlHours !== undefined && Number.isFinite(this.ttlHours) && this.ttlHours > 0) {
			const expires = new Date();
			expires.setTime(expires.getTime() + this.ttlHours * 60 * 60 * 1000);
			expiresAt = expires.toISOString();
		}

		const serializedInput = typeof input === "string" ? input : JSON.stringify(input);

		try {
			await this.repo.create({
				cacheKey: key,
				model,
				input: serializedInput,
				output: response.output,
				tokenUsage: response.tokenUsage,
				latencyMs: response.latencyMs,
				expiresAt,
				toolCalls: response.toolCalls ? JSON.stringify(response.toolCalls) : undefined,
			});
		} catch {
			// Ignore duplicate key errors from concurrent inserts
		}
	}
}
