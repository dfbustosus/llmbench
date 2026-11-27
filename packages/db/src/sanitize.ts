import type { ProviderConfig } from "@llmbench/types";

const SECRET_EXACT_KEYS = new Set([
	"apikey",
	"api_key",
	"accesskeyid",
	"access_key_id",
	"secretaccesskey",
	"secret_access_key",
	"sessiontoken",
	"session_token",
	"secret",
	"token",
	"password",
	"authorization",
	"headers",
	"privatekey",
	"private_key",
	"credentials",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSecretKey(key: string): boolean {
	const lower = key.toLowerCase();
	const compact = lower.replace(/[-_\s]/g, "");

	if (SECRET_EXACT_KEYS.has(lower) || SECRET_EXACT_KEYS.has(compact)) {
		return true;
	}

	if (
		compact.includes("secret") ||
		compact.includes("password") ||
		compact.includes("apikey") ||
		compact.includes("accesskeyid") ||
		compact.includes("privatekey")
	) {
		return true;
	}

	// Strip token-like credential fields (e.g. sessionToken, accessToken, authToken)
	// while preserving non-secret numeric token count fields (e.g. maxTokens, max_output_tokens).
	if (compact.endsWith("token")) {
		return true;
	}

	return false;
}

function sanitizeValue(value: unknown): unknown {
	if (isPlainObject(value)) {
		return sanitizeRecord(value);
	}

	if (Array.isArray(value)) {
		return value.map((item) => sanitizeValue(item));
	}

	return value;
}

function sanitizeRecord(obj: Record<string, unknown>): Record<string, unknown> {
	const sanitized: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(obj)) {
		if (isSecretKey(key)) {
			continue;
		}

		if (isPlainObject(value)) {
			const nested = sanitizeRecord(value);
			if (Object.keys(nested).length > 0 || Object.keys(value).length === 0) {
				sanitized[key] = nested;
			}
		} else {
			sanitized[key] = sanitizeValue(value);
		}
	}

	return sanitized;
}

/**
 * Strips API keys, cloud credentials, and other secret fields from a provider config
 * without mutating the input object.
 */
export function sanitizeProviderConfig(
	config?: Partial<ProviderConfig>,
): Partial<ProviderConfig> | undefined {
	if (!isPlainObject(config)) {
		return undefined;
	}

	const sanitized: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(config)) {
		if (isSecretKey(key)) {
			continue;
		}

		if (key === "extra") {
			if (isPlainObject(value)) {
				const sanitizedExtra = sanitizeRecord(value);
				if (Object.keys(sanitizedExtra).length > 0) {
					sanitized.extra = sanitizedExtra;
				}
			}
			continue;
		}

		// Preserve non-secret top-level fields (including `tools` JSON Schema definitions,
		// which may legitimately declare parameter properties named `token` or `password`).
		sanitized[key] = value;
	}

	return sanitized as Partial<ProviderConfig>;
}
