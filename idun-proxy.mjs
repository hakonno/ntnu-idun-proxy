#!/usr/bin/env node
// Smart local proxy & on-demand SSH tunnel for the NTNU IDUN LLM API (https://llm.hpc.ntnu.no).
//
// Usage: node idun-proxy.mjs on | off | status | models | usage | stats | proxy
//
// Environment variables (optional):
//   IDUN_SSH_HOST   SSH host alias in ~/.ssh/config (default: "ntnu")
//   IDUN_LOCAL_PORT Local HTTP proxy port (default: 18443)
//   IDUN_IDLE_HOURS Auto-close SSH tunnel after N hours idle (default: 3)
//   IDUN_API_KEY    Used only by `status` to verify /v1/models authentication

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SSH_HOST = process.env.IDUN_SSH_HOST || "ntnu";
const REMOTE_HOST = "llm.hpc.ntnu.no";
const LOCAL_HTTP_PORT = Number(process.env.IDUN_LOCAL_PORT || 18443);
const SSH_PORT = LOCAL_HTTP_PORT + 1;
const IDLE_HOURS = Number(process.env.IDUN_IDLE_HOURS || 3);

if (!Number.isInteger(LOCAL_HTTP_PORT) || LOCAL_HTTP_PORT < 1024 || LOCAL_HTTP_PORT > 65534) {
  console.error(`Invalid IDUN_LOCAL_PORT: ${process.env.IDUN_LOCAL_PORT} (must be 1024..65534)`);
  process.exit(1);
}
if (!Number.isFinite(IDLE_HOURS) || IDLE_HOURS <= 0) {
  console.error(`Invalid IDUN_IDLE_HOURS: ${process.env.IDUN_IDLE_HOURS} (must be > 0)`);
  process.exit(1);
}

const stateDir = path.join(os.homedir(), ".idun-tunnel");
const pidFile = path.join(stateDir, `pid-${LOCAL_HTTP_PORT}`);
const logFile = path.join(stateDir, "tunnel.log");
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });

const log = (msg) => fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 });

