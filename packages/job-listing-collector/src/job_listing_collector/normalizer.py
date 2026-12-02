from __future__ import annotations

import re
from datetime import datetime, timezone
from hashlib import sha256
from html import unescape

from job_listing_collector.deduplicator import normalize_listing_url
from job_listing_collector.models import NormalizedJob
from job_listing_collector.sources import RawJobRecord


SKILL_PATTERNS: dict[str, list[str]] = {
    "Python": [r"\bpython\b"],
    "SQL": [r"\bsql\b"],
    "Git": [r"\bgit\b"],
    "JavaScript": [r"\bjavascript\b", r"\bjs\b"],
    "TypeScript": [r"\btypescript\b", r"\bts\b"],
    "Java": [r"\bjava\b"],
    "C#": [r"\bc#(?!\w)", r"\bc sharp\b"],
    "C++": [r"\bc\+\+(?!\w)"],
    "React": [r"\breact\b", r"\breact\.js\b"],
    "Node.js": [r"\bnode\.js\b", r"\bnodejs\b"],
    "Django": [r"\bdjango\b"],
    "Flask": [r"\bflask\b"],
    "FastAPI": [r"\bfastapi\b"],
    "Docker": [r"\bdocker\b"],
    "Kubernetes": [r"\bkubernetes\b", r"\bk8s\b"],
    "AWS": [r"\baws\b", r"\bamazon web services\b"],
    "Azure": [r"\bazure\b"],
    "GCP": [r"\bgcp\b", r"\bgoogle cloud\b"],
    "Linux": [r"\blinux\b"],
    "REST": [r"\brest\b", r"\brestful\b"],
    "GraphQL": [r"\bgraphql\b"],
    "Pandas": [r"\bpandas\b"],
    "NumPy": [r"\bnumpy\b"],
    "Machine Learning": [r"\bmachine learning\b", r"\bml\b"],
    "CI/CD": [r"\bci/cd\b", r"\bcontinuous integration\b"],
}

PREFERRED_INDICATORS = (
    "preferred",
    "nice to have",
    "desirable",
    "bonus",
    "advantage",
)

RESPONSIBILITY_KEYWORDS = (
    "serve",
    "prepare",
    "check",
    "pour",
    "build",
    "develop",
    "maintain",
    "design",
    "implement",
    "test",
    "support",
    "collaborate",
    "create",
    "deploy",
    "manage",
    "improve",
)


def normalize_raw_job(
    raw_job: RawJobRecord,
    collected_at: datetime | None = None,
) -> NormalizedJob:
    """
    Convert one raw job record into the normalized Repo 2-compatible schema.
    """
    cleaned_description = clean_description(raw_job.description)
    combined_text = f"{raw_job.title}\n{cleaned_description}\n{raw_job.location}"

    required_skills, preferred_skills = extract_skills(cleaned_description)
    responsibilities = extract_responsibilities(cleaned_description)

    seniority = infer_seniority(raw_job.title)

    metadata = raw_job.raw_data if raw_job.source == "adzuna" else {}
    contract_time = metadata.get("contract_time")
    contract_type = metadata.get("contract_type")
    return NormalizedJob(
        adzuna_contract_time=contract_time if contract_time in ("full_time", "part_time") else None,
        adzuna_contract_type=contract_type if contract_type in ("permanent", "contract", "casual") else None,
        job_id=build_job_id(raw_job),
        title=raw_job.title,
        company=raw_job.company,
        location=raw_job.location,
        work_type=infer_work_type(cleaned_description),
        seniority=seniority,
        description=cleaned_description,
        required_skills=required_skills,
        preferred_skills=preferred_skills,
        responsibilities=responsibilities,
        tags=infer_tags(combined_text, required_skills),
        source=raw_job.source,
        source_url=raw_job.source_url,
        collected_at=collected_at or datetime.now(timezone.utc),
        )


def normalize_raw_jobs(
    raw_jobs: list[RawJobRecord],
    collected_at: datetime | None = None,
) -> list[NormalizedJob]:
    """
    Convert multiple raw job records into normalized jobs.
    """
    return [
        normalize_raw_job(raw_job, collected_at=collected_at)
        for raw_job in raw_jobs
    ]


def build_job_id(raw_job: RawJobRecord) -> str:
    """
    Build a stable job ID from the source name and source-specific job ID.
    """
    source = sanitize_identifier(raw_job.source)
    source_job_id = raw_job.source_job_id.strip()
    if not source_job_id:
        url = normalize_listing_url(raw_job.source_url)
        return f"{source}_url_{sha256(url.encode()).hexdigest()}" if url else f"{source}_unknown"
    if not re.fullmatch(r"[a-z0-9]+", source_job_id) or source_job_id == "unknown":
        source_job_id = "~" + source_job_id.encode().hex()

    return f"{source}_{source_job_id}"


def sanitize_identifier(value: str) -> str:
    """
    Convert an identifier into a lowercase underscore-separated string.
    """
    cleaned_value = value.strip().lower()
    cleaned_value = re.sub(r"[^a-z0-9]+", "_", cleaned_value)
    cleaned_value = cleaned_value.strip("_")

    return cleaned_value or "unknown"


def clean_description(description: str) -> str:
    """
    Remove simple HTML tags and normalize whitespace.
    """
    text = unescape(description)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text)

    return text.strip()


