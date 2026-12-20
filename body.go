package main

import (
	"bytes"
	"encoding/json/jsontext"
	"io"
	"net/http"
	"strings"
)

const limit = 4 << 20

// Validate before editing. Offsets let us keep large values, numbers and
// nested tools verbatim. Duplicate names or malformed JSON pass through.
func stripEmptyTools(b []byte) []byte {
	if !bytes.Contains(b, []byte(`"tools"`)) && !bytes.Contains(b, []byte(`\u`)) {
		return b
	}
	d := jsontext.NewDecoder(bytes.NewBuffer(b))
	if t, err := d.ReadToken(); err != nil || t.Kind() != '{' {
		return b
	}
	type span struct{ start, end int64 }
	var remove []span
	empty := false
	for d.PeekKind() == '"' {
		start := d.InputOffset()
		key, err := d.ReadToken()
		if err != nil {
			return b
		}
		name := key.String()
		valueStart := d.InputOffset()
		if d.SkipValue() != nil {
			return b
		}
		switch name {
		case "tools", "tool_choice", "parallel_tool_calls":
			if n := len(remove); n > 0 && remove[n-1].end == start {
				remove[n-1].end = d.InputOffset()
			} else {
				remove = append(remove, span{start, d.InputOffset()})
			}
			if name == "tools" {
				raw := b[valueStart:d.InputOffset()]
				v := bytes.TrimSpace(raw[bytes.IndexByte(raw, ':')+1:])
				empty = len(v) >= 2 && v[0] == '[' && len(bytes.TrimSpace(v[1:len(v)-1])) == 0
			}
		}
	}
	if !empty {
		return b
	}
	if t, err := d.ReadToken(); err != nil || t.Kind() != '}' {
		return b
	}
	if _, err := d.ReadToken(); err != io.EOF {
		return b
	}
	// Each span includes its preceding comma. If the first field is gone,
	// also drop the comma before the first field that remains.
	out := b[:0]
	var pos int64
	for _, cut := range remove {
		out = append(out, b[pos:cut.start]...)
		pos = cut.end
		if out[len(out)-1] == '{' {
			if i := bytes.IndexByte(b[pos:], ','); i >= 0 && len(bytes.TrimSpace(b[pos:pos+int64(i)])) == 0 {
				pos += int64(i + 1)
			}
		}
	}
	return append(out, b[pos:]...)
}

type prefixedBody struct {
	io.Reader
	io.Closer
}

// Grow only as needed and reserve one extra byte to distinguish an exact
// match from a larger body. bytes.Buffer would double again at the limit.
func readPrefix(r io.Reader) ([]byte, error) {
	b := make([]byte, 0, 4<<10)
	for len(b) <= limit {
		if len(b) == cap(b) {
			size := 4 * cap(b)
			if size >= limit {
				size = limit + 1
			}
			next := make([]byte, len(b), size)
			copy(next, b)
			b = next
		}
		n, err := r.Read(b[len(b):cap(b)])
		b = b[:len(b)+n]
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
	}
	return b, nil
}

func prepareBody(r *http.Request) error {
	if r.Method != "POST" || strings.TrimSuffix(r.URL.EscapedPath(), "/") != "/v1/chat/completions" ||
		!strings.Contains(strings.ToLower(r.Header.Get("Content-Type")), "json") ||
		r.Header.Get("Content-Encoding") != "" || r.ContentLength > limit {
		return nil
	}
	var b []byte
	if r.ContentLength >= 0 {
		b = make([]byte, r.ContentLength)
		if _, err := io.ReadFull(r.Body, b); err != nil {
			return err
		}
	} else {
		var err error
		b, err = readPrefix(r.Body)
		if err != nil {
			return err
		}
		if len(b) > limit {
			r.Body = prefixedBody{io.MultiReader(bytes.NewReader(b), r.Body), r.Body}
			return nil
		}
	}
	r.Body.Close()
	b = stripEmptyTools(b)
	r.Body = io.NopCloser(bytes.NewReader(b))
	r.ContentLength = int64(len(b))
	r.TransferEncoding = nil
	r.Header.Del("Content-Length")
	return nil
}
