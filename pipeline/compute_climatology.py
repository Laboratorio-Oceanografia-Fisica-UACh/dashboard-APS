#!/usr/bin/env python3
"""
Cálculo de la Climatología Normal OMM 1994-2023 a partir del caché ERA5.
Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
Licencia: GNU AGPLv3

Genera data/processed/wmo_climatology_1994_2023.json con las medias mensuales
de todas las métricas V6.0. El acimut se promedia de forma circular y cada
variable se valida contra rangos físicos antes de publicarse.
"""

import argparse
import datetime
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.interpolate import interp1d

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from pipeline.aps_metrics import (
    ALGORITHM_VERSION,
    CENTROID_EAST_LIMIT,
    TRACK_LAT_NORTH,
    TRACK_LAT_SOUTH,
    TRACK_LON_EAST,
    TRACK_LON_WEST,
    compute_decoupling_vector,
    compute_morphology_and_mass_metrics,
    compute_patagonia_box_pressure,
    find_subtropical_center,
)
from pipeline.file_utils import atomic_json_dump
from pipeline.paths import resolve_project_path
from pipeline.spatial_geometry import (
    compute_cell_areas_km2,
    download_and_load_natural_earth_10m,
    generate_ocean_mask_10m,
)

DEFAULT_START_YEAR = 1994
DEFAULT_END_YEAR = 2023
DEFAULT_OUTPUT = "data/processed/wmo_climatology_1994_2023.json"

# Columnas del caché -> claves publicadas en el JSON climatológico.
CLIMATOLOGY_COLUMNS = {
    "p_max": "p_max_fit",
    "lat_core": "lat_core",
    "lon_core": "lon_core",
    "lat_centroid": "lat_centroid",
    "lon_centroid": "lon_centroid",
    "area_1020": "area_1020",
    "vol_integral": "vol_integral",
    "h_eff": "h_eff",
    "dist_decoupling_km": "dist_decoupling_km",
    "azimuth_deg": "azimuth_deg",
    "p_patagonia": "p_patagonia",
}

# Rangos físicos admisibles para las medias mensuales publicadas.
PHYSICAL_RANGES = {
    "p_max": (980.0, 1060.0),
    "lat_core": (-58.0, -8.0),
    "lon_core": (-132.0, -68.0),
    "lat_centroid": (-58.0, -8.0),
    "lon_centroid": (-132.0, -68.0),
    "area_1020": (0.0, 50.0),
    "vol_integral": (0.0, 500.0),
    "h_eff": (0.0, 50.0),
    "dist_decoupling_km": (0.0, 8000.0),
    "azimuth_deg": (0.0, 360.0),
    "p_patagonia": (950.0, 1060.0),
}


def circular_mean_deg(values):
    """
    Media circular de ángulos en grados: atan2(mean(sin), mean(cos)).
    Retorna None si no hay valores finitos.
    """
    arr = np.asarray(values, dtype=float)
    arr = arr[np.isfinite(arr)]
    if arr.size == 0:
        return None
    radians = np.radians(arr)
    mean_angle = np.arctan2(np.mean(np.sin(radians)), np.mean(np.cos(radians)))
    return float((np.degrees(mean_angle) + 360.0) % 360.0)


def filter_period(df, start_year=DEFAULT_START_YEAR, end_year=DEFAULT_END_YEAR):
    """
    Filtra el DataFrame diario al período climatológico inclusivo.
    """
    dates = pd.to_datetime(df["date"])
    start = pd.Timestamp(f"{start_year}-01-01")
    end = pd.Timestamp(f"{end_year}-12-31")
    return df.loc[(dates >= start) & (dates <= end)].copy()


