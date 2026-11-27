import { describe, expect, it } from "vitest";
import { escapeConfigString, TS_CONFIG_TEMPLATE, YAML_CONFIG_TEMPLATE } from "../commands/init.js";
import { parsePassThreshold, parseTrials } from "../commands/run.js";

describe("init config escaping", () => {
	it("safely escapes quotes and newlines in TS and YAML templates", () => {
		const malicious = 'evil", injected: process.exit(1),\nproviders:\n  - type: custom';
		const escaped = escapeConfigString(malicious);

		expect(escaped).toBe('"evil\\", injected: process.exit(1),\\nproviders:\\n  - type: custom"');
		expect(TS_CONFIG_TEMPLATE(malicious)).toContain(`projectName: ${escaped},`);
		expect(YAML_CONFIG_TEMPLATE(malicious)).toContain(`projectName: ${escaped}\n`);
	});

	it("escapes Unicode line and paragraph separators", () => {
		expect(escapeConfigString("a\u2028b\u2029c")).toBe('"a\\u2028b\\u2029c"');
	});
});

describe("run CLI option parsers", () => {
	it("parses valid trials values and defaults", () => {
		expect(parseTrials(undefined, undefined)).toBe(1);
		expect(parseTrials(undefined, 5)).toBe(5);
		expect(parseTrials("3", 5)).toBe(3);
	});

	it("rejects invalid trials values", () => {
		expect(() => parseTrials("0", undefined)).toThrow("--trials must be a positive integer");
		expect(() => parseTrials("-2", undefined)).toThrow("--trials must be a positive integer");
		expect(() => parseTrials("1.5", undefined)).toThrow("--trials must be a positive integer");
		expect(() => parseTrials("abc", undefined)).toThrow("--trials must be a positive integer");
		expect(() => parseTrials(" ", undefined)).toThrow("--trials must be a positive integer");
	});

	it("parses valid passThreshold values and defaults", () => {
		expect(parsePassThreshold(undefined, undefined)).toBe(0.5);
		expect(parsePassThreshold(undefined, 0.8)).toBe(0.8);
		expect(parsePassThreshold("0", 0.8)).toBe(0);
		expect(parsePassThreshold("1", 0.8)).toBe(1);
		expect(parsePassThreshold("0.75", undefined)).toBe(0.75);
	});

	it("rejects invalid passThreshold values", () => {
		expect(() => parsePassThreshold("-0.1", undefined)).toThrow(
			"--pass-threshold must be a number between 0 and 1",
		);
		expect(() => parsePassThreshold("1.1", undefined)).toThrow(
			"--pass-threshold must be a number between 0 and 1",
		);
		expect(() => parsePassThreshold("NaN", undefined)).toThrow(
			"--pass-threshold must be a number between 0 and 1",
		);
		expect(() => parsePassThreshold(" ", undefined)).toThrow(
			"--pass-threshold must be a number between 0 and 1",
		);
	});
});
