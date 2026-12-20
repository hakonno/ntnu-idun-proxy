package main

import (
	"bytes"
	"io"
	"net/http/httptest"
	"testing"
)

func TestTools(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{`{"tools":[]}`, `{}`},
		{`{"tool_choice":null,"tools": [  ],"n":9007199254740993,"parallel_tool_calls":true}`, `{"n":9007199254740993}`},
		{`{"n":1.00,"to\u006fls":[],"nested":{"tools":[]}}`, `{"n":1.00,"nested":{"tools":[]}}`},
		{`{"tools":[{}],"tool_choice":"auto"}`, ""},
		{`{"tools":[],"tools":[1]}`, ""},
		{`{"prompt":"tools","nested":{"tools":[]}}`, ""},
		{`{"tools":[]} junk`, ""},
		{`{"tools":[],"oops":}`, ""},
		{`{"tools":[],"x":"\ud800"}`, ""},
		{`{"tools":[],"x":"` + "\xff" + `"}`, ""},
	} {
		if tc.want == "" {
			tc.want = tc.in
		}
		if got := string(stripEmptyTools([]byte(tc.in))); got != tc.want {
			t.Errorf("%s => %s, want %s", tc.in, got, tc.want)
		}
	}
}

func TestPrefixCapacity(t *testing.T) {
	data := bytes.Repeat([]byte("a"), limit+2)
	r := bytes.NewReader(data)
	b, err := readPrefix(r)
	if err != nil || cap(b) != limit+1 || len(b) != limit+1 || r.Len() != 1 {
		t.Fatalf("len=%d cap=%d remaining=%d err=%v", len(b), cap(b), r.Len(), err)
	}
}

func TestBodyBoundary(t *testing.T) {
	for _, size := range []int{limit - 1, limit, limit + 1} {
		for _, chunked := range []bool{false, true} {
			head := `{"tools":[],"pad":"`
			input := head + string(bytes.Repeat([]byte{'x'}, size-len(head)-2)) + `"}`
			r := httptest.NewRequest("POST", "/v1/chat/completions", bytes.NewBufferString(input))
			r.Header.Set("Content-Type", "application/json")
			if chunked {
				r.ContentLength = -1
				r.TransferEncoding = []string{"chunked"}
			}
			if err := prepareBody(r); err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(r.Body)
			expected := input
			if size <= limit {
				expected = "{" + input[len(`{"tools":[],`):]
			}
			if err != nil || !bytes.Equal(data, []byte(expected)) {
				t.Fatalf("size=%d chunked=%v bytes=%d err=%v", size, chunked, len(data), err)
			}
		}
	}
}

func BenchmarkChunkedLimit(b *testing.B) {
	data := bytes.Repeat([]byte("a"), limit)
	b.ReportAllocs()
	b.SetBytes(limit)
	for b.Loop() {
		r := httptest.NewRequest("POST", "/v1/chat/completions", bytes.NewReader(data))
		r.Header.Set("Content-Type", "application/json")
		r.ContentLength = -1
		if err := prepareBody(r); err != nil {
			b.Fatal(err)
		}
		r.Body.Close()
	}
}