def compute_monthly_climatology(df, start_year=DEFAULT_START_YEAR,
                                end_year=DEFAULT_END_YEAR):
    """
    Calcula las medias mensuales del período indicado y valida rangos físicos.
    """
    period_df = filter_period(df, start_year, end_year)
    if len(period_df) == 0:
        raise ValueError(
            f"Sin datos entre {start_year}-01-01 y {end_year}-12-31 en el caché."
        )

    period_df["month"] = pd.to_datetime(period_df["date"]).dt.month
    grouped = period_df.groupby("month", sort=True)

    monthly = {"months": list(range(1, 13))}
    for output_key, source_column in CLIMATOLOGY_COLUMNS.items():
        if source_column not in period_df.columns:
            raise KeyError(f"Falta la columna '{source_column}' en el caché ERA5.")

        if output_key == "azimuth_deg":
            values = [
                circular_mean_deg(grouped.get_group(month)[source_column])
                if month in grouped.groups else None
                for month in monthly["months"]
            ]
        else:
            means = grouped[source_column].mean()
            values = [
                None if month not in means.index or pd.isna(means.loc[month])
                else float(round(float(means.loc[month]), 4))
                for month in monthly["months"]
            ]

        _validate_physical_range(output_key, values)
        monthly[output_key] = values

    monthly["metadata"] = {
        "source": "data/processed/era5_daily_aps_metrics.csv",
        "institution": "Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)",
        "period": f"{start_year}-01-01/{end_year}-12-31",
        "start_year": int(start_year),
        "end_year": int(end_year),
        "n_days": int(len(period_df)),
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source_columns": CLIMATOLOGY_COLUMNS,
        "circular_azimuth": True,
        "version": "6.0",
        "algorithm_version": ALGORITHM_VERSION,
        "climatology_method": "daily_mean",
        "domain_version": "extendido_v54",
        "domain": {
            "lat_north": TRACK_LAT_NORTH,
            "lat_south": TRACK_LAT_SOUTH,
            "lon_west": TRACK_LON_WEST,
            "lon_east": TRACK_LON_EAST,
        },
    }
    return monthly


def build_field_climatology_document(monthly_fields, lats, lons, start_year,
                                     end_year):
    """
    Calcula las métricas del APS sobre los campos medios mensuales crudos.

    ``monthly_fields`` es un diccionario ``{mes: [campo_2D_por_año, ...]}``.
    Primero se promedia equiponderadamente cada mes entre años y después se
    aplican ``find_subtropical_center``, A_1020, I_vol, H_eff y centroide sobre
    ese campo medio, igual que ``Anticiclon.ipynb`` (celda 8).
    """
    lats = np.asarray(lats, dtype=float)
    lons = np.asarray(lons, dtype=float)
    cell_areas = compute_cell_areas_km2(lats, lons)
    land_union = download_and_load_natural_earth_10m()

    # Máscaras científicas: sin tope -70.5 (AGENTS/notebook) y centroide <= -72.
    metric_mask = generate_ocean_mask_10m(
        lats, lons, land_union, east_cap=None
    )
    lon_grid, _ = np.meshgrid(lons, lats)
    centroid_mask = metric_mask & (lon_grid <= CENTROID_EAST_LIMIT)

    monthly = {"months": list(range(1, 13))}
    values_by_key = {key: [] for key in CLIMATOLOGY_COLUMNS}

    for month in monthly["months"]:
        fields = monthly_fields.get(month, [])
        fields = [np.asarray(f, dtype=float) for f in fields if f is not None]
        if not fields:
            raise ValueError(
                f"No hay campos mensuales para el mes {month} entre "
                f"{start_year} y {end_year}."
            )
        if len(fields) != int(end_year) - int(start_year) + 1:
            raise ValueError(
                f"El mes {month} tiene {len(fields)} años de campo; se "
                f"esperaban {int(end_year) - int(start_year) + 1}."
            )
        field_mean = np.nanmean(np.stack(fields, axis=0), axis=0)

        lat_core, lon_core, p_max, _ = find_subtropical_center(
            field_mean, lats, lons, metric_mask
        )
        a_1020, i_vol, h_eff, lat_cent, lon_cent = (
            compute_morphology_and_mass_metrics(
                field_mean, lats, lons, cell_areas, metric_mask, p_max,
                land_union=land_union, lat_core=lat_core, lon_core=lon_core,
                centroid_mask=centroid_mask, metric_mask=metric_mask,
            )
        )
        dist_km, azimuth = compute_decoupling_vector(
            lat_core, lon_core, lat_cent, lon_cent
        )
        p_pat = compute_patagonia_box_pressure(field_mean, lats, lons)

        row_values = {
            "p_max": p_max,
            "lat_core": lat_core,
            "lon_core": lon_core,
            "lat_centroid": lat_cent,
            "lon_centroid": lon_cent,
            "area_1020": a_1020,
            "vol_integral": i_vol,
            "h_eff": h_eff,
            "dist_decoupling_km": dist_km,
            "azimuth_deg": azimuth,
            "p_patagonia": p_pat,
        }
        for output_key in CLIMATOLOGY_COLUMNS:
            value = row_values[output_key]
            if value is None or not np.isfinite(value):
                values_by_key[output_key].append(None)
            else:
                values_by_key[output_key].append(round(float(value), 4))

    for output_key, values in values_by_key.items():
        _validate_physical_range(output_key, values)
        monthly[output_key] = values

    monthly["metadata"] = {
        "source": "NetCDF ERA5 crudos (campos medios mensuales)",
        "institution": "Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)",
        "period": f"{start_year}-01-01/{end_year}-12-31",
        "start_year": int(start_year),
        "end_year": int(end_year),
        "n_days": int(
            (
                datetime.date(int(end_year), 12, 31)
                - datetime.date(int(start_year), 1, 1)
            ).days + 1
        ),
        "generated_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "source_columns": CLIMATOLOGY_COLUMNS,
        "circular_azimuth": True,
        "version": "6.0",
        "algorithm_version": ALGORITHM_VERSION,
        "climatology_method": "field_monthly",
        "metric_field": "raw_mslp_not_smoothed",
        "domain_version": "extendido_v54",
        "domain": {
            "lat_north": TRACK_LAT_NORTH,
            "lat_south": TRACK_LAT_SOUTH,
            "lon_west": TRACK_LON_WEST,
            "lon_east": TRACK_LON_EAST,
        },
    }
    return monthly


