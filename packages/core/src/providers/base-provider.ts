import type {
	ChatMessage,
	IProvider,
	ProviderConfig,
	ProviderGenerateOptions,
	ProviderGenerationConfig,
	ProviderResponse,
	ProviderType,
	ResponseFormat,
	ToolChoice,
	ToolDefinition,
} from "@llmbench/types";
import {
	CancellationError,
	ConfigError,
	ErrorCode,
	ProviderError,
	TimeoutError,
} from "@llmbench/types";

export abstract class BaseProvider implements IProvider {
	readonly type: ProviderType;
	readonly name: string;
	readonly model: string;
	readonly systemMessage?: string;
	readonly responseFormat?: ResponseFormat;
	readonly tools?: ToolDefinition[];
	readonly toolChoice?: ToolChoice;
	readonly generationConfig: Readonly<ProviderGenerationConfig>;
	protected config: ProviderConfig;

	constructor(config: ProviderConfig) {
		if (!config.type)
			throw new ConfigError(
				ErrorCode.CONFIG_VALIDATION,
				"Provider config must have a 'type'",
				"type",
			);
		if (!config.name)
			throw new ConfigError(
				ErrorCode.CONFIG_VALIDATION,
				"Provider config must have a 'name'",
				"name",
			);
		if (!config.model)
			throw new ConfigError(
				ErrorCode.CONFIG_VALIDATION,
				"Provider config must have a 'model'",
				"model",
			);

		this.type = config.type;
		this.name = config.name;
		this.model = config.model;
		this.systemMessage = config.systemMessage;
		this.responseFormat = config.responseFormat;
		this.tools = config.tools;
		this.toolChoice = config.toolChoice;
		this.generationConfig = Object.freeze({
			temperature: config.temperature,
			maxTokens: config.maxTokens,
			topP: config.topP,
			frequencyPenalty: config.frequencyPenalty,
			presencePenalty: config.presencePenalty,
			stopSequences: config.stopSequences,
			systemMessage: config.systemMessage,
			responseFormat: config.responseFormat,
			tools: config.tools,
			toolChoice: config.toolChoice,
			stream: config.stream,
			timeoutMs: config.timeoutMs,
		});
		this.config = config;
	}

	abstract generate(
		input: string | ChatMessage[],
		config?: ProviderGenerateOptions,
	): Promise<ProviderResponse>;

	/** Provider display label used in error messages (e.g. "OpenAI", "Anthropic"). */
	protected get providerLabel(): string {
		return this.type.charAt(0).toUpperCase() + this.type.slice(1);
	}

	/**
	 * Build a ChatMessage[] from the input, prepending the system message
	 * from config if one is configured and not already present in the input.
	 */
	protected buildMessages(
		input: string | ChatMessage[],
		overrides?: ProviderGenerateOptions,
	): ChatMessage[] {
		const systemMsg =
			overrides && Object.hasOwn(overrides, "systemMessage")
				? overrides.systemMessage
				: this.config.systemMessage;

		if (typeof input === "string") {
			const messages: ChatMessage[] = [];
			if (systemMsg) {
				messages.push({ role: "system", content: systemMsg });
			}
			messages.push({ role: "user", content: input });
			return messages;
		}

		// If messages already include a system message, use them as-is
		const hasSystem = input.some((m) => m.role === "system");
		if (!hasSystem && systemMsg) {
			return [{ role: "system", content: systemMsg }, ...input];
		}
		return input;
	}

	protected mergeConfig(overrides?: ProviderGenerateOptions): ProviderConfig {
		if (!overrides) return { ...this.config };
		const { signal: _signal, ...rest } = overrides;
		return { ...this.config, ...rest };
	}

	protected createTimeoutSignal(overrideMs?: number): AbortSignal | undefined {
		const ms = overrideMs ?? this.config.timeoutMs;
		return this.buildRequestSignal(ms);
	}

	protected buildRequestSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal;
	protected buildRequestSignal(
		timeoutMs: number | undefined,
		signal?: AbortSignal,
	): AbortSignal | undefined;
	protected buildRequestSignal(
		timeoutMs: number | undefined,
		signal?: AbortSignal,
	): AbortSignal | undefined {
		const timeoutSignal =
			timeoutMs != null && timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
		if (timeoutSignal && signal) {
			return AbortSignal.any([timeoutSignal, signal]);
		}
		return timeoutSignal ?? signal;
	}

