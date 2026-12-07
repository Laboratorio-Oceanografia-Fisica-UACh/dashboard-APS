/**
 * maps.js
 * Visualización geoespacial interactiva del Anticiclón del Pacífico Sur (APS / ASPS)
 * Implementa Par Dinámico V5.3 (LOFA - UACh):
 * - Núcleo Continuo Submalla 2D (+) y Centroide Barométrico Adaptativo (◇).
 * - Vector Geodésico de Desacople Físico (Distancia D_nc y Rumbo Náutico θ).
 * - Trazado de Isobaras Reales (Marching Squares 2D) con Isóbara 1020 hPa destacada.
 * - Mapa 2: ráster divergente en bandas discretas de 4 hPa de la anomalía
 *   espacial (P - media oceánica del día), isolíneas cada 4 hPa, línea de cero
 *   y leyenda de clases sincronizada con el campo.
 * - Delimitación Cartográfica de la Caja Norpatagonia (Monitoreo de Bloqueos).
 * - Libre al 100% de cálculos y capas de surgencia de Bakun.
 * Dominio espacial extendido LOFA: 10°S a 56°S, 130°W a 70°W
 * (límite efectivo: máscara oceánica en 70.5°W)
 * Laboratorio de Oceanografía Física (LOFA) - UACh
 */

// =============================================================================
// MOTOR DE CONTORNEO SINÓPTICO: MARCHING SQUARES 2D
// =============================================================================
class MarchingSquares {
  /**
   * Genera polilíneas continuas de contorno para un nivel escalar en una cuadrícula 2D
   * @param {number[][]} grid - Matriz 2D de valores escalares [filas = lats, cols = lons]
   * @param {number[]} lats - Vector de latitudes ordenadas
   * @param {number[]} lons - Vector de longitudes ordenadas
   * @param {number} level - Valor de la isobara a contornear (ej. 1016, 1020, 1024 hPa)
   * @returns {number[][][]} Lista de polilíneas continuas [[ [lat, lon], [lat, lon], ... ], ...]
   */
  static contour(grid, lats, lons, level) {
    const rows = lats.length;
    const cols = lons.length;
    const segments = [];

    // Recorrer cada celda cuadrangular
    for (let i = 0; i < rows - 1; i++) {
      const lat0 = lats[i];
      const lat1 = lats[i + 1];

      for (let j = 0; j < cols - 1; j++) {
        const lon0 = lons[j];
        const lon1 = lons[j + 1];

        const z0 = grid[i][j];         // Top-Left
        const z1 = grid[i][j + 1];     // Top-Right
        const z2 = grid[i + 1][j + 1]; // Bottom-Right
        const z3 = grid[i + 1][j];     // Bottom-Left

        if (z0 === null || z1 === null || z2 === null || z3 === null ||
          isNaN(z0) || isNaN(z1) || isNaN(z2) || isNaN(z3)) {
          continue;
        }

        // Determinar índice binario de estado (0 a 15)
        let cellIndex = 0;
        if (z0 >= level) cellIndex |= 8;
        if (z1 >= level) cellIndex |= 4;
        if (z2 >= level) cellIndex |= 2;
        if (z3 >= level) cellIndex |= 1;

        if (cellIndex === 0 || cellIndex === 15) continue;

        // Interpolaciones lineales en los 4 bordes de la celda
        const t = (valA, valB) => {
          const denom = valB - valA;
          return Math.abs(denom) < 1e-6 ? 0.5 : (level - valA) / denom;
        };

        const top = [lat0, lon0 + t(z0, z1) * (lon1 - lon0)];
        const right = [lat0 + t(z1, z2) * (lat1 - lat0), lon1];
        const bottom = [lat1, lon0 + t(z3, z2) * (lon1 - lon0)];
        const left = [lat0 + t(z0, z3) * (lat1 - lat0), lon0];

        const centerVal = 0.25 * (z0 + z1 + z2 + z3);
        switch (cellIndex) {
          case 1: case 14: segments.push([left, bottom]); break;
          case 2: case 13: segments.push([bottom, right]); break;
          case 3: case 12: segments.push([left, right]); break;
          case 4: case 11: segments.push([top, right]); break;
          case 5:
            if (centerVal >= level) {
              segments.push([left, bottom]);
              segments.push([top, right]);
            } else {
              segments.push([left, top]);
              segments.push([bottom, right]);
            }
            break;
          case 6: case 9: segments.push([top, bottom]); break;
          case 7: case 8: segments.push([left, top]); break;
          case 10:
            if (centerVal >= level) {
              segments.push([left, top]);
              segments.push([bottom, right]);
            } else {
              segments.push([left, bottom]);
              segments.push([top, right]);
            }
            break;
        }
      }
    }

    return this.stitchSegments(segments);
  }

