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

    def test_http_preparers_and_printer_scope(self):
        http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        http.queue = self.q
        http.credentials = [{"sha256": hashlib.sha256(token.encode()).hexdigest(), "role": role, "printer": printer}
                            for token, role, printer in [("s", "submit", "a"), ("p", "agent", "a"), ("f", "submit", "b")]]
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        def req(path, token, data=None, mime="application/json"):
            headers = {"Authorization": "Bearer " + token, "Content-Type": mime, "Idempotency-Key": "test-key"}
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


if __name__ == "__main__":
    unittest.main()
