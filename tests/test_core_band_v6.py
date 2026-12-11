#!/usr/bin/env python3
"""
Regresiones de la banda subtropical V6.0 (réplica de Anticiclon.ipynb).
Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
Licencia: GNU AGPLv3

Valida:
1. Preferencia del núcleo subtropical frente a un máximo subpolar más intenso.
2. Equivalencia numérica con ``find_subtropical_monthly_center`` del notebook.
3. Relleno de celdas de tierra con P_max_local - 5 hPa.
4. Equivalencia de A_1020, I_vol y centroide sobre el campo crudo.
5. Rechazo de caché con versión de algoritmo antigua.
6. Filtrado del historial GFS por versión.
7. Climatología calculada sobre campos medios mensuales crudos.
"""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.ndimage import maximum_filter

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from pipeline.aps_metrics import (
    ALGORITHM_VERSION,
    CENTROID_EAST_LIMIT,
    CORE_EAST_LIMIT,
    CORE_FILTER_SIZE,
    CORE_LAND_FILL_DELTA_HPA,
    _fill_core_fit_window,
    compute_morphology_and_mass_metrics,
    find_subtropical_center,
)
from pipeline.calculate_aps_metrics import _cache_has_current_version
from pipeline.compute_climatology import (
    build_metric_first_analysis,
    build_field_climatology_document,
)
from pipeline.validation_metrics import (
    build_climatology_concordance_metrics,
    filter_history_by_version,
    load_gfs_history,
)
from pipeline.spatial_geometry import compute_cell_areas_km2


LATS = np.linspace(-56.0, -10.0, 185)
LONS = np.linspace(-130.0, -70.0, 241)


def _synthetic_pair_field():
    """Campo con un máximo subtropical (1026) y otro subpolar más intenso (1032)."""
    lon_2d, lat_2d = np.meshgrid(LONS, LATS)
    field = 1012.0 + 14.0 * np.exp(
        -0.5 * (((lon_2d + 95.0) / 6.0) ** 2 + ((lat_2d + 33.0) / 4.0) ** 2)
    )
    field += 20.0 * np.exp(
        -0.5 * (((lon_2d + 125.0) / 6.0) ** 2 + ((lat_2d + 50.0) / 4.0) ** 2)
    )
    return field


# --- Réplica literal del notebook (celda 4) para contraste numérico ---------
def _notebook_fit_quadratic_2d(lat_subset, lon_subset, slp_subset):
    idx_max = np.unravel_index(np.nanargmax(slp_subset), slp_subset.shape)
    lat_disc = float(lat_subset[idx_max[0]])
    lon_disc = float(lon_subset[idx_max[1]])
    p_disc = float(slp_subset[idx_max])

    lon_grid, lat_grid = np.meshgrid(lon_subset, lat_subset)
    x = (lon_grid - lon_disc).ravel()
    y = (lat_grid - lat_disc).ravel()
    z = slp_subset.ravel()

    valid_pts = np.isfinite(z) & (z > 900.0)
    if np.sum(valid_pts) < 6:
        return lat_disc, lon_disc, p_disc

    x, y, z = x[valid_pts], y[valid_pts], z[valid_pts]
    M = np.column_stack([x**2, y**2, x * y, x, y, np.ones_like(x)])
    coeff, _, _, _ = np.linalg.lstsq(M, z, rcond=None)
    a, b, c, d, e, f = coeff
    H = np.array([[2 * a, c], [c, 2 * b]])
    det_H = 4 * a * b - c**2
    if a < 0 and b < 0 and det_H > 1e-4:
        grad_indep = np.array([-d, -e])
        x_opt, y_opt = np.linalg.solve(H, grad_indep)
        if abs(x_opt) <= 0.35 and abs(y_opt) <= 0.35:
            lon_opt = float(lon_disc + x_opt)
            lat_opt = float(lat_disc + y_opt)
            p_max_fit = float(
                a * x_opt**2 + b * y_opt**2 + c * x_opt * y_opt
                + d * x_opt + e * y_opt + f
            )
            if abs(p_max_fit - p_disc) < 3.0:
                return lat_opt, lon_opt, p_max_fit
    return lat_disc, lon_disc, p_disc