  /**
   * Conecta segmentos aislados en polilíneas continuas cerradas o abiertas
   * usando tolerancia estricta de vértice compartido (1e-4°) para evitar saltos
   * entre contornos paralelos en rejillas GFS 0.25°.
   */
  static stitchSegments(segments) {
    if (segments.length === 0) return [];

    const tolerance = 1e-4;
    const polylines = [];
    const used = new Uint8Array(segments.length);

    for (let i = 0; i < segments.length; i++) {
      if (used[i]) continue;

      const poly = [segments[i][0], segments[i][1]];
      used[i] = 1;
      let extended = true;

      while (extended) {
        extended = false;
        const tail = poly[poly.length - 1];
        const head = poly[0];

        for (let j = 0; j < segments.length; j++) {
          if (used[j]) continue;
          const seg = segments[j];

          if (Math.hypot(tail[0] - seg[0][0], tail[1] - seg[0][1]) < tolerance) {
            poly.push(seg[1]);
            used[j] = 1;
            extended = true;
            break;
          } else if (Math.hypot(tail[0] - seg[1][0], tail[1] - seg[1][1]) < tolerance) {
            poly.push(seg[0]);
            used[j] = 1;
            extended = true;
            break;
          } else if (Math.hypot(head[0] - seg[1][0], head[1] - seg[1][1]) < tolerance) {
            poly.unshift(seg[0]);
            used[j] = 1;
            extended = true;
            break;
          } else if (Math.hypot(head[0] - seg[0][0], head[1] - seg[0][1]) < tolerance) {
            poly.unshift(seg[1]);
            used[j] = 1;
            extended = true;
            break;
          }
        }
      }

      if (poly.length >= 2) {
        polylines.push(poly);
      }
    }

    return polylines;
  }
}

// =============================================================================
// PALETA DIVERGENTE DISCRETA PARA EL CAMPO DE ANOMALÍAS ESPACIALES
// Centrada en cero: azul (déficit relativo) -> neutro -> rojo (sobrepresión).
// El mapa y la colorbar comparten exactamente las mismas clases de 4 hPa para
// que el usuario pueda leer valores discretos sin ambigüedad.
// =============================================================================
// Escala fija y simétrica del campo de anomalías (hPa). Mantenerla constante
// permite comparar colores entre fechas distintas sin reescalados engañosos.
// ±16 hPa cubre la dorsal subtropical y el gradiente subpolar sin saturar el
// núcleo en la mayoría de los días.
const ANOMALY_SCALE_HPA = 16;
// Ancho de cada clase discreta representada en el mapa y en la colorbar.
// 4 hPa produce 8 clases legibles, alineadas con las isolíneas del mapa.
const ANOMALY_BIN_HPA = 4;
const ANOMALY_BIN_COUNT = Math.round((ANOMALY_SCALE_HPA * 2) / ANOMALY_BIN_HPA);

const ANOMALY_COLOR_STOPS = [
  { t: -1.00, rgb: [8, 48, 107] },
  { t: -0.50, rgb: [33, 113, 181] },
  { t: -0.20, rgb: [107, 174, 214] },
  { t: 0.00, rgb: [224, 236, 244] },
  { t: 0.20, rgb: [244, 165, 130] },
  { t: 0.50, rgb: [203, 76, 55] },
  { t: 1.00, rgb: [103, 0, 31] }
];

function anomalyColor(t) {
  const clamped = Math.max(-1, Math.min(1, t));
  for (let i = 0; i < ANOMALY_COLOR_STOPS.length - 1; i += 1) {
    const a = ANOMALY_COLOR_STOPS[i];
    const b = ANOMALY_COLOR_STOPS[i + 1];
    if (clamped >= a.t && clamped <= b.t) {
      const f = (clamped - a.t) / (b.t - a.t || 1);
      return [
        Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * f),
        Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * f),
        Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * f)
      ];
    }
  }
  return ANOMALY_COLOR_STOPS[ANOMALY_COLOR_STOPS.length - 1].rgb;
}

// Estilos precalculados por clase: color del centro de la banda y opacidad.
// Las bandas cercanas a cero se atenúan para que las anomalías relevantes
// destaquen visualmente sobre la base cartográfica.
const ANOMALY_BIN_STYLES = (() => {
  const styles = [];
  for (let index = 0; index < ANOMALY_BIN_COUNT; index += 1) {
    const center = -ANOMALY_SCALE_HPA + (index + 0.5) * ANOMALY_BIN_HPA;
    const magnitude = Math.abs(center);
    const alpha = magnitude <= 2 ? 0.4 : (magnitude <= 6 ? 0.65 : 0.82);
    styles.push({
      center,
      rgb: anomalyColor(center / ANOMALY_SCALE_HPA),
      alpha
    });
  }
  return styles;
})();

/**
 * Color de la isolínea de anomalía, elegido por magnitud y signo para mantener
 * contraste sobre la base cartográfica oscura.
 */
function anomalyContourColor(value) {
  const magnitude = Math.abs(value);
  if (value === 0) return '#e5e7eb';
  if (value > 0) {
    if (magnitude >= 6) return '#ef4444';
    if (magnitude >= 3) return '#f97316';
    return '#fca5a5';
  }
  if (magnitude >= 6) return '#2563eb';
  if (magnitude >= 3) return '#38bdf8';
  return '#93c5fd';
}

// =============================================================================
// CLASE PRINCIPAL: DASHBOARD MAPS (PAR DINÁMICO V5.3)
// =============================================================================
class DashboardMaps {
  constructor() {
    this.pressureMap = null;
    this.anomalyMap = null;

    // Capas dinámicas
    this.isobarLayer = null;
    this.coreMarker = null;
    this.centroidMarker = null;
    this.decouplingLine = null;
    this.patagoniaBoxLayer = null;
    this.anomalyLayer = null;
    this.anomalyLegend = null;

    this.currentDate = null;
    this.currentModelId = null;
    this.pressureGridNotice = null;
    this.anomalyGridNotice = null;

    this.initMaps();
  }