def infer_work_type(text: str) -> str:
    """
    Infer work type from the job text.
    """
    patterns = {
        "hybrid": r"\bhybrid (?:role|position|work(?:ing)?|arrangement)\b",
        "remote": (
            r"\b(?:fully remote (?:role|position)|remote (?:role|position)|"
            r"remote work (?:is )?(?:available|permitted|allowed|supported)|"
            r"(?:supports?|offers?) remote work|work from home is (?:available|allowed))\b"
        ),
        "onsite": r"\b(?:on[- ]?site|office[- ]based) (?:role|position)|\bon[- ]?site office based role\b",
    }
    matches = {
        arrangement
        for clause in split_sentences(text.lower())
        if not re.search(r"\b(?:no|not|unavailable|optional|may|could|depending|if)\b", clause)
        for arrangement, pattern in patterns.items()
        if re.search(pattern, clause)
    }
    remote_denied = re.search(
        r"\b(?:no remote work|remote work (?:is )?(?:not available|not allowed|unavailable))\b",
        text, re.I,
    )
    if remote_denied and matches & {"remote", "hybrid"}:
        return "unknown"
    return next(iter(matches)) if len(matches) == 1 else "unknown"


def infer_seniority(title: str) -> str:
    """Use explicit vacancy-title markers, never references to other staff."""
    title = title.strip().lower()
    patterns = {
        "intern": r"\b(?:intern|internship)$|^intern\b",
        "lead": r"^(?:lead|principal|staff)\b",
        "senior": r"^(?:senior\b|sr\. )",
        "mid": r"^(?:mid|intermediate)\b",
        "junior": r"^(?:junior|entry[- ]level|graduate|trainee)\b",
    }
    return next((level for level, pattern in patterns.items() if re.search(pattern, title)), "unknown")


def extract_skills(text: str) -> tuple[list[str], list[str]]:
    """Use explicit qualification cues within each clause."""
    required_skills: list[str] = []
    preferred_skills: list[str] = []
    for sentence in split_sentences(text):
        for clause in re.split(
            r";|,?\s+(?:but|while)\s+|(?<=required),?\s+and\s+",
            sentence,
            flags=re.I,
        ):
            preferred = contains_preferred_indicator(clause.strip())
            required = re.search(
                r"^(?:you |applicants? |candidates? )?must (?:have|know)\b|"
                r"^required skills\s*:|^(?:this|the) (?:role|position) requires\b|"
                r"\b(?:is|are) (?:required|essential|mandatory)\b",
                clause, re.I,
            )
            negated = re.search(r"\b(?:no|not|without)\b", clause, re.I)
            if preferred and (not negated or re.search(r"\bnot (?:required|mandatory)\b", clause, re.I)):
                add_unique_items(preferred_skills, find_skills_in_text(clause))
            elif required and not negated:
                add_unique_items(required_skills, find_skills_in_text(clause))

    return required_skills, [skill for skill in preferred_skills if skill not in required_skills]


def find_skills_in_text(text: str) -> list[str]:
    """
    Find known skills in a piece of text.
    """
    found_skills = []

    for skill, patterns in SKILL_PATTERNS.items():
        for pattern in patterns:
            if re.search(pattern, text, flags=re.IGNORECASE):
                found_skills.append(skill)
                break

    return found_skills


def contains_preferred_indicator(text: str) -> bool:
    """
    Return True if a sentence looks like it describes preferred skills.
    """
    normalized_text = text.lower()

    indicators = "|".join(PREFERRED_INDICATORS)
    return bool(re.search(
        rf"^(?:preferred skills|{indicators})\s*:|"
        rf"\b(?:is|are) (?:a |an )?(?:{indicators})\b",
        normalized_text,
    ))


def extract_responsibilities(description: str) -> list[str]:
    """
    Extract simple responsibility sentences from the cleaned description.
    """
    responsibilities = []

    for sentence in split_sentences(description):
        normalized_sentence = sentence.lower()

        if re.match(
            r"^(?:you will )?(?:" + "|".join(RESPONSIBILITY_KEYWORDS) + r")\b",
            normalized_sentence,
        ):
            responsibilities.append(sentence)

    return responsibilities[:5]


def infer_tags(text: str, skills: list[str]) -> list[str]:
    """
    Infer simple job tags from title, description, and extracted skills.
    """
    normalized_text = text.lower()
    tags = []

    if re.search(r"\b(backend|back-end|server-side|api|apis)\b", normalized_text):
        tags.append("backend development")

    if re.search(
        r"\b(frontend|front-end|react|user interface)\b",
        normalized_text,
    ):
        tags.append("frontend development")

    if re.search(
        r"\b(data|analytics|bi|business intelligence|pandas|sql)\b",
        normalized_text,
    ):
        tags.append("data")

    if re.search(
        r"\b(machine learning|ai|artificial intelligence)\b",
        normalized_text,
    ):
        tags.append("machine learning")

    if re.search(r"\b(cloud|aws|azure|gcp)\b", normalized_text):
        tags.append("cloud")

    if re.search(r"\b(docker|kubernetes|ci/cd|devops)\b", normalized_text):
        tags.append("devops")

    if skills or re.search(
        r"\b(software|developer|engineer|programmer|application developer)\b",
        normalized_text,
    ):
        tags.append("software engineering")

    return tags or ["general"]


def split_sentences(text: str) -> list[str]:
    """
    Split text into simple sentence-like chunks.
    """
    cleaned_text = clean_description(text)

    if not cleaned_text:
        return []

    sentences = re.split(r"(?<=[.!?])\s+|\n+", cleaned_text)

    return [sentence.strip(" -•") for sentence in sentences if sentence.strip(" -•")]


def add_unique_items(target: list[str], items: list[str]) -> None:
    """
    Append items to a list while preserving order and avoiding duplicates.
    """
    for item in items:
        if item not in target:
            target.append(item)