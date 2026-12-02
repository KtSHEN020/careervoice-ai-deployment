"""FastAPI entry point for the CareerVoice AI backend."""

from __future__ import annotations

from collections.abc import Mapping

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from careervoice_ai_web_app.errors import OrchestrationError

from backend.app.api.v1.router import (
    router as api_v1_router,
)
from backend.app.auth_runtime import (
    build_current_user_resolver,
)
from backend.app.config import BackendSettings
from backend.app.ollama_chat import OllamaChatError, local_model_ready
from backend.app.upload_limits import UploadLimits
from backend.app.security import (
    CurrentUserResolver,
    UnconfiguredCurrentUserResolver,
)
from backend.app.usage_service import (
    DailyUsageStatusProvider,
)
from backend.app.usage_runtime import (
    build_daily_usage_status_provider,
)
from backend.app.profile_runtime import (
    build_profile_extraction_service,
)
from backend.app.job_search_runtime import (
    build_job_search_service,
)
from backend.app.profile_service import (
    ProfileExtractionProvider,
)
from backend.app.job_search_service import (
    JobSearchProvider,
)
from backend.app.recommendation_service import (
    RecommendationProvider,
)
from backend.app.recommendation_runtime import (
    build_recommendation_service,
)
from fastapi.middleware.cors import CORSMiddleware


def create_app(
    settings: BackendSettings | None = None,
    current_user_resolver: CurrentUserResolver | None = None,
    daily_usage_status_provider: (
        DailyUsageStatusProvider | None
    ) = None,
    profile_extraction_provider: (
        ProfileExtractionProvider | None
    ) = None,
    job_search_provider: (
        JobSearchProvider | None
    ) = None,
    recommendation_provider: (
        RecommendationProvider | None
    ) = None,
) -> FastAPI:
    """Create and configure the CareerVoice AI API."""
    resolved_settings = (
        settings
        if settings is not None
        else BackendSettings.from_environment()
    )

    application = FastAPI(
        title=resolved_settings.api_title,
        version=resolved_settings.api_version,
    )

    application.add_middleware(UploadLimits)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(
            resolved_settings.cors_origins
        ),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    application.state.current_user_resolver = (
        current_user_resolver
        if current_user_resolver is not None
        else UnconfiguredCurrentUserResolver()
    )

    application.state.daily_usage_status_provider = (
        daily_usage_status_provider
    )

    application.state.profile_extraction_provider = (
        profile_extraction_provider
    )

    application.state.job_search_provider = (
        job_search_provider
    )

    application.state.recommendation_provider = (
        recommendation_provider
    )

    @application.exception_handler(OllamaChatError)
    async def local_inference_failure(request: Request, error: OllamaChatError) -> JSONResponse:
        code = error.code
        status = {"timeout": 504, "invalid_response": 502}.get(code, 503)
        operation = {
            "/api/v1/jobs/search": "translation",
            "/api/v1/recommendations": "local_recommendation",
        }.get(request.url.path)
        if operation:
            return JSONResponse(
                {"detail": {"code": f"{operation}_{code}", "message": str(error)}},
                status_code=status,
            )
        return JSONResponse({"detail": str(error)}, status_code=status)

    @application.exception_handler(OrchestrationError)
    async def provider_failure(request: Request, error: OrchestrationError) -> JSONResponse:
        status = {"timeout": 504, "invalid_response": 502, "provider_error": 502}.get(error.kind, 503)
        return JSONResponse({"detail": {"code": error.kind, "message": error.user_message}}, status_code=status)

    @application.get("/health")
    def health_check() -> dict[str, str]:
        return {
            "status": "ok",
            "service": "careervoice-api",
        }

    @application.get("/health/ollama")
    async def ollama_readiness() -> JSONResponse:
        ready = await local_model_ready(resolved_settings)
        return JSONResponse({"ready": ready}, status_code=200 if ready else 503)

    application.include_router(
        api_v1_router,
        prefix="/api/v1",
    )

    return application


def create_runtime_app(
    environment: Mapping[str, str] | None = None,
) -> FastAPI:
    """Create the API using its real runtime configuration."""
    settings = BackendSettings.from_environment(
        environment
    )

    current_user_resolver = (
        build_current_user_resolver(
            environment
        )
    )

    daily_usage_status_provider = (
        build_daily_usage_status_provider(
            settings=settings,
            environment=environment,
        )
    )

    profile_extraction_provider = (
        build_profile_extraction_service(
            settings=settings,
            environment=environment,
        )
    )

    job_search_provider = (
        build_job_search_service(
            settings=settings,
            environment=environment,
        )
    )

    recommendation_provider = (
        build_recommendation_service(
            settings=settings,
            environment=environment,
        )
    )

    return create_app(
        settings=settings,
        current_user_resolver=current_user_resolver,
        daily_usage_status_provider=(
            daily_usage_status_provider
        ),
        profile_extraction_provider=(
            profile_extraction_provider
        ),
        job_search_provider=(
            job_search_provider
        ),
        recommendation_provider=(
            recommendation_provider
        ),
    )


app = create_runtime_app()