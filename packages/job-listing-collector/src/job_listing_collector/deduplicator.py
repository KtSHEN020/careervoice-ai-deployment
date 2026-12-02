from __future__ import annotations

import re
from urllib.parse import urlsplit, urlunsplit

from job_listing_collector.models import NormalizedJob


def deduplicate_jobs(jobs: list[NormalizedJob]) -> list[NormalizedJob]:
    """Deduplicate by provider identity while keeping the first original row."""
    seen_keys: set[str] = set()
    unique_jobs: list[NormalizedJob] = []
    for job in jobs:
        key = build_deduplication_key(job)
        if key not in seen_keys:
            seen_keys.add(key)
            unique_jobs.append(job)
    return unique_jobs


def build_deduplication_key(job: NormalizedJob) -> str:
    job_id = job.job_id.strip()
    source = job.source.strip().casefold()
    if job_id and job_id not in {"unknown", f"{source}_unknown"}:
        return f"id:{source}:{job_id}"

    url = normalize_listing_url(job.source_url)
    if url:
        return f"url:{url}"

    return "job:" + "|".join(
        normalize_key_part(part) for part in (job.title, job.company, job.location)
    )


def normalize_key_part(value: str) -> str:
    return re.sub(r"\s+", " ", value.strip().casefold().rstrip("/"))



def normalize_listing_url(value: str) -> str:
    try:
        url = urlsplit(value.strip())
        if url.scheme in {"http", "https"} and url.hostname:
            return urlunsplit((url.scheme, url.netloc.lower(), url.path, url.query, ""))
    except ValueError:
        pass
    return ""
