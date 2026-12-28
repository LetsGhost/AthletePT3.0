import type { Request } from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { api, createAndLogin, login } from "../../test/helpers";
import {
  enforceRateLimitsInTests,
  loginAccountKey,
  refreshKey,
  resetRateLimitStores,
} from "./rate-limit";

/** Verbleibende Requests laut `RateLimit`-Header (draft-8: `"1000-in-15min"; r=999; t=900`). */
function remaining(res: { headers: Record<string, string> }) {
  const match = /;\s*r=(\d+)/.exec(res.headers.ratelimit ?? "");
  if (!match) throw new Error(`Kein RateLimit-Header: ${res.headers.ratelimit}`);
  return Number(match[1]);
}

describe("apiLimiter", () => {
  beforeEach(() => {
    enforceRateLimitsInTests(true);
    resetRateLimitStores();
  });
  afterEach(() => enforceRateLimitsInTests(false));

  it("zählt angemeldete Nutzer derselben IP getrennt und getrennt vom anonymen Traffic", async () => {
    const alice = await createAndLogin();
    const bob = await createAndLogin();
    const me = (bearer?: string) => {
      const req = api().get("/api/v1/auth/me");
      return bearer ? req.set("Authorization", bearer) : req;
    };

    const anonymousBefore = remaining(await me());
    for (let i = 0; i < 5; i += 1) await me(alice.bearer);
    const aliceAfter = remaining(await me(alice.bearer));
    const bobAfter = remaining(await me(bob.bearer));
    const anonymousAfter = remaining(await me());

    expect(bobAfter - aliceAfter).toBe(5);
    expect(anonymousBefore - anonymousAfter).toBe(1);
  });

  it("zählt ungültige Tokens wie anonymen Traffic", async () => {
    const anonymousBefore = remaining(await api().get("/api/v1/auth/me"));
    await api().get("/api/v1/auth/me").set("Authorization", "Bearer kaputt");
    const anonymousAfter = remaining(await api().get("/api/v1/auth/me"));

    expect(anonymousBefore - anonymousAfter).toBe(2);
  });

  it("zählt den Refresh nicht im anonymen Bucket", async () => {
    const { cookie } = await createAndLogin();
    const before = remaining(await api().get("/api/v1/auth/me"));
    const refreshed = await api().post("/api/v1/auth/refresh").set("Cookie", cookie);
    expect(refreshed.status).toBe(200);
    const after = remaining(await api().get("/api/v1/auth/me"));
    // Nur die beiden /me-Aufrufe zählen, der Refresh dazwischen nicht.
    expect(before - after).toBe(1);
  });
});

describe("Login-Limiter", () => {
  beforeEach(() => {
    enforceRateLimitsInTests(true);
    resetRateLimitStores();
  });
  afterEach(() => enforceRateLimitsInTests(false));

  const failLogin = (bearer?: string) => {
    const req = api()
      .post("/api/v1/auth/login")
      .send({ email: "opfer@example.com", password: "falsch-aber-lang-genug" });
    return bearer ? req.set("Authorization", bearer) : req;
  };

  it("deckelt fehlgeschlagene Logins pro IP und lässt sich nicht per Bearer-Token umgehen", async () => {
    const alice = await createAndLogin();
    const bob = await createAndLogin();
    // 10 Fehlversuche über zwei verschiedene gültige Tokens – alle teilen denselben IP-Bucket.
    for (let i = 0; i < 5; i += 1) expect((await failLogin(alice.bearer)).status).not.toBe(429);
    for (let i = 0; i < 5; i += 1) expect((await failLogin(bob.bearer)).status).not.toBe(429);
    expect((await failLogin(alice.bearer)).status).toBe(429);
  });
});

describe("Passwort-Wechsel-Limiter", () => {
  beforeEach(() => {
    enforceRateLimitsInTests(true);
    resetRateLimitStores();
  });
  afterEach(() => enforceRateLimitsInTests(false));

  it("deckelt auch erfolgreiche Passwortwechsel pro Konto", async () => {
    let current = "correct-horse-battery";
    const { user } = await createAndLogin({ password: current });
    for (let i = 0; i < 10; i += 1) {
      const next = `neues-passwort-${i}`;
      const { bearer } = await login(user.email, current);
      const res = await api()
        .post("/api/v1/auth/change-password")
        .set("Authorization", bearer)
        .send({ currentPassword: current, newPassword: next });
      expect(res.status).toBe(204);
      current = next;
    }
    const { bearer } = await login(user.email, current);
    const blocked = await api()
      .post("/api/v1/auth/change-password")
      .set("Authorization", bearer)
      .send({ currentPassword: current, newPassword: "noch-ein-passwort" });
    expect(blocked.status).toBe(429);
  });
});

describe("refreshLimiter", () => {
  beforeEach(() => {
    enforceRateLimitsInTests(true);
    resetRateLimitStores();
  });
  afterEach(() => enforceRateLimitsInTests(false));

  it("hat einen eigenen Bucket pro Refresh-Cookie", async () => {
    const bad = "atp_refresh=ungueltiger-wert";
    for (let i = 0; i < 60; i += 1) {
      expect((await api().post("/api/v1/auth/refresh").set("Cookie", bad)).status).toBe(401);
    }
    expect((await api().post("/api/v1/auth/refresh").set("Cookie", bad)).status).toBe(429);
  });
});

describe("Schlüsselfunktionen", () => {
  const reqWith = (over: Partial<Request>) =>
    ({ ip: "203.0.113.1", body: {}, cookies: {}, ...over }) as unknown as Request;

  it("loginAccountKey normalisiert die E-Mail und fällt ohne auf die IP zurück", () => {
    const a = loginAccountKey(reqWith({ body: { email: " Opfer@Example.COM " } }));
    const b = loginAccountKey(reqWith({ body: { email: "opfer@example.com" } }));
    const c = loginAccountKey(reqWith({ body: { email: "andere@example.com" } }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a.startsWith("login:")).toBe(true);
    expect(loginAccountKey(reqWith({ body: {} }))).toBe("ip:203.0.113.1");
  });

  it("refreshKey hasht das Cookie und fällt ohne auf die IP zurück", () => {
    const withCookie = refreshKey(reqWith({ cookies: { atp_refresh: "geheim" } }));
    expect(withCookie.startsWith("refresh:")).toBe(true);
    expect(withCookie).not.toContain("geheim");
    expect(refreshKey(reqWith({ cookies: {} }))).toBe("ip:203.0.113.1");
  });
});
