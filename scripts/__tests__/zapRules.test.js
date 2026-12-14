import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const read = (path) => readFileSync(`${REPO_ROOT}${path}`, "utf8");

// The rules file is read by zap-baseline.py (zap_common.load_config), not by
// us, and two misreadings of its format shipped:
//   - A sub-alert id ("10055-4") crashes the Automation Framework plan at
//     int(id) before any scan runs, while the action still exits green. Every
//     scheduled scan did nothing until 2026-12.
//   - The third column is a URL regex ONLY for OUTOFSCOPE. On IGNORE/WARN/FAIL
//     it is discarded, so "10063 IGNORE .*cdn-cgi.*" ignored that check on
//     every page, not just /cdn-cgi/.
function parseRules(text) {
  return text
    .split("\n")
    .map((line, index) => ({ line, number: index + 1 }))
    .filter(({ line }) => !line.startsWith("#") && line.trim() !== "")
    .map(({ line, number }) => {
      const [id, action, third = ""] = line.replace(/\r$/, "").split("\t");
      return { id, action, third, number, line };
    });
}

const LEVELS = new Set(["IGNORE", "INFO", "WARN", "FAIL"]);

function ruleProblems(rules) {
  const problems = [];
  for (const rule of rules) {
    const where = `.zap/rules.tsv:${rule.number}`;
    if (rule.line.split("\t").length < 3) {
      problems.push(`${where}: needs three tab-separated fields (ZAP raises on fewer)`);
      continue;
    }
    if (rule.action === "OUTOFSCOPE") {
      // OUTOFSCOPE keys may be a comma list, each a bare plugin id.
      if (!/^(\d+|\*)(,(\d+|\*))*$/.test(rule.id)) problems.push(`${where}: "${rule.id}" is not a plugin id list`);
      if (rule.third.trim() === "" || rule.third.trim() === ".*") {
        problems.push(`${where}: OUTOFSCOPE needs a URL regex narrower than .*`);
      }
      continue;
    }
    if (!/^\d+$/.test(rule.id))
      problems.push(`${where}: "${rule.id}" is not an integer plugin id (int(id) crashes the scan)`);
    if (!LEVELS.has(rule.action)) problems.push(`${where}: "${rule.action}" is not a ZAP level`);
    // Anything but a bare ".*" in column 3 reads like a URL scope, which ZAP
    // ignores on these levels. Scope with OUTOFSCOPE instead.
    const third = rule.third.trim();
    if (third !== "" && third !== ".*" && !rule.third.includes("\t")) {
      problems.push(`${where}: "${third}" looks like a URL scope, which ${rule.action} ignores; use OUTOFSCOPE`);
    }
  }
  return problems;
}

describe(".zap/rules.tsv is a file zap-baseline.py reads the way we mean", () => {
  it("has no rule that crashes the scan or silently widens an ignore", () => {
    const rules = parseRules(read(".zap/rules.tsv"));
    expect(rules.length).toBeGreaterThan(5);
    expect(ruleProblems(rules)).toEqual([]);
  });

  // The guard must fail on the two shapes that actually shipped.
  it("rejects a sub-alert id", () => {
    expect(ruleProblems(parseRules("10055-4\tIGNORE\t.*\n"))).toHaveLength(1);
  });

  it("rejects a URL regex on an IGNORE rule", () => {
    expect(ruleProblems(parseRules("10063\tIGNORE\t.*cdn-cgi.*\n"))).toHaveLength(1);
  });

  it("accepts a URL-scoped OUTOFSCOPE rule and rejects an unscoped one", () => {
    expect(ruleProblems(parseRules("90004\tOUTOFSCOPE\t.*/embed/.*\n"))).toEqual([]);
    expect(ruleProblems(parseRules("90004\tOUTOFSCOPE\t.*\n"))).toHaveLength(1);
  });
});

describe("zap-baseline.yml fails when the scan did not run", () => {
  const workflow = read(".github/workflows/zap-baseline.yml");

  it("checks for the JSON report after the scan step", () => {
    const scan = workflow.indexOf("zaproxy/action-baseline@");
    const check = workflow.indexOf("[ ! -s report_json.json ]");
    expect(scan).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(scan);
  });

  it("errors, not warns, when the report upload finds nothing", () => {
    const upload = workflow.slice(workflow.indexOf("name: Upload ZAP Report"));
    expect(upload).toMatch(/if-no-files-found: error/);
  });
});
