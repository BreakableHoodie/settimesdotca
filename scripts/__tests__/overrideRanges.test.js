import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import { LOCKFILES } from "../lockfiles.mjs";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

// These two plugins have not declared support for eslint 10 yet. They are the
// only intentional peer-range exceptions in the two lockfiles.
const ESLINT_10_PEER_ALLOWLIST = new Set(["eslint-plugin-jsx-a11y", "eslint-plugin-react"]);

// A RATCHET, not a ban (#1208). Every entry below is an `overrides` entry that
// forces a version outside what its dependent declares, and every one was
// added on purpose to clear a security advisory, all in the Lighthouse CI dev
// toolchain (`npm audit --omit=dev` is clean). Forcing them back into range
// made the audit WORSE (3 moderate -> 1 high, 4 moderate, 3 low), so they are
// recorded, not fixed.
//
// What the guard enforces:
//   - any conflict NOT listed here fails: a new override, or a Dependabot bump
//     that pushes an existing override out of a dependent's range, is exactly
//     the #1205 failure (a root js-yaml override crashed validate:openapi);
//   - any entry that no longer conflicts fails too, so the list only shrinks.
//     Delete the entry when its override is removed or its dependent catches up.
//
// Keyed on lockfile + dependent + dependency, NOT versions, so a patch bump
// inside the same conflict does not churn this list.
const KNOWN_OVERRIDE_CONFLICTS = {
  "frontend/package-lock.json|node_modules/@lhci/cli|chrome-launcher": "January 2026 release (#21)",
  "frontend/package-lock.json|node_modules/@tailwindcss/typography|postcss-selector-parser":
    "GHSA-rj75-hqrm-r3gf (<6.1.5); typography 0.5.20 pins 6.0.10 exactly, 6.1.5 is a minor bump and the built CSS is byte-identical (#1267)",
  "frontend/package-lock.json|node_modules/puppeteer-core|ws": "audit alerts (#327), via the lighthouse ws override",
  // Resolved 2026-12-15: @lhci/cli > uuid, @lhci/utils > js-yaml and
  // puppeteer-core > @puppeteer/browsers. Their dependents moved PAST the
  // pins (uuid ^14.0.3, js-yaml ^5.5.0, @puppeteer/browsers 3.2.7), so the
  // overrides had begun forcing versions down; removed with a clean audit.
  // The MCP Worker's lockfile needs none: its tsx > esbuild edge left with
  // workers-mcp (#1413). Both undici@7 overrides went once wrangler, miniflare
  // and workers-utils pinned a patched 7.30.x (#1510, #1520).
};

const conflictKey = (v) => `${v.lockfile}|${v.dependent}|${v.dependency}`;

function isSemverRange(range) {
  if (typeof range !== "string") return false;
  if (/^(?:file:|git(?:\+|:)|https?:|npm:|workspace:)/.test(range)) return false;
  return semver.validRange(range) !== null;
}

function resolvePackage(packages, dependentPath, dependencyName) {
  let current = dependentPath;
  while (true) {
    const candidate = current
      ? posix.join(current, "node_modules", dependencyName)
      : posix.join("node_modules", dependencyName);
    if (packages[candidate]) return { path: candidate, entry: packages[candidate] };
    if (!current) return undefined;
    current = posix.dirname(current);
    if (current === ".") current = "";
  }
}

function scanLockfile(lock, lockfile) {
  const packages = lock.packages ?? {};
  const violations = [];
  let examinedEdges = 0;

  for (const [dependentPath, dependent] of Object.entries(packages)) {
    for (const [kind, dependencies] of Object.entries({
      dependencies: dependent?.dependencies,
      optionalDependencies: dependent?.optionalDependencies,
      peerDependencies: dependent?.peerDependencies,
    })) {
      for (const [dependencyName, declaredRange] of Object.entries(dependencies ?? {})) {
        if (kind === "peerDependencies" && dependent.peerDependenciesMeta?.[dependencyName]?.optional) continue;
        if (!isSemverRange(declaredRange)) continue;

        const resolved = resolvePackage(packages, dependentPath, dependencyName);
        if (!resolved || typeof resolved.entry.version !== "string") continue;
        examinedEdges += 1;

        // Only the documented case: a PEER edge from one of these plugins, with
        // eslint 10 installed. eslint 11, or a non-peer edge, is scanned as usual.
        if (
          kind === "peerDependencies" &&
          dependencyName === "eslint" &&
          ESLINT_10_PEER_ALLOWLIST.has(posix.basename(dependentPath)) &&
          semver.major(resolved.entry.version) === 10
        ) {
          continue;
        }
        if (!semver.satisfies(resolved.entry.version, declaredRange)) {
          violations.push({
            lockfile,
            dependent: dependentPath || ".",
            dependency: dependencyName,
            declaredRange,
            resolvedVersion: resolved.entry.version,
          });
        }
      }
    }
  }

  return { examinedEdges, violations };
}

function readLockfile(lockfile) {
  return JSON.parse(readFileSync(`${REPO_ROOT}/${lockfile}`, "utf8"));
}

function formatViolation(violation) {
  return (
    `  ${violation.lockfile}: ${violation.dependent} -> ${violation.dependency} ` +
    `(declared ${violation.declaredRange}, resolved ${violation.resolvedVersion})`
  );
}

