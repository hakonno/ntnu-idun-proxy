package main

import (
	"bytes"
	"context"
	"crypto/x509"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestProfiles(t *testing.T) {
	const family = "deepseek-ai/DeepSeek-V4.1-Flash-"
	a, b := family+"1231", family+"0101-instant"
	result, err := profiles([]entry{{a, 27306, 13653}, {b, 9999999, 9999999}, {"unknown", 1000, 10}})
	if err != nil || len(result) != 2 {
		t.Fatal(result, err)
	}
	normal := result[a].(map[string]any)
	instant := result[b].(map[string]any)
	if normal["reasoning"] != true || instant["reasoning"] == true || !strings.HasSuffix(instant["name"].(string), "0101") {
		t.Fatal(result)
	}
	if !reflect.DeepEqual(normal["limit"], map[string]any{"input": 27306, "context": 27306, "output": 13653}) {
		t.Fatal(normal)
	}
	if _, err := profiles([]entry{{"unknown", 1, 1}}); err == nil {
		t.Fatal("unknown profile accepted")
	}
	for _, bad := range []any{0.0, -1.0, nil, 1.5, "123"} {
		if capTokens(4096, bad) != 4096 {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestAllEmbeddedProfiles(t *testing.T) {
	var cfg openCodeExample
	if err := json.Unmarshal(example, &cfg); err != nil {
		t.Fatal(err)
	}
	if len(cfg.Provider.IDUN.Models) == 0 {
		t.Fatal("missing IDUN profiles")
	}
	for id, raw := range cfg.Provider.IDUN.Models {
		if _, err := modelProfile(raw, entry{id, 4096, 2048}); err != nil {
			t.Errorf("%s: %v", id, err)
		}
	}
}

func TestInvalidEmbeddedProfile(t *testing.T) {
	const id = "deepseek-ai/DeepSeek-V4.1-Flash-1231"
	for _, raw := range []string{
		`null`,
		`{"name":"model"}`,
		`{"limit":{"input":10,"context":20,"output":5}}`,
		`{"name":"model","limit":{"input":"10","context":20,"output":5}}`,
		`{"name":"model","limit":{"input":10,"context":0,"output":5}}`,
		`{"name":"model","limit":{"input":10,"context":20,"output":1.5}}`,
	} {
		if _, err := modelProfile(json.RawMessage(raw), entry{id, 10, 5}); err == nil {
			t.Errorf("accepted invalid embedded profile %s", raw)
		}
	}
}

func TestOnlyVerifiedLocalServerReceivesCredentials(t *testing.T) {
	var leaked atomic.Bool
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" || r.Header.Get("X-Idun-Stop") != "" {
			leaked.Store(true)
		}
		w.Header().Set("X-Idun-Owner", "123 serve invalid")
		w.WriteHeader(204)
	}))
	defer fake.Close()
	c := config{dir: t.TempDir(), port: "test", local: fake.Listener.Addr().String()}
	if err := os.WriteFile(c.path("owner"), bytes.Repeat([]byte{'b'}, 64), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("IDUN_API_KEY", "fake")
	for _, cmd := range []string{"models", "off", "restart"} {
		if err := c.client(cmd, nil); err == nil {
			t.Fatalf("accepted forged identity for %s", cmd)
		}
	}
	if leaked.Load() {
		t.Fatal("sent credentials to an unknown listener")
	}
}

func TestVerifiedTLSAndNoRedirects(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Host != "example.com" || r.TLS.ServerName != "example.com" {
			t.Error("incorrect upstream authority")
		}
		http.Redirect(w, r, "https://example.com/elsewhere", 302)
	}))
	defer upstream.Close()
	roots := x509.NewCertPool()
	roots.AddCert(upstream.Certificate())
	c := config{host: "example.com", direct: upstream.Listener.Addr().String(), roots: roots}
	if r, err := c.fetch(nil, "fake", time.Second); err != nil || r.status != 302 {
		t.Fatal(r.status, err)
	}
	c.host = "wrong.invalid"
	if _, err := c.fetch(nil, "fake", time.Second); err == nil {
		t.Fatal("accepted wrong hostname")
	}
	c.host = "example.com"
	c.roots = x509.NewCertPool()
	if _, err := c.fetch(nil, "fake", time.Second); err == nil {
		t.Fatal("accepted untrusted issuer")
	}
	if calls.Load() != 1 {
		t.Fatalf("got %d requests", calls.Load())
	}
}

