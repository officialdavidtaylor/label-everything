package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRestartAndLostOutcomeResponseDoNotSubmitTwice(t *testing.T) {
	temp := t.TempDir()
	var submitted, reported int
	state := ""
	id := strings.Repeat("a", 32)
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/agent/claim" {
			if submitted > 0 {
				w.WriteHeader(204)
				return
			}
			json.NewEncoder(w).Encode(job{ID: id, Copies: 1, PDF: []byte("%PDF-test")})
			return
		}
		var result map[string]any
		json.NewDecoder(r.Body).Decode(&result)
		reported++
		state, _ = result["state"].(string)
		if reported == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(200)
	}))
	defer core.Close()
	fakeBin := t.TempDir()
	if err := os.WriteFile(filepath.Join(fakeBin, "lp"), []byte("#!/bin/sh\ncat >/dev/null\necho call >> \"$COUNT_FILE\"\necho 'request id is dymo-42 (1 file(s))'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(fakeBin, "ipptool"), []byte("#!/bin/sh\necho 'job-state (enum) = completed'\necho 'job-media-sheets-completed (integer) = 1'\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", fakeBin+":"+os.Getenv("PATH"))
	t.Setenv("COUNT_FILE", filepath.Join(temp, "count"))
	a := agent{base: core.URL, queue: "dymo", dir: temp, client: core.Client(), pending: id, state: journal{Agent: strings.Repeat("b", 32)}}
	ctx := context.Background()
	if err := a.step(ctx); err != nil {
		t.Fatal(err)
	}
	submitted++
	b, err := os.ReadFile(filepath.Join(temp, "journal.json"))
	if err != nil {
		t.Fatal(err)
	}
	a.state = journal{}
	if err = json.Unmarshal(b, &a.state); err != nil {
		t.Fatal(err)
	}
	if a.state.CupsID != "dymo-42" || a.state.Phase != "spooled" {
		t.Fatal(a.state)
	}
	if err = a.step(ctx); err != nil {
		t.Fatal(err)
	}
	if err = a.step(ctx); err == nil {
		t.Fatal("expected temporary HTTP failure")
	}
	if err = a.step(ctx); err != nil {
		t.Fatal(err)
	}
	calls, err := os.ReadFile(filepath.Join(temp, "count"))
	if err != nil {
		t.Fatal(err)
	}
	if string(calls) != "call\n" || reported != 2 || state != "printed" || a.state.ID != "" {
		t.Fatalf("%s %d %s %+v", calls, reported, state, a.state)
	}
}

func TestCopiesResumeAndReportPartialOutput(t *testing.T) {
	temp := t.TempDir()
	id := strings.Repeat("a", 32)
	fakeBin := t.TempDir()
	lp := `#!/bin/sh
[ "$6" = 1 ] || exit 1
cat >/dev/null
case "$4" in
  *-copy-1) echo 'request id is dymo-1' ;;
  *-copy-2) echo 'request id is dymo-2' ;;
  *) exit 1 ;;
esac
`
	ipp := `#!/bin/sh
echo 'job-state (enum) = completed'
case "$4" in
  */1) echo 'job-media-sheets-completed (integer) = 1' ;;
  */2) echo 'job-media-sheets-completed (integer) = 0' ;;
esac
`
	for name, script := range map[string]string{"lp": lp, "ipptool": ipp} {
		if err := os.WriteFile(filepath.Join(fakeBin, name), []byte(script), 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", fakeBin+":"+os.Getenv("PATH"))
	a := agent{queue: "dymo", dir: temp, state: journal{Agent: strings.Repeat("b", 32)}}
	ctx := context.Background()
	if err := a.submit(ctx, job{ID: id, Copies: 3, PDF: []byte("%PDF-test")}); err != nil {
		t.Fatal(err)
	}
	if err := a.step(ctx); err != nil {
		t.Fatal(err)
	}
	if a.state.Phase != "ready" || a.state.Completed != 1 {
		t.Fatal(a.state)
	}
	persisted, err := os.ReadFile(filepath.Join(temp, "journal.json"))
	if err != nil {
		t.Fatal(err)
	}
	a.state = journal{}
	if err := json.Unmarshal(persisted, &a.state); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := a.step(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if a.state.Phase != "uncertain" || a.state.Completed != 1 || strings.Join(a.state.Receipts, ",") != "dymo-1,dymo-2" {
		t.Fatal(a.state)
	}
}
func TestAmbiguousRestartRequiresInspection(t *testing.T) {
	a := agent{dir: t.TempDir(), state: journal{Agent: strings.Repeat("a", 32), ID: strings.Repeat("b", 32), Phase: "submitting"}}
	if err := a.step(context.Background()); err != nil {
		t.Fatal(err)
	}
	if a.state.Phase != "uncertain" {
		t.Fatal(a.state)
	}
}
