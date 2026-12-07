#!/usr/bin/env python3
"""
Exportación atómica de rejillas 2D reales y manifiesto de carga diferida.
Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
Licencia: GNU AGPLv3

Contrato:
- Un documento JSON por model_id/fecha en web/data/grids/.
- Formato compacto por defecto: uint16le_b64_v1 (escala 0.01 hPa, offset 900 hPa,
  centinela 65535 para celdas terrestres/nulas), sin matriz anomaly redundante.
- Compatibilidad de lectura/validación con formato matricial legado (json_matrix_v1).
- Manifiesto con claves model_id -> date -> metadatos del archivo.
- Ningún valor sintético: las celdas ausentes se publican como 65535 / null.
"""

import base64
import datetime
import json
import math
import re
import struct
from pathlib import Path

from pipeline.file_utils import atomic_json_dump
from pipeline.paths import resolve_project_path

SCHEMA_VERSION = 1
DEFAULT_GRIDS_DIR = "web/data/grids"
MANIFEST_NAME = "manifest.json"

COMPACT_ENCODING = "uint16le_b64_v1"
LEGACY_ENCODING = "json_matrix_v1"
SLP_SCALE = 0.01
SLP_OFFSET = 900.0
SLP_NODATA = 65535
SLP_MIN_VALID = 900.0
SLP_MAX_VALID = 1055.34

_MODEL_RE = re.compile(r"^[a-z0-9_]+$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _resolve_grids_dir(grids_dir=None):
    """Resuelve el directorio de rejillas contra la raíz del proyecto."""
    return resolve_project_path(grids_dir or DEFAULT_GRIDS_DIR)


def _is_finite_number(value):
    """Indica si el valor es un número real finito (excluye booleanos)."""
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _as_list(value):
    """Convierte arrays tipo numpy a listas nativas."""
    return value.tolist() if hasattr(value, "tolist") else value


def _validate_vector(name, values, minimum=2):
    """Valida un vector numérico finito de longitud mínima."""
    if not isinstance(values, list) or len(values) < minimum:
        raise ValueError(f"{name} debe ser una lista con al menos {minimum} valores")
    if not all(_is_finite_number(value) for value in values):
        raise ValueError(f"{name} contiene valores no numéricos o no finitos")


def _validate_matrix(name, matrix, n_rows, n_cols):
    """Valida una matriz rectangular; permite null en celdas enmascaradas."""
    if not isinstance(matrix, list) or len(matrix) != n_rows:
        raise ValueError(f"{name} debe tener exactamente {n_rows} filas")
    for row in matrix:
        if not isinstance(row, list) or len(row) != n_cols:
            raise ValueError(f"{name} debe tener exactamente {n_cols} columnas por fila")
        for value in row:
            if value is not None and not _is_finite_number(value):
                raise ValueError(f"{name} contiene valores no numéricos o no finitos")


def _validate_encoding_params(scale, offset, nodata):
    """Valida los parámetros de cuantización uint16."""
    if not _is_finite_number(scale) or float(scale) <= 0.0:
        raise ValueError(f"slp_scale inválido: {scale!r}")
    if not _is_finite_number(offset):
        raise ValueError(f"slp_offset inválido: {offset!r}")
    if isinstance(nodata, bool) or not isinstance(nodata, int) or not (0 <= nodata <= 65535):
        raise ValueError(f"slp_nodata inválido: {nodata!r}")


def encode_slp(slp_matrix, scale=SLP_SCALE, offset=SLP_OFFSET, nodata=SLP_NODATA):
    """
    Cuantiza una matriz 2D de presión marina (hPa) a uint16 little-endian y la
    codifica en Base64 ASCII. Celdas None/NaN/inf se codifican como ``nodata``.
    Rechaza presiones fuera del rango físico admitido para presión marina
    [SLP_MIN_VALID, SLP_MAX_VALID] intersectado con el rango representable
    [offset, offset + (nodata - 1) * scale]; nunca recorta en silencio.
    """
    _validate_encoding_params(scale, offset, nodata)
    scale_f = float(scale)
    offset_f = float(offset)
    min_valid = max(offset_f, SLP_MIN_VALID)
    max_valid = min(offset_f + (nodata - 1) * scale_f, SLP_MAX_VALID)

    rows = _as_list(slp_matrix)
    if not isinstance(rows, list) or len(rows) < 2:
        raise ValueError("slp_matrix debe tener al menos 2 filas")

    n_cols = None
    flat_codes = []

    for row_raw in rows:
        row = _as_list(row_raw)
        if not isinstance(row, list) or len(row) < 2:
            raise ValueError("Cada fila de slp_matrix debe tener al menos 2 columnas")
        if n_cols is None:
            n_cols = len(row)
        elif len(row) != n_cols:
            raise ValueError(f"slp_matrix irregular: fila de {len(row)} columnas, esperado {n_cols}")

        for value in row:
            if value is None:
                flat_codes.append(nodata)
                continue
            if isinstance(value, bool):
                raise ValueError("slp_matrix contiene valores booleanos no permitidos")
            try:
                number = float(value)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"Valor no numérico en slp_matrix: {value!r}") from exc

            if not math.isfinite(number):
                flat_codes.append(nodata)
                continue

            if number < min_valid - 1e-9 or number > max_valid + 1e-9:
                raise ValueError(
                    f"Presión fuera de rango codificable [{min_valid:.2f}, {max_valid:.2f}] hPa: {number}"
                )

            code = int(round((number - offset_f) / scale_f))
            if code < 0:
                code = 0
            elif code >= nodata:
                code = nodata - 1
            flat_codes.append(code)

    packed = struct.pack(f"<{len(flat_codes)}H", *flat_codes)
    return base64.b64encode(packed).decode("ascii")