def _notebook_find_center(slp_2d, lats, lons, ocean_mask=None):
    slp_ocean = slp_2d.copy()
    if ocean_mask is not None:
        slp_ocean[~np.asarray(ocean_mask, dtype=bool)] = -9999.0
    lon_grid, _ = np.meshgrid(lons, lats)
    slp_ocean[lon_grid > CORE_EAST_LIMIT] = -9999.0

    neighborhood = maximum_filter(slp_ocean, size=CORE_FILTER_SIZE) == slp_ocean
    neighborhood[0:2, :] = False
    neighborhood[-2:, :] = False
    neighborhood[:, 0:2] = False
    neighborhood[:, -2:] = False

    cand_lats_idx, cand_lons_idx = np.where(neighborhood)
    valid_candidates = []
    for i_lat, j_lon in zip(cand_lats_idx, cand_lons_idx):
        lat_val, lon_val = lats[i_lat], lons[j_lon]
        if (-40.0 <= lat_val <= -21.0) and (-118.0 <= lon_val <= -74.0):
            if slp_ocean[i_lat, j_lon] > -1000.0:
                valid_candidates.append((i_lat, j_lon, slp_ocean[i_lat, j_lon]))

    if valid_candidates:
        valid_candidates.sort(key=lambda item: item[2], reverse=True)
        i_lat, j_lon, _ = valid_candidates[0]
    else:
        lat_mask = (lats >= -38.0) & (lats <= -22.0)
        lon_mask = (lons >= -115.0) & (lons <= -75.0)
        sub_mask = lat_mask[:, None] & lon_mask[None, :]
        if ocean_mask is not None:
            sub_mask = sub_mask & np.asarray(ocean_mask, dtype=bool)
        sub_slp = np.where(sub_mask, slp_ocean, -9999.0)
        i_lat, j_lon = np.unravel_index(np.nanargmax(sub_slp), slp_2d.shape)

    w = 2
    i_min, i_max = max(0, i_lat - w), min(len(lats), i_lat + w + 1)
    j_min, j_max = max(0, j_lon - w), min(len(lons), j_lon + w + 1)
    sub_slp_fit = slp_ocean[i_min:i_max, j_min:j_max].copy()
    sub_slp_fit[sub_slp_fit < -1000.0] = slp_ocean[i_lat, j_lon] - 5.0
    return _notebook_fit_quadratic_2d(
        lats[i_min:i_max], lons[j_min:j_max], sub_slp_fit
    )


def _notebook_area_volume(slp_2d, cell_area_km2, ocean_mask, p_threshold=1020.0):
    delta_p = np.maximum(slp_2d - p_threshold, 0.0)
    mask_bool = np.asarray(ocean_mask, dtype=bool)
    delta_p = np.where(mask_bool, delta_p, 0.0)
    active = (slp_2d >= p_threshold) & mask_bool
    if np.any(active):
        return float(np.sum(cell_area_km2[active]) / 1e6), float(
            np.sum(delta_p * cell_area_km2) / 1e6
        )
    return 0.0, 0.0


def _notebook_centroid(slp_2d, lats, lons, cell_area_km2, ocean_mask, p_max):
    lon_grid, lat_grid = np.meshgrid(lons, lats)
    mask_mar = np.asarray(ocean_mask, dtype=bool) & (lon_grid <= CENTROID_EAST_LIMIT)
    p_ref = 1020.0 if p_max >= 1020.0 else (p_max - 4.0)
    delta_p = np.maximum(slp_2d - p_ref, 0.0)
    delta_p = np.where(mask_mar, delta_p, 0.0)
    weights = delta_p * cell_area_km2
    total = np.sum(weights)
    if total <= 0.0:
        return np.nan, np.nan
    cent_lat = float(np.sum(lat_grid * weights) / total)
    cent_lon = float(np.sum(lon_grid * weights) / total)
    if cent_lon > CENTROID_EAST_LIMIT:
        return np.nan, np.nan
    return cent_lat, cent_lon


