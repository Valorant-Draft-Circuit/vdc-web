import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    include: ["**/__tests__/**/*.test.ts"],
    exclude: [...configDefaults.exclude, ".claude/**", ".next/**", "dist-server/**", "prisma/**"],
    environment: "node",
  },
});
