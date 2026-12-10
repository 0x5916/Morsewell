#!/usr/bin/env node
/**
 * Real API acceptance checks against the isolated stack. This writes a small
 * amount of synthetic training/forum data; reset the stack afterwards when a
 * pristine database is required.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";

import {
  apiBase,
  login,
  readRuntime,
  requestFor,
  requireRuntimeArg,
} from "./stack-runtime.mjs";

const runtime = requireRuntimeArg();
const { env, accounts } = await readRuntime(runtime);
const request = requestFor(apiBase(env));
const checks = [];

function check(name) {
  checks.push(name);
  console.log(`PASS ${name}`);
}

const health = await request("GET", "/health");
assert.equal(health.status, "healthy");
check("public health endpoint");

await request("GET", "/training/changes", undefined, undefined, 401);
check("training history requires authentication");

const a = await login(request, accounts.A);
const b = await login(request, accounts.B);
assert.equal(
  (await request("GET", "/user/me", undefined, a.access_token)).username,
  accounts.A.username,
);
assert.equal(
  (await request("GET", "/user/me", undefined, b.access_token)).username,
  accounts.B.username,
);
check("both test accounts authenticate with isolated identities");

await request(
  "POST",
  "/settings/cw",
  { char_wpm: 18, eff_wpm: 11, freq: 550, start_delay: 0.5 },
  b.access_token,
);
const bSettings = await request(
  "GET",
  "/settings/all",
  undefined,
  b.access_token,
);
assert.deepEqual(
  {
    char_wpm: bSettings.cw_settings.char_wpm,
    eff_wpm: bSettings.cw_settings.eff_wpm,
    freq: bSettings.cw_settings.freq,
    start_delay: bSettings.cw_settings.start_delay,
  },
  { char_wpm: 18, eff_wpm: 11, freq: 550, start_delay: 0.5 },
);
check("account settings round-trip");

const now = new Date();
const startedAt = new Date(now.getTime() - 120_000).toISOString();
const endedAt = now.toISOString();
const practice = {
  schema_version: 1,
  client_id: crypto.randomUUID(),
  sessions: [
    {
      session_id: crypto.randomUUID(),
      curriculum_version: "koch-39-v1",
      lesson: 2,
      mode: "practice",
      status: "completed",
      started_at: startedAt,
      ended_at: endedAt,
      char_wpm: 18,
      eff_wpm: 11,
      freq_hz: 550,
      prompt_count: 1,
      attempt_count: 1,
      event_ids: [],
      accuracy: 0.93,
      scoring_version: "practice-copy-v1",
    },
  ],
};
await request("POST", "/training/sessions/batch", practice, a.access_token);
check("authenticated training upload");

const historyA = await request(
  "GET",
  "/training/sessions?mode=practice&status=all&limit=100",
  undefined,
  a.access_token,
);
const savedA = historyA.sessions.find(
  (item) => item.session_id === practice.sessions[0].session_id,
);
assert.equal(savedA.accuracy, 0.93);
check("uploaded practice appears in account A history");

// The same native session ID is independently addressable by account B.
const practiceB = structuredClone(practice);
practiceB.sessions[0].accuracy = 0.42;
await request("POST", "/training/sessions/batch", practiceB, b.access_token);
const historyB = await request(
  "GET",
  "/training/sessions?mode=practice&status=all&limit=100",
  undefined,
  b.access_token,
);
const savedB = historyB.sessions.find(
  (item) => item.session_id === practice.sessions[0].session_id,
);
assert.equal(savedB.accuracy, 0.42);
assert.ok(
  historyB.sessions.every(
    (item) => item.session_id !== "sample-guided-not-present",
  ),
  "history response shape",
);
check("account B can store the same ID without reading A content");

const changesA = await request(
  "GET",
  "/training/changes?limit=100",
  undefined,
  a.access_token,
);
assert.ok(
  changesA.changes.some(
    (change) =>
      change.kind === "session" &&
      change.record.session_id === practice.sessions[0].session_id,
  ),
);
await request(
  "GET",
  `/training/changes?cursor=${encodeURIComponent(changesA.next_cursor)}&limit=1`,
  undefined,
  b.access_token,
  400,
);
check("change feed is scoped to the authenticated account");

const logout = await login(request, accounts.B);
await request("POST", "/auth/logout", { refresh_token: logout.refresh_token });
await request(
  "POST",
  "/auth/refresh",
  { refresh_token: logout.refresh_token },
  undefined,
  401,
);
check("logout revokes its refresh token");

const forum = await request("GET", "/forum/threads?limit=100");
assert.ok(Array.isArray(forum.data));
const title = `API acceptance ${crypto.randomBytes(4).toString("hex")}`;
const thread = await request(
  "POST",
  "/forum/threads",
  {
    category: "help",
    title,
    body: "Disposable full-stack API acceptance thread.",
  },
  a.access_token,
  201,
);
const threadId = thread.data.id;
const reply = await request(
  "POST",
  `/forum/threads/${threadId}/replies`,
  { body: "Account B reply through the real API." },
  b.access_token,
  201,
);
assert.ok(reply.data.id);
const replies = await request(
  "GET",
  `/forum/threads/${threadId}/replies?limit=100`,
);
assert.ok(replies.data.some((item) => item.id === reply.data.id));
check("forum thread and reply create/browse");

const suffix = crypto.randomBytes(3).toString("hex");
const unverified = {
  username: `final-c-${suffix}`,
  email: `final-c-${suffix}@example.invalid`,
  password: crypto.randomBytes(18).toString("base64url"),
};
const registered = await request("POST", "/auth/register", unverified);
assert.ok(registered.access_token);
const registeredMe = await request(
  "GET",
  "/user/me",
  undefined,
  registered.access_token,
);
assert.equal(registeredMe.email_verified, false);
await request(
  "POST",
  "/forum/threads",
  { category: "general", title: "Unverified must not post", body: "blocked" },
  registered.access_token,
  403,
);
check("registration and the unverified-forum gate");

await request(
  "DELETE",
  `/forum/threads/${threadId}`,
  undefined,
  a.access_token,
);
await request("GET", `/forum/threads/${threadId}`, undefined, undefined, 404);
check("forum author deletion");

console.log(JSON.stringify({ passed: checks.length, checks }, null, 2));
