import type { IScorer, ScoreResult, ScorerType } from "@llmbench/types";
import { countNgrams, getNgrams, tokenize } from "./tokenizer.js";

export interface BleuOptions {
	maxN?: number;
	weights?: number[];
}

export class BleuScorer implements IScorer {
	readonly id = "bleu";
	readonly name = "BLEU";
	readonly type: ScorerType = "bleu";
	private maxN: number;
	private weights: number[];

	constructor(options?: BleuOptions) {
		const rawMaxN = options?.maxN ?? 4;
		this.maxN = Number.isInteger(rawMaxN) && rawMaxN >= 1 ? rawMaxN : 4;
		this.weights = normalizeWeights(options?.weights, this.maxN);
	}

	async score(output: string, expected: string): Promise<ScoreResult> {
		const candidateTokens = tokenize(output);
		const referenceTokens = tokenize(expected);

		if (candidateTokens.length === 0) {
			return this.result(
				0,
				0,
				Array(this.maxN).fill(0),
				candidateTokens.length,
				referenceTokens.length,
			);
		}

		// Brevity penalty
		const bp =
			candidateTokens.length >= referenceTokens.length
				? 1
				: Math.exp(1 - referenceTokens.length / candidateTokens.length);

		// Modified n-gram precisions
		const precisions: number[] = [];
		let logSum = 0;
		let allPositive = true;

		for (let n = 1; n <= this.maxN; n++) {
			const weight = this.weights[n - 1];
			const candNgrams = getNgrams(candidateTokens, n);
			const refNgrams = getNgrams(referenceTokens, n);

			if (candNgrams.length === 0) {
				precisions.push(0);
				if (weight > 0) {
					allPositive = false;
				}
				continue;
			}

			const candCounts = countNgrams(candNgrams);
			const refCounts = countNgrams(refNgrams);

			let clipped = 0;
			for (const [ngram, count] of candCounts) {
				clipped += Math.min(count, refCounts.get(ngram) || 0);
			}

			const precision = clipped / candNgrams.length;
			precisions.push(precision);

			if (weight > 0) {
				if (precision === 0) {
					allPositive = false;
				} else {
					logSum += weight * Math.log(precision);
				}
			}
		}

		const value = allPositive && Number.isFinite(logSum) ? bp * Math.exp(logSum) : 0;

		return this.result(value, bp, precisions, candidateTokens.length, referenceTokens.length);
	}

	private result(
		value: number,
		brevityPenalty: number,
		ngramPrecisions: number[],
		candidateLength: number,
		referenceLength: number,
	): ScoreResult {
		const safeValue = Number.isFinite(value) ? value : 0;
		return {
			scorerId: this.id,
			scorerName: this.name,
			scorerType: this.type,
			value: Math.max(0, Math.min(1, safeValue)),
			rawValue: safeValue,
			reason: `BLEU score: ${safeValue.toFixed(4)}`,
			metadata: { brevityPenalty, ngramPrecisions, candidateLength, referenceLength },
		};
	}
}

function normalizeWeights(weights: number[] | undefined, maxN: number): number[] {
	if (!Array.isArray(weights) || weights.length === 0) {
		return Array(maxN).fill(1 / maxN);
	}

	const padded = Array.from({ length: maxN }, (_, i) => {
		const w = weights[i];
		return typeof w === "number" && Number.isFinite(w) && w >= 0 ? w : 0;
	});

	const sum = padded.reduce((acc, w) => acc + w, 0);
	if (sum <= 0) {
		return Array(maxN).fill(1 / maxN);
	}

	return padded.map((w) => w / sum);
}
