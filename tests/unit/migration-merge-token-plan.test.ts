import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "omniroute-merge-token-plan-"));
process.env.DATA_DIR = DATA_DIR;
process.env.API_KEY_SECRET ||= "merge-token-plan-test-secret";

const core = await import("../../src/lib/db/core.ts");
const apiKeysDb = await import("../../src/lib/db/apiKeys.ts");
const tokenLimits = await import("../../src/lib/db/tokenLimits.ts");
const { getPricingForModel } = await import("../../src/lib/db/settings/pricing.ts");
const { DefaultExecutor } = await import("../../open-sse/executors/default.ts");
const { resolveAlibabaProviderMediaBaseUrl } =
  await import("../../src/shared/constants/alibabaProviderRegions.ts");

const OLD = "bailian-coding-plan";
const NEW = "qwen-cloud-token-plan";
const SQL = fs.readFileSync(
  new URL(
    "../../src/lib/db/migrations/20270102072000_merge_alibaba_token_plan.sql",
    import.meta.url
  ),
  "utf8"
);

type Row = Record<string, string | number | null>;
type Db = ReturnType<typeof core.getDbInstance>;

test.after(() => {
  core.resetDbInstance();
  fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** A database as it was before the migration, with only the rows of the calling test. */
function freshDb(): Db {
  core.resetDbInstance();
  fs.rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  return core.getDbInstance();
}

const all = (db: Db, sql: string) => db.prepare(sql).all() as Row[];
const one = (db: Db, sql: string) => db.prepare(sql).get() as Row;

function addConnection(db: Db, id: string, provider: string, data: object = {}, model?: string) {
  db.prepare(
    "INSERT INTO provider_connections (id, provider, auth_type, name, is_active, api_key, " +
      "default_model, provider_specific_data, created_at, updated_at) " +
      "VALUES (?, ?, 'apikey', ?, 1, ?, ?, ?, datetime('now'), datetime('now'))"
  ).run(id, provider, id, `${id}-secret`, model ?? null, JSON.stringify(data));
}

function setKeyValue(db: Db, namespace: string, key: string, value: unknown) {
  db.prepare("INSERT OR REPLACE INTO key_value (namespace, key, value) VALUES (?, ?, ?)").run(
    namespace,
    key,
    JSON.stringify(value)
  );
}

function keyValue(db: Db, namespace: string, key: string): unknown {
  const row = db
    .prepare("SELECT value FROM key_value WHERE namespace = ? AND key = ?")
    .get(namespace, key) as { value: string } | undefined;
  return row ? JSON.parse(row.value) : undefined;
}

test("connections move with their key, and a second run changes nothing", () => {
  const db = freshDb();
  addConnection(
    db,
    "alibaba",
    OLD,
    { region: "global-sg", qwenCloudCookie: "c" },
    "bcp/qwen3.8-max"
  );
  addConnection(db, "other", "qwen-cloud", {}, "qwc/qwen3.8-max");
  db.exec(SQL);

  const moved = one(db, "SELECT * FROM provider_connections WHERE id = 'alibaba'");
  assert.equal(moved.provider, NEW);
  assert.equal(moved.is_active, 1);
  assert.equal(moved.api_key, "alibaba-secret");
  assert.equal(moved.default_model, "qct/qwen3.8-max");
  // No protocol is written: the merged provider follows the client.
  assert.deepEqual(JSON.parse(String(moved.provider_specific_data)), {
    region: "global-sg",
    qwenCloudCookie: "c",
  });
  const other = one(db, "SELECT * FROM provider_connections WHERE id = 'other'");
  assert.deepEqual([other.provider, other.default_model], ["qwen-cloud", "qwc/qwen3.8-max"]);

  const before = JSON.stringify(all(db, "SELECT * FROM provider_connections ORDER BY id"));
  db.exec(SQL);
  assert.equal(JSON.stringify(all(db, "SELECT * FROM provider_connections ORDER BY id")), before);
});

test("an address of its own keeps the Anthropic protocol, and a saved preset does not count", () => {
  const db = freshDb();
  const preset = "https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic/v1";
  addConnection(db, "own", OLD, { baseUrl: "https://gateway.example/anthropic" });
  addConnection(db, "preset", OLD, { baseUrl: `${preset}/` });
  addConnection(db, "preset-path", OLD, { baseUrl: `${preset}/messages` });
  addConnection(db, "none", OLD, { region: "china-beijing" });
  addConnection(db, "chosen", OLD, { baseUrl: "https://gateway.example", targetFormat: "openai" });
  addConnection(db, "qwen-own", NEW, { baseUrl: "https://gateway.example/v1" });
  db.exec(SQL);

  const formats = Object.fromEntries(
    all(db, "SELECT id, provider_specific_data AS data FROM provider_connections").map((row) => [
      row.id,
      JSON.parse(String(row.data)).targetFormat ?? null,
    ])
  );
  assert.deepEqual(formats, {
    own: "claude",
    preset: null,
    "preset-path": null,
    none: null,
    chosen: "openai",
    "qwen-own": null,
  });
});

test("an address of its own is called exactly as before", () => {
  const db = freshDb();
  // [saved address, URL that bailian-coding-plan called]
  const addresses = {
    bare: ["https://gateway.example/anthropic", "https://gateway.example/anthropic/messages"],
    slash: [" https://gateway.example/anthropic/ ", "https://gateway.example/anthropic/messages"],
    version: ["https://gateway.example/v1", "https://gateway.example/v1/messages"],
    query: ["https://gateway.example/messages?beta=true", "https://gateway.example/messages"],
    full: ["https://gateway.example/x/messages", "https://gateway.example/x/messages"],
  };
  for (const [id, [baseUrl]] of Object.entries(addresses)) addConnection(db, id, OLD, { baseUrl });
  db.exec(SQL);

  for (const [id, [, called]] of Object.entries(addresses)) {
    const row = one(
      db,
      `SELECT provider_specific_data AS data FROM provider_connections WHERE id = '${id}'`
    );
    const providerSpecificData = JSON.parse(String(row.data));
    const url = new DefaultExecutor(NEW).buildUrl("qwen3.8-max", true, 0, {
      apiKey: "k",
      providerSpecificData,
    });
    assert.equal(url, called, id);
    // Images and videos go next to it.
    const media = resolveAlibabaProviderMediaBaseUrl(NEW, providerSpecificData);
    assert.equal(media, called.replace(/\/messages$/, ""), id);
  }
});

test("a proxy of the old provider stays on its connections and reaches no other", () => {
  const db = freshDb();
  for (const id of ["p1", "p2"]) {
    db.prepare(
      "INSERT INTO proxy_registry (id, name, type, host, port) VALUES (?, ?, 'http', 'proxy.example', 8080)"
    ).run(id, id);
  }
  addConnection(db, "alibaba", OLD);
  addConnection(db, "alibaba-own-proxy", OLD);
  addConnection(db, "qwen", NEW);
  const assign = db.prepare(
    "INSERT INTO proxy_assignments (proxy_id, scope, scope_id) VALUES (?, ?, ?)"
  );
  assign.run("p1", "provider", OLD);
  assign.run("p2", "account", "alibaba-own-proxy");
  setKeyValue(db, "proxyConfig", "providers", { [OLD]: { host: "legacy.example" }, openai: null });
  db.exec(SQL);

  assert.deepEqual(
    all(db, "SELECT proxy_id, scope, scope_id FROM proxy_assignments ORDER BY scope_id").map(
      (row) => `${row.scope}:${row.scope_id}:${row.proxy_id}`
    ),
    ["account:alibaba:p1", "account:alibaba-own-proxy:p2"]
  );
  assert.deepEqual(keyValue(db, "proxyConfig", "providers"), {
    openai: null,
    [NEW]: { host: "legacy.example" },
  });
});

test("combos, custom models and synced models follow the connections", () => {
  const db = freshDb();
  const combo = {
    name: "c",
    models: [
      { model: "bcp/qwen3.8-max", provider: OLD, providerId: OLD },
      { model: `${OLD}/glm-5.2` },
      { model: "qwc/qwen3.8-max", provider: "qwen-cloud" },
    ],
  };
  db.prepare(
    "INSERT INTO combos (id, name, data, created_at, updated_at) VALUES ('c', 'c', ?, 'x', 'x')"
  ).run(JSON.stringify(combo));
  setKeyValue(db, "customModels", NEW, [{ id: "a", name: "kept" }]);
  setKeyValue(db, "customModels", OLD, [{ id: "a", name: "dropped" }, { id: "b" }]);
  setKeyValue(db, "syncedAvailableModels", `${OLD}:conn`, [{ id: "qwen4-max" }]);
  setKeyValue(db, "modelAliases", "fast", "bcp/qwen3.8-flash");
  db.exec(SQL);

  const data = one(db, "SELECT data FROM combos WHERE id = 'c'").data;
  assert.deepEqual(JSON.parse(String(data)).models, [
    { model: "qct/qwen3.8-max", provider: NEW, providerId: NEW },
    { model: `${NEW}/glm-5.2` },
    { model: "qwc/qwen3.8-max", provider: "qwen-cloud" },
  ]);
  assert.deepEqual(keyValue(db, "customModels", NEW), [{ id: "a", name: "kept" }, { id: "b" }]);
  assert.equal(keyValue(db, "customModels", OLD), undefined);
  assert.deepEqual(keyValue(db, "syncedAvailableModels", `${NEW}:conn`), [{ id: "qwen4-max" }]);
  assert.equal(keyValue(db, "modelAliases", "fast"), "qct/qwen3.8-flash");
});

test("prices, aliases and model settings of both providers are merged entry by entry", async () => {
  const db = freshDb();
  setKeyValue(db, "providerAliases", NEW, { slow: "glm-5.4", both: "kept" });
  setKeyValue(db, "providerAliases", OLD, { fast: "qwen3.8-flash", both: "dropped" });
  setKeyValue(db, "modelCompatOverrides", NEW, [{ id: "a", isHidden: false }]);
  setKeyValue(db, "modelCompatOverrides", OLD, [{ id: "a", isHidden: true }, { id: "b" }]);
  setKeyValue(db, "pricing", NEW, { a: { input: 1 } });
  setKeyValue(db, "pricing", OLD, { a: { input: 9, output: 9 }, b: { input: 2, output: 3 } });
  // The pricing page saves under the alias.
  setKeyValue(db, "pricing", "bcp", { c: { input: 4 } });
  db.exec(SQL);

  assert.deepEqual(keyValue(db, "providerAliases", NEW), {
    slow: "glm-5.4",
    both: "kept",
    fast: "qwen3.8-flash",
  });
  assert.deepEqual(keyValue(db, "modelCompatOverrides", NEW), [
    { id: "a", isHidden: false },
    { id: "b" },
  ]);
  assert.deepEqual(keyValue(db, "pricing", NEW), {
    a: { input: 1 },
    b: { input: 2, output: 3 },
  });
  assert.deepEqual(keyValue(db, "pricing", "qct"), { c: { input: 4 } });
  const left = all(db, `SELECT key FROM key_value WHERE key IN ('${OLD}', 'bcp')`);
  assert.deepEqual(left, []);

  db.prepare("DELETE FROM key_value WHERE namespace = 'pricing'").run();
  setKeyValue(db, "pricing", "qct", { d: { input: 5 } });
  setKeyValue(db, "pricing", "bcp", { c: { input: 4 }, d: { input: 6 } });
  db.exec(SQL);
  assert.deepEqual(keyValue(db, "pricing", "qct"), { d: { input: 5 }, c: { input: 4 } });
  assert.equal((await getPricingForModel(NEW, "c"))?.input, 4);
});

test("past usage keeps the provider id that it was written with", () => {
  const db = freshDb();
  db.prepare("INSERT INTO usage_history (provider, model, timestamp) VALUES (?, 'm', 'x')").run(
    OLD
  );
  db.exec(SQL);
  assert.equal(one(db, "SELECT provider FROM usage_history").provider, OLD);
});

/** A database in which the keys have these limits: [id, key, scope, value, metric, tokens, enabled]. */
function withLimits(rows: Array<[string, string, string, string, string, number, number]>): Db {
  const db = freshDb();
  for (const key of new Set(rows.map(([, key]) => key))) {
    db.prepare("INSERT INTO api_keys (id, name, key, created_at) VALUES (?, ?, ?, 'x')").run(
      key,
      key,
      `sk-${key}`
    );
  }
  const limit = db.prepare(
    "INSERT INTO api_key_token_limits (id, api_key_id, scope_type, scope_value, metric, " +
      "token_limit, enabled, reset_interval) VALUES (?, ?, ?, ?, ?, ?, ?, 'daily')"
  );
  for (const row of rows) limit.run(...row);
  return db;
}

/** The limits that a request of `key` has to respect, as `id:tokens`. */
const applied = (key: string, model = "qwen3.8-max") =>
  tokenLimits
    .getTokenLimitsForRequest(key, NEW, model)
    .map((limit) => `${limit.id}:${limit.tokenLimit}`)
    .sort();

test("every enabled token limit of both providers limits the merged provider", () => {
  const db = withLimits([
    ["new", "both", "provider", NEW, "total", 1000, 1],
    ["old", "both", "provider", OLD, "total", 400, 1],
    ["only", "only-old", "provider", OLD, "total", 700, 1],
    // A limit that is off must not take the place of one that is on.
    ["off", "disabled", "provider", NEW, "total", 1000, 0],
    ["on", "disabled", "provider", OLD, "total", 300, 1],
    // Input tokens say nothing about the total, and 0 is not a valid total.
    ["total", "metrics", "provider", NEW, "total", 1_000_000, 1],
    ["input", "metrics", "provider", OLD, "input", 0, 1],
  ]);
  db.prepare(
    "INSERT INTO api_key_token_counters (limit_id, window_start, tokens_used) VALUES ('only', '1', 50)"
  ).run();
  db.exec(SQL);

  assert.deepEqual(applied("both"), ["new:1000", "old:400"]);
  assert.deepEqual(applied("only-old"), ["only:700"]);
  assert.deepEqual(applied("disabled"), ["on:300"]);
  assert.deepEqual(applied("metrics"), ["input:0", "total:1000000"]);
  assert.equal(
    one(db, "SELECT scope_value FROM api_key_token_limits WHERE id = 'only'").scope_value,
    NEW
  );
  assert.equal(
    one(db, "SELECT tokens_used FROM api_key_token_counters WHERE limit_id = 'only'").tokens_used,
    50
  );
});

test("a token limit of one model still applies under its old prefixes", () => {
  const db = withLimits([
    ["id", "k", "model", `${OLD}/qwen3.8-max`, "total", 100, 1],
    ["alias", "k", "model", "bcp/glm-5.2", "total", 200, 1],
    ["taken", "k", "model", "bcp/deepseek-v4-pro", "total", 300, 1],
    ["taker", "k", "model", `${NEW}/deepseek-v4-pro`, "total", 400, 0],
    ["other", "k", "model", "qwc/qwen3.8-max", "total", 500, 1],
  ]);
  db.exec(SQL);

  assert.deepEqual(applied("k"), ["id:100"]);
  assert.deepEqual(applied("k", "glm-5.2"), ["alias:200"]);
  assert.deepEqual(applied("k", "deepseek-v4-pro"), ["taken:300"]);
  const values = all(db, "SELECT id, scope_value FROM api_key_token_limits ORDER BY id");
  assert.deepEqual(
    values.map((row) => `${row.id}:${row.scope_value}`),
    [
      `alias:${NEW}/glm-5.2`,
      `id:${NEW}/qwen3.8-max`,
      "other:qwc/qwen3.8-max",
      "taken:bcp/deepseek-v4-pro",
      `taker:${NEW}/deepseek-v4-pro`,
    ]
  );
});

test("usage from before the merge still counts in the window of an input limit", () => {
  const db = withLimits([
    ["provider", "k", "provider", OLD, "input", 1000, 1],
    ["model", "k", "model", "bcp/qwen3.8-max", "input", 1000, 1],
  ]);
  const usage = db.prepare(
    "INSERT INTO usage_history (provider, model, api_key_id, tokens_input, timestamp) VALUES (?, ?, 'k', ?, ?)"
  );
  const now = new Date().toISOString();
  usage.run(OLD, "qwen3.8-max", 600, now);
  usage.run(NEW, "qwen3.8-max", 30, now);
  usage.run(NEW, "glm-5.4", 4, now);
  usage.run("qwen-cloud", "qwen3.8-max", 5000, now);
  db.exec(SQL);

  const used = Object.fromEntries(
    tokenLimits.listTokenLimits("k").map((limit) => [limit.id, tokenLimits.getWindowUsage(limit)])
  );
  assert.deepEqual(used, { provider: 634, model: 630 });
});

test("shared quota lists and key templates name the merged provider", () => {
  const db = withLimits([["x", "k", "global", "", "total", 1, 1]]);
  db.prepare(
    "INSERT INTO api_key_self_service_settings (api_key_id, shared_quota_providers, updated_at) VALUES ('k', ?, 'x')"
  ).run(JSON.stringify(["openai", OLD]));
  const policy = (pattern: string) =>
    JSON.stringify({ related: { reasoningRules: [{ name: "bcp/", modelPattern: pattern }] } });
  const template = db.prepare(
    "INSERT INTO key_templates (id, name, policy, created_at, updated_at) VALUES (?, ?, ?, 'x', 'x')"
  );
  template.run("a", "a", policy("bcp/qwen*"));
  template.run("b", "b", policy(`${OLD}/glm*`));
  db.exec(SQL);

  const shared = one(
    db,
    "SELECT shared_quota_providers AS list FROM api_key_self_service_settings"
  );
  assert.deepEqual(JSON.parse(String(shared.list)), ["openai", NEW]);
  assert.deepEqual(
    all(db, "SELECT policy FROM key_templates ORDER BY id").map((row) => row.policy),
    [policy(`${NEW}/qwen*`), policy(`${NEW}/glm*`)]
  );
});

test("the allowed and blocked models of an API key cover the merged provider", async () => {
  const db = freshDb();
  addConnection(db, "alibaba", OLD);
  const allowed = await apiKeysDb.createApiKey("allowed", "machine-1234567890");
  const blocked = await apiKeysDb.createApiKey("blocked", "machine-1234567890");
  await apiKeysDb.updateApiKeyPermissions(allowed.id, { allowedModels: ["bcp/*"] });
  await apiKeysDb.updateApiKeyPermissions(blocked.id, {
    blockedModels: [`${OLD}/qwen3.8-max`],
  });
  db.exec(SQL);

  const can = (key: string, model: string) => apiKeysDb.isModelAllowedForKey(key, model);
  for (const prefix of ["bcp", OLD, "qct", NEW]) {
    assert.equal(await can(allowed.key, `${prefix}/qwen3.8-max`), true, `allowed ${prefix}`);
    assert.equal(await can(blocked.key, `${prefix}/qwen3.8-max`), false, `blocked ${prefix}`);
    assert.equal(await can(blocked.key, `${prefix}/glm-5.2`), true, `not blocked ${prefix}`);
  }
  assert.equal(await can(allowed.key, "qwc/qwen3.8-max"), false);
});
