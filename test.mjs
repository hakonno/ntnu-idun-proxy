import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Native tests use two real builds. A running signed executable cannot be
// edited in place on macOS or Windows, so an upgrade switches the CLI path.
const native = process.env.IDUN_TEST_EXE;
const script = native ? path.resolve(native) : path.join(path.dirname(fileURLToPath(import.meta.url)), "idun-proxy.mjs");
// The developer's real key must never reach a test proxy: start from an environment without it.
const command = (args, file = script) => native ? [file, args] : [process.execPath, [file, ...args]];
const baseEnv = { ...process.env, IDUN_TEST_NODE: process.execPath, IDUN_API_KEY: "", IDUN_API_KEY_FILE: "" };

// Never run the integration suite with a production build. It would ignore
// the local TLS and SSH fixtures and might contact the actual login host.
if (native) {
  for (const file of [script, process.env.IDUN_TEST_NEXT]) {
    assert.ok(file, "Set IDUN_TEST_EXE and IDUN_TEST_NEXT to separate test builds");
    const check = spawnSync(file, ["--fixture-check"], { encoding: "utf8", env: baseEnv, timeout: 5000 });
    assert.equal(check.stdout?.trim(), "idun local fixtures", "build both binaries with -tags iduntest");
  }
}

function run(args, extraEnv = {}) {
  return spawnSync(...command(args), {
    encoding: "utf8",
    env: { ...baseEnv, ...extraEnv },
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
    IDUN_TEST_REMOTE_HOST: "unreachable.invalid", // never contact NTNU from tests
    IDUN_API_KEY: "",
  };

  try {
    // 1. Start proxy
    const onRes = run(["on"], env);
    assert.equal(onRes.status, 0, `on failed: ${onRes.stdout} ${onRes.stderr}`);
    assert.match(onRes.stdout, /Starting IDUN smart proxy \.\.\. started\.\n/);
    assert.match(onRes.stdout, /IDUN proxy:\s+on/);

    // 2. Check status while running
    const statusRes = run(["status"], env);
    assert.equal(statusRes.status, 0);
    assert.match(statusRes.stdout, /^Project: +Unofficial IDUN Proxy .*independent of NTNU/m);
    assert.match(statusRes.stdout, new RegExp(`127\\.0\\.0\\.1:${testPort}`));

    // 3. Stop proxy
    const offRes = run(["off"], env);
    assert.equal(offRes.status, 0);
    assert.match(offRes.stdout, /stopped/i);
    // `off` returns only after the process has exited, so the port is already free
    const stillOpen = spawnSync(process.execPath, [
      "-e",
      `const s=require("net").connect(${testPort},"127.0.0.1");s.on("connect",()=>{console.log("open");s.destroy()});s.on("error",()=>console.log("closed"))`,
    ], { encoding: "utf8", timeout: 5000 });
    assert.equal(stillOpen.stdout.trim(), "closed", "port still open right after off");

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

test("status reports whether the running code matches the file on disk", () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-fresh-"));
  // A copy we can edit; it keeps the name idun-proxy.mjs because the pid check looks for it.
  const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-copy-"));
  let copy = path.join(copyDir, path.basename(script));
  fs.copyFileSync(script, copy);
  const testPort = String(29440 + Math.floor(Math.random() * 1000));
  const env = {
    ...baseEnv,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    IDUN_LOCAL_PORT: testPort,
    IDUN_SSH_HOST: "nonexistent-idun-test-host",
    IDUN_TEST_REMOTE_HOST: "unreachable.invalid", // never contact NTNU from tests
    IDUN_API_KEY: "",
  };
  const runCopy = (args) => spawnSync(...command(args, copy), { encoding: "utf8", env, timeout: 20000 });
  const runFile = path.join(fakeHome, ".idun-tunnel", `run-${testPort}.json`);

  try {
    const onRes = runCopy(["on"]);
    assert.equal(onRes.status, 0, `on failed: ${onRes.stdout} ${onRes.stderr}`);
    assert.match(onRes.stdout, /Code:\s+current \(ntnu-idun-proxy /);

    const info = JSON.parse(fs.readFileSync(runFile, "utf8"));
    assert.equal(info.mode, "serve");

    // A `git pull` changes the file while the old code keeps running
    if (native) {
      copy = path.resolve(process.env.IDUN_TEST_NEXT);
      assert.notDeepEqual(fs.readFileSync(script), fs.readFileSync(copy));
    } else fs.appendFileSync(copy, "\n// changed on disk\n");
    const changed = runCopy(["status"]);
    assert.match(changed.stdout, /Code:\s+OUTDATED: the running ntnu-idun-proxy .* differs from the file on disk/);
    assert.match(changed.stdout, /Run 'idun /);

    // Run info that is invalid or belongs to another pid is never trusted
    fs.writeFileSync(runFile, "{not json");
    assert.match(runCopy(["status"]).stdout, /Code:\s+unknown/);
    fs.writeFileSync(runFile, JSON.stringify({ ...info, pid: info.pid + 1 }));
    assert.match(runCopy(["status"]).stdout, /Code:\s+unknown/);
    fs.writeFileSync(runFile, JSON.stringify({ ...info, sha256: "abc", version: undefined }));
    const bad = runCopy(["status"]).stdout;
    assert.match(bad, /Code:\s+unknown/);
    assert.doesNotMatch(bad, /undefined/);
    fs.writeFileSync(runFile, JSON.stringify(info));

    // restart replaces the process, and the new one runs the code on disk
    const restartRes = runCopy(["restart"]);
    assert.equal(restartRes.status, 0, `restart failed: ${restartRes.stdout} ${restartRes.stderr}`);
    assert.match(restartRes.stdout, /Code:\s+current/);
    const newInfo = JSON.parse(fs.readFileSync(runFile, "utf8"));
    assert.notEqual(newInfo.pid, info.pid, "restart must start a new process");

    const offRes = runCopy(["off"]);
    assert.equal(offRes.status, 0, offRes.stdout);
    assert.equal(fs.existsSync(runFile), false, "run info should be removed on shutdown");
  } finally {
    runCopy(["off"]);
    fs.rmSync(fakeHome, { recursive: true, force: true });
    fs.rmSync(copyDir, { recursive: true, force: true });
  }
});

test("restart leaves an always-on (service) proxy alone and explains what to do", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-svc-"));
  const testPort = String(30440 + Math.floor(Math.random() * 1000));
  const env = {
    ...baseEnv,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    IDUN_LOCAL_PORT: testPort,
    IDUN_SSH_HOST: "nonexistent-idun-test-host",
    IDUN_TEST_REMOTE_HOST: "unreachable.invalid", // never contact NTNU from tests
    IDUN_API_KEY: "",
  };
  // Stands in for a LaunchAgent / systemd unit / scheduled task running `proxy`
  const svc = spawn(...command(["proxy"]), { env, stdio: "ignore" });
  try {
    // Wait for this service's own pid file, not just an open port (another program may hold it)
    const pidFile = path.join(fakeHome, ".idun-tunnel", `pid-${testPort}`);
    let up = false;
    for (let i = 0; i < 100 && !up && svc.exitCode === null; i++) {
      try { up = Number(fs.readFileSync(pidFile, "utf8").trim()) === svc.pid; } catch {}
      if (!up) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(up, "service proxy did not start");

    const res = run(["restart"], env);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /always-on mode/); // an error: stderr, exit 1
    // restart must not stop a service-managed proxy: same pid still owns the port
    assert.equal(Number(fs.readFileSync(pidFile, "utf8").trim()), svc.pid);
    const after = run(["status"], env);
    assert.match(after.stdout, new RegExp(`IDUN proxy:\\s+on \\(pid ${svc.pid}, 127\\.0\\.0\\.1:${testPort}, always-on\\)`));
  } finally {
    const exited = new Promise((r) => (svc.exitCode !== null ? r() : svc.once("exit", r)));
    svc.kill();
    await exited;
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

// Like run(), but without blocking this process, so it can reap children that `off` stops
// (a zombie still answers kill(pid, 0)).
function runAsync(args, env, timeoutMs = 20_000) {
  return new Promise((resolve) => {
    const p = spawn(...command(args), { env });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.on("close", (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
  });
}

const exitedAlready = (c) => c.exitCode !== null || c.signalCode !== null;

test("off leaves an always-on (service) proxy running unless --force is given", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-svcoff-"));
  const testPort = String(30440 + Math.floor(Math.random() * 1000));
  const env = {
    ...baseEnv,
    HOME: fakeHome,
    USERPROFILE: fakeHome,
    IDUN_LOCAL_PORT: testPort,
    IDUN_SSH_HOST: "nonexistent-idun-test-host",
    IDUN_TEST_REMOTE_HOST: "unreachable.invalid", // never contact NTNU from tests
  };
  const pidFile = path.join(fakeHome, ".idun-tunnel", `pid-${testPort}`);
  // Stands in for a LaunchAgent / systemd unit running `proxy`; killing it would only make the
  // service start it again, so `off` must not touch it.
  const svc = spawn(...command(["proxy"]), { env, stdio: "ignore" });
  const svcExit = new Promise((r) => svc.once("exit", r));
  try {
    let up = false;
    for (let i = 0; i < 100 && !up && !exitedAlready(svc); i++) {
      try { up = Number(fs.readFileSync(pidFile, "utf8").trim()) === svc.pid; } catch {}
      if (!up) await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(up, "service proxy did not start");

    const off = await runAsync(["off"], env);
    assert.equal(off.status, 1, off.stdout + off.stderr);
    assert.match(off.stderr, new RegExp(`pid ${svc.pid}\\) runs in always-on mode`));
    assert.match(off.stderr, /launchctl bootout/);
    assert.match(off.stderr, /idun off --force/);
    assert.equal(exitedAlready(svc), false, "off stopped the service proxy");
    assert.equal(Number(fs.readFileSync(pidFile, "utf8").trim()), svc.pid);

    // A synchronous caller cannot reap its child until off returns. The
    // native CLI must recognize an exited process even in that interval.
    const forced = native ? run(["off", "--force"], env) : await runAsync(["off", "--force"], env);
    assert.equal(forced.status, 0, forced.stdout + forced.stderr);
    assert.match(forced.stdout, /^IDUN proxy stopped\.$/m);
    await svcExit;
    assert.equal(fs.existsSync(pidFile), false, "pid file removed");
  } finally {
    if (!exitedAlready(svc)) { svc.kill("SIGKILL"); await svcExit; }
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("a closed stdout pipe (idun status | head -1) ends quietly", async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "idun-proxy-epipe-"));
  try {
    const env = { ...baseEnv, HOME: fakeHome, USERPROFILE: fakeHome, IDUN_LOCAL_PORT: String(30440 + Math.floor(Math.random() * 1000)), IDUN_TEST_REMOTE_HOST: "unreachable.invalid" };
    const r = await new Promise((resolve) => {
      const p = spawn(...command(["status"]), { env });
      p.stdout.destroy(); // the reader is gone before status writes its first line
      let stderr = "";
      p.stderr.on("data", (d) => (stderr += d));
      p.on("close", (status) => resolve({ status, stderr }));
    });
    assert.equal(r.stderr, "");
    assert.equal(r.status, 0);
  } finally {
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
    const on = await runAsync(["on"], {
      ...baseEnv, HOME: fakeHome, USERPROFILE: fakeHome,
      IDUN_LOCAL_PORT: String(port), IDUN_API_KEY: "sk-should-never-be-sent",
    });
    assert.equal(on.status, 1);
    assert.match(on.stderr, /unknown process/i);
    assert.doesNotMatch(on.stdout, /already running/i);
    assert.equal(receivedAuth, null);
  } finally {
    rogue.close();
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

// ---------- SSH tunnel hardening (fake ssh, simulated off-campus; never touches NTNU) ----------
// The fake ssh is a Node script; IDUN_TEST_SSH makes the proxy run it with node on every OS.
const posixOnly = { skip: process.platform === "win32" ? "needs POSIX (symlinks, SIGSTOP)" : false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const FAKE_SSH = `#!/usr/bin/env node
const fs = require("fs"), net = require("net");
fs.appendFileSync(process.env.FAKE_SSH_LOG, process.pid + "\\n");
const mode = fs.readFileSync(process.env.FAKE_SSH_MODE_FILE, "utf8").trim();
if (process.env.FAKE_SSH_WARN) process.stderr.write(process.env.FAKE_SSH_WARN + "\\n");
if (mode === "denied") { process.stderr.write("user@login.stud.ntnu.no: Permission denied (publickey).\\n"); process.exit(255); }
if (mode === "toomany") { process.stderr.write("Received disconnect from 129.241.0.1 port 22:2: Too many authentication failures\\nDisconnected from authenticating user u 129.241.0.1 port 22\\n"); process.exit(255); }
if (mode === "timeout") { process.stderr.write("ssh: connect to host login.stud.ntnu.no port 22: Operation timed out\\n"); process.exit(255); }
if (mode === "banner") { process.stderr.write("Connection timed out during banner exchange\\r\\nConnection to UNKNOWN port 65535 timed out\\r\\n"); process.exit(255); }
if (mode === "silent") process.exit(255);
// "hangerror": Windows OpenSSH spawned by Node prints a fatal error but does not exit.
if (mode === "hangerror") { process.stderr.write("ssh: Could not resolve hostname fake-ntnu: No such host is known.\\r\\n"); setInterval(() => {}, 1000); return; }
const port = Number(process.argv[process.argv.indexOf("-L") + 1].split(":")[1]);
const held = [];
const srv = mode === "echo" || mode === "vanish"
  ? require("https").createServer({ key: fs.readFileSync(process.env.FAKE_TLS_KEY), cert: fs.readFileSync(process.env.FAKE_TLS_CERT) }, (req, res) => {
      if (process.env.FAKE_UPSTREAM_LOG) fs.appendFileSync(process.env.FAKE_UPSTREAM_LOG, req.method + " " + req.url + "\\n");
      if (req.url === "/v1/reset") return req.socket.destroy();
      if (req.url === "/v1/stalled") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\\n\\n");
        return;
      }
      if (req.url === "/v1/delayed") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.flushHeaders();
        const timer = setInterval(() => {
          if (!fs.existsSync(process.env.FAKE_RELEASE)) return;
          clearInterval(timer);
          res.end("data: [DONE]\\n\\n");
        }, 20);
        return;
      }
      if (req.url === "/v1/long") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        // Start the stream now so the first tick's 400 ms delay does not
        // count against the same idle interval as cold SSH and TLS setup.
        res.flushHeaders();
        let n = 0;
        const t = setInterval(() => { res.write("data: tick" + n + "\\n\\n"); if (++n === 12) { clearInterval(t); res.end("data: [DONE]\\n\\n"); } }, 400);
        return;
      }
      if (req.url === "/v1/slow") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: chunk1\\n\\n");
        return setTimeout(() => res.end("data: chunk2\\n\\n"), 800);
      }
      if (req.url === "/v1/drop") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write("data: first\\n\\n");
        return setTimeout(() => req.socket.destroy(), 100);
      }
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json", connection: "keep-alive, x-secret-hop", "x-secret-hop": "1" });
        res.end(JSON.stringify({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") }));
      });
    })
  : net.createServer((c) => { if (mode === "dead") c.destroy(); else held.push(c); });
srv.on("error", () => process.exit(255));
// FAKE_SSH_DEAD_FILE holding this pid: the ssh transport died (e.g. in a sleep); channels fail
if (process.env.FAKE_SSH_DEAD_FILE) srv.prependListener("connection", (sock) => {
  try { if (fs.readFileSync(process.env.FAKE_SSH_DEAD_FILE, "utf8").trim() === String(process.pid)) sock.destroy(); } catch {}
});
setTimeout(() => srv.listen(port, "127.0.0.1"), Number(process.env.FAKE_SSH_DELAY_MS || 0));
// "vanish": the forward stops listening while ssh itself keeps running.
if (mode === "vanish") { setTimeout(() => srv.close(), 1500); setInterval(() => {}, 1000); }
`;

function fakeSshEnv(mode, prefix = "idun-proxy-ssh-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
      ...baseEnv,
      HOME: dir,
      USERPROFILE: dir,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      IDUN_LOCAL_PORT: port,
      IDUN_SSH_HOST: "fake-ntnu",
      IDUN_TEST_SSH: path.join(bin, "ssh"),
      IDUN_TEST_REMOTE_HOST: "unreachable.invalid",
      IDUN_API_KEY: "",
      FAKE_SSH_LOG: path.join(dir, "ssh.log"),
      FAKE_SSH_MODE_FILE: path.join(dir, "mode"),
    },
  };
}

// Starts the proxy and waits until *this* child owns the port (its pid file holds child.pid).
// Ports are random, so another process may already hold one: then pick a new pair and retry,
// instead of talking to a foreign listener.
async function startServe(f, mode = "serve") {
  for (let attempt = 0; attempt < 3; attempt++) {
    const child = spawn(...command([mode]), { env: f.env, stdio: "ignore" });
    const pidFile = path.join(f.dir, ".idun-tunnel", `pid-${f.port}`);
    for (let i = 0; i < 50 && child.exitCode === null; i++) {
      try {
        if (Number(fs.readFileSync(pidFile, "utf8").trim()) === child.pid) return child;
      } catch {}
      await sleep(100);
    }
    child.kill("SIGKILL");
    f.port = String(29000 + Math.floor(Math.random() * 900) * 2);
    f.env.IDUN_LOCAL_PORT = f.port;
  }
  throw new Error("proxy did not start");
}

function get(port, { abortAfterMs } = {}) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port: Number(port), path: "/v1/models" }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    if (abortAfterMs) setTimeout(() => { req.destroy(); resolve({ aborted: true }); }, abortAfterMs).unref();
    req.on("error", (e) => resolve({ error: e.message }));
  });
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

function cleanup(f, child) {
  try { child?.kill("SIGKILL"); } catch {}
  for (const pid of f.spawns()) { try { process.kill(pid, "SIGKILL"); } catch {} }
  fs.rmSync(f.dir, { recursive: true, force: true });
}

test("a proxy started through the idun link is recognised by status and off", posixOnly, async () => {
  const f = fakeSshEnv("echo");
  // The README setup links ~/.local/bin/idun to the script; a service may run `idun proxy`.
  const link = path.join(f.dir, "bin", "idun");
  fs.symlinkSync(script, link);
  const svc = spawn(link, ["proxy"], { env: f.env, stdio: "ignore" });
  try {
    const pidFile = path.join(f.dir, ".idun-tunnel", `pid-${f.port}`);
    for (let i = 0; i < 50; i++) {
      try { if (Number(fs.readFileSync(pidFile, "utf8").trim()) === svc.pid) break; } catch {}
      await sleep(100);
    }
    const st = spawnSync(...command(["status"]), { encoding: "utf8", env: f.env });
    assert.match(st.stdout, new RegExp(`IDUN proxy:\\s+on \\(pid ${svc.pid},`), st.stdout);
    // Async, so this test process can reap its stopped child (a zombie still answers kill(pid, 0)).
    const offOut = await new Promise((r) => {
      const p = spawn(...command(["off", "--force"]), { env: f.env });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("close", () => r(out));
    });
    assert.match(offOut, /stopped/i);
    assert.equal(alive(svc.pid), false);
  } finally {
    cleanup(f, svc);
  }
});

test("SSH auth failure: one login attempt, then 503 + Retry-After instead of a retry storm", async () => {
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
      assert.match(JSON.parse(r.body).error.message, /Permission denied \(publickey\)\. Fix/); // one period
      assert.doesNotMatch(JSON.parse(r.body).error.message, /may block SSH/);
      assert.equal(r.headers["x-idun-route"], "ssh-tunnel");
    }
    // status names the route that failed, instead of "unknown"
    const st = spawnSync(...command(["status"]), { encoding: "utf8", env: f.env });
    assert.match(st.stdout, /Route:\s+ssh-tunnel\n/, st.stdout);
    assert.match(st.stdout, /Proxy API:\s+HTTP 503/);
  } finally {
    cleanup(f, child);
  }
});

test("transient SSH failure: short exponential backoff", async () => {
  const f = fakeSshEnv("timeout");
  let child;
  try {
    child = await startServe(f);
    const first = await get(f.port);
    const second = await get(f.port);
    assert.equal(f.spawns().length, 1);
    assert.equal(second.status, 503);
    assert.ok(Number(first.headers["retry-after"]) <= 5);
    // A connect timeout to port 22 gets a hint that the network may block SSH.
    assert.match(JSON.parse(second.body).error.message, /may block SSH \(port 22\).*When SSH is blocked/);
  } finally {
    cleanup(f, child);
  }
});

test("SSH banner failures give the same recovery tip in status and models", async () => {
  const f = fakeSshEnv("banner");
  let child;
  try {
    child = await startServe(f);
    const st = await runAsync(["status"], f.env);
    assert.match(st.stdout, /^Detail:.*banner exchange/im);
    assert.match(st.stdout, /^Tip:.*Wi-Fi.*hotspot/im);
    assert.doesNotMatch(st.stdout, /65535/);
    const models = await runAsync(["models", "--opencode"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.equal(models.status, 1);
    assert.equal(models.stdout, "");
    assert.match(models.stderr, /HTTP 503/);
    assert.match(models.stderr, /hotspot/);
    assert.equal(f.spawns().length, 1);
  } finally {
    cleanup(f, child);
  }
});

test("a silent SSH exit is not a timeout", async () => {
  const f = fakeSshEnv("silent");
  let child;
  try {
    child = await startServe(f);
    const r = await get(f.port);
    assert.equal(r.status, 503);
    assert.match(r.body, /exited/i);
    assert.doesNotMatch(r.body, /20s/);
  } finally {
    cleanup(f, child);
  }
});

test("ssh that prints a fatal error but keeps running fails fast and is stopped", async () => {
  const f = fakeSshEnv("hangerror");
  let child;
  try {
    child = await startServe(f);
    const t = Date.now();
    const first = await get(f.port);
    assert.equal(first.status, 503, first.body);
    assert.ok(Date.now() - t < 5000, `took ${Date.now() - t} ms; the proxy waited for the port instead of the error`);
    assert.match(first.body, /Could not resolve hostname/);
    const [sshPid] = f.spawns();
    await sleep(300);
    assert.equal(alive(sshPid), false, "the hung ssh must be stopped");
  } finally {
    cleanup(f, child);
  }
});

test("broken tunnel is stopped at once and not re-spawned per request", async () => {
  const f = fakeSshEnv("dead");
  let child;
  try {
    child = await startServe(f);
    const first = await get(f.port);
    assert.equal(first.status, 502, first.body);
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

// On Windows, Node (libuv) puts child processes in a job that ends them with their parent, so a
// killed proxy cannot leave its ssh behind there.
test("ssh left behind by a killed proxy is cleaned up by 'off'", { skip: process.platform === "win32" && !native && "Windows ends ssh together with the proxy" }, async () => {
  const f = fakeSshEnv("hold");
  let child;
  try {
    child = await startServe(f);
    get(f.port, { abortAfterMs: 15_000 }); // opens the tunnel; the fake never answers
    for (let i = 0; i < 100 && f.spawns().length === 0; i++) await sleep(100);
    await sleep(300);
    const [sshPid] = f.spawns();
    assert.ok(sshPid && alive(sshPid), "tunnel ssh is running");
    child.kill("SIGKILL");
    await sleep(300);
    const survived = alive(sshPid);
    if (process.platform !== "win32") assert.ok(survived, "ssh should survive SIGKILL on POSIX");
    const offRes = spawnSync(...command(["off"]), { encoding: "utf8", env: f.env });
    assert.equal(offRes.status, 0, offRes.stderr);
    if (survived) assert.match(offRes.stdout, /leftover SSH tunnel/);
    else assert.match(offRes.stdout, /not running/);
    await sleep(300);
    assert.equal(alive(sshPid), false);
  } finally {
    cleanup(f, child);
  }
});

// ---------- request rewriting (fake ssh serves a local TLS echo server as "IDUN") ----------
const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
// In CI a missing openssl must fail these tests, not silently skip them.
const echoOnly = { skip: !hasOpenssl && !process.env.CI && "needs openssl to make a test certificate" };

function echoEnv(mode = "echo") {
  const f = fakeSshEnv(mode);
  const key = path.join(f.dir, "key.pem");
  const cert = path.join(f.dir, "cert.pem");
  const r = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=unreachable.invalid", "-addext", "subjectAltName=DNS:unreachable.invalid", "-keyout", key, "-out", cert], { stdio: "ignore" });
  assert.equal(r.status, 0, "openssl made a test certificate");
  Object.assign(f.env, { FAKE_TLS_KEY: key, FAKE_TLS_CERT: cert, NODE_EXTRA_CA_CERTS: cert });
  return f;
}

function send(port, { method = "POST", urlPath = "/v1/chat/completions", headers = {}, body, chunks, abortAfterMs, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ hung: true }), timeoutMs);
    const req = http.request({ host: "127.0.0.1", port: Number(port), method, path: urlPath, headers }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => { clearTimeout(timer); resolve({ status: res.statusCode, headers: res.headers, body: data }); });
      res.on("error", (e) => { clearTimeout(timer); resolve({ error: e.message, body: data }); });
      res.on("close", () => { clearTimeout(timer); resolve({ closed: true, complete: res.complete, body: data }); });
    });
    req.on("error", (e) => { clearTimeout(timer); resolve({ error: e.message }); });
    if (abortAfterMs) setTimeout(() => { req.destroy(); clearTimeout(timer); resolve({ aborted: true }); }, abortAfterMs);
    for (const c of chunks || []) req.write(c);
    req.end(body);
  });
}

test("deep JSON cannot crash the proxy while removing empty tools", echoOnly, async () => {
  const f = echoEnv();
  let child;
  try {
    child = await startServe(f);
    const body = '{"tools":[],"nested":' + "[".repeat(20000) + "0" + "]".repeat(20000) + "}";
    const r = await send(f.port, { headers: { "content-type": "application/json" }, body });
    assert.equal(r.status, 200, r.error);
    const forwarded = JSON.parse(r.body).body;
    // Some runtimes can serialize this depth. Others must preserve the original.
    assert.ok(forwarded === body || forwarded === body.replace('"tools":[],', ""));
    assert.equal((await get(f.port)).status, 200);
  } finally {
    cleanup(f, child);
  }
});

for (const mode of ["serve", "proxy"]) {
  test(`idle expiry waits for a live stream, then stops only the intended process (${mode})`, echoOnly, async () => {
    const f = echoEnv();
    f.env.IDUN_IDLE_HOURS = "0.0003"; // 1.08 s, shorter than the stream
    let child;
    try {
      child = await startServe(f, mode);
      const stream = await send(f.port, { method: "GET", urlPath: "/v1/long" });
      assert.match(stream.body ?? "", /tick11[\s\S]*\[DONE\]/);
      const [ssh] = f.spawns();
      assert.ok(alive(ssh), "idle time should start when the stream finishes");
      for (let i = 0; i < 50 && (alive(ssh) || (mode === "serve" && !exitedAlready(child))); i++) await sleep(100);
      assert.ok(!alive(ssh), "the tunnel did not expire");
      assert.equal(exitedAlready(child), mode === "serve");
      if (mode === "proxy") assert.equal((await get(f.port)).status, 200);
    } finally {
      cleanup(f, child);
    }
  });
}

test("a stalled stream cannot keep the proxy alive indefinitely", echoOnly, async () => {
  const f = echoEnv();
  f.env.IDUN_IDLE_HOURS = "0.0005";
  let child;
  try {
    child = await startServe(f);
    const r = await send(f.port, { method: "GET", urlPath: "/v1/stalled", timeoutMs: 5000 });
    assert.match(r.body ?? "", /data: first/);
    assert.notEqual(r.complete, true);
    for (let i = 0; i < 45 && !exitedAlready(child); i++) await sleep(100);
    assert.ok(exitedAlready(child));
  } finally {
    cleanup(f, child);
  }
});

test("a silent TLS tunnel fails within the connection deadline without replay", async () => {
  const f = fakeSshEnv("hold");
  let child;
  try {
    child = await startServe(f);
    const r = await send(f.port, { body: "test", timeoutMs: 15_000 });
    assert.equal(r.status, 502, JSON.stringify(r));
    assert.match(r.body, /timed out/i);
    assert.equal((await get(f.port)).status, 503);
    assert.equal(f.spawns().length, 1);
  } finally {
    cleanup(f, child);
  }
});

test("SSE headers reach the client before the first token", echoOnly, async () => {
  const f = echoEnv();
  f.env.FAKE_RELEASE = path.join(f.dir, "release");
  let child;
  try {
    child = await startServe(f);
    await new Promise((resolve, reject) => {
      const req = http.get({ host: "127.0.0.1", port: f.port, path: "/v1/delayed" }, (res) => {
        fs.writeFileSync(f.env.FAKE_RELEASE, "ok");
        let data = "";
        res.on("data", (chunk) => data += chunk);
        res.on("end", () => data.includes("[DONE]") ? resolve() : reject(new Error(data)));
        res.on("error", reject);
      });
      req.setTimeout(5000, () => req.destroy(new Error("headers never arrived")));
      req.on("error", reject);
    });
  } finally {
    cleanup(f, child);
  }
});

test("a non-fatal ssh warning does not stop a working tunnel", echoOnly, async () => {
  const f = echoEnv();
  // OpenSSH prints these for a missing or unreadable IdentityFile, then tries the next key.
  // An unreadable key file says "Permission denied" too, but is not the final auth failure.
  f.env.FAKE_SSH_WARN = [
    "no such identity: /home/u/.ssh/id_old: No such file or directory",
    "no such identity: /home/u/.ssh/id_root: Permission denied",
    'Load key "/home/u/.ssh/id_shared": Permission denied',
  ].join("\n");
  let child;
  try {
    child = await startServe(f);
    const r = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(r.status, 200, r.body);
  } finally {
    cleanup(f, child);
  }
});

test("proxy fixes requests for IDUN: empty tools, hop-by-hop headers, foreign Host", echoOnly, async () => {
  const f = echoEnv();
  let child;
  try {
    child = await startServe(f);
    const json = { "content-type": "application/json" };

    // 1. `tools: []` (with tool_choice) is removed; content-length matches the new body.
    const withEmpty = JSON.stringify({ model: "m", messages: [{ role: "user", content: "hei" }], tools: [], tool_choice: "auto" });
    let r = await send(f.port, { headers: json, body: withEmpty });
    assert.equal(r.status, 200, r.body);
    let echo = JSON.parse(r.body);
    assert.deepEqual(JSON.parse(echo.body), { model: "m", messages: [{ role: "user", content: "hei" }] });
    assert.equal(Number(echo.headers["content-length"]), Buffer.byteLength(echo.body));
    assert.equal(echo.headers.host, "unreachable.invalid");

    // 2. Non-empty tools and other endpoints pass through byte for byte.
    const withTools = JSON.stringify({ model: "m", tools: [{ type: "function", function: { name: "f" } }] });
    echo = JSON.parse((await send(f.port, { headers: json, body: withTools })).body);
    assert.equal(echo.body, withTools);
    const responsesBody = JSON.stringify({ model: "m", tools: [] });
    echo = JSON.parse((await send(f.port, { urlPath: "/v1/responses", headers: json, body: responsesBody })).body);
    assert.equal(echo.body, responsesBody);

    // 3. Bodies above the rewrite limit are streamed unchanged.
    const big = JSON.stringify({ model: "m", tools: [], pad: "x".repeat(5 * 1024 * 1024) });
    echo = JSON.parse((await send(f.port, { headers: json, body: big })).body);
    assert.equal(echo.body.length, big.length);

    // 3b. A chunked upload above the limit (no content-length) is replayed and streamed unchanged.
    const piece = "y".repeat(1024 * 1024);
    echo = JSON.parse((await send(f.port, { headers: json, chunks: [piece, piece, piece, piece, piece] })).body);
    assert.equal(echo.body.length, 5 * piece.length);
    assert.equal(echo.headers["transfer-encoding"], "chunked");

    // 3c. Expect: 100-continue is answered by the proxy and not sent on.
    echo = JSON.parse((await send(f.port, { headers: { ...json, expect: "100-continue" }, body: withTools })).body);
    assert.equal(echo.headers.expect, undefined);
    assert.equal(echo.body, withTools);

    // 4. Hop-by-hop headers are not forwarded in either direction.
    r = await send(f.port, { method: "GET", urlPath: "/v1/models", headers: { connection: "x-private", "x-private": "1", "proxy-authorization": "Basic abc" } });
    echo = JSON.parse(r.body);
    assert.equal(echo.headers["x-private"], undefined);
    assert.equal(echo.headers["proxy-authorization"], undefined);
    assert.equal(r.headers["x-secret-hop"], undefined);
    assert.equal(r.headers["x-idun-route"], "ssh-tunnel");

    // 5. Requests for another Host name (DNS rebinding from a web page) are refused.
    r = await send(f.port, { method: "GET", urlPath: "/v1/models", headers: { host: "evil.example:18443" } });
    assert.equal(r.status, 403);
    assert.match(JSON.parse(r.body).error.message, /evil\.example/);
  } finally {
    cleanup(f, child);
  }
});

test("help prints usage; an unknown command is an error", () => {
  for (const arg of ["help", "--help", "-h"]) {
    const r = run([arg]);
    assert.equal(r.status, 0, arg);
    assert.match(r.stdout, /Unofficial IDUN Proxy .*independent of NTNU/);
    assert.match(r.stdout, /^Usage: idun on \| off/, arg);
  }
  const bad = run(["stauts"]);
  assert.equal(bad.status, 2);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /Unknown command 'stauts'\.\nUsage: idun/);
});

if (native) test("release checks cannot contact GitHub in fixture builds", () => {
  const result = run(["update"]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /network disabled in test builds/);
  assert.equal(run(["update", "--install"]).status, 2);
});

test("--version prints the version", () => {
  const r = spawnSync(...command(["--version"]), { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^idun-proxy \d+\.\d+\.\d+/);
  const readme = fs.readFileSync(new URL("./README.md", import.meta.url), "utf8");
  assert.ok(readme.includes("`" + r.stdout.trim() + "`"), "check the version shown in the setup guide");
});

test("aborted requests never reach IDUN, and a dropped stream ends the client response", echoOnly, async () => {
  const f = echoEnv();
  const upstreamLog = path.join(f.dir, "upstream.log");
  fs.writeFileSync(upstreamLog, "");
  Object.assign(f.env, { FAKE_UPSTREAM_LOG: upstreamLog, FAKE_SSH_DELAY_MS: "800" });
  let child;
  try {
    child = await startServe(f);
    // The client gives up while the tunnel is still starting.
    const body = JSON.stringify({ model: "m", messages: [] });
    const r = await send(f.port, { headers: { "content-type": "application/json" }, body, abortAfterMs: 300 });
    assert.ok(r.aborted);
    await sleep(1500); // tunnel is up by now
    assert.equal(f.spawns().length, 1, "the aborted request did start the tunnel");
    assert.equal(fs.readFileSync(upstreamLog, "utf8"), "", "aborted request was not forwarded");

    // IDUN drops the connection mid-stream: the client must see the end, not hang.
    const drop = await send(f.port, { method: "GET", urlPath: "/v1/drop", timeoutMs: 3000 });
    assert.ok(!drop.hung, "client was left hanging");
    assert.match(drop.body, /data: first/);
    assert.notEqual(drop.complete, true);
  } finally {
    cleanup(f, child);
  }
});

test("OpenSSH's two-line auth failure is still treated as permanent", async () => {
  const f = fakeSshEnv("toomany");
  let child;
  try {
    child = await startServe(f);
    const r = await get(f.port);
    assert.equal(r.status, 503);
    assert.ok(Number(r.headers["retry-after"]) > 60);
    assert.match(JSON.parse(r.body).error.message, /Too many authentication failures/);
  } finally {
    cleanup(f, child);
  }
});

test("one reset on a working tunnel does not cut other streams or restart ssh", echoOnly, async () => {
  const f = echoEnv();
  let child;
  try {
    child = await startServe(f);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).status, 200); // tunnel verified
    const stream = send(f.port, { method: "GET", urlPath: "/v1/slow" });
    await sleep(200);
    const reset = await send(f.port, { method: "GET", urlPath: "/v1/reset" });
    assert.equal(reset.status, 502);
    const done = await stream;
    assert.equal(done.status, 200);
    assert.match(done.body, /chunk1[\s\S]*chunk2/);
    await sleep(500);
    assert.equal(f.spawns().length, 1, "ssh was not restarted");
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).status, 200);
  } finally {
    cleanup(f, child);
  }
});

