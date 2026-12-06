"""Authenticated, single-server label queue backed by SQLite on durable storage."""
import base64
import contextlib
import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from leftovers import render

MAX_PDF = 1024 * 1024
JOB = r"([a-f0-9]{32})"
TERMINAL = {"printed", "failed", "uncertain"}


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def check(ok, status, message):
    if not ok:
        raise Problem(status, message)


class Queue:
    def __init__(self, path, on_change=lambda: None):
        self.path = path
        self.on_change = on_change
        with self.connection() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY, printer TEXT NOT NULL, request_key TEXT NOT NULL,
                    fingerprint TEXT NOT NULL, pdf BLOB, copies INTEGER NOT NULL,
                    state TEXT NOT NULL DEFAULT 'queued', agent TEXT, cups_id TEXT, detail TEXT,
                    created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
                    UNIQUE(printer, request_key)
                );
                CREATE INDEX IF NOT EXISTS queue_order ON jobs(printer,state,created);
                CREATE UNIQUE INDEX IF NOT EXISTS one_inflight ON jobs(printer) WHERE state='claimed';
            """)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(jobs)")}
            if "completed_copies" not in columns:
                db.execute("ALTER TABLE jobs ADD COLUMN completed_copies INTEGER")
            if "cups_ids" not in columns:
                db.execute("ALTER TABLE jobs ADD COLUMN cups_ids TEXT")

    @contextlib.contextmanager
    def connection(self):
        with contextlib.closing(sqlite3.connect(self.path, timeout=10)) as db:
            db.row_factory = sqlite3.Row
            with db:
                yield db

    @staticmethod
    def status(row):
        result = {key: row[key] for key in ("id", "printer", "state", "copies", "created", "cups_id", "detail",
                                           "completed_copies")}
        result["cups_ids"] = json.loads(row["cups_ids"]) if row["cups_ids"] is not None else None
        return result

    def submit(self, printer, key, fingerprint, pdf, copies):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            found = db.execute("SELECT * FROM jobs WHERE printer=? AND request_key=?", (printer, key)).fetchone()
            if found:
                check(found["fingerprint"] == fingerprint, 409, "Submission key already used for different content")
                return self.status(found)
            job = uuid.uuid4().hex
            db.execute("INSERT INTO jobs(id,printer,request_key,fingerprint,pdf,copies) VALUES(?,?,?,?,?,?)",
                       (job, printer, key, fingerprint, pdf, copies))
            result = self.status(db.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone())
        self.on_change()
        return result

    def get(self, printer, job):
        with self.connection() as db:
            row = db.execute("SELECT * FROM jobs WHERE printer=? AND id=?", (printer, job)).fetchone()
            check(row, 404, "Job not found")
            return self.status(row)

    def ready_jobs(self):
        with self.connection() as db:
            return dict(db.execute("""
                SELECT printer, id FROM (
                    SELECT printer, id, ROW_NUMBER() OVER (PARTITION BY printer ORDER BY state,created,rowid) AS rank
                    FROM jobs WHERE state IN ('claimed','queued')
                ) WHERE rank=1
            """).fetchall())

    def claim(self, printer, agent, expected_job=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM jobs WHERE printer=? AND state='claimed'", (printer,)).fetchone()
            if row:
                if expected_job is not None and row["id"] != expected_job:
                    return None
                check(row["agent"] == agent, 409, "Another agent owns the active job")
            else:
                row = db.execute("SELECT * FROM jobs WHERE printer=? AND state='queued' ORDER BY created,rowid LIMIT 1",
                                 (printer,)).fetchone()
                if not row or (expected_job is not None and row["id"] != expected_job):
                    return None
                db.execute("UPDATE jobs SET state='claimed',agent=? WHERE id=?", (agent, row["id"]))
            return {"id": row["id"], "copies": row["copies"], "pdf": base64.b64encode(row["pdf"]).decode()}

    def finish(self, printer, agent, job, state, cups_id, detail, completed_copies=None, cups_ids=None):
        encoded_ids = json.dumps(cups_ids) if cups_ids is not None else None
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM jobs WHERE printer=? AND id=?", (printer, job)).fetchone()
            check(row, 404, "Job not found")
            check(row["agent"] == agent, 409, "Job belongs to a different agent")
            if completed_copies is not None:
                check(completed_copies <= row["copies"] and len(cups_ids) <= row["copies"] and
                      (state != "printed" or completed_copies == row["copies"]),
                      400, "Outcome copy count does not match the job")
            if row["state"] in TERMINAL:
                check((row["state"], row["cups_id"], row["detail"], row["completed_copies"], row["cups_ids"]) ==
                      (state, cups_id, detail, completed_copies, encoded_ids),
                      409, "Job already has a different outcome")
            else:
                check(row["state"] == "claimed", 409, "Job has not been claimed")
                db.execute("UPDATE jobs SET state=?,cups_id=?,detail=?,completed_copies=?,cups_ids=?,pdf=NULL WHERE id=?",
                           (state, cups_id, detail, completed_copies, encoded_ids, job))
            result = self.status(db.execute("SELECT * FROM jobs WHERE id=?", (job,)).fetchone())
        self.on_change()
        return result


class Handler(BaseHTTPRequestHandler):
    server_version = "LabelEverything/1"
    timeout = 15

    def reply(self, status, data=None):
        body = json.dumps(data).encode() if data is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if body:
            self.wfile.write(body)

    def identity(self, role):
        header = self.headers.get("Authorization", "")
        check(header.startswith("Bearer ") and len(header) <= 512, 401, "Bearer credential required")
        digest = hashlib.sha256(header[7:].encode()).hexdigest()
        for credential in self.server.credentials:
            if hmac.compare_digest(credential["sha256"], digest):
                check(credential["role"] == role, 403, "Credential has a different role")
                return credential["printer"]
        raise Problem(401, "Invalid credential")

    def read_body(self, limit):
        length = self.headers.get("Content-Length", "")
        check(length.isdigit(), 411, "Content-Length required")
        size = int(length)
        check(0 < size <= limit, 413, "Body is empty or too large")
        body = self.rfile.read(size)
        check(len(body) == size, 400, "Incomplete body")
        return body

    def read_json(self):
        check(self.headers.get_content_type() == "application/json", 415, "JSON required")
        value = json.loads(self.read_body(8192))
        check(isinstance(value, dict), 400, "Expected a JSON object")
        return value

    def serve(self):
        path = self.path
        queue = self.server.queue
        if self.command == "GET":
            if path == "/healthz":
                with queue.connection() as db:
                    db.execute("SELECT 1 FROM jobs LIMIT 1")
                return self.reply(200, {"ok": True})
            match = re.fullmatch("/v1/jobs/" + JOB, path)
            check(match, 404, "Route not found")
            return self.reply(200, queue.get(self.identity("submit"), match[1]))
        if path in ("/api/v1/print-leftover-label", "/v1/documents"):
            printer = self.identity("submit")
            key = self.headers.get("Idempotency-Key")
            if path == "/api/v1/print-leftover-label":
                payload = self.read_json()
                pdf, copies = render(payload)
                content = json.dumps(payload, sort_keys=True, ensure_ascii=True, separators=(",", ":")).encode()
                if key is None:
                    key = uuid.uuid4().hex
            else:
                check(self.headers.get_content_type() == "application/pdf", 415, "PDF required")
                pdf = self.read_body(MAX_PDF)
                copies = int(self.headers.get("X-Copies", "1"))
                check(1 <= copies <= 20 and pdf.startswith(b"%PDF-") and b"%%EOF" in pdf[-1024:],
                      400, "Expected a PDF and 1 to 20 copies")
                content = pdf
            check(key and re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", key), 400, "Invalid Idempotency-Key")
            fingerprint = hashlib.sha256(f"{path}/{copies}/".encode() + content).hexdigest()
            return self.reply(202, queue.submit(printer, key, fingerprint, pdf, copies))
        match = re.fullmatch("/v1/agent/jobs/" + JOB + "/outcome", path)
        check(path == "/v1/agent/claim" or match, 404, "Route not found")
        printer = self.identity("agent")
        body = self.read_json()
        agent = body.get("agent")
        check(isinstance(agent, str) and re.fullmatch(r"[a-f0-9]{32}", agent), 400, "Invalid agent identity")
        if not match:
            expected = body.get("job_id")
            check(expected is None or isinstance(expected, str) and re.fullmatch(JOB, expected), 400, "Invalid job ID")
            job = queue.claim(printer, agent, expected)
            return self.reply(200 if job else 204, job)
        state, cups_id, detail = (body.get(key) for key in ("state", "cups_id", "detail"))
        check(isinstance(state, str) and state in TERMINAL and isinstance(detail, str) and len(detail) <= 240
              and isinstance(cups_id, str) and len(cups_id) <= 120, 400, "Invalid outcome")
        check(state != "printed" or cups_id, 400, "Printed jobs require a spool ID")
        completed, receipts = body.get("completed_copies"), body.get("cups_ids")
        if completed is not None or receipts is not None:
            check(type(completed) is int and completed >= 0 and isinstance(receipts, list)
                  and completed <= len(receipts) <= 20
                  and all(isinstance(receipt, str) and 0 < len(receipt) <= 120 for receipt in receipts)
                  and (receipts[-1] if receipts else "") == cups_id,
                  400, "Invalid copy counts or spool IDs")
        return self.reply(200, queue.finish(printer, agent, match[1], state, cups_id, detail, completed, receipts))

    def handle_request(self):
        try:
            self.serve()
        except Problem as exc:
            self.reply(exc.status, {"error": str(exc)})
        except (ValueError, UnicodeError) as exc:
            self.reply(400, {"error": str(exc)})
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            pass
        except Exception:
            logging.exception("Request failed")
            self.reply(500, {"error": "Internal server error"})

    do_POST = do_GET = handle_request


def main():
    os.umask(0o077)
    with open(os.environ["LABEL_CREDENTIALS"], encoding="utf-8") as config:
        credentials = json.load(config)
    seen = set()
    if not isinstance(credentials, list) or not credentials:
        raise ValueError("Configure credentials for at least one printer")
    for item in credentials:
        if (item["role"] not in ("agent", "submit") or not re.fullmatch("[a-f0-9]{64}", item["sha256"])
                or not re.fullmatch("[a-zA-Z0-9_-]{1,64}", item["printer"]) or item["sha256"] in seen):
            raise ValueError("Invalid or duplicated credential")
        seen.add(item["sha256"])
    server = ThreadingHTTPServer(("0.0.0.0", int(os.getenv("PORT", "8080"))), Handler)
    server.credentials = credentials
    changed = threading.Event()
    server.queue = Queue(os.environ["LABEL_DATABASE"], changed.set)
    if os.getenv("LABEL_MQTT_HOST"):
        from notifications import JobNotifications
        printers = {item["printer"] for item in credentials}
        JobNotifications(server.queue, printers, changed).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
