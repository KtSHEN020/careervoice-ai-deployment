"""Conservative English aliases for job search and profile matching."""

import re
import unicodedata
from collections.abc import Callable, Mapping


ALIASES = {
    "target_roles": {
        "初级软件开发": "junior software developer",
        "初级软件开发工程师": "junior software developer",
        "后端开发": "backend developer",
        "后端开发工程师": "backend developer",
        "前端开发": "frontend developer",
        "前端开发工程师": "frontend developer",
        "软件开发工程师": "software developer",
        "数据分析师": "data analyst",
        "数据工程师": "data engineer",
        "python 后端开发": "python backend developer",
    },
    "preferred_locations": {
        "阿德莱德": "Adelaide",
        "悉尼": "Sydney",
        "墨尔本": "Melbourne",
        "布里斯班": "Brisbane",
        "珀斯": "Perth",
        "堪培拉": "Canberra",
        "霍巴特": "Hobart",
        "达尔文": "Darwin",
        "澳大利亚": "Australia",
    },
    "preferred_work_types": {
        "全职": "full-time",
        "兼职": "part-time",
        "合同工": "contract",
        "远程": "remote",
        "远程办公": "remote",
        "混合办公": "hybrid",
        "现场办公": "onsite",
    },
    "hard_constraints": {
        "不能上夜班": "No night shifts",
        "不接受夜班": "No night shifts",
        "不要夜班": "No night shifts",
        "仅限兼职": "Part-time only",
        "只接受兼职": "Part-time only",
    },
    "experience_level": {"实习": "intern", "初级": "junior", "中级": "mid", "高级": "senior"},
    "skills": {"数据分析": "data analysis", "机器学习": "machine learning"},
}
for aliases in ALIASES.values():
    aliases.update({value.casefold(): value for value in aliases.values()})

MATCHING_FIELDS = (
    *ALIASES,
    "liked_areas",
    "disliked_areas",
    "career_goals",
)
HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")
OTHER_EAST_ASIAN_SCRIPT = re.compile(r"[\u3040-\u30ff\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]")
TranslationKey = tuple[str, str]
ProfileTranslator = Callable[[list[TranslationKey]], dict[TranslationKey, str]]


def canonical_value(field: str, value: str) -> str:
    """Map a known whole value without changing unknown text."""
    key = " ".join(unicodedata.normalize("NFKC", value).casefold().split())
    return ALIASES.get(field, {}).get(key, value)


def normalize_matching_profile(
    profile: Mapping[str, object],
    translate: ProfileTranslator | None = None,
) -> tuple[dict[str, object], tuple[str, ...]]:
    """Derive a matching copy from the current reviewed values."""
    matching = dict(profile)
    pending: dict[TranslationKey, None] = {}
    for field in (*MATCHING_FIELDS, "notes"):
        value = matching.get(field)
        for item in value if isinstance(value, list) else (value,):
            if not isinstance(item, str) or not HAN.search(canonical_value(field, item)):
                continue
            if field == "notes" and not re.search(r"入职|到岗|没有.*经验|不会|愿意学习", item):
                continue
            pending[field, item] = None

    candidates = [key for key in pending if not OTHER_EAST_ASIAN_SCRIPT.search(key[1])]
    translated = translate(candidates) if translate is not None and candidates else {}

    def resolve(field: str, item: object) -> object:
        if not isinstance(item, str):
            return item
        return canonical_value(field, translated.get((field, item), item))

    for field in (*MATCHING_FIELDS, "notes"):
        value = matching.get(field)
        if isinstance(value, list):
            matching[field] = [resolve(field, item) for item in value]
        elif isinstance(value, str):
            matching[field] = resolve(field, value)
    unresolved = dict.fromkeys(value for field, value in pending if (field, value) not in translated)
    return matching, tuple(unresolved)
