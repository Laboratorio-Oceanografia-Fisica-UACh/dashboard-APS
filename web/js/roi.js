/**
 * roi.js
 * Área de monitoreo seleccionable (ROI) del Mapa de Presión Atmosférica.
 * - Geometría: ajuste de la selección a la rejilla real del día.
 * - Estadísticos del domo: media cos-ponderada, cobertura >=1020 hPa, rango,
 *   gradiente horizontal y anomalía frente a la Normal OMM 1994-2023.
 * - Panel de resultados y persistencia en ?roi= (query) + localStorage.
 * Sin dependencias externas. Funciones puras en la parte superior.
 * Laboratorio de Oceanografía Física (LOFA) - UACh.
 */

const ROI_MIN_SPAN_DEG = 1.0;      // tamaño mínimo absoluto del área seleccionable
const ROI_MIN_CELLS_RECOMMENDED = 9; // umbral de representatividad espacial
const ROI_P_THRESHOLD = 1020.0;    // isóbara crítica del domo
const ROI_EARTH_KM = 6371.0088;    // radio medio IUGG

/**
 * Mínimo efectivo recomendado para dibujar un área: tres pasos de rejilla,
 * nunca menos de 1°. Con 0.25° sigue siendo 1.0°; con 0.5° sube a 1.5°.
 */
function roiRecommendedMinSpanDeg(stepDeg) {
  const step = (typeof stepDeg === 'number' && Number.isFinite(stepDeg) && stepDeg > 0)
    ? stepDeg
    : 0.25;
  return Math.max(ROI_MIN_SPAN_DEG, 3 * step);
}

function roiIndicesInRange(values, min, max) {
  const indices = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v >= min - 1e-9 && v <= max + 1e-9) indices.push(i);
  }
  return indices;
}

function roiDecodeUint16(b64, rows, cols, scale, offset, nodata) {
  if (typeof b64 !== 'string' || b64.length === 0) return null;
  let binary;
  try {
    binary = atob(b64);
  } catch (_error) {
    return null;
  }
  if (binary.length !== rows * cols * 2) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const matrix = [];
  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    const row = new Array(cols);
    for (let c = 0; c < cols; c += 1) {
      const code = view.getUint16(idx * 2, true);
      idx += 1;
      row[c] = code === nodata
        ? null
        : Math.round((offset + code * scale) * 1000) / 1000;
    }
    matrix.push(row);
  }
  return matrix;
}

function roiMeanStep(values) {
  if (!Array.isArray(values) || values.length < 2) return null;
  let sum = 0;
  let n = 0;
  for (let i = 1; i < values.length; i += 1) {
    const d = Math.abs(values[i] - values[i - 1]);
    if (Number.isFinite(d) && d > 0) { sum += d; n += 1; }
  }
  return n > 0 ? sum / n : null;
}

function roiWeightedMean(matrix, latIdx, lonIdx, lats) {
  let sum = 0;
  let weight = 0;
  for (const i of latIdx) {
    const w = Math.cos(lats[i] * Math.PI / 180);
    const row = matrix[i];
    if (!row) continue;
    for (const j of lonIdx) {
      const value = row[j];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      sum += value * w;
      weight += w;
    }
  }
  return weight > 0 ? { mean: sum / weight, weight } : null;
}

/**
 * Estadísticos del área. Devuelve { status } si no se puede calcular.
 * status: 'ok' | 'too-small' | 'no-cells' | 'no-grid'
 */
