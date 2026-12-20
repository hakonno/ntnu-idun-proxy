// Command idun forwards a local OpenAI-compatible endpoint to the NTNU gateway.
package main

import (
	"crypto/x509"
	"errors"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var version = "0.6.0"

const usage = "Usage: idun on | off [--force] | restart | status | models [--opencode] | usage | stats | update | proxy | help | --version"
const state = ".idun-tunnel"

type config struct {
	home, dir, port, local, forward, host, direct, sshHost, exe string
	idle                                                        time.Duration
	roots                                                       *x509.CertPool
}

func env(k, fallback string) string {
	if s := os.Getenv(k); s != "" {
		return s
	}
	return fallback
}
func (c *config) path(name string) string { return filepath.Join(c.dir, name+"-"+c.port) }
func configure() (*config, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	port, err := strconv.Atoi(env("IDUN_LOCAL_PORT", "18443"))
	if err != nil || port < 1024 || port > 65534 {
		return nil, errors.New("Invalid IDUN_LOCAL_PORT (must be 1024..65534)")
	}
	h, err := strconv.ParseFloat(env("IDUN_IDLE_HOURS", "3"), 64)
	idle := time.Duration(h * float64(time.Hour))
	if err != nil || math.IsNaN(h) || h >= float64(math.MaxInt64)/float64(time.Hour) || idle <= 0 {
		return nil, errors.New("Invalid IDUN_IDLE_HOURS (must be positive)")
	}
	c := &config{home: home, dir: filepath.Join(home, state), exe: exe, port: strconv.Itoa(port), idle: idle, sshHost: env("IDUN_SSH_HOST", "ntnu"), host: "llm.hpc.ntnu.no"}
	c.local = "127.0.0.1:" + c.port
	c.forward = "127.0.0.1:" + strconv.Itoa(port+1)
	c.direct = net.JoinHostPort(c.host, "443")
	if fixtures {
		c.host = env("IDUN_TEST_REMOTE_HOST", "unreachable.invalid")
		c.direct = env("IDUN_TEST_DIRECT", "127.0.0.1:1")
		if path := os.Getenv("NODE_EXTRA_CA_CERTS"); path != "" {
			data, err := os.ReadFile(path)
			if err != nil {
				return nil, err
			}
			c.roots = x509.NewCertPool()
			if !c.roots.AppendCertsFromPEM(data) {
				return nil, errors.New("invalid test CA")
			}
		}
	}
	return c, nil
}

func main() {
	quietPipe()
	code, err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		if code == 0 {
			code = 1
		}
	}
	os.Exit(code)
}

func run(args []string) (int, error) {
	cmd := "status"
	if len(args) > 0 {
		cmd, args = args[0], args[1:]
	}
	if fixtures && cmd == "--fixture-check" {
		fmt.Println("idun local fixtures")
		return 0, nil
	}
	if cmd == "update" {
		if len(args) != 0 {
			return 2, errors.New("Usage: idun update (checks GitHub without installing anything)")
		}
		r, err := latestRelease(5 * time.Second)
		if err != nil {
			return 1, fmt.Errorf("Could not check GitHub for updates (%v). See %s/releases", err, projectURL)
		}
		msg, err := r.notice(version)
		if err != nil {
			return 1, err
		}
		fmt.Println(msg)
		return 0, nil
	}
	c, err := configure()
	if err != nil {
		return 1, err
	}
	switch cmd {
	case "help", "-h", "--help":
		fmt.Println(usage)
		fmt.Println(identity)
		fmt.Println("idun update checks GitHub for a stable release. It never installs or restarts anything.")
		fmt.Println(projectURL)
	case "version", "-v", "--version":
		fmt.Println("idun-proxy", version)
	case "serve", "proxy":
		return 0, c.serve(cmd)
	case "off", "on", "restart", "status", "models":
		err := c.client(cmd, args)
		if err == nil && (cmd == "status" || cmd == "on" || cmd == "restart") {
			fmt.Println("Project:    ", identity)
			if st, e := os.Stdout.Stat(); e == nil && st.Mode()&os.ModeCharDevice != 0 {
				if hint := c.updateHint(func() (release, error) { return latestRelease(1500 * time.Millisecond) }); hint != "" {
					fmt.Println(hint)
				}
			}
		}
		return 0, err
	case "usage", "dashboard", "stats":
		addr := "https://ai.hpc.ntnu.no/api-key/dashboard"
		if cmd == "stats" {
			addr = "https://ai.hpc.ntnu.no/stats"
		}
		opener := "xdg-open"
		if runtime.GOOS == "darwin" {
			opener = "open"
		}
		p := exec.Command(opener, addr)
		if runtime.GOOS == "windows" {
			p = exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", addr)
		}
		fmt.Println("Opening", addr)
		return 0, p.Start()
	default:
		return 2, fmt.Errorf("Unknown command '%s'.\n%s", cmd, usage)
	}
	return 0, nil
}

// Keep agent credentials and the CLI's IDUN key separate. SSH_AUTH_SOCK
// must still reach OpenSSH for keys protected by an agent.
func childEnv() []string {
	var out []string
	for _, v := range os.Environ() {
		k, _, _ := strings.Cut(v, "=")
		if !strings.EqualFold(k, "IDUN_API_KEY") && !strings.EqualFold(k, "IDUN_API_KEY_FILE") {
			out = append(out, v)
		}
	}
	return out
}