class TestSubtropicalCore(unittest.TestCase):

    def test_prefers_subtropical_over_stronger_subpolar(self):
        """Un máximo subpolar de 1032 hPa no debe capturar el núcleo."""
        field = _synthetic_pair_field()
        lat, lon, p, meta = find_subtropical_center(
            field, LATS, LONS, np.ones_like(field, dtype=bool)
        )
        self.assertEqual(meta["candidate"], "band")
        self.assertAlmostEqual(lat, -33.0, delta=0.02)
        self.assertAlmostEqual(lon, -95.0, delta=0.02)
        self.assertAlmostEqual(p, 1026.0, delta=0.05)
        self.assertFalse(meta["boundary"])

    def test_numeric_equivalence_with_notebook(self):
        """La réplica debe coincidir con el notebook en <=0.02° y <=0.05 hPa."""
        field = _synthetic_pair_field()
        mask = np.ones_like(field, dtype=bool)
        # Simula la costa continental al este de -73°W.
        lon_2d, _ = np.meshgrid(LONS, LATS)
        mask &= lon_2d <= CORE_EAST_LIMIT

        ours = find_subtropical_center(field, LATS, LONS, mask)
        reference = _notebook_find_center(field, LATS, LONS, mask)
        self.assertLessEqual(abs(ours[0] - reference[0]), 0.02)
        self.assertLessEqual(abs(ours[1] - reference[1]), 0.02)
        self.assertLessEqual(abs(ours[2] - reference[2]), 0.05)

    def test_land_fill_uses_local_max_minus_five(self):
        """Las celdas de tierra de la ventana se rellenan con P_max - 5 hPa."""
        field = _synthetic_pair_field()
        lon_2d, lat_2d = np.meshgrid(LONS, LATS)
        mask = np.ones_like(field, dtype=bool)
        # Agujero de "tierra" que cubre parte de la ventana 5x5 del núcleo.
        mask[(np.abs(lat_2d + 33.5) < 0.1) & (np.abs(lon_2d + 94.6) < 0.8)] = False

        lat, lon, p, meta = find_subtropical_center(field, LATS, LONS, mask)
        self.assertTrue(np.isfinite(p))
        self.assertAlmostEqual(lat, -33.0, delta=0.3)
        self.assertAlmostEqual(lon, -95.0, delta=0.3)
        self.assertAlmostEqual(p, 1026.0, delta=0.5)
        self.assertEqual(meta["candidate"], "band")

        # Verificación exacta del relleno interno de la ventana 5x5.
        slp_ocean = field.copy()
        slp_ocean[~mask] = -9999.0
        window = slp_ocean[90:95, 138:143]
        was_land = window < -1000.0
        fill = _fill_core_fit_window(
            slp_ocean, 90, 95, 138, 143, 92, 140
        )
        self.assertTrue(np.any(was_land))
        self.assertTrue(
            np.allclose(
                fill[was_land],
                field[92, 140] - CORE_LAND_FILL_DELTA_HPA,
            )
        )
        self.assertTrue(np.allclose(fill[~was_land], window[~was_land]))

    def test_raw_morphology_matches_notebook(self):
        """A_1020, I_vol y centroide deben coincidir con el notebook (campo crudo)."""
        field = _synthetic_pair_field()
        lon_2d, lat_2d = np.meshgrid(LONS, LATS)
        mask = np.ones_like(field, dtype=bool)
        mask[(lon_2d > -73.0)] = False
        # Introduce una porción de tierra al oeste de la costa.
        mask[(lat_2d > -30.0) & (lon_2d > -80.0)] = False
        dA = compute_cell_areas_km2(LATS, LONS)

        lat_core, lon_core, p_max, _ = find_subtropical_center(
            field, LATS, LONS, mask
        )
        centroid_mask = mask & (lon_2d <= CENTROID_EAST_LIMIT)

        ours = compute_morphology_and_mass_metrics(
            field, LATS, LONS, dA, mask, p_max,
            centroid_mask=centroid_mask, metric_mask=mask,
        )
        ref_area, ref_vol = _notebook_area_volume(field, dA, mask)
        ref_lat, ref_lon = _notebook_centroid(
            field, LATS, LONS, dA, mask, p_max
        )

        self.assertAlmostEqual(ours[0], ref_area, delta=0.002)
        self.assertAlmostEqual(ours[1], ref_vol, delta=0.002)
        self.assertAlmostEqual(ours[3], ref_lat, delta=0.02)
        self.assertAlmostEqual(ours[4], ref_lon, delta=0.02)


