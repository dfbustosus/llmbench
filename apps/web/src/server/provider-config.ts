import { sanitizeProviderConfig } from "@llmbench/db";
import {
	ConfigError,
	ErrorCode,
	type ProviderConfig,
	ProviderError,
	type ProviderType,
	ScorerError,
	TimeoutError,
} from "@llmbench/types";
import { TRPCError } from "@trpc/server";

interface ProviderConfigRecord {
	type: ProviderConfig["type"];
	name: string;
	model: string;
	config?: Partial<ProviderConfig>;
}

interface AllowlistEntry {
	origin?: string;
	hostname?: string;
	host?: string;
}

const METADATA_HOSTNAMES = new Set(["metadata.google.internal", "metadata.goog", "instance-data"]);

const EXACT_OFFICIAL_HOSTS: Partial<Record<ProviderType, ReadonlySet<string>>> = {
	openai: new Set(["api.openai.com"]),
	anthropic: new Set(["api.anthropic.com"]),
	google: new Set(["generativelanguage.googleapis.com"]),
	mistral: new Set(["api.mistral.ai"]),
	together: new Set(["api.together.xyz"]),
};

const BEDROCK_OFFICIAL_HOST_PATTERN = /^bedrock-runtime(?:-fips)?\.[a-z0-9-]+\.amazonaws\.com$/;

function stripIpv6Brackets(hostname: string): string {
	if (hostname.startsWith("[") && hostname.endsWith("]")) {
		return hostname.slice(1, -1);
	}
	return hostname;
}

function normalizeHostname(hostname: string): string {
	return stripIpv6Brackets(hostname.toLowerCase()).replace(/\.+$/, "");
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
	const parts = host.split(".");
	if (parts.length !== 4) return null;

	const octets: number[] = [];
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return null;
		const num = Number(part);
		if (num < 0 || num > 255) return null;
		octets.push(num);
	}
	return [octets[0], octets[1], octets[2], octets[3]];
}

function parseIpv6Hextets(host: string): number[] | null {
	if (!host.includes(":")) return null;

	let working = host;
	const lastColon = working.lastIndexOf(":");
	const trailing = working.slice(lastColon + 1);
	if (trailing.includes(".")) {
		const ipv4 = parseIpv4Octets(trailing);
		if (!ipv4) return null;
		const high = ((ipv4[0] << 8) | ipv4[1]).toString(16);
		const low = ((ipv4[2] << 8) | ipv4[3]).toString(16);
		working = `${working.slice(0, lastColon + 1)}${high}:${low}`;
	}

	const doubleColonParts = working.split("::");
	if (doubleColonParts.length > 2) return null;

	const parseGroup = (part: string): number[] | null => {
		if (part === "") return [];
		const tokens = part.split(":");
		const values: number[] = [];
		for (const token of tokens) {
			if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
			values.push(Number.parseInt(token, 16));
		}
		return values;
	};

	if (doubleColonParts.length === 1) {
		const hextets = parseGroup(doubleColonParts[0]);
		return hextets && hextets.length === 8 ? hextets : null;
	}

	const left = parseGroup(doubleColonParts[0]);
	const right = parseGroup(doubleColonParts[1]);
	if (!left || !right) return null;

	const missing = 8 - (left.length + right.length);
	if (missing < 1) return null;

	return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isLoopbackIpv4(octets: [number, number, number, number]): boolean {
	return octets[0] === 127;
}

function isLoopbackIpv6(hextets: number[]): boolean {
	const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
	// ::1/128 loopback
	if (
		h0 === 0 &&
		h1 === 0 &&
		h2 === 0 &&
		h3 === 0 &&
		h4 === 0 &&
		h5 === 0 &&
		h6 === 0 &&
		h7 === 1
	) {
		return true;
	}
	// ::ffff:127.0.0.0/104 IPv4-mapped loopback
	if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
		return ((h6 >> 8) & 0xff) === 127;
	}
	return false;
}

function isPrivateOrInternalIpv4(octets: [number, number, number, number]): boolean {
	const [a, b, c] = octets;
	if (a === 0) return true; // 0.0.0.0/8 unspecified
	if (a === 10) return true; // 10.0.0.0/8 RFC1918
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
	if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
	if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
	if (a >= 224 && a <= 239) return true; // 224.0.0.0/4 multicast
	if (a >= 240) return true; // 240.0.0.0/4 reserved & broadcast
	return false;
}

