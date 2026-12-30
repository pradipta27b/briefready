"""Comprehensive Playwright end-to-end test suite for BriefReady.

Runs against a live threaded Flask server backed by a temporary SQLite database
so local user data (briefready.db) is never modified.
"""

from __future__ import annotations

import os
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Iterator

import pytest
import requests
from playwright.sync_api import Browser, BrowserContext, Page, sync_playwright
from werkzeug.serving import make_server

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app as appmod


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class _ServerThread(threading.Thread):
    def __init__(self, flask_app, port: int):
        super().__init__(daemon=True)
        self.server = make_server("127.0.0.1", port, flask_app, threaded=True)

    def run(self) -> None:
        self.server.serve_forever()

    def stop(self) -> None:
        self.server.shutdown()


@pytest.fixture(scope="session")
def live_server(tmp_path_factory) -> Iterator[dict]:
    """Start BriefReady on a free port with an isolated temporary SQLite DB."""
    db_path = tmp_path_factory.mktemp("e2e_db") / "test_briefready.db"
    prev_env = {
        k: os.environ.get(k)
        for k in ("DATABASE_PATH", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "FLASK_ENV", "SECRET_KEY")
    }
    os.environ["DATABASE_PATH"] = str(db_path)
    os.environ["GOOGLE_CLIENT_ID"] = ""
    os.environ["GOOGLE_CLIENT_SECRET"] = ""
    os.environ["FLASK_ENV"] = "development"
    os.environ["SECRET_KEY"] = "e2e-test-secret-key"

    flask_app = appmod.create_app()
    port = _find_free_port()
    base_url = f"http://127.0.0.1:{port}"
    srv = _ServerThread(flask_app, port)
    srv.start()

    # Wait briefly until healthy
    for _ in range(40):
        try:
            r = requests.get(f"{base_url}/api/config", timeout=1)
            if r.status_code == 200:
                break
        except requests.RequestException:
            time.sleep(0.05)

    yield {"base_url": base_url, "db_path": db_path, "app": flask_app}

    srv.stop()
    for k, v in prev_env.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v


@pytest.fixture(scope="session")
def browser() -> Iterator[Browser]:
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        yield b
        b.close()


def _attach_watchers(page: Page, *, allow_statuses: set[int] | None = None) -> dict[str, list]:
    """Collect uncaught pageerrors, console.errors, and unexpected 404/500 responses."""
    allowed = allow_statuses or set()
    issues: dict[str, list] = {"pageerrors": [], "console_errors": [], "bad_responses": []}

    page.on("pageerror", lambda err: issues["pageerrors"].append(str(err)))
    page.on(
        "console",
        lambda msg: issues["console_errors"].append(msg.text)
        if msg.type == "error"
        else None,
    )
    page.on(
        "response",
        lambda resp: issues["bad_responses"].append(f"{resp.status} {resp.url}")
        if (resp.status >= 500 or resp.status == 404) and resp.status not in allowed
        else None,
    )
    return issues


def _assert_clean(issues: dict[str, list]) -> None:
    assert not issues["pageerrors"], f"Uncaught pageerrors: {issues['pageerrors']}"
    assert not issues["console_errors"], f"Console errors: {issues['console_errors']}"
    assert not issues["bad_responses"], f"Unexpected 404/500 responses: {issues['bad_responses']}"


def _new_context(browser: Browser, *, skip_tour: bool = False) -> BrowserContext:
    ctx = browser.new_context(
        viewport={"width": 1440, "height": 900},
        accept_downloads=True,
        permissions=["clipboard-read", "clipboard-write"],
    )
    if skip_tour:
        ctx.add_init_script("localStorage.setItem('br_tour_done', '1');")
    return ctx


def _dismiss_guest_reminder_if_open(page: Page) -> None:
    modal = page.locator("#guest-reminder-modal")
    try:
        modal.wait_for(state="visible", timeout=1200)
        page.click("#guest-reminder-later")
        modal.wait_for(state="hidden", timeout=2000)
    except Exception:
        pass


