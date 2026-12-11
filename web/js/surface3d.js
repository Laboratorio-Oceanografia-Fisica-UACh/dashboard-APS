/**
 * surface3d.js
 * Bloque C · Relieve Barométrico 3D de la Masa Barométrica Integrada (I_vol).
 *
 * Laboratorio de Oceanografía Física (LOFA)
 * Instituto de Ciencias Marinas y Limnológicas (ICML)
 * Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * IDENTIDAD GEOMÉTRICA QUE SOSTIENE ESTA VISTA
 * ---------------------------------------------
 *   I_vol = Σ (P_ij − 1020)^+ · dA_ij        [hPa · M km²]
 *
 * La superficie dibujada es z_ij = max(0, P_ij − 1020 hPa); el volumen bajo esa
 * superficie ES I_vol. No se modela ni se sintetiza nada: cada documento de
 * rejilla publicado contiene el promedio diario real de un NetCDF de ERA5 (o el
 * campo GFS instantáneo).
 *
 * INVARIANTES DE RIGOR (no negociables)
 * -------------------------------------
 * 1. La superficie se construye SOLO con la rejilla publicada (P_smooth,
 *    σ = 1 celda), que es la CAPA VISUAL del proyecto. Por eso esta vista NUNCA
 *    calcula métricas oficiales: A_1020, I_vol y H̄_eff se leen del payload
 *    oficial, calculado por el pipeline sobre el CAMPO CRUDO.
 * 2. La integral visual es únicamente un indicador de AUDITORÍA. Su diferencia
 *    frente al valor oficial mide el artefacto de suavizado y remuestreo, no un
 *    error de la métrica oficial.
 * 3. Máscara estricta: toda celda terrestre (centinela 65535) y toda celda
 *    oceánica con P ≤ 1020 hPa se marca como NaN. Así emerge únicamente el
 *    volumen anticiclónico real y no una sábana plana sobre el Pacífico.
 * 4. Eje Z rotulado "Sobrepresión (P − 1020 hPa)". Nunca "altura" ni "metros":
 *    la variable integrada es presión, no una geometría física.
 *
 * El módulo expone sus funciones puras en `ApsSurface3DMath` para poder
 * verificarlas con Node.js desde tests/test_surface3d_frontend.py.
 */