  initMaps() {
    const defaultCenter = [-34.5, -95.0];
    const defaultZoom = 4;
    const minZoom = 3;
    const maxZoom = 9;

    const baseTileUrl = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
    const tileOptions = {
      attribution: 'Esri, HERE, Garmin, © OpenStreetMap',
      subdomains: ['server', 'services'],
      minZoom,
      maxZoom
    };

    // 1. Inicializar Mapa 1: Presión e Isobaras
    this.pressureMap = L.map('pressureMap', {
      center: defaultCenter,
      zoom: defaultZoom,
      minZoom,
      maxZoom,
      zoomControl: true,
      preferCanvas: true
    });

    L.tileLayer(baseTileUrl, tileOptions).addTo(this.pressureMap);
    this.isobarLayer = L.layerGroup().addTo(this.pressureMap);
    this.patagoniaBoxLayer = L.layerGroup().addTo(this.pressureMap);
    this.pressureGridNotice = this.createGridNotice(this.pressureMap);

    // 2. Inicializar Mapa 2: Campo de Anomalías de Presión
    this.anomalyMap = L.map('anomalyMap', {
      center: defaultCenter,
      zoom: defaultZoom,
      minZoom,
      maxZoom,
      zoomControl: true,
      preferCanvas: true
    });

    L.tileLayer(baseTileUrl, tileOptions).addTo(this.anomalyMap);
    this.anomalyLayer = L.layerGroup().addTo(this.anomalyMap);
    this.anomalyLegend = this.createAnomalyLegend(this.anomalyMap);
    this.anomalyGridNotice = this.createGridNotice(this.anomalyMap);

    // 3. Sincronizar encuadre y zoom bidireccional con guarda anti-reentrancia
    this._isSyncingMaps = false;
    this.pressureMap.on('move', () => {
      if (this._isSyncingMaps) return;
      this._isSyncingMaps = true;
      this.anomalyMap.setView(this.pressureMap.getCenter(), this.pressureMap.getZoom(), { animate: false });
      this._isSyncingMaps = false;
    });
    this.anomalyMap.on('move', () => {
      if (this._isSyncingMaps) return;
      this._isSyncingMaps = true;
      this.pressureMap.setView(this.anomalyMap.getCenter(), this.anomalyMap.getZoom(), { animate: false });
      this._isSyncingMaps = false;
    });

    // 4. Agregar Graticule Geodésico y Referencias Costeras.
    // La retícula usa un pane propio por encima del relleno de anomalías y de
    // las isolíneas: así los ejes del mapa nunca se confunden con valores del
    // campo ni quedan ocultos por el ráster.
    [this.pressureMap, this.anomalyMap].forEach((mapInstance) => {
      mapInstance.createPane('graticulePane');
      const graticulePane = mapInstance.getPane('graticulePane');
      graticulePane.style.zIndex = 450;
      graticulePane.style.pointerEvents = 'none';
    });
    this.addGraticule(this.pressureMap);
    this.addGraticule(this.anomalyMap);
    this.addGeographicReferences(this.pressureMap);
    this.addGeographicReferences(this.anomalyMap);

    // 5. Renderizar Polígono Fijo de la Caja Norpatagonia
    this.renderPatagoniaBox();
  }

  createGridNotice(mapInstance) {
    const notice = L.control({ position: 'bottomleft' });
    notice.onAdd = () => {
      const div = L.DomUtil.create('div', 'map-grid-notice');
      div.textContent = 'Campo 2D no disponible para esta fecha/modelo';
      div.hidden = true;
      return div;
    };
    notice.addTo(mapInstance);
    return notice;
  }

  setGridNotice(control, visible) {
    if (!control) return;
    const container = control.getContainer();
    if (container) container.hidden = !visible;
  }

  isValidGrid(spatialGrid, dateStr, modelId) {
    if (!spatialGrid || !modelId || !dateStr) return false;
    if (spatialGrid.model_id !== modelId) return false;
    if (spatialGrid.date !== dateStr) return false;
    if (!Array.isArray(spatialGrid.lats) || !Array.isArray(spatialGrid.lons)) return false;
    if (!Array.isArray(spatialGrid.slp)) return false;
    return spatialGrid.lats.length >= 2 && spatialGrid.lons.length >= 2;
  }

  addGraticule(mapInstance) {
    const graticuleStyle = {
      color: 'rgba(226, 232, 240, 0.34)',
      weight: 1.1,
      dashArray: '4, 4',
      interactive: false,
      pane: 'graticulePane'
    };

    const lats = [-10, -20, -30, -40, -50];
    const lons = [-70, -80, -90, -100, -110, -120];

    // Fila °W: latitud fija (0.2° al sur del borde norte del dominio, -10°S).
    // Al igual que el eje °S, son marcadores geográficos y no se reposicionan
    // nunca: se desplazan con el mapa sin saltos ni desincronización.
    const LON_LABEL_LAT = -9;
    // Columna °S desplazada al borde oeste para no chocar con "120°W" en la esquina.
    const LAT_LABEL_LON = -127.0;

    lats.forEach(lat => {
      L.polyline([[lat, -130], [lat, -65]], graticuleStyle).addTo(mapInstance);
      L.marker([lat, LAT_LABEL_LON], {
        icon: L.divIcon({
          className: 'graticule-label',
          html: `${Math.abs(lat)}°S`,
          iconSize: [46, 14],
          iconAnchor: [23, 7]
        }),
        interactive: false,
        pane: 'graticulePane'
      }).addTo(mapInstance);
    });

    lons.forEach(lon => {
      L.polyline([[-10, lon], [-56, lon]], graticuleStyle).addTo(mapInstance);
      L.marker([LON_LABEL_LAT, lon], {
        icon: L.divIcon({
          className: 'graticule-label',
          html: `${Math.abs(lon)}°W`,
          iconSize: [46, 14],
          iconAnchor: [23, 7]
        }),
        interactive: false,
        pane: 'graticulePane'
      }).addTo(mapInstance);
    });
  }