func TestProductionSettings(t *testing.T) {
	if fixtures {
		t.Skip("release build only")
	}
	t.Setenv("IDUN_TEST_REMOTE_HOST", "wrong.invalid")
	t.Setenv("IDUN_TEST_DIRECT", "127.0.0.1:65534")
	t.Setenv("NODE_EXTRA_CA_CERTS", filepath.Join(t.TempDir(), "missing"))
	c, err := configure()
	if err != nil || c.host != "llm.hpc.ntnu.no" || c.direct != "llm.hpc.ntnu.no:443" || c.roots != nil {
		t.Fatal("test override in production", err)
	}
}

func TestUnauthenticatedStop(t *testing.T) {
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	p := newProxy(ctx, &config{}, "proxy", stop)
	w := httptest.NewRecorder()
	p.ServeHTTP(w, httptest.NewRequest("POST", "http://localhost"+control, nil))
	if w.Code != 403 || ctx.Err() != nil {
		t.Fatal("accepted unauthenticated shutdown")
	}
}

func FuzzToolRemoval(f *testing.F) {
	for _, s := range []string{`{"a":1,"tools":[],"b":0}`, `{"tools":[],"tool_choice":null}`, `{"a":{"tools":[]}}`, `{"tools":null}`, `{"to\u006fls":[]}`} {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		out := stripEmptyTools(bytes.Clone(b))
		if bytes.Equal(b, out) {
			return
		}
		var input, output map[string]json.RawMessage
		if json.Unmarshal(b, &input) != nil || json.Unmarshal(out, &output) != nil {
			t.Fatal("invalid rewrite")
		}
		var tools []any
		if json.Unmarshal(input["tools"], &tools) != nil || tools == nil || len(tools) != 0 {
			t.Fatal("rewrote nonempty tools")
		}
		delete(input, "tools")
		delete(input, "tool_choice")
		delete(input, "parallel_tool_calls")
		if !reflect.DeepEqual(input, output) {
			t.Fatal("changed unrelated fields")
		}
	})
}

func TestInvalidIdleHours(t *testing.T) {
	for _, bad := range []string{"Infinity", "+Inf", "NaN", "1e308", "0", "-1"} {
		t.Setenv("IDUN_IDLE_HOURS", bad)
		if _, err := configure(); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}

func TestSSHDiagnostics(t *testing.T) {
	for _, msg := range []string{
		"ssh: kex_exchange_identification: Connection closed by remote host",
		"ssh: connect to SSH port 22: Operation timed out",
	} {
		if !strings.Contains(classify(msg, false).tip, "hotspot") {
			t.Error(msg)
		}
	}
	if text, _ := (failure{}).message(); strings.Contains(text, ". .") {
		t.Fatal(text)
	}
}

func TestChildEnvironment(t *testing.T) {
	t.Setenv("IDUN_API_KEY", "private")
	t.Setenv("IDUN_API_KEY_FILE", "private")
	t.Setenv("SSH_AUTH_SOCK", "agent")
	found := false
	for _, k := range childEnv() {
		if strings.HasPrefix(strings.ToUpper(k), "IDUN_API_KEY") {
			t.Fatal("child inherited an API credential")
		}
		if k == "SSH_AUTH_SOCK=agent" {
			found = true
		}
	}
	if !found {
		t.Fatal("missing SSH agent")
	}
}

func TestRunMetadata(t *testing.T) {
	c := config{dir: t.TempDir(), port: "test", exe: os.Args[0]}
	s := session{pid: os.Getpid(), mode: "serve"}
	info := runInfo{PID: s.pid, Mode: s.mode, Version: version, Started: time.Now().Format(time.RFC3339), SHA: strings.ToUpper(digest(c.exe))}
	check := func(want string) {
		t.Helper()
		b, err := json.Marshal(info)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(c.path("run")+".json", b, 0600); err != nil {
			t.Fatal(err)
		}
		if got := c.freshness(&s); !strings.HasPrefix(got, want) {
			t.Fatalf("want %q got %q", want, got)
		}
	}
	check("current")
	info.Mode = "bogus"
	check("unknown")
	info.Mode = s.mode
	info.Started = "invalid"
	check("unknown")
}

func TestStateDirectory(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix permissions")
	}
	root := t.TempDir()
	c := config{dir: filepath.Join(root, "state")}
	if err := os.Mkdir(c.dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := c.prepareDir(); err != nil {
		t.Fatal(err)
	}
	if st, err := os.Stat(c.dir); err != nil || st.Mode().Perm() != 0700 {
		t.Fatal("not a private directory")
	}
	link := filepath.Join(root, "link")
	if err := os.Symlink(c.dir, link); err != nil {
		t.Fatal(err)
	}
	c.dir = link
	if c.prepareDir() == nil {
		t.Fatal("followed a link instead of validating the state directory")
	}
}
