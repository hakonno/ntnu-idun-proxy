package main

import (
	"context"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"
)

//go:embed examples/opencode.json
var example []byte

var dated = regexp.MustCompile(`^(deepseek-ai/DeepSeek-V4\.1-Flash)-([0-9]{4})(-instant)?$`)

type entry struct {
	ID            string
	Input, Output int
}

func capTokens(n int, v any) int {
	if f, ok := v.(float64); ok && f > 0 && f < float64(n) && float64(int(f)) == f {
		return int(f)
	}
	return n
}

type openCodeExample struct {
	Provider struct {
		IDUN struct{ Models map[string]json.RawMessage }
	}
}

func profiles(entries []entry) (map[string]any, error) {
	var cfg openCodeExample
	if err := json.Unmarshal(example, &cfg); err != nil {
		return nil, err
	}
	known := map[string]json.RawMessage{}
	for id, raw := range cfg.Provider.IDUN.Models {
		known[dated.ReplaceAllString(id, "$1$3")] = raw
	}
	out := map[string]any{}
	for _, m := range entries {
		key := dated.ReplaceAllString(m.ID, "$1$3")
		raw, ok := known[key]
		if !ok {
			continue
		}
		profile, err := modelProfile(raw, m)
		if err != nil {
			return nil, fmt.Errorf("invalid OpenCode example for %s: %w", key, err)
		}
		out[m.ID] = profile
	}
	if len(out) == 0 {
		return nil, errors.New("No live IDs match the OpenCode example. Check 'idun models'.")
	}
	return out, nil
}

// Preserve optional OpenCode fields while validating the fields we edit.
func modelProfile(raw json.RawMessage, m entry) (map[string]any, error) {
	var profile map[string]any
	if err := json.Unmarshal(raw, &profile); err != nil {
		return nil, err
	}
	name, _ := profile["name"].(string)
	if strings.TrimSpace(name) == "" {
		return nil, errors.New("missing model name")
	}
	if match := dated.FindStringSubmatch(m.ID); match != nil {
		profile["name"] = name + " " + match[2]
	}
	budget, _ := profile["limit"].(map[string]any)
	tokenLimit := func(field string) int {
		value, _ := budget[field].(float64)
		if value <= 0 || value != float64(int(value)) {
			return 0
		}
		return int(value)
	}
	input, contextLimit, output := tokenLimit("input"), tokenLimit("context"), tokenLimit("output")
	if input == 0 || contextLimit == 0 || output == 0 {
		return nil, errors.New("input, context and output limits must be positive integers")
	}
	input = min(input, m.Input)
	budget["input"] = input
	budget["context"] = min(contextLimit, input)
	budget["output"] = min(output, m.Output)
	return profile, nil
}

