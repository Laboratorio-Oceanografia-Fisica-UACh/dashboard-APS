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

Criterio de resolución por submuestreo de la malla nativa de ERA5 (0.25°),
sin interpolar ni inventar celdas:
- Ventana operativa reciente (``--recent-days``): 0.25°, 185x241 celdas.
- Ventana intermedia (``--mid-days``): 0.5°, 93x121 celdas.
- Resto del histórico: ``--archival-res 0.5`` (93x121, Escenario 2) o
  ``--archival-res 1.0`` (47x61, compatibilidad con llamadas legadas).

El tope de 0.25° es la resolución nativa del reanálisis ERA5 para presión al
nivel del mar; una malla más fina solo aportaría interpolación. Un backfill
reducido jamás degrada una rejilla completa ya publicada, porque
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
RECENT_STRIDE = 1       # 0.25° -> 185x241 (ventana operativa)
MID_STRIDE = 2          # 0.5°  -> 93x121  (ventana intermedia)
HISTORICAL_STRIDE = 4   # 1.0°  -> 47x61   (compatibilidad heredada)
# Resolución del archivo anterior a --mid-days -> paso de muestreo.
ARCHIVAL_STRIDE_BY_RES = {1.0: HISTORICAL_STRIDE, 0.5: MID_STRIDE}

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


def fechas_corte(fecha_maxima, recent_days, mid_days):
    """
    Calcula las fechas de inicio de las ventanas de resolución fina.
    Devuelve ``(corte_reciente, corte_medio)``; cualquiera puede ser None.

    - ``recent_days > 0``: esos días se publican a 0.25°.
    - ``mid_days > 0``: los días restantes de esa ventana se publican a 0.5°.
    - El resto del archivo se publica a la resolución de archivo elegida
      (``--archival-res``, 1.0° por defecto).
    """
    if fecha_maxima is None:
        return None, None
    ultima = datetime.date.fromisoformat(fecha_maxima)

    corte_reciente = None
    if recent_days and recent_days > 0:
        corte_reciente = (
            ultima - datetime.timedelta(days=recent_days - 1)
        ).isoformat()

    corte_medio = None
    if mid_days and mid_days > 0:
        corte_medio = (
            ultima - datetime.timedelta(days=mid_days - 1)
        ).isoformat()

    return corte_reciente, corte_medio


def stride_para_fecha(
    fecha, corte_reciente, corte_medio, archival_stride=HISTORICAL_STRIDE
):
    """
    Resuelve el paso de muestreo aplicable a una fecha real del dataset.

    ``archival_stride`` controla únicamente las fechas anteriores a
    ``corte_medio``: 4 para 1.0° (compatibilidad) o 2 para 0.5° (Escenario 2).
    """
    if corte_reciente is not None and fecha >= corte_reciente:
        return RECENT_STRIDE
    if corte_medio is not None and fecha >= corte_medio:
        return MID_STRIDE
    return archival_stride


def _prepare_ocean_grid_fields(ds_slice, land_union):
    """
    Calcula la máscara oceánica en la resolución nativa de 0.25° para que la
    convolución normalizada marina (sigma=1.0) se aplique sobre el mismo
    dominio físico (Pacífico abierto, NaN en tierra y al este de -70.5°W) que
    utiliza el motor V6.0 de métricas.
    """
    lats_full = ds_slice["latitude"].values
    lons_full = ds_slice["longitude"].values
    return generate_ocean_mask_10m(lats_full, lons_full, land_union)


def documentos_diarios(
    ruta, cortes, fecha_inicio=None, fecha_fin=None, land_union=None,
    compact=True, archival_stride=HISTORICAL_STRIDE
):
    """
    Genera un documento de rejilla real por cada día del NetCDF.
    Aplica la máscara Natural Earth 10m y la convolución normalizada marina en
    resolución nativa antes de submuestrear a 0.25°, 0.5° o la resolución de
    archivo elegida, publicando null/65535 sobre el continente y la Cordillera
    de los Andes.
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
        corte_reciente, corte_medio = cortes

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
            stride = stride_para_fecha(
                fecha, corte_reciente, corte_medio, archival_stride
            )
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
        help="Días finales que se publican a 0.25° (0 = desactiva la ventana).",
    )
    parser.add_argument(
        "--mid-days", type=int, default=365,
        help="Días finales que se publican a 0.5° (debe ser >= --recent-days).",
    )
    parser.add_argument(
        "--archival-res", type=float, choices=(1.0, 0.5), default=1.0,
        help=(
            "Paso de grilla para fechas anteriores a --mid-days: 1.0 (heredado) "
            "o 0.5 (Escenario 2, serie histórica homogénea)."
        ),
    )
    parser.add_argument(
        "--no-prune", action="store_true",
        help="No eliminar rejillas anteriores a la fecha inicial (re-exportaciones parciales).",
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
    archival_stride = ARCHIVAL_STRIDE_BY_RES.get(
        float(args.archival_res), HISTORICAL_STRIDE
    )

    rutas = discover_netcdf_files(args.input_dir, include_monthly=not args.no_monthly)
    if not rutas:
        print(f"[AVISO] No hay NetCDF ERA5 en {args.input_dir}. No se publica nada.")
        return 0

    rangos, fecha_maxima = scan_time_ranges(rutas)
    cortes = fechas_corte(fecha_maxima, args.recent_days, args.mid_days)
    corte_reciente, corte_medio = cortes
    print(f"🌊 [REJILLAS REALES] {len(rutas)} archivos; última fecha: {fecha_maxima}.")
    print(f"   0.25° desde {corte_reciente or 'ninguna fecha'} "
          f"({RECENT_STRIDE} celdas de paso); "
          f"0.5° desde {corte_medio or 'ninguna fecha'} ({MID_STRIDE}); "
          f"resto a {archival_stride} (--archival-res {args.archival_res}).")

    # Procesamiento por archivo: un backfill del dominio extendido acumularía
    # ~5,8 GB de documentos en RAM si se generara todo antes de escribir.
    # Se publica cada año en cuanto se calcula y se descarta el lote.
    land_union = download_and_load_natural_earth_10m()
    total_docs = 0
    total_por_nivel = {185: 0, 93: 0, 47: 0}
    total_escritas = 0
    total_omitidas = 0

    for ruta in rutas:
        inicio, fin = rangos[ruta]
        if args.start_date and fin < args.start_date:
            continue
        if args.end_date and inicio > args.end_date:
            continue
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
            cortes,
            fecha_inicio,
            fecha_fin,
            land_union=land_union,
            compact=not args.con_anomalia,
            archival_stride=archival_stride,
        )
        if not lote:
            continue
        total_docs += len(lote)
        for documento in lote:
            filas = len(documento["lats"])
            if filas in total_por_nivel:
                total_por_nivel[filas] += 1
        if args.dry_run:
            continue
        escritas, omitidas = export_grid_documents(
            lote, grids_dir=args.grids_dir, force=args.force
        )
        total_escritas += len(escritas)
        total_omitidas += len(omitidas)

    if not args.dry_run and not args.no_prune and (args.start_date or args.start_year is not None):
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

    print(
        f"📐 Documentos reales generados: {total_docs} "
        f"(0.25°: {total_por_nivel[185]}, "
        f"0.5°: {total_por_nivel[93]}, "
        f"1.0°: {total_por_nivel[47]})."
    )

    if args.dry_run:
        print("🔎 Modo dry-run: no se escribió ningún archivo.")
        return 0

    print(f"✅ Publicadas {total_escritas} rejillas reales; "
          f"{total_omitidas} omitidas por resolución igual o superior.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
