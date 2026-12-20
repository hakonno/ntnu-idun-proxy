package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/http/httputil"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
)

func localHost(host string) bool {
	if host == "" {
		return true
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	switch strings.ToLower(strings.TrimSuffix(host, ".")) {
	case "localhost", "127.0.0.1", "[::1]", "::1":
		return true
	}
	return false
}

func proxyError(w http.ResponseWriter, status int, route, detail, tip string, retry int) {
	h := w.Header()
	h.Set("Content-Type", "application/json")
	h.Set("X-Idun-Proxy-Error", "1")
	if route != "" {
		h.Set("X-Idun-Route", route)
	}
	if retry > 0 {
		h.Set("Retry-After", strconv.Itoa(retry))
	}
	w.WriteHeader(status)
	message := strings.TrimSpace("idun-proxy: " + detail + " " + tip)
	if strings.Contains(tip, networkTip) {
		message += " When SSH is blocked: https://github.com/hakonno/ntnu-idun-proxy#when-ssh-is-blocked"
	}
	json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{
		"type": "idun_proxy_error", "code": strconv.Itoa(status), "message": message, "detail": detail, "tip": tip,
	}})
}

// Reset the inactivity budget on bytes in either direction. A streamed
// generation may last longer than the idle period.
type clientConn struct{}

type activityBody struct {
	io.ReadCloser
	touch func()
}

func (b activityBody) Read(dst []byte) (int, error) {
	n, err := b.ReadCloser.Read(dst)
	if n > 0 {
		b.touch()
	}
	return n, err
}

func (p *proxy) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if !localHost(req.Host) {
		proxyError(w, 403, "", fmt.Sprintf("refusing request for Host '%s' (only localhost is served)", clean(req.Host)), "", 0)
		return
	}
	if req.URL.Path == control {
		p.control(w, req)
		return
	}
	if req.Method == "CONNECT" || req.Header.Get("Upgrade") != "" {
		proxyError(w, 400, "", "protocol upgrades are not supported", "", 0)
		return
	}
	p.mu.Lock()
	p.active++
	p.last = time.Now()
	p.mu.Unlock()
	ctx, cancel := context.WithCancel(req.Context())
	defer cancel()
	// Expire the socket only when neither uploads nor replies make progress.
	// A fixed upload read deadline would also kill the next streaming reply.
	var expired atomic.Bool
	idle := time.AfterFunc(p.idle, func() {
		if ctx.Err() != nil {
			return
		}
		expired.Store(true)
		cancel()
		if conn, ok := req.Context().Value(clientConn{}).(net.Conn); ok {
			conn.Close()
		}
	})
	defer func() {
		idle.Stop()
		p.mu.Lock()
		p.active--
		if !expired.Load() {
			p.last = time.Now()
		}
		p.mu.Unlock()
	}()
	touch := func() { idle.Reset(p.idle) }
	if strings.EqualFold(req.Header.Get("Expect"), "100-continue") && req.Body != http.NoBody {
		w.WriteHeader(http.StatusContinue)
	}
	if req.Body != http.NoBody {
		req.Body = activityBody{req.Body, touch}
	}
	if err := prepareBody(req); err != nil {
		proxyError(w, 400, "", "incomplete request body", "", 0)
		return
	}

	var r *route
	if p.directAvailable(ctx) {
		p.mu.Lock()
		r = p.directRoute
		p.mu.Unlock()
	} else {
		var f failure
		r, f = p.ensureTunnel(ctx)
		if r == nil {
			detail, wait := f.message()
			proxyError(w, 503, "ssh-tunnel", detail, f.tip, wait)
			return
		}
	}
	if ctx.Err() != nil {
		return
	}
	p.mu.Lock()
	r.active++
	p.mu.Unlock()
	defer func() { p.mu.Lock(); r.active--; p.mu.Unlock() }()
	unhook := context.AfterFunc(r.ctx, cancel)
	defer unhook()

	// A silent reused connection can outlive a hotspot switch with the same IP.
	// Probe once before headers. A slow model alone must never trigger a timeout.
	var reused, answered atomic.Bool
	trace := &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) { reused.Store(info.Reused) }}
	timer := time.AfterFunc(10*time.Second, func() {
		if reused.Load() && !answered.Load() && ctx.Err() == nil {
			// A second connection can fail while an existing stream still
			// works. Only a network change justifies retiring the whole route.
			p.mu.Lock()
			q := p.checkLocked(r)
			p.mu.Unlock()
			<-q.done
			p.mu.Lock()
			if q.epoch == p.epoch && !q.connected.Load() && !answered.Load() {
				cancel()
			}
			p.mu.Unlock()
		}
	})
	defer timer.Stop()

	tr := r.transport
	// Go treats a keyed request with no body as replayable, even with a
	// nil GetBody. Use a fresh connection for this uncommon case so the
	// transport cannot retry on a stale socket. Preserve the key and length.
	if req.ContentLength == 0 && (req.Header.Values("Idempotency-Key") != nil || req.Header.Values("X-Idempotency-Key") != nil) {
		tr = p.transport(r.addr)
		tr.DisableKeepAlives = true
	}
	rp := httputil.ReverseProxy{
		Transport: tr, FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			out := pr.Out
			out.URL.Scheme = "https"
			out.URL.Host = p.host
			out.URL.User = nil
			out.Host = p.host
			out.Header.Del("Expect")
			out.Header.Del("Te")
			out.GetBody = nil // never replay a buffered prompt
		},
		ModifyResponse: func(res *http.Response) error {
			answered.Store(true)
			touch()
			res.Body = activityBody{res.Body, touch}
			res.Header.Set("X-Idun-Route", r.name)
			res.Header.Del("X-Idun-Proxy-Error")
			p.mu.Lock()
			if p.tunnel == r {
				r.verified = true
				p.failure = failure{}
			}
			p.mu.Unlock()
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, err error) {
			if req.Context().Err() != nil {
				return
			}
			p.routeError(r)
			reason := "upstream connection failed"
			if e, ok := err.(net.Error); ok && e.Timeout() {
				reason = "connection timed out"
			}
			proxyError(w, 502, r.name, "upstream error ("+r.name+"): "+reason, "", 0)
		},
	}
	rp.ServeHTTP(w, req.WithContext(httptrace.WithClientTrace(ctx, trace)))
}

func (p *proxy) routeError(r *route) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if r.ctx.Err() != nil {
		return
	}
	p.checked = time.Time{}
	r.transport.CloseIdleConnections()
	if p.tunnel == r {
		if r.verified {
			go p.verify(r, "upstream error")
			return
		}
		p.closeTunnelLocked()
		p.failLocked(failure{detail: "tunnel opened but connecting to IDUN through it failed"})
	}
}
