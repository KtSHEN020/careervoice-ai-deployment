"""Bounded, source-backed listing evidence for Standard recommendations."""

import json
import re

from job_listing_collector.normalizer import split_sentences

_RSA = r"(?<![A-Za-z0-9])(?:RSA|responsible service of alcohol)(?![A-Za-z0-9])"
_RSA_CLAUSE = re.compile(
    r"^(?:(?:applicants? |candidates? |you )?must (?:hold|have|possess) )?"
    r"(?:a )?(?:current |valid )?(?:RSA(?: certificate| certification)?|"
    r"responsible service of alcohol(?: certificate| certification)?)"
    r"(?: (?:is )?(?:required|essential|mandatory|preferred|desirable))?[.!]?$",
    re.I,
)
_QUALIFICATION = rf"{_RSA}|\b(?:certificates?|certifications?|licen[cs]es?|qualifications?)\b"
_REQUIRED = (
    r"\b(?:required|mandatory|essential)[.!]?$|"
    r"^(?:(?:applicants?|candidates?|you) )?must (?:hold|have|possess)\b"
)
_PREFERRED = r"\b(?:preferred|desirable|advantage|nice to have)[.!]?$"
_NEGATIVE = r"\b(?:no|not|without|optional|may|if|expired)\b"
_EMPLOYMENT = re.compile(
    r"^(?:employment type:\s*|this (?:role|position) is (?:a )?)?"
    r"(?:full[- ]time|part[- ]time|casual|contract)(?:[- ]only)?"
    r"(?: (?:role|position|employment|work|hours|is available|is accepted|is supported))?\.?$", re.I,
)
_ARRANGEMENT = re.compile(
    r"\b(?:hybrid|remote|on[- ]?site|office[- ]based) (?:work|role|position|arrangement)\b",
    re.I,
)


def listing_evidence(description: str) -> dict[str, str]:
    """Select one short original clause per kind without truncating its meaning."""
    selected = {}
    for sentence in split_sentences(description):
        for clause in re.split(r";|,?\s+(?:but|while)\s+", sentence, flags=re.I):
            clause = clause.strip()
            if len(clause.encode()) > 160:
                continue
            kind = None
            if re.search(
                r"\b(?:night|overnight|evening|day|weekend) shifts?\b|\bwork nights\b|"
                r"\b(?:weekends?|public holidays?) (?:are )?(?:required|optional)\b",
                clause, re.I,
            ):
                kind = "shift_schedule"
            elif _EMPLOYMENT.fullmatch(clause):
                kind = "employment_type"
            elif _ARRANGEMENT.search(clause):
                kind = "work_arrangement"
            elif re.fullmatch(
                r"no (?:prior |professional |bartending ){0,3}experience (?:is )?required[.!]?",
                clause, re.I,
            ):
                kind = "experience_not_required"
            elif not (re.search(_NEGATIVE, clause, re.I) or re.match(r"our |we have ", clause, re.I)):
                for requirement, pattern in (("qualification", _QUALIFICATION), ("experience", r"\bexperience\b")):
                    if re.search(pattern, clause, re.I):
                        if re.search(_RSA, clause, re.I) and not _RSA_CLAUSE.fullmatch(clause):
                            break
                        required = re.search(_REQUIRED, clause, re.I)
                        preferred = re.search(_PREFERRED, clause, re.I)
                        if bool(required) != bool(preferred):
                            kind = f"{'required' if required else 'preferred'}_{requirement}"
                        break
            if kind:
                # A later explicit RSA clause can displace a less specific qualification.
                if kind not in selected or (
                    kind.endswith("_qualification")
                    and re.search(_RSA, clause, re.I)
                    and not re.search(_RSA, selected[kind], re.I)
                ):
                    selected[kind] = clause
    return selected


def bounded_excerpts(evidence: dict[str, str]) -> dict[str, str]:
    """Keep the description evidence within the per-listing prompt budget."""
    excerpts: dict[str, str] = {}
    for kind in (
        "required_qualification", "required_experience", "employment_type", "shift_schedule",
        "preferred_qualification", "preferred_experience", "experience_not_required", "work_arrangement",
    ):
        if kind not in evidence:
            continue
        candidate = {**excerpts, kind: evidence[kind]}
        if len(json.dumps(candidate, ensure_ascii=False, separators=(",", ":")).encode()) <= 540:
            excerpts = candidate
    return excerpts


def rsa_matches(profile: dict, evidence: dict[str, str]) -> bool:
    rsa_notes = [note for note in profile.get("notes", []) if re.search(_RSA, note, re.I)]
    if any(re.search(r"\b(?:no|not|expired|without|pending|don[’' ]?t)\b|没有|未取得|过期", note, re.I)
           for note in rsa_notes):
        return False
    stated = any(re.fullmatch(
        r"(?:I (?:hold|have) (?:a )?(?:current |valid )?|(?:持有|拥有)\s*)?"
        r"(?:RSA(?: certificate| certification|\s*证书)|responsible service of alcohol certificate)[。. ]*",
        note, re.I,
    ) for note in rsa_notes + profile.get("skills", []))
    return stated and any(
        kind in evidence and _RSA_CLAUSE.fullmatch(evidence[kind])
        for kind in ("required_qualification", "preferred_qualification")
    )



def bartending_experience_to_verify(profile: dict, evidence: dict[str, str]) -> str | None:
    """Surface a stated lack of professional experience beside a relevant requirement."""
    required = evidence.get("required_experience")
    if required and re.search(r"\bbartending experience\b", required, re.I) and any(
        re.fullmatch(
            r"(?:I have )?no (?:professional )?bartending experience|(?:没有|无)(?:专业)?调酒经验",
            note.strip().rstrip(".。"), re.I,
        )
        for note in profile.get("notes", [])
    ):
        return required
    return None
