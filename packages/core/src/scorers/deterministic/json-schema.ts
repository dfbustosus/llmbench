import type { IScorer, ScoreResult, ScorerType } from "@llmbench/types";
import Ajv, { type ValidateFunction } from "ajv";

export interface JsonSchemaOptions {
	strict?: boolean;
}

const MAX_CACHE_SIZE = 100;

export class JsonSchemaScorer implements IScorer {
	readonly id = "json-schema";
	readonly name = "JSON Schema";
	readonly type: ScorerType = "json-schema";
	private ajv: Ajv;
	private validatorCache = new Map<string, ValidateFunction>();

	constructor(options?: JsonSchemaOptions) {
		this.ajv = new Ajv({ strict: options?.strict ?? false, allErrors: true });
	}

	async score(output: string, expected: string): Promise<ScoreResult> {
		let data: unknown;
		try {
			data = JSON.parse(output);
		} catch {
			return this.result(0, ["Output is not valid JSON"]);
		}

		let validate = this.validatorCache.get(expected);
		if (!validate) {
			let schema: unknown;
			try {
				schema = JSON.parse(expected);
			} catch {
				return this.result(0, ["Expected value is not a valid JSON Schema"]);
			}

			if (
				typeof schema !== "boolean" &&
				(typeof schema !== "object" || schema === null || Array.isArray(schema))
			) {
				return this.result(0, ["Expected value is not a valid JSON Schema"]);
			}

			try {
				// Avoid AJV "$id already exists" collisions when a different schema reuses an $id
				if (typeof schema === "object" && schema !== null) {
					const schemaId = (schema as Record<string, unknown>).$id;
					if (typeof schemaId === "string" && this.ajv.getSchema(schemaId)) {
						this.ajv.removeSchema(schemaId);
					}
				}
				validate = this.ajv.compile(schema as Record<string, unknown>);
			} catch (e) {
				return this.result(0, [
					`Invalid JSON Schema: ${e instanceof Error ? e.message : String(e)}`,
				]);
			}

			if (this.validatorCache.size >= MAX_CACHE_SIZE) {
				const oldestKey = this.validatorCache.keys().next().value;
				if (oldestKey !== undefined) {
					this.validatorCache.delete(oldestKey);
				}
			}
			this.validatorCache.set(expected, validate);
		}

		const valid = validate(data);

		if (valid) {
			return this.result(1, null);
		}

		const errors = (validate.errors ?? []).map(
			(err) => `${err.instancePath || "/"} ${err.message}`,
		);
		return this.result(0, errors);
	}

	private result(value: number, errors: string[] | null): ScoreResult {
		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value,
			reason: value === 1 ? "Output matches JSON Schema" : "Output does not match JSON Schema",
			metadata: errors ? { errors } : undefined,
		};
	}
}