	protected parseRetryAfterMs(response: Response): number | undefined {
		const header = response.headers?.get("retry-after");
		if (!header) return undefined;

		const trimmed = header.trim();
		if (!trimmed) return undefined;

		if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
			const seconds = Number(trimmed);
			if (Number.isFinite(seconds) && seconds >= 0) {
				return Math.ceil(seconds * 1000);
			}
			return undefined;
		}

		if (trimmed.startsWith("-")) {
			return undefined;
		}

		const dateMs = Date.parse(trimmed);
		if (!Number.isNaN(dateMs)) {
			return Math.max(0, dateMs - Date.now());
		}

		return undefined;
	}

	protected async parseErrorBody(response: Response): Promise<string> {
		let text = "";
		try {
			text = await response.text();
		} catch {
			return `HTTP ${response.status}`;
		}

		const trimmed = text.trim();
		if (!trimmed) {
			return `HTTP ${response.status}`;
		}

		try {
			const parsed = JSON.parse(trimmed) as Record<string, unknown>;
			if (parsed && typeof parsed === "object") {
				if (typeof parsed.error === "string" && parsed.error.trim()) {
					return parsed.error;
				}
				if (parsed.error && typeof parsed.error === "object") {
					const errObj = parsed.error as Record<string, unknown>;
					if (typeof errObj.message === "string" && errObj.message.trim()) {
						return errObj.message;
					}
				}
				if (typeof parsed.message === "string" && parsed.message.trim()) {
					return parsed.message;
				}
			}
		} catch {
			// Non-JSON body (e.g. HTML 502/504 gateway page) — fall back to raw text
		}

		return trimmed;
	}

	protected createHttpProviderError(response: Response, bodyMessage: string): ProviderError {
		const code =
			response.status === 401 || response.status === 403
				? ErrorCode.PROVIDER_AUTH_ERROR
				: response.status === 429
					? ErrorCode.PROVIDER_RATE_LIMIT
					: ErrorCode.PROVIDER_API_ERROR;

		return new ProviderError(
			code,
			`${this.providerLabel} API error (${response.status}): ${bodyMessage}`,
			{
				providerName: this.name,
				providerType: this.type,
				statusCode: response.status,
				retryAfterMs: this.parseRetryAfterMs(response),
			},
		);
	}

	protected rethrowOperationalError(
		error: unknown,
		timeoutMs?: number,
		signal?: AbortSignal,
	): null {
		if (
			error instanceof ProviderError ||
			error instanceof TimeoutError ||
			error instanceof CancellationError
		) {
			throw error;
		}
		if (signal?.aborted) {
			throw new CancellationError("Request cancelled", { cause: error });
		}
		if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
			const msg =
				timeoutMs != null
					? `${this.name} request timed out after ${timeoutMs}ms`
					: `${this.name} request timed out`;
			throw new TimeoutError(msg, { timeoutMs, providerName: this.name }, { cause: error });
		}
		return null;
	}

	protected ensureJsonInstruction(systemMessage: string | undefined, strictObject = true): string {
		const existing = systemMessage?.trim();
		if (existing && /\bjson\b/i.test(existing)) {
			return existing;
		}
		const instruction = strictObject
			? "You must respond with a single valid JSON object starting with '{' and ending with '}'. Do not include markdown code fences, commentary, or any surrounding text."
			: "Respond with valid JSON only. Do not include markdown code fences or surrounding text.";
		return existing ? `${existing}\n\n${instruction}` : instruction;
	}

	protected resolveApiKey(configKey: string | undefined, envVar: string): string {
		const key = configKey || process.env[envVar];
		if (!key) {
			throw new ProviderError(
				ErrorCode.PROVIDER_AUTH_ERROR,
				`API key required for ${this.name} (${this.type}). ` +
					`Set ${envVar} environment variable or pass apiKey in config.`,
				{ providerName: this.name, providerType: this.type },
			);
		}
		return key;
	}
}
