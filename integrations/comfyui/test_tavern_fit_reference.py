"""Unit tests for the shared TavernFitReference ComfyUI node."""

import unittest

import torch

from tavern_fit_reference import TavernFitReference


class TavernFitReferenceTests(unittest.TestCase):
    def setUp(self):
        self.node = TavernFitReference()

    def test_preserves_batch_and_target_dimensions(self):
        image = torch.zeros((1, 32, 48, 3), dtype=torch.float32)
        (result,) = self.node.fit(image, 768, 1024)
        self.assertEqual(tuple(result.shape), (1, 1024, 768, 3))
        self.assertTrue(torch.isfinite(result).all())

    def test_rejects_oversized_canvas(self):
        image = torch.zeros((1, 32, 48, 3), dtype=torch.float32)
        with self.assertRaises(ValueError):
            self.node.fit(image, 4097, 4096)


if __name__ == "__main__":
    unittest.main()
