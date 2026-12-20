# Unofficial IDUN Proxy · Install, switch or roll back

**First installation?** Start with the [quick setup](../README.md#quick-manual-setup). Go is the recommended version. This release contains source code. Keep Gatekeeper, SmartScreen and antivirus protection enabled.

**Already on Node?** You can keep using it. The bundled Node 0.5.1 script receives critical fixes during the transition. There is no automatic migration or deadline. Both versions use the same endpoint, SSH alias, API key settings, core commands and idle timeout.

## Build from this checkout

Extract the [stable release ZIP](https://github.com/hakonno/ntnu-idun-proxy/releases/latest) into a new folder, separate from the existing installation. Use [Go](https://go.dev/dl/) at the version in [go.mod](../go.mod) or newer. Run these commands from the folder containing `go.mod`. The commands below prevent [automatic Go downloads](https://go.dev/doc/toolchain). The explicit output path gives you the short command name. A plain `go install .` uses the [module's last path component](https://pkg.go.dev/cmd/go#hdr-Compile_packages_and_dependencies), `ntnu-idun-proxy`.

```sh
# macOS and Linux
GOTOOLCHAIN=local go version
GOTOOLCHAIN=local go build -trimpath -o ./bin/idun .
./bin/idun --version
```

```powershell
# Windows
$env:GOTOOLCHAIN = "local"  # This PowerShell session only
go version
go build -trimpath -o .\bin\idun.exe .
.\bin\idun.exe --version
```

Only the executable is needed to run the proxy. Off campus, keep your existing OpenSSH client and SSH configuration. The executable includes the OpenCode example profiles. Rebuild after a source update to pick up new profiles. Live model IDs still come directly from IDUN.

## First run

Already using `idun`? [Try the new version on a separate port](#try-it-alongside-node) before changing anything. For a new setup, continue at [step 3](../README.md#quick-manual-setup) with `./bin/idun` or `.\bin\idun.exe`. The executable opens no window and installs no login service.

**Optional shortcut for a new installation.** To run `idun` from any folder, use a directory on your user PATH. First check for other copies with `type -a idun` (macOS/Linux) or `Get-Command idun -All` (PowerShell). If one exists, follow the switch instructions instead.

- **macOS/Linux** — copy `bin/idun` to `~/.local/bin/idun` if that directory is on PATH. Make sure there is no existing file or symlink there.
- **Windows** — copy `bin\idun.exe` to a folder on your user PATH. Check for an existing `idun.cmd` or `idun.exe` first. Open a new terminal after a PATH change.

Run `idun --version` from a different folder. If the command is missing or the version is unexpected, use the explicit path until you have checked PATH and any old shortcuts.

**Local packages built with the packaging script** have a different layout. On Mac keep the `idun` shortcut next to `Unofficial IDUN Proxy`. Point a LaunchAgent at the named executable with a separate `proxy` argument. A plain Go build has a single `idun` file. Keep any earlier Mac app preview intact until you have tested its replacement.

## Try it alongside Node

The examples below use a source build. For a package, replace `./bin/idun` with `./idun` or `.\bin\idun.exe` with `.\idun.exe` in the package folder. Use a different pair of free ports. The first is the local API and the next is reserved for SSH. Run this in a fresh terminal and close it afterwards. The `on` command checks the model list and may open an SSH connection. Run `off` only if you just started this test instance. Leave an existing listener alone.

```sh
# macOS and Linux
IDUN_LOCAL_PORT=19443 ./bin/idun on
IDUN_LOCAL_PORT=19443 ./bin/idun off
```

```powershell
# Windows
$env:IDUN_LOCAL_PORT = "19443"
.\bin\idun.exe on
.\bin\idun.exe off
```

Look for `Code: current`, `Route: direct` or `Route: ssh-tunnel`, and `Proxy API: OK`. An HTTP 401 means the endpoint answered but did not accept a key. A successful status check alone cannot confirm that your app has the right credentials.

## Switch the normal port

1. Record the old command and back up the shortcut and any service definition. Keep the old folder. Finish active replies. In your normal terminal, stop the old on-demand proxy with its original `idun off` or `node idun-proxy.mjs off` in the old folder. If a service runs it, use the service manager below. Wait for the port to be released.
2. Run `./bin/idun on` (Windows `.\bin\idun.exe on`) on the usual port. Check the output as above. Try one short message from your app using its existing settings.
3. Stop the trial with `./bin/idun off` (Windows `.\bin\idun.exe off`) before moving it or starting a service. Keep the executable in a permanent location. Point your shortcut or existing service at it. On Windows check `Get-Command idun -All` for an old `idun.cmd` elsewhere on PATH.
4. Start the permanent copy with `idun on` or through its service. Run `idun --version` and `idun status` to check both the shortcut and the running copy.

**Use the command that started the proxy to stop it.** The new CLI refuses to send your key to an unknown listener, including a running Node proxy. The old Node CLI may report an unknown listener while the new proxy owns the port.

If you see `local SSH port is already in use` after a Node crash, the old tunnel may still be using the next port (normally 18444). Stop the trial Go proxy first. Run `node idun-proxy.mjs off` in the original Node folder with its original port settings to clean up a leftover tunnel. If the port is still occupied, identify the listener before proceeding.

### Existing login services

Keep the original user account, environment (including any custom `IDUN_SSH_HOST` and port) and login schedule. Replace the command in the existing service. Running two services on one port will fail.

Configure `IDUN_LOCAL_PORT` consistently for the service and CLI. If you change it, also update the client URL. A login service may not inherit your terminal settings. Keep the API key out of the service definition. The proxy forwards the client's key.

| Service | Stop, edit and start |
| --- | --- |
| macOS LaunchAgent | Run `launchctl bootout gui/$(id -u)/<label>`. Wait until `launchctl print gui/$(id -u)/<label>` reports no such service and the old listener has released its port. Set `ProgramArguments` to two strings, the absolute executable path and `proxy`. If `Program` is present, update it too. Run `launchctl bootstrap gui/$(id -u) <path-to-plist>`. |
| Linux systemd user unit | Run `systemctl --user stop idun-proxy`. Set `ExecStart=/absolute/path/to/idun proxy`. Run `systemctl --user daemon-reload` and `systemctl --user start idun-proxy`. |
| Windows Task Scheduler | End the task. Set **Program/script** to the absolute path to `idun.exe` and **Add arguments** to `proxy`. Start the task directly, without a shell wrapper. |

Windows can show a console window for an interactive task. Closing it can stop the proxy. Preserve the logon type of a working task. A non-interactive [S4U task](https://learn.microsoft.com/en-us/windows/win32/api/taskschd/ne-taskschd-task_logon_type) stores no password but has network and encrypted-file restrictions. Check access from the task itself before relying on it. If unsure, use `idun on`.

### Update or roll back

1. Run `idun update` to check GitHub. It installs nothing. [Build the new version](#build-from-this-checkout) in a **separate folder** and compare its `--version` with the release tag.
2. Finish active replies. Stop the old copy with its own `off` or through the [service manager](#existing-login-services). Windows can lock a running executable.
3. Save the old executable and put the new one at the same path. If you use a symlink, replace its target and keep the link intact. For a package, replace the whole package directory.
4. Start the proxy as before. Check `idun --version`, `idun status` and one request from your app. `Code: current` compares local files only. It cannot verify a publisher.

**To go back**, stop the new copy through the same command or service that started it. After a crash or forced service stop, run the Go executable’s `off` on its original port to check for a leftover SSH tunnel before returning to Node. Restore the saved executable or the previous shortcut and service definition. Start the old version from its original folder or service and check status. You can reuse the same SSH settings and client credentials.

## Differences worth knowing

- The native proxy validates JSON before removing an empty top-level `tools` array. Ambiguous or malformed input, including duplicate keys, invalid UTF-8 and unpaired surrogates, passes through unchanged. Valid requests keep unrelated fields and large integers byte for byte.
- The executable uses system certificate trust. Node-specific TLS environment variables do not configure the native proxy.
- If a reused connection stays silent for 10 seconds, the proxy checks IDUN without sending your key. Go lets the request continue if a fresh TLS connection succeeds, even when the model list is slow. If that connection fails, you may see HTTP 502 even though IDUN received the prompt. Node can also return 502 when the model list alone is slow.
- A network that blocks both HTTPS to IDUN and SSH still needs a working route such as NTNU VPN. A reply interrupted in transit cannot be resumed by the proxy. Check what your app received before retrying.

## Build the CLI packages

On macOS with Command Line Tools and Go, run `./packaging/build.sh` from the repository root. Output goes to a new `bin/cli-<version>` directory. The script refuses to overwrite it. Pass a version without the leading v for a tagged build. The Mac executable supports Apple silicon and Intel. Windows and Linux each have separate amd64 and arm64 builds.

The Mac build has an ad hoc signature for local validation. Use [Developer ID and notarization](https://support.apple.com/en-us/102445) before offering public Mac downloads. With a legacy [LaunchAgent](https://developer.apple.com/documentation/servicemanagement/updating-helper-executables-from-earlier-versions-of-macos), macOS may display the executable name or the signing organization. The system controls the final label and icon.

Windows [version information](https://learn.microsoft.com/en-us/windows/win32/menurc/versioninfo-resource) and the icon are compiled in with [go-winres v0.3.3](https://github.com/tc-hib/go-winres/tree/v0.3.3) (0BSD, temporary build tool only). Sign the final Windows binary with Authenticode before public distribution. [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) may still warn about an unfamiliar download.

For each stable [GitHub release](https://docs.github.com/en/rest/releases/releases#get-the-latest-release), use a tag such as `v0.6.0` and include one short plain-text line beginning with `Why update: ` in the release notes. Explain the user-visible benefit. The CLI falls back to the release title or the first relevant heading. Drafts and prereleases never trigger a notice. The optional daily interval follows the [GitHub CLI convention](https://cli.github.com/manual/gh_help_environment), with automatic checks disabled by default here.

## Local tests for contributors

Check the production executable on each target OS with Node 22 or 24. This runs the real service on a temporary loopback port with an isolated home directory. It checks the CLI identity, shutdown protection and cleanup without sending a request to IDUN or GitHub. Use the same command for a packaged executable by substituting its path.

```sh
go build -trimpath -o bin/idun-production.exe .
node packaging/check-binary.mjs ./bin/idun-production.exe
```

Use Node 22 or 24 and OpenSSL for the shared integration suite. Run the following in bash or zsh (Git Bash on Windows). The two test builds simulate an upgrade. They use local test servers and a fake SSH program. Never install or distribute a build made with `-tags iduntest`.

```sh
go test ./...
go build -tags iduntest -o bin/idun-test.exe .
go build -tags iduntest -ldflags="-X main.version=0.6.1-next" -o bin/idun-next.exe .
IDUN_TEST_EXE=./bin/idun-test.exe IDUN_TEST_NEXT=./bin/idun-next.exe node --test test.mjs
node --test test.mjs  # Node fallback
```
