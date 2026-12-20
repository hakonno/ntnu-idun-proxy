// Exercise an unmodified binary without contacting IDUN, SSH or GitHub.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const exe = path.resolve(process.argv[2]);
let port;
do {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  port = server.address().port;
  await new Promise(resolve => server.close(resolve));
} while (port === 65535); // The tunnel reserves port + 1.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "IDUN test å-"));
const env = {
  ...process.env, HOME: home, USERPROFILE: home, IDUN_LOCAL_PORT: String(port),
  IDUN_API_KEY: "", IDUN_API_KEY_FILE: "", IDUN_UPDATE_CHECK: "0", IDUN_IDLE_HOURS: "3",
};
function cli(...args) {
  const result = spawnSync(exe, args, { env, encoding: "utf8", timeout: 15000 });
  if (result.error) throw result.error;
  return result;
}

try {
  assert.equal(cli("--fixture-check").status, 2, "expected a production build");
  assert.match(cli("help").stdout, /Unofficial IDUN Proxy .*independent of NTNU/);
  const version = cli("--version").stdout.trim();
  assert.match(version, /^idun-proxy \d+\.\d+\.\d+/);
  // Never issue a model request. Only exercise the local service controls.
  const child = spawn(exe, ["proxy"], { env, stdio: "inherit", timeout: 45000 });
  const exit = once(child, "close");
  try {
    const state = path.join(home, ".idun-tunnel");
    const pid = path.join(state, "pid-" + port);
    for (let i = 0; i < 100 && !fs.existsSync(pid) && child.exitCode === null; i++) await sleep(50);
    assert.equal(Number(fs.readFileSync(pid, "utf8")), child.pid);
    const off = cli("off");
    assert.equal(off.status, 1);
    assert.match(off.stderr, /always-on/);
    const stop = cli("off", "--force");
    assert.equal(stop.status, 0, stop.stderr);
    assert.equal((await exit)[0], 0);
    for (const file of ["pid-" + port, "owner-" + port, "run-" + port + ".json"]) {
      assert.equal(fs.existsSync(path.join(state, file)), false, file + " left behind");
    }
    console.log(version, process.platform, process.arch, "passed production service checks");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
