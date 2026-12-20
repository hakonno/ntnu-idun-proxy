package main

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type proxy struct {
	*config
	ctx          context.Context
	stop         context.CancelFunc
	mode, secret string
	logMu        sync.Mutex
	// mu protects route selection and lifetime. start serializes SSH launches.
	mu, start           sync.Mutex
	directRoute, tunnel *route
	epoch               uint64
	checked             time.Time
	reachable           bool
	failure             failure
	active              int
	last                time.Time
}
type route struct {
	name, addr string
	transport  *http.Transport
	ctx        context.Context
	cancel     context.CancelFunc
	check      *probe
	ssh        *sshProcess
	verified   bool
	active     int
}
type probe struct {
	connected atomic.Bool
	done      chan struct{}
	ok        bool
	epoch     uint64
}

func newProxy(ctx context.Context, c *config, mode string, stop context.CancelFunc) *proxy {
	var b [32]byte
	rand.Read(b[:])
	p := &proxy{config: c, mode: mode, ctx: ctx, stop: stop, secret: hex.EncodeToString(b[:]), last: time.Now()}
	p.directRoute = p.newRoute("direct", c.direct)
	return p
}
func (p *proxy) log(format string, args ...any) {
	p.logMu.Lock()
	defer p.logMu.Unlock()
	path := filepath.Join(p.dir, "tunnel.log")
	if stat, err := os.Stat(path); err == nil && stat.Size() > 1<<20 {
		os.Rename(path, path+".1")
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err == nil {
		defer f.Close()
		fmt.Fprintln(f, time.Now().UTC().Format(time.RFC3339), fmt.Sprintf(format, args...))
	}
}

func (c *config) transport(addr string) *http.Transport {
	// The dial address changes, never the verified TLS identity or HTTP host.
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	return &http.Transport{
		DialContext:         func(ctx context.Context, _, _ string) (net.Conn, error) { return dialer.DialContext(ctx, "tcp", addr) },
		TLSClientConfig:     &tls.Config{ServerName: c.host, RootCAs: c.roots, MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout: 10 * time.Second, DisableCompression: true,
		MaxIdleConnsPerHost: 10, IdleConnTimeout: 60 * time.Second,
	}
}
func (p *proxy) newRoute(name, addr string) *route {
	ctx, cancel := context.WithCancel(p.ctx)
	return &route{name: name, addr: addr, ctx: ctx, cancel: cancel, transport: p.transport(addr)}
}
func (r *route) close() {
	r.cancel()
	r.transport.CloseIdleConnections()
	if r.ssh != nil {
		r.ssh.stop()
	}
}

// Caller holds mu. A network change invalidates even an in-flight probe.
// All callers share a fresh, keyless TLS check. No redirect is followed.
func (p *proxy) checkLocked(r *route) *probe {
	if r.check != nil && r.check.epoch == p.epoch {
		return r.check
	}
	q := &probe{done: make(chan struct{}), epoch: p.epoch}
	r.check = q
	go func() {
		timeout := 2500 * time.Millisecond
		if r.ssh != nil {
			timeout = 5 * time.Second
		}
		ctx, cancel := context.WithTimeout(r.ctx, timeout)
		defer cancel()
		req, _ := http.NewRequestWithContext(ctx, "GET", "https://"+p.host+"/v1/models", nil)
		tr := p.transport(r.addr)
		// A verified TLS connection can succeed even if /models is overloaded.
		trace := &httptrace.ClientTrace{GotConn: func(httptrace.GotConnInfo) { q.connected.Store(true) }}
		res, err := tr.RoundTrip(req.WithContext(httptrace.WithClientTrace(ctx, trace)))
		if err == nil {
			res.Body.Close()
		}
		tr.CloseIdleConnections()
		p.mu.Lock()
		defer p.mu.Unlock()
		q.ok = err == nil
		if r.check == q {
			r.check = nil
			if p.directRoute == r && p.epoch == q.epoch {
				p.checked = time.Now()
				p.reachable = q.ok
			}
		}
		close(q.done)
	}()
	return q
}

func (p *proxy) directAvailable(ctx context.Context) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	for {
		ttl := time.Minute
		if p.reachable {
			ttl = 30 * time.Second
		} else if p.failure.count > 0 {
			ttl = 5 * time.Second
		}
		if time.Since(p.checked) < ttl {
			return p.reachable
		}
		q := p.checkLocked(p.directRoute)
		if !p.checked.IsZero() && !p.reachable && p.tunnel != nil && p.tunnel.verified {
			return false // refresh in the background while the known route works
		}
		p.mu.Unlock()
		select {
		case <-ctx.Done():
		case <-q.done:
		}
		p.mu.Lock()
		if ctx.Err() != nil || p.ctx.Err() != nil {
			return false
		}
		if p.epoch == q.epoch {
			return q.ok
		}
	}
}

// A single closed keep-alive socket says little about the route. Only
// retire a working route when a fresh check also fails on this network.
func (p *proxy) verify(r *route, reason string) bool {
	p.mu.Lock()
	if r.ctx.Err() != nil {
		p.mu.Unlock()
		return false
	}
	q := p.checkLocked(r)
	p.mu.Unlock()
	<-q.done
	p.mu.Lock()
	defer p.mu.Unlock()
	if q.epoch != p.epoch || q.ok {
		return true
	}
	switch r {
	case p.tunnel:
		p.log("tunnel broken: %s", reason)
		p.closeTunnelLocked()
	case p.directRoute:
		r.close()
		p.directRoute = p.newRoute("direct", p.direct)
	}
	return false
}

func networkSignature() string {
	if fixtures {
		if file := os.Getenv("IDUN_TEST_IPV6_FILE"); file != "" {
			b, _ := os.ReadFile(file)
			ip, _ := netip.ParseAddr(string(b))
			return networkAddress(ip)
		}
		if file := os.Getenv("IDUN_TEST_NETWORK_FILE"); file != "" {
			b, _ := os.ReadFile(file)
			return string(b)
		}
	}
	interfaces, err := net.Interfaces()
	if err != nil {
		return ""
	}
	seen := map[string]bool{}
	var keys []string
	for _, dev := range interfaces {
		if dev.Flags&net.FlagUp == 0 || dev.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := dev.Addrs()
		for _, addr := range addrs {
			prefix, err := netip.ParsePrefix(addr.String())
			if err != nil {
				continue
			}
			ip := prefix.Addr().Unmap()
			if !ip.IsGlobalUnicast() {
				continue
			}
			key := dev.Name + "/" + networkAddress(ip)
			if !seen[key] {
				seen[key] = true
				keys = append(keys, key)
			}
		}
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}
func networkAddress(ip netip.Addr) string {
	if ip.Is6() {
		return netip.PrefixFrom(ip, 64).Masked().String()
	}
	return ip.String()
}

func (p *proxy) change(switched bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.epoch++
	p.checked = time.Time{}
	if switched {
		p.log("network changed: checking connections")
		if !p.failure.permanent {
			p.failure = failure{}
		}
	} else {
		p.log("woke from sleep: checking connections")
	}
	for _, r := range []*route{p.directRoute, p.tunnel} {
		if r == nil {
			continue
		}
		r.transport.CloseIdleConnections()
		if r.active > 0 || r.ssh != nil {
			go p.verify(r, "network changed")
		}
	}
}

func (p *proxy) monitor() {
	network := time.NewTicker(3 * time.Second)
	defer network.Stop()
	idle := time.NewTicker(max(100*time.Millisecond, min(p.idle, time.Minute)))
	defer idle.Stop()
	sig := networkSignature()
	last := time.Now().Unix()
	for {
		select {
		case <-p.ctx.Done():
			return
		case <-network.C:
			now := time.Now().Unix() // wall clock includes laptop sleep
			next := networkSignature()
			if next != sig || now-last > 15 {
				p.change(next != sig)
			}
			sig = next
			last = now
		case <-idle.C:
			p.mu.Lock()
			if p.active == 0 && time.Since(p.last) >= p.idle {
				if p.mode == "proxy" {
					p.closeTunnelLocked()
				} else {
					p.stop()
				}
			}
			p.mu.Unlock()
		}
	}
}
