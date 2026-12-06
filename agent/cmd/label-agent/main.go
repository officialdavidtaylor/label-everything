// The pull agent owns one CUPS queue and one durable record of its active job.
package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

type job struct {
	ID     string `json:"id"`
	Copies int    `json:"copies"`
	PDF    []byte `json:"pdf"`
}
type journal struct {
	Agent     string   `json:"agent"`
	ID        string   `json:"id,omitempty"`
	Phase     string   `json:"phase,omitempty"`
	CupsID    string   `json:"cups_id,omitempty"`
	Detail    string   `json:"detail,omitempty"`
	Copies    int      `json:"copies,omitempty"`
	Completed int      `json:"completed_copies,omitempty"`
	Receipts  []string `json:"cups_ids,omitempty"`
	PDF       []byte   `json:"pdf,omitempty"`
}
type agent struct {
	base, token, queue, media, dir string
	client                         *http.Client
	state                          journal
	pending, lastJob               string
}

var jobID = regexp.MustCompile("^[0-9a-f]{32}$")
var requestID = regexp.MustCompile(`(?m)^request id is ([^\s]+-[0-9]+)\b`)
var ippState = regexp.MustCompile(`(?m)^\s*job-state \(enum\) = ([a-z-]+)\s*$`)
var ippSheets = regexp.MustCompile(`(?m)^\s*job-media-sheets-completed \(integer\) = ([0-9]+)\s*$`)
var ippExpectedSheets = regexp.MustCompile(`(?m)^\s*job-media-sheets \(integer\) = ([0-9]+)\s*$`)