def decode_slp(slp_b64, n_rows, n_cols, scale=SLP_SCALE, offset=SLP_OFFSET, nodata=SLP_NODATA):
    """
    Decodifica una cadena Base64 uint16 little-endian a una matriz Python
    ``n_rows x n_cols`` con floats redondeados a 2 decimales y ``None`` en ``nodata``.
    """
    _validate_encoding_params(scale, offset, nodata)
    if isinstance(n_rows, bool) or not isinstance(n_rows, int) or n_rows < 2:
        raise ValueError(f"n_rows inválido: {n_rows!r}")
    if isinstance(n_cols, bool) or not isinstance(n_cols, int) or n_cols < 2:
        raise ValueError(f"n_cols inválido: {n_cols!r}")
    if not isinstance(slp_b64, str) or not slp_b64:
        raise ValueError("slp_b64 debe ser una cadena Base64 no vacía")

    try:
        raw = base64.b64decode(slp_b64, validate=True)
    except Exception as exc:
        raise ValueError(f"slp_b64 no es Base64 válido: {exc}") from exc

    expected_bytes = n_rows * n_cols * 2
    if len(raw) != expected_bytes:
        raise ValueError(
            f"slp_b64 tiene {len(raw)} bytes; se esperaban {expected_bytes} bytes para {n_rows}x{n_cols}"
        )

    codes = struct.unpack(f"<{n_rows * n_cols}H", raw)
    scale_f = float(scale)
    offset_f = float(offset)

    matrix = []
    idx = 0
    for _ in range(n_rows):
        row = []
        for _ in range(n_cols):
            code = codes[idx]
            idx += 1
            row.append(None if code == nodata else round(offset_f + code * scale_f, 2))
        matrix.append(row)
    return matrix


