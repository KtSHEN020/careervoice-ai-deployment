"""Structured requests to the configured loopback Ollama server."""

import asyncio
from threading import Lock
from typing import TypeVar

import httpx
from pydantic import BaseModel

from backend.app.config import BackendSettings


ResponseT = TypeVar("ResponseT", bound=BaseModel)


class OllamaChatError(RuntimeError):
    """A safe local inference failure."""

    def __init__(self, message: str, code: str = "unavailable") -> None:
        super().__init__(message)
        self.code = code


_admission_lock = Lock()
_active_requests = 0


async def structured_chat(
    settings: BackendSettings,
    *,
    instructions: str,
    text: str,
    schema: type[ResponseT],
    max_tokens: int,
    timeout: int,
    operation: str,
) -> ResponseT:
    global _active_requests
    with _admission_lock:
        if _active_requests >= settings.ollama_max_concurrent:
            raise OllamaChatError("Local inference is busy.", "busy")
        _active_requests += 1
    model = settings.ollama_model
    try:
        async with asyncio.timeout(timeout), httpx.AsyncClient(
            base_url=settings.ollama_base_url,
            timeout=httpx.Timeout(min(timeout, 110), connect=3, write=10),
            trust_env=False,
            follow_redirects=False,
        ) as client:
            await _require_local_model(client, model)

            response = await client.post(
                "/api/chat",
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": instructions},
                        {"role": "user", "content": text},
                    ],
                    "format": schema.model_json_schema(),
                    "stream": False,
                    "think": False,
                    "options": {
                        "temperature": 0,
                        "num_ctx": 16384,
                        "num_predict": max_tokens,
                    },
                },
            )
            if response.status_code == 404:
                raise OllamaChatError("The configured Ollama model is unavailable locally.")
            response.raise_for_status()
            if len(response.content) > 65_536:
                raise ValueError("Ollama response exceeded the size limit.")
            result = response.json()
            if result["done"] is not True or result.get("done_reason") != "stop":
                raise ValueError("Ollama generation did not finish normally.")
            return schema.model_validate_json(result["message"]["content"], strict=True)
    except (TimeoutError, httpx.TimeoutException):
        raise OllamaChatError(f"{operation} timed out.", "timeout") from None
    except httpx.HTTPError:
        raise OllamaChatError(f"{operation} is unavailable.") from None
    except (AttributeError, KeyError, TypeError, ValueError):
        raise OllamaChatError(f"{operation} returned an invalid response.", "invalid_response") from None
    finally:
        with _admission_lock:
            _active_requests -= 1


async def _require_local_model(client: httpx.AsyncClient, model: str) -> None:
    inventory = await client.get("/api/tags", timeout=5)
    inventory.raise_for_status()
    installed = next(
        (entry for entry in inventory.json()["models"] if entry["name"] == model),
        None,
    )
    if installed is None or installed.get("remote_model") or installed.get("remote_host"):
        raise OllamaChatError("The configured Ollama model is unavailable locally.")



async def local_model_ready(settings: BackendSettings) -> bool:
    """Check inventory without loading the model or sending applicant data."""
    try:
        async with asyncio.timeout(5), httpx.AsyncClient(
            base_url=settings.ollama_base_url, timeout=3, trust_env=False,
            follow_redirects=False,
        ) as client:
            await _require_local_model(client, settings.ollama_model)
    except (OllamaChatError, TimeoutError, httpx.HTTPError, AttributeError, KeyError, TypeError, ValueError):
        return False
    return True
