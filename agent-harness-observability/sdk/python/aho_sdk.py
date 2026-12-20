"""Agent Harness Observability — Python SDK (stdlib only, Python 3.9+).

    from aho_sdk import Aho
    aho = Aho("http://127.0.0.1:7070")
    run = aho.thread(title="rag agent", harness="langgraph", model="deepseek-chat")
    with run.turn("What is our refund policy?"):
        run.llm(model="deepseek-chat", tokens_in=1200, tokens_out=300)
        hits = run.tool("search", {"q": "refund"}, lambda: search("refund"), idempotency_key="search-1")
    run.end("completed")

`run.tool` = pre-execution policy check -> idempotency ledger (crash-safe) -> execute -> trace.
"""
from __future__ import annotations

import json
import os
import time
import uuid
import urllib.parse
import urllib.request
from contextlib import contextmanager
from typing import Any, Callable, Optional


class PolicyDenied(Exception):
    def __init__(self, decision: dict):
        super().__init__(f"Policy denied {decision.get('tool')}: " + "; ".join(m.get("reason", "") for m in decision.get("matched", [])))
        self.decision = decision


class Aho:
    def __init__(self, url: Optional[str] = None, token: Optional[str] = None, enforce: bool = True,
                 on_approval: Optional[Callable[[dict, str, Any], bool]] = None, fail_open: bool = True):
        self.url = (url or os.environ.get("AHO_URL", "http://127.0.0.1:7070")).rstrip("/")
        self.token = token or os.environ.get("AHO_TOKEN")
        self.enforce, self.on_approval, self.fail_open = enforce, on_approval, fail_open

    def req(self, method: str, path: str, body: Any = None) -> Any:
        data = None if body is None else json.dumps(body, default=str).encode()
        headers = {"content-type": "application/json"}
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        r = urllib.request.Request(self.url + path, data=data, method=method, headers=headers)
        with urllib.request.urlopen(r, timeout=60) as res:
            return json.loads(res.read() or b"null")

    def thread(self, **meta) -> "Run":
        meta.setdefault("status", "running")
        meta.setdefault("source", "sdk")
        if "id" not in meta and os.environ.get("AHO_THREAD_ID"):
            meta["id"] = os.environ["AHO_THREAD_ID"]
        t = self.req("POST", "/api/threads", meta)
        run = Run(self, t["id"])
        run.emit(kind="thread.start", data={"sdk": "python"})
        return run

    def tools(self, project: Optional[str] = None, channel: str = "production") -> dict:
        """Load registry tool and skill definitions; later run.tool() calls are stamped with their version."""
        q = urllib.parse.urlencode({"channel": channel, **({"project": project} if project else {})})
        self.bundle = self.req("GET", f"/api/registry/bundle?{q}")
        return self.bundle

    def attach(self, thread_id: str) -> "Run":
        return Run(self, thread_id)

    def tape(self, thread_id: str) -> dict:
        return self.req("GET", f"/api/threads/{thread_id}/tape")

    def recovery(self, thread_id: str) -> dict:
        return self.req("GET", f"/api/threads/{thread_id}/recovery")

    def diagnose(self, thread_id: str) -> dict:
        return self.req("GET", f"/api/threads/{thread_id}/diagnose")

    def predict(self, thread_id: str) -> dict:
        return self.req("GET", f"/api/predict/{thread_id}")

    def check(self, tool: str, args: Any, thread_id: Optional[str] = None) -> dict:
        return self.req("POST", "/api/policy/check", {"tool": tool, "args": args, "threadId": thread_id})

    def replayer(self, tape: dict, mode: str = "strict") -> "Replayer":
        return Replayer(tape, mode)


