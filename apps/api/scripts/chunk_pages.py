"""Create overlapping page-scoped passages using the embedding model's tokenizer."""
import json
import sys
from pathlib import Path

from huggingface_hub import hf_hub_download
from tokenizers import Tokenizer


def chunk_page(text, tokenizer, size=440, overlap=50):
    encoded = tokenizer.encode(text, add_special_tokens=False)
    chunks = []
    start = 0
    while start < len(encoded.ids):
        end = min(start + size, len(encoded.ids))
        first = encoded.offsets[start][0]
        last = encoded.offsets[end - 1][1]
        chunk = text[first:last].strip()
        if chunk:
            # Keep original text, including table cells, rather than decoding normalized tokens.
            if len(tokenizer.encode(chunk, add_special_tokens=False).ids) > 500:
                raise ValueError("A passage exceeds the embedding input limit")
            chunks.append(chunk)
        if end == len(encoded.ids):
            break
        start = end - overlap
    return chunks


if __name__ == "__main__":
    source, destination = map(Path, sys.argv[1:3])
    tokenizer_path = hf_hub_download("intfloat/multilingual-e5-large", "tokenizer.json")
    tokenizer = Tokenizer.from_file(tokenizer_path)
    # Disable the tokenizer file's default truncation: long pages must be fully represented.
    tokenizer.no_truncation()
    tokenizer.no_padding()
    pages = json.loads(source.read_text(encoding="utf-8"))
    result = [{"pageNumber": page["pageNumber"], "chunks": chunk_page(page["text"], tokenizer)} for page in pages]
    temporary = destination.with_suffix(".tmp")
    temporary.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    temporary.replace(destination)
