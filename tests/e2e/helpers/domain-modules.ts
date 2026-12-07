import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import ts from "typescript";

// Serve the complete domain graph, including its circular schema imports.
// Transpiling index.ts alone leaves relative imports unavailable in preview.
export async function routeDomainModules(page: Page) {
  await page.route("**/__test/domain.js", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export * from "./domain/index.ts";',
    }),
  );
  for (const name of [
    "index",
    "battle",
    "battle-editor",
    "collection",
    "inference-cache",
    "temporary-limits",
  ]) {
    const body = ts.transpileModule(
      readFileSync(`packages/domain/src/${name}.ts`, "utf8"),
      {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
        },
      },
    ).outputText;
    await page.route(`**/__test/domain/${name}.ts`, (route) =>
      route.fulfill({ contentType: "text/javascript", body }),
    );
  }
}
