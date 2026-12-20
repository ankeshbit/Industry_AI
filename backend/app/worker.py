"""
Background Worker Process for INDUSTRIA AI (PRD v1.2 §8.5, §18.3, AC-JOB-1..5)
Polls the jobs table, claims jobs atomically, updates heartbeats, and executes workloads.
Supports clean signal-based graceful shutdown on Windows 11 and Linux.
"""

import os
import signal
import sys
import time
import threading
import uuid
import tempfile
import logging
from pathlib import Path
from typing import Optional

from backend.app.config import settings
from backend.app.database import SessionLocal, check_database_connection, engine
from backend.app.migrations import ensure_database_schema
from backend.app.services.queue_service import claim_next_job, execute_job_synchronous

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("worker")

HEARTBEAT_FILE = Path(
    os.environ.get(
        "WORKER_HEARTBEAT_FILE",
        str(Path(tempfile.gettempdir()) / "industria_worker_heartbeat.txt"),
    )
)


def _record_heartbeat() -> None:
    """Touch/update worker heartbeat file for container liveness healthchecks."""
    try:
        HEARTBEAT_FILE.parent.mkdir(parents=True, exist_ok=True)
        HEARTBEAT_FILE.write_text(str(time.time()), encoding="utf-8")
    except Exception:
        # Silently tolerate permissions/missing /tmp in non-standard container environments
        pass


def _install_shutdown_handlers(stop_event: threading.Event) -> list:
    """
    Installs OS signal handlers (SIGINT, SIGTERM, and SIGBREAK on Windows) when running
    on the main thread so idle waits abort cleanly and in-flight jobs finish before exit.
    Returns previously registered handlers so callers can restore them if needed.
    """
    if threading.current_thread() is not threading.main_thread():
        return []

    previous = []

    def _handle_signal(signum, _frame):
        logger.info(f"Received shutdown signal ({signum}); finishing current work and stopping worker.")
        stop_event.set()

    for sig_name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                old = signal.getsignal(sig)
                signal.signal(sig, _handle_signal)
                previous.append((sig, old))
            except (ValueError, OSError):
                pass
    return previous


def _wait_for_startup_database(
    retries: int = 1,
    retry_delay: float = 2.0,
    stop_event: Optional[threading.Event] = None,
) -> None:
    """
    Checks PostgreSQL connectivity on startup with bounded retries when configured
    (e.g., when database service is still warming up), failing loudly if exhausted.
    """
    attempts = max(1, int(retries))
    last_err: Optional[Exception] = None
    for idx in range(attempts):
        if stop_event and stop_event.is_set():
            raise RuntimeError("Worker shutdown requested before database connectivity check succeeded.")
        try:
            check_database_connection(engine)
            return
        except Exception as exc:
            last_err = exc
            if idx + 1 >= attempts:
                break
            logger.warning(
                f"Worker database connection check failed (attempt {idx + 1}/{attempts}); "
                f"retrying in {retry_delay}s: {exc}"
            )
            if stop_event:
                stop_event.wait(retry_delay)
            else:
                time.sleep(retry_delay)
    raise last_err  # type: ignore[misc]


def run_worker_loop(
    worker_id: Optional[str] = None,
    poll_interval: float = 1.0,
    max_iterations: Optional[int] = None,
    stop_event: Optional[threading.Event] = None,
    db_connect_retries: int = 1,
    db_connect_retry_delay: float = 2.0,
):
    """Worker polling loop claiming and running jobs cleanly until stopped."""
    shutdown_event = stop_event or threading.Event()
    previous_handlers = _install_shutdown_handlers(shutdown_event)

    try:
        # Enforce configuration validity, database connectivity, and authoritative schema readiness before polling jobs
        settings.validate_configuration()
        _wait_for_startup_database(
            retries=db_connect_retries,
            retry_delay=db_connect_retry_delay,
            stop_event=shutdown_event,
        )
        ensure_database_schema(engine)

        if not worker_id:
            worker_id = f"worker-{os.getpid()}-{str(uuid.uuid4())[:8]}"

        logger.info(f"Starting background worker: {worker_id}")
        iterations = 0

        while not shutdown_event.is_set():
            if max_iterations is not None and iterations >= max_iterations:
                break
            iterations += 1

            _record_heartbeat()

            db = SessionLocal()
            try:
                job = claim_next_job(db, worker_id)
                if job:
                    logger.info(f"Claimed job {job.id} (type: {job.job_type}, org: {job.organisation_id})")
                    execute_job_synchronous(db, job, worker_id=worker_id)
                    logger.info(f"Finished job {job.id} with status: {job.status}")
                else:
                    shutdown_event.wait(poll_interval)
            except KeyboardInterrupt:
                logger.info(f"KeyboardInterrupt received; stopping worker {worker_id} cleanly.")
                shutdown_event.set()
                try:
                    db.rollback()
                except Exception:
                    pass
                break
            except Exception as e:
                logger.error(f"Worker iteration error: {e}", exc_info=True)
                try:
                    db.rollback()
                except Exception as rb_err:
                    logger.warning(f"Error rolling back worker session: {rb_err}")
                shutdown_event.wait(poll_interval)
            finally:
                try:
                    db.close()
                except Exception as close_err:
                    logger.warning(f"Error closing session (connection likely recycled): {close_err}")

        logger.info(f"Background worker {worker_id} stopped cleanly.")
    finally:
        for sig, old_handler in previous_handlers:
            try:
                signal.signal(sig, old_handler)
            except (ValueError, OSError):
                pass
        engine.dispose()


if __name__ == "__main__":
    run_worker_loop(db_connect_retries=5, db_connect_retry_delay=2.0)
