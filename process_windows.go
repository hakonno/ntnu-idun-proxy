package main

import (
	"errors"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
)

func quietPipe() {}
func detached(p *exec.Cmd) {
	const detachedProcess = 0x8
	p.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: detachedProcess | syscall.CREATE_NEW_PROCESS_GROUP}
}
func processInfo(pid int) (exe, args string) {
	// PowerShell 5.1 can encode redirected text using the system code page.
	// Write UTF-8 directly to the pipe without changing the user's console.
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		"$p=Get-CimInstance Win32_Process -Filter 'ProcessId = "+strconv.Itoa(pid)+"'; "+
			"$b=[Text.Encoding]::UTF8.GetBytes($p.ExecutablePath + [Environment]::NewLine + $p.CommandLine); "+
			"[Console]::OpenStandardOutput().Write($b,0,$b.Length)")
	hideWindow(cmd)
	b, err := cmd.Output()
	if err != nil {
		return "", ""
	}
	exe, args, _ = strings.Cut(string(b), "\n")
	return strings.TrimSpace(exe), strings.TrimSpace(args)
}
func running(pid int) bool {
	h, err := syscall.OpenProcess(syscall.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return false
	}
	defer syscall.CloseHandle(h)
	state, err := syscall.WaitForSingleObject(h, 0)
	return err == nil && state == syscall.WAIT_TIMEOUT
}

func windowsRefused(addr string, err error) bool {
	const wsaeconnrefused = syscall.Errno(10061)
	if errors.Is(err, wsaeconnrefused) {
		return true
	}
	// Windows retries closed loopback ports, but a busy listener can also
	// time out. Only report "off" if the port is actually available.
	var timeout interface{ Timeout() bool }
	if !errors.As(err, &timeout) || !timeout.Timeout() {
		return false
	}
	listener, err := net.Listen("tcp4", addr)
	if err != nil {
		return false
	}
	listener.Close()
	return true
}
func hideWindow(cmd *exec.Cmd) { cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true} }
