import type { IScorer, ScoreResult, ScorerType } from "@llmbench/types";

export type EmbedFn = (text: string) => Promise<number[]>;

export class EmbeddingSimilarityScorer implements IScorer {
	readonly id = "embedding-similarity";
	readonly name = "Embedding Similarity";
	readonly type: ScorerType = "embedding-similarity";
	private embedFn: EmbedFn;

	constructor(embedFn: EmbedFn) {
		this.embedFn = embedFn;
	}

	async score(output: string, expected: string): Promise<ScoreResult> {
		let outputVec: number[];
		let expectedVec: number[];
		try {
			[outputVec, expectedVec] = await Promise.all([this.embedFn(output), this.embedFn(expected)]);
		} catch (error) {
			return {
				scorerId: this.id,
				scorerName: this.name,
				scorerType: this.type,
				value: 0,
				reason: `Embedding generation failed: ${error instanceof Error ? error.message : String(error)}`,
				metadata: { error: true },
			};
		}

		if (
			!Array.isArray(outputVec) ||
			!Array.isArray(expectedVec) ||
			outputVec.length === 0 ||
			expectedVec.length === 0
		) {
			return this.result(0, 0, 0, "Empty embedding vector", { error: true });
		}

		if (outputVec.length !== expectedVec.length) {
			return this.result(
				0,
				0,
				0,
				`Dimension mismatch: ${outputVec.length} vs ${expectedVec.length}`,
				{
					error: true,
				},
			);
		}

		const similarity = this.cosineSim(outputVec, expectedVec);
		if (!Number.isFinite(similarity)) {
			return this.result(0, 0, outputVec.length, "Non-finite embedding similarity", {
				error: true,
			});
		}

		return this.result(
			Math.max(0, Math.min(1, similarity)),
			similarity,
			outputVec.length,
			`Embedding similarity: ${similarity.toFixed(4)}`,
		);
	}

	private cosineSim(a: number[], b: number[]): number {
		let dot = 0;
		let normA = 0;
		let normB = 0;
		for (let i = 0; i < a.length; i++) {
			dot += a[i] * b[i];
			normA += a[i] * a[i];
			normB += b[i] * b[i];
		}
		const denom = Math.sqrt(normA) * Math.sqrt(normB);
		return denom === 0 ? 0 : dot / denom;
	}

	private result(
		value: number,
		rawValue: number,
		dimensions: number,
		reason: string,
		extraMetadata?: Record<string, unknown>,
	): ScoreResult {
		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value,
			rawValue,
			reason,
			metadata: { dimensions, ...extraMetadata },
		};
	}
}