def discover_period_netcdf(input_dir, start_year=DEFAULT_START_YEAR,
                           end_year=DEFAULT_END_YEAR):
    """
    Lista los NetCDF anuales del período climatológico, ordenados por año.
    """
    import glob
    import os
    import re

    pattern = os.path.join(input_dir, "era5_mslp_pacifico_*.nc")
    annual = re.compile(r"^era5_mslp_pacifico_(\d{4})\.nc$")
    files = []
    for path in sorted(glob.glob(pattern)):
        match = annual.fullmatch(os.path.basename(path))
        if not match:
            continue
        year = int(match.group(1))
        if start_year <= year <= end_year:
            files.append((year, path))
    return [path for _, path in sorted(files)]


def compute_field_monthly_climatology(input_dir, start_year=DEFAULT_START_YEAR,
                                      end_year=DEFAULT_END_YEAR):
    """
    Agrupa los NetCDF crudos 1994-2023 en medias mensuales por año y calcula
    las métricas sobre el campo medio mensual equiponderado entre años.
    """
    import xarray as xr

    files = discover_period_netcdf(input_dir, start_year, end_year)
    if not files:
        raise FileNotFoundError(
            f"No hay NetCDF anuales entre {start_year} y {end_year} en {input_dir}."
        )

    monthly_fields = {month: [] for month in range(1, 13)}
    lats = None
    lons = None

    for path in files:
        with xr.open_dataset(path) as ds:
            dim = "valid_time" if "valid_time" in ds.dims else "time"
            sub = ds["msl"].sel(
                latitude=slice(TRACK_LAT_NORTH, TRACK_LAT_SOUTH),
                longitude=slice(TRACK_LON_WEST, TRACK_LON_EAST),
            )
            if lats is None:
                lats = sub["latitude"].values
                lons = sub["longitude"].values
            monthly = (sub / 100.0).resample({dim: "1MS"}).mean(dim=dim).compute()
            for timestamp in monthly[dim].values:
                fecha = pd.Timestamp(timestamp)
                if not (start_year <= fecha.year <= end_year):
                    continue
                field = monthly.sel({dim: timestamp}).values
                if not np.any(np.isfinite(field)):
                    continue
                monthly_fields[fecha.month].append(np.asarray(field, dtype=float))

    return build_field_climatology_document(
        monthly_fields, lats, lons, start_year, end_year
    )


