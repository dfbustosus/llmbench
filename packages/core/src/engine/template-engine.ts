import type { ChatMessage } from "@llmbench/types";

/**
 * Replace {{variableName}} (or {{ variableName }}) placeholders in a template
 * string with own-property values from the context object. Missing or
 * undefined variables are left as-is; object and array values are JSON-serialized.
 */
export function interpolate(template: string, context: Record<string, unknown>): string {
	if (!template.includes("{{")) return template;
	return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => {
		if (!Object.hasOwn(context, key)) return match;
		const value = context[key];
		if (value === undefined) return match;
		if (typeof value === "object" && value !== null) {
			return JSON.stringify(value);
		}
		return String(value);
	});
}

/**
 * Interpolate all message contents with context variables.
 */
export function interpolateMessages(
	messages: ChatMessage[],
	context: Record<string, unknown>,
): ChatMessage[] {
	return messages.map((msg) => ({
		...msg,
		content: interpolate(msg.content, context),
	}));
}
