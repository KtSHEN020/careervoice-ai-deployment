from __future__ import annotations

import json
from datetime import date
from functools import partial
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import UUID

import httpx
import pytest
from careervoice_ai_orchestrator.command_runner import CommandResult, CommandRunError, CommandRunner
from fastapi.testclient import TestClient
from preference_aware_job_recommender.scoring import score_job
from voice_career_profile_extractor import cli, llm_extractor
from voice_career_profile_extractor.models import CareerProfile

from careervoice_ai_web_app.persistent_usage import (
    DailyUsageSnapshot,
    UsageDecision,
    UsageOperation,
)
from careervoice_ai_web_app.user_models import AppUser

from backend.app.config import BackendSettings
from backend.app import ollama_chat, profile_runtime
from backend.app.main import create_app
from backend.app.profile_runtime import (
    CareerVoiceProfileWorkflowFactory,
)
from backend.app.profile_service import (
    ProfileExtractionService,
)
from backend.app.security import (
    InvalidAccessTokenError,
)


TEST_USER_ID = UUID(
    "11111111-2222-3333-4444-555555555555"
)


class FakeCurrentUserResolver:
    def __init__(
        self,
        user: AppUser,
    ) -> None:
        self.user = user

    def resolve(
        self,
        access_token: str,
    ) -> AppUser:
        if access_token != "valid-test-token":
            raise InvalidAccessTokenError(
                "Access token is invalid."
            )

        return self.user


class FakeUsageRepository:
    def __init__(self) -> None:
        self.consume_calls: list[
            dict[str, object]
        ] = []

    def get_daily_usage(
        self,
        *,
        user: AppUser,
        usage_date: date,
    ) -> DailyUsageSnapshot:
        return DailyUsageSnapshot(
            user_id=user.id,
            usage_date=usage_date,
            ai_units_used=0,
            ai_profile_extractions=0,
            voice_transcriptions=0,
            document_recognitions=0,
            ai_ranking_runs=0,
            job_searches=0,
        )

    def consume(
        self,
        *,
        user: AppUser,
        usage_date: date,
        units: int,
        daily_limit: int,
        operation: UsageOperation,
    ) -> UsageDecision:
        self.consume_calls.append(
            {
                "user": user,
                "usage_date": usage_date,
                "units": units,
                "daily_limit": daily_limit,
                "operation": operation,
            }
        )

        return UsageDecision(
            allowed=True,
            ai_units_used=units,
            remaining_ai_units=(
                daily_limit - units
            ),
        )


def create_user() -> AppUser:
    return AppUser(
        id=TEST_USER_ID,
        email="tester@example.com",
        auth_provider="supabase",
        auth_subject="provider-user-123",
        enabled=True,
    )


def test_internal_rule_based_extractor_still_works() -> None:
    user = create_user()
    usage_repository = FakeUsageRepository()
    settings = BackendSettings(environment="test")

    workflow_factory = (
        CareerVoiceProfileWorkflowFactory(
            usage_repository=usage_repository,
            daily_ai_unit_limit=40,
        )
    )

    profile_service = ProfileExtractionService(
        workflow_factory=workflow_factory
    )

    app = create_app(
        settings=settings,
        current_user_resolver=(
            FakeCurrentUserResolver(
                user=user
            )
        ),
        profile_extraction_provider=(
            profile_service
        ),
    )

    client = TestClient(app)

    response = client.post(
        "/api/v1/profile/extract",
        headers={
            "Authorization": (
                "Bearer valid-test-token"
            ),
        },
        json={
            "career_preference_text": (
                "I am a junior software developer "
                "with Python experience. "
                "I want a software developer role "
                "in Adelaide with hybrid work."
            ),
            "extractor": "rules",
            "output_language": "en",
        },
    )

    assert response.status_code == 200

    body = response.json()

    assert body["extractor"] == "rules"
    assert body["output_language"] == "en"

    assert isinstance(
        body["profile"]["target_roles"],
        list,
    )
    assert isinstance(
        body["profile"]["skills"],
        list,
    )
    assert isinstance(
        body["profile"]["preferred_locations"],
        list,
    )

    assert usage_repository.consume_calls == []


@pytest.fixture
def profile_runtime_client(monkeypatch):
    repository = FakeUsageRepository()
    monkeypatch.setattr(
        profile_runtime.PostgresConnectionSettings, "from_environment", lambda _: object()
    )
    monkeypatch.setattr(profile_runtime, "build_postgres_connection_factory", lambda _: None)
    monkeypatch.setattr(profile_runtime, "PostgresPersistentUsageRepository", lambda _: repository)
    monkeypatch.setenv("CAREER_PROFILE_LLM_PROVIDER", "ollama")
    settings = BackendSettings.from_environment()
    service = profile_runtime.build_profile_extraction_service(settings=settings, environment={})
    client = TestClient(create_app(
        settings=settings,
        current_user_resolver=FakeCurrentUserResolver(user=create_user()),
        profile_extraction_provider=service,
    ), raise_server_exceptions=False)
    return client, repository


