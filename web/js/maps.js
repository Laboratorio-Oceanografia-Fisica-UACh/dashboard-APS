/**
 * maps.js
 * Visualización geoespacial interactiva del Anticiclón del Pacífico Sur (APS / ASPS)
 * Implementa Par Dinámico V6.0 (LOFA - UACh):
 * - Núcleo Continuo Submalla 2D (+) y Centroide Barométrico Adaptativo (◇).
 * - Vector Geodésico de Desacople Físico (Distancia D_nc y Rumbo Náutico θ).
 * - Trazado de Isobaras Reales (Marching Squares 2D) con Isóbara 1020 hPa destacada.
 * - Relleno de presión superficial en bandas discretas de 4 hPa (980-1040 hPa)
 *   con colorbar opcional; la rampa secuencial pasa por el dorado de la isóbara
 *   crítica de 1020 hPa.
 * - Mapa 2: ráster divergente en bandas discretas de 4 hPa de la anomalía
 *   espacial (P - media oceánica del día), isolíneas cada 4 hPa, línea de cero
 *   y leyenda de clases sincronizada con el campo.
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
// ESCALA ABSOLUTA Y PALETA SECUENCIAL DEL CAMPO DE PRESIÓN SUPERFICIAL
// Una sola rampa continua, sin bisagras ni cortes: azul (baja) -> verde
// (intermedia) -> dorado/rojo (alta). El tramo cercano a 1020 hPa es
// deliberadamente dorado, el mismo color de la isóbara crítica, para que
// leyenda e isóbara se lean como el mismo dato sin marcas adicionales.
// =============================================================================
// Escala fija: permite comparar colores entre fechas distintas sin reescalados.
// 960 hPa cubre los ciclones extratropicales profundos al sur de 35°S y
// 1040 hPa los bloqueos extremos; los valores fuera de rango se saturan en la
// clase extrema. La rampa baja en cian/celeste de alta luminosidad para
// conservar contraste sobre la base cartográfica oscura.
const PRESSURE_SCALE_MIN = 960;
const PRESSURE_SCALE_MAX = 1040;
const PRESSURE_BIN_HPA = 4;
const PRESSURE_BIN_COUNT = Math.round(
  (PRESSURE_SCALE_MAX - PRESSURE_SCALE_MIN) / PRESSURE_BIN_HPA
);
// Marcas deterministas de la colorbar: no dependen de los datos del día.
const PRESSURE_COLORBAR_TICKS = [960, 980, 1000, 1020, 1040];
// Opacidad del relleno: suficiente para que cada banda conserve su matiz frente
// a la colorbar sobre la base oscura, baja para no tapar isóbaras, par dinámico
// ni retícula. El continente queda fuera del ráster, así que la costa sigue
// leyéndose por contraste entre tierra gris y océano coloreado.
const PRESSURE_FILL_ALPHA = 0.55;

const PRESSURE_COLOR_STOPS = [
  { p: 960, rgb: [224, 242, 254] },
  { p: 970, rgb: [125, 211, 252] },
  { p: 980, rgb: [14, 165, 233] },
  { p: 990, rgb: [29, 78, 216] },
  { p: 1000, rgb: [8, 145, 178] },
  { p: 1010, rgb: [22, 163, 74] },
  { p: 1016, rgb: [163, 230, 53] },
  { p: 1020, rgb: [250, 204, 21] },
  { p: 1026, rgb: [249, 115, 22] },
  { p: 1032, rgb: [220, 38, 38] },
  { p: 1040, rgb: [127, 29, 29] }
];

function pressureColor(p) {
  const clamped = Math.max(PRESSURE_SCALE_MIN, Math.min(PRESSURE_SCALE_MAX, p));
  for (let i = 0; i < PRESSURE_COLOR_STOPS.length - 1; i += 1) {
    const a = PRESSURE_COLOR_STOPS[i];
    const b = PRESSURE_COLOR_STOPS[i + 1];
    if (clamped >= a.p && clamped <= b.p) {
      const f = (clamped - a.p) / (b.p - a.p || 1);
      return [
        Math.round(a.rgb[0] + (b.rgb[0] - a.rgb[0]) * f),
        Math.round(a.rgb[1] + (b.rgb[1] - a.rgb[1]) * f),
        Math.round(a.rgb[2] + (b.rgb[2] - a.rgb[2]) * f)
      ];
    }
  }
  return PRESSURE_COLOR_STOPS[PRESSURE_COLOR_STOPS.length - 1].rgb;
}

// Estilos precalculados por clase: el color se toma del centro de la banda para
// que mapa y colorbar muestren exactamente el mismo swatch.
const PRESSURE_BIN_STYLES = (() => {
  const styles = [];
  for (let index = 0; index < PRESSURE_BIN_COUNT; index += 1) {
    const min = PRESSURE_SCALE_MIN + index * PRESSURE_BIN_HPA;
    styles.push({
      min,
      max: min + PRESSURE_BIN_HPA,
      rgb: pressureColor(min + PRESSURE_BIN_HPA / 2),
      alpha: PRESSURE_FILL_ALPHA
    });
  }
  return styles;
})();

// =============================================================================
// CLASE PRINCIPAL: DASHBOARD MAPS (PAR DINÁMICO V6.0)
// =============================================================================
class DashboardMaps {
  constructor() {
    this.pressureMap = null;
    this.anomalyMap = null;

    // Capas dinámicas
    this.pressureFillLayer = null;
    this.pressureLegend = null;
    this.isobarLayer = null;
    this.coreMarker = null;
    this.centroidMarker = null;
    this.decouplingLine = null;
    this.anomalyLayer = null;
    this.anomalyLegend = null;

    // Estado del relleno de presión (preferencia persistida en localStorage).
    this.showPressureFill = true;
    this._pressureField = null;
    this._pressureFillOverlay = null;

    // Herramienta de área seleccionable (ROI).
    this.roiLayer = null;
    this.roiLayerAnomaly = null;
    this.roiPreview = null;
    this.roiStart = null;
    this.roiBounds = null;
    this.roiToolActive = false;
    this.onRoiChange = null;
    this._roiToastTimer = null;
    this._roiBadge = null;
    this._roiBadgeStats = null;
    this._roiBadgePinned = false;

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
      zoomControl: false,
      preferCanvas: true
    });

    // Control de zoom a la derecha: libera el borde oeste para los rótulos de
    // latitud, que de otro modo quedan bajo los botones +/−.
    L.control.zoom({ position: 'topright' }).addTo(this.pressureMap);

    L.tileLayer(baseTileUrl, tileOptions).addTo(this.pressureMap);
    // El relleno se crea antes que las isóbaras: así queda siempre por debajo
    // de las líneas, el par dinámico y la retícula.
    this.pressureFillLayer = L.layerGroup().addTo(this.pressureMap);
    this.isobarLayer = L.layerGroup().addTo(this.pressureMap);
    this.roiLayer = L.layerGroup().addTo(this.pressureMap);
    this.pressureGridNotice = this.createGridNotice(this.pressureMap);
    this.pressureLegend = this.createPressureLegend(this.pressureMap);

    // 2. Inicializar Mapa 2: Campo de Anomalías de Presión
    this.anomalyMap = L.map('anomalyMap', {
      center: defaultCenter,
      zoom: defaultZoom,
      minZoom,
      maxZoom,
      zoomControl: false,
      preferCanvas: true
    });

    L.control.zoom({ position: 'topright' }).addTo(this.anomalyMap);

    L.tileLayer(baseTileUrl, tileOptions).addTo(this.anomalyMap);
    this.anomalyLayer = L.layerGroup().addTo(this.anomalyMap);
    this.roiLayerAnomaly = L.layerGroup().addTo(this.anomalyMap);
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

    // 4. Agregar Graticule Geodésico.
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

    // 5. Control de relleno de presión (preferencia persistida por el usuario)
    this.initPressureFillToggle();

    // 6. Herramienta de área seleccionable
    this.initRoiTool();

    // 6b. La tarjeta flotante acompaña a la caja al mover o redimensionar.
    this.pressureMap.on('move zoom resize', () => this.positionRoiBadge());

    // 7. El mapa ocupa toda la tarjeta: recalcular el tamaño tras el layout y
    // en cada cambio de ventana para que Leaflet no conserve dimensiones viejas.
    window.requestAnimationFrame(() => {
      this.pressureMap.invalidateSize();
      this.anomalyMap.invalidateSize();
    });
    window.addEventListener('resize', () => {
      this.pressureMap.invalidateSize();
      this.anomalyMap.invalidateSize();
    });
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

  /**
   * Retícula geográfica con rótulos anclados al borde visible del mapa.
   * Las líneas son geográficas y viven siempre en su meridiano o paralelo; los
   * números se recolocan en cada movimiento para que nunca queden recortados
   * por el borde del contenedor (el ancho del mapa cambia con el layout, el
   * zoom y la ventana).
   */
  addGraticule(mapInstance) {
    // Retícula sólida y hairline: se lee como andamiaje geográfico y nunca se
    // confunde con las isóbaras punteadas de baja presión que viven en el mapa.
    const graticuleStyle = {
      color: 'rgba(203, 213, 225, 0.20)',
      weight: 0.8,
      dashArray: null,
      interactive: false,
      pane: 'graticulePane'
    };

    const lats = [-10, -20, -30, -40, -50];
    const lons = [-70, -80, -90, -100, -110, -120];

    lats.forEach(lat => {
      L.polyline([[lat, -130], [lat, -65]], graticuleStyle).addTo(mapInstance);
    });
    lons.forEach(lon => {
      L.polyline([[-10, lon], [-56, lon]], graticuleStyle).addTo(mapInstance);
    });

    const labelLayer = L.layerGroup().addTo(mapInstance);
    // Distancia en píxeles desde los bordes donde se anclan los rótulos.
    const LAT_LABEL_X = 26;
    const LON_LABEL_Y = 9;
    // Mantiene los rótulos de longitud separados del control de zoom (arriba a
    // la derecha) y del borde del contenedor por ambos lados.
    const LON_LABEL_MIN_X = 74;
    const LON_LABEL_MAX_PAD = 70;
    // Media caja del rótulo, usada para descartar superposiciones entre ejes.
    const LABEL_HALF_W = 23;
    const LABEL_HALF_H = 7;

    const iconFor = (text) => L.divIcon({
      className: 'graticule-label',
      html: text,
      iconSize: [46, 14],
      iconAnchor: [23, 7]
    });

    const drawLabels = () => {
      labelLayer.clearLayers();
      const bounds = mapInstance.getBounds();
      const size = mapInstance.getSize();
      const lonMaxX = size.x - LON_LABEL_MAX_PAD;

      // Cajas ya ocupadas: los rótulos de longitud se dibujan primero porque la
      // fila superior del mapa es su lugar canónico.
      const placed = [];
      const collides = (rect) => placed.some((p) => !(
        rect.x2 < p.x1 || rect.x1 > p.x2 || rect.y2 < p.y1 || rect.y1 > p.y2
      ));

      lons.forEach(lon => {
        if (lon <= bounds.getWest() || lon >= bounds.getEast()) return;
        const x = Math.min(
          lonMaxX,
          Math.max(
            LON_LABEL_MIN_X,
            mapInstance.latLngToContainerPoint([0, lon]).x
          )
        );
        placed.push({
          x1: x - LABEL_HALF_W,
          x2: x + LABEL_HALF_W,
          y1: LON_LABEL_Y - LABEL_HALF_H,
          y2: LON_LABEL_Y + LABEL_HALF_H
        });
        const anchor = mapInstance.containerPointToLatLng([x, LON_LABEL_Y]);
        L.marker(anchor, {
          icon: iconFor(`${Math.abs(lon)}°W`),
          interactive: false,
          pane: 'graticulePane'
        }).addTo(labelLayer);
      });

      lats.forEach(lat => {
        if (lat >= bounds.getNorth() || lat <= bounds.getSouth()) return;
        const y = mapInstance.latLngToContainerPoint([lat, 0]).y;
        if (y < LABEL_HALF_H || y > size.y - LABEL_HALF_H) return;
        const rect = {
          x1: LAT_LABEL_X - LABEL_HALF_W,
          x2: LAT_LABEL_X + LABEL_HALF_W,
          y1: y - LABEL_HALF_H,
          y2: y + LABEL_HALF_H
        };
        if (collides(rect)) return;
        placed.push(rect);
        const anchor = mapInstance.containerPointToLatLng([LAT_LABEL_X, y]);
        L.marker(anchor, {
          icon: iconFor(`${Math.abs(lat)}°S`),
          interactive: false,
          pane: 'graticulePane'
        }).addTo(labelLayer);
      });
    };

    mapInstance.on('moveend', drawLabels);
    mapInstance.on('zoomend', drawLabels);
    mapInstance.on('resize', drawLabels);
    drawLabels();
  }

  /**
   * Activa el modo de dibujo de área: el arrastre del mouse delimita el ROI.
   * El rectángulo se dibuja en ambos mapas y se ajusta a la rejilla real.
   */
  initRoiTool() {
    const toggle = document.getElementById('roiToggleBtn');
    if (!toggle) return;

    toggle.addEventListener('click', () => this.handleRoiToggleClick());

    this.pressureMap.on('mousedown', (event) => this.onRoiMouseDown(event));
    this.pressureMap.on('mousemove', (event) => this.onRoiMouseMove(event));
    this.pressureMap.on('mouseup', (event) => this.onRoiMouseUp(event));
    // Si el arrastre termina fuera del recuadro del mapa, el mapa no recibe el
    // evento: se cierra el trazo a nivel de documento para no dejar la
    // herramienta activa con un preview a medio dibujar.
    document.addEventListener('mouseup', () => this.onRoiMouseUp());
    this.updateRoiToggleState();
  }

  /**
   * Comportamiento del botón "▣ Área":
   * - si el dibujo está activo, lo cancela;
   * - si hay un área vigente, la elimina sin entrar en modo dibujo;
   * - si no hay área, habilita el dibujo de una nueva.
   * Así nunca queda un área seleccionada sin forma de quitarla.
   */
  handleRoiToggleClick() {
    if (this.roiToolActive) {
      this.setRoiToolActive(false);
      return;
    }
    if (this.roiBounds) {
      this.clearRoiAndNotify();
      return;
    }
    this.setRoiToolActive(true);
  }

  /**
   * Refleja el estado del botón: activo al dibujar, "eliminar" cuando existe
   * un área y "dibujar" cuando no hay ninguna.
   */
  updateRoiToggleState() {
    const toggle = document.getElementById('roiToggleBtn');
    if (!toggle) return;
    toggle.classList.toggle('is-active', this.roiToolActive);
    toggle.setAttribute('aria-pressed', String(this.roiToolActive));
    if (this.roiToolActive) {
      toggle.title = 'Cancelar el dibujo del área';
    } else if (this.roiBounds) {
      toggle.title = 'Eliminar el área seleccionada';
    } else {
      toggle.title = 'Dibujar un área de monitoreo sobre el mapa';
    }
  }

  setRoiToolActive(active) {
    this.roiToolActive = Boolean(active);
    const container = this.pressureMap.getContainer();
    if (container) container.classList.toggle('map-drawing', this.roiToolActive);

    if (this.roiToolActive) {
      this.pressureMap.dragging.disable();
      this.pressureMap.doubleClickZoom.disable();
    } else {
      this.pressureMap.dragging.enable();
      this.pressureMap.doubleClickZoom.enable();
      this.removeRoiPreview();
    }
    this.updateRoiToggleState();
  }

  onRoiMouseDown(event) {
    if (!this.roiToolActive) return;
    // El origen del arrastre se fija DESPUÉS de limpiar el preview anterior:
    // removeRoiPreview() también reinicia roiStart y, si se llamaba después de
    // guardarlo, el arrastre quedaba sin punto de partida y el rectángulo se
    // congelaba en 0° x 0° (la validación lo rechazaba siempre por pequeño).
    this.removeRoiPreview();
    this.roiStart = event.latlng;
    this.roiPreview = L.rectangle([event.latlng, event.latlng], {
      color: '#22d3ee',
      weight: 2,
      dashArray: '6, 4',
      fillColor: '#22d3ee',
      fillOpacity: 0.06,
      interactive: false
    }).addTo(this.pressureMap);
  }

  onRoiMouseMove(event) {
    if (!this.roiToolActive || !this.roiPreview || !this.roiStart) return;
    this.roiPreview.setBounds(L.latLngBounds(this.roiStart, event.latlng));
  }

  onRoiMouseUp() {
    if (!this.roiToolActive || !this.roiPreview) return;
    const drawn = this.roiPreview.getBounds();
    this.removeRoiPreview();
    this.setRoiToolActive(false);

    // Sin rejilla real no hay nada que ajustar: se informa la causa verdadera
    // en lugar de culpar a un área que el usuario quizá dibujó bien.
    if (!this._pressureField) {
      this.showRoiToast('Campo 2D no disponible para esta fecha/modelo.');
      return;
    }

    const snapped = this.snapRoiBounds(drawn);
    if (!snapped) {
      this.showRoiToast(
        'Selección demasiado pequeña: mínimo 1° × 1° (al menos 2 × 2 celdas).'
      );
      return;
    }
    this.setRoiBounds(snapped, { notify: true });
  }

  removeRoiPreview() {
    if (this.roiPreview) {
      this.pressureMap.removeLayer(this.roiPreview);
      this.roiPreview = null;
    }
    // Reinicia también el origen: quien cree un preview debe fijarlo después
    // de llamar a este método (ver onRoiMouseDown).
    this.roiStart = null;
  }

  /**
   * Ajusta los bordes dibujados a centros de celda reales de la rejilla activa.
   * Devuelve null si no alcanza el mínimo de 1° o si no hay 2x2 celdas.
   */
  snapRoiBounds(bounds) {
    const field = this._pressureField;
    if (!field || !bounds) return null;

    const south = bounds.getSouth();
    const north = bounds.getNorth();
    const west = bounds.getWest();
    const east = bounds.getEast();

    const latsIn = field.lats.filter((v) => v >= south - 1e-9 && v <= north + 1e-9);
    const lonsIn = field.lons.filter((v) => v >= west - 1e-9 && v <= east + 1e-9);
    if (latsIn.length < 2 || lonsIn.length < 2) return null;

    const s = Math.min(...latsIn);
    const n = Math.max(...latsIn);
    const w = Math.min(...lonsIn);
    const e = Math.max(...lonsIn);

    // Mínimo efectivo recomendado: max(1.0°, 3 pasos de rejilla). Con 0.25°
    // sigue siendo 1.0°; con 0.5° sube a 1.5° para evitar áreas de 2×2 celdas.
    const stepDeg = Math.abs(field.lats[1] - field.lats[0]);
    const minSpan = (typeof roiRecommendedMinSpanDeg === 'function')
      ? roiRecommendedMinSpanDeg(stepDeg)
      : (typeof ROI_MIN_SPAN_DEG === 'number' ? ROI_MIN_SPAN_DEG : 1.0);
    if (n - s < minSpan - 1e-9 || e - w < minSpan - 1e-9) return null;

    return { south: s, west: w, north: n, east: e };
  }

  /**
   * Dibuja el ROI en ambos mapas y avisa al panel si corresponde.
   */
  setRoiBounds(bounds, options = {}) {
    const notify = options.notify !== false;
    if (!bounds) {
      this.clearRoi();
      return;
    }
    this.roiBounds = { ...bounds };
    // Una caja nueva vuelve a colocar la tarjeta junto al área.
    this._roiBadgePinned = false;
    this.drawRoiRectangle(this.roiLayer, bounds, '#22d3ee');
    this.drawRoiRectangle(this.roiLayerAnomaly, bounds, '#22d3ee');
    this.updateRoiToggleState();
    if (notify && typeof this.onRoiChange === 'function') {
      this.onRoiChange({ ...bounds });
    }
  }

  drawRoiRectangle(layer, bounds, color) {
    if (!layer) return;
    layer.clearLayers();
    L.rectangle(
      [[bounds.south, bounds.west], [bounds.north, bounds.east]],
      {
        color,
        weight: 2,
        dashArray: '6, 4',
        fillColor: color,
        fillOpacity: 0.06,
        interactive: false
      }
    ).addTo(layer);
  }

  clearRoi() {
    this.roiBounds = null;
    this._roiBadgePinned = false;
    if (this.roiLayer) this.roiLayer.clearLayers();
    if (this.roiLayerAnomaly) this.roiLayerAnomaly.clearLayers();
    this.hideRoiBadge();
    this.updateRoiToggleState();
  }

  /**
   * Elimina el área vigente y avisa al panel para que borre también su estado
   * (hash, localStorage y métricas). Se usa desde el botón "▣ Área".
   */
  clearRoiAndNotify() {
    this.clearRoi();
    if (typeof this.onRoiChange === 'function') {
      this.onRoiChange(null);
    }
  }

  getRoiField() {
    if (!this._pressureField) return null;
    return {
      lats: this._pressureField.lats,
      lons: this._pressureField.lons,
      grid: this._pressureField.grid,
      date: this.currentDate,
      modelId: this.currentModelId
    };
  }

  showRoiToast(message) {
    const container = this.pressureMap.getContainer();
    if (!container) return;
    let toast = container.querySelector('.roi-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'roi-toast';
      container.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(this._roiToastTimer);
    this._roiToastTimer = window.setTimeout(() => {
      toast.classList.remove('is-visible');
    }, 2800);
  }

  /**
   * Crea (una sola vez) la tarjeta flotante del área seleccionada.
   * Vive dentro del contenedor de Leaflet para poder anclarse a la caja y
   * moverse con el mapa sin afectar el layout de la página.
   */
  ensureRoiBadge() {
    if (this._roiBadge) return this._roiBadge;
    const container = this.pressureMap.getContainer();
    if (!container) return null;
    const card = document.createElement('div');
    card.className = 'roi-badge';
    card.hidden = true;
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', 'Resumen del área de monitoreo');
    // La tarjeta no debe iniciar un arrastre del mapa ni el dibujo del área.
    L.DomEvent.disableClickPropagation(card);
    L.DomEvent.disableScrollPropagation(card);
    this.enableRoiBadgeDrag(card);
    container.appendChild(card);
    this._roiBadge = card;
    return card;
  }

  /**
   * Permite arrastrar la tarjeta con el mouse. Al moverla queda fijada: deja
   * de recalcularse respecto de la caja en cada zoom o desplazamiento, que es
   * lo que provocaba que volviera a tapar el mapa.
   */
  enableRoiBadgeDrag(card) {
    const LIMITE = 6;

    const mover = (clientX, clientY, origen) => {
      const size = this.pressureMap.getSize();
      const maxLeft = Math.max(LIMITE, size.x - card.offsetWidth - LIMITE);
      const maxTop = Math.max(LIMITE, size.y - card.offsetHeight - LIMITE);
      const left = Math.max(
        LIMITE, Math.min(origen.left + (clientX - origen.x), maxLeft)
      );
      const top = Math.max(
        LIMITE, Math.min(origen.top + (clientY - origen.y), maxTop)
      );
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
    };

    card.addEventListener('pointerdown', (event) => {
      if (event.button !== undefined && event.button !== 0) return;
      const target = event.target;
      // El enlace "detalle" debe seguir siendo clicable, no arrastrable.
      if (target && typeof target.closest === 'function' && target.closest('a')) {
        return;
      }

      const origen = {
        x: event.clientX,
        y: event.clientY,
        left: parseFloat(card.style.left) || LIMITE,
        top: parseFloat(card.style.top) || LIMITE
      };
      let movido = false;
      event.preventDefault();
      event.stopPropagation();

      const onMove = (moveEvent) => {
        // Un clic sin arrastre no debe fijar la tarjeta; se fija al mover.
        if (!movido) {
          const dx = Math.abs(moveEvent.clientX - origen.x);
          const dy = Math.abs(moveEvent.clientY - origen.y);
          if (dx < 3 && dy < 3) return;
          movido = true;
          this._roiBadgePinned = true;
          card.classList.add('is-dragging');
        }
        mover(moveEvent.clientX, moveEvent.clientY, origen);
        moveEvent.preventDefault();
      };
      const onEnd = () => {
        card.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onEnd);
        window.removeEventListener('pointercancel', onEnd);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onEnd);
      window.addEventListener('pointercancel', onEnd);
    });
  }

  /**
   * Pinta el resumen compacto junto a la caja. Con ``null`` la oculta.
   */
  renderRoiBadge(resumen) {
    const card = this.ensureRoiBadge();
    if (!card) return;
    if (!resumen || !this.roiBounds) {
      this.hideRoiBadge();
      return;
    }
    this._roiBadgeStats = resumen;
    const gfs = resumen.gfs ? '<span class="roi-badge-gfs">GFS</span>' : '';
    card.innerHTML = `
      <div class="roi-badge-head">
        <span class="roi-badge-grip" aria-hidden="true">⠿</span>
        <span class="roi-badge-title">Área</span>
        <span class="roi-badge-extent">${resumen.extent}</span>${gfs}
      </div>
      <dl class="roi-badge-rows">
        <div class="roi-badge-row"><dt>Presión media</dt><dd>${resumen.mean}</dd></div>
        <div class="roi-badge-row"><dt>ΔP océano</dt><dd>${resumen.delta}</dd></div>
        <div class="roi-badge-row"><dt>Área ≥ 1020</dt><dd>${resumen.coverage}</dd></div>
        <div class="roi-badge-row"><dt>Anomalía WMO</dt><dd>${resumen.anomaly}</dd></div>
      </dl>
      <p class="roi-badge-foot">${resumen.foot} ·
        <a class="roi-badge-link" href="#roiSection">detalle</a></p>
    `;
    const link = card.querySelector('.roi-badge-link');
    if (link) {
      link.addEventListener('click', (event) => {
        event.preventDefault();
        const section = document.getElementById('roiSection');
        if (section) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    card.hidden = false;
    this.positionRoiBadge();
  }

  /**
   * Ancla la tarjeta FUERA de la caja seleccionada, junto a una de sus
   * esquinas: primero a la derecha del borde este, luego a la izquierda, y si
   * no hay espacio, encima o debajo. Solo si la caja ocupa todo el mapa se
   * acepta el borde con menor superposición, porque no existe hueco libre.
   */
  positionRoiBadge() {
    const card = this._roiBadge;
    if (!card || card.hidden || !this.roiBounds) return;
    const map = this.pressureMap;
    const size = map.getSize();
    const margin = 6;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const maxLeft = Math.max(margin, size.x - width - margin);
    const maxTop = Math.max(margin, size.y - height - margin);

    // Posición fijada por el usuario: no se recalcula respecto de la caja.
    if (this._roiBadgePinned) {
      const left = Math.max(
        margin, Math.min(parseFloat(card.style.left) || margin, maxLeft)
      );
      const top = Math.max(
        margin, Math.min(parseFloat(card.style.top) || margin, maxTop)
      );
      card.style.left = `${Math.round(left)}px`;
      card.style.top = `${Math.round(top)}px`;
      card.style.visibility = 'visible';
      return;
    }

    const geobox = L.latLngBounds(
      [this.roiBounds.south, this.roiBounds.west],
      [this.roiBounds.north, this.roiBounds.east]
    );
    if (!map.getBounds().intersects(geobox)) {
      card.style.visibility = 'hidden';
      return;
    }
    card.style.visibility = 'visible';

    const nw = map.latLngToContainerPoint([
      this.roiBounds.north, this.roiBounds.west
    ]);
    const se = map.latLngToContainerPoint([
      this.roiBounds.south, this.roiBounds.east
    ]);
    const caja = {
      left: Math.min(nw.x, se.x),
      right: Math.max(nw.x, se.x),
      top: Math.min(nw.y, se.y),
      bottom: Math.max(nw.y, se.y)
    };

    const gap = 6;

    // Candidatos en orden de preferencia: todos quedan fuera de la caja.
    const candidatos = [
      { left: caja.right + gap, top: caja.top },                    // esquina NE, a la derecha
      { left: caja.left - width - gap, top: caja.top },             // esquina NW, a la izquierda
      { left: caja.right - width, top: caja.top - height - gap },   // esquina NE, encima
      { left: caja.left, top: caja.top - height - gap },            // esquina NW, encima
      { left: caja.right - width, top: caja.bottom + gap },         // esquina SE, debajo
      { left: caja.left, top: caja.bottom + gap },                  // esquina SW, debajo
      { left: caja.right + gap, top: caja.bottom - height },        // esquina SE, a la derecha
      { left: caja.left - width - gap, top: caja.bottom - height }  // esquina SW, a la izquierda
    ].map((p) => ({
      left: Math.max(margin, Math.min(p.left, maxLeft)),
      top: Math.max(margin, Math.min(p.top, maxTop))
    }));

    const solape = (p) => {
      const ancho = Math.min(p.left + width, caja.right) - Math.max(p.left, caja.left);
      const alto = Math.min(p.top + height, caja.bottom) - Math.max(p.top, caja.top);
      return Math.max(0, ancho) * Math.max(0, alto);
    };

    const sinSolape = candidatos.find((p) => solape(p) === 0);
    const elegido = sinSolape || candidatos.reduce(
      (mejor, p) => (solape(p) < solape(mejor) ? p : mejor)
    );

    card.style.left = `${Math.round(elegido.left)}px`;
    card.style.top = `${Math.round(elegido.top)}px`;
  }

  hideRoiBadge() {
    this._roiBadgeStats = null;
    if (this._roiBadge) {
      this._roiBadge.hidden = true;
      this._roiBadge.innerHTML = '';
    }
  }

  /**
   * Actualiza el Mapa de Presión con el Par Dinámico V6.0:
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

    // Relleno de presión y su colorbar: solo con rejilla real del día y si el
    // usuario no los ha ocultado desde la cabecera de la tarjeta.
    this._pressureField = field;
    this.renderPressureFill();
    this.setPressureLegend(hasValidGrid && this.showPressureFill);
    const fillToggle = document.getElementById('pressureFillToggle');
    if (fillToggle) fillToggle.disabled = !hasValidGrid;

    // Niveles sinópticos fijos y deterministas cada 4 hPa: 960..1044 hPa
    // (22 niveles). La rampa cian/celeste gana luminosidad hacia las bajas
    // presiones para contornear ciclones extratropicales profundos sobre la
    // base oscura. 1020 hPa se conserva en dorado y p < 1020 usa trazo
    // discontinuo.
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
      { p: 1008, color: '#334155', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 1004, color: '#0e7490', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 1000, color: '#155e75', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 996, color: '#164e63', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 992, color: '#0c4a6e', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 988, color: '#075985', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 984, color: '#0369a1', weight: 1.0, dash: '2, 4', highlight: false },
      { p: 980, color: '#0284c7', weight: 1.1, dash: '2, 4', highlight: false },
      { p: 976, color: '#0ea5e9', weight: 1.1, dash: '2, 4', highlight: false },
      { p: 972, color: '#38bdf8', weight: 1.2, dash: '2, 4', highlight: false },
      { p: 968, color: '#7dd3fc', weight: 1.2, dash: '2, 4', highlight: false },
      { p: 964, color: '#bae6fd', weight: 1.2, dash: '2, 4', highlight: false },
      { p: 960, color: '#e0f2fe', weight: 1.2, dash: '2, 4', highlight: false }
    ];

    // Control de colisión de etiquetas: evita que los números de isóbaras
    // vecinas se encimen cuando el campo está comprimido.
    const placedLabels = [];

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
          smoothFactor: 0
        });

        const tooltipText = iso.highlight ?
          `⭐ <b>Isóbara Crítica de 1020 hPa</b> (Límite del Domo Barométrico)` :
          `Isobara ${iso.p} hPa (Marching Squares)`;

        polylineObj.bindTooltip(tooltipText, { permanent: false, direction: 'top', sticky: true });
        polylineObj.addTo(this.isobarLayer);

        if (poly.length > 8) {
          const labelClass = iso.highlight
            ? 'isobar-label-inline highlighted-1020'
            : 'isobar-label-inline';

          // Se prueba otra posición a lo largo de la isolínea antes de omitir
          // la etiqueta, priorizando que nunca se superpongan dos números.
          let labelPoint = null;
          for (const fraction of [0.35, 0.65, 0.15, 0.5]) {
            const candidate = poly[Math.floor(poly.length * fraction)];
            const point = this.pressureMap.latLngToContainerPoint(candidate);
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
                html: `${iso.p}`,
                iconSize: [30, 14],
                iconAnchor: [15, 7]
              }),
              interactive: false
            }).addTo(this.isobarLayer);
          }
        }
      });
    });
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
        <div class="colorbar-caption">ΔP = P − media oceánica del día · bandas de 4 hPa</div>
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
   * Colorbar del campo de presión superficial. Una sola rampa continua con
   * cuatro marcas equidistantes (20 hPa cada una sobre la escala 980-1040);
   * la marca de 1020 hPa va en dorado por ser la isóbara crítica.
   */
  createPressureLegend(mapInstance) {
    const control = L.control({ position: 'bottomright' });
    control.onAdd = () => {
      const div = L.DomUtil.create('div', 'map-colorbar-legend');
      div.hidden = true;
      div.innerHTML = `
        <div class="colorbar-title">Presión superficial (hPa)</div>
        <div class="colorbar-bar colorbar-bins"></div>
        <div class="colorbar-labels colorbar-labels--pressure">
          ${PRESSURE_COLORBAR_TICKS.map((tick) => (
            tick === 1020
              ? `<span class="colorbar-tick-critical">${tick}</span>`
              : `<span>${tick}</span>`
          )).join('')}
        </div>
        <div class="colorbar-caption">Bandas de 4 hPa · 1020 en dorado</div>
      `;
      L.DomEvent.disableClickPropagation(div);
      L.DomEvent.disableScrollPropagation(div);
      return div;
    };
    control.addTo(mapInstance);
    return control;
  }

  /**
   * Muestra u oculta la colorbar de presión y construye sus swatches una sola
   * vez. La barra va a opacidad plena (es una referencia, no una capa) mientras
   * el relleno del mapa conserva su transparencia.
   */
  setPressureLegend(visible) {
    if (!this.pressureLegend) return;
    const container = this.pressureLegend.getContainer();
    if (!container) return;

    container.hidden = !visible;
    if (!visible) return;

    const bar = container.querySelector('.colorbar-bar');
    if (bar && bar.childElementCount !== PRESSURE_BIN_COUNT) {
      bar.innerHTML = '';
      PRESSURE_BIN_STYLES.forEach((style) => {
        const segment = document.createElement('span');
        segment.style.background = `rgb(${style.rgb[0]}, ${style.rgb[1]}, ${style.rgb[2]})`;
        bar.appendChild(segment);
      });
    }
  }

  /**
   * Dibuja o retira el relleno de presión según la preferencia activa y el
   * último campo válido recibido. El ráster se regenera solo al cambiar de
   * fecha o modelo, nunca al pulsar el interruptor.
   */
  renderPressureFill() {
    if (!this.pressureFillLayer) return;
    this.pressureFillLayer.clearLayers();
    this._pressureFillOverlay = null;

    if (!this.showPressureFill || !this._pressureField) return;
    const { lats, lons, grid } = this._pressureField;
    const raster = this.buildPressureRaster(grid, lats, lons);
    if (!raster) return;

    this._pressureFillOverlay = L.imageOverlay(raster.dataUrl, raster.bounds, {
      opacity: 1,
      interactive: false,
      className: 'pressure-raster-overlay'
    }).addTo(this.pressureFillLayer);
  }

  /**
   * Conecta el botón de la cabecera con el relleno y persiste la preferencia.
   * Sin rejilla disponible el control queda deshabilitado en updatePressureMap.
   */
  initPressureFillToggle() {
    const toggle = document.getElementById('pressureFillToggle');
    if (!toggle) return;

    try {
      const stored = window.localStorage.getItem('apsPressureFill');
      this.showPressureFill = stored === null ? true : stored === '1';
    } catch (_error) {
      this.showPressureFill = true;
    }

    const sync = () => {
      toggle.classList.toggle('is-active', this.showPressureFill);
      toggle.setAttribute('aria-pressed', String(this.showPressureFill));
      toggle.textContent = this.showPressureFill ? '▦ Relleno' : '◻ Isóbaras';
    };
    sync();

    toggle.addEventListener('click', () => {
      this.showPressureFill = !this.showPressureFill;
      try {
        window.localStorage.setItem('apsPressureFill', this.showPressureFill ? '1' : '0');
      } catch (_error) {
        // Navegación privada: la preferencia vive solo en memoria.
      }
      sync();
      this.renderPressureFill();
      this.setPressureLegend(this.showPressureFill && !!this._pressureField);
    });
  }

  /**
   * Construye el ráster de un campo escalar como data URL y calcula sus límites
   * geográficos. Los bordes se extienden medio paso de celda para que los
   * centros de píxel coincidan con los centros de celda; las celdas nulas
   * (continente) quedan transparentes.
   * `classify(valor)` devuelve { rgb, alpha } para cada celda o null para omitirla.
   */
  buildBandedRaster(field, lats, lons, classify) {
    const rows = field.length;
    const cols = Array.isArray(field[0]) ? field[0].length : 0;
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
      const value = field[srcRow][srcCol];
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
        const style = classify(value);
        if (!style) {
          data[offset + 3] = 0;
          continue;
        }
        // Desvanecer únicamente en bordes costeros para no sangrar color sobre
        // el continente; la opacidad de cada clase la define quien clasifica.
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
   * Ráster del campo de anomalías espaciales: clases discretas de 4 hPa
   * centradas en cero, con las bandas débiles atenuadas.
   */
  buildAnomalyRaster(anomaly, lats, lons, scale) {
    return this.buildBandedRaster(anomaly, lats, lons, (value) => {
      const binIndex = Math.max(
        0,
        Math.min(
          ANOMALY_BIN_COUNT - 1,
          Math.floor((value + scale) / ANOMALY_BIN_HPA)
        )
      );
      return ANOMALY_BIN_STYLES[binIndex];
    });
  }

  /**
   * Ráster del campo de presión superficial: clases discretas de 4 hPa en la
   * escala absoluta 980-1040 hPa. Los extremos se saturan en la clase extrema
   * en lugar de descartarse, para no dejar huecos sin dato.
   */
  buildPressureRaster(slp, lats, lons) {
    return this.buildBandedRaster(slp, lats, lons, (value) => {
      const binIndex = Math.max(
        0,
        Math.min(
          PRESSURE_BIN_COUNT - 1,
          Math.floor((value - PRESSURE_SCALE_MIN) / PRESSURE_BIN_HPA)
        )
      );
      return PRESSURE_BIN_STYLES[binIndex];
    });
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
    this.setAnomalyLegend(hasAnomaly, ANOMALY_SCALE_HPA, 'ΔP = P − media oceánica del día · bandas de 4 hPa');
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
          smoothFactor: 0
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

    // 3. Leyenda unificada: la anomalía es espacial (respecto a la media
    // oceánica del día), nunca climatológica. La fecha ya viaja en el sello de
    // estado del mapa y la referencia numérica en la cabecera del panel.
    this.setAnomalyLegend(
      true,
      scale,
      'ΔP = P − media oceánica del día · bandas de 4 hPa'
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
