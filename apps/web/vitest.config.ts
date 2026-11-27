import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		alias: {
			"@": fileURLToPath(new URL("./src", import.meta.url)),
		},
	},
	test: {
		name: "web",
		environment: "node",
		globals: true,
		exclude: [".next/**", "node_modules/**"],
	},
});