class TestVersionGating(unittest.TestCase):

    def test_cache_requires_current_algorithm_version(self):
        current = pd.DataFrame({
            "date": ["2026-01-01"],
            "algorithm_version": [ALGORITHM_VERSION],
        })
        legacy = pd.DataFrame({
            "date": ["2026-01-01"],
            "algorithm_version": ["v5.3_legacy"],
        })
        missing = pd.DataFrame({"date": ["2026-01-01"]})
        mixed = pd.DataFrame({
            "date": ["2026-01-01", "2026-01-02"],
            "algorithm_version": [ALGORITHM_VERSION, "v5.3_legacy"],
        })
        self.assertTrue(_cache_has_current_version(current))
        self.assertFalse(_cache_has_current_version(legacy))
        self.assertFalse(_cache_has_current_version(missing))
        self.assertFalse(_cache_has_current_version(mixed))

    def test_gfs_history_filtered_by_version(self):
        history = pd.DataFrame({
            "cycle": ["a", "b"],
            "dates": ["2026-01-01", "2026-01-02"],
            "algorithm_version": [ALGORITHM_VERSION, "v5.3_legacy"],
        })
        filtered = filter_history_by_version(history)
        self.assertEqual(len(filtered), 1)
        self.assertEqual(filtered.iloc[0]["cycle"], "a")

        with tempfile.TemporaryDirectory() as tmpdir:
            path = Path(tmpdir) / "history.csv"
            history.to_csv(path, index=False)
            loaded = load_gfs_history(path)
            self.assertIsNotNone(loaded)
            self.assertEqual(len(loaded), 1)

            legacy_path = Path(tmpdir) / "legacy.csv"
            history.drop(columns=["algorithm_version"]).to_csv(
                legacy_path, index=False
            )
            self.assertIsNone(load_gfs_history(legacy_path))


class TestFieldClimatology(unittest.TestCase):

    def test_field_method_uses_raw_monthly_fields(self):
        """Las métricas se calculan sobre el campo medio mensual crudo."""
        lon_2d, lat_2d = np.meshgrid(LONS, LATS)
        base = 1022.0 + 4.0 * np.exp(
            -0.5 * (((lon_2d + 95.0) / 7.0) ** 2 + ((lat_2d + 33.0) / 5.0) ** 2)
        )
        monthly_fields = {
            month: [base.copy(), (base + 0.1).copy()]
            for month in range(1, 13)
        }
        document = build_field_climatology_document(
            monthly_fields, LATS, LONS, 2020, 2021
        )
        self.assertEqual(document["metadata"]["climatology_method"], "field_monthly")
        self.assertEqual(
            document["metadata"]["algorithm_version"], ALGORITHM_VERSION
        )
        self.assertEqual(document["metadata"]["metric_field"], "raw_mslp_not_smoothed")
        self.assertEqual(len(document["p_max"]), 12)
        self.assertTrue(all(-40.0 <= value <= -21.0 for value in document["lat_core"]))
        self.assertTrue(all(value > 1020.0 for value in document["p_max"]))


def _synthetic_metric_frame(start="2000-01-01", end="2002-12-31"):
    """Caché diario sintético con estacionalidad y dispersión realistas."""
    dates = pd.date_range(start, end, freq="D")
    doy = dates.dayofyear.to_numpy(dtype=float)
    n = len(dates)
    season = 3.0 * np.sin(2.0 * np.pi * (doy - 15.0) / 365.25)
    return pd.DataFrame({
        "date": dates.strftime("%Y-%m-%d"),
        "year": dates.year,
        "month": dates.month,
        "day_of_year": doy,
        "p_max_fit": 1024.0 + season,
        "lat_core": -32.0 + 2.0 * np.sin(2.0 * np.pi * doy / 365.25),
        "lon_core": -95.0 + 3.0 * np.cos(2.0 * np.pi * doy / 365.25),
        "lat_centroid": -34.0 + 1.5 * np.sin(2.0 * np.pi * doy / 365.25),
        "lon_centroid": -101.0 + 2.0 * np.cos(2.0 * np.pi * doy / 365.25),
        "area_1020": 6.0 + 0.8 * np.sin(2.0 * np.pi * doy / 365.25),
        "vol_integral": 24.0 + 3.0 * np.sin(2.0 * np.pi * doy / 365.25),
        "h_eff": 3.4 + 0.2 * np.cos(2.0 * np.pi * doy / 365.25),
        "dist_decoupling_km": 650.0 + 120.0 * np.sin(2.0 * np.pi * doy / 365.25),
        "azimuth_deg": (50.0 + 30.0 * np.cos(2.0 * np.pi * doy / 365.25)) % 360.0,
        "p_patagonia": 1014.0 + 1.2 * np.sin(2.0 * np.pi * doy / 365.25),
        "algorithm_version": ALGORITHM_VERSION,
        "core_band": "band",
        "core_boundary": False,
    })


