#!/usr/bin/env python3
"""
Exportación diaria de campos 2D reales de presión marina para el cliente web.

Laboratorio de Oceanografía Física (LOFA) - Instituto de Ciencias Marinas y
Limnológicas (ICML) - Universidad Austral de Chile (UACh).
Licencia: GNU AGPLv3.

Este módulo NO modela ni sintetiza isóbaras: cada documento publicado es el
promedio diario del campo MSL real contenido en un NetCDF de ERA5, muestreado
en el dominio físico del APS. El trazado de contornos lo realiza el cliente
con Marching Squares sobre esos datos (web/js/maps.js).

Criterio de resolución (opción híbrida):
- Ventana operativa reciente (``--recent-days``): 0.5°, 93x121 celdas.
- Resto del histórico: 1.0°, 47x61 celdas.

Un backfill reducido jamás degrada una rejilla completa ya publicada, porque
``export_grid_documents`` conserva la de mayor resolución salvo ``--force``.
"""

import argparse
import datetime
import glob
import os
import re
import sys
from pathlib import Path

import numpy as np

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from pipeline.aps_metrics import (
    TRACK_LAT_NORTH,
    TRACK_LAT_SOUTH,
    TRACK_LON_WEST,
    TRACK_LON_EAST,
)
from pipeline.file_utils import is_nonempty_file
from pipeline.grid_export import (
    build_grid_document,
    export_grid_documents,
    prune_grids_before,
)
from pipeline.paths import resolve_project_path
from pipeline.spatial_geometry import (
    download_and_load_natural_earth_10m,
    generate_ocean_mask_10m,
    normalized_convolution_ocean,
)

# Paso de muestreo en celdas nativas de 0.25° del producto ERA5.
FULL_STRIDE = 2   # 0.5° -> 93x121
HISTORICAL_STRIDE = 4  # 1.0° -> 47x61

ANNUAL_NAME = re.compile(r"^era5_mslp_pacifico_(\d{4})\.nc$")
MONTHLY_NAME = re.compile(r"^era5_mslp_pacifico_(\d{4})_(\d{2})\.nc$")


def discover_netcdf_files(input_dir, include_monthly=True):
    """
    Devuelve la lista ordenada de NetCDF ERA5 anuales (y mensuales, si se
    permiten) presentes en ``input_dir``. A diferencia del bucle de métricas,
    este exportador acepta ambos convenios de nomenclatura.
    """
    patron = os.path.join(resolve_project_path(input_dir), "era5_mslp_pacifico_*.nc")
    encontrados = []
    for ruta in sorted(glob.glob(patron)):
        nombre = os.path.basename(ruta)
        if not is_nonempty_file(ruta) or nombre.startswith(("#", ".")):
            continue
        if ANNUAL_NAME.match(nombre) or (include_monthly and MONTHLY_NAME.match(nombre)):
            encontrados.append(ruta)
    return encontrados


def scan_time_ranges(rutas):
    """
    Lee solo la coordenada temporal de cada NetCDF y devuelve
    ``(rangos, fecha_maxima)`` sin cargar el campo de presión.
    """
    import xarray as xr

    rangos = {}
    fecha_maxima = None
    for ruta in rutas:
        with xr.open_dataset(ruta) as ds:
            dim = "valid_time" if "valid_time" in ds.dims else "time"
            tiempos = np.atleast_1d(ds[dim].values)
            if tiempos.size == 0:
                continue
            inicio = str(tiempos[0])[:10]
            fin = str(tiempos[-1])[:10]
            rangos[ruta] = (inicio, fin)
            if fecha_maxima is None or fin > fecha_maxima:
                fecha_maxima = fin
    return rangos, fecha_maxima


def fecha_corte(fecha_maxima, recent_days):
    """
    Calcula la primera fecha de la ventana de resolución completa.
    ``recent_days <= 0`` desactiva la ventana y todo se publica a 1.0°.
    """
    if fecha_maxima is None or recent_days <= 0:
        return None
    ultima = datetime.date.fromisoformat(fecha_maxima)
    return (ultima - datetime.timedelta(days=recent_days - 1)).isoformat()


def stride_para_fecha(fecha, corte):
    """Resuelve el muestreo aplicable a una fecha real del dataset."""
    if corte is None:
        return HISTORICAL_STRIDE
    return FULL_STRIDE if fecha >= corte else HISTORICAL_STRIDE


