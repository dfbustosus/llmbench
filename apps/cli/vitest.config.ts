import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		name: "cli",
		globals: true,
		exclude: ["dist/**", "node_modules/**"],
	},
});