function isOurProcess(pid) {
  try {
    if (process.platform === "linux") {
      return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("idun-proxy.mjs");
    }
    if (process.platform === "win32") {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
      return out.includes("idun-proxy.mjs");
    }
    const out = execFileSync("ps", ["-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.includes("idun-proxy.mjs");
  } catch {
    return false;
  }
}

function readPid() {
  try {
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    if (!Number.isInteger(pid) || pid <= 0) return null;
    process.kill(pid, 0);
    return isOurProcess(pid) ? pid : null;
  } catch {
    return null;
  }
}

function portOpen(port, host = "127.0.0.1", timeoutMs = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

async function waitForPort(port, ms, shouldAbort = () => false) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (shouldAbort()) return false;
    if (await portOpen(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

function checkDirectApi(timeoutMs = 3500) {
  return new Promise((resolve) => {
    const key = process.env.IDUN_API_KEY;
    const req = https.get(
      {
        host: REMOTE_HOST,
        port: 443,
        path: "/v1/models",
        timeout: timeoutMs,
        headers: key ? { Authorization: `Bearer ${key}` } : {},
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          let n = null;
          try { n = JSON.parse(body).data?.length ?? null; } catch {}
          resolve({ status: res.statusCode, models: n });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ error: e.message }));
  });
}

function checkLocalApi(timeoutMs = 10000) {
  return new Promise((resolve) => {
    const key = process.env.IDUN_API_KEY;
    const req = http.get(
      {
        host: "127.0.0.1",
        port: LOCAL_HTTP_PORT,
        path: "/v1/models",
        timeout: timeoutMs,
        headers: key ? { Authorization: `Bearer ${key}` } : {},
      },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          let n = null;
          try { n = JSON.parse(body).data?.length ?? null; } catch {}
          resolve({
            status: res.statusCode,
            models: n,
            route: res.headers["x-idun-route"] || "unknown",
          });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ error: e.message }));
  });
}

// ---------- smart proxy server ----------
async function serve({ keepAliveProxy = false } = {}) {
  log(`serve start pid=${process.pid} mode=${keepAliveProxy ? "proxy" : "on-demand"}`);

  let sshProc = null;
  let sshStarting = null;
  let lastUse = Date.now();
  let directCache = { ok: false, checkedAt: 0 };

  async function isDirectReachable() {
    if (Date.now() - directCache.checkedAt < 30_000) return directCache.ok;
    const ok = await portOpen(443, REMOTE_HOST, 1500);
    directCache = { ok, checkedAt: Date.now() };
    return ok;
  }

  function stopSsh(why) {
    if (!sshProc) return;
    log(`stopping ssh: ${why}`);
    const p = sshProc;
    sshProc = null;
    try { p.kill(); } catch {}
  }

  async function ensureSshTunnel() {
    if (sshProc && (await portOpen(SSH_PORT, "127.0.0.1", 500))) return true;
    if (sshStarting) return sshStarting;
    sshStarting = (async () => {
      stopSsh("restarting");
      log(`starting ssh tunnel via ${SSH_HOST}`);
      const proc = spawn(
        "ssh",
        [
          "-N",
          "-o", "BatchMode=yes",
          "-o", "StrictHostKeyChecking=accept-new",
          "-o", "ControlMaster=no",
          "-o", "ControlPath=none",
          "-o", "ExitOnForwardFailure=yes",
          "-o", "ServerAliveInterval=30",
          "-o", "ServerAliveCountMax=3",
          "-L", `127.0.0.1:${SSH_PORT}:${REMOTE_HOST}:443`,
          "--",
          SSH_HOST,
        ],
        { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
      );
      sshProc = proc;
      let aborted = false;
      proc.on("error", (e) => {
        aborted = true;
        log(`ssh spawn error: ${e.message}`);
        if (sshProc === proc) sshProc = null;
      });
      proc.stderr.on("data", (d) => log(`ssh: ${d.toString().trim()}`));
      proc.on("exit", (code) => {
        aborted = true;
        log(`ssh exited (${code})`);
        if (sshProc === proc) sshProc = null;
      });
      const ok = await waitForPort(SSH_PORT, 20000, () => aborted);
      if (!ok) stopSsh("failed to open port");
      return ok;
    })();
    try {
      return await sshStarting;
    } finally {
      sshStarting = null;
    }
  }

  const shutdown = (why) => {
    log(`shutdown: ${why}`);
    stopSsh(why);
    try {
      if (fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, "utf8").trim()) === process.pid) {
        fs.unlinkSync(pidFile);
      }
    } catch {}
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  setInterval(() => {
    if (Date.now() - lastUse > IDLE_HOURS * 3600_000) {
      if (keepAliveProxy) stopSsh(`idle for ${IDLE_HOURS}h`);
      else shutdown(`idle for ${IDLE_HOURS}h`);
    }
  }, 60_000).unref();

  const directAgent = new https.Agent({ keepAlive: true });
  const tunnelAgent = new https.Agent({ keepAlive: true, servername: REMOTE_HOST });

  const server = http.createServer(async (req, res) => {
    lastUse = Date.now();
    const useDirect = await isDirectReachable();
    let targetHost = REMOTE_HOST;
    let targetPort = 443;
    let agent = directAgent;
    let route = "direct";

    if (!useDirect) {
      route = "ssh-tunnel";
      const ok = await ensureSshTunnel();
      if (!ok) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`idun-proxy: failed to establish SSH tunnel via ${SSH_HOST}. See ${logFile}\n`);
        return;
      }
      targetHost = "127.0.0.1";
      targetPort = SSH_PORT;
      agent = tunnelAgent;
    }

    const headers = { ...req.headers, host: REMOTE_HOST };
    const up = https.request(
      {
        host: targetHost,
        port: targetPort,
        servername: REMOTE_HOST,
        agent,
        method: req.method,
        path: req.url,
        headers,
      },
      (upRes) => {
        res.writeHead(upRes.statusCode, { ...upRes.headers, "x-idun-route": route });
        upRes.pipe(res);
      },
    );
    up.on("error", (e) => {
      log(`upstream error (${route}): ${e.message}`);
      directCache.checkedAt = 0;
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain" });
        res.end(`idun-proxy upstream error (${route}): ${e.message}\n`);
      } else {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!res.writableEnded) up.destroy();
    });
    req.pipe(up);
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.listen(LOCAL_HTTP_PORT, "127.0.0.1", () => {
    fs.writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
    log(`listening on 127.0.0.1:${LOCAL_HTTP_PORT}`);
  });
  server.on("error", (e) => {
    log(`http server error: ${e.message}`);
    stopSsh(e.message);
    process.exit(1);
  });
}

// ---------- commands ----------
async function on() {
  if (readPid() || (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500))) {
    console.log(`IDUN proxy already running -> http://127.0.0.1:${LOCAL_HTTP_PORT}/v1`);
    return status();
  }
  const self = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [self, "serve"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  process.stdout.write("Starting IDUN smart proxy ... ");
  const ok = await waitForPort(LOCAL_HTTP_PORT, 5000);
  if (!ok) {
    console.log(`failed. See ${logFile}`);
    process.exitCode = 1;
    return;
  }
  console.log("up.");
  await status();
}

function off() {
  const pid = readPid();
  if (!pid) return console.log("IDUN proxy is not running.");
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {}
  try { fs.unlinkSync(pidFile); } catch {}
  console.log("IDUN proxy stopped.");
}

async function status() {
  const pid = readPid();
  const listening = await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500);

  if (!listening) {
    const d = await checkDirectApi();
    console.log("IDUN proxy:  off");
    if (d.status === 200) {
      console.log(`Direct API:  OK (${d.models} models, on NTNU network/VPN)`);
      console.log(`Tip:         Run 'idun on' so local tools can connect on 127.0.0.1:${LOCAL_HTTP_PORT}.`);
    } else if (d.status) {
      console.log(`Direct API:  reachable (HTTP ${d.status}${process.env.IDUN_API_KEY ? "" : ", IDUN_API_KEY not set"})`);
    } else {
      console.log(`Direct API:  unreachable (${d.error})`);
      console.log("Tip:         Run 'idun on' to connect via SSH tunnel.");
    }
    return;
  }

  if (!pid) {
    console.log(`IDUN proxy:  unknown process is listening on 127.0.0.1:${LOCAL_HTTP_PORT} (refusing to send IDUN_API_KEY)`);
    console.log("Tip:         Set IDUN_LOCAL_PORT to another port or stop the conflicting process.");
    return;
  }

  const r = await checkLocalApi();
  console.log(`IDUN proxy:  on (pid ${pid}, 127.0.0.1:${LOCAL_HTTP_PORT})`);
  if (r.error) {
    console.log(`Proxy API:   failed (${r.error})`);
  } else if (r.status === 200) {
    console.log(`Route:       ${r.route}`);
    console.log(`Proxy API:   OK (${r.models} models)`);
  } else {
    console.log(`Route:       ${r.route}`);
    console.log(`Proxy API:   HTTP ${r.status}${process.env.IDUN_API_KEY ? "" : " (IDUN_API_KEY not set)"}`);
  }
}

