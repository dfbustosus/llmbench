import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		name: "core",
		globals: true,
		exclude: ["dist/**", "node_modules/**"],
	},
});
