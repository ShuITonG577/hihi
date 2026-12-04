import concurrent.futures
import http.client
import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "sync-server"))
import server


EVENT = {
    "id": "课程-1", "title": "示例日程", "date": "2026-06-05",
    "start": "09:03", "end": "09:29", "color": "coral", "notes": "第一行\n第二行",
}
ACCOUNT = {"email": "test@example.invalid", "name": "测试用户", "password": "example-password"}


class DatabaseTests(unittest.TestCase):
    def test_conflict_uses_one_connection_and_all_connections_close(self):
        with tempfile.TemporaryDirectory() as folder:
            db = server.Database(Path(folder) / "dayflow.db")
            connections = []
            connect = db.connect

            def track():
                connection = connect()
                connections.append(connection)
                return connection

            with patch.object(db, "connect", side_effect=track):
                user = db.create_user(**ACCOUNT)
                self.assertEqual(db.find_user_by_email(ACCOUNT["email"])["id"], user["id"])
                token = db.create_session(user["id"])
                self.assertEqual(db.user_for_token(token)["id"], user["id"])
                self.assertEqual(db.get_snapshot(user["id"])["revision"], 0)
                saved, _ = db.save_snapshot(user["id"], 0, {"events": [EVENT]})
                before_conflict = len(connections)
                rejected, current = db.save_snapshot(user["id"], 0, {"events": []})
                self.assertIsNone(rejected)
                self.assertEqual(current, saved)
                self.assertEqual(len(connections), before_conflict + 1)
                db.delete_session(token)
                self.assertIsNone(db.user_for_token(token))
                for _ in range(64):
                    db.get_snapshot(user["id"])
            for connection in connections:
                with self.assertRaises(server.sqlite3.ProgrammingError):
                    connection.execute("SELECT 1")

    def test_concurrent_writers_get_one_revision_and_one_conflict(self):
        with tempfile.TemporaryDirectory() as folder:
            db = server.Database(Path(folder) / "dayflow.db")
            user = db.create_user(**ACCOUNT)
            with concurrent.futures.ThreadPoolExecutor(2) as pool:
                futures = [pool.submit(db.save_snapshot, user["id"], 0, {"events": [EVENT]}) for _ in range(2)]
                outcomes = [future.result() for future in futures]
            self.assertEqual(sum(saved is not None for saved, _ in outcomes), 1)
            self.assertEqual(sum(current is not None for _, current in outcomes), 1)
            self.assertEqual(db.get_snapshot(user["id"])["revision"], 1)

    def test_unknown_user_hashes_password_with_configured_work_factor(self):
        with patch.object(server, "password_hash", wraps=server.password_hash) as digest:
            self.assertFalse(server.Database.verify_password(None, ACCOUNT["password"]))
            digest.assert_called_once_with(ACCOUNT["password"], server.DUMMY_SALT, server.PBKDF2_ITERATIONS)


class RateLimitTests(unittest.TestCase):
    def test_limit_bounds_keys_and_evicts_expired_entries(self):
        limiter = server.AuthLimits()
        with patch.object(server, "RATE_LIMIT_MAX_KEYS", 2), patch.object(server.time, "monotonic", return_value=1) as now:
            limiter.check(("login-ip", "one", 8), ("login-email", "one", 8))
            with self.assertRaises(server.ApiError) as error:
                limiter.check(("login-ip", "two", 8))
            self.assertEqual(error.exception.status, 429)
            now.return_value += server.LOGIN_WINDOW_SECONDS + 1
            limiter.check(("login-ip", "two", 8))
            self.assertEqual(set(limiter.attempts), {("login-ip", "two")})

    def test_two_limits_do_not_rely_on_same_ip_and_email_combination(self):
        limiter = server.AuthLimits()
        limiter.check(("ip", "one", 1), ("email", "one", 1))
        with self.assertRaises(server.ApiError):
            limiter.check(("ip", "one", 1), ("email", "two", 1))
        with self.assertRaises(server.ApiError):
            limiter.check(("ip", "two", 1), ("email", "one", 1))
        limiter.check(("ip", "two", 1), ("email", "two", 1))