function roiComputeStats(field, bounds, climatology, dateStr) {
  if (!field || !Array.isArray(field.lats) || !Array.isArray(field.lons) ||
      !Array.isArray(field.grid)) {
    return { status: 'no-grid' };
  }
  if (!bounds) return { status: 'no-area' };

  const latIdx = roiIndicesInRange(field.lats, bounds.south, bounds.north);
  const lonIdx = roiIndicesInRange(field.lons, bounds.west, bounds.east);
  if (latIdx.length < 2 || lonIdx.length < 2) return { status: 'too-small' };

  const lats = field.lats;
  const lons = field.lons;
  const grid = field.grid;

  let sumW = 0;
  let sumP = 0;
  let sumWGe = 0;
  let minP = Infinity;
  let maxP = -Infinity;
  let nCells = 0;
  let domainSumW = 0;
  let domainSumP = 0;

  for (let i = 0; i < lats.length; i += 1) {
    const w = Math.cos(lats[i] * Math.PI / 180);
    const row = grid[i];
    if (!row) continue;
    for (let j = 0; j < lons.length; j += 1) {
      const value = row[j];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      domainSumP += value * w;
      domainSumW += w;
    }
  }

  for (const i of latIdx) {
    const w = Math.cos(lats[i] * Math.PI / 180);
    const row = grid[i];
    if (!row) continue;
    for (const j of lonIdx) {
      const value = row[j];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      sumP += value * w;
      sumW += w;
      nCells += 1;
      if (value >= ROI_P_THRESHOLD) sumWGe += w;
      if (value < minP) minP = value;
      if (value > maxP) maxP = value;
    }
  }

  if (nCells === 0 || sumW <= 0) return { status: 'no-cells' };

  const mean = sumP / sumW;
  const domainMean = domainSumW > 0 ? domainSumP / domainSumW : null;

  // Gradiente horizontal medio (hPa / 100 km) por diferencias centradas.
  const dLatDeg = roiMeanStep(lats);
  const dLonDeg = roiMeanStep(lons);
  let gradSum = 0;
  let gradN = 0;
  if (dLatDeg && dLonDeg) {
    for (const i of latIdx) {
      const lat = lats[i];
      const dyKm = dLatDeg * (Math.PI / 180) * ROI_EARTH_KM;
      const dxKm = dLonDeg * (Math.PI / 180) * ROI_EARTH_KM *
        Math.cos(lat * Math.PI / 180);
      if (!(dxKm > 0) || !(dyKm > 0)) continue;
      for (const j of lonIdx) {
        const p = grid[i][j];
        if (typeof p !== 'number' || !Number.isFinite(p)) continue;

        let gx = null;
        const east = grid[i][j + 1];
        const west = grid[i][j - 1];
        if (Number.isFinite(east) && Number.isFinite(west)) {
          gx = (east - west) / (2 * dxKm);
        } else if (Number.isFinite(east)) {
          gx = (east - p) / dxKm;
        } else if (Number.isFinite(west)) {
          gx = (p - west) / dxKm;
        }

        let gy = null;
        const south = grid[i + 1] ? grid[i + 1][j] : null;
        const north = grid[i - 1] ? grid[i - 1][j] : null;
        if (Number.isFinite(south) && Number.isFinite(north)) {
          gy = (south - north) / (2 * dyKm);
        } else if (Number.isFinite(south)) {
          gy = (south - p) / dyKm;
        } else if (Number.isFinite(north)) {
          gy = (p - north) / dyKm;
        }

        if (gx === null && gy === null) continue;
        gradSum += Math.hypot(gx || 0, gy || 0);
        gradN += 1;
      }
    }
  }

  // Anomalía frente a la Normal OMM 1994-2023 del mismo mes.
  let climMean = null;
  let climStd = null;
  if (climatology && Array.isArray(climatology.months) && dateStr) {
    const month = Number(dateStr.slice(5, 7));
    const layer = climatology.months[month - 1];
    if (layer && layer.mean && layer.std &&
        Array.isArray(climatology.lats) && Array.isArray(climatology.lons)) {
      const ci = roiIndicesInRange(climatology.lats, bounds.south, bounds.north);
      const cj = roiIndicesInRange(climatology.lons, bounds.west, bounds.east);
      const mMean = roiWeightedMean(layer.mean, ci, cj, climatology.lats);
      const mStd = roiWeightedMean(layer.std, ci, cj, climatology.lats);
      climMean = mMean ? mMean.mean : null;
      climStd = mStd ? mStd.mean : null;
    }
  }

  const stepDeg = dLatDeg;
  return {
    status: 'ok',
    bounds,
    nCells,
    lowRepresentativity: nCells < ROI_MIN_CELLS_RECOMMENDED,
    minCellsRecommended: ROI_MIN_CELLS_RECOMMENDED,
    stepDeg,
    resolutionKm: stepDeg ? stepDeg * (Math.PI / 180) * ROI_EARTH_KM : null,
    meanHpa: mean,
    deltaDomainHpa: domainMean === null ? null : mean - domainMean,
    pctGe1020: sumW > 0 ? (sumWGe / sumW) * 100 : null,
    minHpa: minP,
    maxHpa: maxP,
    gradientHpa100km: gradN > 0 ? (gradSum / gradN) * 100 : null,
    wmoRefHpa: climMean,
    wmoAnomalyHpa: climMean === null ? null : mean - climMean,
    wmoZ: (climMean !== null && Number.isFinite(climStd) && climStd > 0)
      ? (mean - climMean) / climStd
      : null
  };
}

