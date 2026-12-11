/**
 * analysis_charts.js
 * Sección "Análisis Histórico y Climatológico 1994–2026" (metric-first).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * Cinco pestañas con renderizado bajo demanda:
 *   1. Ciclo estacional OMM 1994–2023 (5 paneles).
 *   2. Variabilidad interanual 1994–2026 (5 paneles + tendencia OLS).
 *   3. Mapa de calor Año × Mes de anomalías.
 *   4. Regímenes sinópticos (barras apiladas 100%).
 *   5. Acoplamiento de índices (correlaciones de Pearson).
 */
(function (global) {
  'use strict';

  const MONTH_LABELS = [
    'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
    'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
  ];
  const PRIMARY_MODEL_ID = 'era5_reanalysis';
  const PLOT_CONFIG = { responsive: true, displayModeBar: false };
  const BASE_LAYOUT = {
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'rgba(11, 17, 32, 0.65)',
    font: { family: 'Outfit, sans-serif', color: '#cbd5e1' }
  };
  const AXIS_STYLE = {
    color: '#94a3b8',
    gridcolor: 'rgba(255, 255, 255, 0.06)',
    zeroline: false
  };
  const VARIABLE_LABELS = {
    p_max_fit: 'P<sub>max</sub>',
    area_1020: 'A<sub>1020</sub>',
    vol_integral: 'I<sub>vol</sub>',
    h_eff: 'H̄',
    dist_decoupling_km: 'D<sub>nc</sub>',
    lat_core: 'φ Núcleo',
    lon_core: 'λ Núcleo',
    p_patagonia: 'p<sub>Patagonia</sub>'
  };

  function hexToRgba(hex, alpha) {
    const value = String(hex || '#38bdf8').replace('#', '');
    const normalized = value.length === 3
      ? value.split('').map((char) => char + char).join('')
      : value;
    const numeric = parseInt(normalized, 16);
    if (!Number.isFinite(numeric)) return `rgba(56, 189, 248, ${alpha})`;
    return `rgba(${(numeric >> 16) & 255}, ${(numeric >> 8) & 255}, ${numeric & 255}, ${alpha})`;
  }

  function isNum(value) {
    return value !== null && value !== undefined && Number.isFinite(Number(value));
  }

  function fmt(value, digits = 2) {
    return isNum(value) ? Number(value).toFixed(digits) : 'N/D';
  }

  class AnalysisCharts {
    constructor(analysisStore, options = {}) {
      this.store = analysisStore;
      this.payload = options.data || null;
      this.onDateSelected = options.onDateSelected || null;
      this.modelId = PRIMARY_MODEL_ID;
      this.selectedYear = new Date().getFullYear();
      this.activeTab = 'seasonal';
      this._rendered = new Set();
      this._observer = null;
      this.initTabs();
      this.initObserver();
    }

    setData(payload) {
      this.payload = payload || null;
      this.refresh();
    }

    setSelectedYear(year) {
      const numeric = Number(year);
      if (Number.isFinite(numeric)) {
        if (numeric === this.selectedYear && this._rendered.size > 0) return;
        this.selectedYear = numeric;
        this._rendered.delete('interannual');
        this._rendered.delete('regimes');
        this._rendered.delete('seasonal');
        if (this.activeTab === 'interannual' || this.activeTab === 'regimes' ||
            this.activeTab === 'seasonal') {
          this.renderTab(this.activeTab);
        }
      }
    }

    setActiveModel(modelId) {
      if (modelId) {
        const analysis = this.store ? this.store.getModelAnalysis(modelId) : null;
        if (analysis && !analysis.is_forecast) {
          this.modelId = modelId;
          this._rendered.clear();
          this.renderTab(this.activeTab);
        }
      }
    }

    initTabs() {
      document.querySelectorAll('[data-analysis-tab]').forEach((button) => {
        button.addEventListener('click', () => this.activateTab(button.dataset.analysisTab));
      });
      const variableSelect = document.getElementById('heatmapVariableSelect');
      if (variableSelect) {
        variableSelect.addEventListener('change', () => {
          this._rendered.delete('heatmap');
          if (this.activeTab === 'heatmap') this.renderHeatmap();
        });
      }
    }

    initObserver() {
      const section = document.getElementById('analysisSection');
      if (!section || typeof IntersectionObserver === 'undefined') {
        this.renderTab(this.activeTab);
        return;
      }
      this._observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && !this._rendered.has(this.activeTab)) {
            this.renderTab(this.activeTab);
          }
        });
      }, { rootMargin: '120px' });
      this._observer.observe(section);
    }

    activateTab(tabId) {
      if (!tabId) return;
      this.activeTab = tabId;
      document.querySelectorAll('[data-analysis-tab]').forEach((button) => {
        button.classList.toggle('active', button.dataset.analysisTab === tabId);
      });
      document.querySelectorAll('[data-analysis-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.analysisPanel !== tabId;
      });
      this.renderTab(tabId);
    }

    refresh() {
      this._rendered.clear();
      this.renderTab(this.activeTab);
    }

    renderTab(tabId) {
      if (!this.store || !this.store.isAvailable()) {
        this.renderUnavailable();
        return;
      }
      try {
        if (tabId === 'seasonal') {
          this.renderSeasonal();
          this._rendered.add('seasonal');
        } else if (tabId === 'interannual') {
          this.renderInterannual();
          this._rendered.add('interannual');
        } else if (tabId === 'heatmap') {
          this.renderHeatmap();
          this._rendered.add('heatmap');
        } else if (tabId === 'regimes') {
          this.renderRegimes();
          this._rendered.add('regimes');
        } else if (tabId === 'correlations') {
          this.renderCorrelations();
          this._rendered.add('correlations');
        }
      } catch (error) {
        console.error('[ANÁLISIS] Error al renderizar pestaña:', error);
        this.renderUnavailable();
      }
    }

    renderUnavailable() {
      document.querySelectorAll('[data-analysis-panel]').forEach((panel) => {
        if (panel.dataset.analysisPanel !== this.activeTab) return;
        panel.querySelectorAll('.analysis-plot').forEach((element) => {
          this.emptyPlot(element.id, 'Análisis histórico no disponible (falta aps_analysis.json).');
        });
      });
    }

    emptyPlot(elementId, message) {
      const element = document.getElementById(elementId);
      if (!element) return;
      global.Plotly.react(elementId, [], {
        ...BASE_LAYOUT,
        margin: { l: 30, r: 20, t: 20, b: 30 },
        xaxis: { visible: false }, yaxis: { visible: false },
        annotations: [{
          text: message, showarrow: false, xref: 'paper', yref: 'paper',
          x: 0.5, y: 0.5, font: { size: 11, color: '#94a3b8' }
        }]
      }, PLOT_CONFIG);
    }

    _monthlyClimatology() {
      return this.store.getMonthlyClimatology(this.modelId);
    }

    _monthlySeries() {
      return this.store.getMonthlySeries(this.modelId);
    }

    _annualSeries() {
      return this.store.getAnnualSeries(this.modelId);
    }

    _unionPlot(elementId, traces, layout) {
      const element = document.getElementById(elementId);
      if (!element) return;
      global.Plotly.react(elementId, traces, layout, PLOT_CONFIG);
    }

    // ------------------------------------------------------------------
    // 1. Ciclo estacional OMM 1994–2023
    // ------------------------------------------------------------------
    renderSeasonal() {
      const climatology = this._monthlyClimatology();
      if (!climatology) {
        this.emptyPlot('analysisSeasonalPmax', 'Climatología mensual no disponible.');
        return;
      }
      const series = this._monthlySeries();
      const currentYear = series.filter((row) => Number(row.year) === this.selectedYear);
      const previousYear = series.filter((row) => Number(row.year) === this.selectedYear - 1);
      const panels = [
        { id: 'analysisSeasonalPmax', metric: 'p_max_fit', label: 'P<sub>max</sub> (hPa)', digits: 2, color: '#f59e0b' },
        { id: 'analysisSeasonalArea', metric: 'area_1020', label: 'A<sub>1020</sub> (10⁶ km²)', digits: 2, color: '#38bdf8' },
        { id: 'analysisSeasonalVol', metric: 'vol_integral', label: 'I<sub>vol</sub> (hPa·10⁶ km²)', digits: 1, color: '#a855f7' },
        { id: 'analysisSeasonalLat', metric: 'lat_core', label: 'φ Núcleo (°S)', digits: 2, color: '#fbbf24' },
        { id: 'analysisSeasonalLon', metric: 'lon_core', label: 'λ Núcleo (°W)', digits: 2, color: '#22d3ee' }
      ];

      panels.forEach((panel) => {
        const source = climatology[panel.metric];
        if (!source) {
          this.emptyPlot(panel.id, 'Métrica no disponible.');
          return;
        }
        const mean = source.mean || [];
        const std = source.std || [];
        const min = source.min || [];
        const max = source.max || [];
        const upper = mean.map((value, index) => isNum(value) && isNum(std[index]) ? Number(value) + Number(std[index]) : null);
        const lower = mean.map((value, index) => isNum(value) && isNum(std[index]) ? Number(value) - Number(std[index]) : null);
        const traces = [];

        if (min.every(isNum) && max.every(isNum)) {
          traces.push({
            x: MONTH_LABELS.concat([...MONTH_LABELS].reverse()),
            y: max.concat([...min].reverse()),
            mode: 'lines', fill: 'toself',
            fillcolor: 'rgba(148, 163, 184, 0.12)',
            line: { color: 'rgba(0,0,0,0)', width: 0 },
            name: 'Envolvente mín–máx histórica', hoverinfo: 'skip'
          });
        }
        if (upper.every(isNum) && lower.every(isNum)) {
          traces.push({
            x: MONTH_LABELS.concat([...MONTH_LABELS].reverse()),
            y: upper.concat([...lower].reverse()),
            mode: 'lines', fill: 'toself',
            fillcolor: hexToRgba(panel.color, 0.18),
            line: { color: 'rgba(0,0,0,0)', width: 0 },
            name: 'Normal OMM ±1σ', hoverinfo: 'skip'
          });
        }
        traces.push({
          x: MONTH_LABELS, y: mean, mode: 'lines+markers',
          name: 'Normal OMM 1994–2023',
          line: { color: panel.color, width: 2.2, dash: 'dash' },
          marker: { size: 5, color: panel.color },
          hovertemplate: `<b>Normal OMM</b><br>%{x}: %{y:.${panel.digits}f}<extra></extra>`
        });

        const asMonthly = (rows) => {
          const values = new Array(12).fill(null);
          rows.forEach((row) => {
            const index = Number(row.month) - 1;
            if (index >= 0 && index < 12) values[index] = row[panel.metric];
          });
          return values;
        };

        if (previousYear.length) {
          traces.push({
            x: MONTH_LABELS, y: asMonthly(previousYear),
            mode: 'lines',
            name: `${this.selectedYear - 1}`,
            line: { color: '#64748b', width: 1.1, dash: 'dot' },
            hovertemplate: `<b>${this.selectedYear - 1}</b><br>%{x}: %{y:.${panel.digits}f}<extra></extra>`
          });
        }
        if (currentYear.length) {
          traces.push({
            x: MONTH_LABELS, y: asMonthly(currentYear),
            mode: 'lines+markers',
            name: `${this.selectedYear}`,
            line: { color: '#ffffff', width: 2.2 },
            marker: { size: 6, color: '#ffffff' },
            hovertemplate: `<b>${this.selectedYear}</b><br>%{x}: %{y:.${panel.digits}f}<extra></extra>`
          });
        }

        this._unionPlot(panel.id, traces, {
          ...BASE_LAYOUT,
          margin: { l: 55, r: 20, t: 40, b: 40 },
          xaxis: { ...AXIS_STYLE, title: 'Mes' },
          yaxis: { ...AXIS_STYLE, title: panel.label },
          legend: { orientation: 'h', x: 0, y: 1.18, font: { size: 9 } }
        });
      });
    }

    // ------------------------------------------------------------------
    // 2. Variabilidad interanual 1994–2026
    // ------------------------------------------------------------------
    renderInterannual() {
      const annual = this._annualSeries();
      if (!annual.length) {
        this.emptyPlot('analysisInterannualPmax', 'Serie anual no disponible.');
        return;
      }
      const trends = this.store.getTrends(this.modelId) || { metrics: {}, end_year: null };
      const panels = [
        { id: 'analysisInterannualPmax', metric: 'p_max_fit', label: 'P<sub>max</sub> (hPa)', digits: 2, color: '#f59e0b' },
        { id: 'analysisInterannualArea', metric: 'area_1020', label: 'A<sub>1020</sub> (10⁶ km²)', digits: 2, color: '#38bdf8' },
        { id: 'analysisInterannualVol', metric: 'vol_integral', label: 'I<sub>vol</sub> (hPa·10⁶ km²)', digits: 1, color: '#a855f7' },
        { id: 'analysisInterannualDist', metric: 'dist_decoupling_km', label: 'D<sub>nc</sub> (km)', digits: 1, color: '#f43f5e' },
        { id: 'analysisInterannualLat', metric: 'lat_core', label: 'φ Núcleo (°S)', digits: 2, color: '#fbbf24' }
      ];

      panels.forEach((panel) => {
        const rows = annual.filter((row) => Number(row.year) >= 1994);
        if (!rows.length) {
          this.emptyPlot(panel.id, 'Serie anual no disponible.');
          return;
        }
        const years = rows.map((row) => String(row.year));
        const values = rows.map((row) => row[panel.metric]);
        const complete = rows.filter((row) => !row.is_partial && Number(row.n_days) >= 360);
        const meanValue = complete.length
          ? complete.reduce((sum, row) => sum + Number(row[panel.metric] || 0), 0) / complete.length
          : null;
        let stdValue = null;
        if (complete.length > 1 && isNum(meanValue)) {
          const variance = complete.reduce((sum, row) => {
            const value = Number(row[panel.metric]);
            return sum + (value - meanValue) ** 2;
          }, 0) / (complete.length - 1);
          stdValue = Math.sqrt(variance);
        }

        const traces = [];
        if (isNum(meanValue) && isNum(stdValue)) {
          traces.push({
            x: [years[0], years[years.length - 1]],
            y: [meanValue + stdValue, meanValue + stdValue],
            mode: 'lines', line: { color: 'rgba(0,0,0,0)' },
            hoverinfo: 'skip', showlegend: false
          });
          traces.push({
            x: [years[0], years[years.length - 1]],
            y: [meanValue - stdValue, meanValue - stdValue],
            mode: 'lines', line: { color: 'rgba(0,0,0,0)' },
            fill: 'tonexty', fillcolor: 'rgba(148, 163, 184, 0.14)',
            name: '±1σ interanual', hoverinfo: 'skip', showlegend: false
          });
        }

        traces.push({
          x: years, y: values, type: 'bar',
          name: panel.metric,
          marker: {
            color: rows.map((row) => row.is_partial
              ? 'rgba(248, 113, 113, 0.55)'
              : hexToRgba(panel.color, 0.75)),
            line: { color: panel.color, width: 0.5 }
          },
          hovertemplate: `<b>%{x}</b><br>${panel.label}: %{y:.${panel.digits}f}<extra></extra>`
        });

        const metricTrend = trends.metrics ? trends.metrics[panel.metric] : null;
        if (metricTrend && isNum(metricTrend.slope_per_decade) && isNum(metricTrend.intercept) &&
            isNum(trends.end_year)) {
          const firstYear = 1994;
          const lastYear = Number(trends.end_year);
          const slopePerYear = Number(metricTrend.slope_per_decade) / 10;
          const intercept = Number(metricTrend.intercept);
          traces.push({
            x: [String(firstYear), String(lastYear)],
            y: [intercept + slopePerYear * firstYear, intercept + slopePerYear * lastYear],
            mode: 'lines',
            name: 'Tendencia OLS',
            line: { color: '#ffffff', width: 2, dash: 'dash' },
            hoverinfo: 'skip'
          });
          traces.push({
            x: [String(trends.end_year)], y: [null], mode: 'markers',
            name: `Δ ${fmt(metricTrend.slope_per_decade, 3)}/década · R² ${fmt(metricTrend.r_squared, 2)} · p ${fmt(metricTrend.p_value, 3)}`,
            marker: { size: 0, color: 'rgba(0,0,0,0)' }
          });
        }

        this._unionPlot(panel.id, traces, {
          ...BASE_LAYOUT,
          margin: { l: 55, r: 20, t: 45, b: 45 },
          xaxis: { ...AXIS_STYLE, title: 'Año' },
          yaxis: { ...AXIS_STYLE, title: panel.label },
          bargap: 0.25,
          legend: { orientation: 'h', x: 0, y: 1.2, font: { size: 8 } }
        });
      });
    }

    // ------------------------------------------------------------------
    // 3. Mapa de calor Año × Mes
    // ------------------------------------------------------------------
    renderHeatmap() {
      const element = document.getElementById('analysisHeatmapChart');
      if (!element) return;
      const select = document.getElementById('heatmapVariableSelect');
      const metric = select && select.value ? select.value : 'p_max_fit';
      const series = this._monthlySeries();
      if (!series.length) {
        this.emptyPlot('analysisHeatmapChart', 'Serie mensual no disponible.');
        return;
      }

      const years = Array.from(new Set(series.map((row) => Number(row.year)))).sort((a, b) => a - b);
      const lookup = new Map();
      series.forEach((row) => lookup.set(`${row.year}-${row.month}`, row));
      const z = years.map((year) => {
        const row = [];
        for (let month = 1; month <= 12; month += 1) {
          const record = lookup.get(`${year}-${month}`);
          if (!record) {
            row.push(null);
          } else {
            const value = record[`anom_${metric}`];
            row.push(isNum(value) ? Number(value) : null);
          }
        }
        return row;
      });

      const traces = [{
        type: 'heatmap',
        x: MONTH_LABELS,
        y: years.map(String),
        z,
        colorscale: 'RdBu_r',
        zmid: 0,
        hovertemplate: `<b>%{y} · %{x}</b><br>Anomalía ${VARIABLE_LABELS[metric] || metric}: %{z:.2f}<extra></extra>`,
        colorbar: {
          title: { text: 'Δ', side: 'right' },
          thickness: 12, len: 0.8,
          tickfont: { size: 9, color: '#94a3b8' }
        }
      }];

      const layout = {
        ...BASE_LAYOUT,
        margin: { l: 55, r: 30, t: 20, b: 45 },
        xaxis: { ...AXIS_STYLE, title: 'Mes' },
        yaxis: { ...AXIS_STYLE, title: 'Año', type: 'category', autorange: 'reversed' }
      };
      global.Plotly.react('analysisHeatmapChart', traces, layout, PLOT_CONFIG);

      if (!element._apsHeatmapBound) {
        element._apsHeatmapBound = true;
        element.on('plotly_click', (data) => {
          if (!this.onDateSelected || !data || !data.points || !data.points.length) return;
          const point = data.points[0];
          const monthIndex = MONTH_LABELS.indexOf(point.x);
          if (monthIndex < 0 || !isNum(point.y)) return;
          const month = String(monthIndex + 1).padStart(2, '0');
          this.onDateSelected(`${point.y}-${month}-01`);
        });
      }
    }

    // ------------------------------------------------------------------
    // 4. Regímenes sinópticos
    // ------------------------------------------------------------------
    _regimeTraces(labels, shares) {
      return global.ApsRegimes.REGIME_ORDER.map((regimeId) => {
        const regime = global.ApsRegimes.getRegime(regimeId);
        return {
          x: labels,
          y: shares.map((row) => isNum(row[regimeId]) ? Number(row[regimeId]) : null),
          type: 'bar',
          name: regime.short,
          marker: { color: regime.color },
          hovertemplate: `<b>%{x}</b><br>${regime.short}: %{y:.1f}%<extra></extra>`
        };
      });
    }

    renderRegimes() {
      const series = this._monthlySeries();
      if (!series.length) {
        this.emptyPlot('analysisRegimesYearChart', 'Serie de regímenes no disponible.');
        return;
      }

      // Agregación anual ponderada por días válidos.
      const byYear = new Map();
      series.forEach((row) => {
        const year = Number(row.year);
        if (!byYear.has(year)) {
          byYear.set(year, { weight: 0, sums: { symmetric: 0, coastal: 0, blocking: 0, oceanic: 0 } });
        }
        const bucket = byYear.get(year);
        const weight = Number(row.n_days) || 0;
        bucket.weight += weight;
        global.ApsRegimes.REGIME_ORDER.forEach((regimeId) => {
          const share = row.regime_shares ? Number(row.regime_shares[regimeId]) : NaN;
          if (Number.isFinite(share)) bucket.sums[regimeId] += share * weight;
        });
      });
      const years = Array.from(byYear.keys()).sort((a, b) => a - b);
      const yearShares = years.map((year) => {
        const bucket = byYear.get(year);
        const result = {};
        global.ApsRegimes.REGIME_ORDER.forEach((regimeId) => {
          result[regimeId] = bucket.weight > 0
            ? bucket.sums[regimeId] / bucket.weight
            : null;
        });
        return result;
      });

      this._unionPlot(
        'analysisRegimesYearChart',
        this._regimeTraces(years.map(String), yearShares),
        {
          ...BASE_LAYOUT,
          barmode: 'stack', bargap: 0.15,
          margin: { l: 50, r: 20, t: 35, b: 45 },
          xaxis: { ...AXIS_STYLE, title: 'Año' },
          yaxis: { ...AXIS_STYLE, title: 'Frecuencia (%)', range: [0, 100] },
          legend: { orientation: 'h', x: 0, y: 1.16, font: { size: 9 } }
        }
      );

      const current = series
        .filter((row) => Number(row.year) === this.selectedYear)
        .sort((a, b) => Number(a.month) - Number(b.month));
      const monthLabels = current.map((row) => MONTH_LABELS[Number(row.month) - 1]);
      const monthShares = current.map((row) => row.regime_shares || {});
      this._unionPlot(
        'analysisRegimesMonthChart',
        this._regimeTraces(monthLabels, monthShares),
        {
          ...BASE_LAYOUT,
          barmode: 'stack', bargap: 0.25,
          margin: { l: 50, r: 20, t: 35, b: 45 },
          xaxis: { ...AXIS_STYLE, title: `${this.selectedYear}` },
          yaxis: { ...AXIS_STYLE, title: 'Frecuencia (%)', range: [0, 100] },
          legend: { orientation: 'h', x: 0, y: 1.16, font: { size: 9 } }
        }
      );
    }

    // ------------------------------------------------------------------
    // 5. Acoplamiento de índices
    // ------------------------------------------------------------------
    renderCorrelations() {
      const correlations = this.store.getCorrelations(this.modelId);
      if (!correlations) {
        this.emptyPlot('analysisCorrelationHeatmap', 'Correlaciones no disponibles.');
        return;
      }
      const variables = correlations.variables || [];
      const labels = variables.map((variable) => VARIABLE_LABELS[variable] || variable);
      const matrix = correlations.global_matrix ? correlations.global_matrix.r : [];

      this._unionPlot('analysisCorrelationHeatmap', [{
        type: 'heatmap',
        x: labels, y: labels, z: matrix,
        colorscale: 'RdBu_r', zmin: -1, zmax: 1, zmid: 0,
        hovertemplate: '<b>%{y} × %{x}</b><br>r = %{z:.3f}<extra></extra>',
        colorbar: {
          title: { text: 'r', side: 'right' },
          thickness: 12, len: 0.85,
          tickfont: { size: 9, color: '#94a3b8' }
        }
      }], {
        ...BASE_LAYOUT,
        margin: { l: 80, r: 30, t: 20, b: 80 },
        xaxis: { ...AXIS_STYLE, tickangle: -35 },
        yaxis: { ...AXIS_STYLE, autorange: 'reversed' }
      });

      const cycles = correlations.monthly_cycles || {};
      const keys = ['p_max_vs_area', 'p_max_vs_vol', 'lat_core_vs_patagonia'];
      const colors = ['#38bdf8', '#a855f7', '#34d399'];
      const traces = keys.map((key, index) => {
        const cycle = cycles[key];
        if (!cycle) return null;
        const rValues = (cycle.r || []).map((value) => isNum(value) ? Number(value) : null);
        const pValues = cycle.p || [];
        const symbols = rValues.map((_, monthIndex) => {
          const p = Number(pValues[monthIndex]);
          return Number.isFinite(p) && p <= 0.05 ? 'circle' : 'circle-open';
        });
        return {
          x: MONTH_LABELS,
          y: rValues,
          mode: 'lines+markers',
          name: cycle.variables
            ? `${VARIABLE_LABELS[cycle.variables[0]] || cycle.variables[0]} × ${VARIABLE_LABELS[cycle.variables[1]] || cycle.variables[1]}`
            : key,
          line: { color: colors[index], width: 1.8 },
          marker: { size: 9, color: colors[index], symbol: symbols, line: { width: 1.5 } },
          hovertemplate: '<b>%{x}</b><br>r = %{y:.3f}<extra></extra>'
        };
      }).filter(Boolean);

      this._unionPlot('analysisCorrelationCycleChart', traces, {
        ...BASE_LAYOUT,
        margin: { l: 55, r: 20, t: 40, b: 45 },
        xaxis: { ...AXIS_STYLE, title: 'Mes' },
        yaxis: { ...AXIS_STYLE, title: 'r de Pearson', range: [-1, 1] },
        legend: { orientation: 'h', x: 0, y: 1.18, font: { size: 9 } },
        shapes: [{
          type: 'line', xref: 'paper', x0: 0, x1: 1, yref: 'y',
          y0: 0, y1: 0, line: { color: 'rgba(148,163,184,0.4)', width: 1, dash: 'dot' }
        }]
      });
    }
  }

  global.AnalysisCharts = AnalysisCharts;
})(typeof window !== 'undefined' ? window : globalThis);