def validate_grid_document(document):
    """
    Valida el contrato completo de una rejilla 2D (compacta uint16le_b64_v1 o matricial legada).
    Lanza ValueError con un mensaje explícito si algo no cumple.
    """
    if not isinstance(document, dict):
        raise ValueError("La rejilla debe ser un objeto JSON")

    model_id = document.get("model_id")
    date = document.get("date")
    if not isinstance(model_id, str) or not _MODEL_RE.match(model_id):
        raise ValueError(f"model_id inválido: {model_id!r}")
    if not isinstance(date, str) or not _DATE_RE.match(date):
        raise ValueError(f"date inválida: {date!r}")

    lats = document.get("lats")
    lons = document.get("lons")
    _validate_vector("lats", lats)
    _validate_vector("lons", lons)

    has_compact_marker = ("slp_encoding" in document) or ("slp_b64" in document)
    if has_compact_marker:
        encoding = document.get("slp_encoding")
        if encoding != COMPACT_ENCODING:
            raise ValueError(f"slp_encoding no soportado: {encoding!r}")
        scale = document.get("slp_scale", SLP_SCALE)
        offset = document.get("slp_offset", SLP_OFFSET)
        nodata = document.get("slp_nodata", SLP_NODATA)
        decode_slp(
            document.get("slp_b64"),
            len(lats),
            len(lons),
            scale=scale,
            offset=offset,
            nodata=nodata,
        )
    elif "slp" in document:
        _validate_matrix("slp", document.get("slp"), len(lats), len(lons))
    else:
        raise ValueError("La rejilla debe contener 'slp_b64' (compacto) o 'slp' (matricial)")

    anomaly = document.get("anomaly")
    if anomaly is not None:
        _validate_matrix("anomaly", anomaly, len(lats), len(lons))

    forecast_hour = document.get("forecast_hour")
    if forecast_hour is not None and (isinstance(forecast_hour, bool) or not isinstance(forecast_hour, int)):
        raise ValueError("forecast_hour debe ser entero o null")

    return True


def _round_vector(values, digits=2):
    """Convierte un vector a floats redondeados y rechaza valores no finitos."""
    result = []
    for value in _as_list(values):
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("El vector contiene valores no finitos")
        result.append(round(number, digits))
    return result


def _round_matrix(matrix, digits=2):
    """Convierte una matriz a floats redondeados; NaN/inf se publican como null."""
    result = []
    for row in _as_list(matrix):
        clean_row = []
        for value in _as_list(row):
            if value is None:
                clean_row.append(None)
                continue
            number = float(value)
            clean_row.append(round(number, digits) if math.isfinite(number) else None)
        result.append(clean_row)
    return result


def build_grid_document(
    model_id,
    date,
    lats,
    lons,
    slp,
    anomaly=None,
    forecast_hour=None,
    anomaly_reference=None,
    compact=True,
):
    """
    Construye un documento de rejilla canónico a partir de arrays reales.
    Cuando ``compact=True`` (por defecto), codifica ``slp`` en uint16le_b64_v1
    y omite la matriz ``anomaly`` redundante (derivada en el cliente).
    """
    if compact:
        resolved_ref = (
            anomaly_reference
            if anomaly_reference is not None
            else ("domain_spatial_mean" if anomaly is not None else "domain_spatial_mean_client")
        )
        document = {
            "model_id": str(model_id),
            "date": str(date),
            "forecast_hour": int(forecast_hour) if forecast_hour is not None else None,
            "anomaly_reference": resolved_ref,
            "lats": _round_vector(lats),
            "lons": _round_vector(lons),
            "slp_encoding": COMPACT_ENCODING,
            "slp_scale": SLP_SCALE,
            "slp_offset": SLP_OFFSET,
            "slp_nodata": SLP_NODATA,
            "slp_b64": encode_slp(slp),
        }
        if anomaly is not None:
            document["anomaly"] = _round_matrix(anomaly)
    else:
        document = {
            "model_id": str(model_id),
            "date": str(date),
            "forecast_hour": int(forecast_hour) if forecast_hour is not None else None,
            "anomaly_reference": anomaly_reference,
            "lats": _round_vector(lats),
            "lons": _round_vector(lons),
            "slp": _round_matrix(slp),
            "anomaly": _round_matrix(anomaly) if anomaly is not None else None,
        }

    validate_grid_document(document)
    return document


