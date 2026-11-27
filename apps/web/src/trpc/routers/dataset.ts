import { z } from "zod";
import { getRepos, publicProcedure, router } from "../server";

export const datasetRouter = router({
	listByProject: publicProcedure.input(z.string()).query(async ({ input }) => {
		return getRepos().dataset.findByProjectId(input);
	}),

	getById: publicProcedure.input(z.string()).query(async ({ input }) => {
		return getRepos().dataset.findById(input);
	}),

	create: publicProcedure
		.input(
			z.object({
				projectId: z.string().min(1),
				name: z.string().trim().min(1).max(200),
				description: z.string().trim().max(2000).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const repos = getRepos();
			const existing = await repos.dataset.findByNameInProject(input.projectId, input.name);
			const nextVersion = existing.length > 0 ? existing[0].version + 1 : 1;
			return repos.dataset.create({ ...input, version: nextVersion });
		}),

	getTestCases: publicProcedure.input(z.string()).query(async ({ input }) => {
		return getRepos().testCase.findByDatasetId(input);
	}),

	addTestCase: publicProcedure
		.input(
			z.object({
				datasetId: z.string().min(1),
				input: z.string().min(1).max(100_000),
				expected: z.string().max(100_000),
				tags: z.array(z.string().trim().min(1).max(100)).max(50).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const repos = getRepos();
			const existing = await repos.testCase.findByDatasetId(input.datasetId);
			const maxOrderIndex = existing.reduce((max, tc) => Math.max(max, tc.orderIndex), -1);
			return repos.testCase.create({
				...input,
				orderIndex: maxOrderIndex + 1,
			});
		}),

	delete: publicProcedure.input(z.string()).mutation(async ({ input }) => {
		return getRepos().dataset.delete(input);
	}),
});
