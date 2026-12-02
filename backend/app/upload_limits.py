"""Bound multipart requests before the upload parser can spool excess bytes."""

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from careervoice_ai_web_app.document_input import MAX_DOCUMENT_BYTES
from careervoice_ai_web_app.voice_input import MAX_VOICE_RECORDING_BYTES

_MULTIPART_OVERHEAD = 64 * 1024
_UPLOAD_LIMITS = {
    "/api/v1/profile/extract-document": MAX_DOCUMENT_BYTES + _MULTIPART_OVERHEAD,
    "/api/v1/profile/transcribe-voice": MAX_VOICE_RECORDING_BYTES + _MULTIPART_OVERHEAD,
}


class UploadLimits:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        limit = _UPLOAD_LIMITS.get(scope.get("path", ""))
        if scope["type"] != "http" or scope["method"] != "POST" or limit is None:
            await self.app(scope, receive, send)
            return

        response = JSONResponse({"detail": "The upload request is too large."}, status_code=413)
        for name, value in scope["headers"]:
            if name.lower() == b"content-length" and value.isdigit():
                digits = value.lstrip(b"0") or b"0"
                maximum = str(limit).encode()
                if (len(digits), digits) > (len(maximum), maximum):
                    await response(scope, receive, send)
                    return

        received = 0
        exceeded = False
        rejected = False

        async def bounded_receive() -> Message:
            nonlocal received, exceeded
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                exceeded = True
                # The multipart parser closes its partial files on OSError.
                raise OSError("Upload request exceeded its byte limit.")
            return message

        async def bounded_send(message: Message) -> None:
            nonlocal rejected
            if not exceeded:
                await send(message)
            elif not rejected:
                rejected = True
                await response(scope, receive, send)

        await self.app(scope, bounded_receive, bounded_send)