def _validate_physical_range(key, values):
    """
    Verifica que todos los valores mensuales estén dentro del rango físico.
    """
    low, high = PHYSICAL_RANGES[key]
    for index, value in enumerate(values, start=1):
        if value is None:
            continue
        if not np.isfinite(value) or value < low or value > high:
            raise ValueError(
                f"Valor climatológico fuera de rango para {key} en mes {index}: "
                f"{value} no pertenece a [{low}, {high}]."
            )


def load_wmo_climatology(path=None):
    """
    Carga la climatología mensual OMM 1994-2023 desde su JSON canónico.
    Falla de forma explícita si el archivo no existe o está incompleto.
    """
    if path is None:
        path = resolve_project_path(DEFAULT_OUTPUT)
    path = Path(path)

    if not path.exists():
        raise FileNotFoundError(
            f"No se encontró la climatología OMM en {path}. "
            "Genérala con: ./venv/bin/python pipeline/compute_climatology.py "
            "--start-year 1994 --end-year 2023"
        )

    with open(path, "r", encoding="utf-8") as handle:
        climatology = json.load(handle)

    required = ["months"] + list(CLIMATOLOGY_COLUMNS.keys())
    missing = [key for key in required if key not in climatology]
    if missing:
        raise KeyError(
            f"Climatología incompleta en {path}; faltan claves: {', '.join(missing)}"
        )
    if len(climatology["months"]) != 12:
        raise ValueError(f"La climatología de {path} no contiene 12 meses.")

    metadata = climatology.get("metadata") or {}
    stored_version = metadata.get("algorithm_version")
    if stored_version is None:
        print(
            f"[AVISO] La climatología de {path} no declara algorithm_version. "
            "Regenérala con --method field para sellar la versión vigente."
        )
    elif stored_version != ALGORITHM_VERSION:
        print(
            f"[AVISO] La climatología de {path} pertenece a {stored_version}; "
            f"la versión vigente es {ALGORITHM_VERSION}."
        )

    _validate_climatology_domain(climatology, path)

    return climatology


def _validate_climatology_domain(climatology, path):
    """
    Verifica que la climatología se haya calculado con el dominio operativo
    vigente (AGENTS.md §3.1). Una climatología de un dominio anterior alteraría
    los rangos físicos y la coherencia de las anomalías publicadas.
    """
    metadata = climatology.get("metadata") or {}
    domain = metadata.get("domain")
    expected = {
        "lat_north": TRACK_LAT_NORTH,
        "lat_south": TRACK_LAT_SOUTH,
        "lon_west": TRACK_LON_WEST,
        "lon_east": TRACK_LON_EAST,
    }

    if domain is None:
        print(
            f"[AVISO] La climatología de {path} no declara 'metadata.domain'; "
            "se asume el dominio vigente. Regenérela con: "
            "./venv/bin/python pipeline/compute_climatology.py "
            "--start-year 1994 --end-year 2023"
        )
        return

    normalized = {}
    for key, expected_value in expected.items():
        try:
            normalized[key] = float(domain.get(key))
        except (TypeError, ValueError):
            normalized[key] = None

    if normalized != {key: float(value) for key, value in expected.items()}:
        raise ValueError(
            f"Climatología generada con otro dominio en {path}: {normalized}. "
            f"El dominio vigente es {expected}. Regenérela con "
            "./venv/bin/python pipeline/compute_climatology.py "
            "--start-year 1994 --end-year 2023"
        )


