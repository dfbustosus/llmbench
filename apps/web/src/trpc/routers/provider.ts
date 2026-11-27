import { createProvider } from "@llmbench/core/providers";
import { sanitizeProviderConfig } from "@llmbench/db";
import type { ProviderConfig, ProviderResponse, ProviderType } from "@llmbench/types";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
	assertSafeOutboundProvider,
	providerConfigFromRecord,
	toTRPCError,
	validateProviderBaseUrl,
} from "@/server/provider-config";
import { getRepos, publicProcedure, router } from "../server";

const CONNECTION_TEST_PROMPT = "Return a short JSON object with ok set to true.";
const CONNECTION_TEST_MAX_TOKENS = 32;
const CONNECTION_TEST_TIMEOUT_MS = 10_000;

const dashboardProviderTypes = [
	"openai",
	"azure-openai",
	"anthropic",
	"google",
	"mistral",
	"together",
	"bedrock",
	"ollama",
] as const;

const providerConfigInput = z.object({
	baseUrl: z.string().trim().max(2048).optional(),
	systemMessage: z.string().trim().max(16000).optional(),
	temperature: z.number().min(0).max(2).optional(),
	maxTokens: z.number().int().positive().max(1_000_000).optional(),
	topP: z.number().min(0).max(1).optional(),
	stream: z.boolean().optional(),
	jsonMode: z.boolean().optional(),
});

function cleanOptionalString(value: string | undefined): string | undefined {
	return value && value.length > 0 ? value : undefined;
}

function validateBaseUrlOrThrow(
	type: ProviderType,
	baseUrl: string | undefined,
): string | undefined {
	try {
		return validateProviderBaseUrl(type, baseUrl);
	} catch (error) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: error instanceof Error ? error.message : "Invalid provider baseUrl",
		});
	}
}

function buildCreatedProviderConfig(
	input: {
		type: ProviderType;
		name: string;
		model: string;
		config?: z.infer<typeof providerConfigInput>;
	},
	validatedBaseUrl: string | undefined,
): ProviderConfig {
	const config = input.config;
	return {
		type: input.type,
		name: input.name,
		model: input.model,
		baseUrl: validatedBaseUrl,
		systemMessage: cleanOptionalString(config?.systemMessage),
		temperature: config?.temperature,
		maxTokens: config?.maxTokens,
		topP: config?.topP,
		stream: config?.stream,
		responseFormat: config?.jsonMode ? { type: "json_object" } : undefined,
	};
}

function buildUpdatedProviderConfig(
	currentConfig: Partial<ProviderConfig> | undefined,
	input: {
		type: ProviderType;
		name: string;
		model: string;
		config?: z.infer<typeof providerConfigInput>;
	},
	validatedBaseUrl: string | undefined,
): ProviderConfig {
	const preserved = sanitizeProviderConfig(currentConfig) ?? {};
	const edited = input.config;

	const merged: ProviderConfig = {
		...preserved,
		type: input.type,
		name: input.name,
		model: input.model,
		baseUrl: validatedBaseUrl,
	};

	if (edited !== undefined) {
		merged.systemMessage = cleanOptionalString(edited.systemMessage);
		merged.temperature = edited.temperature;
		merged.maxTokens = edited.maxTokens;
		merged.topP = edited.topP;
		merged.stream = edited.stream;
		merged.responseFormat = edited.jsonMode ? { type: "json_object" } : undefined;
	}

	return merged;
}

export const providerRouter = router({
	listByProject: publicProcedure.input(z.string()).query(async ({ input }) => {
		const records = await getRepos().provider.findByProjectId(input);
		return records.map((record) => ({
			...record,
			config: sanitizeProviderConfig(record.config),
		}));
	}),

	create: publicProcedure
		.input(
			z.object({
				projectId: z.string().min(1),
				type: z.enum(dashboardProviderTypes),
				name: z.string().trim().min(1).max(200),
				model: z.string().trim().min(1).max(200),
				config: providerConfigInput.optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const repos = getRepos();
			const existing = await repos.provider.findByProjectAndName(input.projectId, input.name);
			if (existing) {
				throw new TRPCError({
					code: "CONFLICT",
					message: `Provider "${input.name}" already exists in this project`,
				});
			}

			const validatedBaseUrl = validateBaseUrlOrThrow(input.type, input.config?.baseUrl);
			const config = buildCreatedProviderConfig(input, validatedBaseUrl);
			return repos.provider.create({
				projectId: input.projectId,
				type: input.type,
				name: input.name,
				model: input.model,
				config,
			});
		}),

	update: publicProcedure
		.input(
			z.object({
				id: z.string().min(1),
				type: z.enum(dashboardProviderTypes),
				name: z.string().trim().min(1).max(200),
				model: z.string().trim().min(1).max(200),
				config: providerConfigInput.optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const repos = getRepos();
			const current = await repos.provider.findById(input.id);
			if (!current) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Provider not found",
				});
			}

			const existing = await repos.provider.findByProjectAndName(current.projectId, input.name);
			if (existing && existing.id !== input.id) {
				throw new TRPCError({
					code: "CONFLICT",
					message: `Provider "${input.name}" already exists in this project`,
				});
			}

			const effectiveBaseUrl =
				input.config !== undefined ? input.config.baseUrl : current.config?.baseUrl;
			const validatedBaseUrl = validateBaseUrlOrThrow(input.type, effectiveBaseUrl);
			const config = buildUpdatedProviderConfig(current.config, input, validatedBaseUrl);

			return repos.provider.update(input.id, {
				type: input.type,
				name: input.name,
				model: input.model,
				config,
			});
		}),

	delete: publicProcedure.input(z.string()).mutation(async ({ input }) => {
		return getRepos().provider.delete(input);
	}),

	testConnection: publicProcedure
		.input(
			z.object({
				id: z.string().min(1),
				timeoutMs: z.number().int().min(1000).max(30000).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const record = await getRepos().provider.findById(input.id);
			if (!record) {
				throw new TRPCError({
					code: "NOT_FOUND",
					message: "Provider not found",
				});
			}
			if (record.type === "custom") {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Custom providers require SDK/CLI code and cannot be tested from the dashboard.",
				});
			}

			const providerConfig = providerConfigFromRecord(record);
			try {
				assertSafeOutboundProvider(providerConfig);
			} catch (error) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: error instanceof Error ? error.message : "Unsafe provider outbound endpoint",
				});
			}

			let response: ProviderResponse;
			try {
				const provider = createProvider(providerConfig);
				response = await provider.generate(CONNECTION_TEST_PROMPT, {
					temperature: 0,
					maxTokens: CONNECTION_TEST_MAX_TOKENS,
					stream: false,
					timeoutMs: input.timeoutMs ?? CONNECTION_TEST_TIMEOUT_MS,
				});
			} catch (error) {
				throw toTRPCError(error);
			}

			if (response.error) {
				throw new TRPCError({
					code: "BAD_GATEWAY",
					message: response.error,
				});
			}

			return {
				ok: true,
				latencyMs: response.latencyMs,
				output: response.output.slice(0, 200),
				tokenUsage: response.tokenUsage,
			};
		}),
});
