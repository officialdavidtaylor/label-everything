import concurrent.futures
import datetime
import hashlib
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from leftovers import render
from server import Handler, Queue


class CoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.db = os.path.join(self.temp.name, 'test.sqlite')
        self.q = Queue(self.db)

    def test_concurrent_submission_claim_and_outcome_replay(self):
        def submit(_):
            return self.q.submit("a", "key", "same", b"%PDF-test", 1)["id"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
            jobs = list(pool.map(submit, range(8)))
        self.assertEqual(len(set(jobs)), 1)
        claimed = self.q.claim("a", "first")
        self.assertEqual(Queue(self.db).claim("a", "first"), claimed)
        with self.assertRaisesRegex(Exception, "Another agent"):
            self.q.claim("a", "different")
        self.assertIsNone(self.q.claim("b", "first"))
        args = ("a", "first", jobs[0], "printed", "dymo-1", "CUPS reported completed")
        self.assertEqual(self.q.finish(*args), self.q.finish(*args))
        self.assertIsNone(self.q.claim("a", "first"))
        self.assertEqual(self.q.get("a", jobs[0])["state"], "printed")
        with self.assertRaisesRegex(Exception, "different content"):
            self.q.submit("a", "key", "changed", b"%PDF-changed", 1)
        self.assertNotEqual(self.q.submit("b", "key", "same", b"%PDF-test", 1)["id"], jobs[0])

    def test_leftover_template(self):
        pdf, copies = render({"labelText": "Roasted butternut squash with toasted pumpkin seeds",
                              "quantity": 2, "dateDescriptor": "packed:"}, datetime.date(2026, 12, 4))
        self.assertEqual(copies, 2)
        self.assertIn(b"/MediaBox [0 0 153 72]", pdf)
        self.assertIn(b"packed: 2026-12-04".hex().encode(), pdf)
        self.assertGreater(pdf.count(b" Tj ET"), 2)
        with self.assertRaises(ValueError):
            render({"labelText": "Example", "quantity": 21})

    def test_retained_head_and_partial_outcome(self):
        first = self.q.submit("a", "1", "first", b"%PDF-test", 3)["id"]
        second = self.q.submit("a", "2", "second", b"%PDF-test", 1)["id"]
        other = self.q.submit("b", "1", "other", b"%PDF-test", 1)["id"]
        self.assertEqual(Queue(self.db).ready_jobs(), {"a": first, "b": other})
        self.assertIsNone(self.q.claim("a", "agent", second))
        self.assertEqual(self.q.claim("a", "agent", first)["copies"], 3)
        self.assertEqual(self.q.ready_jobs()["a"], first)
        with self.assertRaisesRegex(Exception, "copy count"):
            self.q.finish("a", "agent", first, "printed", "dymo-2", "", 1, ["dymo-1", "dymo-2"])
        args = ("a", "agent", first, "uncertain", "dymo-2", "copy 2 unconfirmed", 1, ["dymo-1", "dymo-2"])
        outcome = self.q.finish(*args)
        self.assertEqual(outcome, self.q.finish(*args))
        self.assertEqual(outcome["completed_copies"], 1)
        self.assertEqual(outcome["cups_ids"], ["dymo-1", "dymo-2"])
        self.assertEqual(self.q.ready_jobs()["a"], second)
        self.assertIsNone(self.q.claim("a", "agent", first))
        self.assertIsNone(self.q.claim("a", "agent", other))
        self.assertEqual(self.q.claim("a", "agent", second)["id"], second)

    def test_http_preparers_and_printer_scope(self):
        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        http.queue = self.q
        http.credentials = [{"sha256": hashlib.sha256(token.encode()).hexdigest(), "role": role, "printer": printer}
                            for token, role, printer in [("s", "submit", "a"), ("p", "agent", "a"), ("f", "submit", "b")]]
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        def req(path, token, data=None, mime="application/json", key="test-key"):
            headers = {"Authorization": "Bearer " + token, "Content-Type": mime, "Idempotency-Key": key}
            request = urllib.request.Request(f"http://127.0.0.1:{http.server_port}" + path, data=data, headers=headers)
            try:
                with urllib.request.urlopen(request) as response:
                    return response.status, json.loads(response.read() or b"null")
            except urllib.error.HTTPError as exc:
                return exc.code, None
        status, job = req("/api/v1/print-leftover-label", "s", b'{"labelText":"Soup"}')
        self.assertEqual(status, 202)
        self.assertEqual(req("/v1/jobs/"+job["id"], "f")[0], 404)
        self.assertEqual(req("/v1/agent/claim", "s", b"{}")[0], 403)
        self.assertEqual(req("/v1/agent/claim", "p", json.dumps({"agent":"a"*32}).encode())[1]["id"], job["id"])
        self.assertEqual(req("/v1/documents", "f", render({"labelText":"Nutrition"})[0], "application/pdf")[0], 202)

        label_path = "/api/v1/print-leftover-label"
        dated_label = b'{"labelText":"Soup","date":"2024-02-29"}'
        status, dated_job = req(label_path, "s", dated_label, key="dated-label")
        self.assertEqual(status, 202)
        self.assertEqual(req(label_path, "s", dated_label, key="dated-label"), (202, dated_job))
        self.assertEqual(req(label_path, "s", b'{"labelText":"Soup","date":"2024-02-28"}', key="dated-label")[0], 409)
        with self.q.connection() as db:
            pdf = db.execute("SELECT pdf FROM jobs WHERE id=?", (dated_job["id"],)).fetchone()["pdf"]
        self.assertIn(b"made: 2024-02-29".hex().encode(), pdf)

        for date in (None, 20240229, "20230228", "2023-W05-3", "2026-02-29", "2026-12-06T00:00:00Z"):
            with self.subTest(date=date):
                invalid_label = json.dumps({"labelText": "Soup", "date": date}).encode()
                self.assertEqual(req(label_path, "s", invalid_label, key="invalid-date")[0], 400)


if __name__ == "__main__":
    unittest.main()