(function (global) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Constantes físicas y de contrato
  // ---------------------------------------------------------------------------

  const THRESHOLD_HPA = 1020.0;
  const R_EARTH_KM = 6371.0088;           // Radio medio terrestre IUGG (km)
  const KM_PER_DEG_LAT = 111.132;         // Aproximación local (km/grado)
  const GRAVITY = 9.80665;                // Gravedad estándar (m/s²)
  const LAND_Z_HPA = 0.15;                // Continente SOBRE el piso, sin coplanaridad
  const FLOOR_BAND_HPA = 2.0;             // Banda de cuantización del piso cartográfico
  const DEFAULT_ASPECT_Z = 0.35;          // Aspecto vertical del cubo 3D
  const RESOLUTION_BREAK = 0.26;          // Frontera 0.25° vs 0.5° (grados)
  const TOLERANCE_FINE_PCT = 1.0;         // Tolerancia auditoría a 0.25°
  const TOLERANCE_COARSE_PCT = 2.5;       // Tolerancia auditoría a 0.5°
  const AMBER_FINE_PCT = 3.0;
  const AMBER_COARSE_PCT = 4.0;
  const IVOL_PCT_MIN = 5.0;               // Bajo esto el % no es informativo

  // --- Comparador de escenarios sinópticos (D4) ------------------------------
  // Piso de extensión: excluye el mínimo estacional de mayo y los domos
  // degenerados donde la razón I_vol sería numéricamente inestable.
  const MIN_SCENARIO_AREA_MKM2 = 3.0;
  // Restricción de extensión equivalente entre los dos escenarios.
  const SCENARIO_MAX_DELTA_RATIO = 0.03;
  const SCENARIO_MODEL_ID = 'era5_reanalysis';
  const SCENARIO_DEFAULT_BAND = '6a7';
  const SCENARIO_BANDS = [
    { id: 'absoluto', label: 'Máximo absoluto (todo el archivo)', min: null, max: null },
    { id: '5a6', label: 'Banda 5–6 M km²', min: 5.0, max: 6.0 },
    { id: '6a7', label: 'Banda 6–7 M km² (figura docente)', min: 6.0, max: 7.0 },
    { id: '7a9', label: 'Banda 7–9 M km²', min: 7.0, max: 9.0 }
  ];
  const CAMERA_EPSILON = 1e-3;

  // --- Columnas de sobrepresión local (D2) -----------------------------------
  const COLUMN_DENSITIES = [24, 40, 80];
  const COLUMN_DEFAULT_DENSITY = 24;
  const COLUMN_COLOR = 'rgba(245, 158, 11, 0.75)';
  const COLUMN_MARKER_COLOR = '#f59e0b';

  // Escala de color alineada al sistema de diseño "Deep Abyss".
  const COLORSCALE = [
    [0.00, '#0b1a33'],
    [0.15, '#00b4d8'],
    [0.45, '#00d2ff'],
    [0.70, '#f59e0b'],
    [1.00, '#ef4444']
  ];

  // El piso comparte la escala del domo salvo la banda 0, que se aclara para
  // que el mapa se lea como cartografía y no como fondo negro.
  const FLOOR_COLORSCALE = [
    [0.00, '#1d4a66'],
    [0.15, '#00b4d8'],
    [0.45, '#00d2ff'],
    [0.70, '#f59e0b'],
    [1.00, '#ef4444']
  ];

  const PLOT_CONFIG = { responsive: true, displayModeBar: false };

  // ---------------------------------------------------------------------------
  // Utilidades numéricas
  // ---------------------------------------------------------------------------

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function roundTo(value, digits) {
    const factor = Math.pow(10, digits);
    return Math.round(value * factor) / factor;
  }

  /**
   * Matriz de áreas diferenciales esféricas dA = R² cos(φ) dφ dλ, en km².
   * Es la misma formulación de la §3.3 de la metodología, evaluada en la
   * rejilla publicada (por eso depende de la resolución del archivo).
   */
  function computeCellAreasKm2(lats, lons) {
    if (!Array.isArray(lats) || !Array.isArray(lons)) return null;
    const nLat = lats.length;
    const nLon = lons.length;
    if (nLat < 2 || nLon < 2) return null;

    const dLat = Math.abs(Number(lats[1]) - Number(lats[0]));
    const dLon = Math.abs(Number(lons[1]) - Number(lons[0]));
    if (!(dLat > 0) || !(dLon > 0)) return null;

    const dLatRad = (dLat * Math.PI) / 180;
    const dLonRad = (dLon * Math.PI) / 180;
    const rows = new Array(nLat);

    for (let r = 0; r < nLat; r += 1) {
      const latDeg = Number(lats[r]);
      const cosLat = Math.cos((latDeg * Math.PI) / 180);
      const cellKm2 = R_EARTH_KM * R_EARTH_KM * cosLat * dLatRad * dLonRad;
      const row = new Array(nLon);
      for (let c = 0; c < nLon; c += 1) row[c] = cellKm2;
      rows[r] = row;
    }
    return rows;
  }

  /**
   * Matriz z del domo: max(0, P − 1020) y NaN en toda celda que NO aporta masa.
   *
   * Es deliberado que las celdas oceánicas con P ≤ 1020 sean NaN y no 0: con
   * z = 0 se dibujaría una sábana plana sobre todo el Pacífico que oculta el
   * perímetro real de A_1020 y produce Z-fighting con la malla continental.
   */
  function buildDomeMatrix(slp, threshold) {
    const base = isFiniteNumber(threshold) ? threshold : THRESHOLD_HPA;
    if (!Array.isArray(slp)) return null;

    const rows = new Array(slp.length);
    for (let r = 0; r < slp.length; r += 1) {
      const src = slp[r];
      if (!Array.isArray(src)) return null;
      const row = new Array(src.length);
      for (let c = 0; c < src.length; c += 1) {
        const value = src[c];
        if (!isFiniteNumber(value) || value <= base) {
          row[c] = NaN;
        } else {
          row[c] = roundTo(value - base, 2);
        }
      }
      rows[r] = row;
    }
    return rows;
  }

  /**
   * Máscara booleana de celdas sin dato (tierra, Andes y centinela 65535).
   */
  function buildLandMask(slp) {
    if (!Array.isArray(slp)) return null;
    const rows = new Array(slp.length);
    for (let r = 0; r < slp.length; r += 1) {
      const src = slp[r];
      if (!Array.isArray(src)) return null;
      const row = new Array(src.length);
      for (let c = 0; c < src.length; c += 1) {
        row[c] = !isFiniteNumber(src[c]);
      }
      rows[r] = row;
    }
    return rows;
  }

  /**
   * Malla del continente: 2 triángulos por celda sin dato, a z = −0.15 hPa.
   * Se construye desde la propia rejilla (centinela 65535), sin PNG auxiliar y
   * sin coplanaridad con el plano umbral de z = 0.
   */
  function buildLandQuads(lats, lons, slp, zLevel) {
    const z = isFiniteNumber(zLevel) ? zLevel : LAND_Z_HPA;
    const mask = buildLandMask(slp);
    if (!mask) return null;

    // Cota defensiva: la malla nunca puede exceder las dimensiones reales de la
    // máscara aunque lats/lons y slp no coincidan exactamente.
    const rows = Math.min(lats.length, mask.length);
    const cols = Math.min(lons.length, mask[0] ? mask[0].length : 0);
    if (rows < 1 || cols < 1) return null;

    const dLat = lats.length > 1 ? Math.abs(Number(lats[1]) - Number(lats[0])) : 0;
    const dLon = lons.length > 1 ? Math.abs(Number(lons[1]) - Number(lons[0])) : 0;

    const x = [];
    const y = [];
    const zs = [];
    const i = [];
    const j = [];
    const k = [];
    let next = 0;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (!mask[r][c]) continue;

        const lat0 = Number(lats[r]);
        const lon0 = Number(lons[c]);
        let lat1;
        let lon1;

        if (r + 1 < rows) {
          lat1 = Number(lats[r + 1]);
        } else {
          // Borde del dominio: se cierra media celda hacia fuera para que el
          // continente alcance el marco y no quede una muesca de una celda.
          const prev = Number(lats[r - 1]);
          lat1 = lat0 + (lat0 >= prev ? 1 : -1) * (dLat / 2);
        }

        if (c + 1 < cols) {
          lon1 = Number(lons[c + 1]);
        } else {
          const prev = Number(lons[c - 1]);
          lon1 = lon0 + (lon0 >= prev ? 1 : -1) * (dLon / 2);
        }

        x.push(lon0, lon1, lon1, lon0);
        y.push(lat0, lat0, lat1, lat1);
        zs.push(z, z, z, z);

        i.push(next, next);
        j.push(next + 1, next + 2);
        k.push(next + 2, next + 3);
        next += 4;
      }
    }

    if (next === 0) return null;
    return { x, y, z: zs, i, j, k };
  }

  /**
   * Piso cartográfico del relieve: el mapa 2D proyectado en el plano z = 0.
   *
   * Devuelve dos matrices paralelas:
   *   z     -> 0 sobre el océano, null sobre tierra (agujero del continente)
   *   color -> ΔP cuantizado en bandas de `FLOOR_BAND_HPA` hPa
   *
   * La cuantización reproduce las bandas de contornos rellenos de la figura
   * original: el piso se lee como mapa y el volumen emerge por encima. Al
   * compartir colorscale y cmin/cmax con el domo, en planta y en relieve
   * "mismo color = misma sobrepresión".
   */
  function buildFloorSurface(slp, threshold, bandHpa) {
    const base = isFiniteNumber(threshold) ? threshold : THRESHOLD_HPA;
    const band = isFiniteNumber(bandHpa) && bandHpa > 0 ? bandHpa : FLOOR_BAND_HPA;
    const mask = buildLandMask(slp);
    if (!mask) return null;

    const z = new Array(mask.length);
    const color = new Array(mask.length);
    for (let r = 0; r < mask.length; r += 1) {
      const rowZ = new Array(mask[r].length);
      const rowC = new Array(mask[r].length);
      for (let c = 0; c < mask[r].length; c += 1) {
        if (mask[r][c]) {
          rowZ[c] = null;
          rowC[c] = null;
          continue;
        }
        rowZ[c] = 0;
        const value = slp[r][c];
        const over = isFiniteNumber(value) && value > base ? value - base : 0;
        rowC[c] = Math.floor(over / band) * band;
      }
      z[r] = rowZ;
      color[r] = rowC;
    }
    return { z, color };
  }

  /**
   * Integral visual (auditoría). Usa el umbral fijo 1020 hPa y el área esférica
   * real. NO es una métrica oficial: se compara contra el payload, nunca lo
   * sustituye.
   */
  function visualVolumeIntegral(slp, lats, lons, threshold) {
    const base = isFiniteNumber(threshold) ? threshold : THRESHOLD_HPA;
    const areas = computeCellAreasKm2(lats, lons);
    if (!areas || !Array.isArray(slp)) return null;

    let areaKm2 = 0;
    let volume = 0;

    for (let r = 0; r < slp.length; r += 1) {
      const src = slp[r];
      if (!Array.isArray(src)) return null;
      for (let c = 0; c < src.length; c += 1) {
        const value = src[c];
        if (!isFiniteNumber(value)) continue;
        const cell = areas[r][c];
        if (value >= base) areaKm2 += cell;
        const over = value - base;
        if (over > 0) volume += over * cell;
      }
    }

    const areaMkm2 = areaKm2 / 1e6;
    const ivol = volume / 1e6;
    return {
      areaMkm2: roundTo(areaMkm2, 3),
      ivol: roundTo(ivol, 3),
      hEff: areaMkm2 > 0.05 ? roundTo(ivol / areaMkm2, 2) : 0
    };
  }

  /**
   * Auditoría visual vs. oficial.
   *
   * El umbral de alerta depende de la RESOLUCIÓN publicada: a 0.5° la capa
   * visual acumula suavizado σ = 1 celda nativa más un submuestreo 4×4, y la
   * diferencia medida en el archivo real llega a ±1.8 %. Un umbral fijo de
   * 0.5 % se dispararía en días perfectamente normales. Bajo I_vol = 5
   * hPa·M km² el porcentaje deja de ser informativo: se muestra solo Δ absoluto.
   */
  function auditTolerance(officialIvol, visualIvol, stepDeg) {
    const official = Number(officialIvol);
    const visual = Number(visualIvol);
    const step = isFiniteNumber(Number(stepDeg)) && Number(stepDeg) > 0
      ? Number(stepDeg)
      : 0.5;

    if (!Number.isFinite(official) || !Number.isFinite(visual) || official <= 0) {
      return {
        available: false,
        level: 'unavailable',
        showPct: false,
        deltaAbs: null,
        deltaPct: null,
        tolerancePct: step <= RESOLUTION_BREAK ? TOLERANCE_FINE_PCT : TOLERANCE_COARSE_PCT
      };
    }

    const deltaAbs = roundTo(visual - official, 3);
    const showPct = Math.abs(official) >= IVOL_PCT_MIN;
    const deltaPct = showPct ? roundTo((deltaAbs / official) * 100, 2) : null;
    const tolerancePct = step <= RESOLUTION_BREAK
      ? TOLERANCE_FINE_PCT
      : TOLERANCE_COARSE_PCT;
    const amberPct = step <= RESOLUTION_BREAK ? AMBER_FINE_PCT : AMBER_COARSE_PCT;

    let level = 'reference';
    if (showPct) {
      const magnitude = Math.abs(deltaPct);
      if (magnitude <= tolerancePct) level = 'ok';
      else if (magnitude <= amberPct) level = 'warn';
      else level = 'alert';
    }

    return {
      available: true,
      level,
      showPct,
      deltaAbs,
      deltaPct,
      tolerancePct,
      amberPct
    };
  }

  /**
   * Equivalente hidrostático de masa atmosférica excedente.
   *   m = (1/g) ∫ ΔP dA
   * Con I_vol en hPa·M km²:  1 hPa·M km² = 1e14 N, luego m_kg = I_vol·1e14/g.
   * Devuelve el valor en 10^14 kg.
   */
  function excessAtmosphereMass10e14(ivolHpaMkm2) {
    const ivol = Number(ivolHpaMkm2);
    if (!Number.isFinite(ivol) || ivol <= 0) return null;
    const massKg = (ivol * 1e14) / GRAVITY;
    return roundTo(massKg / 1e14, 3);
  }

  /**
   * Condición NECESARIA de dominancia subtropical.
   *
   * H̄_eff es la media de (P − 1020) sobre la región ≥ 1020 hPa, por lo que no
   * puede superar el máximo global del campo. Si supera al máximo del núcleo
   * subtropical, el pico del domo está FUERA de CORE_DOMAIN y la masa integrada
   * está dominada por un sistema extratropical o subpolar (caso real:
   * 2000-09-08, máximo de 1049.54 hPa a 56°S, muy fuera del APS).
   */
  function isSubtropicalDominant(pMaxFit, hEff) {
    const pMax = Number(pMaxFit);
    const h = Number(hEff);
    if (!Number.isFinite(pMax) || !Number.isFinite(h)) return null;
    return pMax - THRESHOLD_HPA >= h - 0.05;
  }

  /**
   * Sello de naturaleza temporal. `temporal_kind` está documentado en la
   * metodología, pero el payload actual no lo publica por modelo: se deriva de
   * `is_forecast` y de la hora real del documento de rejilla, sin inventar datos.
   */
  function resolveTemporalKind(model, forecastHour) {
    if (!model || typeof model !== 'object') {
      return { label: 'No declarado', detail: 'Modelo sin metadatos temporales' };
    }
    if (model.is_forecast) {
      const hours = Number.isInteger(forecastHour) ? forecastHour : null;
      return {
        label: hours === null ? 'Instantáneo (pronóstico)' : `Instantáneo +${hours} h`,
        detail: 'Campo sinóptico instantáneo en la hora de pronóstico. No es un promedio diario.'
      };
    }
    if (model.id === 'era5_reanalysis') {
      return {
        label: 'Media diaria 24 h',
        detail: 'Promedio diario que filtra la variabilidad subdiurna.'
      };
    }
    if (typeof model.id === 'string' && /climat/i.test(model.id)) {
      return {
        label: 'Normal mensual',
        detail: 'Normal climatológica de campo; no es un día observado.'
      };
    }
    return { label: 'No declarado', detail: 'El payload no declara la agregación temporal.' };
  }

  /**
   * Resolución efectiva de la rejilla publicada, en grados.
   */
  function effectiveResolution(lats) {
    if (!Array.isArray(lats) || lats.length < 2) return null;
    const step = Math.abs(Number(lats[1]) - Number(lats[0]));
    if (!(step > 0)) return null;
    return roundTo(step, 3);
  }

  /**
   * Aspecto geográfico del cubo 3D y escala vertical honesta.
   *
   * El eje Z está en hPa, no en metros, de modo que no existe una "exageración
   * vertical" geográfica: lo verificable es la equivalencia km/hPa en pantalla.
   */
  function buildAspect(lats, lons, aspectZ) {
    if (!Array.isArray(lats) || !Array.isArray(lons)) return null;
    if (lats.length < 2 || lons.length < 2) return null;
    const zAspect = isFiniteNumber(aspectZ) ? aspectZ : DEFAULT_ASPECT_Z;

    const lat0 = Number(lats[0]);
    const lat1 = Number(lats[lats.length - 1]);
    const lon0 = Number(lons[0]);
    const lon1 = Number(lons[lons.length - 1]);
    const meanLat = (lat0 + lat1) / 2;
    const spanKmY = Math.abs(lat1 - lat0) * KM_PER_DEG_LAT;
    const spanKmX = Math.abs(lon1 - lon0) * KM_PER_DEG_LAT *
      Math.cos((meanLat * Math.PI) / 180);
    const norm = Math.max(spanKmX, spanKmY);
    if (!(norm > 0)) return null;

    return {
      ratio: {
        x: roundTo(spanKmX / norm, 4),
        y: roundTo(spanKmY / norm, 4),
        z: roundTo(zAspect, 4)
      },
      spanKmX: roundTo(spanKmX, 1),
      spanKmY: roundTo(spanKmY, 1),
      meanLat: roundTo(meanLat, 2)
    };
  }

  function verticalScaleKmPerHpa(aspect, zMax) {
    if (!aspect || !isFiniteNumber(Number(zMax)) || Number(zMax) <= 0) return null;
    if (!(aspect.ratio.x > 0)) return null;
    return roundTo((aspect.ratio.z / aspect.ratio.x) * aspect.spanKmX / Number(zMax), 1);
  }

  /**
   * Etiquetas de ejes en notación geográfica (°W / °S).
   */
  function axisTicks(values, stepTarget) {
    if (!Array.isArray(values) || values.length === 0) {
      return { vals: [], text: [] };
    }
    const min = Math.min.apply(null, values.map(Number));
    const max = Math.max.apply(null, values.map(Number));
    const step = isFiniteNumber(stepTarget) && stepTarget > 0 ? stepTarget : 10;
    const start = Math.ceil(min / step) * step;
    const vals = [];
    const text = [];
    for (let v = start; v <= max + 1e-6; v += step) {
      const rounded = roundTo(v, 2);
      vals.push(rounded);
      text.push(`${Math.abs(rounded)}°${rounded < 0 ? 'W' : 'E'}`);
    }
    return { vals, text };
  }

  function latitudeTicks(values, stepTarget) {
    const raw = axisTicks(values, stepTarget);
    return {
      vals: raw.vals,
      text: raw.vals.map((v) => `${Math.abs(v)}°S`)
    };
  }

  function formatNumber(value, digits) {
    return isFiniteNumber(Number(value)) ? Number(value).toFixed(digits) : 'N/D';
  }

  /**
   * Candidatos a escenario sinóptico.
   *
   * Aplica, en este orden y de forma OBLIGATORIA:
   *   1. Extensión mínima (MIN_SCENARIO_AREA_MKM2) para descartar el mínimo de mayo.
   *   2. Masa integrada estrictamente positiva.
   *   3. Dominancia subtropical: P_max,core − 1020 ≥ H̄_eff.
   *
   * El punto 3 es una condición NECESARIA: H̄_eff es la media de (P−1020) sobre
   * la región ≥ 1020 hPa y no puede superar el máximo global del campo. Si
   * supera al máximo del núcleo subtropical, el pico del domo está fuera de
   * CORE_DOMAIN y la masa está dominada por un sistema extratropical o
   * subpolar (caso real: 2000-09-08, máximo de 1049.54 hPa a 56°S).
   */
  function buildScenarioCandidates(model) {
    const out = [];
    if (!model || !Array.isArray(model.dates)) return out;
    const n = model.dates.length;
    for (let i = 0; i < n; i += 1) {
      const area = model.area_1020 ? model.area_1020[i] : null;
      const ivol = model.vol_integral ? model.vol_integral[i] : null;
      const hEff = model.h_eff ? model.h_eff[i] : null;
      const pMax = model.p_max_fit ? model.p_max_fit[i] : null;
      if (!isFiniteNumber(area) || !isFiniteNumber(ivol)) continue;
      if (area < MIN_SCENARIO_AREA_MKM2) continue;
      if (!(ivol > 0)) continue;
      if (isSubtropicalDominant(pMax, hEff) !== true) continue;
      out.push({ date: model.dates[i], area, ivol, hEff, pMax });
    }
    return out;
  }

  /**
   * Par real (A, B) de extensión equivalente y masa contrastante.
   *
   * Algoritmo EXACTO en O(n log n):
   *   - Orden ascendente por A.
   *   - Dos punteros: para cada i, la ventana [i, r(i)] contiene todos los días
   *     con A ≤ A_i · (1 + maxDelta). r(i) es monótono no decreciente.
   *   - Deques monótonos para el máximo y el mínimo de I_vol dentro de la ventana.
   *   - Candidato por ventana: razón max/min.
   *
   * Exactitud: si el par (k, m) está en la ventana de i, entonces
   *   A_m − A_k ≤ A_m − A_i ≤ 0.03·A_i ≤ 0.03·A_k,
   * de modo que el par (min, max) de la ventana siempre cumple la restricción.
   * No hay pérdida por bordes de bin. Validado contra fuerza bruta exhaustiva
   * sobre el archivo real: 11.8482 vs 11.85.
   */
  function slidingWindowScenarioPair(candidates, options) {
    const opts = options || {};
    const maxDelta = isFiniteNumber(opts.maxDeltaRatio) ? opts.maxDeltaRatio : SCENARIO_MAX_DELTA_RATIO;
    const minArea = isFiniteNumber(opts.minArea) ? opts.minArea : null;
    const maxArea = isFiniteNumber(opts.maxArea) ? opts.maxArea : null;

    const pool = candidates
      .filter((d) => (minArea === null || d.area >= minArea) &&
        (maxArea === null || d.area <= maxArea))
      .slice()
      .sort((a, b) => (a.area - b.area) || (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    const n = pool.length;
    const empty = {
      available: false,
      poolCount: n,
      maxDeltaRatio: maxDelta,
      minArea,
      maxArea,
      low: null,
      high: null,
      ratio: null
    };
    if (n < 2) return empty;

    const maxQ = new Int32Array(n);
    const minQ = new Int32Array(n);
    let maxHead = 0;
    let maxTail = 0;
    let minHead = 0;
    let minTail = 0;
    let best = null;
    let r = -1;

    for (let i = 0; i < n; i += 1) {
      const limit = pool[i].area * (1 + maxDelta);
      while (r + 1 < n && pool[r + 1].area <= limit) {
        r += 1;
        while (maxTail > maxHead && pool[maxQ[maxTail - 1]].ivol <= pool[r].ivol) maxTail -= 1;
        maxQ[maxTail] = r;
        maxTail += 1;
        while (minTail > minHead && pool[minQ[minTail - 1]].ivol >= pool[r].ivol) minTail -= 1;
        minQ[minTail] = r;
        minTail += 1;
      }
      while (maxHead < maxTail && maxQ[maxHead] < i) maxHead += 1;
      while (minHead < minTail && minQ[minHead] < i) minHead += 1;
      if (maxHead < maxTail && minHead < minTail) {
        const high = pool[maxQ[maxHead]];
        const low = pool[minQ[minHead]];
        if (high.date !== low.date && low.ivol > 0) {
          const ratio = high.ivol / low.ivol;
          if (!best || ratio > best.ratio + 1e-12) best = { ratio, low, high };
        }
      }
    }

    if (!best) return empty;
    return {
      available: true,
      poolCount: n,
      maxDeltaRatio: maxDelta,
      minArea,
      maxArea,
      low: best.low,
      high: best.high,
      ratio: roundTo(best.ratio, 2)
    };
  }

  /**
   * Techo vertical COMPARTIDO por las dos escenas.
   * Nunca debe calcularse un zMax por escena: el Escenario A (H̄ ≈ 0.84 hPa)
   * se estiraría hasta parecer tan alto como el B (H̄ ≈ 7.78 hPa).
   */
  function sharedZRange(peakA, peakB) {
    const peaks = [];
    if (isFiniteNumber(Number(peakA))) peaks.push(Number(peakA));
    if (isFiniteNumber(Number(peakB))) peaks.push(Number(peakB));
    if (peaks.length === 0) return { zMax: 1, peak: 0 };
    const peak = Math.max.apply(null, peaks);
    return { zMax: Math.max(1, Math.ceil(peak)), peak: roundTo(peak, 2) };
  }

  /** Pico de sobrepresión (hPa) de una matriz de domo con NaN. */
  function maxOverpressure(domeMatrix) {
    if (!Array.isArray(domeMatrix)) return 0;
    let peak = 0;
    for (let r = 0; r < domeMatrix.length; r += 1) {
      const row = domeMatrix[r];
      if (!Array.isArray(row)) continue;
      for (let c = 0; c < row.length; c += 1) {
        if (row[c] > peak) peak = row[c];
      }
    }
    return roundTo(peak, 2);
  }

  /** Extrae la cámara de un evento `plotly_relayout` de una escena 3D. */
  function extractCamera(eventData) {
    if (!eventData || typeof eventData !== 'object') return null;
    const direct = eventData['scene.camera'];
    if (direct && direct.eye && isFiniteNumber(Number(direct.eye.x))) return direct;
    const eye = eventData['scene.camera.eye'];
    if (eye && isFiniteNumber(Number(eye.x))) {
      return { eye: { x: Number(eye.x), y: Number(eye.y), z: Number(eye.z) } };
    }
    return null;
  }

  /** Comparación de cámaras con tolerancia, para cortar el eco entre escenas. */
  function sameCamera(a, b, epsilon) {
    const eps = isFiniteNumber(epsilon) ? epsilon : CAMERA_EPSILON;
    if (!a || !b || !a.eye || !b.eye) return false;
    return Math.abs(Number(a.eye.x) - Number(b.eye.x)) < eps &&
      Math.abs(Number(a.eye.y) - Number(b.eye.y)) < eps &&
      Math.abs(Number(a.eye.z) - Number(b.eye.z)) < eps;
  }

  /** Trazas de una escena de comparación: plano umbral, domo y continente. */
  function scenarioSceneTraces(grid, zMax, domeOverride) {
    const dome = Array.isArray(domeOverride)
      ? domeOverride
      : buildDomeMatrix(grid.slp, THRESHOLD_HPA);
    const traces = [];

    const floor = buildFloorSurface(grid.slp, THRESHOLD_HPA, FLOOR_BAND_HPA);
    traces.push({
      type: 'surface',
      name: 'Mapa 2D del umbral 1020 hPa',
      x: grid.lons,
      y: grid.lats,
      z: floor ? floor.z : null,
      surfacecolor: floor ? floor.color : null,
      colorscale: FLOOR_COLORSCALE,
      cmin: 0,
      cmax: zMax,
      showscale: false,
      opacity: 1,
      hoverinfo: 'skip',
      lighting: { ambient: 1, diffuse: 0, specular: 0, roughness: 1 },
      contours: { x: { show: false }, y: { show: false }, z: { show: false } }
    });

    traces.push({
      type: 'surface',
      name: 'Domo barométrico',
      x: grid.lons,
      y: grid.lats,
      z: dome,
      customdata: grid.slp,
      colorscale: COLORSCALE,
      cmin: 0,
      cmax: zMax,
      connectgaps: false,
      hovertemplate:
        'Lon %{x:.2f}° · Lat %{y:.2f}°' +
        '<br>P = %{customdata:.2f} hPa' +
        '<br>ΔP = %{z:.2f} hPa<extra></extra>',
      showscale: false,
      contours: {
        x: { show: false },
        y: { show: false },
        z: {
          show: true,
          usecolormap: false,
          color: 'rgba(241, 245, 249, 0.5)',
          width: 1,
          start: 0,
          end: zMax,
          size: 2
        }
      },
      lighting: { ambient: 0.92, diffuse: 0.32, specular: 0.05, roughness: 0.9 }
    });

    const land = buildLandQuads(grid.lats, grid.lons, grid.slp, LAND_Z_HPA);
    if (land) {
      traces.push({
        type: 'mesh3d',
        name: 'Continente',
        x: land.x,
        y: land.y,
        z: land.z,
        i: land.i,
        j: land.j,
        k: land.k,
        color: '#7c8ba1',
        opacity: 1,
        flatshading: true,
        hoverinfo: 'skip',
        lighting: { ambient: 1, diffuse: 0.18, specular: 0 }
      });
    }

    return { traces, dome, peak: maxOverpressure(dome) };
  }

  /**
   * Submuestreo determinista de columnas de sobrepresión.
   *
   * Recorre las celdas en orden fila-mayor con P > umbral y selecciona `count`
   * de ellas con paso uniforme. Al ser determinista, el mismo día produce
   * siempre las mismas columnas (no hay aleatoriedad ni reordenamiento).
   */
  function sampledColumns(slp, lats, lons, count, threshold) {
    const base = isFiniteNumber(threshold) ? threshold : THRESHOLD_HPA;
    const target = Math.max(1, Math.floor(isFiniteNumber(count) ? count : COLUMN_DEFAULT_DENSITY));
    if (!Array.isArray(slp) || !Array.isArray(lats) || !Array.isArray(lons)) return [];

    const candidates = [];
    for (let r = 0; r < slp.length; r += 1) {
      const row = slp[r];
      if (!Array.isArray(row)) continue;
      for (let c = 0; c < row.length; c += 1) {
        const value = row[c];
        if (!isFiniteNumber(value) || value <= base) continue;
        candidates.push({
          lon: Number(lons[c]),
          lat: Number(lats[r]),
          dp: roundTo(value - base, 2)
        });
      }
    }

    if (candidates.length === 0) return [];
    if (candidates.length <= target) return candidates;

    const stride = candidates.length / target;
    const picked = [];
    for (let k = 0; k < target; k += 1) {
      picked.push(candidates[Math.floor(k * stride)]);
    }
    return picked;
  }

  /**
   * Trazas de las columnas de sobrepresión local ΔP.
   *
   * MAGNITUD ESCALAR, no flujo. Un anticiclón se caracteriza por subsidencia
   * (w < 0): dibujar una punta de flecha ascendente induciría a error
   * conceptual, por eso los segmentos no llevan cabeza y el extremo superior
   * se marca con un círculo discreto.
   */
  function buildColumnTraces(columns) {
    if (!Array.isArray(columns) || columns.length === 0) return [];

    const x = [];
    const y = [];
    const z = [];
    columns.forEach((column) => {
      x.push(column.lon, column.lon, null);
      y.push(column.lat, column.lat, null);
      z.push(0, column.dp, null);
    });

    return [
      {
        type: 'scatter3d',
        mode: 'lines',
        name: 'Columnas de sobrepresión local',
        x: x,
        y: y,
        z: z,
        line: { color: COLUMN_COLOR, width: 3 },
        hoverinfo: 'skip',
        showlegend: false
      },
      {
        type: 'scatter3d',
        mode: 'markers',
        name: 'Sobrepresión local',
        x: columns.map((column) => column.lon),
        y: columns.map((column) => column.lat),
        z: columns.map((column) => column.dp),
        marker: {
          size: 3,
          color: COLUMN_MARKER_COLOR,
          symbol: 'circle',
          line: { width: 0 }
        },
        hovertemplate:
          'Lon %{x:.2f}° · Lat %{y:.2f}°' +
          '<br>ΔP = %{z:.2f} hPa (escalar)<extra></extra>',
        showlegend: false
      }
    ];
  }

  // ---------------------------------------------------------------------------
  // Clase principal de la vista 3D
  // ---------------------------------------------------------------------------

  class Surface3D {
    constructor(options) {
      const config = options || {};
      this.gridStore = config.gridStore || null;
      this.elementId = config.elementId || 'surface3dChart';
      this.sectionId = config.sectionId || 'surface3dSection';
      // Acceso al payload por id de modelo: el comparador usa SIEMPRE ERA5,
      // con independencia de cuál sea el modelo activo en la línea de tiempo.
      this.getModelById = typeof config.getModelById === 'function'
        ? config.getModelById
        : () => null;

      this.date = null;
      this.model = null;
      this.zMode = '14';
      this.zMax = 14;
      this._requestToken = 0;
      this._visible = false;
      this._hasPlot = false;
      this._observer = null;
      this._grid = null;
      this._gridProvided = false;

      this._compareOpen = false;
      this._compareToken = 0;
      this._comparePlotted = false;
      this._compareCamera = null;
      this._cameraLast = { a: null, b: null };
      this._cameraHandlers = null;

      this.columnsOn = false;
      this.columnCount = COLUMN_DEFAULT_DENSITY;

      this.init();
    }

    // -- Ciclo de vida --------------------------------------------------------

    init() {
      this.bindControls();
      this.initColumnControls();
      this.initCompareControls();
      this.initObserver();
    }

    bindControls() {
      const buttons = document.querySelectorAll('[data-surface-z]');
      buttons.forEach((button) => {
        button.addEventListener('click', () => {
          this.zMode = button.dataset.surfaceZ;
          buttons.forEach((other) => other.classList.toggle('active', other === button));
          if (this._visible) this.render();
        });
      });
    }

    initObserver() {
      const section = document.getElementById(this.sectionId);
      if (!section || typeof IntersectionObserver === 'undefined') {
        this._visible = true;
        this.render();
        return;
      }
      this._observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          this._visible = true;
          this.render();
        });
      }, { rootMargin: '160px' });
      this._observer.observe(section);
    }

    /**
     * Única entrada de estado desde main.js.
     *
     * La rejilla llega YA resuelta por el orquestador (la misma que alimenta los
     * mapas). Esto evita una segunda descarga del mismo documento y, sobre todo,
     * evita la carrera de `GridStore.getGrid`, que aborta la petición anterior en
     * vuelo: si la vista 3D pidiera su propia rejilla, cancelaría la del mapa.
     */
    setContext(context) {
      const next = context || {};
      const date = next.date || null;
      const model = next.model || null;
      const modelId = model && model.id ? model.id : null;
      const hasGrid = Object.prototype.hasOwnProperty.call(next, 'grid');
      const changed = date !== this.date || modelId !== (this.model ? this.model.id : null);

      this.date = date;
      this.model = model;

      if (hasGrid) {
        this._grid = next.grid || null;
        this._gridProvided = true;
      } else if (changed) {
        this._grid = null;
        this._gridProvided = false;
      }

      if (this._visible && (changed || hasGrid)) this.render();
    }

    // -- Renderizado ----------------------------------------------------------

    async render() {
      if (!this._visible) return;
      const token = ++this._requestToken;

      const element = document.getElementById(this.elementId);
      if (!element) return;

      if (!this.date || !this.model) {
        this.setStatus('Sin fecha o modelo activo.', 'idle');
        this.clearAudit();
        return;
      }

      if (!this.model.id) {
        this.setStatus('Modelo sin identificador de rejilla.', 'idle');
        return;
      }

      let grid = this._grid;
      if (!grid && !this._gridProvided) {
        // Respaldo: solo si nadie inyectó la rejilla (uso aislado del módulo).
        this.setStatus('Cargando campo 2D real…', 'loading');
        try {
          grid = this.gridStore ? await this.gridStore.getGrid(this.model.id, this.date) : null;
        } catch (error) {
          console.warn(`[3D] ${error.message}`);
          grid = null;
        }
        if (token !== this._requestToken) return;
        this._grid = grid;
      }

      if (!grid || !Array.isArray(grid.lats) || !Array.isArray(grid.slp)) {
        this.setStatus('Campo 2D no disponible para esta fecha/modelo.', 'empty');
        this.clearAudit();
        return;
      }

      if (token !== this._requestToken) return;

      try {
        this.renderScene(element, grid);
        this.setStatus(null, 'ready');
        this.renderAudit(grid);
        this.renderMeta(grid);
      } catch (error) {
        console.error('[3D] Error al construir el relieve barométrico:', error);
        this.setStatus('No fue posible construir el relieve 3D.', 'empty');
      }
    }

    resolveZMax(domeMatrix) {
      if (this.zMode !== 'auto') {
        const fixed = Number(this.zMode);
        return isFiniteNumber(fixed) && fixed > 0 ? fixed : 14;
      }
      let peak = 0;
      for (let r = 0; r < domeMatrix.length; r += 1) {
        const row = domeMatrix[r];
        for (let c = 0; c < row.length; c += 1) {
          const value = row[c];
          if (value > peak) peak = value;
        }
      }
      return Math.max(1, Math.ceil(peak));
    }

    renderScene(element, grid) {
      if (typeof global.Plotly === 'undefined') {
        this.setStatus('Plotly no está disponible en esta página.', 'empty');
        return;
      }

      const slp = grid.slp;
      const lats = grid.lats;
      const lons = grid.lons;

      const dome = buildDomeMatrix(slp, THRESHOLD_HPA);
      const floor = buildFloorSurface(slp, THRESHOLD_HPA, FLOOR_BAND_HPA);
      const land = buildLandQuads(lats, lons, slp, LAND_Z_HPA);
      this.zMax = this.resolveZMax(dome);

      // Pico real del domo: si supera el techo fijo, el relieve queda recortado
      // y hay que declararlo en pantalla en lugar de ocultarlo.
      let domePeak = 0;
      for (let r = 0; r < dome.length; r += 1) {
        const row = dome[r];
        for (let c = 0; c < row.length; c += 1) {
          if (row[c] > domePeak) domePeak = row[c];
        }
      }
      this._domePeak = domePeak;

      // Metadatos del par dinámico: SOLO valores oficiales del payload.
      const official = this.officialSnapshot();
      const coreZ = official.pMax !== null
        ? Math.max(0.02, roundTo(official.pMax - THRESHOLD_HPA, 2))
        : null;

      const traces = [];

      traces.push({
        type: 'surface',
        name: 'Mapa 2D del umbral 1020 hPa',
        x: lons,
        y: lats,
        z: floor.z,
        surfacecolor: floor.color,
        colorscale: FLOOR_COLORSCALE,
        cmin: 0,
        cmax: this.zMax,
        showscale: false,
        opacity: 1,
        hoverinfo: 'skip',
        lighting: { ambient: 1, diffuse: 0, specular: 0, roughness: 1 },
        contours: {
          x: { show: false },
          y: { show: false },
          z: { show: false }
        }
      });

      traces.push({
        type: 'surface',
        name: 'Domo barométrico',
        x: lons,
        y: lats,
        z: dome,
        customdata: slp,
        colorscale: COLORSCALE,
        cmin: 0,
        cmax: this.zMax,
        connectgaps: false,
        hovertemplate:
          'Lon %{x:.2f}° · Lat %{y:.2f}°' +
          '<br>P = %{customdata:.2f} hPa' +
          '<br>ΔP = %{z:.2f} hPa<extra></extra>',
        colorbar: {
          title: { text: 'ΔP<br>(hPa)', font: { size: 10, color: '#e2e8f0' } },
          thickness: 10,
          len: 0.62,
          tickfont: { size: 9, color: '#cbd5e1' },
          outlinewidth: 0,
          bgcolor: 'rgba(0,0,0,0)'
        },
        contours: {
          x: { show: false },
          y: { show: false },
          z: {
            show: true,
            usecolormap: false,
            color: 'rgba(241, 245, 249, 0.8)',
            width: 1,
            start: 0,
            end: this.zMax,
            size: 2
          }
        },
        lighting: { ambient: 0.92, diffuse: 0.32, specular: 0.05, roughness: 0.9 }
      });

      if (land) {
        traces.push({
          type: 'mesh3d',
          name: 'Continente',
          x: land.x,
          y: land.y,
          z: land.z,
          i: land.i,
          j: land.j,
          k: land.k,
          color: '#7c8ba1',
          opacity: 1,
          flatshading: true,
          hoverinfo: 'skip',
          lighting: { ambient: 1, diffuse: 0.18, specular: 0 }
        });
      }

      const markers = this.buildPairMarkers(official, coreZ);
      markers.forEach((trace) => traces.push(trace));

      if (this.columnsOn) {
        const columns = sampledColumns(slp, lats, lons, this.columnCount, THRESHOLD_HPA);
        buildColumnTraces(columns).forEach((trace) => traces.push(trace));
      }

      const aspect = buildAspect(lats, lons, DEFAULT_ASPECT_Z);
      const xTicks = axisTicks(lons, 10);
      const yTicks = latitudeTicks(lats, 10);

      const layout = {
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        margin: { l: 0, r: 0, t: 0, b: 0 },
        font: { family: 'Outfit, sans-serif', color: '#cbd5e1', size: 10 },
        showlegend: false,
        scene: {
          bgcolor: 'transparent',
          aspectmode: 'manual',
          aspectratio: aspect ? aspect.ratio : { x: 1, y: 0.85, z: DEFAULT_ASPECT_Z },
          camera: { eye: { x: 1.15, y: -1.45, z: 0.9 } },
          xaxis: {
            title: { text: 'Longitud', font: { size: 10, color: '#e2e8f0' } },
            tickvals: xTicks.vals,
            ticktext: xTicks.text,
            tickfont: { size: 9, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          },
          yaxis: {
            title: { text: 'Latitud', font: { size: 10, color: '#e2e8f0' } },
            tickvals: yTicks.vals,
            ticktext: yTicks.text,
            tickfont: { size: 9, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          },
          zaxis: {
            title: {
              text: 'Sobrepresión (P − 1020 hPa)',
              font: { size: 10, color: '#e2e8f0' }
            },
            range: [0, this.zMax],
            tickfont: { size: 9, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          }
        }
      };

      if (this._hasPlot) {
        global.Plotly.react(element, traces, layout, PLOT_CONFIG);
      } else {
        global.Plotly.newPlot(element, traces, layout, PLOT_CONFIG);
        this._hasPlot = true;
      }
    }

    /**
     * Núcleo (+) y centroide (◇) del par dinámico, posicionados con los
     * valores OFICIALES del payload. Son referencia de lectura, no métricas
     * derivadas de la superficie.
     */
    buildPairMarkers(official, coreZ) {
      const traces = [];
      if (coreZ === null || official.latCore === null || official.lonCore === null) {
        return traces;
      }
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        name: 'Núcleo (+)',
        x: [official.lonCore],
        y: [official.latCore],
        z: [coreZ],
        marker: {
          size: 4.5,
          color: '#f59e0b',
          symbol: 'cross',
          line: { width: 1, color: '#0b1a33' }
        },
        hovertemplate:
          'Núcleo (+)' +
          `<br>Lon ${formatNumber(official.lonCore, 2)}° · Lat ${formatNumber(official.latCore, 2)}°` +
          `<br>P<sub>max</sub> = ${formatNumber(official.pMax, 2)} hPa<extra></extra>`
      });

      if (official.latCentroid !== null && official.lonCentroid !== null) {
        const centroidZ = coreZ === null ? 0.02 : Math.max(0.02, coreZ * 0.55);
        traces.push({
          type: 'scatter3d',
          mode: 'markers',
          name: 'Centroide (◇)',
          x: [official.lonCentroid],
          y: [official.latCentroid],
          z: [centroidZ],
          marker: {
            size: 4,
            color: '#00d2ff',
            symbol: 'diamond',
            line: { width: 1, color: '#0b1a33' }
          },
          hovertemplate:
            'Centroide (◇)' +
            `<br>Lon ${formatNumber(official.lonCentroid, 2)}° · Lat ${formatNumber(official.latCentroid, 2)}°<extra></extra>`
        });
      }

      return traces;
    }

    // -- Lectura del payload oficial -----------------------------------------

    /**
     * Extrae A_1020, I_vol, H̄_eff, P_max y el par dinámico para la fecha
     * activa. Es la ÚNICA fuente de cifras oficiales de esta vista.
     */
    officialSnapshot() {
      const empty = {
        available: false,
        index: -1,
        area: null,
        ivol: null,
        hEff: null,
        pMax: null,
        latCore: null,
        lonCore: null,
        latCentroid: null,
        lonCentroid: null,
        dominant: null
      };
      if (!this.model || !this.date) return empty;
      const dates = this.model.dates;
      if (!Array.isArray(dates)) return empty;
      const index = dates.indexOf(this.date);
      if (index === -1) return empty;

      const pick = (key) => {
        const arr = this.model[key];
        return Array.isArray(arr) && index < arr.length ? arr[index] : null;
      };

      const area = pick('area_1020');
      const ivol = pick('vol_integral');
      const hEff = pick('h_eff');
      const pMax = pick('p_max_fit');

      return {
        available: area !== null || ivol !== null,
        index,
        area,
        ivol,
        hEff,
        pMax,
        latCore: pick('lat_core'),
        lonCore: pick('lon_core'),
        latCentroid: pick('lat_centroid'),
        lonCentroid: pick('lon_centroid'),
        dominant: isSubtropicalDominant(pMax, hEff)
      };
    }

    // -- Panel de integridad numérica (D3) -----------------------------------

    renderAudit(grid) {
      const official = this.officialSnapshot();
      const step = effectiveResolution(grid.lats);
      const visual = visualVolumeIntegral(grid.slp, grid.lats, grid.lons, THRESHOLD_HPA);
      const audit = auditTolerance(
        official.ivol,
        visual ? visual.ivol : null,
        step
      );

      const setText = (id, text) => {
        const node = document.getElementById(id);
        if (node) node.textContent = text;
      };

      setText('surface3dArea', official.available ? formatNumber(official.area, 2) : 'N/D');
      setText('surface3dIvol', official.available ? formatNumber(official.ivol, 2) : 'N/D');
      setText('surface3dHeff', official.available ? formatNumber(official.hEff, 2) : 'N/D');

      const mass = excessAtmosphereMass10e14(official.ivol);
      setText(
        'surface3dMass',
        mass === null ? 'N/D' : `${formatNumber(mass, 2)} × 10¹⁴ kg`
      );

      const seal = document.getElementById('surface3dAuditSeal');
      if (seal) {
        const labels = {
          ok: 'Coherente',
          warn: 'Diferencia esperable',
          alert: 'Revisar diferencia',
          reference: 'Diferencia absoluta',
          unavailable: 'Sin verificación'
        };
        seal.textContent = labels[audit.level] || 'Sin verificación';
        seal.className = `badge badge-ui ${this.auditBadgeClass(audit.level)}`;
      }

      const note = document.getElementById('surface3dAuditNote');
      if (note) {
        if (!audit.available) {
          note.textContent =
            'Sin I_vol oficial para esta fecha: la verificación de coherencia no aplica.';
        } else {
          const toleranceLabel = `≤ ${formatNumber(audit.tolerancePct, 1)} %`;
          const deltaLabel = audit.showPct
            ? `Δ = ${audit.deltaPct > 0 ? '+' : ''}${formatNumber(audit.deltaPct, 2)} %`
            : `Δ = ${formatNumber(audit.deltaAbs, 2)} hPa·M km²`;
          const resolutionLabel = `${formatNumber(step, 2)}°`;
          note.textContent =
            `Verificación de coherencia (${resolutionLabel}, tolerancia ${toleranceLabel}): ` +
            `${deltaLabel} entre la integral visual y el I_vol oficial. ` +
            'La superficie 3D representa la capa visual suavizada (σ = 1 celda); ' +
            'las métricas oficiales provienen del campo crudo del pipeline. ' +
            'La diferencia mide el artefacto de suavizado y remuestreo, no un error de la métrica oficial.';
        }
      }

      this.renderDominanceNotice(official, grid);
    }

    auditBadgeClass(level) {
      if (level === 'ok') return 'badge-ui-intense';
      if (level === 'warn') return 'badge-ui-moderate';
      if (level === 'alert') return 'badge-ui-strong';
      return 'badge-ui-weak';
    }

    /**
     * Aviso discreto cuando la masa integrada del día está influida por un
     * sistema extratropical o subpolar (el pico del dominio queda fuera de la
     * banda subtropical). No bloquea la vista: es información de contexto.
     */
    renderDominanceNotice(official, grid) {
      const notice = document.getElementById('surface3dNotice');
      if (!notice) return;

      if (official.dominant !== false) {
        notice.hidden = true;
        notice.textContent = '';
        return;
      }

      let peak = null;
      for (let r = 0; r < grid.slp.length; r += 1) {
        const row = grid.slp[r];
        for (let c = 0; c < row.length; c += 1) {
          const value = row[c];
          if (isFiniteNumber(value) && (peak === null || value > peak)) peak = value;
        }
      }

      const peakLabel = peak === null ? 'no determinado' : `${formatNumber(peak, 2)} hPa`;
      notice.hidden = false;
      notice.innerHTML =
        '<strong>Influencia extratropical.</strong> El pico del dominio alcanza ' +
        `${peakLabel}, fuera de la banda subtropical (−40°S a −21°S), mientras el núcleo ` +
        `del APS registra ${formatNumber(official.pMax, 2)} hPa. ` +
        'Parte de la masa integrada de A<sub>1020</sub> e I<sub>vol</sub> corresponde a ' +
        'sistemas de latitudes altas y no al anticiclón subtropical.';
    }

    clearAudit() {
      ['surface3dArea', 'surface3dIvol', 'surface3dHeff', 'surface3dMass'].forEach((id) => {
        const node = document.getElementById(id);
        if (node) node.textContent = 'N/D';
      });
      const seal = document.getElementById('surface3dAuditSeal');
      if (seal) {
        seal.textContent = 'Sin verificación';
        seal.className = 'badge badge-ui badge-ui-weak';
      }
      const note = document.getElementById('surface3dAuditNote');
      if (note) note.textContent = '';
      const notice = document.getElementById('surface3dNotice');
      if (notice) {
        notice.hidden = true;
        notice.textContent = '';
      }
    }

    // -- Metadatos obligatorios bajo el gráfico ------------------------------

    renderMeta(grid) {
      const host = document.getElementById('surface3dMeta');
      if (!host) return;

      const step = effectiveResolution(grid.lats);
      const aspect = buildAspect(grid.lats, grid.lons, DEFAULT_ASPECT_Z);
      const kmPerHpa = verticalScaleKmPerHpa(aspect, this.zMax);
      const temporal = resolveTemporalKind(
        this.model,
        Number.isInteger(grid.forecast_hour) ? grid.forecast_hour : null
      );
      const scaleLabel = this.zMode === 'auto'
        ? `Automática (0–${this.zMax} hPa)`
        : `Fija (0–${this.zMax} hPa)`;

      const items = [
        {
          label: 'Escala vertical',
          value: scaleLabel,
          hint: kmPerHpa === null
            ? 'sin equivalencia calculable'
            : `1 hPa ≡ ${formatNumber(kmPerHpa, 0)} km en pantalla · aspecto x:y:z = ` +
              `${formatNumber(aspect.ratio.x, 2)} : ${formatNumber(aspect.ratio.y, 2)} : ` +
              `${formatNumber(aspect.ratio.z, 2)}`
        },
        {
          label: 'Cobertura de escala',
          value: this.scaleCoverageLabel(),
          hint: this.scaleCoverageHint()
        },
        {
          label: 'Resolución efectiva',
          value: step === null ? 'N/D' : `${formatNumber(step, 2)}°`,
          hint: step !== null && step > RESOLUTION_BREAK
            ? 'Archivo histórico 1993–2026 (submuestreado desde 0.25°)'
            : 'Ventana operativa reciente a resolución nativa ERA5'
        },
        {
          label: 'Naturaleza temporal',
          value: temporal.label,
          hint: temporal.detail
        }
      ];

      host.innerHTML = items.map((item) => (
        '<div class="surface3d-meta-item">' +
        `<span class="surface3d-meta-label">${item.label}</span>` +
        `<span class="surface3d-meta-value">${item.value}</span>` +
        `<span class="surface3d-meta-hint">${item.hint}</span>` +
        '</div>'
      )).join('');
    }

    // -- Columnas de sobrepresión local (D2) --------------------------------

    initColumnControls() {
      const toggle = document.getElementById('surface3dColumnsToggle');
      const density = document.getElementById('surface3dColumnDensity');
      const note = document.getElementById('surface3dColumnsNote');

      if (density) {
        density.value = String(this.columnCount);
        density.addEventListener('change', () => {
          const value = Number(density.value);
          this.columnCount = isFiniteNumber(value) && value > 0
            ? value
            : COLUMN_DEFAULT_DENSITY;
          // Cambiar la densidad no enciende la capa: solo se guarda la preferencia.
          if (this.columnsOn && this._grid) this.render();
        });
      }

      if (toggle) {
        toggle.addEventListener('click', () => this.setColumnsVisible(!this.columnsOn));
      }

      if (note) note.hidden = !this.columnsOn;
    }

    /**
     * Enciende o apaga la capa de columnas. Apagada por defecto: representa una
     * magnitud escalar y no debe confundirse con un campo de flujo.
     */
    setColumnsVisible(visible) {
      this.columnsOn = Boolean(visible);
      const toggle = document.getElementById('surface3dColumnsToggle');
      const note = document.getElementById('surface3dColumnsNote');
      if (toggle) toggle.setAttribute('aria-pressed', this.columnsOn ? 'true' : 'false');
      if (note) note.hidden = !this.columnsOn;
      if (this._visible && this._grid) this.render();
    }

    // -- Comparador de escenarios sinópticos (D4) ---------------------------

    compareModel() {
      const model = this.getModelById(SCENARIO_MODEL_ID);
      return model && Array.isArray(model.dates) ? model : null;
    }

    initCompareControls() {
      const bandSelect = document.getElementById('surface3dBandSelect');
      if (bandSelect && bandSelect.options.length === 0) {
        SCENARIO_BANDS.forEach((band) => {
          const option = document.createElement('option');
          option.value = band.id;
          option.textContent = band.label;
          if (band.id === SCENARIO_DEFAULT_BAND) option.selected = true;
          bandSelect.appendChild(option);
        });
      }
      const toggle = document.getElementById('surface3dCompareToggle');
      const close = document.getElementById('surface3dCompareClose');
      if (toggle) toggle.addEventListener('click', () => this.toggleCompare());
      if (close) close.addEventListener('click', () => this.closeCompare());
      if (bandSelect) {
        bandSelect.addEventListener('change', () => {
          if (this._compareOpen) this.renderCompare();
        });
      }
    }

    toggleCompare() {
      if (this._compareOpen) this.closeCompare();
      else this.openCompare();
    }

    openCompare() {
      const panel = document.getElementById('surface3dComparePanel');
      const toggle = document.getElementById('surface3dCompareToggle');
      if (panel) panel.hidden = false;
      if (toggle) toggle.setAttribute('aria-pressed', 'true');
      this._compareOpen = true;
      this.renderCompare();
    }

    closeCompare() {
      const panel = document.getElementById('surface3dComparePanel');
      const toggle = document.getElementById('surface3dCompareToggle');
      if (panel) panel.hidden = true;
      if (toggle) toggle.setAttribute('aria-pressed', 'false');
      this._compareOpen = false;
      this._compareToken += 1;
      this.purgeCompareScenes();
    }

    /** Libera los dos contextos WebGL del comparador. */
    purgeCompareScenes() {
      if (typeof global.Plotly === 'undefined') return;
      ['surface3dSceneA', 'surface3dSceneB'].forEach((id) => {
        const host = document.getElementById(id);
        if (host && this._comparePlotted) global.Plotly.purge(host);
      });
      this._comparePlotted = false;
      this._cameraHandlers = null;
      this._cameraLast = { a: null, b: null };
    }

    setCompareCaption(text) {
      const node = document.getElementById('surface3dCompareCaption');
      if (node) node.textContent = text;
    }

    async renderCompare() {
      if (!this._compareOpen) return;
      const token = ++this._compareToken;

      const model = this.compareModel();
      if (!model) {
        this.setCompareCaption(
          'El comparador requiere el reanálisis ERA5, que no está disponible en este payload.'
        );
        return;
      }

      const bandSelect = document.getElementById('surface3dBandSelect');
      const bandId = bandSelect && bandSelect.value ? bandSelect.value : SCENARIO_DEFAULT_BAND;
      const band = SCENARIO_BANDS.find((item) => item.id === bandId) || SCENARIO_BANDS[0];

      const candidates = buildScenarioCandidates(model);
      const eligible = document.getElementById('surface3dEligibleCount');
      if (eligible) eligible.textContent = String(candidates.length);

      const pair = slidingWindowScenarioPair(candidates, {
        minArea: band.min,
        maxArea: band.max
      });

      if (!pair.available) {
        this.setCompareCaption(
          'No existen dos días de ERA5 que cumplan el criterio en esta banda de extensión.'
        );
        this.purgeCompareScenes();
        return;
      }

      this.setCompareCaption(
        `Cargando los campos 2D reales de ${pair.low.date} y ${pair.high.date}…`
      );

      let gridA = null;
      let gridB = null;
      try {
        // SERIE, nunca Promise.all: GridStore aborta la petición anterior en vuelo.
        gridA = await this.gridStore.getGrid(SCENARIO_MODEL_ID, pair.low.date);
        gridB = await this.gridStore.getGrid(SCENARIO_MODEL_ID, pair.high.date);
      } catch (error) {
        if (token !== this._compareToken) return;
        this.setCompareCaption(
          `La descarga se interrumpió (${error.message}). Vuelve a abrir el comparador ` +
          'o cambia de banda para reintentar.'
        );
        return;
      }

      if (token !== this._compareToken || !this._compareOpen) return;

      if (!gridA || !gridB) {
        this.setCompareCaption('Campo 2D no disponible para uno de los dos escenarios.');
        return;
      }

      this.renderCompareScenes(gridA, gridB, pair, band, candidates);
      this.bindCameraSync();
    }

    renderCompareScenes(gridA, gridB, pair, band, candidates) {
      if (typeof global.Plotly === 'undefined') return;
      const hostA = document.getElementById('surface3dSceneA');
      const hostB = document.getElementById('surface3dSceneB');
      if (!hostA || !hostB) return;

      const domeA = buildDomeMatrix(gridA.slp, THRESHOLD_HPA);
      const domeB = buildDomeMatrix(gridB.slp, THRESHOLD_HPA);

      // Techo vertical ÚNICO para ambas escenas.
      const shared = sharedZRange(maxOverpressure(domeA), maxOverpressure(domeB));

      const sceneATraces = scenarioSceneTraces(gridA, shared.zMax, domeA).traces;
      const sceneBTraces = scenarioSceneTraces(gridB, shared.zMax, domeB).traces;

      const aspect = buildAspect(gridA.lats, gridA.lons, DEFAULT_ASPECT_Z);
      if (!aspect) return;
      const camera = this._compareCamera || { eye: { x: 1.45, y: -1.75, z: 1.05 } };

      const xTicks = axisTicks(gridA.lons, 10);
      const yTicks = latitudeTicks(gridA.lats, 10);

      const layoutFor = (title) => ({
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        margin: { l: 0, r: 0, t: 26, b: 0 },
        font: { family: 'Outfit, sans-serif', color: '#cbd5e1', size: 9 },
        showlegend: false,
        title: {
          text: title,
          font: { size: 11, color: '#e2e8f0' },
          x: 0.02,
          xanchor: 'left',
          y: 0.98,
          yanchor: 'top'
        },
        scene: {
          bgcolor: 'transparent',
          aspectmode: 'manual',
          aspectratio: aspect.ratio,
          camera: camera,
          xaxis: {
            title: { text: 'Longitud', font: { size: 9, color: '#e2e8f0' } },
            tickvals: xTicks.vals,
            ticktext: xTicks.text,
            tickfont: { size: 8, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          },
          yaxis: {
            title: { text: 'Latitud', font: { size: 9, color: '#e2e8f0' } },
            tickvals: yTicks.vals,
            ticktext: yTicks.text,
            tickfont: { size: 8, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          },
          zaxis: {
            title: { text: 'ΔP (hPa)', font: { size: 9, color: '#e2e8f0' } },
            range: [0, shared.zMax],
            tickfont: { size: 8, color: '#cbd5e1' },
            gridcolor: 'rgba(255,255,255,0.16)',
            zeroline: false,
            showbackground: true,
            backgroundcolor: 'rgba(11, 17, 32, 0.35)'
          }
        }
      });

      const labelA = document.getElementById('surface3dSceneALabel');
      const labelB = document.getElementById('surface3dSceneBLabel');
      if (labelA) {
        labelA.textContent =
          `A · Extenso pero débil — ${pair.low.date} · ` +
          `A₁₀₂₀ ${formatNumber(pair.low.area, 2)} M km² · ` +
          `I_vol ${formatNumber(pair.low.ivol, 2)} · H̄ ${formatNumber(pair.low.hEff, 2)} hPa`;
      }
      if (labelB) {
        labelB.textContent =
          `B · Igual de extenso pero muy fuerte — ${pair.high.date} · ` +
          `A₁₀₂₀ ${formatNumber(pair.high.area, 2)} M km² · ` +
          `I_vol ${formatNumber(pair.high.ivol, 2)} · H̄ ${formatNumber(pair.high.hEff, 2)} hPa`;
      }

      global.Plotly.react(hostA, sceneATraces, layoutFor('Escenario A'), PLOT_CONFIG);
      global.Plotly.react(hostB, sceneBTraces, layoutFor('Escenario B'), PLOT_CONFIG);
      this._comparePlotted = true;

      const deltaArea = Math.abs(pair.high.area - pair.low.area) /
        Math.min(pair.low.area, pair.high.area) * 100;

      this.setCompareCaption(
        `Escala vertical compartida 0–${shared.zMax} hPa (pico del par: ` +
        `${formatNumber(shared.peak, 2)} hPa). Razón de masa I_vol: ` +
        `${formatNumber(pair.ratio, 2)}×. ΔA₁₀₂₀ relativo: ` +
        `${formatNumber(deltaArea, 2)} %. Banda: ${band.label}. ` +
        `${pair.poolCount} días elegibles en la banda · ${candidates.length} en total. ` +
        'Criterio: A₁₀₂₀ ≥ 3.0 M km², dominancia subtropical obligatoria y ' +
        '|ΔA|/A ≤ 3 %. Métricas del payload oficial (campo crudo); ' +
        'superficies de la capa visual suavizada. Ambas escenas comparten escala, ' +
        'aspecto y cámara: la diferencia de altura es real.'
      );
    }

    /**
     * Sincroniza la cámara entre las dos escenas.
     *
     * Cada escena registra la última cámara aplicada a la OTRA antes de
     * llamar a Plotly.relayout, de modo que el evento de eco que devuelve la
     * escena destino se reconoce y se ignora. Sin este guardia el relayout
     * rebota indefinidamente entre ambas escenas.
     */
    bindCameraSync() {
      const elA = document.getElementById('surface3dSceneA');
      const elB = document.getElementById('surface3dSceneB');
      if (!elA || !elB || typeof elA.on !== 'function' || typeof elB.on !== 'function') return;

      if (this._cameraHandlers) {
        elA.removeListener('plotly_relayout', this._cameraHandlers.a);
        elB.removeListener('plotly_relayout', this._cameraHandlers.b);
      }

      const applyTo = (host, key, camera) => {
        this._cameraLast[key] = camera;
        global.Plotly.relayout(host, { 'scene.camera': camera });
      };

      const handlerA = (event) => {
        const camera = extractCamera(event);
        if (!camera) return;
        // El eco es la cámara que ESTA escena ya tenía: se compara contra su
        // propia última cámara, no contra la de la escena vecina.
        if (sameCamera(camera, this._cameraLast.a)) return;
        this._compareCamera = camera;
        this._cameraLast.a = camera;
        applyTo(elB, 'b', camera);
      };

      const handlerB = (event) => {
        const camera = extractCamera(event);
        if (!camera) return;
        if (sameCamera(camera, this._cameraLast.b)) return;
        this._compareCamera = camera;
        this._cameraLast.b = camera;
        applyTo(elA, 'a', camera);
      };

      elA.on('plotly_relayout', handlerA);
      elB.on('plotly_relayout', handlerB);
      this._cameraHandlers = { a: handlerA, b: handlerB };
    }

    // -- Estado ---------------------------------------------------------------

    scaleCoverageLabel() {
      const peak = isFiniteNumber(this._domePeak) ? this._domePeak : null;
      if (peak === null) return 'N/D';
      return peak > this.zMax + 1e-9 ? 'Domo recortado' : 'Domo completo';
    }

    scaleCoverageHint() {
      const peak = isFiniteNumber(this._domePeak) ? this._domePeak : null;
      if (peak === null) return 'sin lectura del pico';
      if (peak > this.zMax + 1e-9) {
        return `El domo alcanza ${formatNumber(peak, 2)} hPa y excede el techo de ` +
          `${formatNumber(this.zMax, 0)} hPa: el volumen dibujado queda recortado, ` +
          'no así I_vol, que proviene del payload oficial.';
      }
      return `Máximo del domo: ${formatNumber(peak, 2)} hPa, dentro del techo declarado.`;
    }

    setStatus(message, kind) {
      const status = document.getElementById('surface3dStatus');
      const element = document.getElementById(this.elementId);
      if (!status) return;
      if (!message) {
        status.hidden = true;
        status.textContent = '';
        if (element) element.style.visibility = 'visible';
        return;
      }
      status.hidden = false;
      status.textContent = message;
      status.dataset.kind = kind || 'idle';
      if (element && kind !== 'loading') element.style.visibility = 'hidden';
      if (element && kind === 'loading') element.style.visibility = 'visible';
    }

    /**
     * Libera el contexto WebGL. Se usa al ocultar o destruir la vista para no
     * acumular contextos en el navegador.
     */
    destroy() {
      const element = document.getElementById(this.elementId);
      if (element && this._hasPlot && typeof global.Plotly !== 'undefined') {
        global.Plotly.purge(element);
      }
      this._hasPlot = false;
      this._grid = null;
      if (this._observer) {
        this._observer.disconnect();
        this._observer = null;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Exportación (compatible con Node.js para las pruebas unitarias)
  // ---------------------------------------------------------------------------

  global.ApsSurface3D = Surface3D;
  global.ApsSurface3DMath = {
    THRESHOLD_HPA,
    R_EARTH_KM,
    GRAVITY,
    LAND_Z_HPA,
    computeCellAreasKm2,
    buildDomeMatrix,
    buildLandMask,
    buildLandQuads,
    buildFloorSurface,
    visualVolumeIntegral,
    auditTolerance,
    excessAtmosphereMass10e14,
    isSubtropicalDominant,
    resolveTemporalKind,
    effectiveResolution,
    buildAspect,
    verticalScaleKmPerHpa,
    axisTicks,
    latitudeTicks,
    buildScenarioCandidates,
    slidingWindowScenarioPair,
    sharedZRange,
    maxOverpressure,
    sampledColumns,
    buildColumnTraces,
    COLUMN_DENSITIES,
    COLUMN_DEFAULT_DENSITY,
    extractCamera,
    sameCamera,
    MIN_SCENARIO_AREA_MKM2,
    SCENARIO_MAX_DELTA_RATIO,
    SCENARIO_BANDS
  };
})(typeof window !== 'undefined' ? window : globalThis);
