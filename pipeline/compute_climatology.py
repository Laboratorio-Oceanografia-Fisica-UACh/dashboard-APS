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
import calendar
import datetime
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats as scipy_stats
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

# Ventana móvil circular (días) para la climatología diaria metric-first.
DEFAULT_DAILY_WINDOW_DAYS = 15

# Métricas escalares agregadas metric-first.
METRIC_SERIES_COLUMNS = [
    "p_max_fit", "area_1020", "vol_integral", "h_eff",
    "lat_core", "lon_core", "lat_centroid", "lon_centroid",
    "dist_decoupling_km", "p_patagonia", "azimuth_deg",
]

# Variables publicadas en la matriz de correlaciones (celda 21 del cuaderno).
ANALYSIS_VARIABLES = [
    "p_max_fit", "area_1020", "vol_integral", "h_eff",
    "dist_decoupling_km", "lat_core", "lon_core", "p_patagonia",
]

# Identificadores canónicos de régimen sinóptico (AGENTS.md §3.6).
REGIME_IDS = ["symmetric", "coastal", "blocking", "oceanic"]

# Pares clave para el ciclo mensual de correlación.
MONTHLY_CORRELATION_PAIRS = {
    "p_max_vs_area": ("p_max_fit", "area_1020"),
    "p_max_vs_vol": ("p_max_fit", "vol_integral"),
    "area_vs_vol": ("area_1020", "vol_integral"),
    "p_max_vs_dnc": ("p_max_fit", "dist_decoupling_km"),
    "lat_core_vs_patagonia": ("lat_core", "p_patagonia"),
}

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


# ============================================================================
# Agregación metric-first (media de estados sinópticos diarios)
# ============================================================================
#
# La climatología ``field_monthly`` (campos medios mensuales) se conserva
# exclusivamente para los mapas 2D y el panel ROI, donde se compara campo
# contra campo. Para toda métrica escalar (KPIs, series, tablas y validación)
# se usa esta agregación metric-first: primero se calculan las métricas por
# día y luego se promedian. Esto evita el sesgo de promediar campos espaciales
# antes de localizar el núcleo.



def _num_or_none(value, digits=4):
    """Convierte un escalar en float redondeado o None si no es finito."""
    if value is None:
        return None
    try:
        numeric = float(value)
    except (TypeError, ValueError):
        return None
    if not np.isfinite(numeric):
        return None
    return round(numeric, digits)


def _finite_array(values):
    """Devuelve un arreglo float solo con valores finitos."""
    try:
        arr = np.asarray(pd.to_numeric(pd.Series(values), errors="coerce"), dtype=float)
    except (TypeError, ValueError):
        return np.array([], dtype=float)
    return arr[np.isfinite(arr)]


def _circular_std_deg(values):
    """
    Desviación estándar circular en grados: sqrt(-2 ln R), con R la longitud
    resultante media. Retorna None si no hay dispersión calculable.
    """
    arr = _finite_array(values)
    if arr.size < 2:
        return None
    radians = np.radians(arr)
    resultant = float(np.hypot(np.mean(np.sin(radians)), np.mean(np.cos(radians))))
    if not np.isfinite(resultant) or resultant <= 0.0:
        return None
    return float(np.degrees(np.sqrt(-2.0 * np.log(min(resultant, 1.0)))))


def classify_regime(dist_km, azimuth_deg):
    """
    Clasifica el régimen sinóptico del par dinámico (AGENTS.md §3.6).

    Identificadores canónicos: ``symmetric``, ``coastal``, ``blocking``,
    ``oceanic`` y ``unknown`` cuando falta el dato.
    """
    try:
        distance = float(dist_km)
    except (TypeError, ValueError):
        return "unknown"
    if not np.isfinite(distance):
        return "unknown"
    if distance < 300.0:
        return "symmetric"
    try:
        azimuth = float(azimuth_deg)
    except (TypeError, ValueError):
        return "unknown"
    if not np.isfinite(azimuth):
        return "unknown"
    azimuth = azimuth % 360.0
    if 30.0 <= azimuth < 120.0:
        return "coastal"
    if 120.0 <= azimuth < 210.0:
        return "blocking"
    return "oceanic"