function openUrl(url) {
  if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  console.log(`Opening ${url}`);
}

async function listModels() {
  const key = process.env.IDUN_API_KEY;
  if (!key) {
    console.error("IDUN_API_KEY is not set in this shell.");
    process.exit(1);
  }
  const pid = readPid();
  const listening = pid && (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500));
  const useLocal = Boolean(listening);
  const res = await new Promise((resolve) => {
    const mod = useLocal ? http : https;
    const req = mod.get(
      {
        host: useLocal ? "127.0.0.1" : REMOTE_HOST,
        port: useLocal ? LOCAL_HTTP_PORT : 443,
        path: "/v1/models",
        timeout: 10000,
        headers: { Authorization: `Bearer ${key}` },
      },
      (r) => {
        let body = "";
        r.on("data", (c) => (body += c));
        r.on("end", () => resolve({ status: r.statusCode, body }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ error: e.message }));
  });
  if (res.error) {
    console.error(`Failed to fetch models: ${res.error}. Try running 'idun on' first.`);
    process.exit(1);
  }
  if (res.status !== 200) {
    console.error(`API returned HTTP ${res.status}`);
    process.exit(1);
  }
  const data = JSON.parse(res.body).data || [];
  const ids = data.map((m) => m.id).sort();
  console.log(`Available IDUN models (${ids.length}):`);
  for (const id of ids) console.log(`  ${id}`);
}

const cmd = process.argv[2] || "status";
if (cmd === "serve") serve({ keepAliveProxy: false });
else if (cmd === "proxy") serve({ keepAliveProxy: true });
else if (cmd === "on") on();
else if (cmd === "off") off();
else if (cmd === "status") status();
else if (cmd === "models") listModels();
else if (cmd === "usage" || cmd === "dashboard") openUrl("https://ai.hpc.ntnu.no/api-key/dashboard");
else if (cmd === "stats") openUrl("https://ai.hpc.ntnu.no/stats");
else console.log("Usage: idun on | off | status | models | usage | stats | proxy");
