import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const currentFile = fileURLToPath(import.meta.url);
const functionsRoot = path.join(path.dirname(currentFile), "../../");

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(fullPath));
    else if (entry.isFile() && entry.name.endsWith(".js")) files.push(fullPath);
  }
  return files;
}

describe("credential URLs keep secrets out of query strings", () => {
  it("does not write activation or invite secrets with searchParams.set", () => {
    const offenders = walk(functionsRoot)
      .filter((filePath) => !filePath.split(path.sep).includes("__tests__"))
      .filter((filePath) => /searchParams\.set\(["'](?:token|code)["']/.test(readFileSync(filePath, "utf8")))
      .map((filePath) => path.relative(functionsRoot, filePath).split(path.sep).join("/"));

    expect(offenders).toEqual([]);
  });
});
