import re


def chunk_text(text: str, size: int = 900, overlap: int = 150) -> list[str]:
    """Split on paragraph boundaries, packing paragraphs up to `size` chars.

    Paragraphs longer than `size` are cut into windows with `overlap` chars of shared context.
    Overlap is only applied inside long paragraphs; between paragraphs the boundary is natural.
    """
    if overlap >= size:
        raise ValueError("overlap must be smaller than size")
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]

    pieces: list[str] = []
    for p in paragraphs:
        if len(p) <= size:
            pieces.append(p)
            continue
        step = size - overlap
        pieces.extend(p[i : i + size] for i in range(0, len(p) - overlap, step))

    chunks: list[str] = []
    current = ""
    for piece in pieces:
        if current and len(current) + 2 + len(piece) > size:
            chunks.append(current)
            current = piece
        else:
            current = f"{current}\n\n{piece}" if current else piece
    if current:
        chunks.append(current)
    return chunks
