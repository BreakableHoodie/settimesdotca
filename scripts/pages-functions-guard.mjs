import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const API_ROOT = "https://api.cloudflare.com/client/v4/accounts";
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_PAGES = 10;

function requiredEnv(env) {
  const names = [
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "PAGES_PROJECT",
    "DEPLOY_ENV",
    "COMMIT_SHA",
    "DEPLOYMENT_SHORT_ID",
  ];
  const missing = names.filter((name) => typeof env[name] !== "string" || env[name].length === 0);
  return missing;
}

function deploymentLabel(deployment) {
  return deployment.short_id || deployment.id || "unknown deployment";
}

function deploymentTime(deployment) {
  const time = Date.parse(deployment.created_on);
  if (!Number.isFinite(time)) {
    throw new Error("deployment has an invalid creation time");
  }
  return time;
}

async function requestJson(fetchImpl, url, token, options = {}) {
  const response = await fetchImpl(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Cloudflare API returned HTTP ${response.status}`);
  }
  let body;
  try {
    body = await response.json();
  } catch {
    throw new Error("Cloudflare API returned invalid JSON");
  }
  if (!body || body.success !== true) {
    throw new Error("Cloudflare API reported failure");
  }
  return body;
}

// Our own messages and fetch's; neither ever includes the request headers, so
// the token cannot appear here.
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function manualRollbackLines() {
  return ["::error::production is serving without Functions and needs a manual rollback"];
}

export async function guard({
  env,
  fetch: fetchImpl = globalThis.fetch,
  listAttempts = 3,
  retryDelayMs = 5_000,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
}) {
  const missing = requiredEnv(env);
  if (missing.length > 0) {
    return { code: 1, lines: [`::error::missing required environment: ${missing.join(", ")}`] };
  }
  if (typeof fetchImpl !== "function") {
    return { code: 1, lines: ["::error::unable to verify Pages deployment: fetch is unavailable"] };
  }

  const isProduction = env.DEPLOY_ENV === "production";
  const environment = isProduction ? "production" : "preview";
  const projectPath = `${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/pages/projects/${encodeURIComponent(env.PAGES_PROJECT)}`;
  const deploymentsUrl = `${API_ROOT}/${projectPath}/deployments?env=${environment}`;

  let deployments;
  try {
    // A deployment can take a moment to be listed after wrangler returns.
    for (let attempt = 1; attempt <= listAttempts; attempt += 1) {
      const body = await requestJson(fetchImpl, deploymentsUrl, env.CLOUDFLARE_API_TOKEN);
      if (!Array.isArray(body.result)) {
        throw new Error("Cloudflare API returned an invalid deployment list");
      }
      deployments = body.result;
      if (deployments.some((d) => d?.short_id === env.DEPLOYMENT_SHORT_ID)) break;
      if (attempt < listAttempts) await sleep(retryDelayMs);
    }
  } catch (error) {
    return {
      code: 1,
      lines: [`::error::unable to verify Pages deployment (${errorText(error)}); production status is unknown`],
    };
  }

  try {
    // Judge THIS deployment, by its own id: a commit is not unique, and a
    // rerun of the same commit leaves an older deployment with the same hash.
    const current = deployments.find((deployment) => deployment?.short_id === env.DEPLOYMENT_SHORT_ID);
    if (!current) {
      return {
        code: 1,
        lines: [`::error::deployment ${env.DEPLOYMENT_SHORT_ID} is not listed; production status is unknown`],
      };
    }
    if (current.deployment_trigger?.metadata?.commit_hash !== env.COMMIT_SHA) {
      return {
        code: 1,
        lines: [
          `::error::deployment ${env.DEPLOYMENT_SHORT_ID} is not commit ${env.COMMIT_SHA}; production status is unknown`,
        ],
      };
    }
    if (typeof current.id !== "string" || current.id.length === 0) {
      throw new Error("matching deployment has no id");
    }
    if (current.uses_functions === true) {
      return { code: 0, lines: [`ok: ${deploymentLabel(current)} has Functions`] };
    }
    // The API declares the field optional and nullable: only an explicit
    // false proves Functions are missing. Anything else is unknown, never a
    // reason to roll back a release that may be healthy.
    if (current.uses_functions !== false) {
      return {
        code: 1,
        lines: [
          `::error::${deploymentLabel(current)} does not report uses_functions; production status is unknown, not rolled back`,
        ],
      };
    }

    const currentTime = deploymentTime(current);
    const pickTarget = (list) =>
      list
        .filter((deployment) => {
          return (
            typeof deployment?.id === "string" &&
            deploymentTime(deployment) < currentTime &&
            deployment.uses_functions === true &&
            deployment.latest_stage?.status === "success"
          );
        })
        .sort((a, b) => deploymentTime(b) - deploymentTime(a))[0];
    let rollbackTarget = pickTarget(deployments);
    // The list is paginated: a run of broken deployments can push the last
    // healthy one off the first page. Look further back before declaring that
    // no automatic recovery exists.
    for (let page = 2; !rollbackTarget && isProduction && page <= MAX_PAGES; page += 1) {
      let body;
      try {
        body = await requestJson(fetchImpl, `${deploymentsUrl}&page=${page}`, env.CLOUDFLARE_API_TOKEN);
      } catch (error) {
        // The diagnosis stands; only the search for a target failed.
        return {
          code: 1,
          lines: [
            `::error::${deploymentLabel(current)} has no Functions; could not read older deployments (${errorText(error)})`,
            "::error::check which deployment production serves before rolling back by hand",
            ...manualRollbackLines(),
          ],
        };
      }
      if (!Array.isArray(body.result) || body.result.length === 0) break;
      rollbackTarget = pickTarget(body.result);
    }

    if (!isProduction) {
      return { code: 1, lines: [`::error::${deploymentLabel(current)} has no Functions`] };
    }
    // Roll back only while the broken deployment is what production serves. A
    // newer deployment (a later push that raced this job) must never be
    // replaced by an older one.
    const newest = deployments.reduce((a, b) => (deploymentTime(b) > deploymentTime(a) ? b : a));
    if (newest !== current) {
      return {
        code: 1,
        lines: [
          `::error::${deploymentLabel(current)} has no Functions, but ${deploymentLabel(newest)} is newer; not rolling back`,
        ],
      };
    }
    if (!rollbackTarget) {
      return { code: 1, lines: [`::error::${deploymentLabel(current)} has no Functions`, ...manualRollbackLines()] };
    }

    const rollbackUrl = `${API_ROOT}/${projectPath}/deployments/${encodeURIComponent(rollbackTarget.id)}/rollback`;
    try {
      await requestJson(fetchImpl, rollbackUrl, env.CLOUDFLARE_API_TOKEN, { method: "POST" });
    } catch (error) {
      return {
        code: 1,
        lines: [
          `::error::${deploymentLabel(current)} has no Functions; rollback failed (${errorText(error)})`,
          ...manualRollbackLines(),
        ],
      };
    }
    return {
      code: 1,
      lines: [
        `::error::${deploymentLabel(current)} has no Functions`,
        `::error::rolled production back to ${deploymentLabel(rollbackTarget)}`,
      ],
    };
  } catch (error) {
    return {
      code: 1,
      lines: [`::error::unable to verify Pages deployment (${errorText(error)}); production status is unknown`],
    };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = await guard({ env: process.env });
  for (const line of result.lines) {
    console.log(line);
  }
  process.exitCode = result.code;
}