  addGeographicReferences(mapInstance) {
    const refPoints = [
      { name: 'Valparaíso', lat: -33.04, lon: -71.62 },
      { name: 'Antofagasta', lat: -23.65, lon: -70.40 },
      { name: 'Pto. Montt', lat: -41.47, lon: -72.94 },
      { name: 'Punta Arenas', lat: -53.16, lon: -70.91 },
      { name: 'I. de Pascua', lat: -27.11, lon: -109.35 },
      { name: 'I. Robinson Crusoe', lat: -33.64, lon: -78.83 }
    ];

    refPoints.forEach(p => {
      L.circleMarker([p.lat, p.lon], {
        radius: 3.5,
        color: '#60a5fa',
        fillColor: '#38bdf8',
        fillOpacity: 0.8,
        weight: 1.5,
        interactive: true
      })
        .bindTooltip(`📍 ${p.name}`, { permanent: false, direction: 'right', className: 'ref-point-tooltip' })
        .addTo(mapInstance);
    });
  }

  renderPatagoniaBox() {
    this.patagoniaBoxLayer.clearLayers();
    // Caja Norpatagonia: [-45°S, -41°S] x [-78°W, -72°W]
    const bounds = [[-45.0, -78.0], [-41.0, -72.0]];
    L.rectangle(bounds, {
      color: '#c084fc',
      weight: 1.8,
      dashArray: '5, 5',
      fillColor: '#a855f7',
      fillOpacity: 0.08
    })
      .bindTooltip(`<b>Caja Norpatagonia</b><br>[-45°S a -41°S, -78°W a -72°W]<br><small>Monitoreo de Bloqueos y Cuñas en Fiordos</small>`, {
        sticky: true,
        direction: 'top'
      })
      .addTo(this.patagoniaBoxLayer);
  }

