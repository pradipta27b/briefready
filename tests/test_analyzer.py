"""Unit tests for BriefReady's source-grounded analyzer and verification guard."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import analyzer


def js_utf16_slice(text: str, start: int, end: int) -> str:
    """Exact equivalent of JavaScript's `text.slice(start, end)` (UTF-16 code units)."""
    encoded = text.encode("utf-16-le")
    return encoded[start * 2 : end * 2].decode("utf-16-le")


def test_bakery_sample_flags_vague_missing_and_not_ready():
    text = analyzer.SAMPLES[0]["text"]
    result = analyzer.analyze_message(text)

    stats = result["verification_stats"]
    assert stats["mode"] == "rule_fallback"
    assert stats["readiness_score"] < 40
    assert stats["readiness_label"] == "Not Ready to Start"

    items = result["items"]
    modern_items = [i for i in items if i["quote"] and i["quote"].lower() == "modern"]
    quickly_items = [i for i in items if i["quote"] and i["quote"].lower() == "quickly"]

    assert modern_items, "Expected 'modern' to be extracted"
    assert all(i["status"] == "Unclear" for i in modern_items)
    assert js_utf16_slice(text, modern_items[0]["start"], modern_items[0]["end"]) == "modern"

    assert quickly_items, "Expected 'quickly' to be extracted"
    assert all(i["status"] == "Unclear" for i in quickly_items)
    assert js_utf16_slice(text, quickly_items[0]["start"], quickly_items[0]["end"]) == "quickly"

    # Required Missing fields
    brief = result["brief_fields"]
    for field in ("budget", "hosting_domain", "content_owner", "definition_of_done"):
        assert brief[field]["status"] == "Missing", f"Expected {field} to be Missing"
        assert brief[field]["value"] == "To be confirmed"

    # Vague question quotes the client's vague term back
    question_texts = " ".join(q["casual"] + " " + q["formal"] for q in result["questions"])
    assert "modern" in question_texts.lower() or "quickly" in question_texts.lower()


def test_ecommerce_and_scoped_app_samples():
    ecom = analyzer.analyze_message(analyzer.SAMPLES[1]["text"])
    assert ecom["brief_fields"]["budget"]["status"] == "Confirmed"
    assert "₹45,000" in ecom["brief_fields"]["budget"]["value"]
    assert ecom["brief_fields"]["content_owner"]["status"] == "Missing"
    assert ecom["brief_fields"]["hosting_domain"]["status"] == "Missing"
    assert 40 <= ecom["verification_stats"]["readiness_score"] <= 74
    assert ecom["verification_stats"]["readiness_label"] == "Needs Clarification"
    # "No admin panel needed right now" must not be listed as a wanted feature
    wanted_features = [
        i for i in ecom["items"]
        if i["category"] in ("Deliverables", "Features") and i["quote"] and "admin" in i["quote"].lower()
    ]
    assert not wanted_features
    # "clean" must be flagged Unclear as visual style, not misclassified as project_goal
    clean_items = [i for i in ecom["items"] if i["quote"] and "clean" in i["quote"].lower()]
    assert clean_items and all(i["status"] == "Unclear" and i["field"] != "project_goal" for i in clean_items)

    scoped = analyzer.analyze_message(analyzer.SAMPLES[2]["text"])
    assert scoped["verification_stats"]["readiness_score"] >= 75
    assert scoped["verification_stats"]["readiness_label"] == "Ready to Scope"
    assert not scoped["questions"]


def test_invented_llm_quote_is_downgraded_and_counted():
    text = "Build a website for my cafe with a contact form."

    def fake_llm(_: str):
        return [
            {
                "category": "Constraints_Budget",
                "field": "budget",
                "label": "Budget $50,000",
                "status": "Confirmed",
                "quote": "budget is $50,000",  # hallucinated!
                "reason": None,
            },
            {
                "category": "Features",
                "field": "key_features",
                "label": "Contact form",
                "status": "Confirmed",
                "quote": "contact form",  # real!
                "reason": None,
            },
        ]

    result = analyzer.analyze_message(text, llm_callable=fake_llm)
    assert result["verification_stats"]["mode"] == "hybrid_llm"
    assert result["verification_stats"]["downgraded_by_guard"] >= 1

    budget_items = [i for i in result["items"] if i["field"] == "budget"]
    assert budget_items
    for item in budget_items:
        assert item["status"] == "Missing"
        assert item["quote"] is None
        assert item["start"] is None
        assert item["end"] is None
        assert item["reason"] == analyzer.UNVERIFIED_REASON
    assert result["brief_fields"]["budget"]["value"] == "To be confirmed"


def test_vague_term_forces_llm_confirmed_item_to_unclear():
    text = "We want a modern website with a contact form."

    def fake_llm(_: str):
        return [
            {
                "category": "Deliverables",
                "field": "deliverables",
                "label": "Modern website",
                "status": "Confirmed",  # LLM wrongly called it Confirmed
                "quote": "modern website",
                "reason": None,
            }
        ]

    result = analyzer.analyze_message(text, llm_callable=fake_llm)
    mod_items = [i for i in result["items"] if i["quote"] == "modern website"]
    assert mod_items
    assert mod_items[0]["status"] == "Unclear"
    assert result["verification_stats"]["downgraded_by_guard"] >= 1


def test_label_grounding_strips_invented_numbers_money_dates_and_names():
    assert analyzer.check_label_grounding("Budget $50,000", "small budget") == "small budget"
    assert analyzer.check_label_grounding("Launch March 15", "launch soon") == "launch soon"
    assert analyzer.check_label_grounding("5 pages", "landing page") == "landing page"
    assert analyzer.check_label_grounding("Built for Acme", "website for shop") == "website for shop"
    # Grounded labels stay intact
    assert analyzer.check_label_grounding("Contact form", "contact form") == "Contact form"
    assert analyzer.check_label_grounding("5 pages", "5 pages") == "5 pages"


