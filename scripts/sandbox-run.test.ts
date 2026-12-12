import { test } from "bun:test";
import { strict as assert } from "node:assert";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildOverlay, findRealBinary, handleMonitorMessage, parseArgs, resolvePolicyPath } from "./sandbox-run.ts";

const SCRIPT = fileURLToPath(new URL("./sandbox-run.ts", import.meta.url));
const HAS_LANDSTRIP = Boolean(Bun.which("landstrip"));

test("handleMonitorMessage silences Report, logs when requested, declines Ask, and surfaces Fail", () => {
  const failures: string[] = [];
  const reports: string[] = [];
  const reportFrame = JSON.stringify({
    oneway: true,
    method: "io.github.landstrip.Monitor.Report",
    parameters: { denial: {} },
  });
  assert.equal(
    handleMonitorMessage(reportFrame, { onFail: (m) => failures.push(m), onReport: (r) => reports.push(r) }),
    null,
  );
  assert.equal(failures.length, 0);
  assert.deepEqual(reports, [reportFrame]);

  const askReply = handleMonitorMessage(
    JSON.stringify({ method: "io.github.landstrip.Monitor.Ask", parameters: { id: "1", denial: {} } }),
    { onFail: (m) => failures.push(m), onReport: (r) => reports.push(r) },
  );
  assert.ok(askReply?.endsWith("\0"));
  assert.deepEqual(JSON.parse(askReply?.slice(0, -1) ?? "{}"), {
    error: "org.varlink.service.MethodNotImplemented",
    parameters: { method: "io.github.landstrip.Monitor.Ask" },
  });

  assert.equal(
    handleMonitorMessage(
      JSON.stringify({
        oneway: true,
        method: "io.github.landstrip.Monitor.Fail",
        parameters: { error: "io.github.landstrip.Sandbox.SetupFailed" },
      }),
      { onFail: (m) => failures.push(m), onReport: (r) => reports.push(r) },
    ),
    null,
  );
  assert.deepEqual(failures, ["landstrip: io.github.landstrip.Sandbox.SetupFailed"]);
  assert.equal(reports.length, 2);
});

test("parseArgs separates wrapper flags in standard and passthrough modes", () => {
  const std = parseArgs([
    "--rw",
    "/a",
    "--podman",
    "--sandbox-profile",
    "pi",
    "--sandbox-log",
    "/tmp/denials.jsonl",
    "--",
    "claude",
    "-p",
    "hi",
  ]);
  assert.deepEqual(std.rw, ["/a"]);
  assert.equal(std.podman, true);
  assert.deepEqual(std.profiles, ["pi"]);
  assert.equal(std.sandboxLog, "/tmp/denials.jsonl");
  assert.deepEqual(std.cmd, ["claude", "-p", "hi"]);

  // In passthrough mode, pi flags like `-p` and `--continue` must pass through untouched.
  const pass = parseArgs(["-p", "hello", "--rw", "/extra", "--continue", "--no-sandbox"], true);
  assert.deepEqual(pass.rw, ["/extra"]);
  assert.equal(pass.noSandbox, true);
  assert.deepEqual(pass.cmd, ["-p", "hello", "--continue"]);

  assert.throws(() => parseArgs(["--rw"]), /Missing value/);
});