  /**
   * Actualiza el Mapa de Presión con el Par Dinámico V5.3:
   * Núcleo Submalla (+), Centroide Adaptativo (◇), vector de desacople e isobara 1020 destacada.
   */
  updatePressureMap(coreLat, coreLon, maxPressure, centLat = null, centLon = null, dateStr = null, isForecast = false, spatialGrid = null, extraMetrics = {}, modelId = null) {
    this.isobarLayer.clearLayers();
    this.currentDate = dateStr;
    this.currentModelId = modelId;

    const cLat = Number.isFinite(centLat) ? centLat : coreLat;
    const cLon = Number.isFinite(centLon) ? centLon : coreLon;
    const hasCore = Number.isFinite(coreLat) &&
      Number.isFinite(coreLon) &&
      Number.isFinite(maxPressure);
    const hasCentroid = Number.isFinite(cLat) && Number.isFinite(cLon);

    // Etiquetas compartidas por ambos marcadores del Par Dinámico.
    // Deben declararse en el ámbito de la función: usarlas dentro de los
    // bloques if (hasCore) / if (hasCentroid) provocaba un ReferenceError
    // que abortaba el trazado de isóbaras y del mapa de anomalías.
    const forecastTag = isForecast ? `<span style="background: rgba(16, 185, 129, 0.2); color: #10b981; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 700;">📡 PRONÓSTICO GFS</span><br>` : '';
    const dateNotice = dateStr ? `<div style="color: #64748b; font-size: 11px; margin-bottom: 3px;">Fecha: <b>${dateStr}</b></div>` : '';

    // 1. Vector Geodésico de Desacople Físico (Línea discontinua Núcleo - Centroide)
    const distKm = extraMetrics.dist_decoupling_km !== undefined ? extraMetrics.dist_decoupling_km : null;
    const azimuth = extraMetrics.azimuth_deg !== undefined ? extraMetrics.azimuth_deg : null;

    if (hasCore && hasCentroid &&
      (Math.abs(coreLat - cLat) > 0.05 || Math.abs(coreLon - cLon) > 0.05)) {
      const decouplingLine = L.polyline([[coreLat, coreLon], [cLat, cLon]], {
        color: '#f43f5e',
        weight: 2.5,
        dashArray: '6, 6',
        opacity: 0.95
      });

      let regimeLabel = 'Simetría Concéntrica';
      if (distKm && distKm >= 300) {
        if (azimuth >= 30 && azimuth < 120) regimeLabel = 'Cuña Costera (Chile Central)';
        else if (azimuth >= 120 && azimuth < 210) regimeLabel = 'Bloqueo Patagónico Austral';
        else regimeLabel = 'Elongación Oceánica';
      }

      decouplingLine.bindTooltip(`
        <b>Vector de Desacople Morfológico:</b><br>
        Distancia D<sub>nc</sub>: <b>${distKm ? distKm.toFixed(1) : '--'} km</b><br>
        Rumbo: <b>${azimuth ? azimuth.toFixed(1) : '--'}°</b><br>
        Régimen: <span style="color:#f43f5e; font-weight:700;">${regimeLabel}</span>
      `, { sticky: true, direction: 'top' });

      decouplingLine.addTo(this.isobarLayer);
    }

    // 2. Marcador 1: Núcleo Barométrico Continuo Submalla (+)
    if (hasCore) {
      const coreIcon = L.divIcon({
        className: 'aps-core-icon',
        html: `<div class="aps-core-marker" title="Núcleo Continuo (Submalla 2D)">+</div>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11]
      });

      this.coreMarker = L.marker([coreLat, coreLon], { icon: coreIcon })
        .bindPopup(`
        <div style="font-family: Outfit, sans-serif; color: #080e1e; padding: 6px; font-size: 13px;">
          ${forecastTag}
          <strong style="color: #d97706; font-size: 14px;">Núcleo Barométrico Submalla (+)</strong><br>
          ${dateNotice}
          <b>Presión Máxima (P<sub>max</sub>):</b> ${maxPressure.toFixed(2)} hPa<br>
          <b>Vértice Continuo:</b> ${Math.abs(coreLat).toFixed(2)}°S, ${Math.abs(coreLon).toFixed(2)}°W<br>
          <span style="color: #64748b; font-size: 11px;">Cima continua calculada vía gradiente ∇P = 0 en ventana 5x5</span>
        </div>
      `)
        .addTo(this.isobarLayer);
    }

    // 3. Marcador 2: Centroide de Masa Barométrica Adaptativo (◇)
    if (hasCentroid) {
      const centroidIcon = L.divIcon({
        className: 'aps-centroid-icon',
        html: `<div class="aps-centroid-marker" title="Centroide de Masa (Adaptativo)"><span>◇</span></div>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9]
      });

      this.centroidMarker = L.marker([cLat, cLon], { icon: centroidIcon })
        .bindPopup(`
        <div style="font-family: Outfit, sans-serif; color: #080e1e; padding: 6px; font-size: 13px;">
          <strong style="color: #0891b2; font-size: 14px;">Centroide Barométrico Adaptativo (◇)</strong><br>
          ${dateNotice}
          <b>Centro de Masa:</b> ${Math.abs(cLat).toFixed(2)}°S, ${Math.abs(cLon).toFixed(2)}°W<br>
          <b>Extensión A<sub>1020</sub>:</b> ${extraMetrics.area_1020 !== undefined ? extraMetrics.area_1020.toFixed(2) : '--'} M km²<br>
          <b>Volumen I<sub>vol</sub>:</b> ${extraMetrics.vol_integral !== undefined ? extraMetrics.vol_integral.toFixed(1) : '--'} hPa·M km²<br>
          <span style="color: #64748b; font-size: 11px;">Centro ponderado por sobrepresión con umbral adaptativo flotante</span>
        </div>
      `)
        .addTo(this.isobarLayer);
    }

    // 4. Trazado de Isobaras con Marching Squares 2D sobre campo real.
    // Sin coincidencia exacta model_id/date no se dibuja ninguna isóbara.
    const hasValidGrid = this.isValidGrid(spatialGrid, dateStr, modelId);
    const field = hasValidGrid
      ? { lats: spatialGrid.lats, lons: spatialGrid.lons, grid: spatialGrid.slp }
      : null;
    this.setGridNotice(this.pressureGridNotice, !hasValidGrid);

    // Niveles sinópticos completos cada 4 hPa (incluye bloqueos extremos >= 1032..1044 hPa)
    const isobarConfig = [
      { p: 1044, color: '#dc2626', weight: 2.2, dash: null, highlight: false },
      { p: 1040, color: '#ef4444', weight: 2.2, dash: null, highlight: false },
      { p: 1036, color: '#f97316', weight: 2.2, dash: null, highlight: false },
      { p: 1032, color: '#fb923c', weight: 2.2, dash: null, highlight: false },
      { p: 1028, color: '#a855f7', weight: 2.2, dash: null, highlight: false },
      { p: 1024, color: '#00d2ff', weight: 2.0, dash: null, highlight: false },
      { p: 1020, color: '#f59e0b', weight: 3.2, dash: null, highlight: true }, // ISÓBARA CRÍTICA DESTACADA
      { p: 1016, color: '#0077b6', weight: 1.4, dash: '5, 4', highlight: false },
      { p: 1012, color: '#475569', weight: 1.1, dash: '3, 4', highlight: false },
      { p: 1008, color: '#334155', weight: 1.0, dash: '2, 4', highlight: false }
    ];

