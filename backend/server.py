"""Headless FastAPI backend server for MedSub Studio."""
from __future__ import annotations

import logging
import multiprocessing
import os
import signal
import sys
from typing import Optional

import uvicorn

from app.main import app, jobs

logger = logging.getLogger("medsub.server")


def _install_signal_handlers(server: uvicorn.Server) -> None:
    """Register SIGINT/SIGTERM/SIGBREAK handlers to cancel active FFmpeg jobs and exit cleanly."""

    def _handle_shutdown(signum: int, _frame: Optional[object] = None) -> None:
        logger.info("Received shutdown signal (%s); cancelling active render jobs...", signum)
        jobs.cancel_all()
        server.should_exit = True

    for sig_name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                signal.signal(sig, _handle_shutdown)
            except (OSError, ValueError):
                pass


def build_server(host: str = "127.0.0.1", port: int = 8000) -> uvicorn.Server:
    """Create a configured Uvicorn Server instance with graceful shutdown support."""
    config = uvicorn.Config(app, host=host, port=port, log_level="info")
    server = uvicorn.Server(config)
    _install_signal_handlers(server)
    return server


if __name__ == "__main__":
    multiprocessing.freeze_support()
    port = int(os.getenv("PORT", "8000"))
    host = os.getenv("HOST", "127.0.0.1")
    for arg in sys.argv[1:]:
        if arg.startswith("--port="):
            port = int(arg.split("=", 1)[1])
        elif arg.startswith("--host="):
            host = arg.split("=", 1)[1]

    srv = build_server(host=host, port=port)
    try:
        srv.run()
    finally:
        jobs.shutdown()