def _aggregate_scalar(series, column):
    """Media aritmética (circular para el acimut) de una serie de valores."""
    if column == "azimuth_deg":
        return circular_mean_deg(series)
    arr = _finite_array(series)
    if arr.size == 0:
        return None
    return float(np.mean(arr))


def _aggregate_std(series, column):
    """Desviación estándar (circular para el acimut) de una serie de valores."""
    if column == "azimuth_deg":
        return _circular_std_deg(series)
    arr = _finite_array(series)
    if arr.size < 2:
        return None
    return float(np.std(arr, ddof=1))


def _prepare_metrics_frame(df):
    """
    Normaliza el caché diario y agrega columnas de calendario y régimen.

    ``doy365`` es el día ordinal en un año no bisiesto (1–365); el 29 de
    febrero queda como NaN y se interpola después en la climatología diaria.
    """
    base_columns = ["date", "year", "month", "day", "mmdd", "doy365", "regime"]
    if df is None or len(df) == 0:
        return pd.DataFrame(columns=base_columns + METRIC_SERIES_COLUMNS)

    out = df.copy()
    out["date"] = pd.to_datetime(out["date"], errors="coerce")
    out = out.loc[out["date"].notna()].copy()

    for column in METRIC_SERIES_COLUMNS:
        if column not in out.columns:
            out[column] = np.nan
        out[column] = pd.to_numeric(out[column], errors="coerce")

    out = out.sort_values("date").reset_index(drop=True)
    out["year"] = out["date"].dt.year
    out["month"] = out["date"].dt.month
    out["day"] = out["date"].dt.day
    out["mmdd"] = out["date"].dt.strftime("%m-%d")

    ordinal_map = {}
    for month in range(1, 13):
        for day in range(1, calendar.monthrange(2001, month)[1] + 1):
            ordinal_map[(month, day)] = pd.Timestamp(
                year=2001, month=month, day=day
            ).dayofyear
    out["doy365"] = [
        ordinal_map.get((month, day))
        for month, day in zip(out["month"], out["day"])
    ]
    out["regime"] = [
        classify_regime(distance, azimuth)
        for distance, azimuth in zip(
            out["dist_decoupling_km"], out["azimuth_deg"]
        )
    ]
    return out


def compute_monthly_metric_series_frame(df):
    """
    Agrega el caché diario a estados mensuales metric-first.

    Columnas: ``year``, ``month``, ``ym``, ``n_days`` y las 11 métricas.
    """
    prepared = _prepare_metrics_frame(df)
    columns = ["year", "month", "ym", "n_days"] + METRIC_SERIES_COLUMNS
    if prepared.empty:
        return pd.DataFrame(columns=columns)

    rows = []
    for (year, month), group in prepared.groupby(["year", "month"], sort=True):
        row = {
            "year": int(year),
            "month": int(month),
            "ym": f"{int(year):04d}-{int(month):02d}",
            "n_days": int(len(group)),
        }
        for column in METRIC_SERIES_COLUMNS:
            row[column] = _aggregate_scalar(group[column], column)
        rows.append(row)
    return pd.DataFrame(rows, columns=columns)


