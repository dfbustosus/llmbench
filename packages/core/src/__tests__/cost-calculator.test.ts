import { describe, expect, it, vi } from "vitest";
import { CostCalculator } from "../cost/cost-calculator.js";

describe("CostCalculator", () => {
	const calculator = new CostCalculator();

	it("should calculate OpenAI gpt-4o costs correctly", () => {
		const cost = calculator.calculate("gpt-4o", "openai", {
			inputTokens: 1000,
			outputTokens: 500,
			totalTokens: 1500,
		});

		expect(cost.inputCost).toBeCloseTo(0.0025); // 1000/1M * 2.5
		expect(cost.outputCost).toBeCloseTo(0.005); // 500/1M * 10
		expect(cost.totalCost).toBeCloseTo(0.0075);
		expect(cost.currency).toBe("USD");
	});

	it("should return 0 for unknown models", () => {
		const cost = calculator.calculate("unknown-model", "unknown", {
			inputTokens: 1000,
			outputTokens: 500,
			totalTokens: 1500,
		});

		expect(cost.totalCost).toBe(0);
	});

	it("should calculate Anthropic costs correctly", () => {
		const cost = calculator.calculate("claude-sonnet-4-6", "anthropic", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});

		expect(cost.inputCost).toBe(3);
		expect(cost.outputCost).toBe(15);
		expect(cost.totalCost).toBe(18);
	});

	it("should resolve azure-openai models against openai pricing", () => {
		const cost = calculator.calculate("gpt-4o", "azure-openai", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});

		expect(cost.inputCost).toBe(2.5);
		expect(cost.outputCost).toBe(10);
		expect(cost.totalCost).toBe(12.5);
	});

	it("should strip dated model suffixes as fallback", () => {
		const openaiDated = calculator.calculate("gpt-4o-2024-11-20", "openai", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(openaiDated.totalCost).toBe(12.5);

		const azureDated = calculator.calculate("gpt-4o-mini-2024-07-18", "azure-openai", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(azureDated.inputCost).toBeCloseTo(0.15);
		expect(azureDated.outputCost).toBeCloseTo(0.6);

		const anthropicDated = calculator.calculate("claude-sonnet-4-6-20260115", "anthropic", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(anthropicDated.totalCost).toBe(18);
	});

	it("should strip Bedrock regional inference profile prefixes (us./eu./ap.)", () => {
		const usCost = calculator.calculate("us.anthropic.claude-sonnet-4-6", "bedrock", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(usCost.totalCost).toBe(18);

		const euCost = calculator.calculate("eu.anthropic.claude-haiku-4-5-20251001-v1:0", "bedrock", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(euCost.totalCost).toBe(6);

		const apCost = calculator.calculate("ap.amazon.nova-pro-v1:0", "bedrock", {
			inputTokens: 1_000_000,
			outputTokens: 1_000_000,
			totalTokens: 2_000_000,
		});
		expect(apCost.totalCost).toBe(4);
	});

	it("should silence missing-pricing warning for local ollama provider", () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
		try {
			const cost = calculator.calculate("llama3.2:latest", "ollama", {
				inputTokens: 1000,
				outputTokens: 500,
				totalTokens: 1500,
			});
			expect(cost.totalCost).toBe(0);
			expect(warnSpy).not.toHaveBeenCalled();
		} finally {
			warnSpy.mockRestore();
		}
	});
});
