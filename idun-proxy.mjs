#!/usr/bin/env node
// Smart local proxy & on-demand SSH tunnel for the NTNU IDUN LLM API (https://llm.hpc.ntnu.no).
//
// Usage: node idun-proxy.mjs on | off [--force] | restart | status | models [--opencode] | usage | stats | proxy | help | --version
//
// Environment variables (optional):
//   IDUN_SSH_HOST   SSH host alias in ~/.ssh/config (default: "ntnu")
//   IDUN_LOCAL_PORT Local HTTP proxy port (default: 18443)
//   IDUN_IDLE_HOURS Auto-close SSH tunnel after N hours idle (default: 3)
//   IDUN_API_KEY    Used only by `status`/`models` to verify /v1/models authentication
//   IDUN_API_KEY_FILE  File holding the key (used when IDUN_API_KEY is unset)
//
// The proxy itself never adds a key: it forwards the client's Authorization header.

import { spawn, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const VERSION = "0.5.1";
const SSH_HOST = process.env.IDUN_SSH_HOST || "ntnu";
// IDUN_TEST_REMOTE_HOST is only for test.mjs (simulates being off campus); not a user setting.
const REMOTE_HOST = process.env.IDUN_TEST_REMOTE_HOST || "llm.hpc.ntnu.no";
// IDUN_TEST_DIRECT ("host:port") is only for test.mjs: where the direct route connects (simulates
// being on campus). TLS is still verified for REMOTE_HOST.
// IDUN_TEST_SSH is only for test.mjs: a fake ssh script, run with node (Windows cannot run a
// script named "ssh" from PATH).
const SSH_COMMAND = process.env.IDUN_TEST_SSH ? [process.execPath, process.env.IDUN_TEST_SSH] : ["ssh"];
const [DIRECT_HOST, DIRECT_PORT] = process.env.IDUN_TEST_DIRECT
  ? [process.env.IDUN_TEST_DIRECT.split(":")[0], Number(process.env.IDUN_TEST_DIRECT.split(":")[1])]
  : [REMOTE_HOST, 443];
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
const sshPidFile = path.join(stateDir, `sshpid-${LOCAL_HTTP_PORT}`);
// Written by the running proxy: which code it runs, so `status` can spot a process that still runs
// code from before a `git pull`.
const runFile = path.join(stateDir, `run-${LOCAL_HTTP_PORT}.json`);
const selfPath = fileURLToPath(import.meta.url);
const logFile = path.join(stateDir, "tunnel.log");
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });

