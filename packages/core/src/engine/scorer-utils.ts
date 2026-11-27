import type { IScorer, ScorerConfig, ScorerType, TestCaseAssertion } from "@llmbench/types";
import { ErrorCode, SCORER_TYPES, ScorerError } from "@llmbench/types";
import { createScorer } from "../scorers/index.js";

export const UNSUPPORTED_INLINE_TYPES: ReadonlySet<ScorerType> = new Set<ScorerType>([
	"llm-judge",
	"composite",
	"custom",
	"embedding-similarity",
	"context-precision",
	"context-recall",
	"faithfulness",
	"answer-relevancy",
	"goal-completion",
]);

/**
 * Single source of truth for scorer types allowed as inline per-test-case assertions.
 * Imported by dataset-loader.ts so dataset validation always stays in sync.
 */
export const INLINE_SCORER_TYPES: ReadonlySet<ScorerType> = new Set<ScorerType>(
	SCORER_TYPES.filter((type) => !UNSUPPORTED_INLINE_TYPES.has(type)),
);

function formatScorerName(type: ScorerType): string {
	return type
		.split("-")
		.map((w: string) => w.charAt(0).toUpperCase() + w.slice(1))
		.join(" ");
}

/**
 * Creates an IScorer from a per-test-case assertion.
 * When `index` is provided, disambiguates the scorer ID (`${type}#${index}`) and
 * display name so duplicate assertion types on one test case never collide on
 * SQLite's `UNIQUE(result_id, scorer_id)` constraint.
 * Shared by EvaluationEngine (initial run) and RescoringEngine (re-score).
 */
export function createScorerFromAssertion(assertion: TestCaseAssertion, index?: number): IScorer {
	if (UNSUPPORTED_INLINE_TYPES.has(assertion.type)) {
		throw new ScorerError(
			ErrorCode.SCORER_UNSUPPORTED_INLINE,
			`Scorer type "${assertion.type}" cannot be used as an inline assertion. ` +
				"Define it as a global scorer in your config instead.",
			assertion.type,
		);
	}

	const baseName = formatScorerName(assertion.type);
	const id = index !== undefined ? `${assertion.type}#${index}` : assertion.type;
	const name = index !== undefined ? `${baseName} #${index}` : baseName;

	const config: ScorerConfig = {
		id,
		name,
		type: assertion.type,
		weight: assertion.weight,
		options: assertion.options,
	};

	return createScorer(config);
}

/**
 * Creates scorers for all assertions on a test case.
 * Keeps `assertion.type` as the scorer ID when a type appears once (backward
 * compatible), and disambiguates duplicate types as `${assertion.type}#1`,
 * `${assertion.type}#2`, etc.
 */
export function createScorersFromAssertions(assertions: TestCaseAssertion[]): IScorer[] {
	const totals = new Map<ScorerType, number>();
	for (const assertion of assertions) {
		totals.set(assertion.type, (totals.get(assertion.type) ?? 0) + 1);
	}

	const seen = new Map<ScorerType, number>();
	return assertions.map((assertion) => {
		const count = totals.get(assertion.type) ?? 0;
		if (count > 1) {
			const occurrence = (seen.get(assertion.type) ?? 0) + 1;
			seen.set(assertion.type, occurrence);
			return createScorerFromAssertion(assertion, occurrence);
		}
		return createScorerFromAssertion(assertion);
	});
}