def _prepare_ocean_grid_fields(ds_slice, land_union):
    """
    Calcula la máscara oceánica en la resolución nativa de 0.25° para que la
    convolución normalizada marina (sigma=1.0) se aplique sobre el mismo
    dominio físico (Pacífico abierto, NaN en tierra y al este de -70.5°W) que
    utiliza el motor V5.3 de métricas.
    """
    lats_full = ds_slice["latitude"].values
    lons_full = ds_slice["longitude"].values
    return generate_ocean_mask_10m(lats_full, lons_full, land_union)


def documentos_diarios(
    ruta, corte, fecha_inicio=None, fecha_fin=None, land_union=None, compact=True
):
    """
    Genera un documento de rejilla real por cada día del NetCDF.
    Aplica la máscara Natural Earth 10m y la convolución normalizada marina en
    resolución nativa antes de submuestrear a 0.5° o 1.0°, publicando null/65535
    sobre el continente y la Cordillera de los Andes.
    """
    import xarray as xr

    if land_union is None:
        land_union = download_and_load_natural_earth_10m()

    documentos = []
    with xr.open_dataset(ruta) as ds:
        dim = "valid_time" if "valid_time" in ds.dims else "time"
        sub = ds["msl"].sel(
            latitude=slice(TRACK_LAT_NORTH, TRACK_LAT_SOUTH),
            longitude=slice(TRACK_LON_WEST, TRACK_LON_EAST),
        )
        diario = (sub / 100.0).resample({dim: "1D"}).mean(dim=dim)
        ocean_mask_full = _prepare_ocean_grid_fields(sub, land_union)
        lats_full = sub["latitude"].values
        lons_full = sub["longitude"].values

        total = diario.sizes.get(dim, 0)
        for indice in range(total):
            paso = diario.isel({dim: indice})
            fecha = str(np.atleast_1d(paso[dim].values)[0])[:10]
            if fecha_inicio and fecha < fecha_inicio:
                continue
            if fecha_fin and fecha > fecha_fin:
                continue

            raw_full = np.asarray(paso.squeeze(drop=True).compute().values, dtype=float)
            if raw_full.ndim != 2:
                print(f"⚠️  {fecha}: dimensión inesperada {raw_full.shape}; se omite.")
                continue

            smoothed_full = normalized_convolution_ocean(
                raw_full, ocean_mask_full, sigma=1.0
            )
            stride = stride_para_fecha(fecha, corte)
            valores = smoothed_full[::stride, ::stride]
            lats_sub = lats_full[::stride]
            lons_sub = lons_full[::stride]

            if not np.any(np.isfinite(valores)):
                print(f"⚠️  {fecha}: campo no finito; se omite.")
                continue

            if compact:
                doc = build_grid_document(
                    model_id="era5_reanalysis",
                    date=fecha,
                    lats=lats_sub,
                    lons=lons_sub,
                    slp=valores,
                    anomaly=None,
                    forecast_hour=None,
                    anomaly_reference="domain_spatial_mean_client",
                    compact=True,
                )
            else:
                media = float(np.nanmean(valores))
                doc = build_grid_document(
                    model_id="era5_reanalysis",
                    date=fecha,
                    lats=lats_sub,
                    lons=lons_sub,
                    slp=valores,
                    anomaly=valores - media,
                    forecast_hour=None,
                    anomaly_reference="domain_spatial_mean",
                    compact=False,
                )
            documentos.append(doc)
    return documentos


