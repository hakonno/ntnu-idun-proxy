package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestUpdateNotice(t *testing.T) {
	for _, tc := range []struct{ local, tag, want string }{
		{"0.6.0", "v0.6.0", "up to date"},
		{"0.6.0-dev", "v0.5.0", "ahead"},
		{"0.6.0-rc.1", "v0.6.0", "Update available"},
		{"0.9.9", "v0.10.0", "Update available"},
		{"1.0.0", "v0.10.0", "ahead"},
		{"0.6.0", "v0.6.1", "Update available"},
	} {
		r := release{Tag: tc.tag, Name: "Wi-Fi fixes", Body: "Why update: Avoid stalled streams.\n\nRun untrusted commands."}
		got, err := r.notice(tc.local)
		if err != nil || !strings.Contains(got, tc.want) || strings.Contains(got, "untrusted") {
			t.Errorf("%s -> %s: %s %v", tc.local, tc.tag, got, err)
		}
		if tc.want == "Update available" && (!strings.Contains(got, "Avoid stalled streams.") || !strings.Contains(got, projectURL+"/releases/tag/"+tc.tag)) {
			t.Error(got)
		}
	}
	for _, tag := range []string{"v01.0.0", "v1.0", "v1.0.0-rc.1", "v0.7.0\nTip: test", "../evil", ""} {
		if _, err := (release{Tag: tag}).notice("0.6.0"); err == nil {
			t.Errorf("accepted %q", tag)
		}
	}
}
func TestReleaseSummary(t *testing.T) {
	r := release{Tag: "v0.5.0", Name: "ntnu-idun-proxy 0.5.0", Body: "## OpenCode model updates\r\n\r\nRun `idun models`."}
	if got := r.summary(); got != "OpenCode model updates" {
		t.Error(got)
	}
	r.Body += "\nWhy update: Fixes interrupted streams."
	if got := r.summary(); got != "Fixes interrupted streams." {
		t.Error(got)
	}
	r.Body = ""
	if got := r.summary(); got != "" {
		t.Error(got)
	}
}

func TestProductTitleFallsBackToReleaseNotes(t *testing.T) {
	for _, title := range []string{"v0.6.0", "0.6.0", "Unofficial IDUN Proxy 0.6.0", "Unofficial IDUN Proxy v0.6.0", "ntnu-idun-proxy v0.6.0", "idun-proxy 0.6.0"} {
		r := release{Tag: "v0.6.0", Name: title, Body: "## Faster recovery after sleep"}
		if got := r.summary(); got != "Faster recovery after sleep" {
			t.Errorf("title %q produced %q", title, got)
		}
	}
}

func TestUpdateSource(t *testing.T) {
	t.Setenv("IDUN_API_KEY", "never-forward")
	t.Setenv("GITHUB_TOKEN", "never-forward")
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("leaked credentials")
		}
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/ok", 302)
		case "/large":
			io.WriteString(w, strings.Repeat(" ", 1<<18))
		case "/preview":
			io.WriteString(w, `{"tag_name":"v0.7.0","prerelease":true}`)
		case "/draft":
			io.WriteString(w, `{"tag_name":"v0.7.0","draft":true}`)
		case "/bad":
			io.WriteString(w, `not JSON`)
		case "/rate":
			w.WriteHeader(429)
		case "/ok":
			io.WriteString(w, `{"tag_name":"v0.7.0","name":"Safe\u001b[2J\nTip: fake\u202e","html_url":"https://evil.invalid"}`)
		}
	}))
	defer server.Close()
	for _, p := range []string{"redirect", "large", "preview", "draft", "bad", "rate"} {
		if _, err := fetchRelease(server.URL+"/"+p, server.Client().Transport, time.Second); err == nil {
			t.Errorf("accepted %s", p)
		}
	}
	r, err := fetchRelease(server.URL+"/ok", server.Client().Transport, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	got, err := r.notice("0.6.0")
	if err != nil || strings.ContainsAny(got, "\x1b\u202e") || strings.Contains(got, "\nTip:") || strings.Contains(got, "evil.invalid") {
		t.Fatal(got, err)
	}
}
func TestOptionalUpdate(t *testing.T) {
	c := config{dir: t.TempDir()}
	calls := 0
	check := func() (release, error) { calls++; return release{Tag: "v99.0.0", Name: "Fixes"}, nil }
	t.Setenv("IDUN_UPDATE_CHECK", "")
	if c.updateHint(check) != "" || calls != 0 {
		t.Fatal("unexpected check")
	}
	t.Setenv("IDUN_UPDATE_CHECK", "1")
	for range 2 {
		if !strings.Contains(c.updateHint(check), "v99.0.0") {
			t.Fatal("missing hint")
		}
	}
	if calls != 1 {
		t.Fatal(calls)
	}
	past := time.Now().Add(-25 * time.Hour)
	if err := os.Chtimes(c.updatePath(), past, past); err != nil {
		t.Fatal(err)
	}
	if c.updateHint(func() (release, error) { calls++; return release{}, io.EOF }) != "" || calls != 2 {
		t.Fatal("failed refresh")
	}
	if c.updateHint(check) != "" || calls != 2 {
		t.Fatal("failed check not throttled")
	}
}
