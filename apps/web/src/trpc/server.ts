import {
	CacheRepository,
	CostRecordRepository,
	createDB,
	DatasetRepository,
	EvalResultRepository,
	EvalRunRepository,
	EventRepository,
	initializeDB,
	type LLMBenchDB,
	ProjectRepository,
	ProviderRepository,
	ScoreRepository,
	TestCaseRepository,
} from "@llmbench/db";
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";

const LOCAL_PATH_PATTERN = /(?:\/Users\/|\/home\/|\/var\/|\/tmp\/|[A-Za-z]:\\)/;

function formatInternalErrorMessage(message: string): string {
	if (process.env.NODE_ENV === "production") {
		return "Internal server error";
	}
	const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
	if (!firstLine || LOCAL_PATH_PATTERN.test(firstLine)) {
		return "Internal server error";
	}
	return firstLine;
}

const t = initTRPC.context<{ db: LLMBenchDB }>().create({
	transformer: superjson,
	errorFormatter({ shape, error }) {
		const { stack: _stack, ...safeData } = shape.data;
		const isUnexpectedInternal =
			error.code === "INTERNAL_SERVER_ERROR" && !(error.cause instanceof TRPCError);

		return {
			...shape,
			message: isUnexpectedInternal ? formatInternalErrorMessage(shape.message) : shape.message,
			data: safeData,
		};
	},
});

export const router = t.router;
export const publicProcedure = t.procedure;

// Use globalThis to persist DB connection across Next.js HMR in dev mode
const globalForDb = globalThis as unknown as {
	__llmbenchDb?: LLMBenchDB;
	__llmbenchRepos?: ReturnType<typeof createRepositories>;
};

export function getDB(): LLMBenchDB {
	if (!globalForDb.__llmbenchDb) {
		const dbPath = process.env.LLMBENCH_DB_PATH || "./llmbench.db";
		globalForDb.__llmbenchDb = createDB(dbPath);
		initializeDB(globalForDb.__llmbenchDb);
	}
	return globalForDb.__llmbenchDb;
}

function createRepositories(database: LLMBenchDB) {
	return {
		project: new ProjectRepository(database),
		dataset: new DatasetRepository(database),
		testCase: new TestCaseRepository(database),
		evalRun: new EvalRunRepository(database),
		evalResult: new EvalResultRepository(database),
		score: new ScoreRepository(database),
		costRecord: new CostRecordRepository(database),
		provider: new ProviderRepository(database),
		cache: new CacheRepository(database),
		event: new EventRepository(database),
	};
}

export function getRepos() {
	if (!globalForDb.__llmbenchRepos) {
		globalForDb.__llmbenchRepos = createRepositories(getDB());
	}
	return globalForDb.__llmbenchRepos;
}