const LOG_MAX_BYTES = 1024 * 1024;
function log(msg) {
  try {
    if (fs.statSync(logFile).size > LOG_MAX_BYTES) fs.renameSync(logFile, `${logFile}.1`);
  } catch {}
  try {
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${msg}\n`, { mode: 0o600 });
  } catch {} // a full disk or a locked file must never take the proxy down
}

function apiKey() {
  const envKey = process.env.IDUN_API_KEY?.trim();
  if (envKey) return envKey;
  const file = process.env.IDUN_API_KEY_FILE;
  if (!file) return "";
  try {
    return fs.readFileSync(file.replace(/^~(?=$|[\\/])/, () => os.homedir()), "utf8").trim();
  } catch {
    return "";
  }
}
const keyHint = () => (process.env.IDUN_API_KEY_FILE ? "IDUN_API_KEY / IDUN_API_KEY_FILE not readable" : "IDUN_API_KEY not set");

// Hop-by-hop headers describe one connection, not the message: never forward them (RFC 9110 7.6.1).
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
function endToEnd(headers) {
  const drop = new Set(HOP_BY_HOP);
  for (const t of String(headers.connection || "").split(",")) drop.add(t.trim().toLowerCase());
  const out = {};
  for (const [k, v] of Object.entries(headers)) if (!drop.has(k.toLowerCase())) out[k] = v;
  return out;
}

// Only answer requests addressed to this machine, so a web page cannot reach the proxy through
// DNS rebinding (http://evil.example resolving to 127.0.0.1).
function isLocalHost(hostHeader) {
  if (!hostHeader) return true; // HTTP/1.0 clients may omit Host
  const name = hostHeader.replace(/:\d+$/, "").replace(/\.$/, "").toLowerCase();
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]";
}

// IDUN rejects `"tools": []` on /v1/chat/completions with HTTP 400 (some agents send it when every
// tool is disabled). The 400 comes from vLLM behind IDUN's LiteLLM gateway: vLLM PR #39780
// (merged 2026-04-16) started rejecting an empty list, and PR #65547 (merged 2026-11-04) accepts
// it again. Until IDUN runs a vLLM with that fix, dropping the empty list (and the tool options that
// are meaningless without tools) gives the same meaning and a working request; afterwards it is
// harmless.
const MAX_REWRITE_BYTES = 4 * 1024 * 1024;
function wantsBodyRewrite(req) {
  return (
    req.method === "POST" &&
    /^\/v1\/chat\/completions\/?(\?|$)/.test(req.url) &&
    /json/i.test(req.headers["content-type"] || "") &&
    !req.headers["content-encoding"] &&
    !(Number(req.headers["content-length"]) > MAX_REWRITE_BYTES)
  );
}
function stripEmptyTools(buf) {
  // Most requests need no rewrite. Escaped property names still need parsing.
  if (!buf.includes('"tools"') && !buf.includes("\\u")) return null;
  try {
    const body = JSON.parse(buf.toString("utf8"));
    if (!body || !Array.isArray(body.tools) || body.tools.length !== 0) return null;
    delete body.tools;
    delete body.tool_choice;
    delete body.parallel_tool_calls;
    return Buffer.from(JSON.stringify(body));
  } catch {
    // A valid document can be too deep to stringify. Forward its original bytes.
    return null;
  }
}
// Resolves with the chunks read; `complete` is false when the body is larger than `limit`
// (the stream is then paused and the rest must be piped after the chunks).
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const detach = () => req.off("data", onData).off("end", onEnd).off("error", onError).off("close", onClose);
    const done = (complete) => {
      detach();
      resolve({ chunks, complete });
    };
    const onData = (c) => {
      chunks.push(c);
      size += c.length;
      if (size > limit) {
        req.pause();
        done(false);
      }
    };
    const onEnd = () => done(true);
    const onError = (e) => {
      detach();
      reject(e);
    };
    const onClose = () => onError(new Error("client closed the request"));
    req.on("data", onData).on("end", onEnd).on("error", onError).on("close", onClose);
  });
}

// SSH failures that retrying cannot fix: wait long so we never hammer NTNU's shared login nodes
// (OpenSSH there penalises repeated failed logins per source IP).
// Only messages after which ssh gives up: they also stop the tunnel start at once (see below).
// Only the final "user@host: Permission denied (publickey)." counts: OpenSSH also says "Permission
// denied" for an unreadable key ("no such identity: ...", "Load key ...") and then tries the next key.
const PERMANENT_SSH_ERROR =
  /Permission denied \(|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|Bad configuration option|Too many authentication failures|Bad owner or permissions on/i;
const PERMANENT_BLOCK_MS = 15 * 60_000;
// Lines after which ssh will never open the tunnel. OpenSSH prefixes its fatal errors with "ssh: ".
// Watching for them matters on Windows, where ssh started by Node prints the error but does not
// exit, so waiting for the process to end would hold every request for the full 20 s.
const FATAL_SSH_LINE =
  /^ssh: |Could not request local forwarding|^Connection closed by|^Connection reset by|^Received disconnect from|^Connection timed out during banner exchange|^kex_exchange_identification/im;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 300_000;
const SSH_CONNECT_ERROR = /connect to (?:host \S+|SSH) port \d+: (?:Operation timed out|Connection timed out|No route to host|(?:Host|Network) is unreachable|Connection refused)/i;
const SSH_HANDSHAKE_ERROR = /(?:connection )?timed out during banner exchange|kex_exchange_identification|connection (?:reset|closed) by/i;
const SSH_DNS_ERROR = /could not resolve hostname|temporary failure in name resolution/i;
const NETWORK_TIP = "Check for a Wi-Fi sign-in page, try a phone hotspot or connect to NTNU VPN.";

function oneLine(text) {
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, 300);
}

// OpenSSH can end with a generic disconnect line, especially with ProxyJump.
function sshFailureReason(stderr, exited) {
  // Keep arbitrary remote banners, user names and key paths out of client responses.
  const permanent = stderr.match(PERMANENT_SSH_ERROR);
  if (permanent) return stderr.match(/Permission denied \([a-z0-9,-]+\)/i)?.[0] ?? permanent[0];
  if (SSH_DNS_ERROR.test(stderr)) return "Could not resolve hostname for SSH";
  const connect = stderr.match(SSH_CONNECT_ERROR);
  if (connect) return "Could not " + connect[0].replace(/host \S+ port/i, "SSH port");
  if (/timed out during banner exchange/i.test(stderr)) return "Connection timed out during banner exchange";
  if (SSH_HANDSHAKE_ERROR.test(stderr)) return "Connection closed by peer during SSH handshake";
  if (stderr.trim()) return "SSH failed before opening the tunnel. See tunnel.log";
  return exited ? "ssh exited before opening the tunnel" : "ssh did not open the tunnel within 20s";
}

function sshTip(reason, permanent, service) {
  if (permanent) {
    const retry = service ? "restart the proxy through its service" : "run 'idun restart'";
    return `Fix the SSH setup (test with: ssh -o BatchMode=yes ${SSH_HOST} echo OK), then ${retry} to retry now.`;
  }
  if (SSH_DNS_ERROR.test(reason)) return "Check the SSH hostname, your internet connection and any Wi-Fi sign-in page.";
  if (SSH_CONNECT_ERROR.test(reason) || SSH_HANDSHAKE_ERROR.test(reason)) {
    const blocked = /port 22: (?:Operation timed out|Connection timed out|No route to host)/i.test(reason);
    return (blocked ? "This network may block SSH (port 22). " : "") + NETWORK_TIP;
  }
  return "";
}

function commandLine(pid) {
  try {
    if (process.platform === "linux") {
      return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ");
    }
    if (process.platform === "win32") {
      return execFileSync(
        "powershell",
        ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`],
        { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
      );
    }
    return execFileSync("ps", ["-ww", "-p", String(pid), "-o", "command="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return "";
  }
}

// Our process runs idun-proxy.mjs, either by name or through a link to it such as
// ~/.local/bin/idun (the command line then shows the link, not the file).
function isOurProcess(pid) {
  const cmd = commandLine(pid);
  if (cmd.includes("idun-proxy.mjs")) return true;
  return cmd.split(/\s+/).some((arg) => {
    const p = arg.replace(/^["']|["']$/g, "");
    if (!path.isAbsolute(p)) return false;
    try {
      return path.basename(fs.realpathSync(p)) === "idun-proxy.mjs";
    } catch {
      return false;
    }
  });
}

function isOurSsh(pid) {
  const cmd = commandLine(pid);
  return /ssh/i.test(cmd) && cmd.includes(`127.0.0.1:${SSH_PORT}:${REMOTE_HOST}:443`);
}

// An ssh child survives a crashed or SIGKILLed proxy. Left alone it keeps a login session open
// on NTNU and makes every new tunnel attempt log in only to fail binding the same local port.
function killOrphanSsh() {
  let pid;
  try {
    pid = Number(fs.readFileSync(sshPidFile, "utf8").trim());
  } catch {
    return null;
  }
  try { fs.unlinkSync(sshPidFile); } catch {}
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !isOurSsh(pid)) return null;
  try {
    process.kill(pid);
    log(`killed orphaned ssh tunnel pid=${pid}`);
    return pid;
  } catch {
    return null;
  }
}

function sendProxyError(res, status, message, retryAfterSec, route, tip = "") {
  if (res.headersSent) return res.destroy();
  const headers = { "content-type": "application/json", "x-idun-proxy-error": "1" };
  if (route) headers["x-idun-route"] = route; // so `status` shows the route that failed
  if (retryAfterSec) headers["retry-after"] = String(retryAfterSec);
  res.writeHead(status, headers);
  const detail = oneLine(message);
  const hint = oneLine(tip);
  const docs = hint.includes(NETWORK_TIP) ? " When SSH is blocked: https://github.com/hakonno/ntnu-idun-proxy#when-ssh-is-blocked" : "";
  const full = `idun-proxy: ${detail}${hint ? " " + hint : ""}${docs}`;
  res.end(`${JSON.stringify({ error: { message: full, type: "idun_proxy_error", code: String(status), detail, tip: hint } })}\n`);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Only ESRCH proves a process is gone; any other error (e.g. EPERM) means it may still exist.
function processGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e.code === "ESRCH";
  }
}

