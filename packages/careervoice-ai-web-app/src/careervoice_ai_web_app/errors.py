from __future__ import annotations

from openai import APIError, APIResponseValidationError, APITimeoutError


class OrchestrationError(RuntimeError):
    """A web-safe error raised when Repo 4 cannot complete a workflow stage."""

    def __init__(
        self,
        *,
        stage: str,
        user_message: str,
        technical_details: str | None = None,
        kind: str = "unavailable",
    ) -> None:
        self.kind = kind
        self.stage = stage
        self.user_message = user_message
        self.technical_details = technical_details
        super().__init__(user_message)


def ai_provider_error(stage: str, error: APIError) -> OrchestrationError:
    if isinstance(error, APITimeoutError):
        return OrchestrationError(stage=stage, user_message="AI provider timed out.", kind="timeout")
    if isinstance(error, APIResponseValidationError):
        return OrchestrationError(
            stage=stage, user_message="AI provider returned an invalid response.", kind="invalid_response",
        )
    return OrchestrationError(stage=stage, user_message="AI provider is unavailable.")
