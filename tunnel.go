package main

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type failure struct {
	count       int
	until       time.Time
	permanent   bool
	detail, tip string
}

var permanent = regexp.MustCompile(`(?i)Permission denied \([a-z0-9,-]+\)|Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|Bad configuration option|Too many authentication failures|Bad owner or permissions on`)
var connectError = regexp.MustCompile(`(?i)connect to (?:host \S+|SSH) (port \d+: (?:operation timed out|connection timed out|no route to host|(?:host|network) is unreachable|connection refused))`)
var handshake = regexp.MustCompile(`(?im)^(?:ssh: )?(?:connection (?:closed by|reset by|timed out during banner exchange)|kex_exchange_identification)`)
var fatal = regexp.MustCompile(`(?im)^ssh: |could not request local forwarding|^received disconnect from`)

const networkTip = "Check for a Wi-Fi sign-in page, try a phone hotspot or connect to NTNU VPN."

// Preserve the useful part of a multi-line failure. Never echo arbitrary
// server banners, usernames or private key paths to API clients.
func classify(stderr string, service bool) failure {
	if msg := permanent.FindString(stderr); msg != "" {
		action := "run 'idun restart'"
		if service {
			action = "restart the proxy through its service"
		}
		return failure{permanent: true, detail: msg, tip: "Fix the SSH setup (test with ssh -o BatchMode=yes <your-alias> echo OK), then " + action + " to retry now."}
	}
	lower := strings.ToLower(stderr)
	if strings.Contains(lower, "could not resolve hostname") || strings.Contains(lower, "temporary failure in name resolution") {
		return failure{detail: "Could not resolve hostname for SSH", tip: "Check the SSH alias, internet connection and Wi-Fi sign-in."}
	}
	if m := connectError.FindStringSubmatch(stderr); m != nil {
		tip := networkTip
		if strings.HasPrefix(m[1], "port 22:") && !strings.Contains(lower, "refused") {
			tip = "This network may block SSH (port 22). " + tip
		}
		return failure{detail: "Could not connect to SSH " + m[1], tip: tip}
	}
	if strings.Contains(lower, "timed out during banner exchange") {
		return failure{detail: "Connection timed out during banner exchange", tip: networkTip}
	}
	if handshake.MatchString(stderr) {
		return failure{detail: "Connection closed by peer during SSH handshake", tip: networkTip}
	}
	return failure{detail: "ssh exited before opening the tunnel", tip: "Check your SSH alias and key."}
}
func (p *proxy) failLocked(f failure) {
	f.count = p.failure.count + 1
	delay := min(5*time.Second<<min(f.count-1, 6), 5*time.Minute)
	if f.permanent {
		delay = 15 * time.Minute
	}
	f.until = time.Now().Add(delay)
	p.failure = f
	p.log("SSH failure %d: %s (retry in %s)", f.count, f.detail, delay)
}
func (f failure) message() (string, int) {
	sec := max(1, int(math.Ceil(time.Until(f.until).Seconds())))
	msg := fmt.Sprintf("SSH tunnel unavailable. Retry in %ds.", sec)
	if f.detail != "" {
		msg += " " + strings.TrimSuffix(f.detail, ".") + "."
	}
	return msg, sec
}

type sshProcess struct {
	cmd   *exec.Cmd
	done  chan struct{}
	fatal chan struct{}
	tail  []byte
}

// OpenSSH on Windows may print a fatal error and then never exit. The
// os/exec stderr copier is the only writer. Wait joins it before we read.
func (s *sshProcess) Write(b []byte) (int, error) {
	s.tail = append(s.tail, b...)
	if len(s.tail) > 4096 {
		s.tail = bytes.Clone(s.tail[len(s.tail)-4096:])
	}
	if permanent.Match(s.tail) || fatal.Match(s.tail) || handshake.Match(s.tail) {
		select {
		case s.fatal <- struct{}{}:
		default:
		}
	}
	return len(b), nil
}
func (s *sshProcess) stop() {
	s.cmd.Process.Kill()
	<-s.done
}
func (p *proxy) closeTunnelLocked() {
	if r := p.tunnel; r != nil {
		p.tunnel = nil
		r.close()
		os.Remove(p.path("sshpid-go"))
	}
}
func (p *proxy) closeTunnel() { p.mu.Lock(); defer p.mu.Unlock(); p.closeTunnelLocked() }