    isobarConfig.forEach(iso => {
      if (!field) return;
      const polylines = MarchingSquares.contour(field.grid, field.lats, field.lons, iso.p);

      polylines.forEach((poly) => {
        if (poly.length < 3) return;

        const polylineObj = L.polyline(poly, {
          color: iso.color,
          weight: iso.weight,
          dashArray: iso.dash,
          opacity: iso.highlight ? 0.98 : 0.88,
          smoothFactor: 0.8
        });

        const tooltipText = iso.highlight ?
          `⭐ <b>Isóbara Crítica de 1020 hPa</b> (Límite del Domo Barométrico)` :
          `Isobara ${iso.p} hPa (Marching Squares)`;

        polylineObj.bindTooltip(tooltipText, { permanent: false, direction: 'top', sticky: true });
        polylineObj.addTo(this.isobarLayer);

        if (poly.length > 8) {
          const midPt = poly[Math.floor(poly.length * 0.35)];
          L.marker(midPt, {
            icon: L.divIcon({
              className: iso.highlight ? 'isobar-label-inline highlighted-1020' : 'isobar-label-inline',
              html: `${iso.p}`,
              iconSize: [30, 14],
              iconAnchor: [15, 7]
            }),
            interactive: false
          }).addTo(this.isobarLayer);
        }
      });
    });