function isPrivateOrInternalIpv6(hextets: number[]): boolean {
	const [h0, h1, h2, h3, h4, h5] = hextets;
	// ::/96 deprecated IPv4-compatible IPv6 (includes ::/128 unspecified and ::1/128 loopback)
	if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
		return true;
	}
	// ::ffff:0:0/96 IPv4-mapped IPv6
	if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
		return true;
	}
	// ::ffff:0:0:0/96 IPv4-translated IPv6
	if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0xffff && h5 === 0) {
		return true;
	}
	// 64:ff9b::/96 well-known NAT64 prefix
	if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
		return true;
	}
	// 64:ff9b:1::/48 local-use NAT64 prefix
	if (h0 === 0x0064 && h1 === 0xff9b && h2 === 0x0001) {
		return true;
	}
	// 100::/64 discard-only
	if (h0 === 0x0100 && h1 === 0 && h2 === 0 && h3 === 0) {
		return true;
	}
	// fc00::/7 ULA, fe80::/10 link-local, fec0::/10 site-local, ff00::/8 multicast
	if (
		(h0 & 0xfe00) === 0xfc00 ||
		(h0 & 0xffc0) === 0xfe80 ||
		(h0 & 0xffc0) === 0xfec0 ||
		(h0 & 0xff00) === 0xff00
	) {
		return true;
	}
	return false;
}

function isLoopbackHost(hostname: string): boolean {
	const host = normalizeHostname(hostname);
	if (host === "localhost" || host.endsWith(".localhost")) {
		return true;
	}

	const ipv4 = parseIpv4Octets(host);
	if (ipv4) {
		return isLoopbackIpv4(ipv4);
	}

	const ipv6 = parseIpv6Hextets(host);
	if (ipv6) {
		return isLoopbackIpv6(ipv6);
	}

	return false;
}

function isPrivateOrInternalHost(hostname: string): boolean {
	const host = normalizeHostname(hostname);
	if (host === "localhost" || host.endsWith(".localhost") || METADATA_HOSTNAMES.has(host)) {
		return true;
	}

	const ipv4 = parseIpv4Octets(host);
	if (ipv4) {
		return isPrivateOrInternalIpv4(ipv4);
	}

	if (host.includes(":")) {
		const ipv6 = parseIpv6Hextets(host);
		if (!ipv6) return true;
		return isPrivateOrInternalIpv6(ipv6);
	}

	return false;
}

function parseAllowedBaseUrls(): AllowlistEntry[] {
	const raw = process.env.LLMBENCH_ALLOWED_BASE_URLS;
	if (!raw) return [];

	const entries: AllowlistEntry[] = [];
	for (const part of raw.split(",")) {
		const trimmed = part.trim();
		if (!trimmed) continue;

		if (trimmed.includes("://")) {
			try {
				const parsed = new URL(trimmed);
				entries.push({ origin: parsed.origin.toLowerCase() });
			} catch {
				// Ignore malformed allowlist entries
			}
		} else {
			const lower = trimmed.toLowerCase();
			entries.push({
				hostname: normalizeHostname(lower),
				host: lower,
			});
		}
	}
	return entries;
}

function isAllowlistedUrl(url: URL, allowlist: AllowlistEntry[]): boolean {
	const normalizedOrigin = url.origin.toLowerCase();
	const normalizedHost = normalizeHostname(url.hostname);
	const fullHost = url.host.toLowerCase();

	return allowlist.some(
		(entry) =>
			(entry.origin !== undefined && entry.origin === normalizedOrigin) ||
			(entry.hostname !== undefined && entry.hostname === normalizedHost) ||
			(entry.host !== undefined && entry.host === fullHost),
	);
}

function isOfficialProviderHost(type: ProviderType, hostname: string): boolean {
	const host = normalizeHostname(hostname);

	const exactHosts = EXACT_OFFICIAL_HOSTS[type];
	if (exactHosts?.has(host)) {
		return true;
	}

	if (type === "azure-openai") {
		return host.endsWith(".openai.azure.com") && host.length > ".openai.azure.com".length;
	}

	if (type === "bedrock") {
		return BEDROCK_OFFICIAL_HOST_PATTERN.test(host);
	}

	return false;
}

