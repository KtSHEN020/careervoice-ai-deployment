"""Rule metadata must accompany existing text without changing decisions."""
import pytest
from preference_aware_job_recommender.scoring import RULE_EXPLANATION_TEMPLATES, score_job
from preference_aware_job_recommender.recommender import recommend_jobs


@pytest.mark.parametrize("language", ["en", "zh-CN"])
def test_all_rule_events_preserve_text_order_values_and_occurrences(language):
    profile = {
        "skills": ["Python"], "target_roles": ["developer"], "experience_level": "junior",
        "preferred_locations": ["Adelaide"], "preferred_work_types": ["remote"],
        "liked_areas": ["software"], "career_goals": ["software development"],
        "disliked_areas": ["sales", "sales"],
        "hard_constraints": ["avoid sales roles", "avoid sales roles"],
    }
    job = {
        "job_id": "one", "title": "Sales Consultant", "required_skills": ["Python"],
        "location": "Adelaide", "work_type": "remote", "seniority": "junior",
        "description": "software development and sales for a developer",
    }
    result = score_job(profile, job, output_language=language)
    expected = {
        "reasons": list(zip([
            "matched_skills", "matched_target_role", "matched_experience", "matched_location",
            "matched_work_type", "matched_liked_area", "matched_career_goal",
        ], ["Python", "developer", "junior", "Adelaide", "remote", "software", "software development"])),
        "penalties": [("disliked_area", "sales")] * 2 + [("hard_constraint", "avoid sales roles")] * 2,
    }
    for section, pairs in expected.items():
        assert result["rule_explanations"][section] == [
            {"code": code, "parameters": {"value": value}} for code, value in pairs
        ]
        assert result[section] == [RULE_EXPLANATION_TEMPLATES[language][code].format(value=value) for code, value in pairs]
    assert result["match_score"] == 0
    assert result["recommendation_level"] == "poor_match"
    assert result["is_rejected_by_constraints"] is True
    ranked = recommend_jobs(profile, [job, {**job, "job_id": "two"}], scorer="rules", output_language=language)
    assert [item["job_id"] for item in ranked["recommendations"]] == ["one", "two"]
    assert all(item["rule_explanations"] == result["rule_explanations"] for item in ranked["recommendations"])


def test_no_rule_events_without_matches():
    result = score_job({}, {"job_id": "empty"})
    assert result["rule_explanations"] == {"reasons": [], "penalties": []}
    assert result["reasons"] == result["penalties"] == []