    // 5. Actualizar badge de coordenadas en cabecera del mapa
    const badge = document.getElementById('mapCenterCoordBadge');
    if (badge) {
      const datePrefix = dateStr ? `[${dateStr}] ` : '';
      const forecastLabel = isForecast ? '📡 GFS: ' : 'Par Dinámico: ';
      if (hasCore && hasCentroid) {
        badge.textContent = `${datePrefix}${forecastLabel}Núcleo ${Math.abs(coreLat).toFixed(1)}°S, ${Math.abs(coreLon).toFixed(1)}°W | Cent: ${Math.abs(cLat).toFixed(1)}°S, ${Math.abs(cLon).toFixed(1)}°W`;
      } else {
        badge.textContent = `${datePrefix}${forecastLabel}N/D`;
      }
    }
  }

  /**
   * Control flotante de la leyenda de color del mapa de anomalías.
   * Se crea una sola vez y se reutiliza en cada actualización de fecha.
   */
  createAnomalyLegend(mapInstance) {
    const control = L.control({ position: 'bottomright' });
    control.onAdd = () => {
      const div = L.DomUtil.create('div', 'map-colorbar-legend');
      div.hidden = true;
      div.innerHTML = `
        <div class="colorbar-title">ΔP espacial (hPa)</div>
        <div class="colorbar-bar colorbar-bins"></div>
        <div class="colorbar-labels">
          <span class="colorbar-min">-16</span>
          <span>-8</span>
          <span>0</span>
          <span>+8</span>
          <span class="colorbar-max">+16</span>
        </div>
        <div class="colorbar-caption">Bandas de 4 hPa · P − media oceánica</div>
      `;
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      return div;
    };
    control.addTo(mapInstance);
    return control;
  }

  /**
   * Muestra u oculta la leyenda de anomalías y sincroniza su gradiente,
   * extremos y pie de referencia con el estado real del mapa.
   */
  setAnomalyLegend(visible, scale, caption) {
    if (!this.anomalyLegend) return;
    const container = this.anomalyLegend.getContainer();
    if (!container) return;

    container.hidden = !visible;
    if (!visible) return;

    // La barra se compone de tantos segmentos discretos como clases tenga el
    // campo; cada swatch replica exactamente el color y la opacidad del mapa.
    const bar = container.querySelector('.colorbar-bar');
    if (bar) {
      bar.innerHTML = '';
      ANOMALY_BIN_STYLES.forEach((style) => {
        const segment = document.createElement('span');
        segment.style.background = `rgb(${style.rgb[0]}, ${style.rgb[1]}, ${style.rgb[2]})`;
        segment.style.opacity = String(style.alpha);
        bar.appendChild(segment);
      });
    }

    const labelSpans = container.querySelectorAll('.colorbar-labels span');
    if (labelSpans.length === 5) {
      labelSpans[0].textContent = `-${scale}`;
      labelSpans[1].textContent = `${-scale / 2}`;
      labelSpans[2].textContent = '0';
      labelSpans[3].textContent = `+${scale / 2}`;
      labelSpans[4].textContent = `+${scale}`;
    }

    const captionEl = container.querySelector('.colorbar-caption');
    if (captionEl) captionEl.textContent = caption;
  }

  /**
   * Construye el ráster del campo de anomalías como data URL y calcula sus
   * límites geográficos. Los bordes del ráster se extienden medio paso de celda
   * para que los centros de píxel coincidan con los centros de celda.
   * Las celdas nulas (continente) quedan transparentes.
   */
  buildAnomalyRaster(anomaly, lats, lons, scale) {
    const rows = anomaly.length;
    const cols = Array.isArray(anomaly[0]) ? anomaly[0].length : 0;
    if (rows < 2 || cols < 2 || lats.length !== rows || lons.length !== cols) {
      return null;
    }

    // La fila 0 de la imagen debe corresponder al borde septentrional y la
    // columna 0 al borde occidental; se invierte el eje que venga al revés.
    const descending = lats[0] > lats[rows - 1];
    const lonsAscending = lons[0] < lons[cols - 1];
    const valueAt = (row, col) => {
      const srcRow = descending ? row : rows - 1 - row;
      const srcCol = lonsAscending ? col : cols - 1 - col;
      const value = anomaly[srcRow][srcCol];
      return (typeof value === 'number' && Number.isFinite(value)) ? value : null;
    };

    // Se interpola solo la geometría de la rejilla; el color se cuantiza a
    // clases discretas de 2 hPa para que cada banda sea legible.
    const factor = Math.max(4, Math.min(12, Math.floor(Math.sqrt(600000 / (rows * cols)))));
    const width = cols * factor;
    const height = rows * factor;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const image = ctx.createImageData(width, height);
    const data = image.data;

    for (let py = 0; py < height; py += 1) {
      const y = ((py + 0.5) / factor) - 0.5;
      const r0 = Math.max(0, Math.min(rows - 1, Math.floor(y)));
      const r1 = Math.min(rows - 1, r0 + 1);
      const wy = Math.max(0, Math.min(1, y - r0));

      for (let px = 0; px < width; px += 1) {
        const x = ((px + 0.5) / factor) - 0.5;
        const c0 = Math.max(0, Math.min(cols - 1, Math.floor(x)));
        const c1 = Math.min(cols - 1, c0 + 1);
        const wx = Math.max(0, Math.min(1, x - c0));

        const w00 = (1 - wx) * (1 - wy);
        const w10 = wx * (1 - wy);
        const w01 = (1 - wx) * wy;
        const w11 = wx * wy;

        const v00 = valueAt(r0, c0);
        const v10 = valueAt(r0, c1);
        const v01 = valueAt(r1, c0);
        const v11 = valueAt(r1, c1);

        let sum = 0;
        let weight = 0;
        if (v00 !== null) { sum += v00 * w00; weight += w00; }
        if (v10 !== null) { sum += v10 * w10; weight += w10; }
        if (v01 !== null) { sum += v01 * w01; weight += w01; }
        if (v11 !== null) { sum += v11 * w11; weight += w11; }

        const offset = (py * width + px) * 4;
        if (weight < 0.2) {
          data[offset + 3] = 0;
          continue;
        }

        const value = sum / weight;
        const binIndex = Math.max(
          0,
          Math.min(
            ANOMALY_BIN_COUNT - 1,
            Math.floor((value + scale) / ANOMALY_BIN_HPA)
          )
        );
        const style = ANOMALY_BIN_STYLES[binIndex];
        // Desvanecer únicamente en bordes costeros para no sangrar color sobre
        // el continente; la opacidad por clase ya distingue las bandas débiles.
        const alpha = style.alpha * Math.min(1, weight);

        data[offset] = style.rgb[0];
        data[offset + 1] = style.rgb[1];
        data[offset + 2] = style.rgb[2];
        data[offset + 3] = Math.round(255 * alpha);
      }
    }

    ctx.putImageData(image, 0, 0);

    const latMin = Math.min(lats[0], lats[rows - 1]);
    const latMax = Math.max(lats[0], lats[rows - 1]);
    const lonMin = Math.min(lons[0], lons[cols - 1]);
    const lonMax = Math.max(lons[0], lons[cols - 1]);
    const dLat = rows > 1 ? Math.abs(lats[1] - lats[0]) : 0.25;
    const dLon = cols > 1 ? Math.abs(lons[1] - lons[0]) : 0.25;

    return {
      dataUrl: canvas.toDataURL('image/png'),
      bounds: [
        [latMin - dLat / 2, lonMin - dLon / 2],
        [latMax + dLat / 2, lonMax + dLon / 2]
      ]
    };
  }

  /**
   * Anomalía en la celda oceánica válida más cercana al núcleo (o centroide).
   * Devuelve null si no hay dato finito.
   */
  sampleAnomalyNear(anomaly, lats, lons, lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    let bestValue = null;
    let bestDistance = Infinity;
    const cosLat = Math.cos(lat * Math.PI / 180);

    for (let i = 0; i < lats.length; i++) {
      const dLat = lats[i] - lat;
      for (let j = 0; j < lons.length; j++) {
        const value = anomaly[i] && anomaly[i][j];
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        const dLon = (lons[j] - lon) * cosLat;
        const distance = dLat * dLat + dLon * dLon;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestValue = value;
        }
      }
    }

    return bestValue;
  }

  /**
   * Publica la anomalía del núcleo en la cabecera de la tarjeta del mapa 2.
   * Sin dato finito el badge se oculta en lugar de mostrar valores ficticios.
   */
  updateAnomalyBadge(value, isForecast) {
    const badge = document.getElementById('anomalyCoreBadge');
    if (!badge) return;

    if (!Number.isFinite(value)) {
      badge.hidden = true;
      badge.textContent = '';
      return;
    }

    const sign = value > 0 ? '+' : (value < 0 ? '-' : '');
    const forecastPrefix = isForecast ? '📡 GFS · ' : '';
    badge.hidden = false;
    badge.textContent = `${forecastPrefix}ΔP núcleo: ${sign}${Math.abs(value).toFixed(1)} hPa`;
    badge.style.color = value >= 0 ? '#fca5a5' : '#93c5fd';
    badge.style.borderColor = value >= 0
      ? 'rgba(239, 68, 68, 0.45)'
      : 'rgba(59, 130, 246, 0.45)';
  }

  /**
   * Actualiza el Mapa de Anomalías Espaciales de Presión.
   * ΔP(x,t) = P(x,t) - media oceánica del dominio en la misma fecha.
   * Es un diagnóstico de estructura espacial, no una anomalía climatológica.
   */
  updateAnomalyMap(spatialGrid, centerLat, centerLon, maxPressure, dateStr = null, modelId = null) {
    this.anomalyLayer.clearLayers();

    const hasValidGrid = this.isValidGrid(spatialGrid, dateStr, modelId);
    const hasAnomaly = hasValidGrid && Array.isArray(spatialGrid.anomaly);
    this.setGridNotice(this.anomalyGridNotice, !hasAnomaly);
    this.setAnomalyLegend(hasAnomaly, ANOMALY_SCALE_HPA, 'Bandas de 4 hPa · P − media oceánica del dominio');
    this.updateAnomalyBadge(null, false);

    if (!hasAnomaly) return;

    const lats = spatialGrid.lats;
    const lons = spatialGrid.lons;
    const anomGrid = spatialGrid.anomaly;
    const scale = ANOMALY_SCALE_HPA;

    // 1. Ráster de relleno continuo con paleta divergente centrada en cero.
    const raster = this.buildAnomalyRaster(anomGrid, lats, lons, scale);
    if (raster) {
      L.imageOverlay(raster.dataUrl, raster.bounds, {
        opacity: 1,
        interactive: false,
        className: 'anomaly-raster-overlay'
      }).addTo(this.anomalyLayer);
    }

    // 2. Isolíneas cada 4 hPa (una cada dos bandas de color) y cero destacada:
    //    las bandas de relleno ya marcan el paso de 2 hPa, así se evita saturar
    //    el mapa de etiquetas.
    const levels = [];
    for (let level = -scale; level <= scale; level += 4) {
      levels.push(level);
    }

    // Control de colisión de etiquetas en píxeles: evita que los números de
    // isolíneas vecinas se encimen cuando el campo está muy comprimido.
    const placedLabels = [];

    levels.forEach((level) => {
      const polylines = MarchingSquares.contour(anomGrid, lats, lons, level);

      polylines.forEach((poly) => {
        if (poly.length < 3) return;
        const isZero = level === 0;
        L.polyline(poly, {
          color: anomalyContourColor(level),
          weight: isZero ? 2.2 : (Math.abs(level) >= 8 ? 1.8 : 1.4),
          dashArray: level < 0 ? '4, 4' : null,
          opacity: isZero ? 0.95 : 0.85,
          smoothFactor: 0.8
        })
          .bindTooltip(
            isZero
              ? `Isolínea 0 hPa: borde de la anomalía espacial<br><small>${dateStr || ''}</small>`
              : `Anomalía espacial ${level > 0 ? '+' : ''}${level} hPa<br><small>P − media oceánica del dominio</small>`,
            { sticky: true, direction: 'top' }
          )
          .addTo(this.anomalyLayer);

        if (poly.length > 8) {
          const labelClass = isZero
            ? 'anomaly-label-inline anomaly-label-zero'
            : (level > 0 ? 'anomaly-label-inline anomaly-label-pos' : 'anomaly-label-inline anomaly-label-neg');

          let labelPoint = null;
          for (const fraction of [0.35, 0.65, 0.15, 0.5]) {
            const candidate = poly[Math.floor(poly.length * fraction)];
            const point = this.anomalyMap.latLngToContainerPoint(candidate);
            const collides = placedLabels.some((placed) => point.distanceTo(placed) < 34);
            if (!collides) {
              labelPoint = { latlng: candidate, point };
              break;
            }
          }

          if (labelPoint) {
            placedLabels.push(labelPoint.point);
            L.marker(labelPoint.latlng, {
              icon: L.divIcon({
                className: labelClass,
                html: `${level > 0 ? '+' : ''}${level}`,
                iconSize: [30, 14],
                iconAnchor: [15, 7]
              }),
              interactive: false
            }).addTo(this.anomalyLayer);
          }
        }
      });
    });

    // 3. Leyenda: referencia real de la media oceánica usada en el cálculo.
    const referenceValue = Number.isFinite(spatialGrid.anomaly_reference_value)
      ? spatialGrid.anomaly_reference_value
      : null;
    const parts = [];
    if (dateStr) parts.push(dateStr);
    if (referenceValue !== null) parts.push(`ref. ${referenceValue.toFixed(1)} hPa`);
    this.setAnomalyLegend(
      true,
      scale,
      `Bandas de 4 hPa${parts.length ? ` · ${parts.join(' · ')}` : ''}`
    );

    // 4. Marcador de referencia del centro solo con métricas finitas.
    const coreAnomaly = this.sampleAnomalyNear(
      anomGrid, lats, lons, centerLat, centerLon
    );

    if (Number.isFinite(centerLat) &&
      Number.isFinite(centerLon) &&
      Number.isFinite(maxPressure)) {
      const coreAnomalyText = Number.isFinite(coreAnomaly)
        ? `<br>ΔP espacial: <b>${coreAnomaly > 0 ? '+' : ''}${coreAnomaly.toFixed(1)} hPa</b>`
        : '';
      L.circleMarker([centerLat, centerLon], {
        radius: 6,
        color: '#ffffff',
        fillColor: '#f59e0b',
        fillOpacity: 0.9,
        weight: 2
      })
        .bindTooltip(
          `Centro APS: ${maxPressure.toFixed(1)} hPa${coreAnomalyText}`,
          { sticky: true, direction: 'top' }
        )
        .addTo(this.anomalyLayer);
    }

    // 5. Badge de anomalía del núcleo (sin ocultar la referencia general).
    const isForecast = modelId === 'noaa_gfs_forecast';
    this.updateAnomalyBadge(coreAnomaly, isForecast);
  }
}
