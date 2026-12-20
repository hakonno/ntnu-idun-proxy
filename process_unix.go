//go:build !windows

package main

import (
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

func quietPipe()           { signal.Ignore(syscall.SIGPIPE) }
func detached(p *exec.Cmd) { p.SysProcAttr = &syscall.SysProcAttr{Setsid: true} }
func processInfo(pid int) (exe, args string) {
	id := strconv.Itoa(pid)
	if runtime.GOOS == "linux" {
		path := "/proc/" + id
		name, _ := os.Readlink(path + "/exe")
		b, _ := os.ReadFile(path + "/cmdline")
		return name, strings.ReplaceAll(string(b), "\x00", " ")
	}
	read := func(field string) string {
		b, _ := exec.Command("ps", "-ww", "-p", id, "-o", field+"=").Output()
		return strings.TrimSpace(string(b))
	}
	return read("comm"), read("command")
}

func running(pid int) bool {
	if syscall.Kill(pid, 0) != nil {
		return false
	}
	// kill(pid, 0) still succeeds for zombies. In particular, a parent
	// synchronously waiting for "idun off" cannot reap the proxy yet.
	id := strconv.Itoa(pid)
	if runtime.GOOS == "linux" {
		b, _ := os.ReadFile("/proc/" + id + "/status")
		return !strings.Contains(string(b), "\nState:\tZ")
	}
	state, err := exec.Command("ps", "-p", id, "-o", "state=").Output()
	return err != nil || !strings.HasPrefix(strings.TrimSpace(string(state)), "Z")
}

func windowsRefused(string, error) bool { return false }
func hideWindow(*exec.Cmd)              {}
