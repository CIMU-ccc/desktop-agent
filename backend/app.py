from __future__ import annotations

import argparse
import hashlib
import json
import re
import socket
import threading
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

import uvicorn
from fastapi import Depends, FastAPI, File, Header, HTTPException, UploadFile
from pydantic import BaseModel, Field


SAFE_EXTENSIONS = {".txt", ".md", ".docx", ".pdf", ".json", ".fountain"}
MAX_UPLOAD_BYTES = 25 * 1024 * 1024
SESSION_ID_PATTERN = re.compile(r"^[a-f0-9-]{36}$")
AGENTS = {"director", "character", "scene", "prop", "critic"}
STATES = {
    "idle", "chatting", "awaiting_material", "file_received", "material_received",
    "clarification_required", "requirements_confirmed",
    "analyzing", "generating", "critic_review", "completed", "manual_takeover",
}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def sha256_bytes(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def stable_hash(value: Any) -> str:
    encoded = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256_bytes(encoded)


def safe_name(name: str) -> str:
    base = Path(name or "attachment.txt").name
    cleaned = re.sub(r"[^\w.\-（）() ]+", "_", base, flags=re.UNICODE).strip(" .")
    return cleaned[:120] or "attachment.txt"


class SessionCreate(BaseModel):
    session_id: str | None = Field(default=None, pattern=r"^[a-f0-9-]{36}$")
    mode: Literal["formal", "test"] = "formal"
    project_id: str = Field(default="default", max_length=100)
    screenplay_id: str = Field(default="", max_length=160)
    system_policy_hash: str = Field(default="", max_length=128)
    retention_hours: int | None = Field(default=None, ge=1, le=720)


class SessionMessage(BaseModel):
    role: Literal["user", "assistant", "system", "tool"]
    content: str = Field(min_length=1, max_length=100_000)
    state: str | None = None
    decision: dict[str, Any] | None = None
    style_bible: dict[str, Any] | None = None
    category_facts: dict[str, Any] | None = None


class ContextStore:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self._lock = threading.RLock()
        self._sessions: dict[str, dict[str, Any]] = {}

    def cleanup_expired(self) -> int:
        with self._lock:
            expired = []
            now = datetime.now(timezone.utc)
            for session_id, context in self._sessions.items():
                expires_at = context.get("expiresAt")
                if expires_at and datetime.fromisoformat(expires_at) <= now:
                    expired.append(session_id)
            for session_id in expired:
                self._sessions.pop(session_id, None)
            return len(expired)

    def _validate_session_id(self, session_id: str) -> None:
        if not SESSION_ID_PATTERN.fullmatch(session_id):
            raise HTTPException(400, "Invalid session id")

    def write(self, context: dict[str, Any]) -> dict[str, Any]:
        self._validate_session_id(context["sessionId"])
        stored = deepcopy(context)
        self._sessions[context["sessionId"]] = stored
        return deepcopy(stored)

    def get(self, session_id: str) -> dict[str, Any]:
        self._validate_session_id(session_id)
        context = self._sessions.get(session_id)
        if context is None:
            raise HTTPException(404, "Session not found")
        if context.get("expiresAt") and datetime.fromisoformat(context["expiresAt"]) <= datetime.now(timezone.utc):
            self._sessions.pop(session_id, None)
            raise HTTPException(410, "Test session expired")
        return deepcopy(context)

    def create(self, request: SessionCreate) -> dict[str, Any]:
        self.cleanup_expired()
        now = datetime.now(timezone.utc)
        session_id = request.session_id or str(uuid4())
        self._validate_session_id(session_id)
        existing = self._sessions.get(session_id)
        if existing is not None:
            existing = deepcopy(existing)
            if existing.get("mode") != request.mode:
                raise HTTPException(409, "Session mode conflict")
            if request.mode == "formal" and existing.get("expiresAt") is not None:
                existing["expiresAt"] = None
                existing["updatedAt"] = now.isoformat()
                return self.write(existing)
            return existing
        context = {
            "schemaVersion": 1,
            "sessionId": session_id,
            "mode": request.mode,
            "project": {"id": request.project_id},
            "screenplay": {"id": request.screenplay_id, "attachment": None},
            "state": "idle",
            "systemPolicyHash": request.system_policy_hash,
            "conversation": [],
            "decisionLedger": [],
            "styleBible": {},
            "styleHash": "",
            "categoryFacts": {"character": {}, "scene": {}, "prop": {}},
            "retrieval": [],
            "createdAt": now.isoformat(),
            "updatedAt": now.isoformat(),
            "expiresAt": (now + timedelta(hours=request.retention_hours or 72)).isoformat()
            if request.mode == "test" else None,
        }
        with self._lock:
            return self.write(context)

    def add_message(self, session_id: str, message: SessionMessage) -> dict[str, Any]:
        with self._lock:
            context = self.get(session_id)
            if message.state is not None and message.state not in STATES:
                raise HTTPException(400, "Invalid context state")
            record = {"id": str(uuid4()), "role": message.role, "content": message.content, "at": utc_now()}
            record["hash"] = stable_hash(record)
            context["conversation"].append(record)
            context["conversation"] = context["conversation"][-80:]
            if message.state:
                context["state"] = message.state
            if message.decision is not None:
                decision = {"value": message.decision, "at": utc_now()}
                decision["hash"] = stable_hash(decision)
                context["decisionLedger"].append(decision)
                context["decisionLedger"] = context["decisionLedger"][-200:]
            if message.style_bible is not None:
                context["styleBible"] = message.style_bible
                context["styleHash"] = stable_hash(message.style_bible)
            if message.category_facts is not None:
                for key in ("character", "scene", "prop"):
                    if key in message.category_facts:
                        context["categoryFacts"][key] = message.category_facts[key]
            context["updatedAt"] = utc_now()
            return self.write(context)

    async def attach(self, session_id: str, upload: UploadFile) -> dict[str, Any]:
        context = self.get(session_id)
        filename = safe_name(upload.filename or "attachment")
        extension = Path(filename).suffix.lower()
        if extension not in SAFE_EXTENSIONS:
            raise HTTPException(415, f"Unsupported attachment type: {extension or 'none'}")
        content = await upload.read(MAX_UPLOAD_BYTES + 1)
        if len(content) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Attachment exceeds 25 MB")
        digest = sha256_bytes(content)
        context["screenplay"]["attachment"] = {
            "name": filename,
            "sha256": digest,
            "size": len(content),
            "contentRetained": False,
        }
        context["state"] = "file_received"
        context["updatedAt"] = utc_now()
        self.write(context)
        return context["screenplay"]["attachment"]

    def packet(self, session_id: str, agent: str) -> dict[str, Any]:
        if agent not in AGENTS:
            raise HTTPException(400, "Unknown agent")
        context = self.get(session_id)
        shared = {
            "sessionId": context["sessionId"], "mode": context["mode"], "state": context["state"],
            "project": context["project"], "screenplay": context["screenplay"],
            "styleBible": context["styleBible"], "styleHash": context["styleHash"],
            "decisionLedger": context["decisionLedger"][-20:],
        }
        if agent == "director":
            shared["categoryFacts"] = context["categoryFacts"]
            shared["conversation"] = context["conversation"][-30:]
        elif agent in {"character", "scene", "prop"}:
            shared["categoryFacts"] = {agent: context["categoryFacts"].get(agent, {})}
        else:
            shared["categoryFacts"] = context["categoryFacts"]
            shared["reviewOnly"] = True
        shared["packetHash"] = stable_hash(shared)
        return shared


def make_app(workspace: Path, token: str) -> FastAPI:
    application = FastAPI(title="剧本Agent Local API", version="1.0.0", docs_url=None, redoc_url=None)
    store = ContextStore(workspace / "context")

    def authorize(authorization: str = Header(default="")) -> None:
        if not token or authorization != f"Bearer {token}":
            raise HTTPException(401, "Unauthorized")

    @application.get("/health", dependencies=[Depends(authorize)])
    def health() -> dict[str, Any]:
        return {
            "ok": True,
            "service": "剧本Agent",
            "api": "FastAPI",
            "version": 2,
            "contextStorage": "memory_only",
            "expiredRemoved": store.cleanup_expired(),
        }

    @application.post("/v1/context/sessions", dependencies=[Depends(authorize)])
    def create_session(request: SessionCreate) -> dict[str, Any]:
        return store.create(request)

    @application.get("/v1/context/sessions/{session_id}", dependencies=[Depends(authorize)])
    def get_session(session_id: str) -> dict[str, Any]:
        return store.get(session_id)

    @application.post("/v1/context/sessions/{session_id}/messages", dependencies=[Depends(authorize)])
    def add_message(session_id: str, request: SessionMessage) -> dict[str, Any]:
        return store.add_message(session_id, request)

    @application.post("/v1/context/sessions/{session_id}/attachments", dependencies=[Depends(authorize)])
    async def add_attachment(session_id: str, file: UploadFile = File(...)) -> dict[str, Any]:
        return await store.attach(session_id, file)

    @application.get("/v1/context/sessions/{session_id}/packet/{agent}", dependencies=[Depends(authorize)])
    def get_packet(session_id: str, agent: str) -> dict[str, Any]:
        return store.packet(session_id, agent)

    return application


def reserve_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--token", required=True)
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()
    port = args.port or reserve_port()
    print(json.dumps({"event": "ready", "host": "127.0.0.1", "port": port}), flush=True)
    uvicorn.run(make_app(Path(args.workspace), args.token), host="127.0.0.1", port=port, log_level="warning", access_log=False)


if __name__ == "__main__":
    main()
