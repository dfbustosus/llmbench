import type { ProviderConfig, ScoreResult, ScorerType } from "@llmbench/types";

/**
 * Override generation options passed to every LLM-powered judge/scorer call so
 * the evaluated model's config (tools, toolChoice, systemMessage, high
 * temperature, stopSequences) never leaks into judge evaluations.
 */
export const JUDGE_CALL_OVERRIDES: Readonly<Partial<ProviderConfig>> = {
	temperature: 0,
	responseFormat: { type: "json_object" },
	systemMessage: undefined,
	tools: undefined,
	toolChoice: undefined,
	stopSequences: undefined,
};

/**
 * Wraps untrusted content in XML delimiter tags while escaping any embedded
 * closing tag of the same name so untrusted inputs cannot break out of the block.
 */
export function wrapXmlTag(tag: string, content: string): string {
	const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const closingPattern = new RegExp(`</(${escapedTag})(\\s*>)`, "gi");
	const safeContent = content.replace(closingPattern, "&lt;/$1$2");
	return `<${tag}>\n${safeContent}\n</${tag}>`;
}

/**
 * Escapes template-like sequences so they don't interfere with custom
 * prompt interpolation.
 */
export function sanitizeForPrompt(text: string): string {
	return text.replace(/\{\{/g, "{ {").replace(/\}\}/g, "} }");
}

/**
 * Parses a boolean strictly: only literal `true` or the case-insensitive string
 * `"true"` evaluates to `true`. Prevents JS `Boolean("false") === true`.
 */
export function parseStrictBoolean(val: unknown): boolean {
	if (val === true) return true;
	if (typeof val === "string" && val.trim().toLowerCase() === "true") return true;
	return false;
}

/**
 * Validates and clamps a numeric score to `[0, 1]`.
 * Returns `null` for non-numbers, `NaN`, or `Infinity`.
 */
export function clampUnitScore(val: unknown): number | null {
	if (typeof val !== "number" || !Number.isFinite(val)) {
		return null;
	}
	return Math.max(0, Math.min(1, val));
}

function extractBalancedJson(text: string): { ok: true; value: unknown } | { ok: false } {
	let idx = 0;
	while (idx < text.length) {
		const start = text.indexOf("{", idx);
		if (start === -1) return { ok: false };

		let depth = 0;
		let inString = false;
		let escaped = false;
		let foundEnd = -1;

		for (let i = start; i < text.length; i++) {
			const ch = text[i];
			if (inString) {
				if (escaped) {
					escaped = false;
				} else if (ch === "\\") {
					escaped = true;
				} else if (ch === '"') {
					inString = false;
				}
				continue;
			}
			if (ch === '"') {
				inString = true;
			} else if (ch === "{") {
				depth++;
			} else if (ch === "}") {
				depth--;
				if (depth === 0) {
					foundEnd = i;
					break;
				}
			}
		}

		if (foundEnd === -1) return { ok: false };

		const candidate = text.slice(start, foundEnd + 1);
		try {
			return { ok: true, value: JSON.parse(candidate) };
		} catch {
			idx = start + 1;
		}
	}

	return { ok: false };
}

function parseRawJson(raw: string): { ok: true; value: unknown } | { ok: false } {
	const trimmed = raw.trim();
	if (trimmed.length === 0) return { ok: false };

	// (a) Direct JSON parse
	try {
		return { ok: true, value: JSON.parse(trimmed) };
	} catch {
		// Fall through to embedded block extraction
	}

	// (b) Embedded markdown code fence (anywhere in response)
	const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
	let match = fenceRegex.exec(trimmed);
	while (match !== null) {
		const block = match[1].trim();
		if (block.length > 0) {
			try {
				return { ok: true, value: JSON.parse(block) };
			} catch {
				// Try next fence block
			}
		}
		match = fenceRegex.exec(trimmed);
	}

	// (c) Balanced outer {...} extraction
	return extractBalancedJson(trimmed);
}

/**
 * Parses a JSON response from an LLM:
 * (a) direct `JSON.parse`,
 * (b) any embedded markdown code fence,
 * (c) balanced outer `{...}` object extraction.
 *
 * When a `validator` is provided, transforms/validates the parsed JSON and
 * returns `null` if rejected. Returns `null` on any parse failure.
 */
export function parseJsonResponse(raw: string): unknown | null;
export function parseJsonResponse<T>(
	raw: string,
	validator: (parsed: unknown) => T | null,
): T | null;
export function parseJsonResponse<T = unknown>(
	raw: string,
	validator?: (parsed: unknown) => T | null,
): T | unknown | null {
	const parsed = parseRawJson(raw);
	if (!parsed.ok) return null;
	if (!validator) return parsed.value;
	try {
		return validator(parsed.value);
	} catch {
		return null;
	}
}

/**
 * Builds a ScoreResult for error/edge-case paths (score = 0).
 */
export function errorResult(
	id: string,
	name: string,
	type: ScorerType,
	reason: string,
	metadata?: Record<string, unknown>,
): ScoreResult {
	return {
		scorerId: id,
		scorerName: name,
		scorerType: type,
		value: 0,
		reason,
		metadata,
	};
}
