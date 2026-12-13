import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "idun-proxy.mjs");

function run(args, extraEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
    timeout: 15000,
  });
}

test("rejects invalid IDUN_LOCAL_PORT and IDUN_IDLE_HOURS", () => {
  const badPort = run(["status"], { IDUN_LOCAL_PORT: "abc" });
  assert.notEqual(badPort.status, 0);
  assert.match(badPort.stderr, /Invalid IDUN_LOCAL_PORT/);

  const badIdle = run(["status"], { IDUN_IDLE_HOURS: "0" });
  assert.notEqual(badIdle.status, 0);
  assert.match(badIdle.stderr, /Invalid IDUN_IDLE_HOURS/);
});

test("e2e lifecycle (on -> status -> off) in isolated HOME and port", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-test-"));
  const testPort = String(28440 + Math.floor(Math.random() * 1000));
  const env = {
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    IDUN_LOCAL_PORT: testPort,
    IDUN_SSH_HOST: "nonexistent-idun-test-host",
    IDUN_API_KEY: "",
  };

  try {
    // 1. Start proxy
    const onRes = run(["on"], env);
    assert.equal(onRes.status, 0, `on failed: ${onRes.stdout} ${onRes.stderr}`);
    assert.match(onRes.stdout, /IDUN proxy:\s+on/);

    // 2. Check status while running
    const statusRes = run(["status"], env);
    assert.equal(statusRes.status, 0);
    assert.match(statusRes.stdout, new RegExp(`127\\.0\\.0\\.1:${testPort}`));

    // 3. Stop proxy
    const offRes = run(["off"], env);
    assert.equal(offRes.status, 0);
    assert.match(offRes.stdout, /stopped/i);

    // 4. Safety check: stale PID belonging to another process is NOT killed
    const pidFile = path.join(fakeHome, ".idun-tunnel", `pid-${testPort}`);
    fs.writeFileSync(pidFile, String(process.pid));
    const staleOff = run(["off"], env);
    assert.equal(staleOff.status, 0);
    assert.match(staleOff.stdout, /not running/i);
  } finally {
    run(["off"], env);
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("refuses to send IDUN_API_KEY to an unknown listener on the port", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-conflict-"));
  let receivedAuth = null;
  const rogue = http.createServer((req, res) => {
    receivedAuth = req.headers.authorization || null;
    res.writeHead(200);
    res.end("ok");
  });
  await new Promise((r) => rogue.listen(0, "127.0.0.1", r));
  const { port } = rogue.address();
  try {
    const res = run(["status"], {
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      IDUN_LOCAL_PORT: String(port),
      IDUN_API_KEY: "sk-should-never-be-sent",
    });
    assert.match(res.stdout, /unknown process/i);
    assert.equal(receivedAuth, null);
  } finally {
    rogue.close();
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});
