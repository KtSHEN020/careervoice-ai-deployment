import json
from functools import partial

import httpx
import pytest

from backend.app import ollama_chat
from backend.app.config import BackendSettings
from backend.app.profile_normalization import normalize_matching_profile
from backend.app.profile_translation import MAX_ITEMS, translate_values


def test_matching_copy_preserves_unmapped_text_priority_and_uncertainty():
    profile = {
        "target_roles": ["后端开发", "初级软件开发", "星河项目顾问"],
        "skills": ["Python", "SQL", "React", "FastAPI", "机器学习"],
        "preferred_work_types": ["全职", "混合办公", "只有每周可远程三天才考虑兼职"],
        "preferred_locations": ["阿德莱德", "星河湾"],
        "experience_level": None,
        "disliked_areas": ["不喜欢夜班，但可以协商"],
        "hard_constraints": ["No weekend work"],
        "notes": ["曾在星河科技工作"],
    }
    matching, unresolved = normalize_matching_profile(profile)
    assert matching["target_roles"] == ["backend developer", "junior software developer", "星河项目顾问"]
    assert matching["skills"] == ["Python", "SQL", "React", "FastAPI", "machine learning"]
    assert matching["preferred_work_types"] == ["full-time", "hybrid", "只有每周可远程三天才考虑兼职"]
    assert matching["preferred_locations"] == ["Adelaide", "星河湾"]
    for field in ("experience_level", "disliked_areas", "hard_constraints", "notes"):
        assert matching[field] == profile[field]
    assert profile["target_roles"] == ["后端开发", "初级软件开发", "星河项目顾问"]
    assert profile["skills"][-1] == "机器学习"
    assert set(unresolved) == {"星河项目顾问", "星河湾", "只有每周可远程三天才考虑兼职", "不喜欢夜班，但可以协商"}


ROLE_TRANSLATIONS = {
    "嵌入式系统软件开发": "embedded software developer",
    "云平台运维工程师": "cloud platform operations engineer",
    "自然语言处理研究助理": "natural language processing research assistant",
    "数据管道开发工程师": "data pipeline developer",
    "Python 数据工程师": "Python data engineer",
}
MEANING_TRANSLATIONS = {
    "更倾向全职，但也接受兼职": "Full-time preferred; part-time also acceptable",
    "希望每周至少两天远程办公，条件可协商": "At least two remote days per week preferred; negotiable",
    "没有 Kubernetes 经验": "No Kubernetes experience",
    "愿意学习 Kubernetes": "Willing to learn Kubernetes",
    "可以立即入职": "Available to start immediately",
    "八月可以入职": "Available to start in August",
    "不接受夜班": "No night shifts",
    "阿德莱德及周边地区": "Adelaide and surrounding areas",
    "寻找初级软件开发岗位": "Seeking a junior software development role",
}


def mock_ollama(monkeypatch, transform, *, failure=None):
    requests = []

    def respond(request):
        assert request.url.host == "127.0.0.1"
        requests.append(request.url.path)
        if failure == "offline":
            raise httpx.ConnectError("private details")
        if request.url.path == "/api/tags":
            return httpx.Response(200, json={
                "models": [] if failure == "missing_model" else [{"name": "qwen3.5:4b"}]
            })
        if failure == "timeout":
            raise httpx.ReadTimeout("private details")
        payload = json.loads(request.content)
        assert payload["think"] is False
        assert payload["model"] == "qwen3.5:4b"
        assert payload["format"]["required"] == ["mappings"]
        values = json.loads(payload["messages"][1]["content"])
        mappings = [{
            "id": value["id"],
            "field": value["field"],
            "english": (ROLE_TRANSLATIONS | MEANING_TRANSLATIONS).get(value["value"]),
        } for value in reversed(values)]
        content = "invalid JSON" if failure == "malformed" else json.dumps({
            "mappings": transform(mappings)
        })
        return httpx.Response(200, json={
            "done": True, "done_reason": "stop", "message": {"content": content},
        })

    monkeypatch.setattr(
        ollama_chat.httpx, "AsyncClient",
        partial(httpx.AsyncClient, transport=httpx.MockTransport(respond)),
    )
    return requests


def test_batched_translation_preserves_source_fields_and_meaning(monkeypatch):
    calls = mock_ollama(monkeypatch, lambda entries: entries)
    translator = partial(translate_values, BackendSettings())
    profile = {
        "target_roles": ["后端开发", *ROLE_TRANSLATIONS],
        "preferred_locations": ["阿德莱德及周边地区", "星河湾"],
        "preferred_work_types": list(MEANING_TRANSLATIONS)[:2],
        "notes": [*list(MEANING_TRANSLATIONS)[2:6], "曾在星河科技工作"],
        "hard_constraints": ["不接受夜班"],
        "career_goals": ["寻找初级软件开发岗位"],
        "skills": ["React", "SQL", "FastAPI", "AWS"],
        "experience_level": None,
    }
    matching, unresolved = normalize_matching_profile(profile, translator)
    assert calls == ["/api/tags", "/api/chat"]
    assert matching["target_roles"] == ["backend developer", *ROLE_TRANSLATIONS.values()]
    assert matching["preferred_locations"] == ["Adelaide and surrounding areas", "星河湾"]
    assert matching["preferred_work_types"] == list(MEANING_TRANSLATIONS.values())[:2]
    assert matching["notes"] == [*list(MEANING_TRANSLATIONS.values())[2:6], "曾在星河科技工作"]
    assert matching["hard_constraints"] == ["No night shifts"]
    assert matching["career_goals"] == ["Seeking a junior software development role"]
    assert matching["skills"] == profile["skills"]
    assert matching["experience_level"] is None
    assert profile["notes"][2:4] == ["可以立即入职", "八月可以入职"]
    assert unresolved == ("星河湾",)