class RoiPanel {
  constructor(options = {}) {
    this.getField = options.getField || (() => null);
    this.onBoundsApplied = options.onBoundsApplied || (() => {});
    this.onStats = options.onStats || null;
    this.climatologyUrl = options.climatologyUrl ||
      'data/climatology_grid_1994_2023.json';
    this.bounds = null;
    this.climatology = null;
    this.climatologyPromise = null;
    this.dom = {
      mean: document.getElementById('roiMean'),
      delta: document.getElementById('roiDelta'),
      coverage: document.getElementById('roiCoverage'),
      range: document.getElementById('roiRange'),
      gradient: document.getElementById('roiGradient'),
      anomaly: document.getElementById('roiAnomaly'),
      extent: document.getElementById('roiExtentBadge'),
      footnote: document.getElementById('roiFootnote'),
      representativity: document.getElementById('roiRepresentativityNotice'),
      reset: document.getElementById('roiResetBtn')
    };
    if (this.dom.reset) {
      this.dom.reset.addEventListener('click', () => this.clear());
    }
    this.restore();
  }

  restore() {
    const fromHash = this.parseHash();
    if (fromHash) {
      this.bounds = fromHash;
      this.onBoundsApplied(fromHash);
      this.refresh();
      return;
    }
    try {
      const raw = window.localStorage.getItem('apsRoiBounds');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (this.isValid(parsed)) {
        this.bounds = parsed;
        this.onBoundsApplied(parsed);
      }
    } catch (_error) {
      // Preferencia no disponible: se ignora.
    }
  }

  parseHash() {
    // Nombre conservado por compatibilidad: hoy lee ?roi= y, si no existe,
    // el hash heredado "#roi=". La lógica vive en ApsUrlState.
    const state = (typeof ApsUrlState !== 'undefined')
      ? ApsUrlState.read(window.location.href)
      : null;
    if (!state || !state.roi) return null;
    const parts = state.roi.split(',').map(Number);
    if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
    const bounds = {
      south: parts[0],
      west: parts[1],
      north: parts[2],
      east: parts[3]
    };
    return this.isValid(bounds) ? bounds : null;
  }

  isValid(bounds) {
    if (!bounds) return false;
    const values = [bounds.south, bounds.west, bounds.north, bounds.east];
    if (!values.every((v) => typeof v === 'number' && Number.isFinite(v))) return false;
    return bounds.north - bounds.south >= ROI_MIN_SPAN_DEG - 1e-9 &&
      bounds.east - bounds.west >= ROI_MIN_SPAN_DEG - 1e-9;
  }

  setBounds(bounds) {
    if (!this.isValid(bounds)) {
      this.bounds = null;
      this.persist(null);
      this.refresh();
      return;
    }
    this.bounds = { ...bounds };
    this.persist(bounds);
    this.refresh();
  }

