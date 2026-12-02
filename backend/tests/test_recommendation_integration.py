from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from careervoice_ai_web_app.persistent_usage import (
    DailyUsageSnapshot,
    UsageDecision,
    UsageOperation,
)
from careervoice_ai_web_app.user_models import AppUser

from backend.app.config import BackendSettings
from backend.app.main import create_app
from backend.app.recommendation_runtime import (
    CareerVoiceRecommendationWorkflowFactory,
)
from backend.app.recommendation_service import (
    RecommendationService,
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


def career_profile() -> dict[str, object]:
    return {
        "target_roles": [
            "backend developer",
        ],
        "skills": [
            "Python",
            "Git",
        ],
        "experience_level": "junior",
        "preferred_locations": [
            "Adelaide",
        ],
        "preferred_work_types": [
            "hybrid",
        ],
        "liked_areas": [
            "backend development",
        ],
        "disliked_areas": [],
        "hard_constraints": [],
        "career_goals": [
            "software engineering",
        ],
        "notes": [],
    }


def normalized_job() -> dict[str, object]:
    return {
        "job_id": "job-1",
        "title": "Junior Backend Developer",
        "company": "Example Company",
        "location": "Adelaide",
        "work_type": "hybrid",
        "seniority": "junior",
        "description": (
            "Build Python backend services."
        ),
        "required_skills": [
            "Python",
            "Git",
        ],
        "preferred_skills": [
            "Docker",
        ],
        "responsibilities": [
            "Build backend services.",
        ],
        "tags": [
            "backend development",
            "software engineering",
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
        ).isoformat(),
    }


@pytest.mark.parametrize("chinese", [False, True])
def test_recommendation_api_reaches_real_rule_based_recommender(chinese: bool) -> None:
    user = create_user()
    usage_repository = FakeUsageRepository()

    workflow_factory = (
        CareerVoiceRecommendationWorkflowFactory(
            usage_repository=usage_repository,
            daily_ai_unit_limit=40,
        )
    )

    recommendation_service = RecommendationService(
        workflow_factory=workflow_factory,
        translate=lambda keys: {
            key: "No night shifts" for key in keys if key == ("hard_constraints", "不接受夜班")
        },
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
        recommendation_provider=(
            recommendation_service
        ),
    )

    client = TestClient(app)
    profile = career_profile()
    if chinese:
        profile.update(
            target_roles=["后端开发"],
            experience_level="初级",
            preferred_locations=["阿德莱德"],
            preferred_work_types=["混合办公", "只有每周可远程三天才考虑全职"],
            disliked_areas=["不希望轮夜班"],
            notes=["七月可以入职"],
            hard_constraints=["不接受夜班"],
        )

    response = client.post(
        "/api/v1/recommendations",
        headers={
            "Authorization": (
                "Bearer valid-test-token"
            ),
        },
        json={
            "profile": profile,
            "jobs": [
                normalized_job(),
            ],
            "scorer": "rules",
            "max_results": 5,
            "exclude_rejected": False,
            "output_language": "en",
        },
    )

    assert response.status_code == 200

    body = response.json()
    assert body["unresolved_mappings"] == (
        ["只有每周可远程三天才考虑全职", "不希望轮夜班", "七月可以入职"] if chinese else []
    )

    assert body["settings"] == {
        "scorer": "rules",
        "max_results": 5,
        "exclude_rejected": False,
    }

    assert body["scoring_method"] == "rules"
    assert body["output_language"] == "en"

    assert body["total_jobs_scored"] == 1
    assert (
        body["total_recommendations_returned"]
        == 1
    )

    assert len(
        body["recommendations"]
    ) == 1

    recommendation = (
        body["recommendations"][0]
    )

    assert recommendation["job_id"] == "job-1"

    assert recommendation["rule_explanations"] == {
        "reasons": [
            {"code": code, "parameters": {"value": value}}
            for code, value in [
                ("matched_skills", "Python, Git"),
                ("matched_target_role", "backend developer"),
                ("matched_experience", "junior"),
                ("matched_location", "Adelaide"),
                ("matched_work_type", "hybrid"),
                ("matched_liked_area", "backend development"),
                ("matched_career_goal", "software engineering"),
            ]
        ],
        "penalties": [],
    }

    assert (
        recommendation["title"]
        == "Junior Backend Developer"
    )

    assert (
        recommendation["scoring_method"]
        == "rules"
    )

    assert isinstance(
        recommendation["match_score"],
        int,
    )

    assert (
        recommendation[
            "is_rejected_by_constraints"
        ]
        is False
    )

    assert isinstance(
        recommendation["reasons"],
        list,
    )

    assert isinstance(
        recommendation["missing_skills"],
        list,
    )

    assert isinstance(
        recommendation["penalties"],
        list,
    )

    assert isinstance(
        recommendation["matched_details"],
        dict,
    )

    assert (
        usage_repository.consume_calls
        == []
    )


    if chinese:
        response = client.post(
            "/api/v1/recommendations",
            headers={"Authorization": "Bearer valid-test-token"},
            json={
                "profile": {**profile, "target_roles": []},
                "jobs": [{**normalized_job(), "description": "Night shifts required."}],
                "scorer": "rules",
                "max_results": 5,
                "exclude_rejected": True,
                "output_language": "zh-CN",
            },
        )
        assert response.status_code == 200, response.text
        assert response.json()["total_jobs_scored"] == 1
        assert response.json()["recommendations"] == []
        assert profile["hard_constraints"] == ["不接受夜班"]


def local_recommendation_client(monkeypatch):
    from backend.app import recommendation_runtime

    usage = FakeUsageRepository()
    monkeypatch.setattr(recommendation_runtime, "PostgresPersistentUsageRepository", lambda _: usage)
    settings = BackendSettings(environment="test")
    service = recommendation_runtime.build_recommendation_service(
        settings=settings,
        environment={
            "DATABASE_HOST": "fixture.invalid", "DATABASE_PORT": "5432",
            "DATABASE_NAME": "fixture", "DATABASE_USER": "fixture", "DATABASE_PASSWORD": "synthetic",
        },
    )
    return TestClient(create_app(
        settings=settings,
        current_user_resolver=FakeCurrentUserResolver(create_user()),
        recommendation_provider=service,
    )), usage


def submit_local_recommendation(client, *, jobs, profile=None, **options):
    return client.post(
        "/api/v1/recommendations",
        headers={"Authorization": "Bearer valid-test-token"},
        json={
            "profile": profile or career_profile(), "jobs": jobs,
            "scorer": "rules", "max_results": 10, "exclude_rejected": False,
            "output_language": "en", **options,
        },
    )


def mock_local_model(monkeypatch, assess, *, failure=None):
    import json
    from functools import partial

    import httpx

    from backend.app import ollama_chat

    payloads = []

    def respond(request):
        assert request.url.host == "127.0.0.1"
        if failure == "unavailable":
            raise httpx.ConnectError("private details")
        if request.url.path == "/api/tags":
            models = [] if failure == "missing_model" else [{"name": "qwen3.5:4b"}]
            return httpx.Response(200, json={"models": models})
        assert request.url.path == "/api/chat"
        if failure == "timeout":
            raise httpx.ReadTimeout("private details")
        body = json.loads(request.content)
        assert body["think"] is False and body["stream"] is False
        assert body["model"] == "qwen3.5:4b"
        payload = json.loads(body["messages"][1]["content"])
        if body["format"]["required"] == ["mappings"]:
            return httpx.Response(200, json={
                "done": True, "done_reason": "stop", "message": {"content": json.dumps({
                    "mappings": [
                        {"id": item["id"], "field": item["field"],
                         "english": "No night shifts" if item["value"] == "不接受夜班" else None}
                        for item in payload
                    ],
                })},
            })
        assert body["format"]["required"] == ["assessments"]
        payloads.append(payload)
        content = "invalid json" if failure == "invalid_json" else json.dumps({
            "assessments": assess(payload["jobs"]),
        })
        return httpx.Response(200, json={
            "done": True, "done_reason": "length" if failure == "truncated" else "stop",
            "message": {"content": content},
        })

    if failure == "busy":
        monkeypatch.setattr(ollama_chat, "_active_requests", 2)
    monkeypatch.setattr(
        ollama_chat.httpx, "AsyncClient",
        partial(httpx.AsyncClient, transport=httpx.MockTransport(respond)),
    )
    return payloads


@pytest.mark.parametrize("language", ["en", "zh-CN"])
def test_standard_runtime_scores_with_qwen_and_preserves_verified_facts(monkeypatch, language):
    from careervoice_ai_orchestrator.command_runner import CommandRunner

    def no_subprocess(*args, **kwargs):
        pytest.fail("Standard ranking must not invoke a cloud or rule subprocess")

    monkeypatch.setattr(CommandRunner, "run", no_subprocess)
    calls = mock_local_model(monkeypatch, lambda jobs: [
        {"ref": job["ref"], "score": 92 if job["ref"] != 2 else 10,
         "signals": ["role_alignment", "transferable_skills"]}
        for job in reversed(jobs)
    ])
    client, usage = local_recommendation_client(monkeypatch)
    profile = {
        **career_profile(), "skills": ["Python"],
        "hard_constraints": ["不接受夜班" if language == "zh-CN" else "No night shifts"],
        "target_roles": ["后端开发" if language == "zh-CN" else "backend developer"],
        "preferred_work_types": ["Two remote days preferred; negotiable"],
        "notes": ["没有 Kubernetes 经验"] if language == "zh-CN" else [],
    }
    title = "Full Stack Software Engineer"
    jobs = [
        {**normalized_job(), "job_id": "job-b", "title": title, "seniority": "unknown",
         "description": "Our platform uses Kubernetes. No night shifts required.",
         "required_skills": ["Python", "SQL", title]},
        {**normalized_job(), "job_id": "job-a", "description": "Night shifts required."},
        {**normalized_job(), "job_id": "job-c", "title": "Bartender", "description": "Description unavailable",
         "required_skills": [], "preferred_skills": [], "responsibilities": [], "work_type": "unknown"},
        {**normalized_job(), "job_id": "job-d", "description": "No night shifts required."},
    ]
    response = submit_local_recommendation(client, jobs=jobs, profile=profile, output_language=language)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["settings"]["scorer"] == "rules"
    assert result["scoring_method"] == "qwen"
    assert result["total_jobs_scored"] == result["total_jobs_scored_with_llm"] == 4
    assert len(calls) == 1
    assert calls[0]["profile"]["target_roles"] == ["backend developer"]
    assert calls[0]["jobs"][0]["required_skills"] == ["Python", "SQL"]
    ranked = result["recommendations"]
    assert [job["job_id"] for job in ranked] == ["job-b", "job-d", "job-a", "job-c"]
    assert [job["match_score"] for job in ranked] == [92, 92, 25, 10]
    assert ranked[0]["missing_skills"] == ["SQL"]
    assert ranked[0]["matched_details"]["matched_skills"] == ["Python"]
    assert ranked[0]["scoring_method"] == "qwen"
    assert (
        "职位未明确说明用工类型。" if language == "zh-CN" else "Employment type is unspecified."
    ) in ranked[0]["uncertainties"]
    assert (
        "请确认混合办公的远程天数是否符合你的偏好。" if language == "zh-CN"
        else "Verify whether the hybrid schedule meets your remote-work preferences."
    ) in ranked[0]["uncertainties"]
    assert ranked[2]["is_rejected_by_constraints"]
    assert not ranked[3]["is_rejected_by_constraints"]
    assert ranked[3]["uncertainties"]
    assert ranked[3]["reasons"] == []  # No evidence for a potential strength.
    assert result["unresolved_mappings"] == (["没有 Kubernetes 经验"] if language == "zh-CN" else [])
    assert ranked[0]["reasons"][0].startswith("已匹配" if language == "zh-CN" else "Required skills")
    assert usage.consume_calls == []

    excluded = submit_local_recommendation(client, jobs=jobs, profile=profile, exclude_rejected=True).json()
    assert excluded["total_jobs_scored"] == 3
    assert {job["job_id"] for job in excluded["recommendations"]} == {"job-b", "job-c", "job-d"}
    assert len(calls[1]["jobs"]) == 3


@pytest.mark.parametrize(("failure", "status"), [
    ("unavailable", 503), ("missing_model", 503), ("busy", 503), ("timeout", 504),
    ("invalid_json", 502), ("truncated", 502), ("missing", 502), ("extra", 502),
    ("duplicate", 502), ("score", 502), ("claim", 502),
])
def test_standard_recommendation_fails_closed(monkeypatch, failure, status):
    from careervoice_ai_orchestrator.command_runner import CommandRunner

    monkeypatch.setattr(CommandRunner, "run", lambda *a, **kw: pytest.fail("Unexpected scoring fallback"))

    def assess(jobs):
        first, second = [
            {"ref": job["ref"], "score": 75, "signals": []} for job in jobs
        ]
        return {
            "missing": [first],
            "extra": [first, second, {**first, "ref": 9}],
            "duplicate": [first, first],
            "score": [{**first, "score": 101}, second],
            "claim": [{**first, "reasons": ["Claims a PhD"]}, second],
        }.get(failure, [first, second])

    mock_local_model(monkeypatch, assess, failure=failure)
    client, usage = local_recommendation_client(monkeypatch)
    response = submit_local_recommendation(client, jobs=[
        normalized_job(), {**normalized_job(), "job_id": "job-2"},
    ])
    assert response.status_code == status, response.text
    assert response.json()["detail"]["code"].startswith("local_recommendation_")
    assert "private details" not in response.text
    assert usage.consume_calls == []


def test_standard_batches_rank_all_candidates_and_reject_duplicate_input(monkeypatch):
    calls = mock_local_model(monkeypatch, lambda jobs: [
        {"ref": job["ref"], "score": 50, "signals": []} for job in jobs
    ])
    client, _ = local_recommendation_client(monkeypatch)
    jobs = [{**normalized_job(), "job_id": f"job-{index:02}"} for index in reversed(range(30))]
    response = submit_local_recommendation(client, jobs=jobs, max_results=3)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["total_jobs_scored"] == 30
    assert [len(call["jobs"]) for call in calls] == [6, 6, 6, 6, 6]
    assert [job["job_id"] for job in result["recommendations"]] == ["job-00", "job-01", "job-02"]
    response = submit_local_recommendation(client, jobs=[jobs[0], jobs[0]])
    assert response.status_code == 422
    assert len(calls) == 5


def test_ai_assisted_runtime_keeps_openai_scoring_and_quota(monkeypatch):
    from types import SimpleNamespace

    from careervoice_ai_orchestrator.command_runner import CommandResult, CommandRunner
    from preference_aware_job_recommender import cli, llm_scorer
    from preference_aware_job_recommender.models import LLMJobEvaluation

    from backend.app import ollama_chat

    monkeypatch.setattr(ollama_chat.httpx, "AsyncClient", lambda *a, **kw: pytest.fail("Unexpected Ollama scoring"))
    calls = []

    def parse(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(output_parsed=LLMJobEvaluation(
            job_id="job-1", match_score=86, role_alignment="strong",
            career_goal_alignment="partial", matched_skills=["Python"], missing_skills=[],
            reasons=["Backend role alignment."], penalties=[], uncertainties=[], hard_constraint_conflicts=[],
        ))

    monkeypatch.setattr(llm_scorer, "create_openai_client", lambda: SimpleNamespace(
        responses=SimpleNamespace(parse=parse),
    ))

    def run(self, command, *, timeout_seconds):
        assert command[0] == "job-recommend" and timeout_seconds == 180
        assert command[command.index("--scorer") + 1] == "llm"
        return CommandResult(tuple(command), cli.main(command[1:]), "", "")

    monkeypatch.setattr(CommandRunner, "run", run)
    client, usage = local_recommendation_client(monkeypatch)
    response = submit_local_recommendation(client, jobs=[normalized_job()], scorer="llm")
    assert response.status_code == 200, response.text
    assert response.json()["scoring_method"] == "llm"
    assert response.json()["recommendations"][0]["match_score"] == 86
    assert len(calls) == 1
    assert len(usage.consume_calls) == 1
    assert usage.consume_calls[0]["operation"] == UsageOperation.AI_RANKING
    assert usage.consume_calls[0]["units"] == 10


def test_part_time_only_is_excluded_on_explicit_conflict_not_on_missing_evidence(monkeypatch):
    calls = mock_local_model(monkeypatch, lambda jobs: [
        {"ref": job["ref"], "score": 85, "signals": []} for job in jobs
    ])
    client, _ = local_recommendation_client(monkeypatch)
    jobs = [
        {**normalized_job(), "description": "Full-time only."},
        {**normalized_job(), "job_id": "job-2", "description": "Schedule unspecified."},
        {**normalized_job(), "job_id": "job-3", "description": "Part-time is available."},
    ]
    profile = {**career_profile(), "hard_constraints": ["Part-time only"]}
    result = submit_local_recommendation(client, jobs=jobs, profile=profile, exclude_rejected=True).json()
    assert [job["job_id"] for job in result["recommendations"]] == ["job-2", "job-3"]
    assert "Listing evidence is insufficient for: Part-time only" in result["recommendations"][0]["uncertainties"]
    assert "Listing evidence is insufficient for: Part-time only" not in result["recommendations"][1]["uncertainties"]
    assert "Employment type is unspecified." not in result["recommendations"][1]["uncertainties"]
    result = submit_local_recommendation(client, jobs=jobs[:1], profile=profile, exclude_rejected=True).json()
    assert result["recommendations"] == []
    assert result["total_jobs_scored_with_llm"] == 0
    assert len(calls) == 1
    profile = {**career_profile(), "preferred_work_types": ["Part-time preferred; full-time accepted"]}
    result = submit_local_recommendation(client, jobs=jobs[:1], profile=profile, exclude_rejected=True).json()
    assert len(result["recommendations"]) == 1
    assert not result["recommendations"][0]["is_rejected_by_constraints"]


@pytest.mark.parametrize("language", ["en", "zh-CN"])
def test_late_hospitality_evidence_and_negative_background(monkeypatch, language):
    calls = mock_local_model(monkeypatch, lambda jobs: [
        {"ref": job["ref"], "score": 70, "signals": ["relevant_background", "role_alignment"]}
        for job in jobs
    ])
    client, _ = local_recommendation_client(monkeypatch)
    common = {**normalized_job(), "title": "Bartender", "required_skills": [], "preferred_skills": []}
    jobs = [
        {**common, "description": "Welcome to our venue. " * 25
         + "A current RSA certificate is required. Two years of bartending experience are required. "
         + "Casual employment. Night shifts are optional.", "adzuna_contract_type": "casual"},
        {**common, "job_id": "job-2", "description": "Our venue offers RSA training. "
         + "Hospitality experience is preferred. No night shifts required."},
        {**common, "job_id": "job-3", "description": "Must be available to work nights."},
    ]
    profile = {
        **career_profile(), "target_roles": ["Bartender"], "experience_level": None,
        "notes": ["持有RSA证书" if language == "zh-CN" else "RSA certificate", "No professional bartending experience"],
        "preferred_work_types": ["casual", "part-time"],
        "hard_constraints": ["不能上夜班" if language == "zh-CN" else "I cannot work night shifts"],
    }
    response = submit_local_recommendation(
        client, jobs=jobs, profile=profile, output_language=language, exclude_rejected=True,
    )
    assert response.status_code == 200, response.text
    submitted, incidental = calls[0]["jobs"]
    assert submitted["adzuna_contract_type"] == "casual"
    assert submitted["description_evidence"] == {
        "required_qualification": "A current RSA certificate is required.",
        "required_experience": "Two years of bartending experience are required.",
        "employment_type": "Casual employment.",
        "shift_schedule": "Night shifts are optional.",
    }
    assert incidental["description_evidence"]["preferred_experience"] == "Hospitality experience is preferred."
    assert "required_qualification" not in incidental["description_evidence"]
    first, second = response.json()["recommendations"]
    assert [first["job_id"], second["job_id"]] == ["job-1", "job-2"]
    assert first["match_score"] == second["match_score"] == 70
    assert any("RSA" in reason for reason in first["reasons"])
    assert not any("RSA" in reason for reason in second["reasons"])
    assert len(first["reasons"]) == 2 and len(second["reasons"]) == 1
    assert first["missing_skills"] == []
    assert any(
        warning.endswith("Two years of bartending experience are required.")
        for warning in first["uncertainties"]
    )
    assert ("职位未明确说明用工类型。" if language == "zh-CN" else "Employment type is unspecified.") in second["uncertainties"]


def test_rsa_evidence_requires_an_explicit_qualification_and_current_applicant_credential():
    from backend.app.recommendation_evidence import listing_evidence, rsa_matches

    profile = {"notes": ["I hold a valid RSA certificate", "No professional bartending experience"]}
    preferred = listing_evidence("A current RSA certificate is preferred.")
    assert preferred == {"preferred_qualification": "A current RSA certificate is preferred."}
    assert rsa_matches(profile, preferred)
    assert not rsa_matches({"notes": ["RSA certificate expired"]}, preferred)
    assert not rsa_matches({"notes": ["No professional bartending experience"]}, preferred)
    assert listing_evidence("Our venue offers RSA training. RSA is not required.") == {}
    assert listing_evidence("Our product uses RSA encryption, which is required for internal compliance.") == {}
