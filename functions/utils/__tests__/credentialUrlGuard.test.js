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

// Every way a credential can be put in a query string: searchParams.set or
// .append, a hand-built "?token=" / "&code=" in a string or template, or a
// whole .search assignment carrying one.
const CREDENTIAL_IN_QUERY = [
  /searchParams\.(?:set|append)\(\s*["'`](?:token|code)["'`]/,
  /[?&](?:token|code)=\$\{/,
  /["'`][^"'`\n]*[?&](?:token|code)=["'`]/,
  /\.search\s*=\s*[^;\n]*\b(?:token|code)\b/,
];

describe("credential URLs keep secrets out of query strings", () => {
  it("does not write activation or invite secrets with searchParams.set", () => {
    const offenders = walk(functionsRoot)
      .filter((filePath) => !filePath.split(path.sep).includes("__tests__"))
      .filter((filePath) => CREDENTIAL_IN_QUERY.some((pattern) => pattern.test(readFileSync(filePath, "utf8"))))
      .map((filePath) => path.relative(functionsRoot, filePath).split(path.sep).join("/"));

    expect(offenders).toEqual([]);
  });

  it("each pattern catches its form", () => {
    const samples = [
      'url.searchParams.set("token", t);',
      "url.searchParams.append('code', c);",
      "const link = `${base}/activate?token=${t}`;",
      'const link = base + "/admin/signup?code=" + c;',
      "url.search = new URLSearchParams({ token: t }).toString();",
    ];
    for (const sample of samples) {
      expect(
        CREDENTIAL_IN_QUERY.some((pattern) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
    expect(
      CREDENTIAL_IN_QUERY.some((pattern) => pattern.test("url.hash = new URLSearchParams({ token: t }).toString();")),
    ).toBe(false);
  });
});
