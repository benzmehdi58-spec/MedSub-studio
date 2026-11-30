from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from typing import Any

import numpy as np

SHARED_TESTS_DIR = Path(__file__).resolve().parent
SHARED_DIR = SHARED_TESTS_DIR.parent
PROJECT_ROOT = SHARED_DIR.parent
BACKEND_DIR = PROJECT_ROOT / "backend"
VECTORS_PATH = SHARED_DIR / "test_vectors" / "layout_golden_vectors.json"

if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.services.normalized_layout import (  # noqa: E402
    apply_affine_matrix_to_point,
    compute_background_layout,
    compute_overlay_layout,
    compute_speaker_foreground_layout,
    compute_subtitle_y,
    transform_point,
    warp_rgba_with_matrix,
)


class GoldenLayoutParityTests(unittest.TestCase):
    """Validate 100% of shared/test_vectors/layout_golden_vectors.json against Python normalized_layout."""

    @classmethod
    def setUpClass(cls) -> None:
        raw = json.loads(VECTORS_PATH.read_text(encoding="utf-8"))
        cls.spec_version: str = raw["spec_version"]
        cls.tolerance: float = float(raw["tolerance"])
        cls.vectors: list[dict[str, Any]] = list(raw["vectors"])

    def _assert_matches(self, actual: Any, expected: Any, path: str) -> None:
        if isinstance(expected, dict):
            self.assertIsInstance(actual, dict, f"{path}: expected dict, got {type(actual)}")
            for key, exp_val in expected.items():
                self.assertIn(key, actual, f"{path}.{key} missing from result")
                self._assert_matches(actual[key], exp_val, f"{path}.{key}")
            return
        if isinstance(expected, list):
            self.assertIsInstance(actual, (list, tuple), f"{path}: expected list, got {type(actual)}")
            self.assertEqual(len(actual), len(expected), f"{path}: length mismatch")
            for idx, (act_item, exp_item) in enumerate(zip(actual, expected)):
                self._assert_matches(act_item, exp_item, f"{path}[{idx}]")
            return
        if isinstance(expected, bool):
            self.assertIs(bool(actual), expected, f"{path}: expected bool {expected}, got {actual}")
            return
        if isinstance(expected, (int, float)):
            self.assertAlmostEqual(
                float(actual),
                float(expected),
                delta=self.tolerance,
                msg=f"{path}: actual={actual} != expected={expected} (tol={self.tolerance})",
            )
            return
        self.assertEqual(actual, expected, f"{path}: mismatch")

    def test_vector_inventory_complete(self) -> None:
        self.assertEqual(self.spec_version, "1.0.0")
        self.assertLessEqual(self.tolerance, 1e-6)
        self.assertEqual(len(self.vectors), 14)

    def test_all_background_vectors(self) -> None:
        bg_vectors = [v for v in self.vectors if v["category"] == "background"]
        self.assertGreaterEqual(len(bg_vectors), 5)
        for vec in bg_vectors:
            with self.subTest(vector_id=vec["id"]):
                inp = vec["input"]
                result = compute_background_layout(**inp)
                self._assert_matches(result, vec["expected"], vec["id"])

    def test_rotated_and_cropped_background_vectors(self) -> None:
        rot_vectors = [v for v in self.vectors if v["category"] == "background_rotated"]
        self.assertEqual(len(rot_vectors), 2)
        for vec in rot_vectors:
            with self.subTest(vector_id=vec["id"]):
                inp = dict(vec["input"])
                lx, ly = inp.pop("local_test_point")
                result = compute_background_layout(**inp)
                exp = dict(vec["expected"])
                exp_pt = exp.pop("transformed_test_point")
                self._assert_matches(result, exp, vec["id"])

                warped_pt = apply_affine_matrix_to_point(result["affine_matrix"], float(lx), float(ly))
                self._assert_matches(warped_pt, exp_pt, f"{vec['id']}.transformed_test_point")

                # Rotating the unrotated top-left (pos_x, pos_y) around (cx, cy) must yield the same canvas coordinate
                rotated_tl = transform_point(
                    float(result["pos_x"]) + float(lx),
                    float(result["pos_y"]) + float(ly),
                    float(result["cx"]),
                    float(result["cy"]),
                    float(inp["rotation_deg"]),
                )
                self._assert_matches(rotated_tl, exp_pt, f"{vec['id']}.transform_point")

    def test_speaker_foreground_vectors(self) -> None:
        fg_vectors = [v for v in self.vectors if v["category"] == "speaker_foreground"]
        self.assertEqual(len(fg_vectors), 2)
        for vec in fg_vectors:
            with self.subTest(vector_id=vec["id"]):
                result = compute_speaker_foreground_layout(**vec["input"])
                self._assert_matches(result, vec["expected"], vec["id"])

    def test_overlay_vectors(self) -> None:
        ov_vectors = [v for v in self.vectors if v["category"] == "overlay"]
        self.assertEqual(len(ov_vectors), 2)
        for vec in ov_vectors:
            with self.subTest(vector_id=vec["id"]):
                result = compute_overlay_layout(**vec["input"])
                self._assert_matches(result, vec["expected"], vec["id"])

    def test_subtitle_safe_margin_vectors(self) -> None:
        sub_vectors = [v for v in self.vectors if v["category"] == "subtitle"]
        self.assertEqual(len(sub_vectors), 2)
        for vec in sub_vectors:
            with self.subTest(vector_id=vec["id"]):
                result = compute_subtitle_y(**vec["input"])
                self._assert_matches(result, vec["expected"], vec["id"])

    def test_alpha_preservation_speaker_warp_vector(self) -> None:
        alpha_vectors = [v for v in self.vectors if v["category"] == "alpha_preservation"]
        self.assertEqual(len(alpha_vectors), 1)
        vec = alpha_vectors[0]
        inp = vec["input"]
        exp = dict(vec["expected"])
        expected_border = exp.pop("border_value_rgba")
        expected_corner_alpha = int(exp.pop("expected_corner_alpha"))
        expected_core_alpha = int(exp.pop("expected_core_alpha"))

        result = compute_speaker_foreground_layout(**inp)
        self._assert_matches(result, exp, vec["id"])

        base_w = int(result["base_w"])
        base_h = int(result["base_h"])
        seq_w = int(inp["seq_w"])
        seq_h = int(inp["seq_h"])

        rgba_source = np.full((base_h, base_w, 4), 255, dtype=np.uint8)
        warped = warp_rgba_with_matrix(rgba_source, result["affine_matrix"], seq_w, seq_h)

        self.assertEqual(warped.shape, (seq_h, seq_w, 4))
        self.assertEqual(warped[0, 0].tolist(), expected_border)
        self.assertEqual(int(warped[0, 0, 3]), expected_corner_alpha)

        core_x = int(round(result["anchor_x"]))
        core_y = int(round(result["anchor_y"] - result["fitted_h"] * 0.45))
        self.assertEqual(int(warped[core_y, core_x, 3]), expected_core_alpha)


if __name__ == "__main__":
    unittest.main()
