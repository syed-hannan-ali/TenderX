import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("chunks", Path(__file__).parents[1] / "scripts/chunk_pages.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class CharacterTokenizer:
    def encode(self, text, add_special_tokens=False):
        return type("Encoding", (), {"ids": list(range(len(text))), "offsets": [(i, i + 1) for i in range(len(text))]})()


class ChunkTests(unittest.TestCase):
    def test_long_page_has_overlap_and_retains_its_end(self):
        text = "".join(chr(0x400 + i) for i in range(1000))
        chunks = module.chunk_page(text, CharacterTokenizer())
        self.assertEqual(chunks[0][-50:], chunks[1][:50])
        self.assertTrue(chunks[-1].endswith(text[-1]))
        self.assertTrue(all(len(chunk) <= 440 for chunk in chunks))

    def test_empty_and_short_pages(self):
        self.assertEqual(module.chunk_page("", CharacterTokenizer()), [])
        self.assertEqual(module.chunk_page("Short page", CharacterTokenizer()), ["Short page"])


if __name__ == "__main__":
    unittest.main()
