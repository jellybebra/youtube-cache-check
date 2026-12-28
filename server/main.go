package main

import (
	"bytes"
	"crypto/subtle"
	"database/sql"
	"encoding/json"

	"fmt"
	"html/template"
	"io"
	"log"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"time"

	_ "modernc.org/sqlite"
)

const api = "/api/netlog/v1"
const pc = "pc-cudy"
const mac = "mac-v2dpi"

type keys struct{ PC, Mac, Read string }

func (k keys) valid() bool {
	return len(k.PC) >= 32 && len(k.Mac) >= 32 && len(k.Read) >= 32 && k.PC != k.Mac && k.PC != k.Read && k.Read != k.Mac
}
func matches(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

type sample struct {
	Time    int64  `json:"time"`
	Kind    string `json:"kind"`
	Host    string `json:"host,omitempty"`
	Code    string `json:"code"`
	Count   int    `json:"count"`
	State   string `json:"state,omitempty"`
	Profile string `json:"profile,omitempty"`
	Network string `json:"network,omitempty"`
	Variant string `json:"variant,omitempty"`
	Service string `json:"service,omitempty"`
}
type batch struct {
	ID     string   `json:"id"`
	Source string   `json:"source"`
	Sent   int64    `json:"sent"`
	Rows   []sample `json:"rows"`
}

var uuid = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
var domain = regexp.MustCompile(`^[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?$`)
var opaque = regexp.MustCompile("^[a-f0-9]{16}$")
var mode = regexp.MustCompile(`^(custom-[a-f0-9]{12}|builtin-(zapret|vless|warp|other)-(zapret|vless|warp|other)|unknown)$`)
var codes = map[string]*regexp.Regexp{
	"network": regexp.MustCompile(`^(ok|HTTP_(429|5[0-9]{2})|ERR_[A-Z0-9_]{1,80})$`),
	"youtube": regexp.MustCompile(`^(unknown|slow|buffering|network|server)$`),
	"access":  regexp.MustCompile(`^(page|request)-(cloudflare|cf1020|cf1009|region|denied|auth|legal)-[0-9]{1,3}$`),
	"event":   regexp.MustCompile(`^(online|offline|profile|reconnect|geminiRegion|gemini1060|geminiError|geminiTransport|ERR_NETWORK_CHANGED|ERR_NETWORK_IO_SUSPENDED|ERR_INTERNET_DISCONNECTED|heartbeat)$`),
}

func (b batch) valid() bool {
	if !uuid.MatchString(b.ID) || b.Sent <= 0 || len(b.Rows) == 0 || len(b.Rows) > 500 {
		return false
	}
	for _, r := range b.Rows {
		c := codes[r.Kind]
		if c == nil || !c.MatchString(r.Code) || r.Time <= 0 || r.Count == 0 || r.Count > 100000000 || r.Count < -1 {
			return false
		}
		if r.Count < 0 && r.Kind != "youtube" && r.Kind != "access" {
			return false
		}
		if r.Host != "" && (len(r.Host) > 253 || !domain.MatchString(r.Host) || r.Kind == "event" || r.Code == "ok") {
			return false
		}
		if (r.Network != "" && !opaque.MatchString(r.Network)) ||
			(r.Variant != "" && !opaque.MatchString(r.Variant)) ||
			(r.Service != "" && (r.Kind != "network" || r.Service != "youtube")) {
			return false
		}
		if b.Source == pc {
			if r.State != "" || r.Profile != "" {
				return false
			}
		} else if r.State == "on" {
			if !mode.MatchString(r.Profile) {
				return false
			}
		} else if (r.State != "unknown" && r.State != "off") || r.Profile != "" {
			return false
		}
	}
	return true
}

func openDB(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS batches (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, id TEXT NOT NULL,
 received INTEGER NOT NULL, body BLOB NOT NULL, UNIQUE(source,id));
 CREATE INDEX IF NOT EXISTS source_seq ON batches(source,seq);`)
	if err != nil {
		db.Close()
		return nil, err
	}
	return db, nil
}

type service struct {
	db *sql.DB
	k  keys
}

func (s service) ingest(w http.ResponseWriter, r *http.Request) {
	auth := r.Header.Get("Authorization")
	var source string
	switch {
	case matches(auth, "Bearer "+s.k.PC):
		source = pc
	case matches(auth, "Bearer "+s.k.Mac):
		source = mac
	default:
		w.WriteHeader(401)
		return
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10))
	dec.DisallowUnknownFields()
	var b batch
	if dec.Decode(&b) != nil || dec.Decode(new(any)) != io.EOF || !b.valid() {
		w.WriteHeader(400)
		return
	}
	if b.Source != source {
		w.WriteHeader(403)
		return
	}
	// Re-encode the validated fields. Never persist raw input, credentials or headers.
	body, _ := json.Marshal(b)
	res, err := s.db.ExecContext(r.Context(), `INSERT INTO batches(source,id,received,body) VALUES(?,?,?,?) ON CONFLICT(source,id) DO NOTHING`, source, b.ID, time.Now().UnixMilli(), body)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		var old []byte
		if s.db.QueryRow("SELECT body FROM batches WHERE source=? AND id=?", source, b.ID).Scan(&old) != nil {
			w.WriteHeader(503)
			return
		}
		if !bytes.Equal(old, body) {
			w.WriteHeader(409)
			return
		}
	}
	w.Header().Set("X-Netlog-Id", b.ID)
	w.WriteHeader(204)
}

type record struct {
	Seq      int64 `json:"seq"`
	Received int64 `json:"received"`
	batch
}

func (s service) read(w http.ResponseWriter, r *http.Request) {
	user, pass, ok := r.BasicAuth()
	page := r.URL.Path == "/netlog" || r.URL.Path == "/netlog/"
	if !matches(r.Header.Get("Authorization"), "Bearer "+s.k.Read) && !(page && ok && user == "netlog" && matches(pass, s.k.Read)) {
		if page {
			w.Header().Set("WWW-Authenticate", `Basic realm="Netlog", charset="UTF-8"`)
		}
		w.WriteHeader(401)
		return
	}
	q := r.URL.Query()
	source := q.Get("source")
	after := int64(0)
	if q.Has("after") {
		var err error
		after, err = strconv.ParseInt(q.Get("after"), 10, 64)
		if err != nil || after < 0 {
			w.WriteHeader(400)
			return
		}
	}
	if source != "" && source != pc && source != mac {
		w.WriteHeader(400)
		return
	}
	order := "ASC LIMIT 50"
	if page {
		order = "DESC LIMIT 24"
	}
	rows, err := s.db.QueryContext(r.Context(), `SELECT seq,received,body FROM batches WHERE seq>? AND (?='' OR source=?) ORDER BY seq `+order, after, source, source)
	if err != nil {
		w.WriteHeader(503)
		return
	}
	defer rows.Close()
	list := []record{}
	for rows.Next() {
		var rec record
		var raw []byte
		if rows.Scan(&rec.Seq, &rec.Received, &raw) != nil || json.Unmarshal(raw, &rec.batch) != nil {
			w.WriteHeader(500)
			return
		}
		list = append(list, rec)
	}
	if rows.Err() != nil {
		w.WriteHeader(500)
		return
	}
	if page {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
		_ = dashboard.Execute(w, list)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(list)
}

func handler(db *sql.DB, k keys) http.Handler {
	s := service{db, k}
	mux := http.NewServeMux()
	mux.HandleFunc("POST "+api+"/batches", s.ingest)
	for _, path := range []string{api, api + "/batches", "/netlog", "/netlog/{$}"} {
		mux.HandleFunc("GET "+path, s.read)
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	})
}

func main() {
	k := keys{os.Getenv("PC_TOKEN"), os.Getenv("MAC_TOKEN"), os.Getenv("READ_TOKEN")}
	if !k.valid() {
		log.Fatal("three separate tokens required (32+ characters each)")
	}
	path := os.Getenv("NETLOG_DB")
	if path == "" {
		path = "/data/netlog.db"
	}
	db, err := openDB(path)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()
	addr := os.Getenv("NETLOG_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	srv := http.Server{Addr: addr, Handler: handler(db, k), ReadTimeout: 12 * time.Second, WriteTimeout: 20 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 16384}
	log.Fatal(srv.ListenAndServe())
}

var dashboard = template.Must(template.New("netlog").Funcs(template.FuncMap{
	"date": func(ms int64) string { return time.UnixMilli(ms).UTC().Format("02.01 15:04") },
	"device": func(src string) string {
		if src == pc {
			return "ПК · Cudy"
		}
		return "MacBook · V2DPI"
	},
	"kind": func(kind string) string {
		return map[string]string{"network": "Сеть", "youtube": "YouTube", "event": "Событие", "access": "Доступ"}[kind]
	},
	"label": func(code string) string {
		names := map[string]string{"heartbeat": "На связи", "ok": "Успешные запросы", "server": "HTTP 5xx", "slow": "Медленный ответ", "network": "Сетевая ошибка", "buffering": "Буферизация", "unknown": "Неизвестный сервер", "online": "Снова в сети", "offline": "Сеть отключена", "profile": "Смена профиля", "reconnect": "Перезапуск V2DPI"}
		if label := names[code]; label != "" {
			return label
		}
		return code
	},
	"status": func(r sample) string {
		switch r.State {
		case "off":
			return "выключен"
		case "on":
			return fmt.Sprintf("включён · %s", r.Profile)
		case "unknown":
			return "нет данных"
		}
		return ""
	},
}).Parse(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Журнал сети</title><style>
:root{color-scheme:light dark;font:16px/1.5 system-ui}body{max-width:52rem;margin:2rem auto;padding:0 1rem}
h1{font-size:1.55rem;margin:0}nav{display:flex;flex-wrap:wrap;gap:1rem;margin:1rem 0 1.5rem}a{color:inherit;text-underline-offset:4px}
details{border-top:1px solid #8886;padding:.9rem 0}summary{cursor:pointer;font-weight:600}
small{font-weight:400;opacity:.8}article{padding:.5rem 1rem;overflow-wrap:anywhere}time{font-variant-numeric:tabular-nums}
</style><main><h1>Журнал сети</h1><small>Последние пакеты · время UTC</small>
<nav><a href="/netlog">Все</a><a href="?source=pc-cudy">ПК · Cudy</a><a href="?source=mac-v2dpi">MacBook · V2DPI</a></nav>
{{range .}}<details><summary>{{device .Source}} · <time>{{date .Sent}}</time> <small> · записей {{len .Rows}}</small></summary>
{{range .Rows}}<article><small>{{date .Time}} · {{kind .Kind}} {{status .}}</small><br>{{.Host}} {{label .Code}}{{if ne .Count 1}} × {{.Count}}{{end}}</article>{{end}}</details>
{{else}}Пакетов пока нет{{end}}</main></html>`))
