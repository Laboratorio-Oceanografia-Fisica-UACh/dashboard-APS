/**
 * grid_store.js
 * Carga diferida, validación, decodificación uint16le_b64_v1 y caché en memoria
 * de campos 2D reales.
 * Contrato: un documento por model_id/fecha + manifiesto en data/grids/manifest.json.
 * Soporta documentos compactos (uint16le_b64_v1), matriciales legados y lotes mensuales.
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 */

class GridStore {
  constructor(options = {}) {
    this.baseUrl = options.baseUrl || 'data/grids/';
    if (!this.baseUrl.endsWith('/')) this.baseUrl += '/';
    this.manifestUrl = `${this.baseUrl}manifest.json`;
    this.manifest = null;
    this.manifestPromise = null;
    // Caché LRU acotada: recorrer el archivo histórico a 0.5° no debe acumular
    // todas las rejillas en RAM. 24 documentos cubren el uso normal del slider.
    this.cacheLimit = Number.isInteger(options.cacheLimit) && options.cacheLimit > 0
      ? options.cacheLimit
      : 24;
    this.cache = new Map();
    this.inflight = new Map();
    this.activeController = null;
  }

  /**
   * Inserta o reordena una rejilla en la caché LRU y expulsa la más antigua
   * cuando se supera el límite. El Map conserva el orden de inserción.
   */
  _touchCache(key, grid) {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, grid);
    while (this.cache.size > this.cacheLimit) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  async loadManifest() {
    if (this.manifest) return this.manifest;
    if (!this.manifestPromise) {
      this.manifestPromise = fetch(this.manifestUrl, { cache: 'no-store' })
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Manifiesto 2D no disponible (${response.status})`);
          }
          return response.json();
        })
        .then((manifest) => {
          if (!manifest || typeof manifest !== 'object' ||
              !manifest.grids || typeof manifest.grids !== 'object') {
            throw new Error('Manifiesto 2D con estructura inválida');
          }
          this.manifest = manifest;
          return manifest;
        })
        .catch((error) => {
          this.manifestPromise = null;
          throw error;
        });
    }
    return this.manifestPromise;
  }

  static key(modelId, date) {
    return `${modelId}|${date}`;
  }

  async getGrid(modelId, date) {
    if (!modelId || !date) return null;
    const key = GridStore.key(modelId, date);
    if (this.cache.has(key)) {
      const cached = this.cache.get(key);
      this._touchCache(key, cached);
      return cached;
    }

    const manifest = await this.loadManifest();
    const modelEntries = manifest.grids[modelId];
    const entry = modelEntries && modelEntries[date];
    if (!entry || !entry.file) return null;

    if (this.inflight.has(key)) return this.inflight.get(key);

    if (this.activeController) this.activeController.abort();
    const controller = new AbortController();
    this.activeController = controller;

    const promise = fetch(`${this.baseUrl}${entry.file}`, {
      signal: controller.signal,
      cache: 'no-cache'
    })
      .then((response) => {
        if (!response.ok) {
          throw new Error(`Campo 2D ${modelId}/${date} no disponible (${response.status})`);
        }
        return response.json();
      })
      .then((document) => {
        const grid = this.normalize(document, modelId, date);
        if (!grid) {
          throw new Error(`Campo 2D ${modelId}/${date} inválido`);
        }
        this._touchCache(key, grid);
        return grid;
      })
      .finally(() => {
        this.inflight.delete(key);
        if (this.activeController === controller) this.activeController = null;
      });

    this.inflight.set(key, promise);
    return promise;
  }

  /**
   * Decodifica una cadena Base64 uint16 little-endian a matriz rows x cols de presiones (hPa).
   * Celdas iguales a nodata (65535) se devuelven como null.
   */
  decodeSlpB64(b64, rows, cols, scale = 0.01, offset = 900.0, nodata = 65535) {
    if (
      typeof b64 !== 'string' ||
      b64.length === 0 ||
      typeof scale !== 'number' ||
      !Number.isFinite(scale) ||
      scale <= 0 ||
      typeof offset !== 'number' ||
      !Number.isFinite(offset) ||
      !Number.isInteger(nodata) ||
      nodata < 0 ||
      nodata > 65535
    ) {
      return null;
    }

    let binary;
    try {
      binary = atob(b64);
    } catch (_error) {
      return null;
    }

    const expectedBytes = rows * cols * 2;
    if (binary.length !== expectedBytes) return null;

    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const view = new DataView(bytes.buffer);
    const slp = new Array(rows);
    let idx = 0;
    for (let r = 0; r < rows; r += 1) {
      const row = new Array(cols);
      for (let c = 0; c < cols; c += 1) {
        const code = view.getUint16(idx * 2, true);
        idx += 1;
        row[c] = code === nodata
          ? null
          : Math.round((offset + code * scale) * 100) / 100;
      }
      slp[r] = row;
    }
    return slp;
  }

  /**
   * Media aritmética de todas las celdas oceánicas finitas del dominio activo.
   * Es la referencia real de la anomalía espacial publicada en el mapa 2.
   */
  computeOceanMean(slp) {
    if (!Array.isArray(slp) || slp.length === 0) return null;
    let sum = 0;
    let count = 0;

    for (let r = 0; r < slp.length; r += 1) {
      const row = slp[r];
      if (!Array.isArray(row)) return null;
      for (let c = 0; c < row.length; c += 1) {
        const val = row[c];
        if (val !== null && typeof val === 'number' && Number.isFinite(val)) {
          sum += val;
          count += 1;
        }
      }
    }

    return count > 0 ? sum / count : null;
  }

  /**
   * Deriva de forma determinista la anomalía espacial respecto a la media oceánica
   * del dominio activo (P - mean(P_oceano)). No es una anomalía climatológica:
   * mide estructura espacial relativa dentro de la rejilla del día.
   */
  computeSpatialAnomaly(slp) {
    if (!Array.isArray(slp) || slp.length === 0) return null;
    let sum = 0;
    let count = 0;

    for (let r = 0; r < slp.length; r += 1) {
      const row = slp[r];
      if (!Array.isArray(row)) return null;
      for (let c = 0; c < row.length; c += 1) {
        const val = row[c];
        if (val !== null && typeof val === 'number' && Number.isFinite(val)) {
          sum += val;
          count += 1;
        }
      }
    }

    if (count === 0) return null;
    const mean = sum / count;
    const anomaly = new Array(slp.length);

    for (let r = 0; r < slp.length; r += 1) {
      const srcRow = slp[r];
      const dstRow = new Array(srcRow.length);
      for (let c = 0; c < srcRow.length; c += 1) {
        const val = srcRow[c];
        dstRow[c] = (val !== null && typeof val === 'number' && Number.isFinite(val))
          ? Math.round((val - mean) * 100) / 100
          : null;
      }
      anomaly[r] = dstRow;
    }
    return anomaly;
  }

  /**
   * Normaliza un documento compacto, matricial legado o lote mensual futuro.
   * Rechaza cualquier rejilla cuyo model_id/date no coincida con lo solicitado.
   */
  normalize(document, modelId, date) {
    if (!document || typeof document !== 'object') return null;

    let source = document;
    if (Array.isArray(document.grids)) {
      source = document.grids.find((item) => (
        item && item.model_id === modelId && item.date === date
      ));
    }
    if (!source || typeof source !== 'object') return null;
    if (source.model_id !== modelId || source.date !== date) return null;
    if (!Array.isArray(source.lats) || !Array.isArray(source.lons)) return null;

    const rows = source.lats.length;
    const cols = source.lons.length;
    if (rows < 2 || cols < 2) return null;

    let slp = null;
    if (source.slp_encoding === 'uint16le_b64_v1' || typeof source.slp_b64 === 'string') {
      if (source.slp_encoding !== 'uint16le_b64_v1' || typeof source.slp_b64 !== 'string') {
        return null;
      }
      const scale = source.slp_scale !== undefined ? source.slp_scale : 0.01;
      const offset = source.slp_offset !== undefined ? source.slp_offset : 900.0;
      const nodata = source.slp_nodata !== undefined ? source.slp_nodata : 65535;
      slp = this.decodeSlpB64(source.slp_b64, rows, cols, scale, offset, nodata);
      if (!slp) return null;
    } else {
      slp = source.slp || source.current_slp;
      if (!Array.isArray(slp) || slp.length !== rows) return null;
      for (const row of slp) {
        if (!Array.isArray(row) || row.length !== cols) return null;
      }
    }

    let anomaly = source.anomaly || source.current_anomaly || null;
    let anomalyReference = source.anomaly_reference || null;
    let anomalyReferenceValue = Number.isFinite(source.anomaly_reference_value)
      ? source.anomaly_reference_value
      : null;
    if (anomaly !== null) {
      if (!Array.isArray(anomaly) || anomaly.length !== rows) return null;
      for (const row of anomaly) {
        if (!Array.isArray(row) || row.length !== cols) return null;
      }
    } else {
      anomaly = this.computeSpatialAnomaly(slp);
      if (!anomaly) return null;
      if (!anomalyReference) {
        anomalyReference = 'domain_spatial_mean_client';
      }
      anomalyReferenceValue = this.computeOceanMean(slp);
    }

    return {
      model_id: modelId,
      date,
      forecast_hour: Number.isInteger(source.forecast_hour) ? source.forecast_hour : null,
      anomaly_reference: anomalyReference,
      anomaly_reference_value: anomalyReferenceValue,
      lats: source.lats,
      lons: source.lons,
      slp,
      anomaly
    };
  }

  clearActiveRequest() {
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = null;
    }
  }
}
