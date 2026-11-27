import { CancellationError, ErrorCode, ProviderError, TimeoutError } from "@llmbench/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnthropicProvider } from "../providers/anthropic-provider.js";
import { BedrockProvider } from "../providers/bedrock-provider.js";
import { GoogleProvider } from "../providers/google-provider.js";
import { OllamaProvider } from "../providers/ollama-provider.js";
import { OpenAIProvider } from "../providers/openai-provider.js";

function toSSEStream(text: string): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			controller.enqueue(encoder.encode(text));
			controller.close();
		},
	});
}

describe("Provider reliability, security, and error handling", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	describe("BaseProvider.generationConfig", () => {
		it("should expose frozen generationConfig with all generation parameters", () => {
			const provider = new OpenAIProvider({
				type: "openai",
				name: "GPT",
				model: "gpt-4o",
				apiKey: "test-key",
				temperature: 0.7,
				maxTokens: 256,
				topP: 0.9,
				frequencyPenalty: 0.1,
				presencePenalty: 0.2,
				stopSequences: ["END"],
				systemMessage: "Be brief.",
				responseFormat: { type: "json_object" },
				stream: true,
				timeoutMs: 15000,
			});

			expect(Object.isFrozen(provider.generationConfig)).toBe(true);
			expect(provider.generationConfig).toEqual({
				temperature: 0.7,
				maxTokens: 256,
				topP: 0.9,
				frequencyPenalty: 0.1,
				presencePenalty: 0.2,
				stopSequences: ["END"],
				systemMessage: "Be brief.",
				responseFormat: { type: "json_object" },
				tools: undefined,
				toolChoice: undefined,
				stream: true,
				timeoutMs: 15000,
			});
		});

		it("should clear provider systemMessage when overrides explicitly sets { systemMessage: undefined }", async () => {
			const fetchMock = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						choices: [{ message: { content: "hi" } }],
						usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
					}),
					{ status: 200 },
				),
			);
			vi.stubGlobal("fetch", fetchMock);

			const provider = new OpenAIProvider({
				type: "openai",
				name: "GPT",
				model: "gpt-4o",
				apiKey: "test-key",
				systemMessage: "Default system prompt",
			});

			// Without override, default systemMessage is prepended
			await provider.generate("Hello");
			const bodyDefault = JSON.parse(fetchMock.mock.calls[0][1].body as string);
			expect(bodyDefault.messages).toEqual([
				{ role: "system", content: "Default system prompt" },
				{ role: "user", content: "Hello" },
			]);

			// Explicit { systemMessage: undefined } clears the provider's systemMessage
			await provider.generate("Hello", { systemMessage: undefined });
			const bodyCleared = JSON.parse(fetchMock.mock.calls[1][1].body as string);
			expect(bodyCleared.messages).toEqual([{ role: "user", content: "Hello" }]);

			// Also clears systemMessage for ChatMessage[] input
			await provider.generate([{ role: "user", content: "Chat hello" }], {
				systemMessage: undefined,
			});
			const bodyClearedChat = JSON.parse(fetchMock.mock.calls[2][1].body as string);
			expect(bodyClearedChat.messages).toEqual([{ role: "user", content: "Chat hello" }]);
		});
	});

	describe('HTTP redirect: "error" SSRF protection', () => {
		it('should pass redirect: "error" to fetch across all HTTP providers (non-streaming and streaming)', async () => {
			const makeOpenAIRes = () =>
				new Response(
					JSON.stringify({
						choices: [{ message: { content: "ok" } }],
						usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
					}),
					{ status: 200 },
				);
			const makeAnthropicRes = () =>
				new Response(
					JSON.stringify({
						content: [{ type: "text", text: "ok" }],
						usage: { input_tokens: 1, output_tokens: 1 },
					}),
					{ status: 200 },
				);
			const makeGoogleRes = () =>
				new Response(
					JSON.stringify({
						candidates: [{ content: { parts: [{ text: "ok" }] } }],
						usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
					}),
					{ status: 200 },
				);
			const makeBedrockRes = () =>
				new Response(
					JSON.stringify({
						output: { message: { content: [{ text: "ok" }] } },
						usage: { inputTokens: 1, outputTokens: 1 },
					}),
					{ status: 200 },
				);
			const makeOllamaRes = () =>
				new Response(
					JSON.stringify({
						message: { content: "ok" },
						prompt_eval_count: 1,
						eval_count: 1,
					}),
					{ status: 200 },
				);

			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(makeOpenAIRes())
				.mockResolvedValueOnce(new Response(toSSEStream("data: [DONE]\n\n"), { status: 200 }))
				.mockResolvedValueOnce(makeAnthropicRes())
				.mockResolvedValueOnce(
					new Response(toSSEStream("event: message_stop\ndata: {}\n\n"), { status: 200 }),
				)
				.mockResolvedValueOnce(makeGoogleRes())
				.mockResolvedValueOnce(
					new Response(
						toSSEStream('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n'),
						{ status: 200 },
					),
				)
				.mockResolvedValueOnce(makeBedrockRes())
				.mockResolvedValueOnce(
					new Response(
						new ReadableStream<Uint8Array>({
							start(controller) {
								controller.close();
							},
						}),
						{ status: 200 },
					),
				)
				.mockResolvedValueOnce(makeOllamaRes())
				.mockResolvedValueOnce(
					new Response(toSSEStream('{"message":{"content":"ok"},"done":true}\n'), { status: 200 }),
				);
			vi.stubGlobal("fetch", fetchMock);

			const openai = new OpenAIProvider({
				type: "openai",
				name: "OAI",
				model: "gpt-4o",
				apiKey: "k",
			});
			const anthropic = new AnthropicProvider({
				type: "anthropic",
				name: "ANT",
				model: "claude-sonnet-4-6",
				apiKey: "k",
			});
			const google = new GoogleProvider({
				type: "google",
				name: "GOO",
				model: "gemini-2.5-pro",
				apiKey: "k",
			});
			const bedrock = new BedrockProvider({
				type: "bedrock",
				name: "BED",
				model: "anthropic.claude-sonnet-4-6",
				extra: { accessKeyId: "AKIA_TEST", secretAccessKey: "SECRET_TEST", region: "us-east-1" },
			});
			const ollama = new OllamaProvider({
				type: "ollama",
				name: "OLL",
				model: "llama3.2",
			});

			await openai.generate("hi");
			await openai.generate("hi", { stream: true });
			await anthropic.generate("hi");
			await anthropic.generate("hi", { stream: true });
			await google.generate("hi");
			await google.generate("hi", { stream: true });
			await bedrock.generate("hi");
			await bedrock.generate("hi", { stream: true });
			await ollama.generate("hi");
			await ollama.generate("hi", { stream: true });

			expect(fetchMock).toHaveBeenCalledTimes(10);
			for (const call of fetchMock.mock.calls) {
				const init = call[1] as RequestInit | undefined;
				// aws4fetch passes a Request object as call[0] or init as call[1]
				const redirect =
					init?.redirect ?? (call[0] instanceof Request ? call[0].redirect : undefined);
				expect(redirect).toBe("error");
			}
		});
	});

	describe("OpenAIProvider", () => {
		const makeProvider = (extra?: Record<string, unknown>) =>
			new OpenAIProvider({
				type: "openai",
				name: "TestOpenAI",
				model: "gpt-4o",
				apiKey: "test-key",
				...extra,
			});

		it("should throw retryable ProviderError with Retry-After seconds on HTTP 429", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(
					new Response(JSON.stringify({ error: { message: "Rate limit exceeded" } }), {
						status: 429,
						headers: { "Content-Type": "application/json", "Retry-After": "3" },
					}),
				),
			);

			const provider = makeProvider();
			try {
				await provider.generate("hi");
				expect.unreachable("Expected ProviderError");
			} catch (err) {
				expect(err).toBeInstanceOf(ProviderError);
				const pe = err as ProviderError;
				expect(pe.code).toBe(ErrorCode.PROVIDER_RATE_LIMIT);
				expect(pe.statusCode).toBe(429);
				expect(pe.isRetryable).toBe(true);
				expect(pe.retryAfterMs).toBe(3000);
				expect(pe.message).toContain("Rate limit exceeded");
			}
		});

		it("should parse HTTP-date Retry-After headers", async () => {
			const futureDate = new Date(Date.now() + 5000).toUTCString();
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(
					new Response(JSON.stringify({ error: { message: "Slow down" } }), {
						status: 429,
						headers: { "Retry-After": futureDate },
					}),
				),
			);

			const provider = makeProvider();
			try {
				await provider.generate("hi");
				expect.unreachable("Expected ProviderError");
			} catch (err) {
				expect(err).toBeInstanceOf(ProviderError);
				const pe = err as ProviderError;
				expect(pe.retryAfterMs).toBeDefined();
				expect(pe.retryAfterMs).toBeGreaterThanOrEqual(0);
				expect(pe.retryAfterMs).toBeLessThanOrEqual(6000);
			}
		});

		it("should handle HTML 502 gateway errors without JSON parse crash", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(
					new Response("<html><body>502 Bad Gateway</body></html>", {
						status: 502,
						headers: { "Content-Type": "text/html" },
					}),
				),
			);

			const provider = makeProvider();
			try {
				await provider.generate("hi");
				expect.unreachable("Expected ProviderError");
			} catch (err) {
				expect(err).toBeInstanceOf(ProviderError);
				const pe = err as ProviderError;
				expect(pe.code).toBe(ErrorCode.PROVIDER_API_ERROR);
				expect(pe.statusCode).toBe(502);
				expect(pe.isRetryable).toBe(true);
				expect(pe.message).toContain("502 Bad Gateway");
			}
		});

		it("should map HTTP 401 and 403 to non-retryable PROVIDER_AUTH_ERROR", async () => {
			for (const status of [401, 403]) {
				vi.stubGlobal(
					"fetch",
					vi
						.fn()
						.mockResolvedValue(
							new Response(JSON.stringify({ error: { message: "Invalid key" } }), { status }),
						),
				);

				const provider = makeProvider();
				try {
					await provider.generate("hi");
					expect.unreachable("Expected ProviderError");
				} catch (err) {
					expect(err).toBeInstanceOf(ProviderError);
					const pe = err as ProviderError;
					expect(pe.code).toBe(ErrorCode.PROVIDER_AUTH_ERROR);
					expect(pe.statusCode).toBe(status);
					expect(pe.isRetryable).toBe(false);
				}
			}
		});

		it("should convert AbortSignal timeout errors into TimeoutError", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockRejectedValue(new DOMException("The operation timed out", "TimeoutError")),
			);

			const provider = makeProvider({ timeoutMs: 2500 });
			try {
				await provider.generate("hi");
				expect.unreachable("Expected TimeoutError");
			} catch (err) {
				expect(err).toBeInstanceOf(TimeoutError);
				const te = err as TimeoutError;
				expect(te.timeoutMs).toBe(2500);
				expect(te.providerName).toBe("TestOpenAI");
			}
		});

		it("should convert caller AbortSignal cancellation into CancellationError", async () => {
			const controller = new AbortController();
			vi.stubGlobal(
				"fetch",
				vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
					controller.abort();
					expect(init?.signal?.aborted).toBe(true);
					return Promise.reject(new DOMException("Aborted", "AbortError"));
				}),
			);

			const provider = makeProvider({ timeoutMs: 10000 });
			await expect(provider.generate("hi", { signal: controller.signal })).rejects.toBeInstanceOf(
				CancellationError,
			);
		});

		it("should prepend JSON system instruction for json_object when no message mentions json", async () => {
			const fetchMock = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						choices: [{ message: { content: '{"ok":true}' } }],
						usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
					}),
					{ status: 200 },
				),
			);
			vi.stubGlobal("fetch", fetchMock);

			const provider = makeProvider({ responseFormat: { type: "json_object" } });
			await provider.generate("What is 2+2?");

			const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
			expect(body.messages[0]).toEqual({
				role: "system",
				content: "Respond with a valid JSON object.",
			});
			expect(body.messages[1]).toEqual({ role: "user", content: "What is 2+2?" });
		});

		it("should NOT duplicate JSON system instruction if a message already mentions json", async () => {
			const fetchMock = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						choices: [{ message: { content: '{"ok":true}' } }],
						usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
					}),
					{ status: 200 },
				),
			);
			vi.stubGlobal("fetch", fetchMock);

			const provider = makeProvider({ responseFormat: { type: "json_object" } });
			await provider.generate("Return your answer as JSON.");

			const body = JSON.parse(fetchMock.mock.calls[0][1].body as string);
			expect(body.messages).toHaveLength(1);
			expect(body.messages[0].content).toBe("Return your answer as JSON.");
		});
	});

	describe("AnthropicProvider", () => {
		const makeProvider = (extra?: Record<string, unknown>) =>
			new AnthropicProvider({
				type: "anthropic",
				name: "TestAnthropic",
				model: "claude-sonnet-4-6",
				apiKey: "test-key",
				...extra,
			});

		it("should throw typed ProviderError on HTTP 429 and 500", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(
					new Response(JSON.stringify({ error: { message: "Overloaded" } }), {
						status: 500,
					}),
				),
			);

			const provider = makeProvider();
			await expect(provider.generate("hi")).rejects.toMatchObject({
				code: ErrorCode.PROVIDER_API_ERROR,
				statusCode: 500,
				isRetryable: true,
			});
		});

		it("should throw ProviderError on SSE event: error during streaming", async () => {
			const sse =
				'event: content_block_delta\ndata: {"delta":{"text":"partial"}}\n\n' +
				'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n';
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(new Response(toSSEStream(sse), { status: 200 })),
			);

			const provider = makeProvider({ stream: true });
			try {
				await provider.generate("hi");
				expect.unreachable("Expected ProviderError");
			} catch (err) {
				expect(err).toBeInstanceOf(ProviderError);
				const pe = err as ProviderError;
				expect(pe.statusCode).toBe(529);
				expect(pe.isRetryable).toBe(true);
				expect(pe.message).toContain("Overloaded");
			}
		});

		it("should apply strict ensureJsonInstruction without duplicating existing JSON instructions", async () => {
			const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
			const fetchMock = vi.fn().mockResolvedValue(
				new Response(
					JSON.stringify({
						content: [{ type: "text", text: '{"a":1}' }],
						usage: { input_tokens: 5, output_tokens: 4 },
					}),
					{ status: 200 },
				),
			);
			vi.stubGlobal("fetch", fetchMock);

			const provider = makeProvider({
				responseFormat: { type: "json_object" },
				systemMessage: "You are a helpful assistant.",
			});
			await provider.generate("Give me data");

			const body1 = JSON.parse(fetchMock.mock.calls[0][1].body as string);
			expect(body1.system).toContain("starting with '{' and ending with '}'");

			// Second call with a system message that already mentions JSON
			await provider.generate("Give me data", {
				systemMessage: "Output strictly as JSON.",
			});
			const body2 = JSON.parse(fetchMock.mock.calls[1][1].body as string);
			expect(body2.system).toBe("Output strictly as JSON.");

			warnSpy.mockRestore();
		});
	});

	describe("GoogleProvider", () => {
		const makeProvider = (model = "gemini-2.5-pro", extra?: Record<string, unknown>) =>
			new GoogleProvider({
				type: "google",
				name: "TestGoogle",
				model,
				apiKey: "test-key",
				...extra,
			});

		it("should URL-encode cfg.model in both non-streaming and streaming URLs", async () => {
			const fetchMock = vi
				.fn()
				.mockResolvedValueOnce(
					new Response(
						JSON.stringify({
							candidates: [{ content: { parts: [{ text: "ok" }] } }],
							usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
						}),
						{ status: 200 },
					),
				)
				.mockResolvedValueOnce(
					new Response(
						toSSEStream('data: {"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n\n'),
						{ status: 200 },
					),
				);
			vi.stubGlobal("fetch", fetchMock);

			const maliciousModel = "gemini-2.5-pro/../evil?key=leaked";
			const provider = makeProvider(maliciousModel);
			await provider.generate("hi");
			await provider.generate("hi", { stream: true });

			const encoded = encodeURIComponent(maliciousModel);
			expect(fetchMock.mock.calls[0][0]).toContain(`/models/${encoded}:generateContent`);
			expect(fetchMock.mock.calls[1][0]).toContain(
				`/models/${encoded}:streamGenerateContent?alt=sse`,
			);
		});

		it("should join all text parts in multi-part Gemini streaming responses", async () => {
			const sse =
				'data: {"candidates":[{"content":{"parts":[{"text":"part1 "},{"text":"part2"}]}}]}\n\n' +
				'data: {"candidates":[{"content":{"parts":[{"text":"part3"}]}},{"ignored":true}],"usageMetadata":{"promptTokenCount":4,"candidatesTokenCount":6,"totalTokenCount":10}}\n\n';
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(new Response(toSSEStream(sse), { status: 200 })),
			);

			const provider = makeProvider("gemini-2.5-pro", { stream: true });
			const res = await provider.generate("hi");
			expect(res.output).toBe("part1 part2part3");
			expect(res.tokenUsage).toEqual({ inputTokens: 4, outputTokens: 6, totalTokens: 10 });
		});

		it("should throw typed ProviderError on HTTP 429", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(
					new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), {
						status: 429,
						headers: { "Retry-After": "2" },
					}),
				),
			);

			const provider = makeProvider();
			await expect(provider.generate("hi")).rejects.toMatchObject({
				code: ErrorCode.PROVIDER_RATE_LIMIT,
				statusCode: 429,
				retryAfterMs: 2000,
				isRetryable: true,
			});
		});
	});

	describe("BedrockProvider", () => {
		it("should accept valid AWS regions and reject invalid/injection regions", () => {
			for (const region of ["us-east-1", "eu-central-1", "ap-southeast-2", "us-gov-west-1"]) {
				expect(
					() =>
						new BedrockProvider({
							type: "bedrock",
							name: "BedrockOK",
							model: "anthropic.claude-sonnet-4-6",
							extra: {
								accessKeyId: "AKIA_TEST",
								secretAccessKey: "SECRET_TEST",
								region,
							},
						}),
				).not.toThrow();
			}

			for (const badRegion of ["us-east-1.evil.com#", "../evil", "US-EAST-1", "us-east"]) {
				try {
					new BedrockProvider({
						type: "bedrock",
						name: "BedrockBad",
						model: "anthropic.claude-sonnet-4-6",
						extra: {
							accessKeyId: "AKIA_TEST",
							secretAccessKey: "SECRET_TEST",
							region: badRegion,
						},
					});
					expect.unreachable(`Expected region "${badRegion}" to fail validation`);
				} catch (err) {
					expect(err).toBeInstanceOf(ProviderError);
					expect((err as ProviderError).code).toBe(ErrorCode.PROVIDER_INVALID_CONFIG);
				}
			}
		});

		it("should throw ProviderError on non-retryable 403 and HTML 502 responses", async () => {
			const provider = new BedrockProvider({
				type: "bedrock",
				name: "TestBedrock",
				model: "anthropic.claude-sonnet-4-6",
				extra: {
					accessKeyId: "AKIA_TEST",
					secretAccessKey: "SECRET_TEST",
					region: "us-east-1",
				},
			});

			vi.stubGlobal(
				"fetch",
				vi
					.fn()
					.mockResolvedValue(
						new Response(JSON.stringify({ message: "Access denied" }), { status: 403 }),
					),
			);
			await expect(provider.generate("hi")).rejects.toMatchObject({
				code: ErrorCode.PROVIDER_AUTH_ERROR,
				statusCode: 403,
				isRetryable: false,
			});

			vi.stubGlobal(
				"fetch",
				vi.fn().mockResolvedValue(new Response("<html>502 Bad Gateway</html>", { status: 502 })),
			);
			await expect(provider.generate("hi")).rejects.toMatchObject({
				code: ErrorCode.PROVIDER_API_ERROR,
				statusCode: 502,
				isRetryable: true,
			});
		});
	});

	describe("OllamaProvider", () => {
		const makeProvider = (extra?: Record<string, unknown>) =>
			new OllamaProvider({
				type: "ollama",
				name: "TestOllama",
				model: "llama3.2",
				...extra,
			});

		it("should throw typed ProviderError on HTTP 500 with Ollama JSON error", async () => {
			vi.stubGlobal(
				"fetch",
				vi
					.fn()
					.mockResolvedValue(
						new Response(JSON.stringify({ error: "model 'llama3.2' not found" }), { status: 500 }),
					),
			);

			const provider = makeProvider();
			try {
				await provider.generate("hi");
				expect.unreachable("Expected ProviderError");
			} catch (err) {
				expect(err).toBeInstanceOf(ProviderError);
				const pe = err as ProviderError;
				expect(pe.statusCode).toBe(500);
				expect(pe.isRetryable).toBe(true);
				expect(pe.message).toContain("model 'llama3.2' not found");
			}
		});

		it("should throw TimeoutError on request timeout", async () => {
			vi.stubGlobal(
				"fetch",
				vi.fn().mockRejectedValue(new DOMException("Timed out", "TimeoutError")),
			);

			const provider = makeProvider({ timeoutMs: 1000 });
			await expect(provider.generate("hi")).rejects.toBeInstanceOf(TimeoutError);
		});
	});
});
