import assert from "node:assert/strict";
import test from "node:test";
import { onRequestPost as upload } from "../functions/api/upload.js";
import { onRequestGet as listShares } from "../functions/api/admin/shares.js";
import { onRequestDelete as deleteShare, onRequestPatch as resetPassword } from "../functions/api/admin/shares/[id].js";
import { onRequestGet as viewShare, onRequestPost as unlockShare } from "../functions/share/[id].js";

// Drives the Pages Functions route handlers end to end with an in-memory KV,
// so a broken import or handler fails on the pull request, not after deploy.
function memoryKv() {
  const store = new Map();
  return {
    async get(key) { return store.has(key) ? store.get(key).value : null; },
    async put(key, value, options = {}) { store.set(key, { value, metadata: options.metadata }); },
    async delete(key) { store.delete(key); },
    async list() {
      return { keys: [...store].map(([name, { metadata }]) => ({ name, metadata })), list_complete: true };
    }
  };
}

const base = "https://local.test";
const marker = "ROUTE-TEST-MARKER";

function passwordForm(password) {
  const form = new FormData();
  form.set("password", password);
  return form;
}

test("upload, unlock, reset and delete a share through the route handlers", async () => {
  const env = { HTML_SHARES: memoryKv(), ADMIN_TOKEN: "route-test-admin-token" };
  const auth = { authorization: `Bearer ${env.ADMIN_TOKEN}`, "content-type": "application/json" };
  const password = "correct-horse-battery";
  const uploadBody = JSON.stringify({ fileName: "a.html", html: `<h1>${marker}</h1>`, password });

  let res = await upload({ request: new Request(`${base}/api/upload`, { method: "POST", headers: { "content-type": "application/json" }, body: uploadBody }), env });
  assert.equal(res.status, 401);

  res = await upload({ request: new Request(`${base}/api/upload`, { method: "POST", headers: auth, body: uploadBody }), env });
  assert.equal(res.status, 201);
  const { id, url } = await res.json();
  const params = { id };

  res = await viewShare({ request: new Request(base + url), env, params });
  assert.equal(res.status, 200);
  assert.ok(!(await res.text()).includes(marker), "content must stay locked without a cookie");

  res = await unlockShare({ request: new Request(base + url, { method: "POST", body: passwordForm("wrong-password-123456") }), env, params });
  assert.equal(res.status, 401);
  assert.ok(!(await res.text()).includes(marker));

  res = await unlockShare({ request: new Request(base + url, { method: "POST", body: passwordForm(password) }), env, params });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") || "", /HttpOnly/i);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  assert.ok((await res.text()).includes(marker));

  res = await viewShare({ request: new Request(base + url, { headers: { cookie } }), env, params });
  assert.ok((await res.text()).includes(marker), "a valid cookie unlocks the share");

  res = await listShares({ request: new Request(`${base}/api/admin/shares`), env });
  assert.equal(res.status, 401);
  res = await listShares({ request: new Request(`${base}/api/admin/shares`, { headers: auth }), env });
  const listing = JSON.stringify(await res.json());
  assert.ok(listing.includes(id));
  assert.ok(!listing.includes("passwordHash"), "the admin list must not expose password hashes");

  const newPassword = "another-long-password-42";
  res = await resetPassword({ request: new Request(`${base}/api/admin/shares/${id}`, { method: "PATCH", headers: auth, body: JSON.stringify({ password: newPassword }) }), env, params });
  assert.equal(res.status, 200);
  res = await viewShare({ request: new Request(base + url, { headers: { cookie } }), env, params });
  assert.ok(!(await res.text()).includes(marker), "a reset invalidates existing cookies");
  res = await unlockShare({ request: new Request(base + url, { method: "POST", body: passwordForm(password) }), env, params });
  assert.equal(res.status, 401);
  res = await unlockShare({ request: new Request(base + url, { method: "POST", body: passwordForm(newPassword) }), env, params });
  assert.ok((await res.text()).includes(marker));

  res = await deleteShare({ request: new Request(`${base}/api/admin/shares/${id}`, { method: "DELETE" }), env, params });
  assert.equal(res.status, 401);
  res = await deleteShare({ request: new Request(`${base}/api/admin/shares/${id}`, { method: "DELETE", headers: auth }), env, params });
  assert.equal(res.status, 200);
  res = await viewShare({ request: new Request(base + url), env, params });
  assert.equal(res.status, 404);
});