describe("dependency overrides stay within dependent ranges", () => {
  const violations = () => LOCKFILES.flatMap((lockfile) => scanLockfile(readLockfile(lockfile), lockfile).violations);

  it("has no installed dependency outside its declared range, except the recorded ones", () => {
    const unexpected = violations().filter((v) => !(conflictKey(v) in KNOWN_OVERRIDE_CONFLICTS));
    expect(
      unexpected,
      `Installed dependency edges outside their declared ranges (not in KNOWN_OVERRIDE_CONFLICTS):\n` +
        `${unexpected.map(formatViolation).join("\n")}\n` +
        `Fix the override, or record it with the advisory that justifies it.`,
    ).toEqual([]);
  });

  it("records no conflict that has already been resolved (the list only shrinks)", () => {
    const live = new Set(violations().map(conflictKey));
    const stale = Object.keys(KNOWN_OVERRIDE_CONFLICTS).filter((key) => !live.has(key));
    expect(stale, `No longer out of range; delete from KNOWN_OVERRIDE_CONFLICTS:\n  ${stale.join("\n  ")}`).toEqual([]);
  });

  // One case per review finding on #1222, each built so the real lockfiles
  // (which contain none of these shapes today) cannot hide a regression.
  const scanOne = (packages) => scanLockfile({ packages }, "synthetic/package-lock.json").violations;

  it("scans optionalDependencies, not only dependencies and peers", () => {
    expect(
      scanOne({
        "node_modules/parent": { version: "1.0.0", optionalDependencies: { child: "^2.0.0" } },
        "node_modules/child": { version: "1.0.0" },
      }),
    ).toEqual([expect.objectContaining({ dependency: "child", declaredRange: "^2.0.0" })]);
  });

  it("does not let a prerelease satisfy a range that did not opt into one", () => {
    expect(
      scanOne({
        "node_modules/parent": { version: "1.0.0", dependencies: { child: "^1.0.0" } },
        "node_modules/child": { version: "1.1.0-beta.1" },
      }),
    ).toEqual([expect.objectContaining({ dependency: "child", resolvedVersion: "1.1.0-beta.1" })]);
  });

  it("exempts only the eslint-10 PEER edge of the named plugins", () => {
    const plugin = (kind, eslint) => ({
      "node_modules/eslint-plugin-react": { version: "7.0.0", [kind]: { eslint: "^8 || ^9" } },
      "node_modules/eslint": { version: eslint },
    });
    expect(scanOne(plugin("peerDependencies", "10.11.0"))).toEqual([]);
    expect(scanOne(plugin("peerDependencies", "11.0.0"))).toHaveLength(1);
    expect(scanOne(plugin("dependencies", "10.11.0"))).toHaveLength(1);
  });

  it("examines both lockfiles and rejects a synthetic mismatch", () => {
    const results = LOCKFILES.map((lockfile) => scanLockfile(readLockfile(lockfile), lockfile));
    expect(results[0].examinedEdges).toBeGreaterThan(500);
    expect(results[1].examinedEdges).toBeGreaterThan(1000);

    const synthetic = scanLockfile(
      {
        packages: {
          "": { dependencies: { parent: "1.0.0" } },
          "node_modules/parent": { version: "1.0.0", dependencies: { child: "^2.0.0" } },
          "node_modules/child": { version: "1.0.0" },
        },
      },
      "synthetic/package-lock.json",
    );
    expect(synthetic.violations).toEqual([
      expect.objectContaining({
        dependent: "node_modules/parent",
        dependency: "child",
        declaredRange: "^2.0.0",
        resolvedVersion: "1.0.0",
      }),
    ]);
  });
});

// An override whose package left the tree does nothing, and still reads as a
// security control (the 2026-12-15 report card found two: workers-mcp-server's
// ip-address and frontend's external-editor). Every override key, nested ones
// included, must name a package its lockfile still installs.
function overrideNames(overrides, trail = []) {
  return Object.entries(overrides ?? {}).flatMap(([key, value]) => {
    if (key === ".") return [];
    // "name", "@scope/name", "name@range" or "@scope/name@range".
    const name = key.startsWith("@") ? key.split("@").slice(0, 2).join("@") : key.split("@")[0];
    const here = { name, path: [...trail, key].join(" > ") };
    return typeof value === "object" ? [here, ...overrideNames(value, [...trail, key])] : [here];
  });
}

function deadOverrides(manifest, lock) {
  const installed = new Set(Object.keys(lock.packages ?? {}).map((path) => path.replace(/^.*node_modules\//, "")));
  return overrideNames(manifest.overrides).filter(({ name }) => !installed.has(name));
}

describe("dependency overrides still target installed packages", () => {
  it("has no override for a package its lockfile no longer contains", () => {
    const dead = LOCKFILES.flatMap((lockfile) => {
      const dir = dirname(lockfile) === "." ? "" : `${dirname(lockfile)}/`;
      const manifest = JSON.parse(readFileSync(`${REPO_ROOT}/${dir}package.json`, "utf8"));
      return deadOverrides(manifest, readLockfile(lockfile)).map(({ path }) => `${lockfile}: ${path}`);
    });
    expect(dead, `Overrides with nothing to override; delete them:\n  ${dead.join("\n  ")}`).toEqual([]);
  });

  it("flags scoped, ranged and nested override keys whose package is absent", () => {
    const lock = { packages: { "node_modules/present": {}, "node_modules/@scope/kept": {} } };
    const manifest = {
      overrides: { present: "1", "@scope/kept@2": "2", gone: "1", "@scope/gone@1": "1", present2: { nested: "1" } },
    };
    expect(deadOverrides(manifest, lock).map(({ path }) => path)).toEqual([
      "gone",
      "@scope/gone@1",
      "present2",
      "present2 > nested",
    ]);
  });
});
