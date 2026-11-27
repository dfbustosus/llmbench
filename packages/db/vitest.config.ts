import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		name: "db",
		globals: true,
		exclude: ["dist/**", "node_modules/**"],
	},
});
