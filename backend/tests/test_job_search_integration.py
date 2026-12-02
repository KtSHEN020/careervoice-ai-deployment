from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import Mock
from uuid import UUID

import httpx
from fastapi.testclient import TestClient
from job_listing_collector import cli
from job_listing_collector.sources.adzuna import AdzunaSource

from careervoice_ai_orchestrator.command_runner import CommandResult, CommandRunError, CommandRunner
from careervoice_ai_orchestrator.models import (
    WorkflowConfig,
)
from careervoice_ai_web_app.user_models import AppUser

from backend.app.config import BackendSettings
from backend.app.job_search_runtime import (
    CareerVoiceJobSearchWorkflowFactory,
)
from backend.app.job_search_service import (
    JobSearchService,
)
from backend.app.main import create_app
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


class FakeJobSearchUsageRecorder:
    def __init__(self) -> None:
        self.users_seen: list[AppUser] = []

    def record_job_search(
        self,
        *,
        user: AppUser,
    ) -> None:
        self.users_seen.append(
            user
        )


class FakeGateway:
    def __init__(self) -> None:
        self.collect_config_seen: (
            WorkflowConfig | None
        ) = None

    def save_career_profile(
        self,
        profile: Mapping[str, object],
        profile_path: str | Path,
    ) -> Path:
        del profile

        output_path = Path(
            profile_path
        )

        output_path.parent.mkdir(
            parents=True,
            exist_ok=True,
        )

        output_path.write_text(
            "{}",
            encoding="utf-8",
        )

        return output_path

    def resolve_queries(
        self,
        config: WorkflowConfig,
    ) -> tuple[str, ...]:
        del config

        return (
            "backend developer",
        )

    def collect_jobs(
        self,
        config: WorkflowConfig,
    ) -> list[dict[str, object]]:
        self.collect_config_seen = config

        return [
            {
                "job_id": "adzuna-1",
                "title": (
                    "Junior Backend Developer"
                ),
                "company": "Example Company",
                "location": "Adelaide",
                "work_type": "hybrid",
                "seniority": "junior",
                "description": (
                    "Build Python backend services."
                ),
                "required_skills": [
                    "Python",
                ],
                "preferred_skills": [],
                "responsibilities": [
                    "Build backend services.",
                ],
                "tags": [
                    "backend",
                ],
                "source": "adzuna",
                "source_url": (
                    "https://example.com/job/1"
                ),
                "collected_at": datetime(
                    2026,
                    9,
                    12,
                    6,
                    0,
                    tzinfo=UTC,
                ),
            }
        ]

    def extract_profile(
        self,
        config: WorkflowConfig,
        *,
        profile_input_text: str | None = None,
    ) -> dict[str, object]:
        raise AssertionError(
            "Profile extraction should not run."
        )

    def generate_recommendations(
        self,
        config: WorkflowConfig,
    ) -> dict[str, object]:
        raise AssertionError(
            "Recommendation generation should not run."
        )


def create_user() -> AppUser:
    return AppUser(
        id=TEST_USER_ID,
        email="tester@example.com",
        auth_provider="supabase",
        auth_subject="provider-user-123",
        enabled=True,
    )


def career_profile() -> dict[str, object]:
    return {
        "target_roles": [
            "backend developer",
        ],
        "skills": [
            "Python",
        ],
        "experience_level": "junior",
        "preferred_locations": [
            "Adelaide",
        ],
        "preferred_work_types": [
            "hybrid",
        ],
        "liked_areas": [],
        "disliked_areas": [],
        "hard_constraints": [],
        "career_goals": [],
        "notes": [],
    }


def test_job_search_api_reaches_real_careervoice_workflow() -> None:
    user = create_user()
    gateway = FakeGateway()
    usage_recorder = FakeJobSearchUsageRecorder()

    workflow_factory = (
        CareerVoiceJobSearchWorkflowFactory(
            gateway_factory=lambda: gateway,
        )
    )

    job_search_service = JobSearchService(
        workflow_factory=workflow_factory,
        usage_recorder=usage_recorder,
    )

    app = create_app(
        settings=BackendSettings(
            environment="test",
        ),
        current_user_resolver=(
            FakeCurrentUserResolver(
                user=user
            )
        ),
        job_search_provider=(
            job_search_service
        ),
    )

    client = TestClient(app)

    response = client.post(
        "/api/v1/jobs/search",
        headers={
            "Authorization": (
                "Bearer valid-test-token"
            ),
        },
        json={
            "profile": career_profile(),
            "roles": [
                "backend developer",
                "python developer",
            ],
            "location": "Adelaide",
            "max_results_per_role": 5,
            "source": "adzuna",
            "output_language": "zh-CN",
        },
    )

    assert response.status_code == 200

    body = response.json()

    assert body["settings"] == {
        "roles": [
            "backend developer",
            "python developer",
        ],
        "location": "Adelaide",
        "max_results_per_role": 5,
        "source": "adzuna",
    }

    assert body["output_language"] == "zh-CN"

    assert len(body["jobs"]) == 1

    assert (
        body["jobs"][0]["job_id"]
        == "adzuna-1"
    )

    assert (
        body["jobs"][0]["title"]
        == "Junior Backend Developer"
    )

    assert gateway.collect_config_seen is not None

    config = gateway.collect_config_seen

    assert config.job_queries == (
        "backend developer",
        "python developer",
    )

    assert config.job_location == "Adelaide"
    assert config.job_max_results == 5
    assert config.job_source == "adzuna"
    assert config.output_language == "zh-CN"

    assert usage_recorder.users_seen == [
        user
    ]