@pytest.mark.parametrize("failure", ["offline", "missing_model", "timeout", "malformed"])
def test_translation_transport_failures_keep_original(monkeypatch, failure):
    calls = mock_ollama(monkeypatch, lambda entries: entries, failure=failure)
    translator = partial(translate_values, BackendSettings())
    profile = {"target_roles": ["后端开发", "嵌入式系统软件开发"]}
    matching, unresolved = normalize_matching_profile(profile, translator)
    assert matching["target_roles"] == ["backend developer", "嵌入式系统软件开发"]
    assert unresolved == ("嵌入式系统软件开发",)
    count = len(calls)
    assert normalize_matching_profile({"target_roles": ["Backend Developer"]}, translator) == (
        {"target_roles": ["backend developer"]}, ()
    )
    assert len(calls) == count


@pytest.mark.parametrize("transform", [
    lambda entries: entries[:-1],
    lambda entries: [*entries, {**entries[0], "id": 99}],
    lambda entries: [*entries[:-1], {**entries[0], "english": "unrelated occupation"}],
    lambda entries: [{**entry, "field": "skills"} for entry in entries],
    lambda entries: [{**entry, "id": str(entry["id"])} for entry in entries],
    lambda entries: [{**entry, "english": "x" * 361} for entry in entries],
    lambda entries: [{**entry, "english": ""} for entry in entries],
])
def test_invalid_or_misaligned_response_is_not_used(monkeypatch, transform):
    mock_ollama(monkeypatch, transform)
    keys = [("target_roles", role) for role in list(ROLE_TRANSLATIONS)[:2]]
    assert translate_values(BackendSettings(), keys) == {}


def test_suspect_values_remain_unresolved_without_discarding_valid_siblings(monkeypatch):
    mock_ollama(monkeypatch, lambda entries: [
        {**entry, "english": value}
        for entry, value in zip(entries, [
            "Adelaide", "Available immediately", "Kubernetes experience",
            "Senior data engineer", "embedded software developer",
        ], strict=True)
    ])
    keys = [
        ("target_roles", "嵌入式系统软件开发"),
        ("target_roles", "Python 数据工程师"),
        ("notes", "没有 Kubernetes 经验"),
        ("notes", "八月可以入职"),
        ("preferred_locations", "阿德莱德及周边地区"),
    ]
    assert translate_values(BackendSettings(), keys) == {keys[0]: "embedded software developer"}


def test_ambiguous_output_and_other_scripts_are_preserved(monkeypatch):
    calls = mock_ollama(monkeypatch, lambda entries: entries)
    translator = partial(translate_values, BackendSettings())
    profile = {"target_roles": ["IT系の職種", "星河项目顾问", "星河项目顾问"]}
    assert normalize_matching_profile(profile, translator) == (
        profile, ("IT系の職種", "星河项目顾问")
    )
    assert calls == ["/api/tags", "/api/chat"]


def test_translation_batch_is_bounded(monkeypatch):
    def verify_limit(entries):
        assert len(entries) == MAX_ITEMS
        return entries

    calls = mock_ollama(monkeypatch, verify_limit)
    candidates = [("target_roles", "长" * 241)] + [
        ("target_roles", f"岗位{i}") for i in range(MAX_ITEMS + 4)
    ]
    assert translate_values(BackendSettings(), candidates) == {}
    assert calls == ["/api/tags", "/api/chat"]


@pytest.mark.parametrize(("field", "source", "invalid", "valid"), [
    ("preferred_work_types", "更倾向全职，但也接受兼职",
     "Prefers part-time and also accepts full-time", "Prefers full-time; open to part-time"),
    ("notes", "没有 Kubernetes 经验", "Has Kubernetes experience, but no Python experience",
     "No experience with Kubernetes"),
    ("preferred_locations", "阿德莱德及周边地区", "Adelaide and Melbourne and surrounding areas",
     "Adelaide and nearby areas"),
    ("target_roles", "自然语言处理研究助理", "Bartender", "NLP research assistant"),
    ("preferred_work_types", "希望每周至少两天远程办公，条件可协商",
     "At least two remote days are required, but negotiable",
     "Prefers at least two days of remote work per week; negotiable"),
    ("notes", "八月可以入职", "Available immediately", "Can start in August"),
])
def test_translation_preserves_bounded_semantic_invariants(field, source, invalid, valid):
    from backend.app.profile_translation import _valid_translation

    assert not _valid_translation(field, source, invalid)
    assert _valid_translation(field, source, valid)


@pytest.mark.parametrize(("failure", "code"), [
    ("offline", "unavailable"), ("missing_model", "unavailable"),
    ("timeout", "timeout"), ("malformed", "invalid_response"),
])
def test_search_translation_can_report_provider_failure(monkeypatch, failure, code):
    from backend.app.ollama_chat import OllamaChatError

    mock_ollama(monkeypatch, lambda entries: entries, failure=failure)
    with pytest.raises(OllamaChatError) as error:
        translate_values(BackendSettings(), [("target_roles", "嵌入式系统软件开发")], raise_failures=True)
    assert error.value.code == code
    assert "private details" not in str(error.value)