def normalize_grid_document(document, model_id="era5_reanalysis"):
    """
    Normaliza documentos compactos (uint16le_b64_v1), matriciales o legados
    (current_slp/current_anomaly).
    """
    if not isinstance(document, dict):
        raise ValueError("La rejilla debe ser un objeto JSON")

    if "slp_b64" in document or document.get("slp_encoding") == COMPACT_ENCODING:
        candidate = dict(document)
        if not candidate.get("model_id"):
            raise ValueError("La rejilla compacta debe incluir model_id")
        candidate.setdefault("forecast_hour", None)
        candidate.setdefault("anomaly_reference", "domain_spatial_mean_client")
        validate_grid_document(candidate)
        return candidate

    if "slp" in document:
        candidate = dict(document)
        if not candidate.get("model_id"):
            raise ValueError("La rejilla nueva debe incluir model_id")
        candidate.setdefault("forecast_hour", None)
        candidate.setdefault("anomaly_reference", None)
        if candidate.get("anomaly") is None and "current_anomaly" in candidate:
            candidate["anomaly"] = candidate["current_anomaly"]
        validate_grid_document(candidate)
        return candidate

    legacy_slp = document.get("current_slp")
    legacy_anomaly = document.get("current_anomaly")
    if legacy_slp is None:
        raise ValueError("La rejilla no contiene 'slp_b64', 'slp' ni 'current_slp'")

    return build_grid_document(
        model_id=model_id,
        date=document.get("date"),
        lats=document.get("lats"),
        lons=document.get("lons"),
        slp=legacy_slp,
        anomaly=legacy_anomaly,
        forecast_hour=None,
        anomaly_reference="domain_spatial_mean" if legacy_anomaly is not None else None,
        compact=True,
    )


def load_grid_manifest(grids_dir=None):
    """Carga el manifiesto o devuelve uno vacío si aún no existe."""
    base = _resolve_grids_dir(grids_dir)
    path = base / MANIFEST_NAME
    if not path.exists():
        return {"schema_version": SCHEMA_VERSION, "generated_at": None, "grids": {}}

    with open(path, "r", encoding="utf-8") as handle:
        manifest = json.load(handle)
    if manifest.get("schema_version") != SCHEMA_VERSION:
        raise ValueError(f"schema_version de manifiesto no soportada en {path}")
    if not isinstance(manifest.get("grids"), dict):
        raise ValueError(f"El manifiesto {path} no contiene un objeto 'grids'")
    return manifest


def _step_deg(lats):
    """Paso medio de la rejilla en grados, para que el cliente lo conozca."""
    if not isinstance(lats, list) or len(lats) < 2:
        return None
    return round(abs(float(lats[1]) - float(lats[0])), 4)


def export_grid_document(document, grids_dir=None):
    """
    Escribe una rejilla de forma atómica y actualiza el manifiesto.
    Devuelve la ruta del archivo publicado.
    """
    document = normalize_grid_document(document)
    base = _resolve_grids_dir(grids_dir)
    model_id = document["model_id"]
    date = document["date"]
    relative = Path(model_id) / f"{date}.json"
    target = base / relative
    encoding = document.get("slp_encoding", LEGACY_ENCODING)

    atomic_json_dump(
        document, target,
        indent=None, separators=(",", ":"),
        ensure_ascii=False, allow_nan=False,
    )

    manifest = load_grid_manifest(base)
    manifest["generated_at"] = datetime.datetime.now(
        datetime.timezone.utc
    ).isoformat()
    manifest["grids"].setdefault(model_id, {})[date] = {
        "file": relative.as_posix(),
        "encoding": encoding,
        "forecast_hour": document.get("forecast_hour"),
        "n_lats": len(document["lats"]),
        "n_lons": len(document["lons"]),
        "step_deg": _step_deg(document["lats"]),
        "bytes": target.stat().st_size,
    }
    atomic_json_dump(
        manifest, base / MANIFEST_NAME,
        indent=2, ensure_ascii=False, allow_nan=False,
    )
    return target


