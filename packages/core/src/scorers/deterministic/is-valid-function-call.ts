import type { IScorer, ScoreResult, ScorerType } from "@llmbench/types";

type ValidationOutcome = { ok: true; name: string } | { ok: false; reason: string };

function validateSingleFunctionCall(item: unknown): ValidationOutcome {
	if (typeof item !== "object" || item === null || Array.isArray(item)) {
		return { ok: false, reason: "Function call entry is not a JSON object" };
	}

	const obj = item as Record<string, unknown>;
	if (!obj.function || typeof obj.function !== "object" || Array.isArray(obj.function)) {
		return { ok: false, reason: "Missing or invalid 'function' property" };
	}

	const fn = obj.function as Record<string, unknown>;
	if (typeof fn.name !== "string" || fn.name.length === 0) {
		return { ok: false, reason: "Missing or empty 'function.name'" };
	}

	if (typeof fn.arguments !== "string") {
		return { ok: false, reason: "Missing or non-string 'function.arguments'" };
	}

	try {
		JSON.parse(fn.arguments);
	} catch {
		return { ok: false, reason: "'function.arguments' is not valid JSON" };
	}

	return { ok: true, name: fn.name };
}

function validateFunctionCallArray(
	items: unknown[],
	source?: string,
): { ok: true; names: string[]; source?: string } | { ok: false; reason: string } {
	if (items.length === 0) {
		return { ok: false, reason: "Function call array is empty" };
	}

	const names: string[] = [];
	for (let i = 0; i < items.length; i++) {
		const res = validateSingleFunctionCall(items[i]);
		if (!res.ok) {
			return { ok: false, reason: `Invalid function call at index ${i}: ${res.reason}` };
		}
		names.push(res.name);
	}

	return { ok: true, names, source };
}

/**
 * Validates that the output (or `context.toolCalls`) contains properly structured
 * function call(s). Accepts:
 * - A single JSON function-call object with `function.name` and valid JSON `function.arguments`
 * - A non-empty JSON array of valid function-call objects (matching provider serialization)
 * - Structured `context.toolCalls` when `output` is plain text or empty
 *
 * Does not require `id` or `type` fields (those are API metadata, not LLM output).
 *
 * Deterministic — no LLM calls. Can be used as an inline assertion.
 */
export class IsValidFunctionCallScorer implements IScorer {
	readonly id = "is-valid-function-call";
	readonly name = "Is Valid Function Call";
	readonly type: ScorerType = "is-valid-function-call";

	async score(
		output: string,
		_expected: string,
		_input?: string,
		context?: Record<string, unknown>,
	): Promise<ScoreResult> {
		const trimmed = output.trim();

		if (trimmed.length === 0) {
			const contextResult = this.tryValidateContextToolCalls(context);
			if (contextResult) return contextResult;
			return this.fail("Output is empty");
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(trimmed);
		} catch (error) {
			const contextResult = this.tryValidateContextToolCalls(context);
			if (contextResult) return contextResult;
			return this.fail(
				`Output is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
			);
		}

		if (Array.isArray(parsed)) {
			const arrayRes = validateFunctionCallArray(parsed);
			if (!arrayRes.ok) {
				return this.fail(arrayRes.reason);
			}
			return {
				scorerId: this.id,
				scorerName: this.name,
				scorerType: this.type,
				value: 1,
				reason: `Output is a valid function call array (${arrayRes.names.length})`,
				metadata: {
					functionName: arrayRes.names[0],
					functionNames: arrayRes.names,
					count: arrayRes.names.length,
				},
			};
		}

		if (typeof parsed !== "object" || parsed === null) {
			return this.fail("Output is not a JSON object");
		}

		const singleRes = validateSingleFunctionCall(parsed);
		if (!singleRes.ok) {
			return this.fail(singleRes.reason);
		}

		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value: 1,
			reason: "Output is a valid function call",
			metadata: { functionName: singleRes.name },
		};
	}

	private tryValidateContextToolCalls(context?: Record<string, unknown>): ScoreResult | null {
		if (!context || !Array.isArray(context.toolCalls) || context.toolCalls.length === 0) {
			return null;
		}
		const arrayRes = validateFunctionCallArray(context.toolCalls, "context.toolCalls");
		if (!arrayRes.ok) {
			return this.fail(arrayRes.reason);
		}
		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value: 1,
			reason: `Valid function calls in context.toolCalls (${arrayRes.names.length})`,
			metadata: {
				functionName: arrayRes.names[0],
				functionNames: arrayRes.names,
				count: arrayRes.names.length,
				source: "context.toolCalls",
			},
		};
	}

	private fail(reason: string): ScoreResult {
		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value: 0,
			reason,
		};
	}
}