class TestMetricFirstAnalysis(unittest.TestCase):

    def test_analysis_document_schema(self):
        """aps_analysis.json debe cumplir el contrato metric-first."""
        frame = _synthetic_metric_frame()
        document = build_metric_first_analysis(
            frame, coverage_frame=frame, forecast_block=True
        )
        self.assertIn("metadata", document)
        self.assertIn("models", document)
        metadata = document["metadata"]
        self.assertEqual(metadata["algorithm_version"], ALGORITHM_VERSION)
        self.assertEqual(metadata["aggregation_method"], "metric_first_daily_mean")
        self.assertEqual(metadata["daily_smoothing_window_days"], 15)
        self.assertIn("coverage", metadata)
        self.assertGreater(metadata["coverage"]["n_days"], 0)

        era5 = document["models"]["era5_reanalysis"]
        for key in (
            "daily_climatology_15d", "monthly_climatology", "monthly_series",
            "annual_series", "trends_1994_last_full_year", "correlations",
            "extremes",
        ):
            self.assertIn(key, era5)
        self.assertIn("noaa_gfs_forecast", document["models"])
        self.assertTrue(document["models"]["noaa_gfs_forecast"]["is_forecast"])

        monthly_climatology = era5["monthly_climatology"]
        self.assertEqual(len(monthly_climatology["months"]), 12)
        self.assertEqual(len(monthly_climatology["p_max_fit"]["mean"]), 12)
        self.assertGreater(len(era5["monthly_series"]), 0)
        self.assertGreater(len(era5["annual_series"]), 0)

    def test_daily_climatology_smoothing_and_leap_day(self):
        """La normal diaria usa ventana de 15 días e interpola el 29 de febrero."""
        frame = _synthetic_metric_frame()
        daily = (
            build_metric_first_analysis(frame, coverage_frame=frame)
            ["models"]["era5_reanalysis"]["daily_climatology_15d"]
        )
        self.assertEqual(daily["window_days"], 15)
        self.assertEqual(len(daily["mmdd"]), 366)
        self.assertIn("02-29", daily["mmdd"])
        index = daily["mmdd"].index("02-29")
        expected = (
            daily["p_max_fit_mean"][index - 1]
            + daily["p_max_fit_mean"][index + 1]
        ) / 2.0
        self.assertAlmostEqual(daily["p_max_fit_mean"][index], expected, places=3)
        self.assertEqual(len(daily["p_max_fit_std"]), 366)
        self.assertTrue(all(
            value is None or np.isfinite(value)
            for value in daily["p_max_fit_std"]
        ))

    def test_monthly_metric_first_bias_is_small(self):
        """El sesgo climático mensual metric-first debe estar en [-0.2, +0.2] hPa."""
        cache_path = BASE_DIR / "data" / "processed" / "era5_daily_aps_metrics.csv"
        if not cache_path.exists():
            self.skipTest("Caché ERA5 no disponible localmente")
        frame = pd.read_csv(cache_path)
        metrics = build_climatology_concordance_metrics(frame)
        self.assertIsNotNone(metrics)
        self.assertEqual(metrics["n_pairs"], 360)
        self.assertLessEqual(abs(metrics["bias_psa_hpa"]), 0.2)

    def test_web_analysis_document_is_valid_and_small(self):
        """El documento web debe ser JSON válido, sin NaN y < 1.5 MB."""
        path = BASE_DIR / "web" / "data" / "aps_analysis.json"
        if not path.exists():
            self.skipTest("aps_analysis.json aún no generado")
        raw = path.read_text(encoding="utf-8")
        self.assertNotIn("NaN", raw)
        self.assertNotIn("Infinity", raw)
        self.assertLess(path.stat().st_size, 1_500_000)
        document = json.loads(raw)
        self.assertIn("metadata", document)
        self.assertIn("models", document)


if __name__ == "__main__":
    unittest.main()