func (a *agent) save() error {
	f, err := os.CreateTemp(a.dir, ".journal-*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = json.NewEncoder(f).Encode(a.state); err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err = os.Rename(f.Name(), filepath.Join(a.dir, "journal.json")); err != nil {
		return err
	}
	dir, err := os.Open(a.dir)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (a *agent) post(ctx context.Context, path string, body any, dest any) (int, error) {
	b, err := json.Marshal(body)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", a.base+path, bytes.NewReader(b))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+a.token)
	res, err := a.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 204 {
		return res.StatusCode, fmt.Errorf("print core returned HTTP %d", res.StatusCode)
	}
	if res.StatusCode == 200 && dest != nil {
		err = json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(dest)
	}
	return res.StatusCode, err
}

func (a *agent) submit(ctx context.Context, j job) error {
	if !jobID.MatchString(j.ID) || j.Copies < 1 || j.Copies > 20 || len(j.PDF) > 1<<20 || !bytes.HasPrefix(j.PDF, []byte("%PDF-")) {
		return errors.New("invalid print document")
	}
	a.state = journal{Agent: a.state.Agent, ID: j.ID, Copies: j.Copies, PDF: j.PDF}
	return a.spoolCopy(ctx)
}

func (a *agent) spoolCopy(ctx context.Context) error {
	// Checkpoint each individual submission before CUPS can accept it.
	a.state.Phase = "submitting"
	if err := a.save(); err != nil {
		return err
	}
	title := fmt.Sprintf("label-%s-copy-%d", a.state.ID, a.state.Completed+1)
	args := []string{"-d", a.queue, "-t", title, "-n", "1", "-o", "orientation-requested=4", "-o", "document-format=application/pdf"}
	if a.media != "" {
		args = append(args, "-o", "media="+a.media)
	}
	command := exec.CommandContext(ctx, "lp", args...)
	command.Stdin = bytes.NewReader(a.state.PDF)
	out, err := command.CombinedOutput()
	m := requestID.FindSubmatch(out)
	if err != nil || m == nil || !strings.HasPrefix(string(m[1]), a.queue+"-") {
		a.finish("uncertain", "CUPS submission could not be confirmed; inspect the job title before reprinting")
	} else {
		a.state.Phase = "spooled"
		a.state.CupsID = string(m[1])
		a.state.Receipts = append(a.state.Receipts, a.state.CupsID)
		log.Printf("job=%s copy=%d/%d cups=%s accepted", a.state.ID, a.state.Completed+1, a.state.Copies, a.state.CupsID)
	}
	return a.save()
}

func (a *agent) finish(state, detail string) {
	a.state.Phase = state
	a.state.Detail = detail
	a.state.PDF = nil
}

func sheets(attrs []byte, pattern *regexp.Regexp) int {
	if match := pattern.FindSubmatch(attrs); match != nil {
		count, _ := strconv.Atoi(string(match[1]))
		return count
	}
	return 0
}

func (a *agent) observe(ctx context.Context) error {
	id := strings.TrimPrefix(a.state.CupsID, a.queue+"-")
	if _, err := strconv.Atoi(id); err != nil {
		return errors.New("invalid CUPS job id in journal")
	}
	command := exec.CommandContext(ctx, "ipptool", "-tv", "-T", "8", "ipp://localhost/jobs/"+id, "/usr/share/cups/ipptool/get-job-attributes.test")
	out, err := command.CombinedOutput()
	if bytes.Contains(out, []byte("client-error-not-found")) || bytes.Contains(out, []byte("client-error-gone")) {
		a.finish("uncertain", "CUPS no longer retains this job")
	} else if m := ippState.FindSubmatch(out); m != nil && err == nil {
		switch string(m[1]) {
		case "completed":
			completed := sheets(out, ippSheets)
			expected := sheets(out, ippExpectedSheets)
			if a.state.Copies == 0 || completed == 0 || (expected > 0 && completed != expected) {
				a.finish("uncertain", fmt.Sprintf("CUPS receipt did not confirm output for copy %d", a.state.Completed+1))
				break
			}
			a.state.Completed++
			if a.state.Completed == a.state.Copies {
				a.finish("printed", fmt.Sprintf("CUPS confirmed %d of %d copies", a.state.Completed, a.state.Copies))
			} else {
				a.state.Phase = "ready"
			}
		case "aborted", "canceled":
			a.finish("failed", "CUPS reported "+string(m[1]))
		default:
			return nil
		}
	} else {
		return fmt.Errorf("could not read CUPS status for %s", a.state.CupsID)
	}
	return a.save()
}

func (a *agent) step(ctx context.Context) error {
	switch a.state.Phase {
	case "":
		var j job
		status, err := a.post(ctx, "/v1/agent/claim", map[string]string{"agent": a.state.Agent, "job_id": a.pending}, &j)
		if err != nil {
			return err
		}
		expected := a.pending
		a.pending = ""
		if status == 204 {
			return nil
		}
		if j.ID != expected {
			return errors.New("claimed job differs from notification")
		}
		return a.submit(ctx, j)
	case "ready":
		return a.spoolCopy(ctx)
	case "submitting":
		a.finish("uncertain", "Restart during CUPS submission; inspect the job title before reprinting")
		return a.save()
	case "spooled":
		return a.observe(ctx)
	case "printed", "failed", "uncertain":
		body := map[string]any{"agent": a.state.Agent, "state": a.state.Phase, "cups_id": a.state.CupsID, "detail": a.state.Detail}
		if a.state.Copies > 0 {
			body["completed_copies"] = a.state.Completed
			body["cups_ids"] = append([]string{}, a.state.Receipts...)
		}
		_, err := a.post(ctx, "/v1/agent/jobs/"+a.state.ID+"/outcome", body, nil)
		if err != nil {
			return err
		}
		log.Printf("job=%s cups=%s state=%s", a.state.ID, a.state.CupsID, a.state.Phase)
		a.lastJob = a.state.ID
		a.state = journal{Agent: a.state.Agent}
		return a.save()
	default:
		return errors.New("unknown journal phase")
	}
}

func run() error {
	a := agent{base: strings.TrimRight(os.Getenv("LABEL_SERVER"), "/"), queue: os.Getenv("CUPS_PRINTER_NAME"), media: os.Getenv("CUPS_MEDIA"), dir: os.Getenv("STATE_DIRECTORY")}
	u, err := url.Parse(a.base)
	if err != nil || u.Scheme != "https" || u.Host == "" || u.User != nil {
		return errors.New("LABEL_SERVER must be an HTTPS origin")
	}
	b, err := os.ReadFile(os.Getenv("LABEL_AGENT_TOKEN_FILE"))
	if err != nil {
		return err
	}
	a.token = strings.TrimSpace(string(b))
	if a.token == "" || a.queue == "" || a.dir == "" {
		return errors.New("missing token, queue, or state directory")
	}
	a.client = &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	lock, err := os.OpenFile(filepath.Join(a.dir, "agent.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return errors.New("another agent uses this state directory")
	}
	data, err := os.ReadFile(filepath.Join(a.dir, "journal.json"))
	if errors.Is(err, os.ErrNotExist) {
		id := make([]byte, 16)
		if _, err = rand.Read(id); err != nil {
			return err
		}
		a.state.Agent = hex.EncodeToString(id)
		if err = a.save(); err != nil {
			return err
		}
	} else if err != nil {
		return err
	} else if err = json.Unmarshal(data, &a.state); err != nil {
		return err
	}
	if !jobID.MatchString(a.state.Agent) {
		return errors.New("invalid identity in journal")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	broker, notifications, err := subscribe(a.state.Agent)
	if err != nil {
		return err
	}
	defer broker.Disconnect(200)
	delay := time.Second
	for ctx.Err() == nil {
		if a.state.Phase == "" && a.pending == "" {
			select {
			case <-ctx.Done():
				return nil
			case a.pending = <-notifications:
				if a.pending == a.lastJob {
					a.pending = ""
					continue
				}
			}
		}
		stepCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err = a.step(stepCtx)
		cancel()
		if err != nil {
			// On disk failure stop before performing another external side effect.
			var fsErr *os.PathError
			if errors.As(err, &fsErr) {
				return err
			}
			log.Printf("waiting: %v", err)
			delay = min(30*time.Second, 2*delay)
		} else if a.state.Phase == "" {
			continue
		} else {
			delay = time.Second
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(delay):
		}
	}
	return nil
}
func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