class QuietHandler(server.SyncHandler):
    def log_message(self, *_):
        pass


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        db = server.Database(Path(self.folder.name) / "dayflow.db")
        self.server = server.SyncServer(
            ("127.0.0.1", 0), QuietHandler, db, cors_origins=["https://dayflow.example.invalid"],
            request_timeout=1,
        )
        worker = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        self.addCleanup(worker.join)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.port = self.server.server_port
        self.connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=3)
        self.addCleanup(self.connection.close)

    def request(self, method, path, data=None, headers=None):
        headers = dict(headers or {})
        body = None
        if data is not None:
            headers["Content-Type"] = "application/json"
            body = json.dumps(data).encode()
        self.connection.request(method, path, body=body, headers=headers)
        response = self.connection.getresponse()
        content = response.read()
        return response.status, dict(response.getheaders()), json.loads(content) if content else None

    def session(self):
        status, _, payload = self.request("POST", "/api/auth/register", ACCOUNT)
        self.assertEqual(status, 201)
        return {"Authorization": f"Bearer {payload['token']}"}

    def test_head_never_writes_body_for_success_or_error(self):
        auth = self.session()
        for path, headers in (("/api/health", {}), ("/api/sync", auth), ("/api/sync", {}),
                              ("/api/missing", {}), ("/missing", {})):
            with self.subTest(path=path, headers=bool(headers)):
                get_status, get_headers, _ = self.request("GET", path, headers=headers)
                head_status, head_headers, body = self.request("HEAD", path, headers=headers)
                self.assertEqual(head_status, get_status)
                self.assertEqual(head_headers["Content-Length"], get_headers["Content-Length"])
                self.assertIsNone(body)
                # A body accidentally sent for HEAD corrupts the next status line
                # on the same HTTP/1.1 connection.
                self.assertEqual(self.request("GET", "/api/health")[0], 200)

    def test_cors_and_private_network_access_are_origin_specific(self):
        for origin in ("https://appassets.local", "https://dayflow.example.invalid", f"http://127.0.0.1:{self.port}"):
            status, headers, _ = self.request("OPTIONS", "/api/sync", headers={
                "Origin": origin, "Access-Control-Request-Private-Network": "true",
            })
            self.assertEqual(status, 204)
            self.assertEqual(headers["Access-Control-Allow-Origin"], origin)
            self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        status, headers, _ = self.request("POST", "/api/auth/register", ACCOUNT, {
            "Origin": "https://outside.example.invalid",
        })
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        self.assertNotIn("Access-Control-Allow-Private-Network", headers)
        self.assertNotIn("Access-Control-Allow-Origin", self.request("GET", "/api/health")[1])
        self.assertIsNone(self.server.database.find_user_by_email(ACCOUNT["email"]))

    def test_forwarded_metadata_requires_explicit_loopback_proxy(self):
        headers = {"Host": "calendar.example.invalid", "Origin": "https://calendar.example.invalid",
                   "X-Forwarded-Proto": "https"}
        self.assertEqual(self.request("GET", "/api/health", headers=headers)[0], 403)
        self.server.trust_proxy = True
        self.assertEqual(self.request("GET", "/api/health", headers=headers)[0], 200)
        with patch.object(self.server.auth_limits, "check") as limit:
            self.request("POST", "/api/auth/register", ACCOUNT, {
                "X-Forwarded-For": "192.0.2.20, 198.51.100.8",
            })
            limit.assert_called_once_with(("register-ip", "198.51.100.8", server.REGISTER_MAX_IP))

    def test_invalid_auth_types_and_registration_limit(self):
        for field in ("email", "password", "name"):
            for path in ("/api/auth/register", "/api/auth/login"):
                self.assertEqual(self.request("POST", path, ACCOUNT | {field: []})[0], 400)
        for index in range(server.REGISTER_MAX_IP):
            self.assertEqual(self.request("POST", "/api/auth/register", ACCOUNT | {
                "email": f"user{index}@example.invalid",
            })[0], 201)
        self.assertEqual(self.request("POST", "/api/auth/register", ACCOUNT)[0], 429)

    def test_snapshot_rejects_invalid_fields_conflicts_and_excess_without_data_loss(self):
        auth = self.session()
        for event in [EVENT | {"id": 1}, EVENT | {"date": "2026-02-30"}, EVENT | {"start": "24:00"},
                      EVENT | {"end": "09:02"}, EVENT | {"notes": ["bad"]}, EVENT | {"title": "a" * 81}]:
            self.assertEqual(self.request("PUT", "/api/sync", {"baseRevision": 0, "data": {"events": [event]}}, auth)[0], 400)
        for base in (True, -1, "0"):
            self.assertEqual(self.request("PUT", "/api/sync", {"baseRevision": base, "data": {"events": []}}, auth)[0], 400)
        self.assertEqual(self.request("PUT", "/api/sync", {
            "baseRevision": 0, "data": {"events": [EVENT] * (server.MAX_EVENTS + 1)},
        }, auth)[0], 413)
        status, _, saved = self.request("PUT", "/api/sync", {"baseRevision": 0, "data": {"events": [EVENT, EVENT]}}, auth)
        self.assertEqual(status, 200)
        self.assertEqual(saved["data"]["events"], [EVENT])
        self.assertEqual(self.request("PUT", "/api/sync", {
            "baseRevision": 1, "data": {"events": [EVENT, EVENT | {"title": "不同内容"}]},
        }, auth)[0], 400)
        status, _, conflict = self.request("PUT", "/api/sync", {"baseRevision": 0, "data": {"events": []}}, auth)
        self.assertEqual(status, 409)
        self.assertEqual(conflict["current"], saved)
        self.assertEqual(self.request("GET", "/api/sync", headers=auth)[2], saved)
        self.assertEqual(self.request("POST", "/api/auth/logout", headers=auth)[0], 200)
        self.assertEqual(self.request("GET", "/api/sync", headers=auth)[0], 401)

    def test_request_framing_rejects_unsupported_and_over_limit_bodies(self):
        cases = [("Transfer-Encoding: chunked\r\n", 411), ("", 411),
                 (f"Content-Length: {server.MAX_BODY_BYTES + 1}\r\n", 413)]
        for framing, status in cases:
            with self.subTest(status=status, framing=framing):
                with socket.create_connection(("127.0.0.1", self.port), timeout=3) as connection:
                    connection.sendall(f"POST /api/auth/login HTTP/1.1\r\nHost: localhost\r\n{framing}\r\n".encode())
                    response = http.client.HTTPResponse(connection)
                    response.begin()
                    self.assertEqual(response.status, status)
                    self.assertEqual(response.getheader("Connection"), "close")
                    self.assertTrue(response.read())
                    self.assertEqual(connection.recv(1), b"")

    def test_request_read_deadline_limits_total_time(self):
        class Connection:
            def settimeout(self, remaining):
                self.remaining = remaining

            def recv_into(self, target):
                target[0] = 65
                return 1

        connection = Connection()
        reader = server.RequestInput(connection)
        reader.deadline = 30
        with patch.object(server.time, "monotonic", side_effect=[20, 29, 30]):
            self.assertEqual(reader.readinto(bytearray(1)), 1)
            self.assertEqual(connection.remaining, 10)
            self.assertEqual(reader.readinto(bytearray(1)), 1)
            self.assertEqual(connection.remaining, 1)
            with self.assertRaises(TimeoutError):
                reader.readinto(bytearray(1))

    def test_worker_pool_caps_connections_and_times_out_idle_clients(self):
        self.server.workers = threading.BoundedSemaphore(1)
        with socket.create_connection(("127.0.0.1", self.port), timeout=3) as idle:
            idle.sendall(b"GET /api/health HTTP/1.1\r\n")
            # Wait for the first connection to be scheduled before checking the cap.
            with self.assertRaises((ConnectionError, http.client.RemoteDisconnected)):
                self.request("GET", "/api/health")
            self.assertEqual(idle.recv(1), b"")
        self.connection.close()
        self.assertEqual(self.request("GET", "/api/health")[0], 200)

    def test_static_stream_read_error_does_not_append_second_response(self):
        class TruncatedFile:
            def __enter__(self):
                self.handle = open(server.APP_ROOT / "index.html", "rb")
                return self

            def __exit__(self, *_):
                self.handle.close()

            def fileno(self):
                return self.handle.fileno()

            def read(self, _):
                raise OSError("file stopped streaming")

        with patch.object(Path, "open", return_value=TruncatedFile()):
            self.connection.request("GET", "/index.html")
            response = self.connection.getresponse()
            self.assertEqual(response.status, 200)
            with self.assertRaises(http.client.IncompleteRead) as failure:
                response.read()
            self.assertEqual(failure.exception.partial, b"")


if __name__ == "__main__":
    unittest.main()
