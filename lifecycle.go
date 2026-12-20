package main

import (
	"bufio"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type runInfo struct {
	PID     int    `json:"pid"`
	Mode    string `json:"mode"`
	Version string `json:"version"`
	SHA     string `json:"sha256"`
	Script  string `json:"script"`
	Started string `json:"startedAt"`
}

func digest(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func (c *config) publish(mode, secret string) error {
	info := runInfo{os.Getpid(), mode, version, digest(c.exe), c.exe, time.Now().UTC().Format(time.RFC3339)}
	data, err := json.Marshal(info)
	if err != nil {
		return err
	}
	// Write the pid last. Services and the CLI use it as a readiness marker.
	for _, f := range []struct{ name, value string }{
		{c.path("owner"), secret}, {c.path("run") + ".json", string(data)}, {c.path("pid"), strconv.Itoa(info.PID)},
	} {
		if err := c.replace(f.name, []byte(f.value)); err != nil {
			return err
		}
	}
	return nil
}

// Windows readers and antivirus software can briefly prevent replacement.
// Keep the old record intact until the new one can be published atomically.
func (c *config) replace(path string, data []byte) error {
	f, err := os.CreateTemp(c.dir, ".new-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	for i := 0; ; i++ {
		err = os.Rename(f.Name(), path)
		if err == nil || runtime.GOOS != "windows" || i >= 6 {
			return err
		}
		time.Sleep((10 * time.Millisecond) << i)
	}
}

func (c *config) prepareDir() error {
	if err := os.MkdirAll(c.dir, 0700); err != nil {
		return err
	}
	st, err := os.Lstat(c.dir)
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return fmt.Errorf("expected a private directory at %s", c.dir)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm() != 0700 {
		return os.Chmod(c.dir, 0700)
	}
	return nil
}

func (c *config) serve(mode string) error {
	if err := c.prepareDir(); err != nil {
		return err
	}
	ln, err := net.Listen("tcp4", c.local)
	if err != nil {
		return err
	}
	defer ln.Close()
	c.orphan()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	p := newProxy(ctx, c, mode, stop)
	if err := c.publish(mode, p.secret); err != nil {
		return err
	}
	defer func() {
		if b, _ := os.ReadFile(c.path("owner")); string(b) == p.secret {
			os.Remove(c.path("pid"))
			os.Remove(c.path("run") + ".json")
			os.Remove(c.path("owner"))
		}
	}()
	p.log("listening on %s (%s)", c.local, mode)
	srv := &http.Server{Handler: p, ReadHeaderTimeout: 15 * time.Second, IdleTimeout: 60 * time.Second,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context { return context.WithValue(ctx, clientConn{}, c) },
	}
	done := make(chan error, 1)
	go func() { done <- srv.Serve(ln) }()
	go p.monitor()
	select {
	case err = <-done:
		stop()
	case <-ctx.Done():
		err = nil
	}
	srv.Close()
	// A start in progress owns its child until it hands it to the route.
	p.start.Lock()
	p.closeTunnel()
	p.start.Unlock()
	return err
}

// A stale PID file is not proof that a listener owns our port. Check a fresh
// challenge on the same TCP connection that will carry the user's API key.
// The owner file is private and rotated whenever a new process binds the port.
const control = "/_idun/control"

func proof(secret, msg string) string {
	h := hmac.New(sha256.New, []byte(secret))
	io.WriteString(h, msg)
	return hex.EncodeToString(h.Sum(nil))
}
func (p *proxy) control(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.Method == "HEAD":
		challenge := r.Header.Get("X-Idun-Nonce")
		if len(challenge) != 32 {
			http.Error(w, "missing challenge", 400)
			return
		}
		id := fmt.Sprintf("%d %s", os.Getpid(), p.mode)
		w.Header().Set("X-Idun-Owner", id+" "+proof(p.secret, id+" "+challenge))
	case r.Method == "POST" && hmac.Equal([]byte(r.Header.Get("X-Idun-Stop")), []byte(proof(p.secret, "stop"))):
		defer p.stop()
	default:
		http.Error(w, "forbidden", 403)
		return
	}
	w.WriteHeader(204)
	http.NewResponseController(w).Flush()
}

type session struct {
	net.Conn
	reader       *bufio.Reader
	pid          int
	mode, secret string
}

func (s *session) request(method, path string, h http.Header) (*http.Response, error) {
	r, err := http.NewRequest(method, "http://"+s.RemoteAddr().String()+path, nil)
	if err != nil {
		return nil, err
	}
	r.Header = h
	if err := r.Write(s); err != nil {
		return nil, err
	}
	return http.ReadResponse(s.reader, r)
}

func randomNonce() []byte {
	var b [16]byte
	rand.Read(b[:])
	return b[:]
}

func (c *config) connect() (*session, error) {
	conn, err := net.DialTimeout("tcp4", c.local, 500*time.Millisecond)
	if err != nil {
		if errors.Is(err, syscall.ECONNREFUSED) || windowsRefused(c.local, err) {
			return nil, nil
		}
		return nil, err
	}
	owner, _ := os.ReadFile(c.path("owner"))
	if len(owner) == 64 {
		conn.SetDeadline(time.Now().Add(2 * time.Second))
		s := &session{Conn: conn, reader: bufio.NewReader(conn), secret: string(owner)}
		nonce := fmt.Sprintf("%x", randomNonce())
		res, err := s.request("HEAD", control, http.Header{"X-Idun-Nonce": {nonce}})
		if err == nil {
			res.Body.Close()
			fields := strings.Fields(res.Header.Get("X-Idun-Owner"))
			if res.StatusCode == 204 && len(fields) == 3 && hmac.Equal([]byte(fields[2]), []byte(proof(s.secret, fields[0]+" "+fields[1]+" "+nonce))) {
				s.pid, _ = strconv.Atoi(fields[0])
				s.mode = fields[1]
				if s.pid > 0 && (s.mode == "serve" || s.mode == "proxy") {
					return s, nil
				}
			}
		}
	}
	conn.Close()
	return nil, fmt.Errorf("unknown process is listening on %s (refusing to send IDUN_API_KEY). If upgrading from Node, stop the old proxy with its original command or service first.", c.local)
}

func (c *config) start() (*session, error) {
	cmd := exec.Command(c.exe, "serve")
	detached(cmd)
	cmd.Env = childEnv()
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	defer cmd.Process.Release()
	fmt.Print("Starting IDUN smart proxy ... ")
	until := time.Now().Add(15 * time.Second)
	for time.Now().Before(until) {
		time.Sleep(80 * time.Millisecond)
		s, err := c.connect()
		if err == nil && s != nil {
			if s.pid == cmd.Process.Pid {
				fmt.Println("started.")
				return s, nil
			}
			s.Close()
			break
		}
		if !running(cmd.Process.Pid) {
			break
		}
	}
	fmt.Println("failed.")
	return nil, fmt.Errorf("could not confirm new proxy on %s. See %s", c.local, filepath.Join(c.dir, "tunnel.log"))
}

func (s *session) shutdown(force bool) error {
	if s.mode == "proxy" && !force {
		return fmt.Errorf(`The IDUN proxy (pid %d) runs in always-on mode. Use its service manager.
macOS: launchctl bootout gui/$(id -u)/<label> or launchctl kickstart -k gui/$(id -u)/<label>
Linux: systemctl --user stop idun-proxy or systemctl --user restart idun-proxy
Windows: schtasks /End /TN "<task name>" then schtasks /Run /TN "<task name>" to restart
For a manual stop use 'idun off --force'.`, s.pid)
	}
	res, err := s.request("POST", control, http.Header{"X-Idun-Stop": {proof(s.secret, "stop")}})
	if err != nil {
		return err
	}
	res.Body.Close()
	if res.StatusCode != 204 {
		return errors.New("proxy refused to stop")
	}
	s.Close()
	for i := 0; i < 200; i++ {
		if !running(s.pid) {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return fmt.Errorf("proxy %d has not exited", s.pid)
}

func (c *config) client(cmd string, args []string) error {
	s, err := c.connect()
	if err != nil {
		if cmd != "status" {
			return err
		}
		fmt.Println("IDUN proxy:  unknown process or unavailable listener on " + c.local + " (refusing to send IDUN_API_KEY)")
		fmt.Println("Tip:         Stop the old proxy with its own command or select a different IDUN_LOCAL_PORT.")
		return nil
	}
	if s != nil {
		defer s.Close()
	}
	switch cmd {
	case "off", "restart":
		if s != nil {
			if err := s.shutdown(cmd == "off" && (slices.Contains(args, "--force") || slices.Contains(args, "-f"))); err != nil {
				return err
			}
			fmt.Println("IDUN proxy stopped.")
			s = nil
		} else if cmd == "off" {
			// A new proxy can start between the failed dial and cleanup.
			// Hold its port while checking a leftover SSH record, as serve does.
			if _, err := os.Stat(c.path("sshpid-go")); err == nil {
				ln, err := net.Listen("tcp4", c.local)
				if err != nil {
					return fmt.Errorf("cannot confirm the proxy is stopped, leaving SSH alone: %w", err)
				}
				defer ln.Close()
				if c.orphan() {
					fmt.Println("Stopped a leftover SSH tunnel.")
				}
			}
			fmt.Println("IDUN proxy is not running.")
		} else {
			fmt.Println("IDUN proxy is not running; starting it.")
		}
		if cmd == "off" {
			return nil
		}
	case "on":
		if s != nil {
			fmt.Println("IDUN proxy already running -> http://" + c.local + "/v1")
		}
	case "models":
		return c.models(s, args)
	}
	if s == nil && cmd != "status" {
		s, err = c.start()
		if err != nil {
			return err
		}
		defer s.Close()
	}
	c.status(s)
	return nil
}