def test_bilingual_profiles_send_equivalent_adzuna_requests_and_refresh_after_edits(monkeypatch):
    provider_requests = []
    provider_failure = None
    translate = Mock(side_effect=lambda keys: {
        key: "Embedded Software Developer"
        for key in keys if key == ("target_roles", "嵌入式系统软件开发")
    })
    usage_recorder = FakeJobSearchUsageRecorder()

    def respond(request: httpx.Request) -> httpx.Response:
        provider_requests.append((request.url.path, dict(request.url.params)))
        if provider_failure == "timeout":
            raise httpx.ReadTimeout("private provider details")
        if provider_failure == "invalid_response":
            return httpx.Response(200, json={"results": "invalid"})
        if provider_failure == "provider_error":
            return httpx.Response(503)
        return httpx.Response(200, json={"results": [{
            "id": "1",
            "title": "Backend Developer",
            "redirect_url": "https://example.invalid/job/1",
            "description": "Develop Python services.",
        }]})

    def run_collector(self, command, *, timeout_seconds):
        assert timeout_seconds == 40
        assert command[0] == "job-collect"
        result = CommandResult(tuple(command), cli.main(command[1:]), "", "")
        if result.return_code:
            raise CommandRunError(result)
        return result

    monkeypatch.setattr(CommandRunner, "run", run_collector)
    with httpx.Client(transport=httpx.MockTransport(respond)) as transport:
        adapter = AdzunaSource("test-id", "test-key", client=transport)
        monkeypatch.setattr(cli, "create_source", lambda name: adapter)
        client = TestClient(create_app(
            settings=BackendSettings(environment="test"),
            current_user_resolver=FakeCurrentUserResolver(create_user()),
            job_search_provider=JobSearchService(
                workflow_factory=CareerVoiceJobSearchWorkflowFactory(),
                usage_recorder=usage_recorder,
                translate=translate,
            ),
        ))

        def search(roles, location, language, *, confirmed_roles=None, status=200):
            response = client.post(
                "/api/v1/jobs/search",
                headers={"Authorization": "Bearer valid-test-token"},
                json={
                    "profile": {
                        **career_profile(),
                        "target_roles": confirmed_roles if confirmed_roles is not None else roles,
                        "preferred_locations": [location],
                    },
                    "roles": roles,
                    "location": location,
                    "max_results_per_role": 5,
                    "output_language": language,
                },
            )
            assert response.status_code == status, response.text
            return response.json()

        english = search(["Junior Software Developer", "Backend Developer", "Python Backend Developer"], "Adelaide", "zh-CN")
        chinese = search(["初级软件开发", "后端开发", "Python 后端开发"], "阿德莱德", "en")
        assert provider_requests[:3] == provider_requests[3:6]
        assert [(params["what"], params["where"]) for _, params in provider_requests[:3]] == [
            ("junior software developer", "Adelaide"),
            ("backend developer", "Adelaide"),
            ("python backend developer", "Adelaide"),
        ]
        assert len(english["jobs"]) == len(chinese["jobs"]) == 1
        assert english["jobs"][0]["job_id"] == chinese["jobs"][0]["job_id"]
        assert chinese["settings"]["roles"] == ["初级软件开发", "后端开发", "Python 后端开发"]
        assert chinese["settings"]["location"] == "阿德莱德"
        assert chinese["unresolved_mappings"] == []

        edited = search(["数据分析师"], "阿德莱德", "zh-CN")
        assert provider_requests[-1][1]["what"] == "data analyst"
        assert edited["settings"]["roles"] == ["数据分析师"]
        translate.assert_not_called()

        manual = search(["嵌入式系统软件开发"], "阿德莱德", "en", confirmed_roles=[])
        assert manual["settings"]["roles"] == ["嵌入式系统软件开发"]
        translate.assert_called_once_with([("target_roles", "嵌入式系统软件开发")])
        search(["Embedded Software Developer"], "Adelaide", "zh-CN")
        assert provider_requests[-1] == provider_requests[-2]
        request_count = len(provider_requests)
        usage_count = len(usage_recorder.users_seen)
        unresolved = search(["嵌入式系统软件开发", "星河项目顾问"], "阿德莱德", "zh-CN", status=422)
        assert unresolved["detail"] == {
            "code": "unresolved_search_criteria",
            "unresolved_mappings": ["星河项目顾问"],
            "criteria": [{"field": "roles", "index": 1}],
            "message": "请将无法翻译的岗位或地点改为英文后重试。",
        }
        assert len(provider_requests) == request_count
        assert len(usage_recorder.users_seen) == usage_count


        for provider_failure, status in [("timeout", 504), ("invalid_response", 502), ("provider_error", 502)]:
            failed = search(["Backend Developer"], "Adelaide", "en", status=status)
            assert failed["detail"]["code"] == provider_failure
            assert "private provider details" not in str(failed)
        assert len(usage_recorder.users_seen) == usage_count
