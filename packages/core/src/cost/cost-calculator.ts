import type { CostEstimate, ModelPricing, TokenUsage } from "@llmbench/types";
import { PRICING_TABLE } from "./pricing-table.js";

const warnedModels = new Set<string>();

const BEDROCK_REGIONAL_PREFIX = /^(?:us|eu|ap)\./i;
const DATED_MODEL_SUFFIX = /-(?:\d{4}-\d{2}-\d{2}|\d{8})$/;

function getCandidateModels(model: string, provider: string): string[] {
	const candidates: string[] = [model];

	if (provider === "bedrock") {
		const withoutRegion = model.replace(BEDROCK_REGIONAL_PREFIX, "");
		if (withoutRegion !== model) {
			candidates.push(withoutRegion);
		}
	}

	for (const base of [...candidates]) {
		const withoutDate = base.replace(DATED_MODEL_SUFFIX, "");
		if (withoutDate !== base && !candidates.includes(withoutDate)) {
			candidates.push(withoutDate);
		}
	}

	return candidates;
}

function findPricing(model: string, provider: string): ModelPricing | undefined {
	const candidateProviders = provider === "azure-openai" ? ["azure-openai", "openai"] : [provider];
	const candidateModels = getCandidateModels(model, provider);

	for (const candidateProvider of candidateProviders) {
		for (const candidateModel of candidateModels) {
			const pricing = PRICING_TABLE.find(
				(p) => p.model === candidateModel && p.provider === candidateProvider,
			);
			if (pricing) return pricing;
		}
	}

	return undefined;
}

export class CostCalculator {
	calculate(model: string, provider: string, usage: TokenUsage): CostEstimate {
		const pricing = findPricing(model, provider);

		if (!pricing) {
			if (provider !== "ollama") {
				const key = `${provider}:${model}`;
				if (!warnedModels.has(key)) {
					warnedModels.add(key);
					console.warn(
						`[CostCalculator] No pricing data for model "${model}" (provider: ${provider}). ` +
							`Cost will be reported as $0. Add pricing to PRICING_TABLE for accurate tracking.`,
					);
				}
			}
			return { inputCost: 0, outputCost: 0, totalCost: 0, currency: "USD" };
		}

		const inputCost = (usage.inputTokens / 1_000_000) * pricing.inputPricePerMillion;
		const outputCost = (usage.outputTokens / 1_000_000) * pricing.outputPricePerMillion;

		return {
			inputCost,
			outputCost,
			totalCost: inputCost + outputCost,
			currency: "USD",
		};
	}
}
