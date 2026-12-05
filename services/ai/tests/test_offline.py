from ai_service.embeddings import HashEmbedder, terms
from ai_service.qa import extractive_answer
from ai_service.store import Hit


def test_terms_drop_stopwords_and_strip_suffixes():
    assert terms("Can I deploy on Fridays? Deploys are approved") == [
        "deploy", "friday", "deploy", "approv"]


def test_hash_embedder_matches_inflected_words():
    e = HashEmbedder(256)
    q, related, unrelated = e.embed(["deploying on friday", "Friday deploys need approval",
                                     "meal allowance"])
    assert float(q @ related) > 0.4
    assert float(q @ unrelated) == 0.0


def test_extractive_answer_picks_matching_sentences_across_wrapped_lines():
    hits = [
        Hit("d1", "On-call", 0, "If the primary has not\nacknowledged after 15 minutes, the pager "
            "escalates to the secondary. Swaps are fine.", 0.5),
        Hit("d2", "Expenses", 0, "Meals are capped at 45 EUR.", 0.2),
    ]
    text, used = extractive_answer("When does a page escalate to the secondary?", hits)

    assert "- If the primary has not acknowledged after 15 minutes, the pager escalates to the " \
           "secondary. [1]" in text
    assert [(n, h.document_id) for n, h in used] == [(1, "d1")]