func (c *config) forwarding() string { return c.forward + ":" + c.host + ":443" }
func (c *config) orphan() bool {
	file := c.path("sshpid-go")
	b, err := os.ReadFile(file)
	if err != nil {
		return false
	}
	// Never share this record with the old Node command, which could
	// otherwise kill a live Go tunnel when invoked during an upgrade.
	defer os.Remove(file)
	pid, err := strconv.Atoi(strings.TrimSpace(string(b)))
	if err != nil || pid <= 1 || pid == os.Getpid() {
		return false
	}
	exe, line := processInfo(pid)
	name := strings.TrimSuffix(strings.ToLower(filepath.Base(exe)), ".exe")
	match := name == "ssh"
	if fixtures {
		fake := os.Getenv("IDUN_TEST_SSH")
		match = name == "node" && fake != "" && strings.Contains(line, fake)
	}
	// Require both executable identity and the exact forwarding options.
	if !match || !strings.Contains(line, " -N ") || !strings.Contains(line, " -L "+c.forwarding()+" -- ") || !strings.Contains(line, " -o ExitOnForwardFailure=yes ") || !strings.Contains(line, " -o BatchMode=yes ") {
		return false
	}
	proc, err := os.FindProcess(pid)
	if err != nil {
		return false
	}
	defer proc.Release()
	if proc.Kill() != nil {
		return false
	}
	return true
}

func portOpen(addr string) bool {
	conn, err := net.DialTimeout("tcp4", addr, 250*time.Millisecond)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}
func (p *proxy) launch() (*sshProcess, failure) {
	args := []string{"-N"}
	for _, opt := range []string{"BatchMode=yes", "StrictHostKeyChecking=accept-new", "ConnectTimeout=10", "ControlMaster=no", "ControlPath=none", "ExitOnForwardFailure=yes", "ServerAliveInterval=30", "ServerAliveCountMax=3"} {
		args = append(args, "-o", opt)
	}
	args = append(args, "-L", p.forwarding(), "--", p.sshHost)
	cmd := exec.CommandContext(p.ctx, "ssh", args...)
	if fixtures {
		fake := os.Getenv("IDUN_TEST_SSH")
		if fake == "" {
			return nil, failure{detail: "No SSH fixture"}
		}
		cmd = exec.CommandContext(p.ctx, os.Getenv("IDUN_TEST_NODE"), append([]string{fake}, args...)...)
	}
	hideWindow(cmd)
	cmd.Env = childEnv()
	cmd.WaitDelay = time.Second
	s := &sshProcess{cmd: cmd, done: make(chan struct{}), fatal: make(chan struct{}, 1)}
	cmd.Stderr = s
	if err := cmd.Start(); err != nil {
		return nil, failure{detail: "cannot start ssh", tip: "Check that OpenSSH is installed and available on PATH."}
	}
	go func() { cmd.Wait(); close(s.done) }()
	file := p.path("sshpid-go")
	if p.replace(file, []byte(strconv.Itoa(cmd.Process.Pid))) != nil {
		s.stop()
		return nil, failure{detail: "cannot save the SSH process id"}
	}
	deadline := time.NewTimer(20 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(80 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-s.done:
		case <-s.fatal:
		case <-p.ctx.Done():
		case <-deadline.C:
			s.stop()
			os.Remove(file)
			return nil, failure{detail: "ssh did not open the tunnel within 20s", tip: networkTip}
		case <-tick.C:
			if !portOpen(p.forward) {
				continue
			}
			select {
			case <-s.done:
			default:
				return s, failure{}
			}
		}
		s.stop()
		os.Remove(file)
		return nil, classify(string(s.tail), p.mode == "proxy")
	}
}

func (p *proxy) ensureTunnel(ctx context.Context) (*route, failure) {
	// Even when the first client goes away, concurrent clients share one login.
	p.start.Lock()
	defer p.start.Unlock()
	if ctx.Err() != nil || p.ctx.Err() != nil {
		return nil, failure{}
	}
	p.mu.Lock()
	r := p.tunnel
	epoch := p.epoch
	p.mu.Unlock()
	if r != nil {
		ok := portOpen(p.forward)
		p.mu.Lock()
		if p.tunnel == r {
			if ok {
				p.mu.Unlock()
				return r, failure{}
			}
			p.closeTunnelLocked()
		}
		p.mu.Unlock()
	}
	p.mu.Lock()
	f := p.failure
	p.mu.Unlock()
	if time.Now().Before(f.until) {
		return nil, f
	}
	var proc *sshProcess
	if portOpen(p.forward) {
		f = failure{detail: "local SSH port is already in use", tip: "Stop the conflicting process or choose another IDUN_LOCAL_PORT."}
	} else {
		p.log("starting ssh tunnel")
		proc, f = p.launch()
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if proc == nil {
		if epoch == p.epoch || f.permanent {
			p.failLocked(f)
		}
		return nil, p.failure
	}
	r = p.newRoute("ssh-tunnel", p.forward)
	r.ssh = proc
	p.tunnel = r
	return r, failure{}
}