class Run:
    def __init__(self, aho: Aho, thread_id: str):
        self.aho, self.id, self.turn_no, self.step_no = aho, thread_id, 0, 0

    def emit(self, **e) -> None:
        e.setdefault("ts", int(time.time() * 1000))
        if self.turn_no:
            e.setdefault("turn", self.turn_no)
        if self.step_no:
            e.setdefault("step", self.step_no)
        try:
            self.aho.req("POST", f"/api/threads/{self.id}/events", [e])
        except Exception:
            if not self.aho.fail_open:
                raise

    @contextmanager
    def turn(self, user_text: Optional[str] = None):
        self.turn_no += 1
        self.step_no = 0
        self.emit(kind="turn.start")
        if user_text:
            self.emit(kind="message.user", data={"text": user_text})
        try:
            yield self
            self.emit(kind="turn.end", data={"reason": {"kind": "completed"}})
        except Exception as err:
            self.emit(kind="turn.end", status="error", data={"reason": {"kind": "error", "message": str(err)}})
            raise

    def step(self) -> None:
        self.step_no += 1
        self.emit(kind="step.start")

    def llm(self, model: Optional[str] = None, tokens_in: Optional[int] = None, tokens_out: Optional[int] = None,
            duration_ms: Optional[float] = None, text: Optional[str] = None, stop_reason: Optional[str] = None,
            context_window: Optional[int] = None, provider: Optional[str] = None) -> None:
        self.emit(kind="llm.response", name=model, durationMs=duration_ms,
                  attrs={"model": model, "provider": provider, "tokensIn": tokens_in, "tokensOut": tokens_out, "contextWindow": context_window},
                  data={"text": text, "stopReason": stop_reason})

    def error(self, err: BaseException) -> None:
        self.emit(kind="error", status="error", name=type(err).__name__, data={"message": str(err)})

    def state(self, name: str, data: Any) -> None:
        self.emit(kind="state.transition", name=name, data=data)

    def checkpoint(self, state: Any = None, pending_actions: Optional[list] = None, label: Optional[str] = None) -> dict:
        return self.aho.req("POST", f"/api/threads/{self.id}/checkpoints", {"state": state, "pendingActions": pending_actions or [], "label": label, "turn": self.turn_no})

    def tool(self, name: str, args: Any, fn: Callable[[], Any], idempotency_key: Optional[str] = None) -> Any:
        if self.aho.enforce:
            d = None
            try:
                d = self.aho.req("POST", "/api/policy/check", {"threadId": self.id, "tool": name, "args": args})
            except Exception:
                if not self.aho.fail_open:
                    raise
            if d and d["decision"] == "deny":
                raise PolicyDenied(d)
            if d and d["decision"] == "require_approval":
                ok = False
                if d.get("approvalId"):
                    deadline = time.time() + 600
                    while True:
                        a = self.aho.req("GET", f"/api/approvals/{d['approvalId']}")
                        if a["status"] == "approved":
                            ok = True
                            break
                        if a["status"] != "pending" or time.time() > deadline:
                            break
                        time.sleep(2)
                elif self.aho.on_approval:
                    ok = self.aho.on_approval(d, name, args)
                if not ok:
                    raise PolicyDenied(d)
        if idempotency_key:
            b = self.aho.req("POST", f"/api/ops/{self.id}/begin", {"key": idempotency_key, "tool": name, "args": args})
            if b["status"] == "completed":
                self.emit(kind="log", name="dedup", data={"text": f"skipped {name}: {idempotency_key} already completed"})
                return b.get("result")
            if b["status"] == "in-flight":
                raise RuntimeError(f"operation {idempotency_key} is in flight from a previous attempt; reconcile it first")
        call_id = "call_" + uuid.uuid4().hex[:10]
        attrs = {"idempotencyKey": idempotency_key} if idempotency_key else {}
        bundle = getattr(self.aho, "bundle", None) or {}
        version = (bundle.get("tools") or {}).get(name, {}).get("version")
        if version:
            attrs.update({"assetVersions": {name: version}, "channel": bundle.get("channel")})
        self.emit(kind="tool.call", name=name, callId=call_id, data={"arguments": args}, attrs=attrs)
        t0 = time.time()
        try:
            result = fn()
        except Exception as err:
            self.emit(kind="tool.result", name=name, callId=call_id, status="error", durationMs=(time.time() - t0) * 1000, data={"output": str(err), "isError": True})
            if idempotency_key:
                self.aho.req("POST", f"/api/ops/{self.id}/complete", {"key": idempotency_key, "error": str(err)})
            raise
        self.emit(kind="tool.result", name=name, callId=call_id, durationMs=(time.time() - t0) * 1000, data={"output": result if isinstance(result, (dict, list, int, float, bool)) or result is None else str(result)[:20000]})
        if idempotency_key:
            self.aho.req("POST", f"/api/ops/{self.id}/complete", {"key": idempotency_key, "result": result})
        return result

    def end(self, status: str = "completed") -> dict:
        self.emit(kind="thread.end", status="error" if status == "failed" else "ok", data={"status": status})
        return self.aho.req("PATCH", f"/api/threads/{self.id}", {"status": status})


class Replayer:
    """Feed recorded model/tool outputs back into harness code to reproduce a run deterministically."""

    def __init__(self, tape: dict, mode: str = "strict"):
        self.tape, self.mode, self.cursor, self.divergences = tape, mode, 0, []

    def _take(self, typ: str, match: Callable[[dict], bool], label: str):
        entries = self.tape["entries"]
        e = entries[self.cursor] if self.cursor < len(entries) else None
        if e and e["type"] == typ and match(e):
            self.cursor += 1
            return e
        div = {"at": self.cursor, "expected": f"{e['type']}:{e.get('tool') or e.get('model')}" if e else "end-of-tape", "got": label}
        self.divergences.append(div)
        if self.mode == "strict":
            raise RuntimeError(f"replay divergence at {div['at']}: expected {div['expected']}, got {div['got']}")
        for i in range(self.cursor, len(entries)):
            if entries[i]["type"] == typ and match(entries[i]):
                self.cursor = i + 1
                return entries[i]
        return None

    def tool(self, name: str, args: Any = None):
        e = self._take("tool", lambda x: x.get("tool") == name and json.dumps(x.get("args"), sort_keys=True) == json.dumps(args, sort_keys=True), f"tool:{name}")
        return e and {"result": e.get("result"), "isError": e.get("isError")}

    def llm(self):
        e = self._take("llm", lambda x: True, "llm")
        return e and e.get("response")

    @property
    def done(self) -> bool:
        return self.cursor >= len(self.tape["entries"])
