import { z } from "zod";
import { getRepos, publicProcedure, router } from "../server";

export const projectRouter = router({
	list: publicProcedure.query(async () => {
		return getRepos().project.findAll();
	}),

	getById: publicProcedure.input(z.string()).query(async ({ input }) => {
		return getRepos().project.findById(input);
	}),

	create: publicProcedure
		.input(
			z.object({
				name: z.string().trim().min(1).max(200),
				description: z.string().trim().max(2000).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			return getRepos().project.create(input);
		}),

	update: publicProcedure
		.input(
			z.object({
				id: z.string().min(1),
				name: z.string().trim().min(1).max(200).optional(),
				description: z.string().trim().max(2000).optional(),
			}),
		)
		.mutation(async ({ input }) => {
			const { id, ...data } = input;
			return getRepos().project.update(id, data);
		}),

	delete: publicProcedure.input(z.string()).mutation(async ({ input }) => {
		return getRepos().project.delete(input);
	}),

	stats: publicProcedure.query(async () => {
		const repos = getRepos();
		const totalProjects = await repos.project.countAll();
		const runCounts = await repos.evalRun.countAll();
		return {
			totalProjects,
			totalRuns: runCounts.total,
			activeRuns: runCounts.active,
		};
	}),
});
