#!/usr/bin/env python3
"""
Pruebas unitarias para la codificación compacta uint16le_b64_v1 y poda pre-1993.
Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh).
"""

import json
import math
import tempfile
import unittest
from pathlib import Path

from pipeline.grid_export import (
    COMPACT_ENCODING,
    LEGACY_ENCODING,
    build_grid_document,
    decode_slp,
    encode_slp,
    export_grid_documents,
    load_grid_manifest,
    normalize_grid_document,
    prune_grids_before,
    validate_grid_document,
)


class TestGridEncoding(unittest.TestCase):
    def test_round_trip_with_nulls_and_nans(self):
        slp = [
            [None, 900.0, 1013.25, 1024.87],
            [float("nan"), 1000.05, 1031.99, 1055.34],
        ]
        b64 = encode_slp(slp)
        decoded = decode_slp(b64, n_rows=2, n_cols=4)

        self.assertIsNone(decoded[0][0])
        self.assertIsNone(decoded[1][0])
        self.assertAlmostEqual(decoded[0][1], 900.00, places=2)
        self.assertAlmostEqual(decoded[0][2], 1013.25, places=2)
        self.assertAlmostEqual(decoded[0][3], 1024.87, places=2)
        self.assertAlmostEqual(decoded[1][1], 1000.05, places=2)
        self.assertAlmostEqual(decoded[1][2], 1031.99, places=2)
        self.assertAlmostEqual(decoded[1][3], 1055.34, places=2)

    def test_rejects_out_of_range_and_boolean_values(self):
        with self.assertRaises(ValueError):
            encode_slp([[899.9, 1015.0], [1016.0, 1017.0]])
        with self.assertRaises(ValueError):
            encode_slp([[1055.35, 1015.0], [1016.0, 1017.0]])
        with self.assertRaises(ValueError):
            encode_slp([[True, 1015.0], [1016.0, 1017.0]])

    def test_decode_rejects_invalid_base64_and_wrong_length(self):
        with self.assertRaises(ValueError):
            decode_slp("!!!no-es-base64!!!", n_rows=2, n_cols=2)
        valid_2x2 = encode_slp([[1010.0, 1012.0], [1014.0, 1016.0]])
        with self.assertRaises(ValueError):
            decode_slp(valid_2x2, n_rows=3, n_cols=3)

    def test_compact_domain_v54_size_under_10500_bytes(self):
        lats = [round(-10.0 - i * 1.0, 2) for i in range(47)]
        lons = [round(-130.0 + j * 1.0, 2) for j in range(61)]
        slp = []
        for i in range(47):
            row = []
            for j in range(61):
                if j >= 58:
                    row.append(None)
                else:
                    row.append(round(1015.0 + 8.0 * math.sin(i / 10.0) * math.cos(j / 12.0), 2))
            slp.append(row)

        doc = build_grid_document(
            model_id="era5_reanalysis",
            date="1993-01-16",
            lats=lats,
            lons=lons,
            slp=slp,
            compact=True,
        )
        self.assertTrue(validate_grid_document(doc))
        self.assertEqual(doc["slp_encoding"], COMPACT_ENCODING)
        self.assertEqual(doc["anomaly_reference"], "domain_spatial_mean_client")
        self.assertNotIn("slp", doc)
        self.assertNotIn("anomaly", doc)

        raw_json = json.dumps(doc, separators=(",", ":")).encode("utf-8")
        self.assertLess(len(raw_json), 10500)

    def test_export_upgrades_legacy_matrix_and_preserves_high_res_compact(self):
        lats_1deg = [-10.0, -11.0]
        lons_1deg = [-130.0, -129.0]
        slp_1deg = [[1020.0, 1021.0], [1019.0, 1018.0]]

        with tempfile.TemporaryDirectory() as tmpdir:
            legacy_doc = build_grid_document(
                "era5_reanalysis", "1993-05-01", lats_1deg, lons_1deg, slp_1deg, compact=False
            )
            w1, s1 = export_grid_documents([legacy_doc], grids_dir=tmpdir, force=False)
            self.assertEqual(len(w1), 1)
            self.assertEqual(len(s1), 0)
            manifest = load_grid_manifest(tmpdir)
            self.assertEqual(
                manifest["grids"]["era5_reanalysis"]["1993-05-01"]["encoding"],
                LEGACY_ENCODING,
            )

            # Misma resolución 1°, pero ahora compacto: debe actualizar sin --force
            compact_doc = build_grid_document(
                "era5_reanalysis", "1993-05-01", lats_1deg, lons_1deg, slp_1deg, compact=True
            )
            w2, s2 = export_grid_documents([compact_doc], grids_dir=tmpdir, force=False)
            self.assertEqual(len(w2), 1)
            self.assertEqual(len(s2), 0)
            manifest = load_grid_manifest(tmpdir)
            self.assertEqual(
                manifest["grids"]["era5_reanalysis"]["1993-05-01"]["encoding"],
                COMPACT_ENCODING,
            )

            # Rejilla compacta 0.5° (más filas) no debe ser degradada por una 1° sin --force
            lats_05deg = [-10.0, -10.5, -11.0, -11.5]
            lons_05deg = [-130.0, -129.5, -129.0, -128.5]
            slp_05deg = [[1020.0] * 4 for _ in range(4)]
            hi_res = build_grid_document(
                "era5_reanalysis", "2026-10-01", lats_05deg, lons_05deg, slp_05deg, compact=True
            )
            export_grid_documents([hi_res], grids_dir=tmpdir, force=False)

            lo_res = build_grid_document(
                "era5_reanalysis", "2026-10-01", lats_1deg, lons_1deg, slp_1deg, compact=True
            )
            w3, s3 = export_grid_documents([lo_res], grids_dir=tmpdir, force=False)
            self.assertEqual(len(w3), 0)
            self.assertEqual(s3, [("era5_reanalysis", "2026-10-01")])

    def test_normalize_legacy_current_slp(self):
        legacy = {
            "date": "1995-03-10",
            "lats": [-20.0, -21.0],
            "lons": [-90.0, -89.0],
            "current_slp": [[1022.4, 1021.1], [1020.0, None]],
        }
        norm = normalize_grid_document(legacy)
        self.assertEqual(norm["slp_encoding"], COMPACT_ENCODING)
        decoded = decode_slp(norm["slp_b64"], 2, 2)
        self.assertEqual(decoded, [[1022.4, 1021.1], [1020.0, None]])

    def test_prune_grids_before_removes_manifest_and_orphan_files(self):
        lats = [-10.0, -11.0]
        lons = [-130.0, -129.0]
        slp = [[1020.0, 1021.0], [1019.0, 1018.0]]

        with tempfile.TemporaryDirectory() as tmpdir:
            docs = [
                build_grid_document("era5_reanalysis", "1992-12-30", lats, lons, slp, compact=True),
                build_grid_document("era5_reanalysis", "1992-12-31", lats, lons, slp, compact=True),
                build_grid_document("era5_reanalysis", "1993-01-01", lats, lons, slp, compact=True),
            ]
            export_grid_documents(docs, grids_dir=tmpdir, force=True)

            orphan = Path(tmpdir) / "era5_reanalysis" / "1990-07-15.json"
            orphan.write_text("{}", encoding="utf-8")

            removed = prune_grids_before("era5_reanalysis", "1993-01-01", grids_dir=tmpdir)
            self.assertEqual(removed, ["1990-07-15", "1992-12-30", "1992-12-31"])
            self.assertFalse(orphan.exists())
            self.assertFalse((Path(tmpdir) / "era5_reanalysis" / "1992-12-30.json").exists())
            self.assertTrue((Path(tmpdir) / "era5_reanalysis" / "1993-01-01.json").exists())

            manifest = load_grid_manifest(tmpdir)
            self.assertEqual(list(manifest["grids"]["era5_reanalysis"].keys()), ["1993-01-01"])


if __name__ == "__main__":
    unittest.main()
