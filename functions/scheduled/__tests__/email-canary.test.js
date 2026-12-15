import { afterEach, describe, expect, it, vi } from "vitest";
import { emailCanary } from "../email-canary.js";

const configuredEnv = {
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "test-key",
  EMAIL_FROM: "noreply@example.test",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("emailCanary()", () => {
  it("sends one Resend canary email to the test address", async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetch);

    const result = await emailCanary({ scheduledTime: "2026-12-15T07:17:00.000Z" }, configuredEnv);

    expect(result).toEqual({ failures: [] });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith("https://api.resend.com/emails", expect.objectContaining({ method: "POST" }));
    const [, options] = fetch.mock.calls[0];
    const body = JSON.parse(options.body);
    expect(body.to).toEqual(["delivered@resend.dev"]);
    expect(options.headers).not.toHaveProperty("Idempotency-Key");
  });

  it("reports a provider rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(new Response("{}", { status: 403 }))),
    );

    const result = await emailCanary({}, configuredEnv);

    expect(result.failures[0]).toMatch(/^email-canary:/);
  });

  it("reports a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("network down"))),
    );

    const result = await emailCanary({}, configuredEnv);

    expect(result.failures[0]).toMatch(/^email-canary:/);
  });

  it("fails without calling a non-Resend provider", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const result = await emailCanary({}, { ...configuredEnv, EMAIL_PROVIDER: "postmark" });

    expect(result).toEqual({ failures: ["email-canary: provider is not resend"] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails without calling Resend when email is unconfigured", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    const result = await emailCanary({}, { ...configuredEnv, RESEND_API_KEY: undefined });

    expect(result).toEqual({ failures: ["email-canary: email not configured"] });
    expect(fetch).not.toHaveBeenCalled();
  });
});