async function waitForExit(pid, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (processGone(pid)) return true;
    await sleep(100);
  }
  return processGone(pid);
}

// Removes a pid-keyed state file only if it still belongs to `pid`: a new instance may own it.
function removeIfOwnedBy(file, pid) {
  try {
    if (Number(fs.readFileSync(file, "utf8").trim()) === pid) fs.unlinkSync(file);
  } catch {}
}

function fileSha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function readRunInfo(pid) {
  try {
    const run = JSON.parse(fs.readFileSync(runFile, "utf8"));
    const valid =
      run?.pid === pid &&
      /^[0-9a-f]{64}$/.test(run.sha256) &&
      typeof run.version === "string" &&
      typeof run.startedAt === "string" &&
      (run.mode === "serve" || run.mode === "proxy");
    return valid ? run : null;
  } catch {
    return null;
  }
}

// "current" / "differs" compare the running code with the file this command runs from;
// "unknown" when the running process left no (valid) run info, e.g. it predates this check.
function codeFreshness(pid) {
  const run = readRunInfo(pid);
  if (!run) return { state: "unknown" };
  let disk;
  try {
    disk = fileSha256(selfPath);
  } catch {
    return { state: "unknown" };
  }
  return { state: run.sha256 === disk ? "current" : "differs", run };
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
    await sleep(250);
  }
  return false;
}

const MAX_MODEL_LIST_BYTES = 4 * 1024 * 1024;
// GET /v1/models directly from IDUN or through the local proxy. Never throws; entries is null when
// the body is not a model list.
function fetchModels({ local, timeoutMs, key = apiKey() }) {
  return new Promise((resolve) => {
    const req = (local ? http : https).get(
      {
        host: local ? "127.0.0.1" : DIRECT_HOST,
        port: local ? LOCAL_HTTP_PORT : DIRECT_PORT,
        servername: local ? undefined : REMOTE_HOST,
        path: "/v1/models",
        headers: { ...(local ? {} : { host: REMOTE_HOST }), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      },
      (res) => {
        let size = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > MAX_MODEL_LIST_BYTES) {
            resolve({ error: "model list exceeds 4 MiB" });
            res.destroy();
            return;
          }
          chunks.push(chunk);
        });
        // A connection that closes mid-answer emits no "end"; without this the CLI would exit 0
        // with no output once nothing else keeps it alive.
        res.on("error", (e) => resolve({ error: e.message }));
        res.on("close", () => {
          if (!res.complete) resolve({ error: "connection closed before the answer was complete" });
        });
        res.on("end", () => {
          let j = null;
          try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
          const entries = Array.isArray(j?.data) ? j.data.filter((m) => typeof m?.id === "string") : null;
          const proxyError = local && res.headers["x-idun-proxy-error"] === "1" && j?.error?.type === "idun_proxy_error" ? j.error : null;
          resolve({
            status: res.statusCode,
            entries,
            models: entries?.length ?? null,
            detail: typeof proxyError?.detail === "string" ? oneLine(proxyError.detail) : null,
            tip: typeof proxyError?.tip === "string" ? oneLine(proxyError.tip) : null,
            // Only these values are promised in AGENTS.md
            route: ["direct", "ssh-tunnel"].includes(res.headers["x-idun-route"]) ? res.headers["x-idun-route"] : "unknown",
          });
        });
      },
    );
    deadline(req, timeoutMs);
    req.on("error", (e) => resolve({ error: e.message }));
  });
}

// A total time limit for a short request. The `timeout` option is an idle timer: a server that
// accepts but stalls the TLS handshake makes it fire only after about twice the time.
function deadline(req, timeoutMs) {
  const timer = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs);
  req.on("close", () => clearTimeout(timer));
}

const NETWORK_CHECK_MS = 3000;
// Use the first 64 bits as a network-change hint. Temporary IPv6 addresses
// usually rotate within this prefix. Expand :: before selecting the four groups.
function ipv6Prefix(address) {
  const [left, right] = address.split("::");
  const start = left.split(":");
  const end = right ? right.split(":") : [];
  const groups = [...start, ...Array(8 - start.length - end.length).fill("0"), ...end];
  return groups.slice(0, 4).map((n) => parseInt(n, 16)).join(":");
}

function networkSignature() {
  const addrs = new Set();
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    for (const a of addresses ?? []) {
      if (a.internal) continue;
      if (a.family === "IPv4" || a.family === 4) addrs.add(name + "/" + a.address);
      // Global unicast and unique local addresses, excluding link-local interfaces.
      else if (/^(?:[23]|f[cd])/i.test(a.address)) addrs.add(name + "/" + ipv6Prefix(a.address));
    }
  }
  let test = "";
  if (process.env.IDUN_TEST_NETWORK_FILE) {
    try { test = fs.readFileSync(process.env.IDUN_TEST_NETWORK_FILE, "utf8"); } catch {}
  }
  return `${[...addrs].sort().join(",")}|${test}`;
}

// True if a fresh HTTPS connection (TLS verified for the given servername) gets any HTTP answer.
// Sends no key: it only proves the path to IDUN works.
function httpsAnswers(options, timeoutMs) {
  return new Promise((resolve) => {
    const req = https.get({ path: "/v1/models", agent: false, ...options }, (res) => {
      res.resume();
      resolve(true);
    });
    deadline(req, timeoutMs);
    req.on("error", () => resolve(false));
  });
}

// Allow for the direct probe, local port cleanup, SSH startup, then the TLS handshake.
const LOCAL_API_TIMEOUT_MS = 40_000;

