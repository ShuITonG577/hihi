#!/usr/bin/env python3
"""Serve the Dayflow web app and its local SQLite snapshot API."""

from __future__ import annotations

import argparse
from collections import deque
from contextlib import closing
import datetime
import hashlib
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import io
import json
import mimetypes
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3
import sys
import threading
import time
from urllib.parse import unquote, urlsplit
import uuid


APP_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DB = Path(__file__).resolve().parent / "data" / "dayflow-sync.db"
APP_VERSION = json.loads((APP_ROOT / "version.json").read_text(encoding="utf-8"))["appVersion"]
MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_EVENTS = 5000
MAX_WORKERS = 24
REQUEST_TIMEOUT = 15
SESSION_DAYS = 30
PBKDF2_ITERATIONS = 210_000
DUMMY_SALT = secrets.token_bytes(16)
DUMMY_DIGEST = secrets.token_hex(32)
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
TIME_RE = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")
DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
COLORS = {"coral", "sage", "sky", "amber", "violet"}
MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
}
STATIC_ROOT_FILES = {"index.html", "manifest.webmanifest", "sw.js", "README.md", "LICENSE"}
STATIC_PREFIXES = ("assets/", "docs/")
APPASSETS_ORIGIN = "https://appassets.local"
LOGIN_WINDOW_SECONDS = 600
LOGIN_MAX_EMAIL = 8
LOGIN_MAX_IP = 30
REGISTER_MAX_IP = 4
RATE_LIMIT_MAX_KEYS = 4096


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def password_hash(password: str, salt: bytes, iterations: int) -> str:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations).hex()


def validate_text(value, field: str, limit: int, *, allow_newlines: bool = False) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise ApiError(400, "invalid_field", f"{field} 必须是长度不超过 {limit} 的字符串")
    if any((ord(char) < 32 and not (allow_newlines and char in "\t\n\r"))
           or 0xD800 <= ord(char) <= 0xDFFF or ord(char) == 127 for char in value):
        raise ApiError(400, "invalid_field", f"{field} 含有无效字符")
    return value


def auth_fields(body: dict, registering: bool) -> tuple[str, str, str]:
    email = validate_text(body.get("email"), "email", 254).strip().lower()
    password = body.get("password")
    if not isinstance(password, str) or len(password) > 128 or any(0xD800 <= ord(c) <= 0xDFFF for c in password):
        raise ApiError(400, "invalid_password", "密码必须是长度不超过 128 的字符串")
    name = validate_text(body.get("name", ""), "name", 40).strip()
    if not EMAIL_RE.fullmatch(email):
        raise ApiError(400, "invalid_email", "请输入有效的邮箱地址")
    if not password or (registering and len(password) < 8):
        raise ApiError(400, "invalid_password", "密码至少需要 8 个字符" if registering else "请输入密码")
    return email, password, name or email.split("@", 1)[0][:40]


def validate_snapshot(data) -> dict:
    if not isinstance(data, dict) or not isinstance(data.get("events"), list):
        raise ApiError(400, "invalid_data", "data.events 必须是数组")
    if len(data["events"]) > MAX_EVENTS:
        raise ApiError(413, "too_many_events", f"一次同步最多允许 {MAX_EVENTS} 条日程")
    by_id = {}
    for item in data["events"]:
        if not isinstance(item, dict):
            raise ApiError(400, "invalid_event", "每条日程必须是 JSON 对象")
        event = {
            "id": validate_text(item.get("id"), "id", 100),
            "title": validate_text(item.get("title"), "title", 80),
            "date": validate_text(item.get("date"), "date", 10),
            "start": validate_text(item.get("start"), "start", 5),
            "end": validate_text(item.get("end"), "end", 5),
            "color": validate_text(item.get("color", "coral"), "color", 12),
            "notes": validate_text(item.get("notes", ""), "notes", 500, allow_newlines=True),
        }
        try:
            if not DATE_RE.fullmatch(event["date"]):
                raise ValueError("invalid date format")
            datetime.date.fromisoformat(event["date"])
        except ValueError as error:
            raise ApiError(400, "invalid_event", "date 必须是有效的 YYYY-MM-DD 日期") from error
        if (not event["id"].strip() or not event["title"].strip() or event["color"] not in COLORS
                or not TIME_RE.fullmatch(event["start"]) or not TIME_RE.fullmatch(event["end"])
                or event["start"] >= event["end"]):
            raise ApiError(400, "invalid_event", "日程 ID、名称、颜色或起止时间无效")
        if by_id.setdefault(event["id"], event) != event:
            raise ApiError(400, "duplicate_event_id", "同一日程 ID 对应了不同内容")
    return {"events": list(by_id.values())}


