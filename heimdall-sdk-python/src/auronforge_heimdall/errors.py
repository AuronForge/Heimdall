from __future__ import annotations

from typing import Any


class HeimdallError(Exception):
    """Erro base do SDK Heimdall."""

    status_code: int = 500
    code: str = "heimdall_error"

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        code: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        if status_code is not None:
            self.status_code = status_code
        if code is not None:
            self.code = code
        self.details = details or {}


class HeimdallUnauthorizedError(HeimdallError):
    """Erro 401 — credencial ausente, inválida, expirada ou revogada."""

    status_code: int = 401
    code: str = "unauthorized"

    def __init__(
        self,
        message: str = "Authentication required",
        *,
        www_authenticate: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message, status_code=401, code="unauthorized", details=details)
        self.www_authenticate = www_authenticate


class HeimdallForbiddenError(HeimdallError):
    """Erro 403 — usuário autenticado, porém sem permissão ou entitlement de módulo."""

    status_code: int = 403
    code: str = "forbidden"

    def __init__(
        self,
        message: str = "Access denied",
        *,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message, status_code=403, code="forbidden", details=details)