@pytest.mark.parametrize(
    "case",
    ["en", "zh-CN", "document", "invalid_json", "invalid_schema", "timeout",
     "offline", "missing", "remote", "redirect", "truncated"],
)
def test_standard_profile_api_uses_only_ollama(monkeypatch, profile_runtime_client, case: str) -> None:
    client, repository = profile_runtime_client
    cloud_or_rules = Mock(side_effect=AssertionError("Standard must use only Ollama"))
    monkeypatch.setattr(CommandRunner, "run", cloud_or_rules)
    language = "zh-CN" if case == "zh-CN" else "en"
    source = (
        "我会用Python，只有每周能远程三天才考虑全职。"
        if language == "zh-CN"
        else "I use Python. Full-time only if I can work remotely three days a week."
    )
    constraint = (
        "只有每周能远程三天才考虑全职"
        if language == "zh-CN" else "Full-time only if remote three days a week"
    )
    calls = []

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "127.0.0.1"
        calls.append(request.url.path)
        if case == "offline":
            raise httpx.ConnectError("private backend detail")
        if request.url.path == "/api/tags":
            entry = {"name": "qwen3.5:4b"}
            if case == "remote":
                entry["remote_host"] = "https://example.invalid"
            return httpx.Response(200, json={"models": [] if case == "missing" else [entry]})
        assert request.url.path == "/api/chat"
        payload = json.loads(request.content)
        assert payload["model"] == "qwen3.5:4b"
        assert payload["think"] is False
        assert payload["stream"] is False
        assert "skills" in payload["format"]["required"]
        assert source in payload["messages"][1]["content"]
        if case == "timeout":
            raise httpx.ReadTimeout("private backend detail")
        if case == "redirect":
            return httpx.Response(307, headers={"Location": "http://example.invalid/"})
        content = json.dumps(CareerProfile(skills=["Python"], hard_constraints=[constraint]).to_dict())
        if case == "invalid_json":
            content = "private backend detail"
        if case == "invalid_schema":
            content = '{"skills": "private backend detail"}'
        return httpx.Response(200, json={
            "done": True,
            "done_reason": "length" if case == "truncated" else "stop",
            "message": {"content": content},
        })

    monkeypatch.setattr(
        ollama_chat.httpx, "AsyncClient",
        partial(httpx.AsyncClient, transport=httpx.MockTransport(respond)),
    )
    request = {"extractor": "rules", "output_language": language}
    assert client.post(
        "/api/v1/profile/extract", json={**request, "career_preference_text": source}
    ).status_code == 401
    assert calls == []
    assert repository.consume_calls == []

    headers = {"Authorization": "Bearer valid-test-token"}
    if case == "document":
        response = client.post(
            "/api/v1/profile/extract-document",
            headers=headers,
            data=request,
            files={"document": ("career.txt", source.encode(), "text/plain")},
        )
    else:
        response = client.post(
            "/api/v1/profile/extract",
            headers=headers,
            json={**request, "career_preference_text": source},
        )
    assert repository.consume_calls == []
    cloud_or_rules.assert_not_called()
    if case in {"en", "zh-CN", "document"}:
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["output_language"] == language
        assert result["extractor"] == "rules"
        assert result["profile"]["skills"] == ["Python"]
        assert result["profile"]["experience_level"] is None
        assert result["profile"]["hard_constraints"] == [constraint]
        scored = score_job(result["profile"], {"required_skills": ["Python"]})
        assert scored["matched_details"]["matched_skills"] == ["Python"]
    else:
        assert response.status_code == {"timeout": 504, "invalid_json": 502, "invalid_schema": 502, "truncated": 502}.get(case, 503)
        assert "private backend detail" not in response.text
    assert calls == (
        ["/api/tags"] if case in {"missing", "remote", "offline"}
        else ["/api/tags", "/api/chat"]
    )


@pytest.mark.parametrize("cloud_available", [True, False])
def test_ai_assisted_profile_api_uses_only_openai(monkeypatch, profile_runtime_client, cloud_available):
    client, repository = profile_runtime_client
    ollama = Mock(side_effect=AssertionError("AI-assisted must use only OpenAI"))
    monkeypatch.setattr(ollama_chat.httpx, "AsyncClient", ollama)
    parsed = llm_extractor.LLMCareerProfile(**CareerProfile(skills=["Python"]).to_dict())
    parse = Mock(return_value=SimpleNamespace(output_parsed=parsed if cloud_available else None))
    monkeypatch.setattr(
        llm_extractor, "create_openai_client", lambda: SimpleNamespace(responses=SimpleNamespace(parse=parse))
    )

    def run_cli(self, command, *, timeout_seconds):
        assert timeout_seconds == 90
        assert command[0] == "career-profile-extract"
        assert command[command.index("--extractor") + 1] == "llm"
        assert [call["units"] for call in repository.consume_calls] == [1]
        try:
            exit_code = cli.main(command[1:])
        except RuntimeError:
            raise CommandRunError(CommandResult(tuple(command), 1, "", "")) from None
        result = CommandResult(tuple(command), exit_code, "", "")
        if exit_code:
            raise CommandRunError(result)
        return result

    monkeypatch.setattr(CommandRunner, "run", run_cli)
    response = client.post(
        "/api/v1/profile/extract",
        headers={"Authorization": "Bearer valid-test-token"},
        json={"extractor": "llm", "output_language": "zh-CN", "career_preference_text": "我会用 Python。"},
    )
    ollama.assert_not_called()
    parse.assert_called_once()
    payload = parse.call_args.kwargs
    assert payload["model"] == llm_extractor.DEFAULT_LLM_MODEL
    assert payload["text_format"] is llm_extractor.LLMCareerProfile
    assert payload["input"][0]["content"] == llm_extractor._build_extraction_instructions("zh-CN")
    assert [call["operation"] for call in repository.consume_calls] == [UsageOperation.PROFILE_EXTRACTION]
    if cloud_available:
        assert response.status_code == 200, response.text
        assert response.json() == {"profile": parsed.model_dump(), "extractor": "llm", "output_language": "zh-CN"}
    else:
        assert response.status_code == 502