class AuthLimits:
    def __init__(self):
        self.attempts: dict[tuple[str, str], deque[float]] = {}
        self.lock = threading.Lock()
        self.next_sweep = 0.0

    def check(self, *limits: tuple[str, str, int]):
        now = time.monotonic()
        cutoff = now - LOGIN_WINDOW_SECONDS
        entries = [(kind, value) for kind, value, _ in limits]
        with self.lock:
            if now >= self.next_sweep:
                self.attempts = {key: queue for key, queue in self.attempts.items() if queue[-1] > cutoff}
                self.next_sweep = now + 60
            if len(self.attempts) + sum(key not in self.attempts for key in entries) > RATE_LIMIT_MAX_KEYS:
                raise ApiError(429, "too_many_attempts", "尝试次数过多，请稍后再试")
            for key, (_, _, maximum) in zip(entries, limits):
                queue = self.attempts.get(key)
                if queue is not None:
                    while queue and queue[0] <= cutoff:
                        queue.popleft()
                    if not queue:
                        del self.attempts[key]
                    elif len(queue) >= maximum:
                        raise ApiError(429, "too_many_attempts", "尝试次数过多，请稍后再试")
            for key in entries:
                self.attempts.setdefault(key, deque()).append(now)


class Database:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._write_lock = threading.Lock()
        self.initialize()

    def connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(str(self.path), timeout=REQUEST_TIMEOUT)
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys=ON")
        except Exception:
            connection.close()
            raise
        return connection

    def initialize(self):
        with self._write_lock, closing(self.connect()) as connection, connection:
            connection.execute("PRAGMA journal_mode=WAL")
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    salt TEXT NOT NULL,
                    iterations INTEGER NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS snapshots (
                    user_id TEXT PRIMARY KEY,
                    revision INTEGER NOT NULL DEFAULT 0,
                    data TEXT NOT NULL,
                    updated_at INTEGER NOT NULL,
                    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
                CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
                """
            )

    def create_user(self, email: str, name: str, password: str) -> sqlite3.Row:
        salt = secrets.token_bytes(16)
        digest = password_hash(password, salt, PBKDF2_ITERATIONS)
        user_id = uuid.uuid4().hex
        created = now_ms()
        try:
            with self._write_lock, closing(self.connect()) as connection, connection:
                connection.execute(
                    "INSERT INTO users (id, email, name, password_hash, salt, iterations, created_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (user_id, email, name, digest, salt.hex(), PBKDF2_ITERATIONS, created),
                )
                connection.execute(
                    "INSERT INTO snapshots (user_id, revision, data, updated_at) VALUES (?, 0, ?, ?)",
                    (user_id, '{"events":[]}', created),
                )
                return connection.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        except sqlite3.IntegrityError as error:
            raise ApiError(409, "email_exists", "这个邮箱已经注册过了") from error

    def find_user_by_email(self, email: str) -> sqlite3.Row | None:
        with closing(self.connect()) as connection:
            return connection.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()

    @staticmethod
    def verify_password(user: sqlite3.Row | None, password: str) -> bool:
        salt = bytes.fromhex(user["salt"]) if user else DUMMY_SALT
        iterations = int(user["iterations"]) if user else PBKDF2_ITERATIONS
        expected = user["password_hash"] if user else DUMMY_DIGEST
        valid = hmac.compare_digest(password_hash(password, salt, iterations), expected)
        return valid and user is not None

    def create_session(self, user_id: str) -> str:
        token = secrets.token_urlsafe(32)
        created = now_ms()
        expires = created + SESSION_DAYS * 24 * 60 * 60 * 1000
        with self._write_lock, closing(self.connect()) as connection, connection:
            connection.execute("DELETE FROM sessions WHERE expires_at <= ?", (created,))
            connection.execute(
                "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                (token_hash(token), user_id, created, expires),
            )
        return token

    def user_for_token(self, token: str) -> sqlite3.Row | None:
        if not token:
            return None
        with closing(self.connect()) as connection:
            return connection.execute(
                "SELECT users.* FROM sessions JOIN users ON users.id = sessions.user_id"
                " WHERE sessions.token_hash = ? AND sessions.expires_at > ?",
                (token_hash(token), now_ms()),
            ).fetchone()

    def delete_session(self, token: str):
        with self._write_lock, closing(self.connect()) as connection, connection:
            connection.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash(token),))

    @staticmethod
    def _snapshot_row(connection: sqlite3.Connection, user_id: str):
        return connection.execute(
            "SELECT revision, data, updated_at FROM snapshots WHERE user_id = ?",
            (user_id,),
        ).fetchone()

    @staticmethod
    def _snapshot(row) -> dict:
        if not row:
            return {"revision": 0, "updatedAt": 0, "data": {"events": []}}
        return {"revision": int(row["revision"]), "updatedAt": int(row["updated_at"]), "data": json.loads(row["data"])}

    def get_snapshot(self, user_id: str) -> dict:
        with closing(self.connect()) as connection:
            return self._snapshot(self._snapshot_row(connection, user_id))

    def save_snapshot(self, user_id: str, base_revision: int, data: dict):
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        if len(encoded.encode("utf-8")) > MAX_BODY_BYTES:
            raise ApiError(413, "data_too_large", "日程数据过大")
        with self._write_lock, closing(self.connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = self._snapshot_row(connection, user_id)
            current_revision = int(row["revision"]) if row else 0
            if current_revision != base_revision:
                return None, self._snapshot(row)
            revision = current_revision + 1
            updated = now_ms()
            connection.execute(
                "INSERT INTO snapshots (user_id, revision, data, updated_at) VALUES (?, ?, ?, ?)"
                " ON CONFLICT(user_id) DO UPDATE SET revision=excluded.revision,"
                " data=excluded.data, updated_at=excluded.updated_at",
                (user_id, revision, encoded, updated),
            )
        return {"revision": revision, "updatedAt": updated, "data": data}, None


def public_user(user: sqlite3.Row) -> dict:
    return {"id": user["id"], "email": user["email"], "name": user["name"], "createdAt": int(user["created_at"])}


def origin_key(value: str) -> tuple[str, str, int] | None:
    try:
        url = urlsplit(value)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
                or url.password is not None or url.path or url.query or url.fragment
                or any(char.isspace() for char in value)):
            return None
        if url.port == 0:
            return None
        return url.scheme, url.hostname, url.port or (443 if url.scheme == "https" else 80)
    except ValueError:
        return None


class RequestInput(io.RawIOBase):
    """Bound header and body reads to one deadline per HTTP request."""

    def __init__(self, connection):
        super().__init__()
        self.connection = connection
        self.deadline = None

    def readable(self):
        return True

    def readinto(self, buffer):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("Request read deadline exceeded")
        self.connection.settimeout(remaining)
        return self.connection.recv_into(buffer)


class SyncHandler(BaseHTTPRequestHandler):
    server_version = "DayflowSync/" + APP_VERSION
    protocol_version = "HTTP/1.1"

    @property
    def db(self) -> Database:
        return self.server.database

    def setup(self):
        super().setup()
        self.rfile.close()
        self.request_input = RequestInput(self.connection)
        self.rfile = io.BufferedReader(self.request_input)

    def handle_one_request(self):
        self.request_input.deadline = time.monotonic() + self.server.request_timeout
        super().handle_one_request()

    def send_response(self, code, message=None):
        self.connection.settimeout(self.server.request_timeout)
        super().send_response(code, message)

    def parse_request(self):
        self.response_started = False
        if not super().parse_request():
            return False
        # These methods have no request body. Close on malformed framing so its
        # leftover bytes can never be parsed as another request.
        if self.command in {"GET", "HEAD", "OPTIONS"} and (
            self.headers.get("Transfer-Encoding") is not None
            or self.headers.get_all("Content-Length", ["0"]) != ["0"]
        ):
            self.close_connection = True
            self.send_api_error(ApiError(400, "invalid_body", "此请求不接受请求正文"))
            return False
        return True

    def handle_expect_100(self):
        try:
            self.body_length()
        except ApiError as error:
            self.send_api_error(error)
            return False
        return super().handle_expect_100()

    def forwarded(self, header: str) -> str:
        if self.server.trust_proxy and ipaddress.ip_address(self.client_address[0]).is_loopback:
            return self.headers.get(header, "").split(",")[-1].strip()
        return ""

    def client_ip(self) -> str:
        try:
            return str(ipaddress.ip_address(self.forwarded("X-Forwarded-For")))
        except ValueError:
            return self.client_address[0]

    def allowed_origin(self) -> str | None:
        origin = self.headers.get("Origin", "")
        key = origin_key(origin)
        protocol = self.forwarded("X-Forwarded-Proto") or "http"
        same_origin = origin_key(f"{protocol}://{self.headers.get('Host', '')}")
        if key is not None and (key == same_origin or key in self.server.cors_origins):
            return origin
        return None

    def cors_headers(self):
        self.send_header("Vary", "Origin")
        origin = self.allowed_origin()
        if origin is None:
            return
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, OPTIONS")
        self.send_header("Access-Control-Max-Age", "600")
        if self.command == "OPTIONS" and self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def check_origin(self):
        if "Origin" in self.headers and self.allowed_origin() is None:
            raise ApiError(403, "origin_forbidden", "此网页来源未获准访问同步服务")

    def send_json(self, status: int, payload: dict, *, head_only: bool = False):
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if self.close_connection:
            self.send_header("Connection", "close")
        self.response_started = True
        self.end_headers()
        if not head_only and self.command != "HEAD":
            self.wfile.write(body)

    def send_api_error(self, error: ApiError, *, head_only: bool = False):
        self.send_json(error.status, {"error": error.code, "message": error.message}, head_only=head_only)

    def body_length(self) -> int:
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") is not None or not lengths:
            self.close_connection = True
            raise ApiError(411, "length_required", "请求需要明确的 Content-Length")
        if len(lengths) != 1 or re.fullmatch(r"[0-9]+", lengths[0]) is None:
            self.close_connection = True
            raise ApiError(400, "invalid_body", "Content-Length 无效")
        digits = lengths[0].lstrip("0") or "0"
        if len(digits) > len(str(MAX_BODY_BYTES)) or int(digits) > MAX_BODY_BYTES:
            self.close_connection = True
            raise ApiError(413, "too_large", "请求数据过大")
        return int(digits)

    def read_json(self) -> dict:
        length = self.body_length()
        if not length:
            return {}
        raw = self.rfile.read(length)
        try:
            if len(raw) != length:
                self.close_connection = True
                raise ValueError("incomplete request body")
            parsed = json.loads(raw.decode("utf-8"))
        except (ValueError, RecursionError) as error:
            raise ApiError(400, "invalid_json", "请求不是有效的 JSON") from error
        if not isinstance(parsed, dict):
            raise ApiError(400, "invalid_json", "请求必须是 JSON 对象")
        return parsed

    def bearer_token(self) -> str:
        header = self.headers.get("Authorization", "")
        return header[7:].strip() if header.lower().startswith("bearer ") else ""

    def require_user(self) -> sqlite3.Row:
        user = self.db.user_for_token(self.bearer_token())
        if not user:
            raise ApiError(401, "unauthorized", "登录状态已失效，请重新登录")
        return user

    def do_OPTIONS(self):
        try:
            self.check_origin()
        except ApiError as error:
            self.send_api_error(error)
            return
        self.send_response(204)
        self.cors_headers()
        self.end_headers()

    def do_HEAD(self):
        self.serve_request("GET", head_only=True)

    def do_GET(self):
        self.serve_request("GET")

    def do_POST(self):
        self.serve_request("POST")

    def do_PUT(self):
        self.serve_request("PUT")

    def serve_request(self, method: str, *, head_only: bool = False):
        try:
            path = unquote(self.path.split("?", 1)[0], errors="strict")
            if path.startswith("/api/"):
                self.check_origin()
                # Consume or reject the framed body before replying, even for
                # unauthenticated or unknown endpoints on a persistent socket.
                body = self.read_json() if method in {"POST", "PUT"} else {}
                status, payload = self.handle_api(method, path, body)
                self.send_json(status, payload, head_only=head_only)
            elif method == "GET":
                self.serve_static(path, head_only=head_only)
            else:
                raise ApiError(404, "not_found", "接口不存在")
        except ApiError as error:
            if method in {"POST", "PUT"}:
                self.close_connection = True
            self.send_api_error(error, head_only=head_only)
        except UnicodeError:
            self.close_connection = True
            self.send_api_error(ApiError(400, "invalid_path", "请求路径无效"), head_only=head_only)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as error:
            self.log_error("request failed: %s", error)
            self.close_connection = True
            if not self.response_started:
                self.send_api_error(ApiError(500, "server_error", "服务器内部错误"), head_only=head_only)

    def handle_api(self, method: str, path: str, body: dict) -> tuple[int, dict]:
        if path == "/api/health" and method == "GET":
            return 200, {"ok": True, "service": "dayflow-sync", "time": now_ms(), "version": APP_VERSION}

        if method == "POST" and path in {"/api/auth/register", "/api/auth/login"}:
            registering = path.endswith("/register")
            email, password, name = auth_fields(body, registering)
            if registering:
                self.server.auth_limits.check(("register-ip", self.client_ip(), REGISTER_MAX_IP))
                user = self.db.create_user(email, name, password)
            else:
                self.server.auth_limits.check(
                    ("login-ip", self.client_ip(), LOGIN_MAX_IP), ("login-email", email, LOGIN_MAX_EMAIL)
                )
                user = self.db.find_user_by_email(email)
                if not self.db.verify_password(user, password):
                    raise ApiError(401, "invalid_credentials", "邮箱或密码不正确")
            return (201 if registering else 200), {
                "token": self.db.create_session(user["id"]), "user": public_user(user),
            }

        if path == "/api/auth/me" and method == "GET":
            return 200, {"user": public_user(self.require_user())}

        if path == "/api/auth/logout" and method == "POST":
            token = self.bearer_token()
            if token:
                self.db.delete_session(token)
            return 200, {"ok": True}

        if path == "/api/sync" and method in {"GET", "PUT"}:
            user = self.require_user()
            if method == "GET":
                return 200, self.db.get_snapshot(user["id"])
            base_revision = body.get("baseRevision")
            if isinstance(base_revision, bool) or not isinstance(base_revision, int) or base_revision < 0:
                raise ApiError(400, "invalid_revision", "baseRevision 必须是非负整数")
            saved, current = self.db.save_snapshot(user["id"], base_revision, validate_snapshot(body.get("data")))
            if saved is None:
                return 409, {
                    "error": "revision_conflict", "message": "云端数据已被其他设备更新", "current": current,
                }
            return 200, saved

        raise ApiError(404, "not_found", "接口不存在")

    def serve_static(self, path: str, *, head_only: bool = False):
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        missing = ApiError(404, "not_found", "文件不存在")
        if "\\" in relative or ":" in relative or "\0" in relative or ".." in Path(relative).parts:
            raise missing
        if relative not in STATIC_ROOT_FILES and not relative.startswith(STATIC_PREFIXES):
            raise missing
        file_path = (APP_ROOT / relative).resolve()
        allowed_root = APP_ROOT
        if relative not in STATIC_ROOT_FILES:
            allowed_root = APP_ROOT / relative.split("/", 1)[0]
        if not file_path.is_relative_to(allowed_root) or not file_path.is_file():
            raise missing
        try:
            with file_path.open("rb") as handle:
                size = os.fstat(handle.fileno()).st_size
                content_type = MIME_OVERRIDES.get(file_path.suffix.lower())
                self.send_response(200)
                self.cors_headers()
                self.send_header("Content-Type", content_type or mimetypes.guess_type(file_path.name)[0]
                                 or "application/octet-stream")
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Referrer-Policy", "no-referrer")
                self.response_started = True
                self.end_headers()
                while size and not head_only:
                    chunk = handle.read(min(size, 64 * 1024))
                    if not chunk:
                        self.close_connection = True
                        break
                    self.wfile.write(chunk)
                    size -= len(chunk)
        except OSError as error:
            self.close_connection = True
            if not self.response_started:
                raise ApiError(500, "server_error", "读取文件失败") from error


def local_ip_addresses() -> list[str]:
    addresses = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            if not ipaddress.ip_address(info[4][0]).is_loopback:
                addresses.add(info[4][0])
    except OSError:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
            probe.connect(("192.0.2.1", 80))
            addresses.add(probe.getsockname()[0])
    except OSError:
        pass
    return sorted(addresses)


class SyncServer(ThreadingHTTPServer):
    daemon_threads = False
    request_queue_size = MAX_WORKERS

    def __init__(self, address, handler, database, *, trust_proxy=False, cors_origins=(),
                 max_workers=MAX_WORKERS, request_timeout=REQUEST_TIMEOUT):
        self.database = database
        self.trust_proxy = trust_proxy
        self.cors_origins = {origin_key(origin) for origin in (APPASSETS_ORIGIN, *cors_origins)}
        self.auth_limits = AuthLimits()
        self.workers = threading.BoundedSemaphore(max_workers)
        self.request_timeout = request_timeout
        self.active_requests = set()
        self.request_lock = threading.Lock()
        super().__init__(address, handler)

    def process_request(self, request, client_address):
        if not self.workers.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            request.settimeout(self.request_timeout)
            with self.request_lock:
                self.active_requests.add(request)
            super().process_request(request, client_address)
        except Exception:
            self.release_request(request)
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.release_request(request)

    def release_request(self, request):
        with self.request_lock:
            self.active_requests.discard(request)
        self.workers.release()

    def server_close(self):
        # Wake idle keep-alive readers before joining workers. A transaction
        # that already started can finish and close its SQLite connection.
        with self.request_lock:
            for request in self.active_requests:
                try:
                    request.shutdown(socket.SHUT_RD)
                except OSError:
                    pass
        super().server_close()

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client_address)


def monitor_parent(pid: int, server: SyncServer):
    if os.name != "nt":
        return
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel32.OpenProcess(0x00100000, False, pid)
    try:
        if handle:
            kernel32.WaitForSingleObject(handle, 0xFFFFFFFF)
        server.shutdown()
    finally:
        if handle:
            kernel32.CloseHandle(handle)


def main():
    parser = argparse.ArgumentParser(description="时序 Dayflow account & sync server")
    parser.add_argument("--host", default="127.0.0.1", help="bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8787, help="bind port (default: 8787)")
    parser.add_argument("--db", default=str(DEFAULT_DB), help="SQLite database path")
    parser.add_argument("--parent-pid", type=int, default=0, help="exit when the Windows desktop app exits")
    parser.add_argument("--shutdown-on-stdin", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--trust-proxy", action="store_true", help="trust forwarding headers from a loopback proxy")
    parser.add_argument("--cors-origins", default="", help="comma-separated extra HTTP(S) origins")
    args = parser.parse_args()

    origins = tuple(origin.strip() for origin in args.cors_origins.split(",") if origin.strip())
    if any(origin_key(origin) is None for origin in origins):
        parser.error("--cors-origins requires valid HTTP(S) origins without trailing slashes")

    database = Database(Path(args.db))
    with SyncServer((args.host, args.port), SyncHandler, database,
                    trust_proxy=args.trust_proxy, cors_origins=origins) as server:
        if args.parent_pid:
            threading.Thread(target=monitor_parent, args=(args.parent_pid, server), daemon=True).start()
        if args.shutdown_on_stdin:
            def stop_on_stdin():
                sys.stdin.readline()
                server.shutdown()
            threading.Thread(target=stop_on_stdin, daemon=True).start()
        print(f"时序 Dayflow · http://{args.host}:{server.server_port} · {database.path.resolve()}", flush=True)
        if args.host == "0.0.0.0":
            for ip in local_ip_addresses():
                print(f"局域网: http://{ip}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\n停止服务器。")


if __name__ == "__main__":
    main()
