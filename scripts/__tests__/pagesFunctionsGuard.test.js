import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guard } from "../pages-functions-guard.mjs";

const REPO_ROOT = join(import.meta.dirname, "../..");
const TOKEN = "token-that-must-not-be-printed";
const ENV = {
  CLOUDFLARE_ACCOUNT_ID: "account",
  CLOUDFLARE_API_TOKEN: TOKEN,
  PAGES_PROJECT: "settimesdotca",
  DEPLOY_ENV: "production",
  COMMIT_SHA: "commit-sha",
  DEPLOYMENT_SHORT_ID: "deployment-short",
};

function deployment(overrides = {}) {
  return {
    id: "deployment-id",
    short_id: "deployment-short",
    created_on: "2026-12-15T12:00:00.000Z",
    uses_functions: true,
    latest_stage: { status: "success" },
    deployment_trigger: { metadata: { commit_hash: "commit-sha" } },
    ...overrides,
  };
}

function fakeFetch(deployments, { rollback = { success: true, result: {} } } = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, options });
    if (options.method === "POST") {
      return response(rollback);
    }
    // One page of deployments, like a short project history.
    if (url.includes("page=")) return response({ success: true, result: [] });
    return response({ success: true, result: deployments });
  };
  return { calls, fetch };
}

function response(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

const noSleep = async () => {};

describe("Pages Functions deployment guard", () => {
  it("passes a healthy deployment without posting a rollback", async () => {
    const fake = fakeFetch([deployment()]);

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result).toEqual({ code: 0, lines: ["ok: deployment-short has Functions"] });
    expect(fake.calls).toHaveLength(1);
  });

  it("rolls production back to the newest older successful deployment with Functions", async () => {
    const fake = fakeFetch([
      deployment({ id: "bad-current", short_id: "bad", uses_functions: false }),
      deployment({
        id: "older-no-functions",
        short_id: "older-bad",
        created_on: "2026-12-14T12:00:00.000Z",
        uses_functions: false,
      }),
      deployment({
        id: "failed-stage",
        short_id: "failed",
        created_on: "2026-12-13T12:00:00.000Z",
        latest_stage: { status: "failure" },
      }),
      deployment({
        id: "good-target",
        short_id: "good",
        created_on: "2026-12-12T12:00:00.000Z",
      }),
    ]);

    const result = await guard({ sleep: noSleep, env: { ...ENV, DEPLOYMENT_SHORT_ID: "bad" }, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/account/pages/projects/settimesdotca/deployments/good-target/rollback",
    );
  });

  it("reports that production needs a manual rollback when no target is usable", async () => {
    const fake = fakeFetch([deployment({ uses_functions: false })]);

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls).toHaveLength(2); // the list, then an empty second page
    expect(fake.calls.every((call) => call.options.method !== "POST")).toBe(true);
    expect(result.lines.join("\n")).toContain("manual rollback");
  });

  it("does not roll preview deployments back", async () => {
    const fake = fakeFetch([deployment({ uses_functions: false })]);

    const result = await guard({ sleep: noSleep, env: { ...ENV, DEPLOY_ENV: "preview" }, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls).toHaveLength(1);
    expect(result.lines.join("\n")).not.toContain("manual rollback");
  });

  it("judges this deployment by its own id when a rerun shares the commit", async () => {
    const fake = fakeFetch([
      deployment({ id: "older-good", short_id: "older", created_on: "2026-12-14T12:00:00.000Z" }),
      deployment({
        id: "newer-bad",
        short_id: "newer",
        created_on: "2026-12-15T12:00:00.000Z",
        uses_functions: false,
      }),
    ]);

    const result = await guard({ sleep: noSleep, env: { ...ENV, DEPLOYMENT_SHORT_ID: "newer" }, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].url).toContain("older-good/rollback");
  });

  it("never approves an older deployment of the same commit while this one is unlisted", async () => {
    // A rerun: the older deployment of this commit is healthy and listed; the
    // new one (broken or not) is not listed yet. Approving the older one would
    // let a broken new deployment through.
    const fake = fakeFetch([deployment({ id: "older-good", short_id: "older" })]);

    const result = await guard({ sleep: noSleep, env: { ...ENV, DEPLOYMENT_SHORT_ID: "newer" }, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain("newer is not listed");
    expect(fake.calls).toHaveLength(3); // listed, then retried twice
    expect(fake.calls.every((call) => call.options.method !== "POST")).toBe(true);
  });

  it("refuses a listed deployment of a different commit", async () => {
    const fake = fakeFetch([
      deployment({ uses_functions: false, deployment_trigger: { metadata: { commit_hash: "other" } } }),
    ]);

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls.every((call) => call.options.method !== "POST")).toBe(true);
  });

  it.each([null, undefined])("never rolls back when uses_functions is %s", async (value) => {
    const fake = fakeFetch([
      deployment({ uses_functions: value }),
      deployment({ id: "older-good", short_id: "older-good", created_on: "2026-12-14T12:00:00.000Z" }),
    ]);

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain("not rolled back");
    expect(fake.calls.every((call) => call.options.method !== "POST")).toBe(true);
  });

  it("finds a deployment that is listed only on a retry", async () => {
    let lists = 0;
    const fetch = async () => {
      lists += 1;
      return response({ success: true, result: lists === 1 ? [] : [deployment()] });
    };

    const result = await guard({ sleep: noSleep, env: ENV, fetch });

    expect(result.code).toBe(0);
    expect(lists).toBe(2);
  });

  it("never rolls back past a newer deployment", async () => {
    // The broken deployment is no longer what production serves: a later push
    // deployed after it. Rolling back would replace that newer one.
    const fake = fakeFetch([
      deployment({
        id: "newer",
        short_id: "newer",
        created_on: "2026-12-15T13:00:00.000Z",
        deployment_trigger: { metadata: { commit_hash: "later-sha" } },
      }),
      deployment({ id: "bad-current", short_id: "bad", uses_functions: false }),
      deployment({ id: "older-good", short_id: "older-good", created_on: "2026-12-14T12:00:00.000Z" }),
    ]);

    const result = await guard({ sleep: noSleep, env: { ...ENV, DEPLOYMENT_SHORT_ID: "bad" }, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(result.lines.join("\n")).toContain("newer is newer; not rolling back");
    expect(fake.calls.some((call) => call.options.method === "POST")).toBe(false);
  });

  it("names the cause of an API failure", async () => {
    const fetch = async () => response({}, false);

    const result = await guard({ sleep: noSleep, env: ENV, fetch });

    expect(result.lines.join("\n")).toContain("HTTP 500");
  });

  it.each(["status", "success", "network"])("fails closed on a %s list error", async (kind) => {
    const calls = [];
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (kind === "network") throw new Error("network failed");
      if (kind === "status") return response({}, false);
      return response({ success: false, errors: [{ message: "failure" }] });
    };

    const result = await guard({ sleep: noSleep, env: ENV, fetch });

    expect(result.code).toBe(1);
    expect(calls).toHaveLength(1);
    expect(result.lines.join("\n")).not.toContain(TOKEN);
  });

  it("reports a manual rollback when the rollback request fails", async () => {
    const fake = fakeFetch(
      [deployment({ uses_functions: false }), deployment({ created_on: "2026-12-14T12:00:00.000Z" })],
      {
        rollback: { success: false },
      },
    );

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result.code).toBe(1);
    expect(fake.calls).toHaveLength(2);
    expect(result.lines.join("\n")).toContain("manual rollback");
  });

  it("does not print the API token", async () => {
    const fake = fakeFetch([deployment({ uses_functions: false })]);

    const result = await guard({ sleep: noSleep, env: ENV, fetch: fake.fetch });

    expect(result.lines.join("\n")).not.toContain(TOKEN);
  });

  it("places the guard step immediately after the Pages deploy step", () => {
    const workflow = readFileSync(join(REPO_ROOT, ".github/workflows/cloudflare-pages.yml"), "utf8");
    const deployIndex = workflow.indexOf("wrangler pages deploy frontend/dist");
    const guardIndex = workflow.indexOf("- name: Verify the deployment kept its Functions");

    expect(deployIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeGreaterThan(deployIndex);
    // Nothing runs between the deploy and the guard.
    expect(workflow.slice(deployIndex, guardIndex)).not.toMatch(/\n\s*- name:/);
    // A failed deploy must not be masked by the tee, and the guard is handed
    // the deployment's own id.
    const deployStep = workflow.slice(workflow.lastIndexOf("- name:", deployIndex), guardIndex);
    expect(deployStep).toContain("set -o pipefail");
    expect(deployStep).toContain('echo "short_id=$short_id" >> "$GITHUB_OUTPUT"');
    expect(workflow.slice(guardIndex, guardIndex + 800)).toContain(
      "DEPLOYMENT_SHORT_ID: ${{ steps.pages_deploy.outputs.short_id }}",
    );
  });

  it("looks past the first page for a rollback target", async () => {
    const calls = [];
    const page1 = [
      deployment({ uses_functions: false }),
      deployment({
        id: "older-bad",
        short_id: "older-bad",
        created_on: "2026-12-14T12:00:00.000Z",
        uses_functions: false,
      }),
    ];
    const page2 = [deployment({ id: "page-two-good", short_id: "p2", created_on: "2026-12-13T12:00:00.000Z" })];
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (options.method === "POST") return response({ success: true, result: {} });
      if (url.includes("page=2")) return response({ success: true, result: page2 });
      if (url.includes("page=")) return response({ success: true, result: [] });
      return response({ success: true, result: page1 });
    };

    const result = await guard({ sleep: noSleep, env: ENV, fetch });

    expect(result.lines.join("\n")).toContain("rolled production back to p2");
    expect(calls.at(-1).url).toContain("page-two-good/rollback");
  });

  it("stops paging at an empty page and asks for a manual rollback", async () => {
    const calls = [];
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url.includes("page=")) return response({ success: true, result: [] });
      return response({ success: true, result: [deployment({ uses_functions: false })] });
    };

    const result = await guard({ sleep: noSleep, env: ENV, fetch });

    expect(result.lines.join("\n")).toContain("manual rollback");
    expect(calls.filter((call) => call.url.includes("page="))).toHaveLength(1);
    expect(calls.every((call) => call.options.method !== "POST")).toBe(true);
  });

  it("keeps the diagnosis when a later page cannot be read", async () => {
    const calls = [];
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      if (url.includes("page=")) return response({}, false);
      return response({ success: true, result: [deployment({ uses_functions: false })] });
    };

    const result = await guard({ sleep: noSleep, env: ENV, fetch });
    const text = result.lines.join("\n");

    expect(result.code).toBe(1);
    expect(text).toContain("deployment-short has no Functions");
    expect(text).toContain("HTTP 500");
    expect(text).toContain("manual rollback");
    expect(calls.every((call) => call.options.method !== "POST")).toBe(true);
  });
});