def main():
    parser = argparse.ArgumentParser(
        description=(
            "Publica una rejilla 2D real por día a partir de NetCDF ERA5. "
            "No genera campos sintéticos ni interpola fechas ausentes."
        )
    )
    parser.add_argument(
        "--input-dir", default="data/raw/mean_sea_level_pressure",
        help="Directorio con los NetCDF de ERA5 (ruta relativa a PROJECT_ROOT).",
    )
    parser.add_argument(
        "--grids-dir", default="web/data/grids",
        help="Directorio destino de rejillas y manifiesto.",
    )
    parser.add_argument(
        "--start-year", type=int, default=1993,
        help="Primer año a publicar (por defecto 1993).",
    )
    parser.add_argument("--end-year", type=int, help="Último año a publicar.")
    parser.add_argument("--start-date", help="Fecha inicial AAAA-MM-DD (opcional).")
    parser.add_argument("--end-date", help="Fecha final AAAA-MM-DD (opcional).")
    parser.add_argument(
        "--recent-days", type=int, default=90,
        help="Días finales que se publican a 0.5° (0 = todo a 1.0°).",
    )
    parser.add_argument(
        "--no-monthly", action="store_true",
        help="Ignorar archivos mensuales era5_mslp_pacifico_AAAA_MM.nc.",
    )
    parser.add_argument(
        "--force", action="store_true",
        help="Permitir sustituir rejillas completas por versiones reducidas.",
    )
    parser.add_argument(
        "--con-anomalia", action="store_true",
        help="Publicar en formato matricial legado con 'anomaly' incluida (desactiva compresión uint16).",
    )
    parser.add_argument(
        "--dry-run", action="store_true",
        help="Calcular y validar sin escribir archivos.",
    )
    args = parser.parse_args()

    rutas = discover_netcdf_files(args.input_dir, include_monthly=not args.no_monthly)
    if not rutas:
        print(f"[AVISO] No hay NetCDF ERA5 en {args.input_dir}. No se publica nada.")
        return 0

    rangos, fecha_maxima = scan_time_ranges(rutas)
    corte = fecha_corte(fecha_maxima, args.recent_days)
    print(f"🌊 [REJILLAS REALES] {len(rutas)} archivos; última fecha: {fecha_maxima}.")
    print(f"   Resolución completa desde {corte or 'ninguna fecha'} "
          f"({FULL_STRIDE} celdas de paso); resto a {HISTORICAL_STRIDE}.")

    # Procesamiento por archivo: un backfill del dominio extendido acumularía
    # ~5,8 GB de documentos en RAM si se generara todo antes de escribir.
    # Se publica cada año en cuanto se calcula y se descarta el lote.
    land_union = download_and_load_natural_earth_10m()
    total_docs = 0
    total_completas = 0
    total_escritas = 0
    total_omitidas = 0

    for ruta in rutas:
        inicio, fin = rangos[ruta]
        anio_inicio = int(inicio[:4])
        anio_fin = int(fin[:4])
        if args.start_year and anio_fin < args.start_year:
            continue
        if args.end_year and anio_inicio > args.end_year:
            continue
        fecha_inicio = args.start_date or (f"{args.start_year:04d}-01-01" if args.start_year else None)
        fecha_fin = args.end_date or (f"{args.end_year:04d}-12-31" if args.end_year else None)
        print(f"⚙️  {os.path.basename(ruta)} ({inicio} → {fin})...")
        lote = documentos_diarios(
            ruta,
            corte,
            fecha_inicio,
            fecha_fin,
            land_union=land_union,
            compact=not args.con_anomalia,
        )
        if not lote:
            continue
        total_docs += len(lote)
        total_completas += sum(1 for d in lote if len(d["lats"]) > 40)
        if args.dry_run:
            continue
        escritas, omitidas = export_grid_documents(
            lote, grids_dir=args.grids_dir, force=args.force
        )
        total_escritas += len(escritas)
        total_omitidas += len(omitidas)

    if not args.dry_run and (args.start_date or args.start_year is not None):
        min_active_date = args.start_date or f"{args.start_year:04d}-01-01"
        purgadas = prune_grids_before(
            "era5_reanalysis", min_active_date, grids_dir=args.grids_dir
        )
        if purgadas:
            print(
                f"🧹 Purgadas {len(purgadas)} rejillas anteriores a {min_active_date} "
                f"({purgadas[0]} → {purgadas[-1]})."
            )

    if total_docs == 0:
        print("[AVISO] Ningún día cumplió el filtro solicitado.")
        return 0

    print(f"📐 Documentos reales generados: {total_docs} "
          f"({total_completas} a 0.5°, {total_docs - total_completas} a 1.0°).")

    if args.dry_run:
        print("🔎 Modo dry-run: no se escribió ningún archivo.")
        return 0

    print(f"✅ Publicadas {total_escritas} rejillas reales; "
          f"{total_omitidas} omitidas por resolución igual o superior.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
