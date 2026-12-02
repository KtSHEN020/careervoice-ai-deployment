from datetime import datetime, timezone

from job_listing_collector.deduplicator import (
    build_deduplication_key,
    deduplicate_jobs,
    normalize_key_part,
)
from job_listing_collector.models import NormalizedJob


def make_job(
    *,
    job_id: str = "adzuna_123",
    title: str = "Junior Backend Developer",
    company: str = "Example Tech",
    location: str = "Adelaide SA",
    source_url: str = "https://www.adzuna.com.au/jobs/details/123",
) -> NormalizedJob:
    return NormalizedJob(
        job_id=job_id,
        title=title,
        company=company,
        location=location,
        work_type="hybrid",
        seniority="junior",
        description="Build and maintain backend services.",
        required_skills=["Python", "SQL"],
        preferred_skills=["Docker"],
        responsibilities=["Build backend features."],
        tags=["backend development", "software engineering"],
        source="adzuna",
        source_url=source_url,
        collected_at=datetime(2026, 6, 20, 10, 0, tzinfo=timezone.utc),
    )


def test_deduplicate_jobs_keeps_unique_jobs() -> None:
    jobs = [
        make_job(job_id="adzuna_123"),
        make_job(
            job_id="adzuna_456",
            title="Frontend Developer",
            source_url="https://www.adzuna.com.au/jobs/details/456",
        ),
    ]

    unique_jobs = deduplicate_jobs(jobs)

    assert len(unique_jobs) == 2
    assert unique_jobs[0].job_id == "adzuna_123"
    assert unique_jobs[1].job_id == "adzuna_456"


def test_same_provider_id_preserves_first_original_url() -> None:
    first = make_job(source_url="https://example.invalid/Job/A?ref=first")
    repeat = make_job(source_url="https://example.invalid/Job/A?ref=second")
    assert deduplicate_jobs([first, repeat]) == [first]


def test_distinct_provider_ids_survive_similar_urls() -> None:
    first = make_job(source_url="https://example.invalid/Job/A")
    second = make_job(job_id="adzuna_456", source_url="https://example.invalid/Job/a")
    third = make_job(job_id="adzuna_789", source_url=first.source_url)
    assert deduplicate_jobs([first, second, third]) == [first, second, third]


def test_fallback_url_preserves_path_and_query_case() -> None:
    first = make_job(job_id="unknown", source_url="https://EXAMPLE.invalid/Job/A?ref=Q")
    repeat = make_job(job_id="unknown", source_url="https://example.invalid/Job/A?ref=Q#top")
    other = make_job(job_id="unknown", source_url="https://example.invalid/Job/a?ref=q")
    assert deduplicate_jobs([first, repeat, other]) == [first, other]
    assert build_deduplication_key(first) == "url:https://example.invalid/Job/A?ref=Q"


def test_build_deduplication_key_prefers_provider_id() -> None:
    assert build_deduplication_key(make_job()) == "id:adzuna:adzuna_123"


def test_normalize_key_part_normalizes_case_and_spaces() -> None:
    value = "  Junior   Backend   Developer  "

    assert normalize_key_part(value) == "junior backend developer"


def test_normalize_key_part_removes_trailing_slash() -> None:
    value = "https://www.adzuna.com.au/jobs/details/123/"

    assert normalize_key_part(value) == "https://www.adzuna.com.au/jobs/details/123"