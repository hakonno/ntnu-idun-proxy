package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
)

const projectURL = "https://github.com/hakonno/ntnu-idun-proxy"
const latestURL = "https://api.github.com/repos/hakonno/ntnu-idun-proxy/releases/latest"
const identity = "Unofficial IDUN Proxy · Community project by hakonno, independent of NTNU."

type release struct {
	Tag     string `json:"tag_name"`
	Name    string `json:"name"`
	Body    string `json:"body,omitempty"`
	Draft   bool   `json:"draft,omitempty"`
	Preview bool   `json:"prerelease,omitempty"`
}

// Only the local build may be a preview. GitHub must return a stable tag.
var stableTag = regexp.MustCompile(`^v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$`)

func (r release) compare(local string) (int, error) {
	base, _, preview := strings.Cut(local, "-")
	installed, latest := stableTag.FindStringSubmatch("v"+base), stableTag.FindStringSubmatch(r.Tag)
	if latest == nil || installed == nil || r.Draft || r.Preview {
		return 0, errors.New("expected a stable release tag like v0.6.0")
	}
	for i := 1; i <= 3; i++ {
		// Without leading zeros, longer decimal components always sort higher.
		if n := cmp.Or(cmp.Compare(len(latest[i]), len(installed[i])), strings.Compare(latest[i], installed[i])); n != 0 {
			return n, nil
		}
	}
	if preview {
		return 1, nil
	}
	return 0, nil
}

// Never render arbitrary Markdown, terminal control sequences or a remote URL.
func (r release) summary() string {
	line := strings.TrimSpace(r.Name)
	for _, prefix := range []string{"", "ntnu-idun-proxy ", "idun-proxy ", "Unofficial IDUN Proxy "} {
		if line == prefix+r.Tag || line == prefix+strings.TrimPrefix(r.Tag, "v") {
			line = ""
			break
		}
	}
	for s := range strings.Lines(r.Body) {
		if title, ok := strings.CutPrefix(s, "## "); ok && line == "" {
			line = strings.TrimSpace(title)
		}
		if text, ok := strings.CutPrefix(s, "Why update: "); ok {
			line = text
			break
		}
	}
	line = strings.Map(func(c rune) rune {
		if !unicode.IsPrint(c) {
			return ' '
		}
		return c
	}, line)
	line = strings.Join(strings.Fields(line), " ")
	if line == r.Tag || strings.Contains(line, "://") {
		return ""
	}
	if chars := []rune(line); len(chars) > 160 {
		return string(chars[:159]) + "…"
	}
	return line
}

func (r release) notice(local string) (string, error) {
	n, err := r.compare(local)
	if err != nil {
		return "", err
	}
	if n < 0 {
		return fmt.Sprintf("Your build %s is ahead of the latest stable release (%s).", local, r.Tag), nil
	}
	if n == 0 {
		return fmt.Sprintf("Unofficial IDUN Proxy %s is up to date.", local), nil
	}
	msg := fmt.Sprintf("Update available: %s → %s", local, r.Tag)
	if reason := r.summary(); reason != "" {
		msg += "\nWhat's new: " + reason
	}
	return msg + "\nReview and update: " + projectURL + "/releases/tag/" + r.Tag, nil
}

// This client has no access to the IDUN transport, API key or SSH tunnel.
func fetchRelease(url string, tr http.RoundTripper, timeout time.Duration) (release, error) {
	var r release
	client := http.Client{Transport: tr, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, err := http.NewRequest("GET", url, nil)
	if err != nil {
		return r, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "unofficial-idun-proxy")
	res, err := client.Do(req)
	if err != nil {
		return r, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return r, fmt.Errorf("GitHub HTTP %d", res.StatusCode)
	}
	const maxSize = 128 << 10
	b, err := io.ReadAll(io.LimitReader(res.Body, maxSize+1))
	if err != nil || len(b) > maxSize || json.Unmarshal(b, &r) != nil {
		return release{}, errors.New("invalid or oversized release information")
	}
	_, err = r.compare(version)
	return r, err
}

func latestRelease(timeout time.Duration) (release, error) {
	if fixtures {
		return release{}, errors.New("network disabled in test builds")
	}
	return fetchRelease(latestURL, nil, timeout)
}

func (c *config) updatePath() string { return filepath.Join(c.dir, "release.json") }

// Only interactive, opted-in CLI sessions use this cache. Cache failures
// too, so a captive portal cannot slow down every status check.
func (c *config) updateHint(check func() (release, error)) string {
	if os.Getenv("IDUN_UPDATE_CHECK") != "1" {
		return ""
	}
	var r release
	path := c.updatePath()
	if st, err := os.Lstat(path); err == nil && st.Mode().IsRegular() && st.Size() < 4096 && time.Since(st.ModTime()) >= 0 && time.Since(st.ModTime()) < 24*time.Hour {
		b, err := os.ReadFile(path)
		if err != nil || json.Unmarshal(b, &r) != nil {
			return ""
		}
	} else {
		if err := c.prepareDir(); err != nil {
			return ""
		}
		result, err := check()
		if err == nil {
			r = release{Tag: result.Tag, Name: result.summary()}
		}
		data, _ := json.Marshal(r)
		c.replace(path, data)
	}
	if n, err := r.compare(version); err != nil || n <= 0 {
		return ""
	}
	msg, _ := r.notice(version)
	return msg
}
