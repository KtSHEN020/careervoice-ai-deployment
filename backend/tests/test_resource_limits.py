import asyncio
from functools import partial

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from backend.app import ollama_chat
from backend.app.config import BackendSettings
from backend.app.main import create_app
from backend.app.upload_limits import _UPLOAD_LIMITS


@pytest.mark.parametrize("authorized", [False, True])
@pytest.mark.parametrize("length", [None, "10", "400"])
def test_multipart_size_limit_precedes_dependency_resolution(monkeypatch, authorized, length):
    path = "/api/v1/profile/extract-document"
    monkeypatch.setitem(_UPLOAD_LIMITS, path, 256)

    class Resolver:
        def resolve(self, token):
            pytest.fail("Oversized multipart must stop before authentication")

    headers = {"content-type": "multipart/form-data; boundary=fixture"}
    if authorized:
        headers["authorization"] = "Bearer synthetic"
    if length is not None:
        headers["content-length"] = length

    async def run():
        sent = []
        chunks = iter([
            b'--fixture\r\nContent-Disposition: form-data; name="document"; filename="x.txt"\r\n\r\n',
            b"a" * 240,
        ])
        reads = 0

        async def receive():
            nonlocal reads
            reads += 1
            return {"type": "http.request", "body": next(chunks), "more_body": True}

        async def send(message):
            sent.append(message)

        await create_app(current_user_resolver=Resolver())({
            "type": "http", "method": "POST", "path": path, "scheme": "http",
            "headers": [(key.encode(), value.encode()) for key, value in headers.items()],
            "query_string": b"", "http_version": "1.1", "server": ("test", 80),
        }, receive, send)
        assert sent[0]["status"] == 413
        assert reads == (0 if length == "400" else 2)

    asyncio.run(run())


def test_local_admission_releases_on_cancel_and_failure(monkeypatch):
    class Result(BaseModel):
        accepted: bool

    async def run():
        started = asyncio.Event()
        attempts = 0

        async def handle(request):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                started.set()
                await asyncio.Event().wait()
            raise httpx.ReadTimeout("private")

        monkeypatch.setattr(
            ollama_chat.httpx, "AsyncClient",
            partial(httpx.AsyncClient, transport=httpx.MockTransport(handle)),
        )

        async def chat():
            return await ollama_chat.structured_chat(
                BackendSettings(ollama_max_concurrent=1), instructions="test", text="test",
                schema=Result, max_tokens=10, timeout=5, operation="Synthetic inference",
            )

        first = asyncio.create_task(chat())
        await started.wait()
        with pytest.raises(ollama_chat.OllamaChatError) as busy:
            await chat()
        assert busy.value.code == "busy"
        assert attempts == 1
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        for _ in range(2):
            with pytest.raises(ollama_chat.OllamaChatError) as failure:
                await chat()
            assert failure.value.code == "timeout"
        assert attempts == 3

    asyncio.run(run())


def test_liveness_stays_independent_of_ollama():
    assert TestClient(create_app()).get("/health").json()["status"] == "ok"


@pytest.mark.parametrize("installed", [True, False])
def test_model_readiness_is_separate_and_does_not_infer(monkeypatch, installed):
    def respond(request):
        assert request.url.path == "/api/tags"
        models = [{"name": "qwen3.5:4b"}] if installed else []
        return httpx.Response(200, json={"models": models})

    monkeypatch.setattr(
        ollama_chat.httpx, "AsyncClient",
        partial(httpx.AsyncClient, transport=httpx.MockTransport(respond)),
    )
    client = TestClient(create_app())
    assert client.get("/health").status_code == 200
    response = client.get("/health/ollama")
    assert response.status_code == (200 if installed else 503)
    assert response.json() == {"ready": installed}
