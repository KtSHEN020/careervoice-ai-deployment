import hashlib
import re
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS_DIR = ROOT / "supabase" / "migrations"

CUTOFF = "20261119083000"
CUTOFF_FILE = "20261119083000_revoke_data_api_execute_on_definer_functions.sql"
ROLES = "from anon, authenticated, service_role"
EXPECTED_STATEMENTS = [
    "revoke execute on function public.consume_daily_usage"
    f"(uuid, date, integer, integer, text) {ROLES}",
    f"revoke execute on function public.find_app_user_by_identity(text, text) {ROLES}",
    f"revoke execute on function public.get_daily_usage(uuid, date) {ROLES}",
]

TRIGGER = re.compile(r"(?i)\b(security|grant|privileges)\b")
REVIEW_CHECKLIST = (
    "review checklist: (1) each create, create or replace, or alter that makes a "
    "function SECURITY DEFINER, including drop and re-create, is followed in the "
    "same file by REVOKE EXECUTE from PUBLIC, anon, authenticated and service_role; "
    "(2) no GRANT to PUBLIC, anon, authenticated or service_role on functions, "
    "including ON ROUTINE and ON ALL FUNCTIONS or ROUTINES IN SCHEMA; (3) no ALTER "
    "DEFAULT PRIVILEGES granting to those roles; (4) after deployment, the "
    "has_function_privilege check is run"
)

# Adding or updating an entry requires the maintainer's review of the
# migration's exact content and a decision-log entry. This test checks only
# the decision ID's format, not that the review happened.
ALLOWLIST: dict[str, tuple[str, str]] = {}


def find_triggers(content: bytes) -> list[str]:
    text = content.decode("utf-8")
    return sorted({match.lower() for match in TRIGGER.findall(text)})


def _timestamp(filename: str) -> str:
    return filename.split("_", 1)[0]


def tripwire_problems(
    files: dict[str, bytes], allowlist: dict[str, tuple[str, str]]
) -> list[str]:
    problems: list[str] = []

    def report(name: str, reason: str) -> None:
        triggers = ", ".join(find_triggers(files[name])) if name in files else ""
        problems.append(
            f"{name} (triggers: {triggers or 'none'}): {reason}; {REVIEW_CHECKLIST}"
        )

    for name, (digest, decision) in sorted(allowlist.items()):
        if not re.fullmatch(r"\d{14}_[a-z0-9_]+\.sql", name):
            report(name, "allowlist filename is malformed")
        elif _timestamp(name) <= CUTOFF:
            report(name, f"allowlist timestamp is not later than {CUTOFF}")
        if name not in files:
            report(name, "allowlisted file is not present")
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            report(name, "allowlist hash is malformed")
        elif name in files and digest != hashlib.sha256(files[name]).hexdigest():
            report(name, "allowlist hash does not match the raw file bytes")
        if not re.fullmatch(r"D-\d{3}[a-z]?", decision):
            report(name, f"allowlist decision ID {decision!r} is malformed")
    for name, content in sorted(files.items()):
        if find_triggers(content) and name not in allowlist:
            report(name, "file has triggers but no allowlist entry")
    return problems


def test_cutoff_migration_exists_with_unique_timestamp() -> None:
    assert (MIGRATIONS_DIR / CUTOFF_FILE).is_file()
    assert CUTOFF_FILE.startswith(CUTOFF)
    names = [p.name for p in MIGRATIONS_DIR.iterdir() if p.name.startswith(CUTOFF)]
    assert names == [CUTOFF_FILE]


def test_cutoff_migration_revokes_data_api_execute() -> None:
    sql = (MIGRATIONS_DIR / CUTOFF_FILE).read_text(encoding="utf-8").lower()
    pieces = " ".join(sql.split()).split(";")
    assert [p.strip() for p in pieces if p.strip()] == EXPECTED_STATEMENTS


def test_later_migrations_pass_tripwire() -> None:
    files = {
        path.name: path.read_bytes()
        for path in sorted(MIGRATIONS_DIR.glob("*.sql"))
        if _timestamp(path.name) > CUTOFF
    }
    assert tripwire_problems(files, ALLOWLIST) == []


LATER = "20261201000000_example.sql"
DEFINER_SQL = (
    b"CREATE FUNCTION public.f() RETURNS int LANGUAGE sql SECURITY\n"
    b"  DEFINER AS $$ select 1 $$;\n"
)
COMMENTED_SQL = b"create function f() security /* explanation */ definer;\n"
ADP_GRANT_SQL = (
    b"alter default privileges in schema public grant execute on functions to anon;"
)
ADP_REVOKE_SQL = b"ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM anon;\n"
CLEAN_SQL = (
    b"create table public.example "
    b"(id uuid primary key, created_at timestamptz default now());\n"
)
IDENTIFIER_SQL = b"alter table t add security_flag boolean, add granted_at date;\n"
ENTRY = (hashlib.sha256(DEFINER_SQL).hexdigest(), "D-018b")
DIGEST = ENTRY[0]
APPROVED = {LATER: DEFINER_SQL}

NEGATIVES = [
    ("multiline_definer", APPROVED, {}),
    ("commented_definer", {LATER: COMMENTED_SQL}, {}),
    ("grant_to_anon", {LATER: b"grant execute on function f() to anon;\n"}, {}),
    ("default_privileges_grant", {LATER: ADP_GRANT_SQL}, {}),
    ("default_privileges_revoke", {LATER: ADP_REVOKE_SQL}, {}),
    ("edited_after_approval", {LATER: DEFINER_SQL + b"-- edited\n"}, {LATER: ENTRY}),
    ("crlf", {LATER: DEFINER_SQL.replace(b"\n", b"\r\n")}, {LATER: ENTRY}),
    ("decision_short", APPROVED, {LATER: (DIGEST, "D-18")}),
    ("decision_lowercase", APPROVED, {LATER: (DIGEST, "d-018")}),
    ("decision_trailing_space", APPROVED, {LATER: (DIGEST, "D-018 ")}),
    ("file_missing", {}, {LATER: ENTRY}),
    ("not_later_than_cutoff", {CUTOFF_FILE: DEFINER_SQL}, {CUTOFF_FILE: ENTRY}),
    ("hash_uppercase", APPROVED, {LATER: (DIGEST.upper(), "D-018")}),
    ("hash_wrong_length", APPROVED, {LATER: (DIGEST[:63], "D-018")}),
]
POSITIVES = [
    ("clean_migration", {LATER: CLEAN_SQL}, {}),
    ("approved_trigger_file", APPROVED, {LATER: ENTRY}),
    ("identifier_words", {LATER: IDENTIFIER_SQL}, {}),
    ("empty", {}, {}),
]


@pytest.mark.parametrize(("case", "files", "allowlist"), NEGATIVES)
def test_tripwire_rejects(case: str, files: dict, allowlist: dict) -> None:
    problems = tripwire_problems(files, allowlist)
    assert problems, case
    for problem in problems:
        assert problem.split(" ", 1)[0] in {*files, *allowlist}
        assert "(triggers: " in problem and REVIEW_CHECKLIST in problem


@pytest.mark.parametrize(("case", "files", "allowlist"), POSITIVES)
def test_tripwire_accepts(case: str, files: dict, allowlist: dict) -> None:
    assert tripwire_problems(files, allowlist) == [], case


def test_malformed_allowlist_filename_is_reported() -> None:
    name = "20261201000000_Example.sql"
    problems = tripwire_problems({name: DEFINER_SQL}, {name: ENTRY})
    assert len(problems) == 1
    assert "allowlist filename is malformed" in problems[0]
