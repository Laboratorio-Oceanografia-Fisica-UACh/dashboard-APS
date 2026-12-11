#!/usr/bin/env python3
"""
Climatología mensual 1994-2023 por celda para el área de monitoreo (ROI).

Laboratorio de Oceanografía Física (LOFA) - ICML - Universidad Austral de Chile.
Licencia: GNU AGPLv3.

Genera la media y la desviación estándar interanual de la presión al nivel del
mar para cada mes y cada celda oceánica, a partir de los NetCDF ERA5 crudos de
``data/raw/mean_sea_level_pressure``. Para cada año se calcula el campo medio
mensual crudo (sin suavizar); la media climatológica es el promedio
equiponderado entre años y la desviación estándar es la dispersión interanual
de esos campos mensuales. No se aplica el tope artificial de -70.5°W.

Salida: ``web/data/climatology_grid_1994_2023.json`` (uint16le_b64_v1).
No interpola fechas ni inventa celdas: las celdas sin dato se publican como
nodata (65535).
"""

import argparse
import base64
import re
import struct
import sys
from pathlib import Path

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from pipeline.aps_metrics import (
    ALGORITHM_VERSION,
    TRACK_LAT_NORTH,
    TRACK_LAT_SOUTH,
    TRACK_LON_WEST,
    TRACK_LON_EAST,
)
from pipeline.export_historical_grids import discover_netcdf_files
from pipeline.file_utils import atomic_json_dump
from pipeline.paths import resolve_project_path
from pipeline.spatial_geometry import (
    download_and_load_natural_earth_10m,
    generate_ocean_mask_10m,
)

STRIDE = 2                 # 0.5° -> 93x121
PERIOD_START = 1994
PERIOD_END = 2023
NODATA = 65535
MEAN_SCALE = 0.01
MEAN_OFFSET = 900.0
STD_SCALE = 0.001
STD_OFFSET = 0.0
DEFAULT_OUTPUT = "web/data/climatology_grid_1994_2023.json"


def encode_uint16(matrix, scale, offset, nodata=NODATA):
    """Cuantiza una matriz a uint16 little-endian en Base64; None/NaN -> nodata."""
    codes = []
    for row in matrix:
        for value in row:
            if value is None or not np.isfinite(value):
                codes.append(nodata)
                continue
            code = int(round((float(value) - offset) / scale))
            codes.append(max(0, min(nodata - 1, code)))
    return base64.b64encode(struct.pack(f"<{len(codes)}H", *codes)).decode("ascii")