/**
 * Validates a provider `baseUrl` against SSRF, credential-in-URL, and cleartext-protocol risks.
 * Returns `undefined` when no baseUrl is configured, or the trimmed valid URL string.
 */
export function validateProviderBaseUrl(
	type: ProviderType,
	baseUrl: string | undefined,
): string | undefined {
	if (!baseUrl || baseUrl.trim().length === 0) {
		return undefined;
	}

	const trimmed = baseUrl.trim();
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new Error("Invalid provider baseUrl: must be a valid HTTP(S) URL.");
	}

	if (url.username || url.password) {
		throw new Error("Provider baseUrl must not contain embedded credentials.");
	}

	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("Provider baseUrl must use the http: or https: scheme.");
	}

	const allowlist = parseAllowedBaseUrls();
	const allowlisted = isAllowlistedUrl(url, allowlist);

	if (type === "ollama") {
		if (allowlisted || isLoopbackHost(url.hostname)) {
			return trimmed;
		}
		throw new Error(
			`Blocked Ollama baseUrl "${url.hostname}": non-loopback Ollama endpoints must be explicitly allowlisted in LLMBENCH_ALLOWED_BASE_URLS.`,
		);
	}

	if (!allowlisted) {
		if (url.protocol !== "https:") {
			throw new Error(
				`Provider "${type}" baseUrl must use https: (or be explicitly allowlisted in LLMBENCH_ALLOWED_BASE_URLS).`,
			);
		}
		if (isPrivateOrInternalHost(url.hostname)) {
			throw new Error(
				`Blocked provider baseUrl "${url.hostname}": loopback, private, link-local, and cloud metadata hosts are not allowed unless listed in LLMBENCH_ALLOWED_BASE_URLS.`,
			);
		}
	}

	return trimmed;
}

/**
 * Validates that outbound requests for a provider will not target unsafe hosts or exfiltrate
 * server environment API keys to non-official custom endpoints unless explicitly allowlisted.
 */
export function assertSafeOutboundProvider(config: ProviderConfig): void {
	const validatedUrl = validateProviderBaseUrl(config.type, config.baseUrl);
	if (!validatedUrl) {
		return;
	}

	const url = new URL(validatedUrl);
	const allowlist = parseAllowedBaseUrls();
	if (isAllowlistedUrl(url, allowlist)) {
		return;
	}

	if (config.type === "ollama") {
		if (!isLoopbackHost(url.hostname)) {
			throw new Error(
				`Blocked outbound request to non-loopback Ollama host "${url.hostname}". Add "${url.origin}" to LLMBENCH_ALLOWED_BASE_URLS to allow remote Ollama endpoints.`,
			);
		}
		return;
	}

	if (!isOfficialProviderHost(config.type, url.hostname)) {
		throw new Error(
			`Blocked outbound request to custom host "${url.hostname}" for provider "${config.type}". Add "${url.origin}" to LLMBENCH_ALLOWED_BASE_URLS to allow custom endpoints.`,
		);
	}
}

export function toTRPCError(error: unknown): TRPCError {
	if (error instanceof TRPCError) {
		return error;
	}
	if (error instanceof TimeoutError) {
		return new TRPCError({ code: "TIMEOUT", message: error.message, cause: error });
	}
	if (error instanceof ProviderError) {
		if (
			error.code === ErrorCode.PROVIDER_AUTH_ERROR ||
			error.code === ErrorCode.PROVIDER_INVALID_CONFIG ||
			error.code === ErrorCode.PROVIDER_NOT_FOUND
		) {
			return new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
		}
		return new TRPCError({ code: "BAD_GATEWAY", message: error.message, cause: error });
	}
	if (error instanceof ConfigError || error instanceof ScorerError) {
		return new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
	}
	return new TRPCError({
		code: "INTERNAL_SERVER_ERROR",
		message: "Internal server error",
		cause: error,
	});
}

export function providerConfigFromRecord(record: ProviderConfigRecord): ProviderConfig {
	return {
		...(sanitizeProviderConfig(record.config) ?? {}),
		type: record.type,
		name: record.name,
		model: record.model,
	};
}