// ---------- smart proxy server ----------
async function serve({ keepAliveProxy = false } = {}) {
  log(`serve start pid=${process.pid} mode=${keepAliveProxy ? "proxy" : "on-demand"}`);
  let ownSha256 = null;
  try {
    ownSha256 = fileSha256(selfPath); // before listening, so it describes the code actually loaded
  } catch (e) {
    log(`could not hash ${selfPath}: ${e.message}`);
  }

  let sshProc = null;
  let sshStarting = null;
  let lastUse = Date.now();
  let activeRequests = 0;
  let directCache = { ok: false, checkedAt: 0 };
  let netGen = 0; // counts network switches and wakes from sleep
  let directProbe = null;

  // SSH failure bookkeeping (backoff / circuit breaker).
  let sshFails = 0;
  let sshBlockedUntil = 0;
  let sshLastError = "";
  let sshPermanent = false;
  // Each new tunnel gets a generation number so late errors from an old tunnel cannot stop a new one.
  let tunnelGen = 0;
  let tunnelVerified = false; // true once NTNU has answered through the current tunnel
  let tunnelBrokenGen = -1;
  const newTunnelAgent = () => new https.Agent({ keepAlive: true, servername: REMOTE_HOST });
  let tunnelAgent = newTunnelAgent();

  // A real HTTPS request, not just a TCP connect: captive portals and hijacking networks accept
  // TCP on port 443, but only the real gateway completes a TLS handshake verified for REMOTE_HOST.
  // Any HTTP status (normally 401 without a key) proves the direct route works.
  const probeDirect = (timeoutMs = 2500) => httpsAnswers({ host: DIRECT_HOST, port: DIRECT_PORT, servername: REMOTE_HOST, headers: { host: REMOTE_HOST } }, timeoutMs);

  function isDirectReachable({ refresh = false } = {}) {
    // Portal sign-in and VPN activation can restore HTTPS without changing our IP.
    // Only shorten a negative result when SSH also failed. Never bypass SSH backoff.
    const ttl = directCache.ok ? 30_000 : sshFails ? 5_000 : 60_000;
    if (!refresh && Date.now() - directCache.checkedAt < ttl) return directCache.ok;
    const gen = netGen;
    directProbe ??= probeDirect().then((ok) => {
      // A probe started on the previous network must not decide the route on this one
      if (gen !== netGen) return isDirectReachable();
      directCache = { ok, checkedAt: Date.now() };
      directProbe = null;
      return ok;
    });
    // A working tunnel can carry this request while we refresh a negative result.
    if (!refresh && directCache.checkedAt && !directCache.ok && sshProc && tunnelVerified) return false;
    return directProbe;
  }

  function stopSsh(why) {
    if (!sshProc) return;
    log(`stopping ssh: ${why}`);
    const p = sshProc;
    sshProc = null;
    try { p.kill(); } catch {}
    removeIfOwnedBy(sshPidFile, p.pid);
  }

  function recordSshFailure(reason) {
    sshLastError = oneLine(reason || sshLastError || "unknown error");
    sshPermanent = PERMANENT_SSH_ERROR.test(sshLastError);
    sshFails++;
    const wait = sshPermanent
      ? PERMANENT_BLOCK_MS
      : Math.min(BACKOFF_BASE_MS * 2 ** (sshFails - 1), BACKOFF_MAX_MS);
    sshBlockedUntil = Date.now() + wait;
    log(`ssh failure #${sshFails} (${sshPermanent ? "permanent" : "transient"}), next attempt in ${Math.round(wait / 1000)}s: ${sshLastError}`);
  }

  async function ensureSshTunnel() {
    // sshStarting first: while a start is in progress the port may already be open, but the new
    // tunnel generation is not set up yet.
    for (;;) {
      if (sshStarting) return sshStarting;
      const genBefore = tunnelGen;
      if (sshProc && (await portOpen(SSH_PORT, "127.0.0.1", 500))) return true;
      // Re-check after the await: another request may have started or finished a tunnel meanwhile.
      if (!sshStarting && tunnelGen === genBefore) break;
    }
    if (Date.now() < sshBlockedUntil) return false;
    const startGen = netGen;
    const starting = (async () => {
      stopSsh("restarting");
      // A just-stopped ssh (ours or an orphan) needs a moment to release the port.
      for (let i = 0; i < 20 && (await portOpen(SSH_PORT, "127.0.0.1", 300)); i++) await sleep(100);
      if (await portOpen(SSH_PORT, "127.0.0.1", 500)) {
        // Spawning ssh now would log in to NTNU only to fail binding the port.
        recordSshFailure(`local port ${SSH_PORT} is already in use by another process (an old ssh tunnel?). Run 'idun off', or set IDUN_LOCAL_PORT to another port`);
        return false;
      }
      log(`starting ssh tunnel via ${SSH_HOST}`);
      const proc = spawn(
        SSH_COMMAND[0],
        [
          ...SSH_COMMAND.slice(1),
          "-N",
          "-o", "BatchMode=yes",
          "-o", "StrictHostKeyChecking=accept-new",
          "-o", "ConnectTimeout=10",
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
      if (proc.pid) {
        try { fs.writeFileSync(sshPidFile, String(proc.pid), { mode: 0o600 }); } catch {}
      }
      let aborted = false;
      let stderrTail = "";
      let spawnError = "";
      proc.on("error", (e) => {
        aborted = true;
        spawnError = `cannot run ssh: ${e.message}`;
        log(`ssh spawn error: ${e.message}`);
        if (sshProc === proc) sshProc = null;
      });
      proc.stderr.on("data", (d) => {
        const text = d.toString().trim();
        if (!text) return;
        log(`ssh stderr: ${text}`);
        stderrTail = (stderrTail + d.toString()).slice(-4096); // raw, so a line split across chunks stays whole
        if (FATAL_SSH_LINE.test(stderrTail) || PERMANENT_SSH_ERROR.test(stderrTail)) aborted = true;
      });
      // "close" (not "exit"): it fires only after all stderr output has been read.
      proc.on("close", () => {
        aborted = true;
      });
      proc.on("exit", (code) => {
        log(`ssh exited (${code})`);
        if (sshProc === proc) sshProc = null;
        removeIfOwnedBy(sshPidFile, proc.pid);
      });
      const ok = await waitForPort(SSH_PORT, 20000, () => aborted);
      if (!ok) {
        stopSsh("failed to open port");
        // Prefer the line that explains a permanent failure: OpenSSH often prints it before a
        // generic "Disconnected from ..." line.
        const reason = spawnError || sshFailureReason(stderrTail, aborted);
        // Started on the previous network: no reason to hold back the next attempt (but a
        // rejected login counts anywhere)
        if (startGen === netGen || PERMANENT_SSH_ERROR.test(reason)) recordSshFailure(reason);
        return false;
      }
      tunnelGen++;
      tunnelVerified = false;
      return true;
    })();
    sshStarting = starting;
    try {
      return await starting;
    } finally {
      if (sshStarting === starting) sshStarting = null;
    }
  }

  const shutdown = (why) => {
    log(`shutdown: ${why}`);
    stopSsh(why);
    if (readRunInfo(process.pid)) {
      try { fs.unlinkSync(runFile); } catch {}
    }
    removeIfOwnedBy(pidFile, process.pid);
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));

  const idleMs = IDLE_HOURS * 3600_000;
  setInterval(() => {
    if (activeRequests === 0 && Date.now() - lastUse >= idleMs) {
      if (keepAliveProxy) stopSsh(`idle for ${IDLE_HOURS}h`);
      else shutdown(`idle for ${IDLE_HOURS}h`);
    }
  }, Math.max(100, Math.min(idleMs, 60_000))).unref();

  let directAgent = new https.Agent({ keepAlive: true });

  let tunnelCheck = null;
  let tunnelCheckGen = -1;
  function checkTunnel(timeoutMs = 5000) {
    if (tunnelCheck && tunnelCheckGen === tunnelGen) return tunnelCheck;
    tunnelCheckGen = tunnelGen;
    const check = httpsAnswers(
      { host: "127.0.0.1", port: SSH_PORT, servername: REMOTE_HOST, headers: { host: REMOTE_HOST } },
      timeoutMs,
    ).finally(() => {
      if (tunnelCheck === check) tunnelCheck = null;
    });
    tunnelCheck = check;
    return check;
  }

  function breakTunnel(gen, why, { countFailure = true } = {}) {
    if (gen !== tunnelGen || tunnelBrokenGen === gen) return;
    tunnelBrokenGen = gen;
    // After sleep/wake or a network switch the local tunnel port still accepts connections while
    // the ssh transport is dead (up to ~90 s until ServerAlive notices). Restart it right away.
    stopSsh(`tunnel broken: ${why}`);
    const old = tunnelAgent;
    tunnelAgent = newTunnelAgent();
    old.destroy();
    // A tunnel that never worked counts as a failed attempt, so a broken path cannot
    // turn into one NTNU login per request.
    if (!tunnelVerified && countFailure) recordSshFailure(`tunnel opened but connecting to ${REMOTE_HOST} through it failed (${why})`);
  }

  // After a network switch (campus <-> home, hotspot) or a wake from sleep, open connections can
  // be dead without any reset arriving: a request on such a socket would hang. But an added
  // address (VPN, Tailscale, Docker) changes nothing for them, and live LLM streams must keep
  // running. So: new requests get fresh connections and a fresh route decision, and open
  // connections are only dropped once a fresh connection over the same route fails.
  let netSignature = networkSignature();
  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now();
    const slept = now - lastTick > NETWORK_CHECK_MS * 5;
    lastTick = now;
    const sig = networkSignature();
    if (sig === netSignature && !slept) return;
    const switched = sig !== netSignature;
    netSignature = sig;
    const gen = ++netGen;
    log(slept ? "woke from sleep: checking connections" : "network changed: checking connections");
    directCache = { ok: false, checkedAt: 0 };
    directProbe = null;
    for (const agent of [directAgent, tunnelAgent]) {
      for (const list of Object.values(agent.freeSockets)) for (const sock of list) sock.destroy();
    }
    if (Object.values(directAgent.sockets).some((l) => l.length)) {
      const agent = directAgent;
      isDirectReachable({ refresh: true }).then((ok) => {
        if (ok || gen !== netGen || agent !== directAgent) return;
        log("direct route is gone: dropping its connections");
        directAgent = new https.Agent({ keepAlive: true });
        agent.destroy();
      });
    }
    if (sshProc && !sshStarting) {
      const tGen = tunnelGen;
      tunnelCheck = null;
      checkTunnel().then((alive) => {
        if (!alive && gen === netGen) breakTunnel(tGen, "network changed", { countFailure: false });
      });
    }
    // A failure on the old network (no DNS, port 22 blocked) says nothing about the new one.
    // A rejected login (permanent) stays blocked: it does not depend on the network.
    if (switched && !sshPermanent) {
      sshFails = 0;
      sshBlockedUntil = 0;
    }
  }, NETWORK_CHECK_MS).unref();

  let loggedToolsRewrite = false;
  const server = http.createServer(async (req, res) => {
    if (!isLocalHost(req.headers.host)) {
      sendProxyError(res, 403, `refusing request for Host '${req.headers.host}' (only localhost is served)`);
      return;
    }
    activeRequests++;
    lastUse = Date.now();
    // Limit inactivity in either direction, not the total lifetime of a stream.
    // Node converts timers above the signed 32-bit range to a single millisecond.
    let idle = false;
    if (idleMs <= 2 ** 31 - 1) {
      res.setTimeout(Math.max(1, idleMs), () => {
        idle = true;
        res.destroy();
      });
    }
    // Track a client that disconnects while we still wait for the route (probe / tunnel start), so
    // an aborted request is never sent to IDUN, where it would hold one of the key's parallel slots.
    let clientGone = false;
    let up = null;
    // ServerResponse closes once on both normal completion and disconnect.
    res.once("close", () => {
      activeRequests--;
      if (!idle) lastUse = Date.now();
      if (!res.writableEnded) {
        clientGone = true;
        up?.destroy();
      }
    });
    // Read small JSON chat bodies first (the client is local, so this is fast) to fix `tools: []`.
    let body = null;
    if (wantsBodyRewrite(req)) {
      try {
        body = await readBody(req, MAX_REWRITE_BYTES);
      } catch {
        return; // client went away
      }
      if (body.complete) {
        const fixed = stripEmptyTools(body.chunks.length === 1 ? body.chunks[0] : Buffer.concat(body.chunks));
        if (fixed) {
          body.chunks = [fixed];
          if (!loggedToolsRewrite) log('removed empty "tools" array from a chat request (IDUN returns 400 for it)');
          loggedToolsRewrite = true;
        }
      }
    }
    const useDirect = await isDirectReachable();
    if (clientGone) return;
    let targetHost = DIRECT_HOST;
    let targetPort = DIRECT_PORT;
    let agent = directAgent;
    let route = "direct";
    let gen = -1;

    if (!useDirect) {
      route = "ssh-tunnel";
      const ok = await ensureSshTunnel();
      if (clientGone) return;
      if (!ok) {
        const retry = Math.max(1, Math.ceil((sshBlockedUntil - Date.now()) / 1000));
        const last = sshLastError ? ` ${sshLastError.replace(/\.+$/, "")}.` : "";
        sendProxyError(
          res,
          503,
          `SSH tunnel unavailable. Retry in ${retry}s.${last}`,
          retry,
          route,
          sshTip(sshLastError, sshPermanent, keepAliveProxy),
        );
        return;
      }
      targetHost = "127.0.0.1";
      targetPort = SSH_PORT;
      agent = tunnelAgent;
      gen = tunnelGen;
    }

    const headers = { ...endToEnd(req.headers), host: REMOTE_HOST };
    if (body?.complete) headers["content-length"] = String(body.chunks.reduce((n, c) => n + c.length, 0));
    else if (req.headers["transfer-encoding"]) headers["transfer-encoding"] = "chunked";
    // Node already answered "100 Continue" to the client; we send the body right away.
    delete headers.expect;
    up = https.request(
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
        if (route === "ssh-tunnel" && gen === tunnelGen && !tunnelVerified) {
          tunnelVerified = true;
          sshFails = 0;
          sshPermanent = false;
          sshLastError = "";
        }
        const responseHeaders = endToEnd(upRes.headers);
        delete responseHeaders["x-idun-proxy-error"];
        res.writeHead(upRes.statusCode, { ...responseHeaders, "x-idun-route": route });
        if (/^text\/event-stream\b/i.test(upRes.headers["content-type"] || "")) res.flushHeaders();
        // pipeline (unlike pipe) also ends the client's response when IDUN or the tunnel drops
        // mid-stream, instead of leaving the client waiting for more SSE data.
        pipeline(upRes, res, () => {});
      },
    );
    // A reused socket can go silent after a network switch with the same IP.
    // Check the path once without credentials. A slow answer alone is fine.
    up.once("socket", (socket) => {
      const reused = up.reusedSocket;
      let waiting = true;
      const timer = setTimeout(async () => {
        if (!reused) return up.destroy(new Error("TLS connection timed out"));
        const alive = route === "direct" ? await isDirectReachable({ refresh: true }) : await checkTunnel();
        if (waiting && !alive) up.destroy(new Error("connection lost before response"));
      }, 10_000);
      const clear = () => {
        waiting = false;
        clearTimeout(timer);
      };
      // An open local SSH port alone doesn't prove TLS can reach IDUN.
      if (!reused) socket.once("secureConnect", clear);
      up.once("response", clear);
      up.once("close", clear);
    });
    up.on("error", (e) => {
      if (clientGone) return;
      log(`upstream error (${route}): ${e.message}`);
      directCache.checkedAt = 0;
      if (route === "ssh-tunnel") {
        const why = e.code || e.message;
        // A tunnel that has worked is only restarted if a fresh connection through it fails too:
        // a single reset (e.g. a reused keep-alive socket closed by the server) must not cut the
        // streams of other clients.
        if (tunnelVerified && gen === tunnelGen) {
          const network = netGen;
          checkTunnel().then((alive) => {
            if (!alive && network === netGen) breakTunnel(gen, `${why}; check through the tunnel failed too`);
          });
        } else breakTunnel(gen, why);
      }
      sendProxyError(res, 502, `upstream error (${route}): ${e.message}`, 0, route);
    });
    if (body) for (const c of body.chunks) up.write(c);
    if (body?.complete) up.end();
    else req.pipe(up);
  });

  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.listen(LOCAL_HTTP_PORT, "127.0.0.1", () => {
    // Only after we own the port: a second instance that fails to bind must not kill the
    // running instance's tunnel.
    // Run info first, then the pid file: a client that sees our pid can also read our run info.
    if (ownSha256) {
      const info = {
        pid: process.pid,
        version: VERSION,
        sha256: ownSha256,
        script: selfPath,
        mode: keepAliveProxy ? "proxy" : "serve",
        startedAt: new Date().toISOString(),
      };
      const tmp = `${runFile}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(tmp, `${JSON.stringify(info)}\n`, { mode: 0o600 });
        fs.renameSync(tmp, runFile);
      } catch (e) {
        log(`could not write ${runFile}: ${e.message}`); // only `status` needs it; keep serving
        try { fs.unlinkSync(tmp); } catch {}
      }
    }
    fs.writeFileSync(pidFile, String(process.pid), { mode: 0o600 });
    // After the pid file: on Windows this can take a second or more (PowerShell)
    killOrphanSsh();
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
  if (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500)) {
    if (!readPid()) {
      console.error(`Failed: an unknown process is listening on 127.0.0.1:${LOCAL_HTTP_PORT}. Stop it or set IDUN_LOCAL_PORT to another port.`);
      process.exitCode = 1;
      return;
    }
    console.log(`IDUN proxy already running -> http://127.0.0.1:${LOCAL_HTTP_PORT}/v1`);
    return status();
  }
  if (!(await startVerified())) return;
  await status();
}

// Starts an on-demand proxy and checks that the process now owning the port is a new IDUN proxy
// (not some other program that took the port meanwhile).
async function startVerified(oldPid = null) {
  if (!(await startDetached())) return false;
  // The port accepts connections a moment before the new process has written its pid file.
  let pid = null;
  for (let i = 0; i < 30; i++) {
    pid = readPid();
    if (pid && pid !== oldPid) break;
    await sleep(100);
  }
  if (!pid || pid === oldPid) {
    console.error(`Failed: no new IDUN proxy owns 127.0.0.1:${LOCAL_HTTP_PORT}. See ${logFile}`);
    process.exitCode = 1;
    return false;
  }
  return true;
}

async function startDetached() {
  const child = spawn(process.execPath, [selfPath, "serve"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  process.stdout.write("Starting IDUN smart proxy ... ");
  const ok = await waitForPort(LOCAL_HTTP_PORT, 15000);
  if (!ok) {
    console.log("failed.");
    console.error(`Failed: the proxy did not start listening on 127.0.0.1:${LOCAL_HTTP_PORT}. See ${logFile}`);
    process.exitCode = 1;
    return false;
  }
  console.log("started.");
  return true;
}

const SERVICE_RESTART_HELP = `This proxy runs in always-on mode ('idun-proxy.mjs proxy'), usually started by a service.
Restart it through that service, so it is not started twice:
  macOS (LaunchAgent): launchctl kickstart -k gui/$(id -u)/<your LaunchAgent label>
  Linux (systemd):     systemctl --user restart idun-proxy
  Windows (task):      schtasks /End /TN "<task name>" then schtasks /Run /TN "<task name>"
If you started it by hand, stop it with 'idun off --force' and start it again the same way.`;

// Restarts an on-demand proxy so it runs the code now on disk (e.g. after a git pull). An
// always-on proxy belongs to a service manager we cannot identify for sure, so it is left alone.
async function restart() {
  const pid = readPid();
  if (!pid) {
    if (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500)) {
      console.error(`Failed: an unknown process is listening on 127.0.0.1:${LOCAL_HTTP_PORT}; not touching it.`);
      process.exitCode = 1;
      return;
    }
    console.log("IDUN proxy is not running; starting it.");
    if (await startVerified()) await status();
    return;
  }
  const mode = runMode(pid);
  if (mode !== "serve") {
    console.error(mode === "proxy" ? SERVICE_RESTART_HELP : `Could not tell how the IDUN proxy (pid ${pid}) was started.\n${SERVICE_RESTART_HELP}`);
    process.exitCode = 1;
    return;
  }
  const stopped = await stopProxy(pid);
  if (!stopped.ok) {
    console.error(`Failed: ${stopped.message}. See ${logFile}`);
    process.exitCode = 1;
    return;
  }
  const other = readPid();
  if (other && other !== pid) {
    console.log(`A new instance is already running (pid ${other}); it was started by something else.`);
    return status();
  }
  if (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500)) {
    console.error(`Failed: 127.0.0.1:${LOCAL_HTTP_PORT} was taken by an unknown process after stopping the proxy.`);
    process.exitCode = 1;
    return;
  }
  if (await startVerified(pid)) await status();
}

// Stops our proxy process and waits until it has really exited, so a following `on` cannot
// see the old instance still holding the port and mistake it for a new one.
// Returns { ok: true } or { ok: false, message }.
async function stopProxy(pid) {
  try {
    if (process.platform === "win32") execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(pid, "SIGTERM");
  } catch {}
  let gone = await waitForExit(pid, 10_000);
  if (!gone && process.platform !== "win32") {
    // Check identity again before SIGKILL: never hard-kill a process that is no longer ours.
    if (!isOurProcess(pid)) return { ok: false, message: `pid ${pid} did not exit and no longer looks like the IDUN proxy; left it alone` };
    try { process.kill(pid, "SIGKILL"); } catch {}
    gone = await waitForExit(pid, 2_000);
    if (gone) killOrphanSsh(); // SIGKILL skips the proxy's own cleanup of its ssh child
  }
  if (!gone) return { ok: false, message: `could not stop the IDUN proxy (pid ${pid})` };
  // taskkill /T ends the ssh child with the proxy but leaves its pid file behind
  if (process.platform === "win32") killOrphanSsh();
  // taskkill /F and SIGKILL skip the proxy's own cleanup of its state files
  removeIfOwnedBy(pidFile, pid);
  if (readRunInfo(pid)) {
    try { fs.unlinkSync(runFile); } catch {}
  }
  return { ok: true };
}

async function off({ force = false } = {}) {
  const pid = readPid();
  if (!pid) {
    console.log("IDUN proxy is not running.");
    const orphan = killOrphanSsh();
    if (orphan) console.log(`Stopped a leftover SSH tunnel (pid ${orphan}).`);
    return;
  }
  // An always-on proxy is normally kept alive by a service (LaunchAgent KeepAlive, systemd
  // Restart=), which starts it again right away: stopping it would only cut running requests.
  if (runMode(pid) === "proxy" && !force) {
    console.error(`The IDUN proxy (pid ${pid}) runs in always-on mode, usually started by a service that would start it again at once.\n${SERVICE_STOP_HELP}`);
    process.exitCode = 1;
    return;
  }
  const r = await stopProxy(pid);
  if (!r.ok) {
    console.error(`Failed: ${r.message}. See ${logFile}`);
    process.exitCode = 1;
    return;
  }
  console.log("IDUN proxy stopped.");
}

const SERVICE_STOP_HELP = `To turn it off, stop that service (it starts again at your next login):
  macOS (LaunchAgent): launchctl bootout gui/$(id -u)/<your LaunchAgent label>
  Linux (systemd):     systemctl --user stop idun-proxy
  Windows (task):      schtasks /End /TN "<task name>"
If you started it by hand, run 'idun off --force'.
You do not need to turn it off on campus: it connects directly there.`;

// How the running proxy was started: from its run info, else from its command line.
function runMode(pid) {
  const run = readRunInfo(pid);
  if (run?.mode === "proxy" || run?.mode === "serve") return run.mode;
  const m = commandLine(pid).trim().match(/\b(proxy|serve)["']?$/);
  return m ? m[1] : null;
}

function restartHint(mode) {
  if (mode === "serve") return "Run 'idun restart'.";
  if (mode === "proxy") return "Restart it through the service that runs it (see README, Updating).";
  return "Restart it the way it was started (see README, Updating).";
}

const modelCount = (n) => (n === null ? "no model list" : `${n} models`);

const PROJECT = "Unofficial IDUN Proxy · Community project by hakonno, independent of NTNU.";
const RELEASES = "https://github.com/hakonno/ntnu-idun-proxy/releases";

async function status() {
  await printStatus();
  console.log("Project:    ", PROJECT);
  if (process.stdout.isTTY) console.log("Updates:     " + RELEASES);
}

async function printStatus() {
  const pid = readPid();
  const listening = await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500);

  if (!listening) {
    console.log("IDUN proxy:  off");
    const d = await fetchModels({ local: false, timeoutMs: 3500 });
    if (d.status === 200) {
      console.log(`Direct API:  OK (${modelCount(d.models)}, on NTNU network/VPN)`);
      console.log(`Tip:         Run 'idun on' so local tools can connect on 127.0.0.1:${LOCAL_HTTP_PORT}.`);
    } else if (d.status) {
      console.log(`Direct API:  reachable (HTTP ${d.status}${apiKey() ? "" : `, ${keyHint()}`})`);
    } else {
      console.log(`Direct API:  unreachable (${oneLine(d.error)})`);
      console.log(/certificate|SSL|TLS|wrong version/i.test(d.error)
        ? "Tip:         Check for a Wi-Fi sign-in page. Do not disable certificate checks."
        : "Tip:         Run 'idun on' to connect via SSH tunnel.");
    }
    return;
  }

  if (!pid) {
    console.log(`IDUN proxy:  unknown process is listening on 127.0.0.1:${LOCAL_HTTP_PORT} (refusing to send IDUN_API_KEY)`);
    console.log("Tip:         Set IDUN_LOCAL_PORT to another port or stop the conflicting process.");
    return;
  }

  const mode = runMode(pid);
  console.log(`IDUN proxy:  on (pid ${pid}, 127.0.0.1:${LOCAL_HTTP_PORT}${{ proxy: ", always-on", serve: ", on-demand" }[mode] || ""})`);
  // Before the API check, so it shows even when the upstream hangs.
  const fresh = codeFreshness(pid);
  if (fresh.state === "current") {
    console.log(`Code:        current (ntnu-idun-proxy ${VERSION}, same as the file on disk)`);
  } else if (fresh.state === "differs") {
    const where = fresh.run.script && fresh.run.script !== selfPath ? ` from ${fresh.run.script}` : "";
    console.log(
      `Code:        OUTDATED: the running ntnu-idun-proxy (${fresh.run.version}${where}, started ${fresh.run.startedAt}) ` +
        `differs from the file on disk (${VERSION}). ${restartHint(mode)}`,
    );
  } else {
    console.log(
      `Code:        unknown (cannot verify which code the running process runs, e.g. it was started by an older version). ${restartHint(mode)}`,
    );
  }
  const r = await fetchModels({ local: true, timeoutMs: LOCAL_API_TIMEOUT_MS });
  if (r.error) {
    console.log(`Proxy API:   failed (${oneLine(r.error)})`);
  } else if (r.status === 200) {
    console.log(`Route:       ${r.route}`);
    console.log(`Proxy API:   OK (${modelCount(r.models)})`);
  } else {
    console.log(`Route:       ${r.route}`);
    console.log(`Proxy API:   HTTP ${r.status}${apiKey() ? "" : ` (${keyHint()})`}`);
    if (r.detail) console.log(`Detail:      ${r.detail}`);
    if (r.tip) console.log(`Tip:         ${r.tip}`);
  }
}

function openUrl(url) {
  if (process.platform === "darwin") spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
  else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
  else spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
  console.log(`Opening ${url}`);
}

async function listModels(format) {
  if (format && format !== "--opencode") {
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const key = apiKey();
  if (!key) {
    console.error(`${keyHint()}. Set IDUN_API_KEY or point IDUN_API_KEY_FILE at a readable key file.`);
    process.exit(1);
  }
  const pid = readPid();
  const listening = pid && (await portOpen(LOCAL_HTTP_PORT, "127.0.0.1", 500));
  const useLocal = Boolean(listening);
  const res = await fetchModels({ local: useLocal, key, timeoutMs: useLocal ? LOCAL_API_TIMEOUT_MS : 10_000 });
  if (res.error) {
    console.error(`Failed to fetch models: ${oneLine(res.error)}.${useLocal ? "" : " Try running 'idun on' first."}`);
    process.exit(1);
  }
  if (res.status !== 200 || !res.entries) {
    console.error(res.status !== 200 ? `API returned HTTP ${res.status}` : "API returned no model list");
    if (res.detail) console.error(`Detail: ${res.detail}`);
    if (res.tip) console.error(`Tip: ${res.tip}`);
    else if (res.status === 401) console.error("Tip: Check the IDUN API key used by this shell.");
    process.exit(1);
  }
  if (format === "--opencode") {
    try {
      const { openCodeModels } = await import("./examples/opencode-models.mjs");
      console.log(JSON.stringify(openCodeModels(res.entries), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
    return;
  }
  const ids = res.entries.map((entry) => entry.id).sort();
  console.log(`Available IDUN models (${ids.length}):`);
  for (const id of ids) console.log(`  ${id}`);
}

const USAGE = "Usage: idun on | off [--force] | restart | status | models [--opencode] | usage | stats | proxy | help | --version";

// `idun status | head -1` closes the pipe early: end quietly instead of crashing with a stack trace
process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(process.exitCode ?? 0); else throw e; });

const cmd = process.argv[2] || "status";
if (cmd === "--version" || cmd === "-v" || cmd === "version") console.log(`idun-proxy ${VERSION}`);
else if (cmd === "serve") serve({ keepAliveProxy: false });
else if (cmd === "proxy") serve({ keepAliveProxy: true });
else if (cmd === "on") on();
else if (cmd === "off") off({ force: process.argv.slice(3).some((a) => a === "--force" || a === "-f") });
else if (cmd === "restart") restart();
else if (cmd === "status") status();
else if (cmd === "models") listModels(process.argv[3]);
else if (cmd === "usage" || cmd === "dashboard") openUrl("https://ai.hpc.ntnu.no/api-key/dashboard");
else if (cmd === "stats") openUrl("https://ai.hpc.ntnu.no/stats");
else if (cmd === "help" || cmd === "--help" || cmd === "-h") console.log([USAGE, PROJECT, RELEASES].join("\n"));
else {
  console.error(`Unknown command '${cmd}'.\n${USAGE}`);
  process.exitCode = 2;
}