def test_utf16_offsets_across_line_breaks_double_spaces_rupee_and_emoji():
    # Contains surrogate-pair emojis (2 UTF-16 code units each), ₹ (BMP), CRLF, and double spaces.
    text = "🚀🎉  Hi team!\r\nBudget is ₹45,000   for a\n\ncontact  form\r\nby March 15, 2027 ✨🔥"

    cases = [
        "Budget is ₹45,000",
        "contact form",
        "March 15, 2027",
        "Hi team!",
    ]
    for q in cases:
        exact, start, end = analyzer.verify_quote(text, q)
        assert exact is not None, f"Failed to match {q!r}"
        assert start is not None and end is not None
        assert js_utf16_slice(text, start, end) == exact
        # Confirm normalization collapses whitespace identically
        assert " ".join(exact.split()).lower() == " ".join(q.split()).lower()

    # Full analyze run: every Confirmed/Unclear item must slice identically in UTF-16
    result = analyzer.analyze_message(text)
    grounded_items = [i for i in result["items"] if i["status"] in ("Confirmed", "Unclear")]
    assert grounded_items
    for item in grounded_items:
        assert item["quote"] is not None
        assert js_utf16_slice(text, item["start"], item["end"]) == item["quote"]


def test_breakfast_does_not_trigger_fast():
    text = "We run a breakfast cafe and need a website with 5 pages and a contact form."
    result = analyzer.analyze_message(text)
    fast_hits = [
        i for i in result["items"]
        if i["quote"] and "fast" in i["quote"].lower()
    ]
    assert not fast_hits


def test_negated_feature_is_not_listed_as_wanted():
    text = (
        "Build a website with a contact form. "
        "No admin panel needed and without a blog. "
        "Also we don't need user login."
    )
    result = analyzer.analyze_message(text)
    wanted = [
        i for i in result["items"]
        if i["category"] in ("Deliverables", "Features") and i["quote"]
    ]
    wanted_quotes = " | ".join(i["quote"].lower() for i in wanted)
    assert "contact form" in wanted_quotes
    assert "admin" not in wanted_quotes
    assert "blog" not in wanted_quotes
    assert "login" not in wanted_quotes


def test_custom_vague_words_flagged():
    text = "Need a website that feels bespoke and snazzy with a contact form."
    result = analyzer.analyze_message(text, custom_vague_words=["bespoke", "snazzy"])
    quotes = {i["quote"].lower() for i in result["items"] if i["status"] == "Unclear" and i["quote"]}
    assert "bespoke" in quotes
    assert "snazzy" in quotes


def test_empty_oversized_and_xss_inputs_are_safe():
    with pytest.raises(ValueError, match="EMPTY_INPUT"):
        analyzer.analyze_message("")
    with pytest.raises(ValueError, match="EMPTY_INPUT"):
        analyzer.analyze_message("   \n\t  ")
    with pytest.raises(ValueError, match="INPUT_TOO_LONG"):
        analyzer.analyze_message("a" * (analyzer.MAX_TEXT_LENGTH + 1))

    xss = "<script>alert(1)</script> Build a website with a contact form."
    result = analyzer.analyze_message(xss)
    assert result["verification_stats"]["mode"] == "rule_fallback"
    # Engine must preserve raw text safely and never execute or corrupt offsets
    for item in result["items"]:
        if item["quote"] is not None:
            assert js_utf16_slice(xss, item["start"], item["end"]) == item["quote"]


def test_works_with_no_env_at_all():
    clean_env = {k: v for k, v in os.environ.items() if not k.startswith(("LLM_", "GOOGLE_"))}
    with patch.dict(os.environ, clean_env, clear=True):
        assert analyzer.get_llm_config() is None
        result = analyzer.analyze_message(analyzer.SAMPLES[0]["text"])
        assert result["verification_stats"]["mode"] == "rule_fallback"
        assert result["summary"]
        assert result["brief_fields"]
        assert result["checklist"]
        assert result["questions"]


def test_score_capped_at_74_if_critical_field_unconfirmed():
    statuses = {f: "Confirmed" for f in analyzer.BRIEF_FIELDS}
    statuses["budget"] = "Missing"  # 9/10 confirmed = 90 raw, must cap at 74
    info = analyzer.score_brief_fields(statuses)
    assert info["raw_score"] == 90
    assert info["readiness_score"] == 74
    assert info["capped"] is True
    assert info["readiness_label"] == "Needs Clarification"


def test_reply_loop_labels_source_and_increases_score():
    original = analyzer.SAMPLES[0]["text"]
    reply = (
        "Target audience: Local bakery shoppers in Pune.\n"
        "Timeline: Launch by March 15, 2027.\n"
        "Budget: ₹45,000 fixed fee.\n"
        "Content owner: Maya will deliver photos and copy by March 1, 2027.\n"
        "Hosting & domain: Deployed on our existing Vercel account with domain crumb.in.\n"
        "Revisions: 2 revision rounds included.\n"
        "Definition of done: All pages live on HTTPS and contact form tested."
    )
    res = analyzer.analyze_message(original, reply_text=reply)
    stats = res["verification_stats"]
    assert "previous_score" in stats
    assert stats["previous_score"] == 30
    assert stats["readiness_score"] >= 80
    assert stats["readiness_label"] == "Ready to Scope"
    assert stats["score_delta"] >= 50
    sources = {i.get("source") for i in res["items"] if i["quote"]}
    assert "original" in sources
    assert "reply" in sources
    # Confirmed reply timeline must supersede original "quickly" Unclear status
    assert res["brief_fields"]["timeline"]["status"] == "Confirmed"