test("requests after the forward vanished restart ssh once and succeed", echoOnly, async () => {
  const f = echoEnv("vanish");
  let child;
  try {
    child = await startServe(f);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).status, 200);
    await sleep(1800); // first ssh still runs, but its port is closed
    const results = await Promise.all(Array.from({ length: 10 }, () => send(f.port, { method: "GET", urlPath: "/v1/models" })));
    assert.equal(f.spawns().length, 2, "exactly one restart");
    assert.deepEqual(results.map((r) => r.status), Array(10).fill(200));
  } finally {
    cleanup(f, child);
  }
});

// ---------- places: campus, home, captive portal, switching networks, sleep ----------
// The direct route (llm.hpc.ntnu.no:443) is redirected to a local TLS server whose certificate is
// trusted for the fake IDUN host, so certificate checks stay on: a captive portal presenting its
// own certificate must be refused, not used.
const placesOnly = echoOnly;

async function placesEnv() {
  const f = fakeSshEnv("echo");
  const key = path.join(f.dir, "key.pem");
  const cert = path.join(f.dir, "cert.pem");
  const portalKey = path.join(f.dir, "portal-key.pem");
  const portalCert = path.join(f.dir, "portal-cert.pem");
  for (const [k, c, cn] of [[key, cert, "unreachable.invalid"], [portalKey, portalCert, "portal.example"]]) {
    const r = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${cn}`, "-addext", `subjectAltName=DNS:${cn}`, "-keyout", k, "-out", c], { stdio: "ignore" });
    assert.equal(r.status, 0, "openssl made a test certificate");
  }
  const idun = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    if (req.url === "/v1/warm") place.warm = req.socket;
    if (req.url === "/v1/busy") {
      place.prompts = (place.prompts ?? 0) + 1;
      place.reused = req.socket === place.warm;
      const timer = setTimeout(() => res.end("done"), 14_000);
      res.on("close", () => clearTimeout(timer));
      return;
    }
    if (place.prompts && req.url === "/v1/models") {
      place.probes = (place.probes ?? 0) + 1;
      return; // TLS works, but this HTTP check won't answer before its deadline.
    }
    if (req.url === "/v1/silent") {
      place.reused = req.socket === place.warm;
      return;
    }
    if (req.url === "/v1/long" || req.url === "/v1/longer") {
      const count = req.url === "/v1/long" ? 12 : 32;
      place.streaming = true;
      res.writeHead(200, { "content-type": "text/event-stream" });
      let n = 0;
      const t = setInterval(() => { res.write(`data: tick${n}\n\n`); if (++n === count) { clearInterval(t); res.end("data: [DONE]\n\n"); } }, 400);
      res.on("close", () => clearInterval(t));
      return;
    }
    if (place.direct === "profiles") {
      return res.end(JSON.stringify({ data: [
        { id: "deepseek-ai/DeepSeek-V4.1-Flash-0101", max_input_tokens: 12345, max_output_tokens: 1234 },
        { id: "unknown" }
      ] }));
    }
    if (place.direct === "oversize") {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"data":[{"id":"large"}],"padding":"');
      return res.end("x".repeat(5 * 1024 * 1024) + '"}');
    }
    if (place.direct === "fake-tip") {
      res.writeHead(503, { "content-type": "application/json", "x-idun-proxy-error": "1" });
      return res.end(JSON.stringify({ error: { type: "idun_proxy_error", detail: "fake", tip: "spoofed" } }));
    }
    if (place.direct === "odd-error") {
      // Not every gateway sends error.message as a string
      res.writeHead(503, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: { message: { detail: "overloaded" } } }));
    }
    if (place.direct === "truncated") {
      res.writeHead(200, { "content-type": "application/json", "content-length": "200" });
      res.write('{"data":[{"id":"direct-mo');
      return setTimeout(() => req.socket.destroy(), 100);
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "direct-model" }] }));
  });
  const portal = https.createServer({ key: fs.readFileSync(portalKey), cert: fs.readFileSync(portalCert) }, (req, res) => {
    res.writeHead(302, { location: "http://portal.example/login" });
    res.end();
  });
  // What llm.hpc.ntnu.no:443 looks like from here: ok (campus), blackhole (home: packets
  // dropped), portal (cafe wifi hijacking HTTPS), refused (hotspot), truncated (answers break off).
  const place = { direct: "ok" };
  const stalled = [];
  const pipes = [];
  const front = net.createServer((c) => {
    if (place.direct === "refused") return c.destroy();
    if (place.direct === "blackhole") {
      // On Windows a timed-out TLS handshake can reset the peer.
      c.on("error", (err) => assert.equal(err.code, "ECONNRESET"));
      return stalled.push(c);
    }
    if (place.direct === "plaintext") return c.end("HTTP/1.1 302 Found\r\nContent-Length: 0\r\n\r\n");
    const u = net.connect(place.direct === "portal" ? portal.address().port : idun.address().port, "127.0.0.1");
    c.pipe(u).pipe(c);
    pipes.push({ c, u });
    u.on("error", () => c.destroy());
    c.on("error", () => u.destroy());
  });
  for (const s of [idun, portal, front]) await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const netFile = path.join(f.dir, "network");
  fs.writeFileSync(netFile, "campus");
  Object.assign(f.env, {
    FAKE_TLS_KEY: key,
    FAKE_TLS_CERT: cert,
    NODE_EXTRA_CA_CERTS: cert,
    IDUN_TEST_DIRECT: `127.0.0.1:${front.address().port}`,
    IDUN_TEST_NETWORK_FILE: netFile,
    FAKE_SSH_DEAD_FILE: path.join(f.dir, "dead-ssh"),
  });
  const logFile = path.join(f.dir, ".idun-tunnel", "tunnel.log");
  return {
    ...f,
    place,
    // Waits until the proxy has logged a line matching re (after `from` characters of the log)
    async waitForLog(re, from = 0, timeoutMs = 10_000) {
      for (const end = Date.now() + timeoutMs; Date.now() < end; await sleep(100)) {
        try { if (re.test(fs.readFileSync(logFile, "utf8").slice(from))) return true; } catch {}
      }
      return false;
    },
    logLength: () => { try { return fs.readFileSync(logFile, "utf8").length; } catch { return 0; } },
    // Only the network marker changes (a VPN or Tailscale address appears): IDUN stays reachable
    addAddress(name) { fs.writeFileSync(netFile, name); },
    // A real network switch gives no reset: open connections just go silent.
    goTo(name, direct, sshMode = "echo") {
      place.direct = direct;
      fs.writeFileSync(path.join(f.dir, "mode"), sshMode);
      for (const { c, u } of pipes.splice(0)) { c.unpipe(u); u.unpipe(c); u.destroy(); stalled.push(c); }
      fs.writeFileSync(netFile, name);
    },
    close() {
      for (const c of stalled) c.destroy();
      for (const s of [idun, portal, front]) s.close();
    },
  };
}

test("on campus: the direct route is used and ssh is never started", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    const r = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.headers["x-idun-route"], "direct");
    const st = await runAsync(["status"], f.env);
    assert.match(st.stdout, /Route:\s+direct/);
    assert.match(st.stdout, /Proxy API:\s+OK \(1 models\)/);
    assert.equal(f.spawns().length, 0, "no ssh login on campus");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("a captive portal that intercepts HTTPS is not mistaken for IDUN", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("cafe", "portal");
  let child;
  try {
    const st = await runAsync(["status"], f.env);
    assert.match(st.stdout, /Direct API:\s+unreachable/, st.stdout);
    child = await startServe(f);
    const r = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(r.status, 200, r.body);
    assert.equal(r.headers["x-idun-route"], "ssh-tunnel");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("status at home answers within its time limit when IDUN's packets are dropped", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("home", "blackhole");
  try {
    const t0 = Date.now();
    const st = await runAsync(["status"], f.env);
    assert.match(st.stdout, /Direct API:\s+unreachable \(timeout\)/, st.stdout);
    // 3.5 s limit; an idle-socket timer would take twice as long on a stalled TLS handshake
    assert.ok(Date.now() - t0 < 6000, `status took ${Date.now() - t0} ms`);
  } finally {
    f.close();
    cleanup(f);
  }
});

test("portal sign-in on the same IP recovers direct access without another SSH login", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("cafe", "portal", "timeout");
  let child;
  try {
    child = await startServe(f);
    const blocked = await get(f.port);
    assert.equal(blocked.status, 503);
    f.goTo("cafe", "ok"); // Wi-Fi, addresses and network marker are unchanged
    await sleep(5200);
    const replies = await Promise.all(Array.from({ length: 10 }, () => get(f.port)));
    for (const r of replies) assert.equal(r.headers["x-idun-route"], "direct");
    assert.equal(f.spawns().length, 1);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("after Wi-Fi sign-in ten clients share one new SSH login on the same IP", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("cafe", "portal", "timeout");
  let child;
  try {
    child = await startServe(f);
    const blocked = await get(f.port);
    assert.equal(blocked.status, 503);
    f.goTo("cafe", "refused");
    await sleep(Number(blocked.headers["retry-after"]) * 1000 + 100);
    const replies = await Promise.all(Array.from({ length: 10 }, () => get(f.port)));
    for (const r of replies) {
      assert.equal(r.status, 200);
      assert.equal(r.headers["x-idun-route"], "ssh-tunnel");
    }
    assert.equal(f.spawns().length, 2);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("leaving campus: requests do not hang on dead connections and move to the tunnel", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).headers["x-idun-route"], "direct");
    f.goTo("home", "blackhole");
    // This one reuses the old keep-alive socket: it must end, not wait forever
    const during = await send(f.port, { method: "GET", urlPath: "/v1/models", timeoutMs: 15_000 });
    assert.ok(!during.hung, "request hung after the network changed");
    const after = await send(f.port, { method: "GET", urlPath: "/v1/models", timeoutMs: 15_000 });
    assert.equal(after.status, 200, JSON.stringify(after));
    assert.equal(after.headers["x-idun-route"], "ssh-tunnel");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("a silent reused connection on the same IP fails without replaying the prompt", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    assert.equal((await get(f.port)).headers["x-idun-route"], "direct");
    f.goTo("campus", "refused"); // old connection goes silent, same network marker
    const stalled = await send(f.port, { body: "only once", timeoutMs: 15_000 });
    assert.equal(stalled.status, 502, JSON.stringify(stalled));
    assert.equal(f.spawns().length, 0, "no automatic second attempt via SSH");
    const next = await get(f.port);
    assert.equal(next.status, 200);
    assert.equal(next.headers["x-idun-route"], "ssh-tunnel");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("IPv6-only hotspot changes are detected but privacy address rotation is ignored", placesOnly, async () => {
  const f = await placesEnv();
  const mock = path.join(f.dir, "network.cjs");
  const address = path.join(f.dir, "address");
  fs.writeFileSync(address, "2001:db8:1::1234");
  fs.writeFileSync(mock, `
    require("node:os").networkInterfaces = () => ({
      wifi: [{ family: "IPv6", address: require("node:fs").readFileSync(process.env.FAKE_IP, "utf8") }]
    });
  `);
  f.env.NODE_OPTIONS = "--require " + JSON.stringify(mock);
  f.env.FAKE_IP = address;
  f.env.IDUN_TEST_IPV6_FILE = address;
  let child;
  try {
    child = await startServe(f);
    const from = f.logLength();
    fs.writeFileSync(address, "2001:db8:1:0:fe12:34:56:78");
    assert.equal(await f.waitForLog(/network changed/, from, 3600), false);
    fs.writeFileSync(address, "2001:db8:2::1234");
    assert.ok(await f.waitForLog(/network changed/, from, 4500));
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("a failure on one network does not block the tunnel on the next", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("cafe", "portal", "timeout"); // port 22 blocked
  let child;
  try {
    child = await startServe(f);
    const blocked = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(blocked.status, 503);
    assert.match(blocked.body, /port 22: Operation timed out/);
    const blockedAt = Date.now();
    // A hotspot refuses the direct route at once, so this runs inside the 5 s backoff
    const from = f.logLength();
    f.goTo("hotspot", "refused");
    assert.ok(await f.waitForLog(/network changed/, from), "the proxy noticed the switch");
    assert.ok(Date.now() - blockedAt < 4500, "the backoff would have run out anyway; the test proves nothing");
    const hotspot = await send(f.port, { method: "GET", urlPath: "/v1/models", timeoutMs: 15_000 });
    assert.equal(hotspot.status, 200, JSON.stringify(hotspot));
    assert.equal(hotspot.headers["x-idun-route"], "ssh-tunnel");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("after a sleep the tunnel is restarted instead of left half-dead", { skip: posixOnly.skip || placesOnly.skip }, async () => {
  const f = await placesEnv();
  f.goTo("home", "blackhole");
  let child;
  try {
    child = await startServe(f);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).status, 200);
    assert.equal(f.spawns().length, 1);
    // SIGSTOP freezes the proxy's timers like a laptop sleep; its clock jumps on wake
    process.kill(child.pid, "SIGSTOP");
    fs.writeFileSync(f.env.FAKE_SSH_DEAD_FILE, String(f.spawns()[0])); // its transport died meanwhile
    await sleep(16_000);
    const from = f.logLength();
    process.kill(child.pid, "SIGCONT");
    assert.ok(await f.waitForLog(/tunnel broken: network changed/, from), "the dead tunnel was restarted");
    const r = await send(f.port, { method: "GET", urlPath: "/v1/models", timeoutMs: 15_000 });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.equal(f.spawns().length, 2, "a fresh ssh after waking");
    assert.match(fs.readFileSync(path.join(f.dir, ".idun-tunnel", "tunnel.log"), "utf8"), /woke from sleep/);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("commands in odd orders keep one proxy and clean state", placesOnly, async () => {
  const f = await placesEnv();
  try {
    const seq = async (args) => {
      const r = await runAsync(args, f.env);
      return { ...r, out: r.stdout + r.stderr };
    };
    assert.match((await seq(["off"])).out, /not running/);
    const r1 = await seq(["restart"]);
    assert.match(r1.out, /not running; starting it/);
    assert.match(r1.out, /Route:\s+direct/);
    const pid1 = Number(/on \(pid (\d+)/.exec(r1.out)[1]);
    const on = await seq(["on"]);
    assert.match(on.out, /already running/);
    assert.match(on.out, new RegExp(`pid ${pid1},.*on-demand`));
    const r2 = await seq(["restart"]);
    const pid2 = Number(/on \(pid (\d+)/.exec(r2.out)[1]);
    assert.notEqual(pid2, pid1);
    assert.equal(alive(pid1), false, "old proxy is gone");
    assert.match((await runAsync(["models"], { ...f.env, IDUN_API_KEY: "sk-test" })).stdout, /direct-model/);
    assert.equal((await seq(["off"])).status, 0);
    assert.match((await seq(["off"])).out, /not running/);
    assert.match((await seq(["status"])).out, /IDUN proxy:\s+off/);
    const left = fs.readdirSync(path.join(f.dir, ".idun-tunnel")).filter((n) => n.includes(f.port));
    assert.deepEqual(left, [], "no pid or run files left behind");
  } finally {
    f.close();
    cleanup(f);
  }
});

test("a healthy stream keeps running when only an address is added (VPN, Tailscale, Docker)", placesOnly, async () => {
  for (const [place, direct, route] of [["campus", "ok", "direct"], ["home", "blackhole", "ssh-tunnel"]]) {
    const f = await placesEnv();
    f.goTo(place, direct);
    let child;
    try {
      child = await startServe(f);
      assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/models" })).headers["x-idun-route"], route);
      const from = f.logLength();
      const stream = send(f.port, { method: "GET", urlPath: "/v1/long", timeoutMs: 15_000 }); // 4.8 s
      await sleep(300);
      f.addAddress(`${place}+tailscale`);
      assert.ok(await f.waitForLog(/network changed/, from), "the proxy noticed the change");
      const done = await stream;
      assert.equal(done.status, 200, `${route}: ${JSON.stringify(done)}`);
      assert.match(done.body, /tick11[\s\S]*\[DONE\]/, `${route}: stream was cut`);
      assert.equal(f.spawns().length, route === "ssh-tunnel" ? 1 : 0, `${route}: ssh was restarted`);
    } finally {
      f.close();
      cleanup(f, child);
    }
  }
});

test("a rejected ssh login stays blocked after a network switch", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("home", "blackhole", "denied");
  let child;
  try {
    child = await startServe(f);
    const first = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(first.status, 503);
    const from = f.logLength();
    f.goTo("hotspot", "refused", "denied");
    assert.ok(await f.waitForLog(/network changed/, from));
    const again = await send(f.port, { method: "GET", urlPath: "/v1/models" });
    assert.equal(again.status, 503);
    assert.ok(Number(again.headers["retry-after"]) > 60, "still the long block for a rejected login");
    assert.match(again.body, /run 'idun restart' to retry now/);
    assert.equal(f.spawns().length, 1, "no new login attempt");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("models reports an answer that breaks off instead of exiting silently", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("campus", "truncated");
  try {
    const r = await runAsync(["models"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /closed before the answer was complete|aborted/);
  } finally {
    f.close();
    cleanup(f);
  }
});

test("models refuses an oversized chunked model list without partial output", placesOnly, async () => {
  const f = await placesEnv();
  try {
    f.goTo("campus", "oversize");
    const r = await runAsync(["models"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /model list.*exceeds/i);
  } finally {
    f.close();
    cleanup(f);
  }
});

test("status keeps its promised output when IDUN sends an unusual error body", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    f.goTo("campus", "odd-error");
    const st = await runAsync(["status"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.equal(st.status, 0, st.stdout + st.stderr);
    assert.match(st.stdout, /^Route: {7}direct$/m);
    assert.match(st.stdout, /^Proxy API: {3}HTTP 503$/m);
    assert.doesNotMatch(st.stdout, /Detail:/);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("upstream responses cannot supply local troubleshooting instructions", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("campus", "fake-tip");
  let child;
  try {
    child = await startServe(f);
    const forged = await runAsync(["status"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.match(forged.stdout, /^Proxy API: +HTTP 503$/m);
    assert.doesNotMatch(forged.stdout, /Detail:|spoofed/);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("OpenCode export follows live revisions without guessing dates or capabilities", async () => {
  const { openCodeModels } = await import("./examples/opencode-models.mjs");
  const family = "deepseek-ai/DeepSeek-V4.1-Flash-";
  const ids = ["1231", "0101", "0101-instant"].map(date => family + date);
  const entries = [...ids, ...ids, family + "0101-other", "unknown/embedding"].map(id => ({ id }));
  const models = openCodeModels(entries);
  assert.deepEqual(Object.keys(models), ids);
  assert.equal(models[ids[0]].reasoning, true);
  assert.match(models[ids[1]].name, /0101$/);
  assert.ok(!models[ids[2]].reasoning);
  assert.deepEqual(Object.keys(openCodeModels([{ id: ids[1] }])), [ids[1]]);
  assert.throws(() => openCodeModels([{ id: "unknown" }]), /No live IDs/);
});

test("OpenCode export honors lower API limits and preserves each revision's own budget", async () => {
  const { openCodeModels } = await import("./examples/opencode-models.mjs");
  const a = "deepseek-ai/DeepSeek-V4.1-Flash-0101";
  const b = "deepseek-ai/DeepSeek-V4.1-Flash-0102";
  const baseline = openCodeModels([{ id: a }])[a].limit;
  const models = openCodeModels([
    { id: a, max_input_tokens: 27306, max_output_tokens: 13653 },
    { id: b, max_input_tokens: 9999999, max_output_tokens: 9999999 },
  ]);
  assert.deepEqual(models[a].limit, { context: 27306, input: 27306, output: 13653 });
  assert.deepEqual(models[b].limit, baseline);
  for (const bad of [0, -1, null, 1.5, "123"]) {
    const entry = { id: a, max_input_tokens: bad, max_output_tokens: bad };
    assert.deepEqual(openCodeModels([entry])[a].limit, baseline);
  }
});

test("models --opencode exports the live revision and caps through the CLI", placesOnly, async () => {
  const f = await placesEnv();
  try {
    f.goTo("campus", "profiles");
    const result = await runAsync(["models", "--opencode"], { ...f.env, IDUN_API_KEY: "sk-test" });
    assert.equal(result.status, 0, result.stderr);
    const models = JSON.parse(result.stdout);
    const id = "deepseek-ai/DeepSeek-V4.1-Flash-0101";
    assert.deepEqual(Object.keys(models), [id]);
    assert.deepEqual(models[id].limit, { input: 12345, context: 12345, output: 1234 });
    assert.match(models[id].name, /0101$/);
  } finally {
    f.close();
    cleanup(f);
  }
});

test("a POST keeps streaming past idle expiry after the upload is complete", echoOnly, async () => {
  const f = echoEnv();
  f.env.IDUN_IDLE_HOURS = "0.0003";
  let child;
  try {
    child = await startServe(f);
    const stream = await send(f.port, { urlPath: "/v1/long", body: "prompt" });
    assert.match(stream.body ?? "", /tick11[\s\S]*\[DONE\]/);
  } finally {
    cleanup(f, child);
  }
});

test("a reset after receipt never replays a POST with an Idempotency-Key", echoOnly, async () => {
  const f = echoEnv();
  f.env.FAKE_UPSTREAM_LOG = path.join(f.dir, "upstream.log");
  let child;
  try {
    child = await startServe(f);
    assert.equal((await get(f.port)).status, 200);
    const r = await send(f.port, { urlPath: "/v1/reset", body: "once", headers: { "Idempotency-Key": "test-id" } });
    assert.equal(r.status, 502);
    const calls = fs.readFileSync(f.env.FAKE_UPSTREAM_LOG, "utf8").split("\n");
    assert.deepEqual(calls.filter(line => line.startsWith("POST ")), ["POST /v1/reset"]);
  } finally {
    cleanup(f, child);
  }
});

if (native) test("a slow models check cannot cancel a busy prompt over working TLS", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/warm" })).status, 200);
    const result = await send(f.port, { urlPath: "/v1/busy", body: "once", timeoutMs: 20_000 });
    assert.ok(f.place.reused);
    assert.equal(f.place.probes, 1);
    assert.equal(f.place.prompts, 1);
    assert.equal(result.status, 200);
    assert.equal(result.body, "done");
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("one stale reused direct socket cannot interrupt a healthy stream", placesOnly, async () => {
  const f = await placesEnv();
  let child;
  try {
    child = await startServe(f);
    const stream = send(f.port, { method: "GET", urlPath: "/v1/longer", timeoutMs: 20_000 });
    for (let i = 0; i < 100 && !f.place.streaming; i++) await sleep(50);
    assert.ok(f.place.streaming);
    assert.equal((await send(f.port, { method: "GET", urlPath: "/v1/warm" })).status, 200);
    f.place.direct = "refused"; // only new connections fail
    const stale = await send(f.port, { urlPath: "/v1/silent", body: "once", timeoutMs: 16_000 });
    assert.ok(f.place.reused, "the silent request must reuse the warm socket");
    assert.equal(stale.status, 502);
    assert.match((await stream).body ?? "", /tick31[\s\S]*\[DONE\]/);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

test("an empty POST with an idempotency key is sent exactly once", echoOnly, async () => {
  const f = echoEnv();
  f.env.FAKE_UPSTREAM_LOG = path.join(f.dir, "calls");
  let child;
  try {
    child = await startServe(f);
    for (const key of ["Idempotency-Key", "X-Idempotency-Key"]) {
      assert.equal((await get(f.port)).status, 200);
      fs.writeFileSync(f.env.FAKE_UPSTREAM_LOG, "");
      const r = await send(f.port, { urlPath: "/v1/reset", headers: { [key]: "test", "content-length": "0" } });
      assert.equal(r.status, 502);
      const calls = fs.readFileSync(f.env.FAKE_UPSTREAM_LOG, "utf8").split("\n");
      assert.deepEqual(calls.filter(line => line.startsWith("POST ")), ["POST /v1/reset"]);
    }
  } finally {
    cleanup(f, child);
  }
});

test("status stops before a slow direct check if stdout is already closed", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("home", "blackhole");
  try {
    const start = Date.now();
    const p = spawn(...command(["status"]), { env: f.env });
    p.stdout.destroy();
    const code = await new Promise(resolve => p.once("close", resolve));
    assert.equal(code, 0);
    assert.ok(Date.now() - start < 2500, "waited for the TLS deadline after a broken pipe");
  } finally {
    f.close();
    cleanup(f);
  }
});

test("a plain HTTP portal on the HTTPS port gives a Wi-Fi sign-in tip", placesOnly, async () => {
  const f = await placesEnv();
  try {
    f.goTo("cafe", "plaintext");
    const st = await runAsync(["status"], f.env);
    assert.match(st.stdout, /Direct API: +unreachable/);
    assert.match(st.stdout, /Tip:.*Wi-Fi sign-in/);
  } finally {
    f.close();
    cleanup(f);
  }
});

test("Expect: 100-continue is acknowledged before a slow route check", placesOnly, async () => {
  const f = await placesEnv();
  f.goTo("home", "blackhole");
  let child;
  try {
    child = await startServe(f);
    const start = Date.now();
    await new Promise((resolve, reject) => {
      const req = http.request({
        host: "127.0.0.1", port: f.port, path: "/v1/upload", method: "POST",
        headers: { Expect: "100-continue", "Content-Length": 1 },
      });
      req.setTimeout(1800, () => req.destroy(new Error("still waiting for Continue")));
      req.on("error", reject);
      req.once("continue", () => { resolve(); req.destroy(); });
      req.flushHeaders();
    });
    assert.ok(Date.now() - start < 2000);
  } finally {
    f.close();
    cleanup(f, child);
  }
});

if (native) {
  test("off leaves an unrelated process alone even if its arguments mention our forward", async () => {
    const f = fakeSshEnv("hold");
    const dir = path.join(f.dir, ".idun-tunnel");
    fs.mkdirSync(dir, { mode: 0o700 });
    const target = `127.0.0.1:${Number(f.port) + 1}:unreachable.invalid:443`;
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 500)", "--",
      "-o", "ExitOnForwardFailure=yes", "-o", "BatchMode=yes", "-L", target, "other"], { env: f.env });
    try {
      const file = path.join(dir, "sshpid-go-" + f.port);
      fs.writeFileSync(file, String(other.pid));
      const result = await runAsync(["off"], f.env);
      assert.equal(result.status, 0);
      assert.ok(alive(other.pid), "unrelated process was stopped");
      assert.ok(!fs.existsSync(file), "stale PID record was not cleared");
    } finally {
      other.kill();
      cleanup(f);
    }
  });

  test("off also cleans up an independently surviving SSH forward", async () => {
    // Windows can terminate descendants along with the proxy. Start a
    // separate fixture to guarantee that this test really has an orphan.
    // Its path must survive the Windows process lookup unchanged.
    const f = fakeSshEnv("hold", "idun SSH Åse-");
    const dir = path.join(f.dir, ".idun-tunnel");
    fs.mkdirSync(dir, { mode: 0o700 });
    const target = `127.0.0.1:${Number(f.port) + 1}:unreachable.invalid:443`;
    const orphan = spawn(process.execPath, [f.env.IDUN_TEST_SSH, "-N", "-o", "BatchMode=yes",
      "-o", "ExitOnForwardFailure=yes", "-L", target, "--", "fake-ntnu"], { env: f.env });
    try {
      for (let i = 0; i < 50 && !f.spawns().length; i++) await sleep(100);
      assert.ok(alive(orphan.pid) && f.spawns()[0] === orphan.pid);
      fs.writeFileSync(path.join(dir, "sshpid-go-" + f.port), String(orphan.pid));
      const result = await runAsync(["off"], f.env);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /leftover SSH tunnel/);
      for (let i = 0; i < 30 && !exitedAlready(orphan); i++) await sleep(100);
      assert.ok(exitedAlready(orphan));
    } finally {
      orphan.kill();
      cleanup(f);
    }
  });
}

if (native) test("upgrade Node to Go and roll back on the same port", placesOnly, async () => {
  const f = await placesEnv();
  const legacy = path.join(path.dirname(fileURLToPath(import.meta.url)), "idun-proxy.mjs");
  const old = (cmd) => spawnSync(process.execPath, [legacy, cmd], { encoding: "utf8", env: f.env, timeout: 15_000 });
  const port = f.port;
  try {
    // Serve the old implementation via its own launcher so we exercise the
    // actual stop command on each side, including the second upgrade.
    for (let i = 0; i < 2; i++) {
      const node = spawn(process.execPath, [legacy, "serve"], { env: f.env, stdio: "ignore" });
      try {
        const pid = path.join(f.dir, ".idun-tunnel", "pid-" + port);
        for (let j = 0; j < 60 && !fs.existsSync(pid); j++) await sleep(100);
        assert.equal(Number(fs.readFileSync(pid, "utf8")), node.pid);
        assert.equal((await get(port)).status, 200);
        const attempt = await runAsync(["on"], f.env);
        assert.equal(attempt.status, 1);
        assert.match(attempt.stderr, /stop the old proxy/i);
        assert.ok(alive(node.pid));
        const stopped = await new Promise(resolve => {
          const p = spawn(process.execPath, [legacy, "off"], { env: f.env });
          p.once("close", resolve);
        });
        assert.equal(stopped, 0);
        assert.ok(exitedAlready(node));
      } finally {
        if (!exitedAlready(node)) node.kill();
      }
      const go = await runAsync(["on"], f.env);
      assert.equal(go.status, 0, go.stderr);
      assert.match(go.stdout, /Code: +current/);
      assert.match(go.stdout, /Proxy API: +OK/);
      assert.match(old("status").stdout, /IDUN proxy: +unknown/);
      assert.equal((await runAsync(["off"], f.env)).status, 0);
    }
  } finally {
    await runAsync(["off"], f.env);
    f.close();
    cleanup(f);
  }
});
