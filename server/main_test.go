package main

import (
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestDelivery(t *testing.T) {
	k := keys{strings.Repeat("a", 32), strings.Repeat("b", 32), strings.Repeat("c", 32)}
	path := filepath.Join(t.TempDir(), "journal.db")
	db, err := openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { db.Close() }()
	h := handler(db, k)
	req := func(method, path, token, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		if token == "basic" {
			r.SetBasicAuth("netlog", k.Read)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d", method, path, w.Code, want)
		}
		if want == 204 && w.Header().Get("X-Netlog-Id") == "" {
			t.Fatal("missing receipt")
		}
		return w.Body.String()
	}
	url := api + "/batches"
	const body = `{"source":"pc-cudy","id":"12345678-1234-4234-8234-123456789abc","sent":123,"rows":[{"time":120,"kind":"network","host":"cdn.example.org","code":"HTTP_503","count":1}]}`
	req("POST", url, "", body, 401)
	req("POST", url, k.Read, body, 401)
	req("POST", url, k.Mac, body, 403)
	req("POST", url, k.PC, body, 204)
	db.Close()
	db, err = openDB(path)
	if err != nil {
		t.Fatal(err)
	}
	h = handler(db, k)
	req("POST", url, k.PC, body, 204)
	req("POST", url, k.PC, strings.Replace(body, "503", "504", 1), 409)
	for _, bad := range []string{body + "{}", strings.Replace(body, "cdn.example.org", "https://secret.test/path?x=3", 1), strings.Replace(body, "{", `{"cookie":"secret",`, 1), strings.Replace(body, "HTTP_503", "page content", 1)} {
		req("POST", url, k.PC, bad, 400)
	}
	macBody := strings.Replace(strings.Replace(body, pc, mac, 1), `"count":1`, `"count":1,"state":"on","profile":"builtin-warp-vless"`, 1)
	req("POST", url, k.Mac, macBody, 204)
	req("POST", url, k.Mac, strings.Replace(macBody, "builtin-warp-vless", "My profile", 1), 400)
	req("GET", "/netlog", "", "", 401)
	req("GET", "/netlog", "basic", "", 200)
	req("GET", api, "", "", 401)
	req("GET", url, k.PC, "", 401)
	req("GET", url, k.Mac, "", 401)
	var list []record
	raw := req("GET", url, k.Read, "", 200)
	if json.Unmarshal([]byte(raw), &list) != nil || len(list) != 2 || list[0].Source != pc || list[1].Source != mac {
		t.Fatal("wrong sources or duplicates")
	}
	if req("GET", url+"?source=pc-cudy&after=1", k.Read, "", 200) != "[]\n" {
		t.Fatal("cursor")
	}
}

func TestContext(t *testing.T) {
	r := sample{Time: 1, Kind: "network", Code: "ok", Count: 1, Network: "aaaaaaaaaaaaaaaa", Variant: "1234567890abcdef", Service: "youtube"}
	b := batch{ID: "12345678-1234-4234-8234-123456789abc", Source: pc, Sent: 1, Rows: []sample{r}}
	if !b.valid() {
		t.Fatal("valid context")
	}
	for _, bad := range []sample{
		{Network: "private wifi"}, {Variant: "private profile"}, {Service: "private.example"},
	} {
		b.Rows[0] = r
		b.Rows[0].Network = bad.Network
		b.Rows[0].Variant = bad.Variant
		b.Rows[0].Service = bad.Service
		if b.valid() {
			t.Fatal("unexpected context accepted")
		}
	}
}
