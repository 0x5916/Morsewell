/**
 * Shared runtime plumbing for the disposable acceptance checks.
 *
 * Every check reads the same generated runtime directory (`stack.env` plus
 * `accounts.json`), builds the same loopback API base and talks to the API
 * with the same retry rules. Keeping that in one module avoids four slightly
 * different copies that drift when the stack contract changes.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

export function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.trim().startsWith("#")) continue;
    const index = line.indexOf("=");
    if (index > 0) values[line.slice(0, index)] = line.slice(index + 1);
  }
  return values;
}

export function requireRuntimeArg() {
  const args = process.argv.slice(2);
  const index = args.indexOf("--runtime");
  if (index < 0 || !args[index + 1]) {
    console.error("error: --runtime PATH is required");
    process.exit(2);
  }
  return path.resolve(args[index + 1]);
}

export async function readEnv(runtime) {
  return parseEnv(await readFile(path.join(runtime, "stack.env"), "utf8"));
}

export async function readAccounts(runtime) {
  return JSON.parse(
    await readFile(path.join(runtime, "accounts.json"), "utf8"),
  ).accounts;
}

export async function readRuntime(runtime) {
  return { env: await readEnv(runtime), accounts: await readAccounts(runtime) };
}

export function apiBase(env) {
  return `http://127.0.0.1:${env.TEST_API_PORT}/v1`;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Retry only rate-limit responses; every other status must match `expected`.
export function requestFor(api, attempts = 4) {
  return async function request(method, route, body, token, expected = 200) {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const response = await fetch(`${api}${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await response.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = text;
        }
      }
      if (response.status === 429 && attempt < attempts - 1) {
        const retry = Number(response.headers.get("retry-after") ?? "2");
        await sleep(Math.min(30, Math.max(1, retry)) * 1000);
        continue;
      }
      if (response.status !== expected) {
        throw new Error(
          `${method} ${route.split("?")[0]} expected ${expected}, got ${response.status}: ${text}`,
        );
      }
      return payload;
    }
    throw new Error(`${method} ${route.split("?")[0]} remained rate-limited`);
  };
}

export async function login(request, account) {
  return request("POST", "/auth/login", {
    identifier: account.username,
    password: account.password,
  });
}