def compute_daily_metric_climatology(df, start_year=DEFAULT_START_YEAR,
                                     end_year=DEFAULT_END_YEAR,
                                     window_days=DEFAULT_DAILY_WINDOW_DAYS):
    """
    Climatología diaria suavizada metric-first con ventana circular centrada.

    Para cada día calendario (``MM-DD``) promedia las métricas diarias de una
    ventana de ``window_days`` días (± 7 por defecto) sobre los 30 años de la
    Normal OMM. El 29 de febrero se interpola entre el 28 de febrero y el 1 de
    marzo. El acimut usa media y dispersión circulares.
    """
    period = filter_period(df, start_year, end_year)
    prepared = _prepare_metrics_frame(period)
    prepared = prepared.loc[prepared["doy365"].notna()].copy()
    if prepared.empty:
        raise ValueError(
            f"Sin datos diarios entre {start_year} y {end_year} para la "
            "climatología metric-first."
        )

    is_leap_day = (prepared["month"] == 2) & (prepared["day"] == 29)
    base = prepared.loc[~is_leap_day].copy()
    groups = {
        int(day): group for day, group in base.groupby("doy365", sort=True)
    }

    half = max(int(window_days) // 2, 0)
    stats_by_doy = {}
    for day in range(1, 366):
        window = [((day - 1 + offset) % 365) + 1
                  for offset in range(-half, half + 1)]
        frames = [groups[index] for index in window if index in groups]
        subset = pd.concat(frames, ignore_index=True) if frames else base.iloc[0:0]
        stats_by_doy[day] = {
            column: (
                _aggregate_scalar(subset[column], column) if len(subset) else None,
                _aggregate_std(subset[column], column) if len(subset) else None,
            )
            for column in METRIC_SERIES_COLUMNS
        }

    mmdd_order = []
    for month in range(1, 13):
        # Se usa un año bisiesto para incluir el 29 de febrero en el calendario;
        # su valor se interpola entre el 28 de febrero y el 1 de marzo.
        for day in range(1, calendar.monthrange(2000, month)[1] + 1):
            mmdd_order.append(f"{month:02d}-{day:02d}")

    document = {
        "mmdd": mmdd_order,
        "window_days": int(window_days),
        "start_year": int(start_year),
        "end_year": int(end_year),
        "method": "metric_first_daily_mean",
    }

    for column in METRIC_SERIES_COLUMNS:
        means = []
        stds = []
        for mmdd in mmdd_order:
            month, day = (int(part) for part in mmdd.split("-"))
            if (month, day) == (2, 29):
                feb28 = stats_by_doy.get(59, {}).get(column, (None, None))
                mar01 = stats_by_doy.get(60, {}).get(column, (None, None))
                if column == "azimuth_deg":
                    pair = [value for value in (feb28[0], mar01[0])
                            if value is not None]
                    means.append(circular_mean_deg(pair) if pair else None)
                else:
                    pair = [value for value in (feb28[0], mar01[0])
                            if value is not None]
                    means.append(float(np.mean(pair)) if pair else None)
                std_pair = [value for value in (feb28[1], mar01[1])
                            if value is not None]
                stds.append(float(np.mean(std_pair)) if std_pair else None)
            else:
                ordinal = pd.Timestamp(
                    year=2001, month=month, day=day
                ).dayofyear
                stats = stats_by_doy.get(ordinal, {}).get(column, (None, None))
                means.append(stats[0])
                stds.append(stats[1])
        document[f"{column}_mean"] = [_num_or_none(value, 4) for value in means]
        document[f"{column}_std"] = [_num_or_none(value, 4) for value in stds]

    return document


def compute_monthly_metric_climatology(df, start_year=DEFAULT_START_YEAR,
                                       end_year=DEFAULT_END_YEAR):
    """
    Climatología mensual metric-first 1994–2023.

    Publica media, desviación estándar, mínimo y máximo históricos (con año)
    para los 12 meses del año.
    """
    period = filter_period(df, start_year, end_year)
    prepared = _prepare_metrics_frame(period)
    if prepared.empty:
        raise ValueError(
            f"Sin datos diarios entre {start_year} y {end_year} para la "
            "climatología mensual metric-first."
        )

    months = list(range(1, 13))
    document = {
        "months": months,
        "start_year": int(start_year),
        "end_year": int(end_year),
        "method": "metric_first_monthly",
    }

    for column in METRIC_SERIES_COLUMNS:
        means, stds, mins, min_years, maxs, max_years = [], [], [], [], [], []
        for month in months:
            group = prepared.loc[prepared["month"] == month]
            means.append(_num_or_none(_aggregate_scalar(group[column], column)))
            stds.append(_num_or_none(_aggregate_std(group[column], column)))
            if column == "azimuth_deg":
                mins.append(None)
                min_years.append(None)
                maxs.append(None)
                max_years.append(None)
                continue
            valid = group[["year", column]].dropna()
            if valid.empty:
                mins.append(None)
                min_years.append(None)
                maxs.append(None)
                max_years.append(None)
            else:
                min_index = valid[column].idxmin()
                max_index = valid[column].idxmax()
                mins.append(_num_or_none(valid.loc[min_index, column]))
                min_years.append(int(valid.loc[min_index, "year"]))
                maxs.append(_num_or_none(valid.loc[max_index, column]))
                max_years.append(int(valid.loc[max_index, "year"]))
        document[column] = {
            "mean": means,
            "std": stds,
            "min": mins,
            "min_year": min_years,
            "max": maxs,
            "max_year": max_years,
        }
    return document


def _regime_shares(group):
    """Porcentaje de días en cada régimen sinóptico (0–100)."""
    total = len(group)
    counts = {regime: 0 for regime in REGIME_IDS}
    for regime in group["regime"]:
        if regime in counts:
            counts[regime] += 1
    if total == 0:
        return {regime: None for regime in REGIME_IDS}, "unknown"
    shares = {
        regime: round(100.0 * counts[regime] / total, 2)
        for regime in REGIME_IDS
    }
    dominant = max(counts, key=counts.get) if any(counts.values()) else "unknown"
    return shares, dominant


def build_metric_first_monthly_series(prepared, monthly_climatology):
    """
    Serie mensual operativa: promedio de estados sinópticos diarios.

    Incluye anomalías frente a la normal mensual metric-first, distribución de
    regímenes y régimen dominante.
    """
    rows = []
    for (year, month), group in prepared.groupby(["year", "month"], sort=True):
        record = {
            "ym": f"{int(year):04d}-{int(month):02d}",
            "year": int(year),
            "month": int(month),
            "n_days": int(len(group)),
        }
        for column in METRIC_SERIES_COLUMNS:
            value = _aggregate_scalar(group[column], column)
            digits = 3 if column in ("p_max_fit", "h_eff", "p_patagonia") else 4
            record[column] = _num_or_none(value, digits)
            if column != "azimuth_deg":
                baseline = None
                try:
                    baseline = monthly_climatology[column]["mean"][int(month) - 1]
                except (KeyError, IndexError, TypeError):
                    baseline = None
                if value is not None and baseline is not None:
                    record[f"anom_{column}"] = _num_or_none(
                        float(value) - float(baseline), digits
                    )
                else:
                    record[f"anom_{column}"] = None
        shares, dominant = _regime_shares(group)
        record["regime_shares"] = shares
        record["dominant_regime"] = dominant
        rows.append(record)
    return rows


def build_metric_first_annual_series(prepared, monthly_climatology):
    """Serie anual: media de estados sinópticos diarios por año."""
    overall = {}
    for column in METRIC_SERIES_COLUMNS:
        if column == "azimuth_deg":
            overall[column] = circular_mean_deg(monthly_climatology[column]["mean"])
        else:
            values = [
                value for value in monthly_climatology[column]["mean"]
                if value is not None
            ]
            overall[column] = float(np.mean(values)) if values else None

    rows = []
    for year, group in prepared.groupby("year", sort=True):
        n_days = int(len(group))
        record = {
            "year": int(year),
            "n_days": n_days,
            "is_partial": bool(n_days < 360),
        }
        for column in METRIC_SERIES_COLUMNS:
            value = _aggregate_scalar(group[column], column)
            digits = 3 if column in ("p_max_fit", "h_eff", "p_patagonia") else 4
            record[column] = _num_or_none(value, digits)
            if column != "azimuth_deg":
                baseline = overall.get(column)
                if value is not None and baseline is not None:
                    record[f"anom_{column}"] = _num_or_none(
                        float(value) - float(baseline), digits
                    )
                else:
                    record[f"anom_{column}"] = None
        shares, dominant = _regime_shares(group)
        record["regime_shares"] = shares
        record["dominant_regime"] = dominant
        rows.append(record)
    return rows


def compute_annual_trends(annual_series, min_year=DEFAULT_START_YEAR,
                          min_days=360):
    """
    Tendencias lineales OLS sobre años completos (n_days >= 360).

    Excluye automáticamente el año en curso parcial para no sesgar la pendiente
    decadal.
    """
    complete = [
        row for row in annual_series
        if int(row.get("year", 0)) >= int(min_year)
        and not row.get("is_partial", False)
        and int(row.get("n_days", 0)) >= int(min_days)
    ]
    end_year = max((int(row["year"]) for row in complete), default=None)
    metrics = {}
    for column in METRIC_SERIES_COLUMNS:
        if column == "azimuth_deg":
            continue
        xs, ys = [], []
        for row in complete:
            value = row.get(column)
            if value is None:
                continue
            xs.append(int(row["year"]))
            ys.append(float(value))
        if len(xs) >= 3 and len(set(xs)) >= 3:
            regression = scipy_stats.linregress(xs, ys)
            metrics[column] = {
                "slope_per_decade": _num_or_none(regression.slope * 10.0, 4),
                "intercept": _num_or_none(regression.intercept, 4),
                "r_value": _num_or_none(regression.rvalue, 4),
                "r_squared": _num_or_none(regression.rvalue ** 2, 4),
                "p_value": _num_or_none(regression.pvalue, 6),
                "n_years": len(xs),
            }
        else:
            metrics[column] = None
    return {
        "start_year": int(min_year),
        "end_year": end_year,
        "min_days_complete": int(min_days),
        "n_years": len(complete),
        "metrics": metrics,
    }


def compute_metric_correlations(prepared, min_year=DEFAULT_START_YEAR):
    """
    Matriz global y ciclos mensuales de correlación de Pearson (celda 21).
    """
    daily = prepared.loc[prepared["year"] >= int(min_year)]
    variables = ANALYSIS_VARIABLES

    def _pair_stats(frame, first, second):
        if first == second:
            values = frame[first].dropna()
            return 1.0, 0.0, int(len(values))
        pair = frame[[first, second]].dropna()
        if len(pair) < 3:
            return None, None, int(len(pair))
        if pair[first].nunique() < 2 or pair[second].nunique() < 2:
            return None, None, int(len(pair))
        correlation, p_value = scipy_stats.pearsonr(pair[first], pair[second])
        return _num_or_none(correlation, 4), _num_or_none(p_value, 6), int(len(pair))

    r_matrix, p_matrix = [], []
    for first in variables:
        row_r, row_p = [], []
        for second in variables:
            correlation, p_value, _ = _pair_stats(daily, first, second)
            row_r.append(correlation)
            row_p.append(p_value)
        r_matrix.append(row_r)
        p_matrix.append(row_p)

    complete_rows = daily[variables].dropna()
    monthly_cycles = {}
    for name, (first, second) in MONTHLY_CORRELATION_PAIRS.items():
        cycle_r, cycle_p, cycle_n = [], [], []
        for month in range(1, 13):
            subset = daily.loc[daily["month"] == month]
            correlation, p_value, n_pairs = _pair_stats(subset, first, second)
            cycle_r.append(correlation)
            cycle_p.append(p_value)
            cycle_n.append(n_pairs)
        monthly_cycles[name] = {
            "variables": [first, second],
            "r": cycle_r,
            "p": cycle_p,
            "n": cycle_n,
        }

    return {
        "variables": variables,
        "global_matrix": {
            "r": r_matrix,
            "p": p_matrix,
            "n": int(len(complete_rows)),
        },
        "monthly_cycles": monthly_cycles,
    }


def compute_metric_extremes(prepared, top_n=10):
    """Ranking de eventos extremos diarios por métrica."""
    extremes = {}
    specs = {
        "p_max_fit": 2,
        "area_1020": 2,
        "vol_integral": 1,
        "dist_decoupling_km": 1,
    }
    for column, digits in specs.items():
        subset = prepared.dropna(subset=[column]).sort_values(
            column, ascending=False
        ).head(int(top_n))
        rows = []
        for _, record in subset.iterrows():
            rows.append({
                "date": record["date"].strftime("%Y-%m-%d"),
                "value": _num_or_none(record[column], digits),
                "lat_core": _num_or_none(record.get("lat_core"), 2),
                "lon_core": _num_or_none(record.get("lon_core"), 2),
                "lat_centroid": _num_or_none(record.get("lat_centroid"), 2),
                "lon_centroid": _num_or_none(record.get("lon_centroid"), 2),
                "dist_decoupling_km": _num_or_none(
                    record.get("dist_decoupling_km"), 1
                ),
                "regime": record.get("regime", "unknown"),
            })
        extremes[f"{column}_top10"] = rows
    return extremes


def _build_coverage(prepared):
    """Resumen de cobertura temporal y brechas del caché publicado."""
    if prepared.empty:
        return {
            "start_date": None, "end_date": None, "n_days": 0, "n_months": 0,
            "missing_dates": [], "missing_dates_count": 0,
            "last_complete_month": None,
        }

    dates = prepared["date"].dt.normalize().drop_duplicates().sort_values()
    start = dates.iloc[0]
    end = dates.iloc[-1]
    expected = pd.date_range(start, end, freq="D")
    present = set(dates)
    missing = [timestamp for timestamp in expected if timestamp not in present]

    year_month = prepared["date"].dt.strftime("%Y-%m").value_counts()
    last_complete = None
    for period, count in year_month.sort_index(ascending=False).items():
        year, month = (int(part) for part in period.split("-"))
        if int(count) >= calendar.monthrange(year, month)[1]:
            last_complete = period
            break

    return {
        "start_date": start.strftime("%Y-%m-%d"),
        "end_date": end.strftime("%Y-%m-%d"),
        "n_days": int(len(dates)),
        "n_months": int(prepared["date"].dt.strftime("%Y-%m").nunique()),
        "missing_dates": [timestamp.strftime("%Y-%m-%d") for timestamp in missing[:200]],
        "missing_dates_count": int(len(missing)),
        "last_complete_month": last_complete,
    }


def build_metric_first_analysis(df, baseline_start_year=DEFAULT_START_YEAR,
                                baseline_end_year=DEFAULT_END_YEAR,
                                coverage_frame=None, forecast_block=None,
                                climatology_frame=None):
    """
    Construye el documento ``aps_analysis.json`` (metric-first) por modelo.

    ``df`` es la serie publicada (ventana activa). ``climatology_frame`` permite
    calcular la Normal OMM 1994–2023 desde el caché completo aunque la ventana
    activa empiece después de 1994. ``coverage_frame`` reporta la cobertura de
    la ventana publicada. ``forecast_block`` declara la presencia del modelo
    operativo GFS, que se superpone solo en su ventana.
    """
    prepared = _prepare_metrics_frame(df)
    if prepared.empty:
        raise ValueError(
            "El caché diario está vacío; no se puede construir aps_analysis.json."
        )

    climatology_source = df if climatology_frame is None else climatology_frame
    daily_climatology = compute_daily_metric_climatology(
        climatology_source, baseline_start_year, baseline_end_year
    )
    monthly_climatology = compute_monthly_metric_climatology(
        climatology_source, baseline_start_year, baseline_end_year
    )
    monthly_series = build_metric_first_monthly_series(
        prepared, monthly_climatology
    )
    annual_series = build_metric_first_annual_series(
        prepared, monthly_climatology
    )
    trends = compute_annual_trends(annual_series, baseline_start_year)
    correlations = compute_metric_correlations(prepared, baseline_start_year)
    extremes = compute_metric_extremes(prepared)

    era5_model = {
        "id": "era5_reanalysis",
        "name": "ERA5 Reanálisis",
        "agency": "ECMWF (Europa)",
        "is_forecast": False,
        "daily_climatology_15d": daily_climatology,
        "monthly_climatology": monthly_climatology,
        "monthly_series": monthly_series,
        "annual_series": annual_series,
        "trends_1994_last_full_year": trends,
        "correlations": correlations,
        "extremes": extremes,
    }

    models = {"era5_reanalysis": era5_model}
    if forecast_block:
        models["noaa_gfs_forecast"] = {
            "id": "noaa_gfs_forecast",
            "name": "NOAA GFS Pronóstico",
            "agency": "NOAA (EE.UU.)",
            "is_forecast": True,
            "daily_climatology_15d": None,
            "monthly_climatology": None,
            "monthly_series": [],
            "annual_series": [],
            "trends_1994_last_full_year": None,
            "correlations": None,
            "extremes": None,
        }

    coverage_prepared = (
        _prepare_metrics_frame(coverage_frame)
        if coverage_frame is not None else prepared
    )
    coverage = _build_coverage(coverage_prepared)

    metadata = {
        "project": "Observatorio Científico del Anticiclón del Pacífico Sur (APS)",
        "institution": (
            "Laboratorio de Oceanografía Física (LOFA) - "
            "Universidad Austral de Chile (UACh)"
        ),
        "algorithm_version": ALGORITHM_VERSION,
        "wmo_baseline": f"{int(baseline_start_year)}-{int(baseline_end_year)}",
        "aggregation_method": "metric_first_daily_mean",
        "monthly_aggregation_label": (
            "Promedio mensual de estados sinópticos diarios (metric-first)"
        ),
        "daily_smoothing_window_days": DEFAULT_DAILY_WINDOW_DAYS,
        "generated_at_utc": datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat(),
        "coverage": coverage,
    }

    return {"metadata": metadata, "models": models}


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
