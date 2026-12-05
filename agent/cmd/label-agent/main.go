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
	Agent  string `json:"agent"`
	ID     string `json:"id,omitempty"`
	Phase  string `json:"phase,omitempty"`
	CupsID string `json:"cups_id,omitempty"`
	Detail string `json:"detail,omitempty"`
}
type agent struct {
	base, token, queue, media, dir string
	client                         *http.Client
	state                          journal
}

var jobID = regexp.MustCompile("^[0-9a-f]{32}$")
var requestID = regexp.MustCompile(`(?m)^request id is ([^\s]+-[0-9]+)\b`)
var ippState = regexp.MustCompile(`(?m)^\s*job-state \(enum\) = ([a-z-]+)\s*$`)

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
	// Persist intent before CUPS can accept the job. An ambiguous restart requires inspection.
	a.state = journal{Agent: a.state.Agent, ID: j.ID, Phase: "submitting"}
	if err := a.save(); err != nil {
		return err
	}
	args := []string{"-d", a.queue, "-t", "label-" + j.ID, "-n", strconv.Itoa(j.Copies), "-o", "orientation-requested=4", "-o", "document-format=application/pdf"}
	if a.media != "" {
		args = append(args, "-o", "media="+a.media)
	}
	command := exec.CommandContext(ctx, "lp", args...)
	command.Stdin = bytes.NewReader(j.PDF)
	out, err := command.CombinedOutput()
	m := requestID.FindSubmatch(out)
	if err != nil || m == nil || !strings.HasPrefix(string(m[1]), a.queue+"-") {
		a.state.Phase = "uncertain"
		a.state.Detail = "CUPS submission could not be confirmed; inspect the job title before reprinting"
	} else {
		a.state.Phase = "spooled"
		a.state.CupsID = string(m[1])
		log.Printf("job=%s cups=%s accepted", j.ID, a.state.CupsID)
	}
	return a.save()
}

func (a *agent) observe(ctx context.Context) error {
	id := strings.TrimPrefix(a.state.CupsID, a.queue+"-")
	if _, err := strconv.Atoi(id); err != nil {
		return errors.New("invalid CUPS job id in journal")
	}
	command := exec.CommandContext(ctx, "ipptool", "-tv", "-T", "8", "ipp://localhost/jobs/"+id, "/usr/share/cups/ipptool/get-job-attributes.test")
	out, err := command.CombinedOutput()
	if bytes.Contains(out, []byte("client-error-not-found")) || bytes.Contains(out, []byte("client-error-gone")) {
		a.state.Phase = "uncertain"
		a.state.Detail = "CUPS no longer retains this job"
	} else if m := ippState.FindSubmatch(out); m != nil && err == nil {
		switch string(m[1]) {
		case "completed":
			a.state.Phase = "printed"
			a.state.Detail = "CUPS reported completed"
		case "aborted", "canceled":
			a.state.Phase = "failed"
			a.state.Detail = "CUPS reported " + string(m[1])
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
		status, err := a.post(ctx, "/v1/agent/claim", map[string]string{"agent": a.state.Agent}, &j)
		if err != nil || status == 204 {
			return err
		}
		return a.submit(ctx, j)
	case "submitting":
		a.state.Phase = "uncertain"
		a.state.Detail = "Restart during CUPS submission; inspect the job title before reprinting"
		return a.save()
	case "spooled":
		return a.observe(ctx)
	case "printed", "failed", "uncertain":
		_, err := a.post(ctx, "/v1/agent/jobs/"+a.state.ID+"/outcome", map[string]string{"agent": a.state.Agent, "state": a.state.Phase, "cups_id": a.state.CupsID, "detail": a.state.Detail}, nil)
		if err != nil {
			return err
		}
		log.Printf("job=%s cups=%s state=%s", a.state.ID, a.state.CupsID, a.state.Phase)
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
	delay := time.Second
	for ctx.Err() == nil {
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
			delay = 3 * time.Second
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
