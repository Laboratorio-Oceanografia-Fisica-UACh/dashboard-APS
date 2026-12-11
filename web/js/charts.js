/**
 * charts.js
 * Visualización científica multimodelo del APS (V6.0).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * Bloque A: Diagnóstico cinemático y morfológico del par dinámico.
 * Bloque B: Series temporales sinópticas (sin ejes gemelos aplastados).
 *
 * Todas las series se dibujan desde datos reales del payload y de
 * aps_analysis.json. Si una fuente falta, el gráfico declara "N/D" o
 * "Análisis histórico no disponible"; nunca se generan valores sintéticos.
 */
(function (global) {
  'use strict';

  const MONTH_LABELS = [
    'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
    'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
  ];

  const PLOT_CONFIG = { responsive: true, displayModeBar: false };
  const PRIMARY_MODEL_ID = 'era5_reanalysis';
  const CHART_IDS = [
    'decouplingChart', 'azimuthChart',
    'pressureChart', 'positionChart', 'morphologyChart', 'patagoniaChart'
  ];

  const BASE_LAYOUT = {
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'rgba(11, 17, 32, 0.65)',
    font: { family: 'Outfit, sans-serif', color: '#cbd5e1' },
    hovermode: 'closest'
  };

  const AXIS_STYLE = {
    color: '#94a3b8',
    gridcolor: 'rgba(255, 255, 255, 0.06)',
    zeroline: false
  };

  function hexToRgba(hex, alpha) {
    const value = String(hex || '#38bdf8').replace('#', '');
    const normalized = value.length === 3
      ? value.split('').map((char) => char + char).join('')
      : value;
    const numeric = parseInt(normalized, 16);
    if (!Number.isFinite(numeric)) return `rgba(56, 189, 248, ${alpha})`;
    const red = (numeric >> 16) & 255;
    const green = (numeric >> 8) & 255;
    const blue = numeric & 255;
    return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
  }

  function isValidNumber(value) {
    return value !== null && value !== undefined && Number.isFinite(Number(value));
  }

  function movingAverage(values, windowSize) {
    const size = Math.max(1, Number(windowSize) || 1);
    const half = Math.floor(size / 2);
    return values.map((value, index) => {
      if (!isValidNumber(value)) return null;
      let sum = 0;
      let count = 0;
      for (let offset = -half; offset <= half; offset += 1) {
        const candidate = values[index + offset];
        if (isValidNumber(candidate)) {
          sum += Number(candidate);
          count += 1;
        }
      }
      return count > 0 ? sum / count : null;
    });
  }

  class DashboardCharts {
    constructor(modelSelector, onDateSelected = null) {
      this.modelSelector = modelSelector;
      this.onDateSelected = onDateSelected;
      this.models = {};
      this.analysisStore = null;
      this.currentRange = '365';
      this.customStartDate = null;
      this.customEndDate = null;
      this.selectedYear = new Date().getFullYear();
      this.pairGranularity = 'monthly';
      this.pairView = 'trajectory';

      // Bloque A: mapa Leaflet como fondo real de la trayectoria del par
      // dinámico. Si Leaflet o el contenedor no existen, pairMap queda null
      // y el bloque muestra un aviso explícito (sin geometrías sintéticas).
      this.pairMap = (typeof PairTrajectoryMap !== 'undefined' && document.getElementById('pairMap'))
        ? new PairTrajectoryMap('pairMap', {
            onDateSelected: (date) => {
              if (this.onDateSelected) this.onDateSelected(date);
            }
          })
        : null;

      // Dominio operativo vigente (AGENTS.md §3.1). Se sobrescribe con
      // metadata.domain del payload para no duplicar la fuente de verdad.
      this.domain = {
        lat_north: -10.0,
        lat_south: -56.0,
        lon_west: -130.0,
        lon_east: -70.0
      };

      this.initControls();
    }

    setDomain(domain) {
      if (!domain) return;
      const keys = ['lat_north', 'lat_south', 'lon_west', 'lon_east'];
      const values = keys.map((key) => Number(domain[key]));
      if (!values.every(Number.isFinite)) return;
      this.domain = { ...domain };
      if (this.pairMap) this.pairMap.setDomain(this.domain);
      this.updatePairCharts();
    }

    /** Resalta en el mapa del Bloque A la fecha activa del timeline. */
    setActiveDate(dateStr) {
      if (this.pairMap) this.pairMap.setActiveDate(dateStr);
    }

    setAnalysisStore(store) {
      this.analysisStore = store || null;
      this.updateCharts();
    }

    setSelectedYear(year) {
      const numeric = Number(year);
      if (Number.isFinite(numeric)) this.selectedYear = numeric;
    }

    initControls() {
      // 1. Chips de intervalo temporal rápido
      document.querySelectorAll('.chart-controls .btn-chip[data-range]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.currentRange = btn.dataset.range;
          this.customStartDate = null;
          this.customEndDate = null;

          const presetSelect = document.getElementById('climatePresetsSelect');
          if (presetSelect) presetSelect.value = '';
          const fromInput = document.getElementById('chartDateFrom');
          const toInput = document.getElementById('chartDateTo');
          if (fromInput) fromInput.value = '';
          if (toInput) toInput.value = '';

          document.querySelectorAll('.chart-controls .btn-chip[data-range]').forEach((other) => {
            other.classList.toggle('active', other.dataset.range === btn.dataset.range);
          });

          this.updateCharts();
        });
      });

      // 2. Presets climáticos científicos
      const presetSelect = document.getElementById('climatePresetsSelect');
      if (presetSelect) {
        presetSelect.addEventListener('change', () => {
          const value = presetSelect.value;
          if (!value) return;

          const option = presetSelect.options[presetSelect.selectedIndex];
          const isPending = option && option.dataset && option.dataset.status === 'pending';
          if (isPending) {
            this.showScientificToast(
              `El evento <strong>${option.textContent.trim()}</strong> está en proceso de ingesta histórica.<br><small style="color:#94a3b8;">La base activa cubre desde 1993.</small>`
            );
          }

          document.querySelectorAll('.chart-controls .btn-chip[data-range]').forEach((chip) => {
            chip.classList.remove('active');
          });

          if (value === 'forecast') {
            const gfsModel = this._getForecastModel();
            if (gfsModel && Array.isArray(gfsModel.dates) && gfsModel.dates.length > 0) {
              this.modelSelector.selectedIds.add('noaa_gfs_forecast');
              this.modelSelector.updateChecklistUI();
              this.modelSelector.updateCountBadge();
              this.customStartDate = gfsModel.dates[0];
              this.customEndDate = gfsModel.dates[gfsModel.dates.length - 1];
              this.currentRange = 'custom';
              const fromInput = document.getElementById('chartDateFrom');
              const toInput = document.getElementById('chartDateTo');
              if (fromInput) fromInput.value = this.customStartDate;
              if (toInput) toInput.value = this.customEndDate;
            } else {
              this.currentRange = '14';
              this.customStartDate = null;
              this.customEndDate = null;
            }
          } else {
            const [start, end] = value.split(':');
            this.customStartDate = start;
            this.customEndDate = end;
            this.currentRange = 'custom';
            const fromInput = document.getElementById('chartDateFrom');
            const toInput = document.getElementById('chartDateTo');
            if (fromInput) fromInput.value = start;
            if (toInput) toInput.value = end;
          }

          this.updateCharts();
          if (this.onDateSelected && this.customStartDate) {
            this.onDateSelected(this.customStartDate);
          }
        });
      }

      // 3. Filtro por rango personalizado
      const applyRangeBtn = document.getElementById('applyCustomDateRangeBtn');
      if (applyRangeBtn) {
        applyRangeBtn.addEventListener('click', () => {
          const fromInput = document.getElementById('chartDateFrom');
          const toInput = document.getElementById('chartDateTo');
          if (fromInput && toInput && fromInput.value && toInput.value) {
            this.customStartDate = fromInput.value;
            this.customEndDate = toInput.value;
            this.currentRange = 'custom';
            document.querySelectorAll('.chart-controls .btn-chip[data-range]').forEach((chip) => {
              chip.classList.remove('active');
            });
            this.updateCharts();
            if (this.onDateSelected) this.onDateSelected(this.customStartDate);
          }
        });
      }

      // 4. Controles del par dinámico (granularidad y vista)
      document.querySelectorAll('[data-pair-granularity]').forEach((button) => {
        button.addEventListener('click', () => {
          this.pairGranularity = button.dataset.pairGranularity;
          document.querySelectorAll('[data-pair-granularity]').forEach((other) => {
            other.classList.toggle('active', other === button);
          });
          this.updatePairCharts();
        });
      });
      document.querySelectorAll('[data-pair-view]').forEach((button) => {
        button.addEventListener('click', () => {
          this.pairView = button.dataset.pairView;
          document.querySelectorAll('[data-pair-view]').forEach((other) => {
            other.classList.toggle('active', other === button);
          });
          this.updatePairCharts();
        });
      });

      const anomalySelect = document.getElementById('pairAnomalyMonth');
      if (anomalySelect) {
        anomalySelect.addEventListener('change', () => this.updatePairCharts());
      }

      // 4b. Encuadre del mapa del Bloque A: trayectoria vs dominio completo
      const fitDataBtn = document.getElementById('pairFitDataBtn');
      if (fitDataBtn) {
        fitDataBtn.addEventListener('click', () => {
          if (this.pairMap) this.pairMap.fitToData();
        });
      }
      const fitDomainBtn = document.getElementById('pairFitDomainBtn');
      if (fitDomainBtn) {
        fitDomainBtn.addEventListener('click', () => {
          if (this.pairMap) this.pairMap.fitToDomain();
        });
      }

      // 5. Redimensionamiento adaptativo
      window.addEventListener('resize', () => {
        CHART_IDS.forEach((id) => {
          const element = document.getElementById(id);
          if (element && element.data) global.Plotly.Plots.resize(id);
        });
        if (this.pairMap) this.pairMap.invalidateSize();
      });
    }

    setData(modelsData) {
      this.models = modelsData || {};
      this.updateCharts();
      this.attachClickEvents();
    }

    updateCharts() {
      this.updatePairCharts();
      this.renderPressureChart();
      this.renderPositionChart();
      this.renderMorphologyChart();
      this.renderPatagoniaChart();
    }

    updatePairCharts() {
      this.renderPairMap();
      this.renderDecouplingCompanion();
      this.renderAzimuthCompanion();
    }

    // ------------------------------------------------------------------
    // Utilidades de datos
    // ------------------------------------------------------------------
    _getPrimaryModel() {
      return this.models['ERA5 Reanálisis'] ||
        Object.values(this.models).find((model) => model && model.id === PRIMARY_MODEL_ID) ||
        Object.values(this.models)[0] || null;
    }

    _getForecastModel() {
      return this.models['NOAA GFS Pronóstico'] ||
        Object.values(this.models).find(
          (model) => model && (model.id === 'noaa_gfs_forecast' || model.is_forecast)
        ) || null;
    }

    _analysisModelId() {
      const primary = this._getPrimaryModel();
      if (primary && primary.id && this.analysisStore &&
          this.analysisStore.getModelAnalysis(primary.id)) {
        return primary.id;
      }
      if (this.analysisStore && this.analysisStore.isAvailable()) {
        const ids = this.analysisStore.getModelIds();
        if (ids.includes(PRIMARY_MODEL_ID)) return PRIMARY_MODEL_ID;
        return ids.find((id) => {
          const model = this.analysisStore.getModelAnalysis(id);
          return model && !model.is_forecast;
        }) || null;
      }
      return null;
    }

    filterDataByRange(dates, values) {
      if (!dates || !values) return { dates: [], values: [] };
      if (this.currentRange === 'custom' && this.customStartDate && this.customEndDate) {
        const filteredDates = [];
        const filteredValues = [];
        for (let index = 0; index < dates.length; index += 1) {
          const date = dates[index];
          if (date >= this.customStartDate && date <= this.customEndDate) {
            filteredDates.push(date);
            filteredValues.push(values[index]);
          }
        }
        return { dates: filteredDates, values: filteredValues };
      }
      if (this.currentRange === 'all') {
        return { dates, values };
      }
      const days = parseInt(this.currentRange, 10);
      const sliceIndex = Math.max(0, dates.length - days);
      return {
        dates: dates.slice(sliceIndex),
        values: values.slice(sliceIndex)
      };
    }

    _dailySeries(dates, metric) {
      const modelId = this._analysisModelId();
      if (!modelId || !this.analysisStore) return null;
      return dates.map((date) => {
        const value = this.analysisStore.getDailyMetric(
          modelId, String(date).slice(5), metric
        );
        return value ? value.mean : null;
      });
    }

    _dailyStd(dates, metric) {
      const modelId = this._analysisModelId();
      if (!modelId || !this.analysisStore) return null;
      return dates.map((date) => {
        const value = this.analysisStore.getDailyMetric(
          modelId, String(date).slice(5), metric
        );
        return value && value.std !== null ? value.std : null;
      });
    }

    _climBandTrace(dates, metric, name, axisX, axisY, color) {
      if (!this.analysisStore) return null;
      const means = this._dailySeries(dates, metric);
      const stds = this._dailyStd(dates, metric);
      if (!means || !stds) return null;
      const upper = [];
      const lower = [];
      const bandDates = [];
      dates.forEach((date, index) => {
        const mean = means[index];
        const std = stds[index];
        if (!isValidNumber(mean) || !isValidNumber(std)) return;
        bandDates.push(date);
        upper.push(Number(mean) + Number(std));
        lower.push(Number(mean) - Number(std));
      });
      if (bandDates.length < 2) return null;
      return {
        x: bandDates.concat([...bandDates].reverse()),
        y: upper.concat([...lower].reverse()),
        mode: 'lines',
        name,
        line: { color: 'rgba(0,0,0,0)', width: 0 },
        fill: 'toself',
        fillcolor: hexToRgba(color, 0.16),
        hoverinfo: 'skip',
        showlegend: false,
        xaxis: axisX,
        yaxis: axisY
      };
    }

    _climMeanTrace(dates, metric, name, axisX, axisY, color) {
      const means = this._dailySeries(dates, metric);
      if (!means) return null;
      if (!means.some((value) => isValidNumber(value))) return null;
      return {
        x: dates,
        y: means,
        mode: 'lines',
        name,
        line: { color, width: 1.2, dash: 'dot' },
        hovertemplate: `<b>${name}</b><br>%{x}<br>%{y:.2f}<extra></extra>`,
        xaxis: axisX,
        yaxis: axisY
      };
    }

    // ------------------------------------------------------------------
    // Bloque A: Par dinámico (mapa Leaflet + trayectoria)
    // ------------------------------------------------------------------

    /**
     * Ventana temporal efectiva del Bloque A según los chips de rango y el
     * rango personalizado. Devuelve null si el modelo primario no tiene fechas.
     */
    _resolvePairBounds() {
      const primary = this._getPrimaryModel();
      if (!primary || !Array.isArray(primary.dates) || primary.dates.length === 0) {
        return null;
      }
      const dates = primary.dates;
      if (this.currentRange === 'custom' && this.customStartDate && this.customEndDate) {
        return { start: this.customStartDate, end: this.customEndDate };
      }
      if (this.currentRange === 'all') {
        return { start: dates[0], end: dates[dates.length - 1] };
      }
      const days = parseInt(this.currentRange, 10);
      if (Number.isFinite(days) && days > 0) {
        const startIndex = Math.max(0, dates.length - days);
        return { start: dates[startIndex], end: dates[dates.length - 1] };
      }
      return { start: dates[0], end: dates[dates.length - 1] };
    }

    _spanDays(start, end) {
      const startDate = new Date(`${start}T00:00:00Z`);
      const endDate = new Date(`${end}T00:00:00Z`);
      return Math.floor((endDate - startDate) / 86400000) + 1;
    }

    _syncPairGranularityButtons() {
      document.querySelectorAll('[data-pair-granularity]').forEach((button) => {
        button.classList.toggle(
          'active',
          button.dataset.pairGranularity === this.pairGranularity
        );
      });
    }

    /**
     * Construye la serie del Bloque A respetando el filtro activo.
     *
     * Regla Opción A: todo rango de 90 días o menos (o un rango personalizado
     * de hasta 60 días) obliga la vista diaria con los días reales del payload.
     * La vista mensual usa la serie agregada metric-first de aps_analysis.json.
     */
    getPairWindow() {
      const bounds = this._resolvePairBounds();
      if (!bounds) return null;

      const spanDays = this._spanDays(bounds.start, bounds.end);
      const shortRange =
        this.currentRange === '14' ||
        this.currentRange === '30' ||
        this.currentRange === '90' ||
        (this.currentRange === 'custom' && spanDays <= 60);

      let effective = this.pairGranularity;
      if (shortRange && effective !== 'daily') {
        effective = 'daily';
        this.pairGranularity = 'daily';
        this._syncPairGranularityButtons();
      }

      const model = this._getPrimaryModel();
      const modelId = this._analysisModelId();

      if (effective === 'daily') {
        if (!model || !Array.isArray(model.dates)) return null;
        const indices = [];
        model.dates.forEach((date, index) => {
          if (date >= bounds.start && date <= bounds.end) indices.push(index);
        });
        const core = [];
        const centroid = [];
        indices.forEach((index) => {
          const lat = model.lat_core ? model.lat_core[index] : model.lat && model.lat[index];
          const lon = model.lon_core ? model.lon_core[index] : model.lon && model.lon[index];
          if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return;
          const dnc = model.dist_decoupling_km ? model.dist_decoupling_km[index] : null;
          const azimuth = model.azimuth_deg ? model.azimuth_deg[index] : null;
          core.push({
            date: model.dates[index],
            lat: Number(lat),
            lon: Number(lon),
            pMax: model.p_max_fit ? model.p_max_fit[index] : null,
            dnc,
            azimuth,
            regime: global.ApsRegimes
              ? global.ApsRegimes.classifyRegime(dnc, azimuth).id
              : 'unknown'
          });
          if (Array.isArray(model.lat_centroid) && Array.isArray(model.lon_centroid)) {
            const centLat = model.lat_centroid[index];
            const centLon = model.lon_centroid[index];
            if (Number.isFinite(Number(centLat)) && Number.isFinite(Number(centLon))) {
              centroid.push({
                date: model.dates[index],
                lat: Number(centLat),
                lon: Number(centLon)
              });
            }
          }
        });
        return {
          mode: 'daily',
          start: bounds.start,
          end: bounds.end,
          core,
          centroid,
          climCore: [],
          climCentroid: [],
          label: `Mostrando: ${core.length} días (diario)`,
          fit: true
        };
      }

      if (!modelId || !this.analysisStore) return null;
      const monthly = this.analysisStore.getMonthlySeries(modelId);
      const climatology = this.analysisStore.getMonthlyClimatology(modelId);
      const startYm = bounds.start.slice(0, 7);
      const endYm = bounds.end.slice(0, 7);
      const rows = monthly.filter((row) => row.ym >= startYm && row.ym <= endYm);

      const core = [];
      const centroid = [];
      rows.forEach((row) => {
        if (Number.isFinite(Number(row.lat_core)) && Number.isFinite(Number(row.lon_core))) {
          core.push({
            date: `${row.ym}-01`,
            lat: Number(row.lat_core),
            lon: Number(row.lon_core),
            pMax: row.p_max_fit,
            dnc: row.dist_decoupling_km,
            azimuth: row.azimuth_deg,
            regime: row.dominant_regime ||
              (global.ApsRegimes
                ? global.ApsRegimes.classifyRegime(row.dist_decoupling_km, row.azimuth_deg).id
                : 'unknown'),
            label: MONTH_LABELS[Number(row.month) - 1]
          });
        }
        if (Number.isFinite(Number(row.lat_centroid)) && Number.isFinite(Number(row.lon_centroid))) {
          centroid.push({
            date: `${row.ym}-01`,
            lat: Number(row.lat_centroid),
            lon: Number(row.lon_centroid)
          });
        }
      });

      const climCore = [];
      const climCentroid = [];
      if (climatology) {
        climatology.months.forEach((month) => {
          const index = month - 1;
          const lat = climatology.lat_core && climatology.lat_core.mean[index];
          const lon = climatology.lon_core && climatology.lon_core.mean[index];
          if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) {
            climCore.push({ month, lat: Number(lat), lon: Number(lon) });
          }
          const centLat = climatology.lat_centroid && climatology.lat_centroid.mean[index];
          const centLon = climatology.lon_centroid && climatology.lon_centroid.mean[index];
          if (Number.isFinite(Number(centLat)) && Number.isFinite(Number(centLon))) {
            climCentroid.push({ month, lat: Number(centLat), lon: Number(centLon) });
          }
        });
      }

      return {
        mode: 'monthly',
        start: bounds.start,
        end: bounds.end,
        core,
        centroid,
        climCore,
        climCentroid,
        label: `Mostrando: ${core.length} meses`,
        fit: true
      };
    }

    /** Renderiza el mapa del Bloque A (trayectoria o anomalía vectorial). */
    renderPairMap() {
      if (!this.pairMap) {
        const container = document.getElementById('pairMap');
        if (container) {
          container.innerHTML = '<p class="pair-map-fallback">Mapa no disponible.</p>';
        }
        return;
      }
      const pairWindow = this.getPairWindow();
      if (!pairWindow) {
        this.pairMap.render({
          mode: 'daily',
          core: [],
          centroid: [],
          climCore: [],
          climCentroid: [],
          label: 'Sin datos para la ventana seleccionada',
          fit: false
        });
        return;
      }
      const badge = document.getElementById('pairWindowBadge');
      if (badge) badge.textContent = pairWindow.label;

      if (this.pairView === 'anomaly') {
        const series = this.analysisStore
          ? this.analysisStore.getMonthlySeries(this._analysisModelId())
          : [];
        if (!series.length) {
          this.pairMap.renderAnomaly(null);
          return;
        }
        const climatology = this.analysisStore.getMonthlyClimatology(this._analysisModelId());
        if (!climatology) {
          this.pairMap.renderAnomaly(null);
          return;
        }
        const select = document.getElementById('pairAnomalyMonth');
        const recent = series.slice(-24);
        if (select) {
          const current = select.value;
          select.innerHTML = recent.map(
            (row) => `<option value="${row.ym}">${row.ym}</option>`
          ).join('');
          const stillValid = recent.some((row) => row.ym === current);
          select.value = stillValid ? current : recent[recent.length - 1].ym;
        }
        const selected = select && select.value ? select.value : recent[recent.length - 1].ym;
        const row = series.find((item) => item.ym === selected) || recent[recent.length - 1];
        if (!row) {
          this.pairMap.renderAnomaly(null);
          return;
        }
        const index = Number(row.month) - 1;
        const normalLat = climatology.lat_core && climatology.lat_core.mean[index];
        const normalLon = climatology.lon_core && climatology.lon_core.mean[index];
        const normalCentLat = climatology.lat_centroid && climatology.lat_centroid.mean[index];
        const normalCentLon = climatology.lon_centroid && climatology.lon_centroid.mean[index];
        if (badge) badge.textContent = `Normal OMM vs observado · ${row.ym}`;
        this.pairMap.renderAnomaly({
          monthLabel: row.ym,
          normalCore: { lat: normalLat, lon: normalLon },
          normalCentroid: { lat: normalCentLat, lon: normalCentLon },
          observedCore: {
            lat: row.lat_core,
            lon: row.lon_core,
            date: `${row.ym}-01`,
            pMax: row.p_max_fit,
            dnc: row.dist_decoupling_km,
            azimuth: row.azimuth_deg,
            regime: row.dominant_regime
          },
          observedCentroid: {
            lat: row.lat_centroid,
            lon: row.lon_centroid
          }
        });
        return;
      }

      this.pairMap.render(pairWindow);
    }

    renderDecouplingCompanion() {
      const element = document.getElementById('decouplingChart');
      if (!element) return;
      const primary = this._getPrimaryModel();
      if (!primary || !Array.isArray(primary.dist_decoupling_km)) {
        this._renderEmptyPlot('decouplingChart', 'D_nc no disponible para esta fecha/modelo.');
        return;
      }
      const distance = this.filterDataByRange(primary.dates, primary.dist_decoupling_km);
      const azimuth = this.filterDataByRange(primary.dates, primary.azimuth_deg || []);
      const colors = distance.values.map((value, index) => {
        const regime = global.ApsRegimes
          ? global.ApsRegimes.classifyRegime(value, azimuth.values[index])
          : { color: '#f43f5e' };
        return regime.color;
      });
      const useWebgl = distance.dates.length > 1000;
      const traceType = useWebgl ? 'scattergl' : 'scatter';

      const traces = [
        {
          type: traceType,
          x: distance.dates, y: distance.values,
          mode: 'lines',
          name: 'D_nc',
          line: { color: 'rgba(244, 63, 94, 0.55)', width: 1.2 },
          hovertemplate: '<b>%{x}</b><br>D_nc: %{y:.1f} km<extra></extra>'
        },
        {
          type: traceType,
          x: distance.dates, y: distance.values,
          mode: 'markers',
          name: 'Régimen',
          marker: { size: useWebgl ? 4 : 6, color: colors },
          hovertemplate: '<b>%{x}</b><br>D_nc: %{y:.1f} km<extra></extra>',
          showlegend: false
        }
      ];

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 60, r: 25, t: 20, b: 45 },
        xaxis: { ...AXIS_STYLE },
        yaxis: { ...AXIS_STYLE, title: 'D_nc (km)' },
        shapes: [
          {
            type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y',
            y0: 300, y1: 300,
            line: { color: 'rgba(251, 191, 36, 0.8)', width: 1.2, dash: 'dash' }
          }
        ],
        showlegend: false
      };
      global.Plotly.react('decouplingChart', traces, layout, PLOT_CONFIG);
    }

    renderAzimuthCompanion() {
      const element = document.getElementById('azimuthChart');
      if (!element) return;
      const primary = this._getPrimaryModel();
      if (!primary || !Array.isArray(primary.azimuth_deg)) {
        this._renderEmptyPlot('azimuthChart', 'Acimut θ no disponible para esta fecha/modelo.');
        return;
      }
      return new Promise((resolve) => {
        const azimuth = this.filterDataByRange(primary.dates, primary.azimuth_deg);
        const useWebgl = azimuth.dates.length > 1000;
        const traceType = useWebgl ? 'scattergl' : 'scatter';
        const traces = [{
          type: traceType,
          x: azimuth.dates, y: azimuth.values,
          mode: 'lines',
          name: 'θ',
          line: { color: '#a78bfa', width: 1.3 },
          hovertemplate: '<b>%{x}</b><br>θ: %{y:.1f}°<extra></extra>'
        }];
        const layout = {
          ...BASE_LAYOUT,
          margin: { l: 60, r: 25, t: 20, b: 45 },
          xaxis: { ...AXIS_STYLE },
          yaxis: {
            ...AXIS_STYLE, title: 'θ (°)', range: [0, 360],
            tickvals: [0, 90, 180, 270, 360],
            ticktext: ['0° (N)', '90° (E)', '180° (S)', '270° (W)', '360°']
          },
          shapes: [
            {
              type: 'rect', xref: 'paper', x0: 0, x1: 1, yref: 'y',
              y0: 30, y1: 120, fillcolor: 'rgba(251, 191, 36, 0.12)', line: { width: 0 }
            },
            {
              type: 'rect', xref: 'paper', x0: 0, x1: 1, yref: 'y',
              y0: 120, y1: 210, fillcolor: 'rgba(248, 113, 113, 0.12)', line: { width: 0 }
            }
          ],
          showlegend: false
        };
        global.Plotly.react('azimuthChart', traces, layout, PLOT_CONFIG);
        resolve();
      });
    }

    // ------------------------------------------------------------------
    // Bloque B: Series temporales
    // ------------------------------------------------------------------
    _selectedModels() {
      const selectedIds = typeof this.modelSelector.getSelectedModelIds === 'function'
        ? this.modelSelector.getSelectedModelIds()
        : [];
      return Object.values(this.models).filter(
        (model) => model && selectedIds.includes(model.id)
      );
    }

    renderPressureChart() {
      const element = document.getElementById('pressureChart');
      if (!element) return;
      const models = this._selectedModels();
      if (!models.length) {
        this._renderEmptyPlot('pressureChart', 'Selecciona al menos un modelo.');
        return;
      }

      const traces = [];
      const primary = this._getPrimaryModel();
      const referenceDates = primary ? this.filterDataByRange(primary.dates, primary.dates).dates : [];

      const band = this._climBandTrace(
        referenceDates, 'p_max_fit', 'Normal OMM ±1σ', 'x', 'y', '#f59e0b'
      );
      if (band) {
        band.name = 'Normal OMM ±1σ';
        traces.push(band);
      }
      const meanTrace = this._climMeanTrace(
        referenceDates, 'p_max_fit', 'Normal OMM (media)', 'x', 'y', '#94a3b8'
      );
      if (meanTrace) traces.push(meanTrace);

      models.forEach((model) => {
        const color = this.modelSelector.getModelColor(model.id);
        const pressures = model.p_max_fit || model.pressure_psa || [];
        const data = this.filterDataByRange(model.dates, pressures);
        const useWebgl = data.dates.length > 1000;
        traces.push({
          type: useWebgl ? 'scattergl' : 'scatter',
          x: data.dates, y: data.values,
          mode: 'lines',
          name: model.name,
          line: { color, width: 1.8 },
          hovertemplate: `<b>${model.name}</b><br>%{x}<br>P<sub>max</sub>: %{y:.2f} hPa<extra></extra>`
        });
        if (primary && model.id === primary.id) {
          const smooth = movingAverage(data.values, 15);
          traces.push({
            type: useWebgl ? 'scattergl' : 'scatter',
            x: data.dates, y: smooth,
            mode: 'lines',
            name: 'Media móvil 15 días',
            line: { color: '#ffffff', width: 2.0, dash: 'dot' },
            hoverinfo: 'skip'
          });
        }
      });

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 60, r: 25, t: 25, b: 45 },
        xaxis: { ...AXIS_STYLE },
        yaxis: { ...AXIS_STYLE, title: 'P<sub>max</sub> (hPa)' },
        legend: { orientation: 'h', x: 0, y: 1.12, font: { size: 10 } }
      };
      global.Plotly.react('pressureChart', traces, layout, PLOT_CONFIG);
    }

    renderPositionChart() {
      const element = document.getElementById('positionChart');
      if (!element) return;
      const models = this._selectedModels();
      if (!models.length) {
        this._renderEmptyPlot('positionChart', 'Selecciona al menos un modelo.');
        return;
      }

      const traces = [];
      const primary = this._getPrimaryModel();
      const referenceDates = primary ? this.filterDataByRange(primary.dates, primary.dates).dates : [];

      const latitudeBand = this._climBandTrace(
        referenceDates, 'lat_core', 'Normal OMM φ ±1σ', 'x', 'y', '#38bdf8'
      );
      if (latitudeBand) traces.push(latitudeBand);
      const latitudeMean = this._climMeanTrace(
        referenceDates, 'lat_core', 'Normal OMM φ (media)', 'x', 'y', '#94a3b8'
      );
      if (latitudeMean) traces.push(latitudeMean);
      const longitudeBand = this._climBandTrace(
        referenceDates, 'lon_core', 'Normal OMM λ ±1σ', 'x2', 'y2', '#a78bfa'
      );
      if (longitudeBand) traces.push(longitudeBand);
      const longitudeMean = this._climMeanTrace(
        referenceDates, 'lon_core', 'Normal OMM λ (media)', 'x2', 'y2', '#94a3b8'
      );
      if (longitudeMean) traces.push(longitudeMean);

      models.forEach((model) => {
        const color = this.modelSelector.getModelColor(model.id);
        const latCore = this.filterDataByRange(model.dates, model.lat_core || model.lat || []);
        const lonCore = this.filterDataByRange(model.dates, model.lon_core || model.lon || []);
        traces.push({
          x: latCore.dates, y: latCore.values, mode: 'lines',
          name: `${model.name} · φ Núcleo`,
          line: { color, width: 1.8 },
          hovertemplate: '<b>%{x}</b><br>φ Núcleo: %{y:.2f}°S<extra></extra>',
          xaxis: 'x', yaxis: 'y'
        });
        if (Array.isArray(model.lat_centroid)) {
          const latCent = this.filterDataByRange(model.dates, model.lat_centroid);
          traces.push({
            x: latCent.dates, y: latCent.values, mode: 'lines',
            name: `${model.name} · φ Centroide`,
            line: { color, width: 1.2, dash: 'dot' },
            hovertemplate: '<b>%{x}</b><br>φ Centroide: %{y:.2f}°S<extra></extra>',
            xaxis: 'x', yaxis: 'y'
          });
        }
        traces.push({
          x: lonCore.dates, y: lonCore.values, mode: 'lines',
          name: `${model.name} · λ Núcleo`,
          line: { color, width: 1.6, dash: 'dash' },
          hovertemplate: '<b>%{x}</b><br>λ Núcleo: %{y:.2f}°W<extra></extra>',
          xaxis: 'x2', yaxis: 'y2'
        });
        if (Array.isArray(model.lon_centroid)) {
          const lonCent = this.filterDataByRange(model.dates, model.lon_centroid);
          traces.push({
            x: lonCent.dates, y: lonCent.values, mode: 'lines',
            name: `${model.name} · λ Centroide`,
            line: { color, width: 1.0, dash: 'dot' },
            hovertemplate: '<b>%{x}</b><br>λ Centroide: %{y:.2f}°W<extra></extra>',
            xaxis: 'x2', yaxis: 'y2'
          });
        }
      });

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 60, r: 25, t: 25, b: 45 },
        xaxis: { ...AXIS_STYLE, domain: [0, 1], anchor: 'y', showticklabels: false },
        xaxis2: { ...AXIS_STYLE, domain: [0, 1], anchor: 'y2', matches: 'x' },
        yaxis: {
          ...AXIS_STYLE, domain: [0.56, 1], title: 'Latitud (°S)',
          range: [-50, -10],
          tickvals: [-10, -20, -30, -40, -50],
          ticktext: ['10°S', '20°S', '30°S', '40°S', '50°S']
        },
        yaxis2: {
          ...AXIS_STYLE, domain: [0, 0.44], title: 'Longitud (°W)',
          range: [-130, -70],
          tickvals: [-130, -120, -110, -100, -90, -80, -70],
          ticktext: ['130°W', '120°W', '110°W', '100°W', '90°W', '80°W', '70°W']
        },
        legend: { orientation: 'h', x: 0, y: 1.13, font: { size: 9 } }
      };
      global.Plotly.react('positionChart', traces, layout, PLOT_CONFIG);
    }

    renderMorphologyChart() {
      const element = document.getElementById('morphologyChart');
      if (!element) return;
      const primary = this._getPrimaryModel();
      if (!primary) {
        this._renderEmptyPlot('morphologyChart', 'Selecciona un modelo.');
        return;
      }
      const dates = this.filterDataByRange(primary.dates, primary.dates).dates;
      const definitions = [
        { metric: 'area_1020', axisY: 'y', color: '#38bdf8', label: 'A₁₀₂₀ (10⁶ km²)' },
        { metric: 'vol_integral', axisY: 'y2', color: '#a855f7', label: 'I_vol (hPa·10⁶ km²)' },
        { metric: 'h_eff', axisY: 'y3', color: '#34d399', label: 'H̄ (hPa)' }
      ];
      const traces = [];

      definitions.forEach((definition, index) => {
        const axisX = index === 0 ? 'x' : `x${index + 1}`;
        const band = this._climBandTrace(
          dates, definition.metric, 'Normal OMM ±1σ', axisX, definition.axisY, definition.color
        );
        if (band) traces.push(band);
        const mean = this._climMeanTrace(
          dates, definition.metric, 'Normal OMM (media)', axisX, definition.axisY, '#94a3b8'
        );
        if (mean) traces.push(mean);
        const values = this.filterDataByRange(primary.dates, primary[definition.metric] || []);
        traces.push({
          x: values.dates, y: values.values, mode: 'lines',
          name: definition.label,
          line: { color: definition.color, width: 1.9 },
          hovertemplate: `<b>%{x}</b><br>${definition.label}: %{y:.2f}<extra></extra>`,
          xaxis: axisX, yaxis: definition.axisY
        });
      });

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 62, r: 25, t: 25, b: 45 },
        xaxis: { ...AXIS_STYLE, domain: [0, 1], anchor: 'y', showticklabels: false },
        xaxis2: { ...AXIS_STYLE, domain: [0, 1], anchor: 'y2', matches: 'x', showticklabels: false },
        xaxis3: { ...AXIS_STYLE, domain: [0, 1], anchor: 'y3', matches: 'x' },
        yaxis: { ...AXIS_STYLE, domain: [0.70, 1], title: 'A₁₀₂₀ (10⁶ km²)' },
        yaxis2: { ...AXIS_STYLE, domain: [0.36, 0.66], title: 'I_vol (hPa·10⁶ km²)' },
        yaxis3: { ...AXIS_STYLE, domain: [0.03, 0.32], title: 'H̄ (hPa)' },
        legend: { orientation: 'h', x: 0, y: 1.10, font: { size: 9 } },
        showlegend: false
      };
      global.Plotly.react('morphologyChart', traces, layout, PLOT_CONFIG);
    }

    renderPatagoniaChart() {
      const element = document.getElementById('patagoniaChart');
      if (!element) return;
      const primary = this._getPrimaryModel();
      if (!primary || !Array.isArray(primary.p_patagonia)) {
        this._renderEmptyPlot('patagoniaChart', 'p_patagonia no disponible para esta fecha/modelo.');
        return;
      }
      const data = this.filterDataByRange(primary.dates, primary.p_patagonia);
      const means = this._dailySeries(data.dates, 'p_patagonia');
      const positive = [];
      const negative = [];
      data.values.forEach((value, index) => {
        const mean = means ? means[index] : null;
        if (!isValidNumber(value) || !isValidNumber(mean)) {
          positive.push(null);
          negative.push(null);
          return;
        }
        const anomaly = Number(value) - Number(mean);
        positive.push(anomaly > 0 ? anomaly : null);
        negative.push(anomaly < 0 ? anomaly : null);
      });

      const traces = [];
      const band = this._climBandTrace(
        data.dates, 'p_patagonia', 'Normal OMM ±1σ', 'x', 'y', '#38bdf8'
      );
      if (band) traces.push(band);
      const meanTrace = this._climMeanTrace(
        data.dates, 'p_patagonia', 'Normal OMM (media)', 'x', 'y', '#94a3b8'
      );
      if (meanTrace) traces.push(meanTrace);
      traces.push({
        x: data.dates, y: data.values, mode: 'lines',
        name: 'p_patagonia',
        line: { color: '#fbbf24', width: 2.0 },
        hovertemplate: '<b>%{x}</b><br>p_patagonia: %{y:.2f} hPa<extra></extra>'
      });
      traces.push({
        x: data.dates, y: positive, mode: 'lines',
        name: 'Anomalía positiva',
        line: { color: 'rgba(52, 211, 153, 0.0)', width: 0 },
        fill: 'tozeroy', fillcolor: 'rgba(52, 211, 153, 0.35)',
        hoverinfo: 'skip', yaxis: 'y2'
      });
      traces.push({
        x: data.dates, y: negative, mode: 'lines',
        name: 'Anomalía negativa',
        line: { color: 'rgba(56, 189, 248, 0.0)', width: 0 },
        fill: 'tozeroy', fillcolor: 'rgba(56, 189, 248, 0.35)',
        hoverinfo: 'skip', yaxis: 'y2'
      });

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 60, r: 60, t: 25, b: 45 },
        xaxis: { ...AXIS_STYLE },
        yaxis: { ...AXIS_STYLE, title: 'p_patagonia (hPa)' },
        yaxis2: {
          ...AXIS_STYLE, title: 'Anomalía (hPa)', overlaying: 'y', side: 'right',
          showgrid: false, zeroline: true, zerolinecolor: 'rgba(255,255,255,0.15)'
        },
        legend: { orientation: 'h', x: 0, y: 1.12, font: { size: 10 } }
      };
      global.Plotly.react('patagoniaChart', traces, layout, PLOT_CONFIG);
    }

    // ------------------------------------------------------------------
    // Utilidades de interacción
    // ------------------------------------------------------------------
    _renderEmptyPlot(elementId, message) {
      const element = document.getElementById(elementId);
      if (!element) return;
      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 40, r: 20, t: 20, b: 40 },
        xaxis: { visible: false },
        yaxis: { visible: false },
        annotations: [{
          text: message, showarrow: false,
          xref: 'paper', yref: 'paper', x: 0.5, y: 0.5,
          font: { size: 12, color: '#94a3b8' }
        }]
      };
      global.Plotly.react(elementId, [], layout, PLOT_CONFIG);
    }

    attachClickEvents() {
      CHART_IDS.forEach((chartId) => {
        const element = document.getElementById(chartId);
        if (!element) return;
        if (element._apsClickBound) return;
        element._apsClickBound = true;
        element.on('plotly_click', (data) => {
          if (!data || !data.points || !data.points.length) return;
          const point = data.points[0];
          const clickedDate = point.x;
          if (clickedDate && typeof clickedDate === 'string' &&
              clickedDate.includes('-') && this.onDateSelected) {
            this.onDateSelected(clickedDate.slice(0, 10));
          }
        });
      });
    }

    showScientificToast(message) {
      let toast = document.getElementById('scientificToast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'scientificToast';
        toast.style.cssText = `
          position: fixed; bottom: 24px; right: 24px;
          background: rgba(15, 23, 42, 0.95);
          border: 1px solid rgba(2, 132, 199, 0.4);
          color: #f1f5f9; padding: 12px 18px; border-radius: 8px;
          box-shadow: 0 10px 25px rgba(0,0,0,0.5);
          font-family: Outfit, sans-serif; font-size: 13px;
          z-index: 9999; transition: opacity 0.3s ease;
        `;
        document.body.appendChild(toast);
      }
      toast.innerHTML = message;
      toast.style.opacity = '1';
      clearTimeout(this._toastTimeout);
      this._toastTimeout = setTimeout(() => {
        if (toast) toast.style.opacity = '0';
      }, 4500);
    }
  }

  global.DashboardCharts = DashboardCharts;
})(typeof window !== 'undefined' ? window : globalThis);