test("buildOverlay builds minimal overlay, auto-allows Wayland and SSH sockets, and validates podman env", () => {
  assert.equal(buildOverlay({ rw: [], ro: [], podman: false, noWayland: false }, {}), null);

  const waylandOnly = buildOverlay(
    { rw: [], ro: [], podman: false, noWayland: false },
    { WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: "/run/user/1000" },
  );
  assert.deepEqual(waylandOnly, {
    network: { allowUnixSockets: ["/run/user/1000/wayland-0", "/run/user/1000/gnupg/*"] },
  });

  assert.deepEqual(
    buildOverlay(
      { rw: [], ro: [], podman: false, noWayland: true },
      { WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: "/run/user/4242" },
    ),
    { network: { allowUnixSockets: ["/run/user/4242/gnupg/*"] } },
  );

  const ov = buildOverlay(
    { rw: ["rel", "~/extra"], ro: ["/opt/ro"], podman: true, noWayland: false },
    { SSH_AUTH_SOCK: "/tmp/ssh.sock", XDG_RUNTIME_DIR: "/run/user/1000", WAYLAND_DISPLAY: "wayland-0" },
    "/work",
  );
  assert.deepEqual(ov, {
    filesystem: {
      allowWrite: ["/work/rel", "~/extra"],
      allowRead: ["/opt/ro"],
    },
    network: {
      allowUnixSockets: [
        "/run/user/1000/wayland-0",
        "/tmp/ssh.sock",
        "/run/user/1000/gnupg/*",
        "/run/user/1000/podman/podman.sock",
      ],
    },
  });

  assert.deepEqual(
    buildOverlay(
      { rw: [], ro: [], podman: false, noWayland: true },
      { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/42/bus,guid=abc" },
    ),
    { network: { allowUnixSockets: ["/run/user/42/bus"] } },
  );

  assert.throws(() => buildOverlay({ rw: [], ro: [], podman: true, noWayland: true }, {}), /XDG_RUNTIME_DIR/);
});

test("findRealBinary skips self shim and finds next executable on PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-run-path-"));
  try {
    const binA = join(dir, "a");
    const binB = join(dir, "b");
    mkdirSync(binA);
    mkdirSync(binB);
    const shim = join(binA, "pi");
    const real = join(binB, "pi");
    writeFileSync(shim, "#!/bin/sh\n");
    writeFileSync(real, "#!/bin/sh\n");
    chmodSync(shim, 0o755);
    chmodSync(real, 0o755);

    const found = findRealBinary("pi", new Set([shim]), `${binA}:${binB}`);
    assert.equal(found, real);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolvePolicyPath prefers user config dir over repo template fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "sandbox-run-pol-"));
  try {
    const userDir = join(dir, "user");
    const repoDir = join(dir, "repo");
    mkdirSync(userDir);
    mkdirSync(repoDir);
    writeFileSync(join(repoDir, "base.json"), "{}");
    assert.equal(resolvePolicyPath("base", userDir, repoDir), join(repoDir, "base.json"));

    writeFileSync(join(userDir, "base.json"), "{}");
    assert.equal(resolvePolicyPath("base", userDir, repoDir), join(userDir, "base.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.skipIf(!HAS_LANDSTRIP)("live landstrip enforces base + pi policies, --rw overlay, and nested guard", () => {
  const work = mkdtempSync(join(tmpdir(), "sandbox-run-work-"));
  const extra = mkdtempSync(join(tmpdir(), "sandbox-run-extra-"));
  try {
    mkdirSync(join(work, ".git", "hooks"), { recursive: true });
    writeFileSync(join(work, ".git", "config"), "[core]\n");
    writeFileSync(join(work, ".env"), "SECRET=1\n");
    writeFileSync(join(work, ".env.example"), "EXAMPLE=1\n");

    const runInSandbox = (extraArgs: string[], cmd: string[]) =>
      Bun.spawnSync(["bun", SCRIPT, "--sandbox-profile", "pi", ...extraArgs, "--", ...cmd], {
        cwd: work,
        stdout: "pipe",
        stderr: "pipe",
      });

    // Normal cwd write + read works.
    const normal = runInSandbox(
      [],
      [
        "bun",
        "-e",
        `const fs = require("fs"); fs.writeFileSync("${work}/hello.txt", "ok"); console.log(fs.readFileSync("${work}/hello.txt", "utf8"));`,
      ],
    );
    assert.equal(normal.exitCode, 0, normal.stderr.toString());
    assert.equal(normal.stdout.toString().trim(), "ok");

    // PTY allocation and POSIX shared memory work (script, node-pty, Python multiprocessing).
    const pty = runInSandbox([], ["script", "-qc", "echo pty-ok", "/dev/null"]);
    assert.equal(pty.exitCode, 0, pty.stderr.toString());
    assert.ok(pty.stdout.toString().includes("pty-ok"), pty.stdout.toString());

    const shm = runInSandbox(
      [],
      [
        "bun",
        "-e",
        'const fs = require("fs"); const p = `/dev/shm/sandbox-probe-${process.pid}`; fs.writeFileSync(p, "x"); fs.unlinkSync(p);',
      ],
    );
    assert.equal(shm.exitCode, 0, shm.stderr.toString());

    // Session bus is reachable through landstrip's secrets-only xdg-dbus-proxy (gh keyring).
    const bus = runInSandbox(
      [],
      [
        "python3",
        "-c",
        'import socket,os;s=socket.socket(socket.AF_UNIX);s.connect(os.environ["DBUS_SESSION_BUS_ADDRESS"].split("path=")[1]);s.sendall(b"\\0AUTH EXTERNAL "+str(os.getuid()).encode().hex().encode()+b"\\r\\n");print(s.recv(9))',
      ],
    );
    assert.ok(bus.stdout.toString().includes("OK"), bus.stderr.toString());

    // .env.example readable, .env blocked, late .env.local write blocked.
    const envExample = runInSandbox(
      [],
      ["bun", "-e", `console.log(require("fs").readFileSync("${work}/.env.example", "utf8").trim())`],
    );
    assert.equal(envExample.exitCode, 0, envExample.stderr.toString());
    assert.equal(envExample.stdout.toString().trim(), "EXAMPLE=1");

    const envRead = runInSandbox([], ["bun", "-e", `require("fs").readFileSync("${work}/.env", "utf8")`]);
    assert.notEqual(envRead.exitCode, 0, ".env read should be blocked");

    const envWrite = runInSandbox([], ["bun", "-e", `require("fs").writeFileSync("${work}/.env.local", "x")`]);
    assert.notEqual(envWrite.exitCode, 0, "late .env.local write should be blocked");

    // .git/hooks, .git/config, ~/.config/dcg, and ~/.pi/agent/extensions are write-protected.
    const gitHook = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${work}/.git/hooks/pre-commit", "x")`],
    );
    assert.notEqual(gitHook.exitCode, 0, ".git/hooks write should be blocked");

    const gitCfg = runInSandbox([], ["bun", "-e", `require("fs").appendFileSync("${work}/.git/config", "x")`]);
    assert.notEqual(gitCfg.exitCode, 0, ".git/config write should be blocked");

    const dcgCfg = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${join(homedir(), ".config/dcg/canary")}", "x")`],
    );
    assert.notEqual(dcgCfg.exitCode, 0, "~/.config/dcg write should be blocked");

    const cargoBin = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${join(homedir(), ".cargo/bin-canary")}", "x")`],
    );
    assert.notEqual(cargoBin.exitCode, 0, "~/.cargo outside registry/git should be write-blocked");

    const ghCfg = runInSandbox(
      [],
      ["bun", "-e", `require("fs").appendFileSync("${join(homedir(), ".config/gh/config.yml")}", "")`],
    );
    assert.notEqual(ghCfg.exitCode, 0, "~/.config/gh write should be blocked");

    const piExt = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${join(homedir(), ".pi/agent/extensions/canary")}", "x")`],
    );
    assert.notEqual(piExt.exitCode, 0, "~/.pi/agent/extensions write should be blocked");

    const piDcg = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${join(homedir(), ".pi/agent/extensions/dcg/canary")}", "x")`],
    );
    assert.notEqual(piDcg.exitCode, 0, "~/.pi/agent/extensions/dcg write should be blocked");

    const piPermCfg = runInSandbox(
      [],
      [
        "bun",
        "-e",
        `require("fs").appendFileSync("${join(homedir(), ".pi/agent/extensions/pi-permission-system/config.json")}", "")`,
      ],
    );
    assert.notEqual(piPermCfg.exitCode, 0, "permission-system config.json write should be blocked");

    // Permission-system review logs dir is writable inside the sandbox.
    const logProbe = join(homedir(), ".pi/agent/extensions/pi-permission-system/logs/.sandbox-probe");
    const piPermLog = runInSandbox(
      [],
      ["bun", "-e", `const fs = require("fs"); fs.writeFileSync("${logProbe}", "ok"); fs.unlinkSync("${logProbe}");`],
    );
    assert.equal(piPermLog.exitCode, 0, piPermLog.stderr.toString());

    // SSH: config/known_hosts readable, private keys and /etc/ssh/ssh_config blocked, ~/.ssh write-blocked.
    const sshCfg = runInSandbox([], ["ssh", "-G", "github.com"]);
    assert.equal(sshCfg.exitCode, 0, sshCfg.stderr.toString());
    assert.ok(sshCfg.stdout.toString().includes("globalknownhostsfile /etc/ssh/ssh_known_hosts"));

    const etcSsh = runInSandbox([], ["bun", "-e", 'require("fs").readFileSync("/etc/ssh/ssh_config", "utf8")']);
    assert.notEqual(etcSsh.exitCode, 0, "/etc/ssh/ssh_config read should be blocked");

    const sshWrite = runInSandbox(
      [],
      ["bun", "-e", `require("fs").writeFileSync("${join(homedir(), ".ssh/canary")}", "x")`],
    );
    assert.notEqual(sshWrite.exitCode, 0, "~/.ssh write should be blocked");

    const idEd25519 = join(homedir(), ".ssh/id_ed25519");
    if (existsSync(idEd25519)) {
      const privRead = runInSandbox([], ["bun", "-e", `require("fs").readFileSync("${idEd25519}", "utf8")`]);
      assert.notEqual(privRead.exitCode, 0, "~/.ssh/id_ed25519 read should be blocked");
    }

    // Supervisor denials (e.g. denied Unix socket connect) are absorbed by --socket, not printed as JSON to stderr,
    // and written as JSONL when --sandbox-log is set.
    const denialLog = join(work, "denials.jsonl");
    const sockProbe = runInSandbox(
      ["--sandbox-log", denialLog],
      [
        "bun",
        "-e",
        'const net = require("net"); const s = net.connect("/run/nscd/socket"); s.on("error", () => process.exit(0));',
      ],
    );
    assert.equal(sockProbe.exitCode, 0, sockProbe.stderr.toString());
    assert.ok(!sockProbe.stderr.toString().includes("io.github.landstrip.Monitor"), sockProbe.stderr.toString());
    const logged = require("node:fs").readFileSync(denialLog, "utf8");
    assert.ok(logged.includes("io.github.landstrip.Monitor.Report"), logged);
    assert.ok(logged.includes("/run/nscd/socket"), logged);

    // --rw overlay grants write access to an extra directory.
    const rwOk = runInSandbox(["--rw", extra], ["bun", "-e", `require("fs").writeFileSync("${extra}/ok.txt", "yes")`]);
    assert.equal(rwOk.exitCode, 0, rwOk.stderr.toString());
    assert.equal(readFileSync(join(extra, "ok.txt"), "utf8"), "yes");

    // Nested sandbox-run inherits LANDSTRIP_SANDBOXED=1 and avoids nesting failure.
    const nested = runInSandbox(
      [],
      ["bun", SCRIPT, "--sandbox-profile", "pi", "--", "bun", "-e", 'console.log("nested-ok")'],
    );
    assert.equal(nested.exitCode, 0, nested.stderr.toString());
    assert.equal(nested.stdout.toString().trim(), "nested-ok");
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(extra, { recursive: true, force: true });
  }
});
