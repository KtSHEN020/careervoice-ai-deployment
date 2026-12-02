"""Configuration for the CareerVoice AI backend."""

from __future__ import annotations

import os
import re
from collections.abc import Mapping
from dataclasses import dataclass


SUPPORTED_ENVIRONMENTS = {
    "development",
    "test",
    "production",
}

DEFAULT_DAILY_AI_UNIT_LIMIT = 40

DEFAULT_CORS_ORIGINS = (
    "http://localhost:5173",
    "http://127.0.0.1:5173",
)


@dataclass(frozen=True)
class BackendSettings:
    """Runtime settings for the CareerVoice AI API."""

    environment: str = "development"
    api_title: str = "CareerVoice AI API"
    api_version: str = "0.1.0"
    daily_ai_unit_limit: int = DEFAULT_DAILY_AI_UNIT_LIMIT
    cors_origins: tuple[str, ...] = DEFAULT_CORS_ORIGINS
    ollama_base_url: str = "http://127.0.0.1:11434"
    ollama_max_concurrent: int = 2
    ollama_model: str = "qwen3.5:4b"

    def __post_init__(self) -> None:
        if not 1 <= self.ollama_max_concurrent <= 16:
            raise ValueError("OLLAMA_MAX_CONCURRENT must be between 1 and 16.")
        address = re.fullmatch(r"http://127\.0\.0\.1:([0-9]{1,5})/?", self.ollama_base_url)
        if not address or not 1 <= int(address[1]) <= 65535:
            raise ValueError("OLLAMA_BASE_URL must be an HTTP origin on 127.0.0.1 with a valid port.")
        if (
            not re.fullmatch(r"[\w.-]+:[\w.-]+", self.ollama_model, re.ASCII)
            or "cloud" in self.ollama_model.lower()
        ):
            raise ValueError("OLLAMA_MODEL must be an installed local model name with an explicit tag.")

    @classmethod
    def from_environment(
        cls,
        environment: Mapping[str, str] | None = None,
    ) -> BackendSettings:
        """Build backend settings from environment variables."""
        env = os.environ if environment is None else environment

        app_environment = env.get(
            "CAREERVOICE_ENVIRONMENT",
            "development",
        ).strip().lower()

        if not app_environment:
            app_environment = "development"

        if app_environment not in SUPPORTED_ENVIRONMENTS:
            raise ValueError(
                "CAREERVOICE_ENVIRONMENT must be one of: "
                + ", ".join(sorted(SUPPORTED_ENVIRONMENTS))
                + "."
            )

        raw_daily_limit = env.get(
            "CAREERVOICE_DAILY_AI_UNIT_LIMIT",
            str(DEFAULT_DAILY_AI_UNIT_LIMIT),
        ).strip()

        try:
            daily_ai_unit_limit = int(raw_daily_limit)
        except ValueError as exc:
            raise ValueError(
                "CAREERVOICE_DAILY_AI_UNIT_LIMIT must be an integer."
            ) from exc

        if daily_ai_unit_limit <= 0:
            raise ValueError(
                "CAREERVOICE_DAILY_AI_UNIT_LIMIT must be greater than zero."
            )

        raw_cors_origins = env.get(
            "CAREERVOICE_CORS_ORIGINS"
        )

        if raw_cors_origins is None:
            cors_origins = DEFAULT_CORS_ORIGINS
        else:
            cors_origins = tuple(
                origin.strip()
                for origin in raw_cors_origins.split(",")
                if origin.strip()
            )

            if not cors_origins:
                raise ValueError(
                    "CAREERVOICE_CORS_ORIGINS must contain "
                    "at least one origin."
                )

        try:
            ollama_max_concurrent = int(env.get("OLLAMA_MAX_CONCURRENT", "2"))
        except ValueError:
            raise ValueError("OLLAMA_MAX_CONCURRENT must be an integer.") from None

        return cls(
            environment=app_environment,
            daily_ai_unit_limit=daily_ai_unit_limit,
            cors_origins=cors_origins,
            ollama_base_url=env.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip(),
            ollama_max_concurrent=ollama_max_concurrent,
            ollama_model=env.get("OLLAMA_MODEL", "qwen3.5:4b").strip(),
        )