  persist(bounds) {
    try {
      const value = bounds
        ? `${bounds.south.toFixed(2)},${bounds.west.toFixed(2)},` +
          `${bounds.north.toFixed(2)},${bounds.east.toFixed(2)}`
        : null;
      if (bounds) window.localStorage.setItem('apsRoiBounds', JSON.stringify(bounds));
      else window.localStorage.removeItem('apsRoiBounds');
      // Escribe ?roi= preservando ?fecha= y eliminando el hash heredado.
      const next = ApsUrlState.write(window.location.href, { roi: value });
      window.history.replaceState(null, '', next);
    } catch (_error) {
      // Navegación privada: la selección vive solo en memoria.
    }
  }

  clear() {
    this.bounds = null;
    this.persist(null);
    this.onBoundsApplied(null);
    this.refresh();
  }

  async ensureClimatology() {
    if (this.climatology) return this.climatology;
    if (this.climatologyPromise) return this.climatologyPromise;
    this.climatologyPromise = fetch(this.climatologyUrl, { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`Climatología no disponible (${response.status})`);
        return response.json();
      })
      .then((doc) => {
        const rows = Array.isArray(doc.lats) ? doc.lats.length : 0;
        const cols = Array.isArray(doc.lons) ? doc.lons.length : 0;
        if (!rows || !cols || !Array.isArray(doc.months)) return null;
        const months = doc.months.map((layer) => ({
          mean: roiDecodeUint16(
            layer.mean_b64, rows, cols,
            layer.mean_scale, layer.mean_offset, layer.mean_nodata
          ),
          std: roiDecodeUint16(
            layer.std_b64, rows, cols,
            layer.std_scale, layer.std_offset, layer.std_nodata
          )
        }));
        this.climatology = { lats: doc.lats, lons: doc.lons, months };
        return this.climatology;
      })
      .catch((error) => {
        console.warn('[ROI]', error.message);
        this.climatology = null;
        return null;
      });
    return this.climatologyPromise;
  }

  format(value, digits = 1, suffix = '') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
    return `${value.toFixed(digits)}${suffix}`;
  }

  signed(value, digits = 1, suffix = ' hPa') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '--';
    const sign = value > 0 ? '+' : '';
    return `${sign}${value.toFixed(digits)}${suffix}`;
  }

  refresh() {
    const field = this.getField();
    const dateStr = field && field.date ? field.date : null;

    if (!this.bounds) {
      this.renderEmpty('Sin área seleccionada. Activa "▣ Área" y arrastra sobre el mapa.');
      return;
    }
    if (!field) {
      this.renderEmpty('Campo 2D no disponible para esta fecha/modelo.');
      return;
    }

    const stats = roiComputeStats(field, this.bounds, this.climatology, dateStr);
    if (stats.status !== 'ok') {
      const messages = {
        'too-small': 'Selección demasiado pequeña: mínimo 1° × 1°.',
        'no-cells': 'El área no contiene celdas oceánicas con dato.',
        'no-grid': 'Campo 2D no disponible para esta fecha/modelo.',
        'no-area': 'Sin área seleccionada.'
      };
      this.renderEmpty(messages[stats.status] || 'Sin datos.');
      return;
    }

    this.renderStats(stats, dateStr, field.modelId);

    if (!this.climatology && !this.climatologyPromise) {
      this.ensureClimatology().then(() => this.refresh());
    }
  }

  renderEmpty(message) {
    if (this.dom.mean) this.dom.mean.textContent = '--';
    if (this.dom.delta) this.dom.delta.textContent = '--';
    if (this.dom.coverage) this.dom.coverage.textContent = '--';
    if (this.dom.range) this.dom.range.textContent = '--';
    if (this.dom.gradient) this.dom.gradient.textContent = '--';
    if (this.dom.anomaly) this.dom.anomaly.textContent = '--';
    if (this.dom.extent) this.dom.extent.textContent = 'Sin área';
    if (this.dom.footnote) this.dom.footnote.textContent = message;
    if (this.dom.representativity) this.dom.representativity.hidden = true;
    if (this.dom.reset) this.dom.reset.disabled = !this.bounds;
    if (typeof this.onStats === 'function') this.onStats(null);
  }

  renderStats(stats, dateStr, modelId) {
    const b = stats.bounds;
    if (this.dom.mean) this.dom.mean.textContent = this.format(stats.meanHpa, 1);
    // El sufijo "hPa" ya lo aporta la pista de la tarjeta: se evita duplicarlo.
    if (this.dom.delta) this.dom.delta.textContent = this.signed(stats.deltaDomainHpa, 1, '');
    if (this.dom.coverage) this.dom.coverage.textContent = this.format(stats.pctGe1020, 0);
    if (this.dom.range) {
      this.dom.range.textContent = `${this.format(stats.minHpa, 1)} – ${this.format(stats.maxHpa, 1)}`;
    }
    if (this.dom.gradient) this.dom.gradient.textContent = this.format(stats.gradientHpa100km, 2);
    if (this.dom.anomaly) {
      const z = Number.isFinite(stats.wmoZ) ? ` (z=${stats.wmoZ.toFixed(1)})` : '';
      const anomalia = stats.wmoAnomalyHpa === null
        ? 'N/D'
        : `${this.signed(stats.wmoAnomalyHpa, 1, '')}${z}`;
      this.dom.anomaly.textContent = anomalia;
    }
    if (this.dom.extent) {
      this.dom.extent.textContent =
        `${Math.abs(b.south).toFixed(1)}–${Math.abs(b.north).toFixed(1)}°S · ` +
        `${Math.abs(b.west).toFixed(1)}–${Math.abs(b.east).toFixed(1)}°W`;
    }
    if (this.dom.reset) this.dom.reset.disabled = false;
    const km = stats.resolutionKm ? Math.round(stats.resolutionKm) : null;
    const step = stats.stepDeg ? stats.stepDeg.toFixed(2) : '--';
    const gfsNote = '';
    const lowRep = stats.lowRepresentativity === true;
    if (this.dom.footnote) {
      this.dom.footnote.textContent =
        `${stats.nCells} celdas · rejilla de paso ${step}°` +
        (km ? ` ≈ ${km} km` : '') +
        ` · agregado espacial, no una medición puntual${gfsNote}.` +
        (lowRep ? ' ⚠ Baja representatividad espacial.' : '');
    }
    if (this.dom.representativity) {
      this.dom.representativity.hidden = !lowRep;
      this.dom.representativity.textContent = lowRep
        ? `Baja representatividad espacial: ${stats.nCells} celdas ` +
          `(< ${stats.minCellsRecommended} recomendadas).`
        : '';
    }
    this.publishCompactStats(stats, modelId, { step, km, gfsNote, lowRep });
  }

  /**
   * Entrega al mapa un resumen corto para la tarjeta flotante. La tarjeta
   * inferior conserva el desglose completo.
   */
  publishCompactStats(stats, modelId, extra) {
    if (typeof this.onStats !== 'function') return;
    const b = stats.bounds;
    const z = Number.isFinite(stats.wmoZ) ? ` (z=${stats.wmoZ.toFixed(1)})` : '';
    this.onStats({
      extent: `${Math.abs(b.south).toFixed(1)}–${Math.abs(b.north).toFixed(1)}°S · ` +
        `${Math.abs(b.west).toFixed(1)}–${Math.abs(b.east).toFixed(1)}°W`,
      mean: `${this.format(stats.meanHpa, 1)} hPa`,
      delta: this.signed(stats.deltaDomainHpa, 1),
      coverage: `${this.format(stats.pctGe1020, 0)} %`,
      anomaly: stats.wmoAnomalyHpa === null
        ? 'N/D'
        : `${this.signed(stats.wmoAnomalyHpa, 1)}${z}`,
      foot: `${stats.nCells} celdas · paso ${extra.step}°` +
        (extra.km ? ` ≈ ${extra.km} km` : '') +
        (extra.lowRep ? ' · ⚠ baja representatividad' : ''),
      gfs: Boolean(modelId === 'noaa_gfs_forecast')
    });
  }
}
