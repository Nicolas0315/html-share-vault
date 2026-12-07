import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const LEAK_PATTERNS = [
  { name: "windows-user-path", regex: /(?<![A-Za-z0-9_])[A-Za-z]:[/\\]Users[/\\](?!Public(?![A-Za-z0-9._-])|Default(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+/i },
  { name: "macos-user-path", regex: /(?<![A-Za-z0-9_:])\/Users\/(?!Shared(?![A-Za-z0-9._-]))[A-Za-z0-9._-]+/ },
  { name: "tailscale-cgnat-ip", regex: /\b100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b/ },
  { name: "openai-key", regex: /sk-[A-Za-z0-9_-]{20,}/ },
  { name: "github-pat", regex: /ghp_[A-Za-z0-9_]{20,}/ }
];

const BLOCKED_HEX32_SHA256 = new Set([
  "202a0f9bcc981d67fc96bd99ad992252c53c4807a406963f40d02cf04e2858dd"
]);

function scanTextForLeaks(text, blockedDigests = BLOCKED_HEX32_SHA256) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const { name, regex } of LEAK_PATTERNS) {
      if (regex.test(line)) {
        findings.push({ line: i + 1, rule: name });
      }
    }
    for (const match of line.matchAll(/\b[0-9a-fA-F]{32}\b/g)) {
      const digest = createHash("sha256").update(match[0].toLowerCase(), "ascii").digest("hex");
      if (blockedDigests.has(digest)) {
        findings.push({ line: i + 1, rule: "blocked-hex32-digest" });
      }
    }
  }
  return findings;
}

test("preflight leak scanner catches local user paths, Tailscale IPs, and blocked 32-hex digests without raw literals", () => {
  const syntheticHex = "0123456789abcdef0123456789abcdef";
  const syntheticDigest = createHash("sha256").update(syntheticHex, "ascii").digest("hex");
  const customBlocked = new Set([syntheticDigest]);
  const winUserSample = ["C:", "Users", "alice", "project"].join("\\");
  const winSlashSample = ["C:", "Users", "alice", "project"].join("/");
  const winLowerSample = ["c:", "users", "alice", "project"].join("/");
  const winPrefixedAccount = ["C:", "Users", "Public-alice", "docs"].join("\\");
  const macUserSample = ["", "Users", "alice", "work"].join("/");
  const macPrefixedAccount = ["", "Users", "Shared-alice", "cache"].join("/");
  const publicSample = `${["C:", "Users", "Public", "docs"].join("\\")} and ${["C:", "Users", "Default", "AppData"].join("\\")} and ${["", "Users", "Shared", "cache"].join("/")}`;
  const tailscaleSample = `node ${["100", "101", "102", "103"].join(".")}`;

  assert.equal(scanTextForLeaks(winUserSample, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(winSlashSample, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(winLowerSample, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(winPrefixedAccount, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(macUserSample, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(macPrefixedAccount, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(publicSample, customBlocked).length, 0);
  assert.equal(scanTextForLeaks(tailscaleSample, customBlocked).length, 1);
  assert.equal(scanTextForLeaks(`id=${syntheticHex.toUpperCase()}`, customBlocked).length, 1);
});

test("all tracked files including publish-preflight.ps1 contain no local paths or blocked identifiers", () => {
  const tracked = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);

  assert.equal(tracked.includes("scripts/publish-preflight.ps1"), true);
  assert.equal(tracked.includes("wrangler.toml"), false);

  for (const relPath of tracked) {
    const content = readFileSync(path.join(REPO_ROOT, relPath), "utf8");
    const findings = scanTextForLeaks(content);
    assert.deepEqual(findings, [], `unexpected leak pattern in ${relPath}: ${JSON.stringify(findings)}`);
  }
});
