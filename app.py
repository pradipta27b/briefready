"""BriefReady Flask server (routes, auth, user-scoped drafts/dictionary, security)."""

from __future__ import annotations

import os
import re
import secrets
import sqlite3
import time
from collections import defaultdict, deque
from functools import wraps
from typing import Any

from authlib.integrations.flask_client import OAuth
from dotenv import load_dotenv
from flask import (
    Flask,
    jsonify,
    make_response,
    redirect,
    render_template,
    request,
    session,
    url_for,
)
from werkzeug.security import check_password_hash, generate_password_hash

import analyzer
import db

load_dotenv()

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_MIN_PASSWORD_LEN = 8
_MAX_DRAFT_BYTES = 250_000


def _is_production() -> bool:
    return (os.getenv("FLASK_ENV") or "").strip().lower() == "production"


def create_app() -> Flask:
    app = Flask(__name__)

    secret_key = (os.getenv("SECRET_KEY") or "").strip()
    if not secret_key:
        # Ephemeral per-process key for local zero-.env runs; set SECRET_KEY in production.
        secret_key = secrets.token_hex(32)

    google_client_id = (os.getenv("GOOGLE_CLIENT_ID") or "").strip()
    google_client_secret = (os.getenv("GOOGLE_CLIENT_SECRET") or "").strip()
    google_enabled = bool(google_client_id and google_client_secret)

    app.config.update(
        SECRET_KEY=secret_key,
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=_is_production(),
        # Slightly larger than 20k chars (UTF-8 multi-byte JSON payload) so Flask hands it to our 413 handler.
        MAX_CONTENT_LENGTH=512 * 1024,
    )

    db.init_db()

    oauth = OAuth(app)
    google_client = None
    if google_enabled:
        google_client = oauth.register(
            name="google",
            client_id=google_client_id,
            client_secret=google_client_secret,
            server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
            client_kwargs={"scope": "openid email profile"},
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

    def rotate_csrf_token() -> str:
        token = secrets.token_urlsafe(32)
        session["csrf_token"] = token
        return token

    def require_csrf(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            expected = session.get("csrf_token")
            provided = request.headers.get("X-CSRF-Token") or ""
            if not expected or not provided or not secrets.compare_digest(expected, provided):
                return (
                    jsonify(
                        {"error": "Invalid or missing CSRF token. Refresh the page and try again."}
                    ),
                    403,
                )
            return fn(*args, **kwargs)

        return wrapper

    def get_current_user() -> dict[str, Any] | None:
        uid = session.get("user_id")
        if not uid or not isinstance(uid, str):
            return None
        user = db.get_user_by_id(uid)
        if user is None:
            session.pop("user_id", None)
        return user

    def require_auth(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            user = get_current_user()
            if user is None:
                return jsonify({"error": "Sign in required for this action."}), 401
            return fn(user, *args, **kwargs)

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
            'stroke="#94c85b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
            '<rect width="24" height="24" rx="5" fill="#0f2a31" stroke="none"/>'
            '<path d="M7 18V7a2 2 0 0 1 2-2h8v13H9a2 2 0 0 0-2 2z" stroke="#f4f1ea"/>'
            '<path d="m10 11 2 2 4-4" stroke="#94c85b"/></svg>'
        )
        resp = make_response(svg)
        resp.headers["Content-Type"] = "image/svg+xml"
        resp.headers["Cache-Control"] = "public, max-age=86400"
        return resp

    @app.get("/")
    def landing():
        return make_response(render_template("landing.html"))

    @app.get("/app")
    def workspace():
        csrf_token = ensure_csrf_token()
        return make_response(
            render_template(
                "index.html",
                csrf_token=csrf_token,
                max_length=analyzer.MAX_TEXT_LENGTH,
                initial_auth_mode="",
            )
        )

    @app.get("/signup")
    def signup():
        if get_current_user() is not None:
            return redirect(url_for("workspace"))
        csrf_token = ensure_csrf_token()
        return make_response(
            render_template(
                "index.html",
                csrf_token=csrf_token,
                max_length=analyzer.MAX_TEXT_LENGTH,
                initial_auth_mode="register",
            )
        )

    # ------------------------------------------------------------------
    # Public config, samples, and analysis
    # ------------------------------------------------------------------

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
                "google_enabled": google_enabled,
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
            return jsonify({"error": "Paste a client message before analyzing."}), 400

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

    # ------------------------------------------------------------------
    # Authentication (Google OAuth + Email/Password)
    # ------------------------------------------------------------------

    @app.get("/api/me")
    def api_me():
        return jsonify(
            {
                "user": get_current_user(),
                "csrf_token": ensure_csrf_token(),
                "google_enabled": google_enabled,
            }
        )

    @app.get("/auth/google")
    def auth_google():
        if not google_enabled or google_client is None:
            return (
                jsonify(
                    {
                        "error": "Google sign-in is not configured on this server. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or use email/password or Guest Mode."
                    }
                ),
                503,
            )
        redirect_uri = url_for("auth_google_callback", _external=True)
        return google_client.authorize_redirect(redirect_uri)

    @app.get("/auth/google/callback")
    def auth_google_callback():
        if not google_enabled or google_client is None:
            return redirect("/app?auth_error=google_disabled")
        try:
            token = google_client.authorize_access_token()
            userinfo = token.get("userinfo") or google_client.userinfo()
            sub = str(userinfo.get("sub") or "").strip()
            email = str(userinfo.get("email") or "").strip().lower()
            name = str(userinfo.get("name") or email.split("@")[0]).strip()
            if not sub or not email or not userinfo.get("email_verified", True):
                return redirect("/app?auth_error=google_unverified")
            user = db.upsert_google_user(sub, email, name)
            session.clear()
            session["user_id"] = user["id"]
            rotate_csrf_token()
            return redirect("/app?auth=signed_in")
        except Exception:
            return redirect("/app?auth_error=google_failed")

    @app.post("/auth/register")
    @require_csrf
    def auth_register():
        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Invalid request body."}), 400

        email = str(data.get("email") or "").strip().lower()
        name = str(data.get("name") or "").strip()
        password = str(data.get("password") or "")

        if not name or len(name) > 80:
            return jsonify({"error": "Enter your name (1–80 characters)."}), 400
        if not _EMAIL_RE.match(email) or len(email) > 160:
            return jsonify({"error": "Enter a valid email address."}), 400
        if len(password) < _MIN_PASSWORD_LEN:
            return (
                jsonify({"error": f"Password must be at least {_MIN_PASSWORD_LEN} characters."}),
                400,
            )

        pw_hash = generate_password_hash(password)
        try:
            user = db.create_email_user(email, name, pw_hash)
        except sqlite3.IntegrityError:
            return jsonify({"error": "An account with that email already exists. Try signing in."}), 409

        session.clear()
        session["user_id"] = user["id"]
        new_csrf = rotate_csrf_token()
        return jsonify({"user": user, "csrf_token": new_csrf}), 201

    @app.post("/auth/login")
    @require_csrf
    def auth_login():
        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Invalid request body."}), 400

        email = str(data.get("email") or "").strip().lower()
        password = str(data.get("password") or "")
        if not _EMAIL_RE.match(email) or not password:
            return jsonify({"error": "Enter both email and password."}), 400

        row = db.get_user_auth_row_by_email(email)
        if row is None or not row["password_hash"]:
            return jsonify({"error": "Invalid email or password."}), 401
        if not check_password_hash(row["password_hash"], password):
            return jsonify({"error": "Invalid email or password."}), 401

        user = db.get_user_by_id(row["id"])
        session.clear()
        session["user_id"] = row["id"]
        new_csrf = rotate_csrf_token()
        return jsonify({"user": user, "csrf_token": new_csrf})

    @app.post("/auth/logout")
    @require_csrf
    def auth_logout():
        session.clear()
        new_csrf = rotate_csrf_token()
        return jsonify({"ok": True, "csrf_token": new_csrf})

    # ------------------------------------------------------------------
    # User-scoped Drafts & Dictionary
    # ------------------------------------------------------------------

    @app.get("/api/drafts")
    @require_auth
    def api_get_drafts(user: dict[str, Any]):
        return jsonify({"drafts": db.list_drafts_for_user(user["id"])})

    @app.post("/api/drafts")
    @require_csrf
    @require_auth
    def api_create_draft(user: dict[str, Any]):
        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Draft payload must be a JSON object."}), 400

        source_text = data.get("sourceText")
        analysis = data.get("analysis")
        if not isinstance(source_text, str) or not source_text.strip() or not isinstance(analysis, dict):
            return jsonify({"error": "Analyze a message before saving a draft."}), 400

        payload = {
            "sourceText": source_text,
            "analysis": analysis,
            "overrides": data.get("overrides") if isinstance(data.get("overrides"), dict) else {},
            "editedBrief": data.get("editedBrief") if isinstance(data.get("editedBrief"), dict) else {},
            "checklist": data.get("checklist") if isinstance(data.get("checklist"), list) else [],
            "questions": data.get("questions") if isinstance(data.get("questions"), list) else [],
            "questionTone": "formal" if data.get("questionTone") == "formal" else "casual",
            "questionEdits": data.get("questionEdits") if isinstance(data.get("questionEdits"), dict) else {},
        }
        raw_len = len(str(payload).encode("utf-8"))
        if raw_len > _MAX_DRAFT_BYTES:
            return jsonify({"error": "Draft is too large to save."}), 413

        title = str(data.get("title") or source_text.strip().splitlines()[0])[:120]
        stats = analysis.get("verification_stats") if isinstance(analysis.get("verification_stats"), dict) else {}
        score = int(stats.get("readiness_score") or 0)
        readiness_label = str(stats.get("readiness_label") or "")

        try:
            saved = db.create_draft_for_user(user["id"], title, score, readiness_label, payload)
            return jsonify({"draft": saved}), 201
        except ValueError:
            return jsonify({"error": "Draft limit reached (50 saved drafts). Delete one to save another."}), 409

    @app.delete("/api/drafts/<draft_id>")
    @require_csrf
    @require_auth
    def api_delete_draft(user: dict[str, Any], draft_id: str):
        deleted = db.delete_draft_for_user(user["id"], draft_id)
        if not deleted:
            return jsonify({"error": "Draft not found."}), 404
        return jsonify({"ok": True})

    @app.patch("/api/drafts/<draft_id>/rename")
    @require_csrf
    @require_auth
    def api_rename_draft(user: dict[str, Any], draft_id: str):
        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify({"error": "Request body must be a JSON object."}), 400
        raw_title = data.get("title")
        if not isinstance(raw_title, str) or not raw_title.strip():
            return jsonify({"error": "Enter a project name."}), 400
        if len(raw_title.strip()) > 120:
            return jsonify({"error": "Project name must be 120 characters or fewer."}), 400
        updated = db.rename_draft_for_user(user["id"], draft_id, raw_title)
        if updated is None:
            return jsonify({"error": "Draft not found."}), 404
        return jsonify({"draft": updated})

    @app.get("/api/dictionary")
    @require_auth
    def api_get_dictionary(user: dict[str, Any]):
        return jsonify({"words": db.get_dictionary_for_user(user["id"])})

    @app.put("/api/dictionary")
    @require_csrf
    @require_auth
    def api_put_dictionary(user: dict[str, Any]):
        data: Any = request.get_json(silent=True)
        if not isinstance(data, dict) or not isinstance(data.get("words"), list):
            return jsonify({"error": "Request must include a 'words' list."}), 400
        saved = db.set_dictionary_for_user(user["id"], data["words"])
        return jsonify({"words": saved})

    return app


app = create_app()

if __name__ == "__main__":
    debug = not _is_production()
    port = int(os.getenv("PORT", "5000"))
    app.run(host="127.0.0.1", port=port, debug=debug)