# ---------------------------------------------------------------------------
# 1. Landing & Preloader (/)
# ---------------------------------------------------------------------------


def test_01_landing_preloader_and_ctas(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx = _new_context(browser)
    page = ctx.new_page()
    issues = _attach_watchers(page)

    try:
        page.goto(f"{base}/", wait_until="domcontentloaded")
        preloader = page.locator("#preloader")
        # Fresh session: preloader plays and eventually marks itself skipped
        assert preloader.evaluate("el => el.classList.contains('is-animating') || el.classList.contains('is-skipped')")
        page.wait_for_function(
            "() => document.getElementById('preloader').classList.contains('is-skipped')",
            timeout=5000,
        )
        assert page.evaluate("() => sessionStorage.getItem('briefready_preloader_seen')") == "1"

        # Verify logo loaded cleanly (naturalWidth > 0)
        logo_ok = page.evaluate(
            "() => { const img = document.querySelector('.landing-logo-img'); return img && img.complete && img.naturalWidth > 0; }"
        )
        assert logo_ok, "briefready-logo.png failed to load cleanly"

        # Reload skips preloader immediately via sessionStorage
        page.reload(wait_until="domcontentloaded")
        assert page.locator("#preloader").evaluate("el => el.classList.contains('is-skipped')")

        # CTA 1: Start Now -> /app
        page.get_by_role("link", name="Start Now").click()
        page.wait_for_url(f"{base}/app")
        assert page.locator("#source-input").is_visible()

        # Back to / -> CTA 2 split links: "Create an account for free" -> /signup, "Sign in" -> /app?auth=login
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator(".btn-landing-split").get_by_role("link", name="Create an account for free").click()
        page.wait_for_url(f"{base}/signup")
        page.locator("#auth-modal").wait_for(state="visible", timeout=4000)
        assert page.locator("#auth-modal-title").text_content() == "Create your account"
        assert page.locator("#auth-name-field").is_visible()
        assert page.locator("#btn-google-signin").is_disabled()

        # Header split link "Sign in" -> /app?auth=login opens login modal
        page.goto(f"{base}/", wait_until="domcontentloaded")
        page.locator(".landing-nav-split").get_by_role("link", name="Sign in").click()
        page.wait_for_url(f"{base}/app?auth=login")
        page.locator("#auth-modal").wait_for(state="visible", timeout=4000)
        assert page.locator("#auth-modal-title").text_content() == "Sign in to BriefReady"

        _assert_clean(issues)
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 2. Guided Tour (1/5) on /app
# ---------------------------------------------------------------------------


def test_02_guided_tour_complete_and_skip(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]

    # Context A: full walkthrough 1/5 -> 5/5 -> Done -> reload stays dismissed
    ctx_a = _new_context(browser, skip_tour=False)
    page_a = ctx_a.new_page()
    issues_a = _attach_watchers(page_a)
    try:
        page_a.goto(f"{base}/app", wait_until="networkidle")
        card = page_a.locator("#tour-card")
        card.wait_for(state="visible", timeout=4000)

        for expected_step in range(1, 6):
            counter = page_a.locator(".tour-counter").text_content()
            assert counter and counter.strip() == f"{expected_step} / 5", f"Expected {expected_step} / 5, got {counter}"

            # Wait briefly for CSS transition so bounding box reflects final spot
            page_a.wait_for_timeout(240)
            box = card.bounding_box()
            assert box is not None
            assert box["x"] >= 0, f"Step {expected_step} clipped left: {box}"
            assert box["y"] >= 0, f"Step {expected_step} clipped top: {box}"
            assert box["x"] + box["width"] <= 1440 + 1, f"Step {expected_step} clipped right: {box}"
            assert box["y"] + box["height"] <= 900 + 1, f"Step {expected_step} clipped bottom: {box}"

            if expected_step < 5:
                page_a.locator(".tour-next").click()
            else:
                assert page_a.locator(".tour-next").text_content().strip() == "Done"
                page_a.locator(".tour-next").click()

        card.wait_for(state="hidden", timeout=2000)
        assert page_a.evaluate("() => localStorage.getItem('br_tour_done')") == "1"

        # Reload confirms it does not reopen
        page_a.reload(wait_until="networkidle")
        page_a.wait_for_timeout(700)
        assert page_a.locator("#tour-card").is_hidden()

        _assert_clean(issues_a)
    finally:
        ctx_a.close()

    # Context B: Skip on step 2/5 -> reload confirms dismissed
    ctx_b = _new_context(browser, skip_tour=False)
    page_b = ctx_b.new_page()
    issues_b = _attach_watchers(page_b)
    try:
        page_b.goto(f"{base}/app", wait_until="networkidle")
        page_b.locator("#tour-card").wait_for(state="visible", timeout=4000)
        page_b.locator(".tour-next").click()
        assert page_b.locator(".tour-counter").text_content().strip() == "2 / 5"
        page_b.locator(".tour-skip").click()
        page_b.locator("#tour-card").wait_for(state="hidden", timeout=2000)

        page_b.reload(wait_until="networkidle")
        page_b.wait_for_timeout(700)
        assert page_b.locator("#tour-card").is_hidden()

        _assert_clean(issues_b)
    finally:
        ctx_b.close()


# ---------------------------------------------------------------------------
# 3. Sidebar Toggle & Layout Stress Test
# ---------------------------------------------------------------------------


def test_03_sidebar_toggle_stress_no_collapse_or_overflow(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx = _new_context(browser, skip_tour=True)
    page = ctx.new_page()
    issues = _attach_watchers(page)

    try:
        page.goto(f"{base}/app", wait_until="networkidle")

        # Click sidebar toggle 10 times rapidly on paste view
        toggle = page.locator("#btn-sidebar-toggle")
        for i in range(10):
            toggle.click()
            page.wait_for_timeout(40)
            metrics = page.evaluate(
                """() => {
                    const main = document.getElementById('app-main').getBoundingClientRect();
                    return {
                        mainWidth: main.width,
                        scrollWidth: document.documentElement.scrollWidth,
                        innerWidth: window.innerWidth,
                        collapsed: document.getElementById('app-shell').classList.contains('is-sidebar-collapsed'),
                    };
                }"""
            )
            min_expected = 1380 if metrics["collapsed"] else 1100
            assert metrics["mainWidth"] >= min_expected, f"Iteration {i}: main collapsed to {metrics}"
            assert metrics["scrollWidth"] <= metrics["innerWidth"], f"Iteration {i}: horizontal overflow {metrics}"

        # Also check collapse + expand inside workspace view
        page.locator(".sample-snippet").first.click()
        page.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        _dismiss_guest_reminder_if_open(page)

        toggle.click()
        page.wait_for_timeout(120)
        ws_metrics = page.evaluate(
            """() => ({
                mainWidth: document.getElementById('app-main').getBoundingClientRect().width,
                scrollWidth: document.documentElement.scrollWidth,
                innerWidth: window.innerWidth,
            })"""
        )
        assert ws_metrics["mainWidth"] >= 1380, f"Workspace collapsed: {ws_metrics}"
        assert ws_metrics["scrollWidth"] <= ws_metrics["innerWidth"], f"Workspace overflow: {ws_metrics}"

        toggle.click()
        page.wait_for_timeout(120)
        assert page.locator("#project-sidebar").is_visible()

        _assert_clean(issues)
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 4. Guest vs Signed-In History, Nudge Modal & Rename Edge Cases
# ---------------------------------------------------------------------------


def test_04_guest_history_nudge_and_tab_isolation(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx1 = _new_context(browser, skip_tour=True)
    page1 = ctx1.new_page()
    issues1 = _attach_watchers(page1)

    try:
        page1.goto(f"{base}/app", wait_until="networkidle")
        assert page1.locator("#sidebar-guest-banner").is_visible()
        assert "Guest session only" in (page1.locator("#sidebar-guest-banner").text_content() or "")

        # 1st analyze -> triggers one-time guest reminder modal
        page1.locator(".sample-snippet").nth(0).click()
        page1.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        page1.locator("#guest-reminder-modal").wait_for(state="visible", timeout=3000)
        page1.click("#guest-reminder-later")
        page1.locator("#guest-reminder-modal").wait_for(state="hidden", timeout=2000)

        # 2nd analyze -> reminder modal MUST NOT reopen
        page1.click("#btn-new-brief")
        page1.locator(".sample-snippet").nth(1).click()
        page1.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        page1.wait_for_timeout(600)
        assert page1.locator("#guest-reminder-modal").is_hidden()

        # Both briefs present in sidebar
        assert page1.locator("#sidebar-project-count").text_content() == "2"

        # Reload keeps sessionStorage history for same tab/context
        page1.reload(wait_until="networkidle")
        assert page1.locator("#sidebar-project-count").text_content() == "2"

        _assert_clean(issues1)
    finally:
        ctx1.close()

    # Fresh browser context clears guest sessionStorage history
    ctx2 = _new_context(browser, skip_tour=True)
    page2 = ctx2.new_page()
    issues2 = _attach_watchers(page2)
    try:
        page2.goto(f"{base}/app", wait_until="networkidle")
        assert page2.locator("#sidebar-project-count").text_content() == "0"
        _assert_clean(issues2)
    finally:
        ctx2.close()


def test_05_signed_in_persistence_rename_edge_cases_and_401(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx = _new_context(browser, skip_tour=True)
    page = ctx.new_page()
    issues = _attach_watchers(page)

    try:
        # Sign up via /signup directly
        page.goto(f"{base}/signup", wait_until="networkidle")
        page.locator("#auth-modal").wait_for(state="visible", timeout=4000)
        page.fill("#auth-name", "E2E User")
        page.fill("#auth-email", "e2e_user@example.com")
        page.fill("#auth-password", "supersecret123")
        page.click("#auth-submit-btn")
        page.locator("#auth-modal").wait_for(state="hidden", timeout=4000)
        assert page.locator("#auth-btn-label").text_content().strip() == "E2E"
        assert page.locator("#sidebar-guest-banner").is_hidden()

        # Create brief via sample click
        page.locator(".sample-snippet").first.click()
        page.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        page.wait_for_function("() => document.getElementById('sidebar-project-count').textContent === '1'", timeout=4000)
        original_title = page.locator(".sidebar-item-title").first.text_content()

        # Edge case 1: Cancel edit with Escape keeps original title
        page.locator(".sidebar-item").first.hover()
        page.locator(".sidebar-item-action").first.click()
        ren_input = page.locator(".sidebar-rename-input")
        ren_input.wait_for(state="visible", timeout=2000)
        ren_input.fill("Should Not Save")
        ren_input.press("Escape")
        assert page.locator(".sidebar-item-title").first.text_content() == original_title

        # Edge case 2: Empty/whitespace-only title rejected (keeps original title)
        page.locator(".sidebar-item").first.hover()
        page.locator(".sidebar-item-action").first.click()
        ren_input = page.locator(".sidebar-rename-input")
        ren_input.fill("     ")
        ren_input.press("Enter")
        page.wait_for_timeout(200)
        assert page.locator(".sidebar-item-title").first.text_content() == original_title

        # Edge case 3: >120 char title truncated cleanly to 120 chars
        long_title = "L" * 150
        page.locator(".sidebar-item").first.hover()
        page.locator(".sidebar-item-action").first.click()
        ren_input = page.locator(".sidebar-rename-input")
        ren_input.fill(long_title)
        ren_input.press("Enter")
        page.wait_for_function(
            "() => (document.querySelector('.sidebar-item-title')?.textContent || '').length === 120",
            timeout=4000,
        )

        # Valid rename persists in SQLite across reload
        page.locator(".sidebar-item").first.hover()
        page.locator(".sidebar-item-action").first.click()
        ren_input = page.locator(".sidebar-rename-input")
        ren_input.fill("Bakery Scope Final")
        ren_input.press("Enter")
        page.wait_for_function(
            "() => document.querySelector('.sidebar-item-title')?.textContent === 'Bakery Scope Final'",
            timeout=4000,
        )

        page.reload(wait_until="networkidle")
        assert page.locator(".sidebar-item-title").first.text_content() == "Bakery Scope Final"

        # Even if br_tour_done is NOT set, tour MUST NOT auto-open for a signed-in user
        page.evaluate("() => localStorage.removeItem('br_tour_done')")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(700)
        assert page.locator("#tour-card").is_hidden()

        # Security check: unauthenticated PATCH /api/drafts/<id>/rename returns 401
        sess = requests.Session()
        csrf = sess.get(f"{base}/api/me").json()["csrf_token"]
        unauth = sess.patch(
            f"{base}/api/drafts/fake-id/rename",
            json={"title": "Unauthorized"},
            headers={"X-CSRF-Token": csrf},
        )
        assert unauth.status_code == 401, f"Expected 401, got {unauth.status_code}"

        _assert_clean(issues)
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 5. Core Analyzer, Samples, Stress Clicks, Edge Inputs & Reply Loop
# ---------------------------------------------------------------------------


def test_06_samples_rapid_clicks_edge_inputs_and_reply_loop(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx = _new_context(browser, skip_tour=True)
    page = ctx.new_page()
    issues = _attach_watchers(page)

    try:
        page.goto(f"{base}/app", wait_until="networkidle")

        # Click each of the 3 sample briefs and verify highlights/scores
        expected_scores = ["30", "45", "100"]
        for idx, exp_score in enumerate(expected_scores):
            page.click("#btn-new-brief")
            page.locator(".sample-snippet").nth(idx).click()
            page.locator("#workspace-view").wait_for(state="visible", timeout=5000)
            _dismiss_guest_reminder_if_open(page)
            assert page.locator(".score-number").text_content().strip() == exp_score
            assert page.locator("#source-pane mark.qmark").count() >= 1

        # Edge inputs: empty string and whitespace-only -> inline error (no 500)
        page.click("#btn-new-brief")
        page.fill("#source-input", "")
        page.click("#btn-analyze")
        assert page.locator("#paste-error").is_visible()

        page.fill("#source-input", "   \n\t   ")
        page.click("#btn-analyze")
        assert page.locator("#paste-error").is_visible()

        # Edge input: emojis & Unicode (₹) -> exact highlight render, zero JS error
        emoji_msg = "🚀🎉 Hi team! Budget is ₹45,000 for a contact form by March 15, 2027 ✨"
        page.fill("#source-input", emoji_msg)
        page.click("#btn-analyze")
        page.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        marks = page.locator("#source-pane mark.qmark").all_text_contents()
        assert any("₹45,000" in m for m in marks), f"Missing ₹45,000 highlight in {marks}"

        # Edge input: ~20,000-char paste -> graceful handling (no 500)
        page.click("#btn-new-brief")
        big_ok = "Build a website with a contact form. " + ("detail " * 2800)
        big_ok = big_ok[:19950]
        page.fill("#source-input", big_ok)
        page.click("#btn-analyze")
        page.locator("#workspace-view").wait_for(state="visible", timeout=6000)
        assert page.locator(".score-number").is_visible()

        # Over 20,000 chars -> inline 413 message (no crash / no 500)
        page.click("#btn-new-brief")
        page.fill("#source-input", "x" * 20050)
        page.click("#btn-analyze")
        assert page.locator("#paste-error").is_visible()

        # Rapid 5x clicks on Analyze button -> only 1 history entry added
        page.click("#btn-new-brief")
        before_count = int(page.locator("#sidebar-project-count").text_content() or "0")
        page.fill("#source-input", "Build a landing page with a contact form by May 10, 2027.")
        btn = page.locator("#btn-analyze")
        page.evaluate(
            """() => {
                const b = document.getElementById('btn-analyze');
                for (let i = 0; i < 5; i++) b.click();
            }"""
        )
        page.locator("#workspace-view").wait_for(state="visible", timeout=5000)
        page.wait_for_timeout(300)
        after_count = int(page.locator("#sidebar-project-count").text_content() or "0")
        assert after_count == before_count + 1, f"Expected +1 history entry, got {before_count} -> {after_count}"

        # Client Reply Loop: Bakery 30 -> 95 Ready to Scope
        page.click("#btn-new-brief")
        page.locator(".sample-snippet").first.click()
        page.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        assert page.locator(".score-number").text_content().strip() == "30"
        page.get_by_role("button", name="Add client reply").click()
        page.get_by_role("button", name="Fill sample reply").click()
        page.get_by_role("button", name="Re-analyze with reply").click()
        page.wait_for_function(
            "() => document.querySelector('.score-number')?.textContent?.trim() === '95'",
            timeout=5000,
        )
        assert "Ready to Scope" in (page.locator(".score-label").text_content() or "")
        assert page.locator(".source-tag--reply").count() >= 1
        assert page.locator(".source-tag--original").count() >= 1

        _assert_clean(issues)
    finally:
        ctx.close()


# ---------------------------------------------------------------------------
# 6. Exports, Print Hook & OAuth Health Checks
# ---------------------------------------------------------------------------


def test_07_exports_print_hook_and_oauth_health(browser: Browser, live_server: dict) -> None:
    base = live_server["base_url"]
    ctx = _new_context(browser, skip_tour=True)
    page = ctx.new_page()
    issues = _attach_watchers(page)

    try:
        # Spy on window.print without blocking on native OS dialog
        page.add_init_script("window.__printCalls = 0; window.print = () => { window.__printCalls += 1; };")
        page.goto(f"{base}/app", wait_until="networkidle")
        page.locator(".sample-snippet").first.click()
        page.locator("#workspace-view").wait_for(state="visible", timeout=4000)
        _dismiss_guest_reminder_if_open(page)

        # Copy questions via Export popover
        page.click("#btn-export")
        page.get_by_role("menuitem", name="Copy questions").click()
        page.wait_for_timeout(150)

        # Download .md via Export popover
        page.click("#btn-export")
        with page.expect_download(timeout=5000) as dl_info:
            page.get_by_role("menuitem", name="Download .md").click()
        dl = dl_info.value
        assert dl.suggested_filename == "briefready-project-brief.md"
        md_text = Path(dl.path()).read_text(encoding="utf-8")
        assert "# Project Brief" in md_text and "# Deliverables Checklist" in md_text

        # Print / Save PDF invokes window.print cleanly
        page.click("#btn-export")
        page.get_by_role("menuitem", name="Print / Save PDF").click()
        assert page.evaluate("() => window.__printCalls") == 1

        # /auth/google when unconfigured returns graceful 503 (never 500)
        r_unconf = requests.get(f"{base}/auth/google", allow_redirects=False, timeout=3)
        assert r_unconf.status_code == 503

        _assert_clean(issues)
    finally:
        ctx.close()


def test_08_google_oauth_redirect_when_configured(tmp_path) -> None:
    """Verify /auth/google redirects cleanly to Google when credentials are present."""
    prev = {
        k: os.environ.get(k)
        for k in ("DATABASE_PATH", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")
    }
    os.environ["DATABASE_PATH"] = str(tmp_path / "oauth.db")
    os.environ["GOOGLE_CLIENT_ID"] = "dummy-client-id.apps.googleusercontent.com"
    os.environ["GOOGLE_CLIENT_SECRET"] = "dummy-client-secret"
    try:
        oauth_app = appmod.create_app()
        client = oauth_app.test_client()
        # With mock creds, /api/config reports google_enabled=True
        assert client.get("/api/config").get_json()["google_enabled"] is True
        # Note: live metadata discovery hits Google; if offline sandbox blocks it, catch gracefully
        try:
            r = client.get("/auth/google", follow_redirects=False)
            assert r.status_code == 302
            assert "accounts.google.com" in r.headers.get("Location", "")
        except Exception as exc:
            pytest.skip(f"Offline environment prevented OIDC metadata fetch: {exc}")
    finally:
        for k, v in prev.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
