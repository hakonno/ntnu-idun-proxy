import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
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

// ---------- SSH tunnel hardening (fake ssh, simulated off-campus; never touches NTNU) ----------
// The fake ssh is a Node script on PATH, so these tests run on macOS/Linux only.
const posixOnly = { skip: process.platform === "win32" ? "fake ssh needs a POSIX shebang" : false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE_SSH = `#!/usr/bin/env node
const fs = require("fs"), net = require("net");
fs.appendFileSync(process.env.FAKE_SSH_LOG, process.pid + "\\n");
const mode = fs.readFileSync(process.env.FAKE_SSH_MODE_FILE, "utf8").trim();
if (mode === "denied") { process.stderr.write("user@login.stud.ntnu.no: Permission denied (publickey).\\n"); process.exit(255); }
if (mode === "timeout") { process.stderr.write("ssh: connect to host login.stud.ntnu.no port 22: Operation timed out\\n"); process.exit(255); }
const port = Number(process.argv[process.argv.indexOf("-L") + 1].split(":")[1]);
const held = [];
const srv = net.createServer((c) => { if (mode === "dead") c.destroy(); else held.push(c); });
srv.on("error", () => process.exit(255));
srv.listen(port, "127.0.0.1");
`;

function fakeSshEnv(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-ssh-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "ssh"), FAKE_SSH, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "mode"), mode);
  fs.writeFileSync(path.join(dir, "ssh.log"), "");
  const port = String(29000 + Math.floor(Math.random() * 900) * 2);
  return {
    dir,
    port,
    spawns: () => fs.readFileSync(path.join(dir, "ssh.log"), "utf8").split("\n").filter(Boolean).map(Number),
    env: {
      ...process.env,
      HOME: dir,
      USERPROFILE: dir,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      IDUN_LOCAL_PORT: port,
      IDUN_SSH_HOST: "fake-ntnu",
      IDUN_TEST_REMOTE_HOST: "unreachable.invalid",
      IDUN_API_KEY: "",
      FAKE_SSH_LOG: path.join(dir, "ssh.log"),
      FAKE_SSH_MODE_FILE: path.join(dir, "mode"),
    },
  };
}

async function startServe(f) {
  const child = spawn(process.execPath, [script, "serve"], { env: f.env, stdio: "ignore" });
  for (let i = 0; i < 50; i++) {
    const up = await new Promise((r) => {
      const s = net.connect({ host: "127.0.0.1", port: Number(f.port) });
      s.once("connect", () => { s.destroy(); r(true); });
      s.once("error", () => r(false));
    });
    if (up) return child;
    await sleep(100);
  }
  child.kill("SIGKILL");
  throw new Error("proxy did not start");
}

function get(port, { abortAfterMs } = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: Number(port), path: "/v1/models" }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    if (abortAfterMs) setTimeout(() => { req.destroy(); resolve({ aborted: true }); }, abortAfterMs);
    req.on("error", (e) => resolve({ error: e.message }));
  });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function cleanup(f, child) {
  try { child?.kill("SIGKILL"); } catch {}
  for (const pid of f.spawns()) { try { process.kill(pid, "SIGKILL"); } catch {} }
  fs.rmSync(f.dir, { recursive: true, force: true });
}

test("SSH auth failure: one login attempt, then 503 + Retry-After instead of a retry storm", posixOnly, async () => {
  const f = fakeSshEnv("denied");
  let child;
  try {
    child = await startServe(f);
    const results = [];
    for (let i = 0; i < 10; i++) results.push(await get(f.port));
    assert.equal(f.spawns().length, 1, "only one ssh login attempt for 10 requests");
    for (const r of results) {
      assert.equal(r.status, 503);
      assert.match(r.headers["content-type"], /application\/json/);
      assert.ok(Number(r.headers["retry-after"]) > 60, "permanent errors back off for minutes");
      assert.match(JSON.parse(r.body).error.message, /Permission denied/);
    }
  } finally {
    cleanup(f, child);
  }
});

test("transient SSH failure: short exponential backoff", posixOnly, async () => {
  const f = fakeSshEnv("timeout");
  let child;
  try {
    child = await startServe(f);
    const first = await get(f.port);
    const second = await get(f.port);
    assert.equal(f.spawns().length, 1);
    assert.equal(second.status, 503);
    assert.ok(Number(first.headers["retry-after"]) <= 5);
  } finally {
    cleanup(f, child);
  }
});

test("broken tunnel is stopped at once and not re-spawned per request", posixOnly, async () => {
  const f = fakeSshEnv("dead");
  let child;
  try {
    child = await startServe(f);
    const first = await get(f.port);
    assert.equal(first.status, 502);
    const [sshPid] = f.spawns();
    await sleep(300);
    assert.equal(alive(sshPid), false, "dead tunnel's ssh was stopped");
    const second = await get(f.port);
    assert.equal(second.status, 503, "a tunnel that never worked counts as a failure (backoff)");
    assert.equal(f.spawns().length, 1);
  } finally {
    cleanup(f, child);
  }
});

test("ssh left behind by a killed proxy is cleaned up by 'off'", posixOnly, async () => {
  const f = fakeSshEnv("hold");
  let child;
  try {
    child = await startServe(f);
    await get(f.port, { abortAfterMs: 1500 }); // opens the tunnel; the fake never answers
    const [sshPid] = f.spawns();
    assert.ok(sshPid && alive(sshPid), "tunnel ssh is running");
    child.kill("SIGKILL");
    await sleep(300);
    assert.ok(alive(sshPid), "ssh survives a SIGKILLed proxy (the bug being guarded)");
    const offRes = spawnSync(process.execPath, [script, "off"], { encoding: "utf8", env: f.env });
    assert.match(offRes.stdout, /leftover SSH tunnel/);
    await sleep(300);
    assert.equal(alive(sshPid), false);
  } finally {
    cleanup(f, child);
  }
});
