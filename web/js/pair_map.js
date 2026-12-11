/**
 * pair_map.js
 * Mapa Leaflet del Par Dinámico del APS (Núcleo + / Centroide ◇).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * El Bloque A del cliente dibuja la trayectoria del par dinámico directamente
 * sobre un fondo cartográfico real. Este módulo NO calcula física: solo recibe
 * las series ya analizadas por el pipeline (web/data/latest_aps_data.json y
 * web/data/aps_analysis.json) y las proyecta en coordenadas geográficas.
 * Si Leaflet no está disponible, degrada a un aviso explícito ("Mapa no
 * disponible") sin inventar datos ni geometrías de respaldo.
 */
(function (global) {
  'use strict';

  const R_EARTH_KM = 6371.0088;

  const CORE_COLOR = '#fbbf24';
  const CENTROID_COLOR = '#06b6d4';
  const CLIM_COLOR = '#64748b';
  const GRID_COLOR = 'rgba(148, 163, 184, 0.18)';

  const BASE_TILE_URL =
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';

  const DEFAULT_DOMAIN = {
    lat_north: -10,
    lat_south: -56,
    lon_west: -130,
    lon_east: -70
  };

  /** Resuelve Leaflet desde el ámbito global del cliente o del propio window. */
  function getLeaflet() {
    if (global && global.L) return global.L;
    if (typeof L !== 'undefined') return L;
    return null;
  }

  function toNumber(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : null;
  }

  function hasCoords(lat, lon) {
    return toNumber(lat) !== null && toNumber(lon) !== null;
  }

  /** Distancia ortodrómica (Haversine) sobre R = 6371.0088 km (AGENTS.md §3.6). */
  function haversineKm(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const deltaLat = toRad(Number(lat2) - Number(lat1));
    const deltaLon = toRad(Number(lon2) - Number(lon1));
    const a = Math.sin(deltaLat / 2) ** 2 +
      Math.cos(toRad(Number(lat1))) * Math.cos(toRad(Number(lat2))) *
      Math.sin(deltaLon / 2) ** 2;
    return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function formatLatS(lat) {
    const value = toNumber(lat);
    return value === null ? 'N/D' : `${Math.abs(value).toFixed(2)}°S`;
  }

  function formatLonW(lon) {
    const value = toNumber(lon);
    return value === null ? 'N/D' : `${Math.abs(value).toFixed(2)}°W`;
  }

  function formatPmax(value) {
    const numeric = toNumber(value);
    return numeric === null ? 'N/D' : `${numeric.toFixed(2)} hPa`;
  }

  function formatDnc(value) {
    const numeric = toNumber(value);
    return numeric === null ? 'N/D' : `${numeric.toFixed(1)} km`;
  }

  function formatAzimuth(value) {
    const numeric = toNumber(value);
    return numeric === null ? 'N/D' : `${numeric.toFixed(1)}°`;
  }

  /** Etiqueta canónica del régimen sinóptico (fuente única: aps_regimes.js). */
  function regimeLabel(regimeId) {
    if (global.ApsRegimes && typeof global.ApsRegimes.getRegime === 'function') {
      const definition = global.ApsRegimes.getRegime(regimeId);
      if (definition && definition.label) return definition.label;
    }
    return 'Sin datos';
  }

  class PairTrajectoryMap {
    constructor(containerId, options = {}) {
      this.options = options || {};
      this.container = null;
      this.disabled = false;
      this.map = null;
      this.entries = [];
      this.activeDate = null;
      this.domain = { ...DEFAULT_DOMAIN };

      const doc = typeof document !== 'undefined' ? document : null;
      this.container = doc ? doc.getElementById(containerId) : null;
      this.L = getLeaflet();

      const unavailable = () => {
        if (this.container) {
          this.container.innerHTML =
            '<p class="pair-map-fallback">Mapa no disponible.</p>';
        }
      };

      if (!this.L || !this.container) {
        this.disabled = true;
        unavailable();
        return;
      }

      try {
        this.map = this.L.map(containerId, {
          center: [-34.5, -95.0],
          zoom: 4,
          minZoom: 3,
          maxZoom: 9,
          zoomControl: false,
          preferCanvas: true,
          worldCopyJump: false
        });

        this.L.control.zoom({ position: 'topright' }).addTo(this.map);
        this.L.control.scale({ position: 'bottomright', imperial: false }).addTo(this.map);

        this.L.tileLayer(BASE_TILE_URL, {
          attribution: 'Esri, HERE, Garmin, © OpenStreetMap',
          minZoom: 3,
          maxZoom: 9
        }).addTo(this.map);

        this.graticuleLayer = this.L.layerGroup().addTo(this.map);
        this.referenceLayer = this.L.layerGroup().addTo(this.map);
        this.climatologyLayer = this.L.layerGroup().addTo(this.map);
        this.coreLayer = this.L.layerGroup().addTo(this.map);
        this.centroidLayer = this.L.layerGroup().addTo(this.map);
        this.activeLayer = this.L.layerGroup().addTo(this.map);
      } catch (error) {
        console.error('[PAR MAPA] No se pudo inicializar el mapa de trayectoria:', error);
        this.disabled = true;
        this.map = null;
        unavailable();
        return;
      }

      if (typeof global.addEventListener === 'function') {
        global.addEventListener('resize', () => this.invalidateSize());
      }
    }

    /** Guarda el dominio operativo normalizado (solo números finitos). */
    setDomain(domain) {
      if (!domain) return;
      const next = {
        lat_north: toNumber(domain.lat_north),
        lat_south: toNumber(domain.lat_south),
        lon_west: toNumber(domain.lon_west),
        lon_east: toNumber(domain.lon_east)
      };
      if (Object.values(next).some((value) => value === null)) return;
      this.domain = next;
    }

    invalidateSize() {
      if (this.map && typeof this.map.invalidateSize === 'function') {
        this.map.invalidateSize();
      }
    }

    /** Limpia todas las capas vectoriales conservando el fondo cartográfico. */
    clearLayers() {
      if (this.disabled) return;
      [
        this.graticuleLayer,
        this.referenceLayer,
        this.climatologyLayer,
        this.coreLayer,
        this.centroidLayer,
        this.activeLayer
      ].forEach((layer) => {
        if (layer && typeof layer.clearLayers === 'function') layer.clearLayers();
      });
      this.entries = [];
    }

    /** Vista del dominio completo declarado en metadata.domain. */
    fitToDomain() {
      if (!this.map) return;
      const { lat_north, lat_south, lon_west, lon_east } = this.domain;
      this.map.fitBounds(
        [[lat_south, lon_west], [lat_north, lon_east]],
        { padding: [10, 10] }
      );
    }

    /** Ajusta la vista a la trayectoria realmente dibujada. */
    fitToData() {
      if (!this.map) return;
      if (!Array.isArray(this.entries) || this.entries.length === 0) {
        this.fitToDomain();
        return;
      }
      const bounds = this.L.latLngBounds([]);
      this.entries.forEach((entry) => {
        if (hasCoords(entry.lat, entry.lon)) {
          bounds.extend([Number(entry.lat), Number(entry.lon)]);
        }
      });
      if (typeof bounds.isValid === 'function' && !bounds.isValid()) {
        this.fitToDomain();
        return;
      }
      this.map.fitBounds(bounds.pad(0.15), { maxZoom: 7 });
    }

    /** Resalta la fecha activa del timeline sin reconstruir el resto de capas. */
    setActiveDate(dateStr) {
      if (this.disabled || !this.activeLayer) return;
      this.activeDate = dateStr || null;
      this.activeLayer.clearLayers();
      if (!dateStr || !Array.isArray(this.entries) || !this.entries.length) return;

      const target = new Date(`${dateStr}T00:00:00Z`).getTime();
      if (!Number.isFinite(target)) return;

      let best = null;
      let bestDelta = Infinity;
      this.entries.forEach((entry) => {
        const entryTime = new Date(`${entry.date}T00:00:00Z`).getTime();
        if (!Number.isFinite(entryTime)) return;
        const delta = Math.abs(entryTime - target);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = entry;
        }
      });
      if (!best || !hasCoords(best.lat, best.lon)) return;

      this.L.circleMarker([Number(best.lat), Number(best.lon)], {
        radius: 10,
        fill: false,
        color: '#ffffff',
        weight: 2,
        interactive: false
      }).addTo(this.activeLayer);
    }

    // ------------------------------------------------------------------
    // Capas de referencia
    // ------------------------------------------------------------------
    _drawGraticule() {
      if (!this.graticuleLayer) return;
      const { lat_north, lat_south, lon_west, lon_east } = this.domain;

      for (let lon = -130; lon <= -70; lon += 10) {
        this.L.polyline([[lat_south, lon], [lat_north, lon]], {
          color: GRID_COLOR,
          weight: 1,
          dash: '3,5',
          interactive: false
        }).addTo(this.graticuleLayer);
        this.L.marker([lat_south, lon], {
          icon: this.L.divIcon({
            className: 'pair-graticule-label',
            html: `${Math.abs(lon)}°W`,
            iconSize: [36, 12]
          }),
          interactive: false
        }).addTo(this.graticuleLayer);
      }

      for (let lat = -50; lat <= -10; lat += 10) {
        this.L.polyline([[lat, lon_west], [lat, lon_east]], {
          color: GRID_COLOR,
          weight: 1,
          dash: '3,5',
          interactive: false
        }).addTo(this.graticuleLayer);
        this.L.marker([lat, lon_west], {
          icon: this.L.divIcon({
            className: 'pair-graticule-label',
            html: `${Math.abs(lat)}°S`,
            iconSize: [30, 12]
          }),
          interactive: false
        }).addTo(this.graticuleLayer);
      }
    }

    _drawReferences() {
      if (!this.referenceLayer) return;

      // Banda subtropical exclusiva de búsqueda del núcleo (AGENTS.md §3.1).
      this.L.rectangle([[-40, -118], [-21, -74]], {
        color: '#fbbf24',
        weight: 1,
        dash: '5,5',
        fillColor: '#fbbf24',
        fillOpacity: 0.04,
        interactive: false
      }).addTo(this.referenceLayer);

      // Límite costero 73°W del núcleo subtropical.
      this.L.polyline([[-56, -73], [-10, -73]], {
        color: '#f87171',
        weight: 1.2,
        dash: '6,4',
        interactive: false
      }).addTo(this.referenceLayer);

      // Caja de monitoreo de la Norpatagonia.
      this.L.rectangle([[-45, -78], [-41, -72]], {
        color: '#38bdf8',
        weight: 1,
        fillColor: '#38bdf8',
        fillOpacity: 0.05,
        interactive: false
      }).addTo(this.referenceLayer);
    }

    // ------------------------------------------------------------------
    // Tooltips y marcadores
    // ------------------------------------------------------------------
    _coreTooltip(entry) {
      return `Fecha: ${entry.date}<br>Pmax: ${formatPmax(entry.pMax)}` +
        `<br>Dnc: ${formatDnc(entry.dnc)}<br>θ: ${formatAzimuth(entry.azimuth)}` +
        `<br>Régimen: ${regimeLabel(entry.regime)}`;
    }

    _bindDateSelect(marker, entry) {
      if (!marker || typeof marker.on !== 'function' || !entry || !entry.date) return;
      marker.on('click', () => {
        if (typeof this.options.onDateSelected === 'function') {
          this.options.onDateSelected(entry.date);
        }
      });
    }

    _coreMarker(entry, radius) {
      const marker = this.L.circleMarker([entry.lat, entry.lon], {
        radius,
        fillColor: CORE_COLOR,
        color: '#111827',
        weight: 1,
        fillOpacity: 0.95
      });
      marker.bindTooltip(this._coreTooltip(entry), { direction: 'top', opacity: 0.95 });
      this._bindDateSelect(marker, entry);
      return marker;
    }

    _centroidMarker(entry) {
      const marker = this.L.marker([entry.lat, entry.lon], {
        icon: this.L.divIcon({
          className: 'pair-centroid-icon',
          html: '<span></span>',
          iconSize: [12, 12]
        })
      });
      marker.bindTooltip(
        `Fecha: ${entry.date}<br>Centroide: ${formatLatS(entry.lat)}, ${formatLonW(entry.lon)}`,
        { direction: 'top', opacity: 0.95 }
      );
      this._bindDateSelect(marker, entry);
      return marker;
    }

    // ------------------------------------------------------------------
    // Render de trayectoria
    // ------------------------------------------------------------------
    render(series) {
      if (this.disabled) return;
      this.clearLayers();
      this._drawGraticule();
      this._drawReferences();

      const data = series || {};
      const mode = data.mode === 'monthly' ? 'monthly' : 'daily';
      const core = Array.isArray(data.core) ? data.core.filter(
        (entry) => entry && hasCoords(entry.lat, entry.lon)
      ) : [];
      const centroid = Array.isArray(data.centroid) ? data.centroid.filter(
        (entry) => entry && hasCoords(entry.lat, entry.lon)
      ) : [];

      // Climatología Normal OMM 1994–2023 (solo en vista mensual).
      const climCore = Array.isArray(data.climCore) ? data.climCore.filter(
        (entry) => entry && hasCoords(entry.lat, entry.lon)
      ) : [];
      if (mode === 'monthly' && climCore.length >= 2 && this.climatologyLayer) {
        const closed = climCore.concat([climCore[0]]);
        this.L.polyline(closed.map((entry) => [Number(entry.lat), Number(entry.lon)]), {
          color: CLIM_COLOR,
          weight: 1.4,
          dash: '2,5',
          interactive: false
        }).addTo(this.climatologyLayer);
        climCore.forEach((entry) => {
          const marker = this.L.circleMarker([Number(entry.lat), Number(entry.lon)], {
            radius: 3,
            color: CLIM_COLOR,
            fillOpacity: 0,
            weight: 1.4
          });
          marker.bindTooltip('Normal OMM · Mes', { direction: 'top', opacity: 0.9 });
          marker.addTo(this.climatologyLayer);
        });
      }

      if (core.length >= 2 && this.coreLayer) {
        this.L.polyline(core.map((entry) => [Number(entry.lat), Number(entry.lon)]), {
          color: CORE_COLOR,
          weight: 2.5,
          interactive: false
        }).addTo(this.coreLayer);
      }
      if (centroid.length >= 2 && this.centroidLayer) {
        this.L.polyline(centroid.map((entry) => [Number(entry.lat), Number(entry.lon)]), {
          color: CENTROID_COLOR,
          weight: 2,
          dash: '4,4',
          interactive: false
        }).addTo(this.centroidLayer);
      }

      // En modo diario con series largas se dibujan pocos marcadores para
      // conservar la legibilidad y el rendimiento del navegador.
      const manyDaily = mode === 'daily' && core.length > 500;
      const stride = manyDaily ? Math.ceil(core.length / 120) : 1;

      core.forEach((entry, index) => {
        const isLast = index === core.length - 1;
        const drawMarker = !manyDaily || index % stride === 0 || isLast;
        if (drawMarker && this.coreLayer) {
          this._coreMarker(entry, mode === 'monthly' ? 5 : 4).addTo(this.coreLayer);
        }
        if (mode === 'monthly' && this.coreLayer &&
          (index % 3 === 0 || isLast) && entry.label) {
          this.L.marker([Number(entry.lat), Number(entry.lon)], {
            icon: this.L.divIcon({
              className: 'pair-month-label',
              html: entry.label,
              iconSize: [30, 14]
            }),
            interactive: false
          }).addTo(this.coreLayer);
        }
      });

      const centroidStride = manyDaily ? Math.ceil(centroid.length / 120) : 1;
      centroid.forEach((entry, index) => {
        const isLast = index === centroid.length - 1;
        const drawMarker = !manyDaily || index % centroidStride === 0 || isLast;
        if (drawMarker && this.centroidLayer) {
          this._centroidMarker(entry).addTo(this.centroidLayer);
        }
      });

      // Punto más reciente del par dinámico, destacado en blanco.
      const last = core[core.length - 1];
      if (last && this.coreLayer) {
        this.L.circleMarker([Number(last.lat), Number(last.lon)], {
          radius: 8,
          color: '#ffffff',
          fillOpacity: 0,
          weight: 2,
          interactive: false
        }).addTo(this.coreLayer);
      }

      this.entries = core.concat(centroid);
      if (data.fit !== false) this.fitToData();
      // Restaura el resaltado de la fecha activa tras reconstruir las capas.
      this.setActiveDate(this.activeDate);
      this.invalidateSize();
    }

    // ------------------------------------------------------------------
    // Render de anomalía vectorial vs Normal OMM
    // ------------------------------------------------------------------
    renderAnomaly(series) {
      if (this.disabled) return;
      this.clearLayers();
      this._drawGraticule();
      this._drawReferences();

      if (!series) {
        this.invalidateSize();
        return;
      }

      const normalCore = series.normalCore || null;
      const normalCentroid = series.normalCentroid || null;
      const observedCore = series.observedCore || null;
      const observedCentroid = series.observedCentroid || null;
      const monthLabel = series.monthLabel || 'N/D';

      const coreDistance = (normalCore && observedCore &&
        hasCoords(normalCore.lat, normalCore.lon) &&
        hasCoords(observedCore.lat, observedCore.lon))
        ? haversineKm(normalCore.lat, normalCore.lon, observedCore.lat, observedCore.lon)
        : null;

      // Posiciones normales (Normal OMM 1994–2023).
      if (normalCore && hasCoords(normalCore.lat, normalCore.lon) && this.climatologyLayer) {
        this.L.circleMarker([Number(normalCore.lat), Number(normalCore.lon)], {
          radius: 7,
          color: CLIM_COLOR,
          fillOpacity: 0,
          weight: 2
        }).addTo(this.climatologyLayer).bindTooltip(
          `Normal OMM · Núcleo<br>${formatLatS(normalCore.lat)}, ${formatLonW(normalCore.lon)}`,
          { direction: 'top', opacity: 0.9 }
        );
      }
      if (normalCentroid && hasCoords(normalCentroid.lat, normalCentroid.lon) && this.climatologyLayer) {
        this.L.marker([Number(normalCentroid.lat), Number(normalCentroid.lon)], {
          icon: this.L.divIcon({
            className: 'pair-centroid-icon pair-centroid-icon--normal',
            html: '<span></span>',
            iconSize: [12, 12]
          })
        }).addTo(this.climatologyLayer).bindTooltip(
          `Normal OMM · Centroide<br>${formatLatS(normalCentroid.lat)}, ${formatLonW(normalCentroid.lon)}`,
          { direction: 'top', opacity: 0.9 }
        );
      }

      // Segmento normal → observado con flecha de dirección.
      this._drawAnomalyVector(
        this.coreLayer,
        normalCore,
        observedCore,
        CORE_COLOR
      );
      this._drawAnomalyVector(
        this.centroidLayer,
        normalCentroid,
        observedCentroid,
        CENTROID_COLOR
      );

      // Núcleo observado con su lectura operativa completa.
      if (observedCore && hasCoords(observedCore.lat, observedCore.lon) && this.coreLayer) {
        const marker = this.L.circleMarker([Number(observedCore.lat), Number(observedCore.lon)], {
          radius: 6,
          fillColor: CORE_COLOR,
          color: '#111827',
          weight: 1,
          fillOpacity: 0.95
        });
        marker.bindTooltip(
          `Mes: ${monthLabel}<br>Desplazamiento: ${formatDnc(coreDistance)}` +
          `<br>Dirección: ${formatAzimuth(observedCore.azimuth)}` +
          `<br>Régimen: ${regimeLabel(observedCore.regime)}`,
          { direction: 'top', opacity: 0.95 }
        );
        this._bindDateSelect(marker, observedCore);
        marker.addTo(this.coreLayer);
      }

      if (observedCentroid && hasCoords(observedCentroid.lat, observedCentroid.lon) && this.centroidLayer) {
        const marker = this._centroidMarker({
          date: (observedCore && observedCore.date) || monthLabel,
          lat: Number(observedCentroid.lat),
          lon: Number(observedCentroid.lon)
        });
        marker.addTo(this.centroidLayer);
      }

      this.entries = [];
      if (observedCore) this.entries.push(observedCore);
      if (observedCentroid) this.entries.push(observedCentroid);

      this.invalidateSize();
    }

    /** Dibuja la línea normal → observado con la flecha de rumbo al 75 %. */
    _drawAnomalyVector(layer, normal, observed, color) {
      if (!layer) return;
      if (!normal || !observed ||
        !hasCoords(normal.lat, normal.lon) ||
        !hasCoords(observed.lat, observed.lon)) {
        return;
      }
      const lat1 = Number(normal.lat);
      const lon1 = Number(normal.lon);
      const lat2 = Number(observed.lat);
      const lon2 = Number(observed.lon);

      this.L.polyline([[lat1, lon1], [lat2, lon2]], {
        color,
        weight: 2,
        dash: '5,4',
        interactive: false
      }).addTo(layer);

      const deltaLon = (lon2 - lon1) *
        Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
      const deltaLat = lat2 - lat1;
      const bearing = (Math.atan2(deltaLon, deltaLat) * 180 / Math.PI + 360) % 360;

      const t = 0.75;
      const lat = lat1 + (lat2 - lat1) * t;
      const lon = lon1 + (lon2 - lon1) * t;

      this.L.marker([lat, lon], {
        icon: this.L.divIcon({
          className: 'pair-arrow-icon',
          html: `<div class="pair-arrow" style="transform: rotate(${bearing}deg)"></div>`,
          iconSize: [12, 12]
        }),
        interactive: false
      }).addTo(layer);
    }
  }

  global.PairTrajectoryMap = PairTrajectoryMap;
})(typeof window !== 'undefined' ? window : globalThis);
