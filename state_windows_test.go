package main

import (
	"net"
	"os"
	"strings"
	"testing"
	"time"
)

func TestWindowsLoopbackTimeout(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := listener.Addr().String()
	occupied := windowsRefused(addr, os.ErrDeadlineExceeded)
	listener.Close()
	if occupied {
		t.Fatal("a timeout on an occupied port was mistaken for a stopped proxy")
	}
	if !windowsRefused(addr, os.ErrDeadlineExceeded) {
		t.Fatal("a free loopback port was mistaken for an occupied port")
	}
}

func TestPublishDuringWindowsRead(t *testing.T) {
	c := config{dir: t.TempDir(), port: "test", exe: os.Args[0]}
	if err := c.publish("serve", strings.Repeat("a", 64)); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(c.path("owner"))
	if err != nil {
		t.Fatal(err)
	}
	// A reader without FILE_SHARE_DELETE temporarily prevents replacement.
	closed := make(chan struct{})
	go func() { time.Sleep(100 * time.Millisecond); f.Close(); close(closed) }()
	want := strings.Repeat("b", 64)
	err = c.publish("serve", want)
	<-closed
	if err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(c.path("owner")); err != nil || string(got) != want {
		t.Fatal("wrong owner after replacement", err)
	}
}
