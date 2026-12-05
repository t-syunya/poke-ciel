import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  build: {
    manifest: true,
    rollupOptions: {
      // Keep the calculation host as a separate module for future workspaces.
      input: {
        app: fileURLToPath(new URL("./index.html", import.meta.url)),
        calculation: fileURLToPath(
          new URL("./src/calculation.ts", import.meta.url),
        ),
      },
      preserveEntrySignatures: "strict",
    },
  },
});