func (c *config) key() string {
	if k := strings.TrimSpace(os.Getenv("IDUN_API_KEY")); k != "" {
		return k
	}
	file := os.Getenv("IDUN_API_KEY_FILE")
	if file == "" {
		return ""
	}
	if strings.HasPrefix(file, "~/") || strings.HasPrefix(file, `~\`) {
		file = filepath.Join(c.home, file[2:])
	}
	b, _ := os.ReadFile(file)
	return strings.TrimSpace(string(b))
}

type modelResult struct {
	status             int
	route, detail, tip string
	entries            []entry
}

func clean(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == 0x2028 || r == 0x2029 {
			return ' '
		}
		return r
	}, s)
}

func (c *config) fetch(s *session, key string, timeout time.Duration) (modelResult, error) {
	h := http.Header{}
	if key != "" {
		h.Set("Authorization", "Bearer "+key)
	}
	var res *http.Response
	var err error
	var result modelResult
	if s != nil {
		s.SetDeadline(time.Now().Add(40 * time.Second))
		res, err = s.request("GET", "/v1/models", h)
	} else {
		ctx, cancel := context.WithTimeout(context.Background(), timeout)
		defer cancel()
		r, _ := http.NewRequestWithContext(ctx, "GET", "https://"+c.host+"/v1/models", nil)
		r.Header = h
		tr := c.transport(c.direct)
		defer tr.CloseIdleConnections()
		res, err = tr.RoundTrip(r)
	}
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return result, errors.New("timeout")
		}
		return result, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return result, errors.New("connection closed before the answer was complete")
	}
	if len(b) > limit {
		return result, errors.New("model list exceeds 4 MiB")
	}
	result.status = res.StatusCode
	result.route = res.Header.Get("X-Idun-Route")
	if result.route != "direct" && result.route != "ssh-tunnel" {
		result.route = "unknown"
	}
	var j struct {
		Data  []any
		Error struct{ Type, Detail, Tip string }
	}
	if json.Unmarshal(b, &j) != nil {
		return result, nil
	}
	if s != nil && res.Header.Get("X-Idun-Proxy-Error") == "1" && j.Error.Type == "idun_proxy_error" {
		result.detail = clean(j.Error.Detail)
		result.tip = clean(j.Error.Tip)
	}
	if j.Data != nil {
		result.entries = []entry{}
		for _, v := range j.Data {
			m, _ := v.(map[string]any)
			if id, ok := m["id"].(string); ok {
				const maxTokens = 1<<53 - 1
				result.entries = append(result.entries, entry{id, capTokens(maxTokens, m["max_input_tokens"]), capTokens(maxTokens, m["max_output_tokens"])})
			}
		}
	}
	return result, nil
}

func (c *config) freshness(s *session) string {
	data, _ := os.ReadFile(c.path("run") + ".json")
	var info runInfo
	err := json.Unmarshal(data, &info)
	decoded, e := hex.DecodeString(info.SHA)
	_, dateErr := time.Parse(time.RFC3339Nano, info.Started)
	actual := digest(c.exe)
	if err != nil || e != nil || len(decoded) != 32 || info.PID != s.pid || info.Mode != s.mode || dateErr != nil || info.Version == "" || actual == "" {
		return "unknown (cannot verify running code)"
	}
	if strings.EqualFold(actual, info.SHA) {
		return fmt.Sprintf("current (ntnu-idun-proxy %s, same as the file on disk)", version)
	}
	hint := "Run 'idun restart' to update it."
	if s.mode == "proxy" {
		hint = "Restart it through its service."
	}
	return fmt.Sprintf("OUTDATED: the running ntnu-idun-proxy %s differs from the file on disk (%s). %s", clean(info.Version), version, hint)
}

func (r modelResult) hints(w io.Writer) {
	if r.detail != "" {
		fmt.Fprintln(w, "Detail:     ", r.detail)
	}
	if r.tip != "" {
		fmt.Fprintln(w, "Tip:        ", r.tip)
	}
}
func (c *config) status(s *session) {
	if s == nil {
		if _, err := fmt.Println("IDUN proxy:  off"); err != nil {
			return
		}
	} else {
		mode := "on-demand"
		if s.mode == "proxy" {
			mode = "always-on"
		}
		if _, err := fmt.Printf("IDUN proxy:  on (pid %d, %s, %s)\n", s.pid, c.local, mode); err != nil {
			return
		}
		if _, err := fmt.Println("Code:       ", c.freshness(s)); err != nil {
			return
		}
	}
	key := c.key()
	r, err := c.fetch(s, key, 3500*time.Millisecond)
	count := "no model list"
	if r.entries != nil {
		count = fmt.Sprintf("%d models", len(r.entries))
	}
	hint := ""
	if key == "" {
		hint = " (IDUN_API_KEY not set or file not readable)"
	}
	if s == nil {
		switch {
		case err != nil:
			fmt.Printf("Direct API:  unreachable (%s)\n", clean(err.Error()))
			if strings.Contains(err.Error(), "certificate") || strings.Contains(strings.ToLower(err.Error()), "tls:") {
				fmt.Println("Tip:         Check for a Wi-Fi sign-in page. Do not disable certificate checks.")
			} else {
				fmt.Println("Tip:         Run 'idun on' to connect via SSH tunnel.")
			}
		case r.status == 200:
			fmt.Printf("Direct API:  OK (%s)\n", count)
		default:
			fmt.Printf("Direct API:  reachable (HTTP %d)%s\n", r.status, hint)
		}
		return
	}
	if err != nil {
		fmt.Printf("Proxy API:   failed (%s)\n", clean(err.Error()))
		return
	}
	fmt.Println("Route:      ", r.route)
	if r.status == 200 {
		fmt.Printf("Proxy API:   OK (%s)\n", count)
		return
	}
	fmt.Printf("Proxy API:   HTTP %d%s\n", r.status, hint)
	r.hints(os.Stdout)
}
func (c *config) models(s *session, args []string) error {
	if len(args) > 1 || len(args) == 1 && args[0] != "--opencode" {
		return errors.New(usage)
	}
	key := c.key()
	if key == "" {
		return errors.New("Set IDUN_API_KEY or point IDUN_API_KEY_FILE at a readable key file.")
	}
	r, err := c.fetch(s, key, 10*time.Second)
	if err != nil {
		return fmt.Errorf("Failed to fetch models: %w", err)
	}
	if r.status != 200 {
		r.hints(os.Stderr)
		if r.status == 401 {
			fmt.Fprintln(os.Stderr, "Tip: Check the IDUN API key used by this shell.")
		}
		return fmt.Errorf("API returned HTTP %d", r.status)
	}
	if r.entries == nil {
		return errors.New("API returned no model list")
	}
	if len(args) > 0 {
		models, err := profiles(r.entries)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(models)
	}
	ids := []string{}
	for _, m := range r.entries {
		ids = append(ids, clean(m.ID))
	}
	sort.Strings(ids)
	fmt.Printf("Available IDUN models (%d):\n", len(ids))
	for _, id := range ids {
		fmt.Println(" ", id)
	}
	return nil
}
