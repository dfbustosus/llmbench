export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface ResponseFormatJsonObject {
	type: "json_object";
}

export type ResponseFormat = ResponseFormatJsonObject;

export interface ToolFunction {
	name: string;
	description?: string;
	parameters?: Record<string, unknown>;
}

export interface ToolDefinition {
	type: "function";
	function: ToolFunction;
}

export interface ToolCall {
	id: string;
	type: "function";
	function: {
		name: string;
		arguments: string;
	};
}

export type ToolChoice =
	| "auto"
	| "required"
	| "none"
	| { type: "function"; function: { name: string } };

export interface ProviderConfig {
	type: ProviderType;
	name: string;
	model: string;
	apiKey?: string;
	baseUrl?: string;
	systemMessage?: string;
	temperature?: number;
	maxTokens?: number;
	topP?: number;
	frequencyPenalty?: number;
	presencePenalty?: number;
	stopSequences?: string[];
	responseFormat?: ResponseFormat;
	tools?: ToolDefinition[];
	toolChoice?: ToolChoice;
	stream?: boolean;
	timeoutMs?: number;
	extra?: Record<string, unknown>;
}

export const PROVIDER_TYPES = [
	"openai",
	"azure-openai",
	"anthropic",
	"google",
	"mistral",
	"together",
	"bedrock",
	"ollama",
	"custom",
] as const;

export type ProviderType = (typeof PROVIDER_TYPES)[number];

export interface ProviderGenerateOptions extends Partial<ProviderConfig> {
	signal?: AbortSignal;
}

export type ProviderGenerationConfig = Pick<
	ProviderConfig,
	| "temperature"
	| "maxTokens"
	| "topP"
	| "frequencyPenalty"
	| "presencePenalty"
	| "stopSequences"
	| "systemMessage"
	| "responseFormat"
	| "tools"
	| "toolChoice"
	| "stream"
	| "timeoutMs"
>;

export interface ProviderResponse {
	output: string;
	latencyMs: number;
	timeToFirstTokenMs?: number;
	tokenUsage: TokenUsage;
	toolCalls?: ToolCall[];
	rawResponse?: unknown;
	error?: string;
}

export interface TokenUsage {
	inputTokens: number;
	outputTokens: number;
	totalTokens: number;
}

export interface IProvider {
	readonly type: ProviderType;
	readonly name: string;
	readonly model: string;
	readonly systemMessage?: string;
	readonly responseFormat?: ResponseFormat;
	readonly tools?: ToolDefinition[];
	readonly toolChoice?: ToolChoice;
	readonly generationConfig?: Readonly<ProviderGenerationConfig>;

	generate(
		input: string | ChatMessage[],
		config?: ProviderGenerateOptions,
	): Promise<ProviderResponse>;
}
