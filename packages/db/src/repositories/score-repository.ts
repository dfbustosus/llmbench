import type { ScoreResult } from "@llmbench/types";
import { eq, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { LLMBenchDB } from "../client.js";
import { BATCH_CHUNK_SIZE, DEFAULT_LIMITS } from "../constants.js";
import { evalResults, scores } from "../schema/index.js";

export class ScoreRepository {
	constructor(private db: LLMBenchDB) {}

	async create(resultId: string, scoreResult: ScoreResult): Promise<ScoreResult & { id: string }> {
		const record = this.toScoreRecord(resultId, scoreResult);

		this.db.insert(scores).values(record).run();

		return { id: record.id, ...scoreResult };
	}

	async createMany(resultId: string, scoreResults: ScoreResult[]): Promise<void> {
		if (scoreResults.length === 0) return;

		const records = scoreResults.map((sr) => this.toScoreRecord(resultId, sr));

		// SQLite has a ~32766 bind variable limit. With 9 columns per row,
		// insert in chunks of 500 to stay well under the limit.
		// Wrapped in a transaction so all chunks commit or none do.
		this.db.transaction((tx) => {
			for (let i = 0; i < records.length; i += BATCH_CHUNK_SIZE) {
				tx.insert(scores)
					.values(records.slice(i, i + BATCH_CHUNK_SIZE))
					.run();
			}
		});
	}

	async findByResultId(resultId: string): Promise<ScoreResult[]> {
		const rows = this.db.select().from(scores).where(eq(scores.resultId, resultId)).all();
		return rows.map(this.toScoreResult);
	}

	async findByRunId(
		runId: string,
		options?: { limit?: number; offset?: number },
	): Promise<Record<string, ScoreResult[]>> {
		const rows = this.db
			.select({
				resultId: scores.resultId,
				scorerId: scores.scorerId,
				scorerName: scores.scorerName,
				scorerType: scores.scorerType,
				value: scores.value,
				rawValue: scores.rawValue,
				reason: scores.reason,
				metadata: scores.metadata,
			})
			.from(scores)
			.innerJoin(evalResults, eq(scores.resultId, evalResults.id))
			.where(eq(evalResults.runId, runId))
			.limit(options?.limit ?? DEFAULT_LIMITS.SCORES)
			.offset(options?.offset ?? 0)
			.all();

		const result: Record<string, ScoreResult[]> = {};
		for (const row of rows) {
			const score: ScoreResult = {
				scorerId: row.scorerId,
				scorerName: row.scorerName,
				scorerType: row.scorerType as ScoreResult["scorerType"],
				value: row.value,
				rawValue: row.rawValue ?? undefined,
				reason: row.reason ?? undefined,
				metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
			};
			if (!result[row.resultId]) {
				result[row.resultId] = [];
			}
			result[row.resultId].push(score);
		}
		return result;
	}

	async deleteByRunId(runId: string): Promise<number> {
		const result = this.db
			.delete(scores)
			.where(sql`${scores.resultId} IN (SELECT id FROM eval_results WHERE run_id = ${runId})`)
			.run();
		return result.changes;
	}

	async replaceRunScores(
		runId: string,
		entries: Array<{ resultId: string; scores: ScoreResult[] }>,
	): Promise<void> {
		const records = entries.flatMap(({ resultId, scores: resultScores }) =>
			resultScores.map((sr) => this.toScoreRecord(resultId, sr)),
		);

		this.db.transaction((tx) => {
			tx.delete(scores)
				.where(sql`${scores.resultId} IN (SELECT id FROM eval_results WHERE run_id = ${runId})`)
				.run();

			for (let i = 0; i < records.length; i += BATCH_CHUNK_SIZE) {
				tx.insert(scores)
					.values(records.slice(i, i + BATCH_CHUNK_SIZE))
					.run();
			}
		});
	}

	private toScoreRecord(resultId: string, scoreResult: ScoreResult) {
		return {
			id: nanoid(),
			resultId,
			scorerId: scoreResult.scorerId,
			scorerName: scoreResult.scorerName,
			scorerType: scoreResult.scorerType,
			value: scoreResult.value,
			rawValue: scoreResult.rawValue ?? null,
			reason: scoreResult.reason ?? null,
			metadata: scoreResult.metadata ? JSON.stringify(scoreResult.metadata) : null,
		};
	}

	private toScoreResult(row: typeof scores.$inferSelect): ScoreResult {
		return {
			scorerId: row.scorerId,
			scorerName: row.scorerName,
			scorerType: row.scorerType as ScoreResult["scorerType"],
			value: row.value,
			rawValue: row.rawValue ?? undefined,
			reason: row.reason ?? undefined,
			metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
		};
	}
}