def generate_doy_climatology_series(dates_list, climatology=None):
    """
    Interpolación estacional de las medias mensuales OMM 1994-2023.

    Genera interpoladores continuos por día del año (DOY) a partir de la
    climatología mensual cargada desde su JSON canónico. No promedia métricas
    diarias: interpola las 12 medias mensuales calculadas sobre campos crudos.

    El acimut se interpola de forma circular sobre sus componentes seno/coseno
    para evitar discontinuidades entre 359° y 0°.
    """
    if climatology is None:
        climatology = load_wmo_climatology()

    # Puntos medios aproximados de cada mes expresados como día del año
    mid_month_doy = np.array([15, 45, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349])

    # Envolver para interpolación periódica circular
    doy_extended = np.concatenate([mid_month_doy - 365, mid_month_doy, mid_month_doy + 365])

    clim_interpolators = {}
    for var in ["p_max", "lat_core", "lon_core", "lat_centroid", "lon_centroid",
                "area_1020", "vol_integral", "h_eff", "dist_decoupling_km", "azimuth_deg", "p_patagonia"]:
        vals = np.asarray(climatology[var], dtype=float)
        if vals.size != 12 or not np.all(np.isfinite(vals)):
            raise ValueError(f"La climatología mensual de '{var}' debe tener 12 valores finitos.")

        if var == "azimuth_deg":
            # Interpolación circular sobre componentes seno/coseno
            sin_interp = interp1d(
                doy_extended,
                np.concatenate([np.sin(np.radians(vals))] * 3),
                kind="cubic",
            )
            cos_interp = interp1d(
                doy_extended,
                np.concatenate([np.cos(np.radians(vals))] * 3),
                kind="cubic",
            )
            clim_interpolators[var] = (
                lambda doy, si=sin_interp, ci=cos_interp:
                (np.degrees(np.arctan2(si(doy), ci(doy))) + 360.0) % 360.0
            )
        else:
            vals_extended = np.concatenate([vals, vals, vals])
            clim_interpolators[var] = interp1d(doy_extended, vals_extended, kind="cubic")

    return clim_interpolators


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Calcula la Climatología Normal OMM 1994-2023. Por defecto usa el "
            "método 'field': promedia campos mensuales crudos y calcula las "
            "métricas sobre cada campo medio mensual."
        )
    )
    parser.add_argument(
        "--method", choices=("field", "daily"), default="field",
        help="'field' (norma V6, campos crudos mensuales) o 'daily' (legado).",
    )
    parser.add_argument("--input-dir", type=str,
                        default="data/raw/mean_sea_level_pressure",
                        help="Directorio con los NetCDF ERA5 para --method field.")
    parser.add_argument("--cache-csv", type=str,
                        default="data/processed/era5_daily_aps_metrics.csv",
                        help="Caché diario ERA5 de entrada para --method daily.")
    parser.add_argument("--output", type=str, default=DEFAULT_OUTPUT,
                        help="Ruta del JSON climatológico de salida.")
    parser.add_argument("--start-year", type=int, default=DEFAULT_START_YEAR,
                        help="Primer año del período climatológico (por defecto 1994).")
    parser.add_argument("--end-year", type=int, default=DEFAULT_END_YEAR,
                        help="Último año del período climatológico (por defecto 2023).")
    args = parser.parse_args()

    output_path = resolve_project_path(args.output)

    if args.method == "field":
        input_dir = resolve_project_path(args.input_dir)
        climatology = compute_field_monthly_climatology(
            input_dir, args.start_year, args.end_year
        )
    else:
        cache_path = resolve_project_path(args.cache_csv)
        if not cache_path.exists():
            print(f"[ERROR] No se encontró el caché ERA5 en {cache_path}.")
            sys.exit(1)
        df = pd.read_csv(cache_path)
        climatology = compute_monthly_climatology(
            df, args.start_year, args.end_year
        )

    atomic_json_dump(climatology, output_path, indent=2, ensure_ascii=False)

    print(
        f"✅ [CLIMATOLOGÍA {args.method}] Normal OMM "
        f"{args.start_year}-{args.end_year} "
        f"({climatology['metadata']['n_days']} días) guardada en {output_path}"
    )


if __name__ == "__main__":
    main()
