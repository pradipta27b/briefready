"""BriefReady Flask server (Phase B: core routes, security headers, CSRF, rate limiting)."""

from __future__ import annotations

import os
import secrets
import time
from collections import defaultdict, deque
from functools import wraps
from typing import Any

from dotenv import load_dotenv
from flask import Flask, jsonify, make_response, render_template, request, session

import analyzer

load_dotenv()


def _is_production() -> bool:
    return (os.getenv("FLASK_ENV") or "").strip().lower() == "production"


def create_app() -> Flask:
    app = Flask(__name__)

    secret_key = (os.getenv("SECRET_KEY") or "").strip()
    if not secret_key:
        # Ephemeral per-process key for local zero-.env runs; set SECRET_KEY in production.
        secret_key = secrets.token_hex(32)

    app.config.update(
        SECRET_KEY=secret_key,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=_is_production(),
        # Slightly larger than 20k chars (UTF-8 multi-byte JSON payload) so Flask hands it to our 413 handler.
        MAX_CONTENT_LENGTH=512 * 1024,
    )

    # In-memory sliding-window rate limiter for POST /api/analyze (per client IP).
    analyze_hits: dict[str, deque[float]] = defaultdict(deque)
    rate_limit_max = int(os.getenv("ANALYZE_RATE_LIMIT", "30"))
    rate_limit_window = int(os.getenv("ANALYZE_RATE_WINDOW_SEC", "60"))

    def ensure_csrf_token() -> str:
        token = session.get("csrf_token")
        if not token or not isinstance(token, str):
            token = secrets.token_urlsafe(32)
            session["csrf_token"] = token
        return token

    def require_csrf(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            expected = session.get("csrf_token")
            provided = request.headers.get("X-CSRF-Token") or ""
            if not expected or not provided or not secrets.compare_digest(expected, provided):
                return jsonify({"error": "Invalid or missing CSRF token. Refresh the page and try again."}), 403
            return fn(*args, **kwargs)

        return wrapper

    def check_analyze_rate_limit() -> bool:
        forwarded = (request.headers.get("X-Forwarded-For") or "").split(",")[0].strip()
        client_ip = forwarded or request.remote_addr or "unknown"
        now = time.monotonic()
        bucket = analyze_hits[client_ip]
        cutoff = now - rate_limit_window
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= rate_limit_max:
            return False
        bucket.append(now)
        return True

    @app.after_request
    def apply_security_headers(response):
        csp = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "object-src 'none'; "
            "base-uri 'self'; "
            "frame-ancestors 'none'; "
            "form-action 'self'"
        )
        response.headers["Content-Security-Policy"] = csp
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        return response

    @app.errorhandler(413)
    def payload_too_large(_err):
        return (
            jsonify(
                {
                    "error": f"Message is too large. Please keep it under {analyzer.MAX_TEXT_LENGTH:,} characters."
                }
            ),
            413,
        )

    @app.get("/favicon.ico")
    def favicon():
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" '
            'stroke="#2447D8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
            '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>'
            '<path d="M9 8h6"/><path d="M9 12h4"/></svg>'
        )
        resp = make_response(svg)
        resp.headers["Content-Type"] = "image/svg+xml"
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp

    @app.get("/")
    def index():
        csrf_token = ensure_csrf_token()
        resp = make_response(
            render_template(
                "index.html",
                csrf_token=csrf_token,
                max_length=analyzer.MAX_TEXT_LENGTH,
            )
        )
        return resp

    @app.get("/api/config")
    def api_config():
        csrf_token = ensure_csrf_token()
        llm_cfg = analyzer.get_llm_config()
        return jsonify(
            {
                "csrf_token": csrf_token,
                "analysis_mode": "hybrid_llm" if llm_cfg else "rule_fallback",
                "llm_provider": llm_cfg["provider"] if llm_cfg else None,
                "max_text_length": analyzer.MAX_TEXT_LENGTH,
                "default_vague_terms": list(analyzer.DEFAULT_VAGUE_TERMS),
                "google_enabled": bool(
                    (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
                    and (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
                ),
            }
        )

    @app.get("/api/samples")
    def api_samples():
        return jsonify({"samples": analyzer.SAMPLES})

    @app.post("/api/analyze")
    @require_csrf
    def api_analyze():
        if not check_analyze_rate_limit():
            return (
                jsonify(
                    {
                        "error": "Too many analysis requests. Please wait a moment and try again."
                    }
                ),
                429,
            )

        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Request body must be a JSON object."}), 400

        text = data.get("text")
        custom_words = data.get("custom_vague_words") or []
        reply_text = data.get("reply_text")

        if not isinstance(text, str) or not text.strip():
            return (
                jsonify({"error": "Paste a client message before analyzing."}),
                400,
            )

        if len(text) > analyzer.MAX_TEXT_LENGTH:
            return (
                jsonify(
                    {
                        "error": (
                            f"Message is {len(text):,} characters long. "
                            f"The limit is {analyzer.MAX_TEXT_LENGTH:,} characters — shorten it and try again."
                        )
                    }
                ),
                413,
            )

        if reply_text is not None and (
            not isinstance(reply_text, str) or len(reply_text) > analyzer.MAX_TEXT_LENGTH
        ):
            return (
                jsonify(
                    {
                        "error": f"Reply message must be text under {analyzer.MAX_TEXT_LENGTH:,} characters."
                    }
                ),
                413 if isinstance(reply_text, str) else 400,
            )

        if not isinstance(custom_words, list):
            return jsonify({"error": "custom_vague_words must be a list of strings."}), 400

        try:
            # Never log client message text.
            result = analyzer.analyze_message(
                text,
                custom_vague_words=custom_words,
                reply_text=reply_text if (isinstance(reply_text, str) and reply_text.strip()) else None,
            )
            return jsonify(result)
        except ValueError as exc:
            code = str(exc)
            if code == "EMPTY_INPUT":
                return jsonify({"error": "Paste a client message before analyzing."}), 400
            if code == "INPUT_TOO_LONG":
                return (
                    jsonify(
                        {
                            "error": f"Message exceeds the {analyzer.MAX_TEXT_LENGTH:,}-character limit."
                        }
                    ),
                    413,
                )
            return jsonify({"error": "Could not analyze message."}), 400

    return app


app = create_app()

if __name__ == "__main__":
    debug = not _is_production()
    port = int(os.getenv("PORT", "5000"))
    app.run(host="127.0.0.1", port=port, debug=debug)