def build_climatology(input_dir, period_start=PERIOD_START, period_end=PERIOD_END):
    """
    Acumula los campos medios mensuales crudos por año y publica su media y su
    desviación estándar interanual por celda en 0.5°.
    """
    import xarray as xr

    rutas = discover_netcdf_files(input_dir, include_monthly=False)
    if not rutas:
        raise SystemExit(f"[ERROR] No hay NetCDF ERA5 en {input_dir}")

    land_union = download_and_load_natural_earth_10m()
    lats_full = None
    lons_full = None
    ocean_mask_full = None
    campos_por_mes = {mes: [] for mes in range(1, 13)}

    for ruta in rutas:
        anio_archivo = re.search(r"_(\d{4})\.nc$", ruta)
        if not anio_archivo:
            continue
        if not (period_start <= int(anio_archivo.group(1)) <= period_end):
            continue
        with xr.open_dataset(ruta) as ds:
            dim = "valid_time" if "valid_time" in ds.dims else "time"
            sub = ds["msl"].sel(
                latitude=slice(TRACK_LAT_NORTH, TRACK_LAT_SOUTH),
                longitude=slice(TRACK_LON_WEST, TRACK_LON_EAST),
            )
            if lats_full is None:
                lats_full = sub["latitude"].values
                lons_full = sub["longitude"].values
                # Sin tope -70.5: solo polígono Natural Earth 10m.
                ocean_mask_full = generate_ocean_mask_10m(
                    lats_full, lons_full, land_union, east_cap=None
                )

            mensual = (sub / 100.0).resample({dim: "1MS"}).mean(dim=dim)
            for indice in range(mensual.sizes.get(dim, 0)):
                paso = mensual.isel({dim: indice})
                fecha = str(np.atleast_1d(paso[dim].values)[0])[:10]
                anio = int(fecha[:4])
                if not (period_start <= anio <= period_end):
                    continue
                mes = int(fecha[5:7])
                raw = np.asarray(
                    paso.squeeze(drop=True).compute().values, dtype=float
                )
                if raw.ndim != 2 or not np.any(np.isfinite(raw)):
                    continue
                campos_por_mes[mes].append(raw)

    media_raw = np.full((12,) + lats_full.shape + lons_full.shape, np.nan)
    desv_raw = np.full_like(media_raw, np.nan)
    n_anios = np.zeros(12, dtype=int)

    for mes in range(1, 13):
        campos = campos_por_mes[mes]
        n_anios[mes - 1] = len(campos)
        if len(campos) < (period_end - period_start + 1):
            raise ValueError(
                f"Mes {mes}: solo hay {len(campos)} años de campo; se esperaban "
                f"{period_end - period_start + 1}. Revise la cobertura NetCDF."
            )
        stack = np.stack(campos, axis=0)
        media_raw[mes - 1] = np.nanmean(stack, axis=0)
        desv_raw[mes - 1] = np.nanstd(stack, axis=0, ddof=1)

    meses = []
    for m in range(12):
        if np.any(~np.isfinite(media_raw[m][ocean_mask_full])):
            raise ValueError(
                f"Mes {m + 1}: hay celdas oceánicas sin dato en el periodo; "
                "revise la cobertura de los NetCDF antes de publicar."
            )
        media_sub = np.where(
            ocean_mask_full[::STRIDE, ::STRIDE],
            media_raw[m][::STRIDE, ::STRIDE],
            np.nan,
        )
        desv_sub = np.where(
            ocean_mask_full[::STRIDE, ::STRIDE],
            desv_raw[m][::STRIDE, ::STRIDE],
            np.nan,
        )
        meses.append(
            {
                "month": m + 1,
                "n_years": int(n_anios[m]),
                "mean_encoding": "uint16le_b64_v1",
                "mean_scale": MEAN_SCALE,
                "mean_offset": MEAN_OFFSET,
                "mean_nodata": NODATA,
                "mean_b64": encode_uint16(media_sub, MEAN_SCALE, MEAN_OFFSET),
                "std_encoding": "uint16le_b64_v1",
                "std_scale": STD_SCALE,
                "std_offset": STD_OFFSET,
                "std_nodata": NODATA,
                "std_b64": encode_uint16(desv_sub, STD_SCALE, STD_OFFSET),
            }
        )

    return {
        "schema_version": 1,
        "algorithm_version": ALGORITHM_VERSION,
        "product": "era5_climatology_grid_1994_2023",
        "institution": "LOFA - UACh",
        "period": {"start_year": period_start, "end_year": period_end},
        "step_deg": 0.5,
        "units": "hPa",
        "note": (
            "Media de los campos medios mensuales crudos (sin suavizar, sin "
            "tope -70.5°W); desviación estándar interanual entre esos campos."
        ),
        "lats": [round(float(v), 4) for v in lats_full[::STRIDE]],
        "lons": [round(float(v), 4) for v in lons_full[::STRIDE]],
        "months": meses,
    }


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Publica la climatología mensual por celda 1994-2023 (media y "
            "desviación estándar) para el área de monitoreo seleccionable."
        )
    )
    parser.add_argument(
        "--input-dir", default="data/raw/mean_sea_level_pressure",
        help="Directorio con los NetCDF anuales de ERA5.",
    )
    parser.add_argument(
        "--output", default=DEFAULT_OUTPUT,
        help="Ruta del JSON de salida relativa a PROJECT_ROOT.",
    )
    parser.add_argument("--period-start", type=int, default=PERIOD_START)
    parser.add_argument("--period-end", type=int, default=PERIOD_END)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if args.period_start != PERIOD_START or args.period_end != PERIOD_END:
        print(
            f"[AVISO] La Normal OMM del proyecto es 1994-2023; se solicitó "
            f"{args.period_start}-{args.period_end}. Revise la directiva 5."
        )

    documento = build_climatology(
        args.input_dir, args.period_start, args.period_end
    )

    if args.dry_run:
        total = sum(m["n_years"] for m in documento["months"])
        print(f"🔎 dry-run: {total} campos mensuales acumulados en 12 meses; no se escribió nada.")
        return 0

    destino = resolve_project_path(args.output)
    destino.parent.mkdir(parents=True, exist_ok=True)
    atomic_json_dump(
        documento, destino,
        indent=None, separators=(",", ":"),
        ensure_ascii=False, allow_nan=False,
    )
    print(f"✅ Climatología publicada en {destino} "
          f"({destino.stat().st_size / 1024:.0f} KB).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
