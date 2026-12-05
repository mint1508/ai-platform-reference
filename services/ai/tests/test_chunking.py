import pytest

from ai_service.chunking import chunk_text


def test_packs_short_paragraphs_together():
    text = "alpha one\n\nbeta two\n\n\ngamma three"
    assert chunk_text(text, size=100, overlap=10) == ["alpha one\n\nbeta two\n\ngamma three"]


def test_starts_new_chunk_at_paragraph_boundary_when_full():
    a, b = "a" * 60, "b" * 60
    assert chunk_text(f"{a}\n\n{b}", size=100, overlap=10) == [a, b]


def test_long_paragraph_is_windowed_with_overlap():
    text = "".join(chr(ord("a") + i % 26) for i in range(250))
    chunks = chunk_text(text, size=100, overlap=20)
    assert all(len(c) <= 100 for c in chunks)
    assert chunks[0][-20:] == chunks[1][:20]
    assert chunks[-1].endswith(text[-10:])


def test_empty_text_has_no_chunks():
    assert chunk_text("  \n\n ") == []


def test_rejects_overlap_not_smaller_than_size():
    with pytest.raises(ValueError):
        chunk_text("x", size=10, overlap=10)