def export_grid_documents(documents, grids_dir=None, force=False):
    """
    Publica un lote de rejillas reales y actualiza el manifiesto una sola vez.

    Si ``force`` es falso, una rejilla ya publicada con resolución mayor o
    igual Y con la misma codificación (``uint16le_b64_v1``) no se sustituye:
    así un backfill reducido a 1.0° no degrada la ventana reciente a 0.5°, pero
    una rejilla antigua sin comprimir (``json_matrix_v1``) sí se migra al
    formato compacto.

    Devuelve ``(escritas, omitidas)``; cada elemento es ``(model_id, date)``.
    """
    base = _resolve_grids_dir(grids_dir)
    manifest = load_grid_manifest(base)
    written = []
    skipped = []

    for document in documents:
        document = normalize_grid_document(document)
        model_id = document["model_id"]
        date = document["date"]
        relative = Path(model_id) / f"{date}.json"
        target = base / relative
        entry = manifest["grids"].get(model_id, {}).get(date)
        existing_rows = entry.get("n_lats", 0) if isinstance(entry, dict) else 0
        existing_encoding = entry.get("encoding", LEGACY_ENCODING) if isinstance(entry, dict) else None
        target_encoding = document.get("slp_encoding", LEGACY_ENCODING)

        if (
            not force
            and target.exists()
            and isinstance(existing_rows, int)
            and existing_rows >= len(document["lats"])
            and existing_encoding == target_encoding
        ):
            skipped.append((model_id, date))
            continue

        atomic_json_dump(
            document, target,
            indent=None, separators=(",", ":"),
            ensure_ascii=False, allow_nan=False,
        )
        manifest["grids"].setdefault(model_id, {})[date] = {
            "file": relative.as_posix(),
            "encoding": target_encoding,
            "forecast_hour": document.get("forecast_hour"),
            "n_lats": len(document["lats"]),
            "n_lons": len(document["lons"]),
            "step_deg": _step_deg(document["lats"]),
            "bytes": target.stat().st_size,
        }
        written.append((model_id, date))

    if written:
        manifest["generated_at"] = datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat()
        atomic_json_dump(
            manifest, base / MANIFEST_NAME,
            indent=2, ensure_ascii=False, allow_nan=False,
        )
    return written, skipped


def prune_model_grids(model_id, keep_dates, grids_dir=None):
    """
    Elimina del manifiesto y del disco las fechas de un modelo que ya no
    pertenecen al ciclo vigente. Devuelve la lista de fechas eliminadas.
    """
    base = _resolve_grids_dir(grids_dir)
    manifest = load_grid_manifest(base)
    entries = manifest["grids"].get(model_id, {})
    keep = {str(value) for value in keep_dates}
    removed = []

    for date in list(entries.keys()):
        if date in keep:
            continue
        file_path = base / entries[date]["file"]
        if file_path.exists():
            file_path.unlink()
        del entries[date]
        removed.append(date)

    if removed:
        manifest["generated_at"] = datetime.datetime.now(
            datetime.timezone.utc
        ).isoformat()
        if not entries:
            manifest["grids"].pop(model_id, None)
        atomic_json_dump(
            manifest, base / MANIFEST_NAME,
            indent=2, ensure_ascii=False, allow_nan=False,
        )
    return removed


def prune_grids_before(model_id, min_date, grids_dir=None):
    """
    Elimina del manifiesto y del disco todas las rejillas de ``model_id`` con
    fecha estrictamente anterior a ``min_date`` (AAAA-MM-DD), incluyendo
    archivos huérfanos en ``<grids_dir>/<model_id>/`` que no figurasen en el
    manifiesto. Devuelve la lista ordenada de fechas eliminadas.
    """
    if not isinstance(min_date, str) or not _DATE_RE.match(min_date):
        raise ValueError(f"min_date inválida (esperado AAAA-MM-DD): {min_date!r}")

    base = _resolve_grids_dir(grids_dir)
    manifest = load_grid_manifest(base)
    entries = manifest["grids"].get(model_id, {})
    keep_dates = [date for date in entries.keys() if date >= min_date]
    removed_set = set(prune_model_grids(model_id, keep_dates, grids_dir=base))

    model_dir = base / model_id
    if model_dir.is_dir():
        for json_file in sorted(model_dir.glob("*.json")):
            stem = json_file.stem
            if _DATE_RE.match(stem) and stem < min_date:
                json_file.unlink()
                removed_set.add(stem)

    return sorted(removed_set)
