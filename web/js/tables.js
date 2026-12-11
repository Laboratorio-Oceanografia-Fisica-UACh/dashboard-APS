/**
 * tables.js
 * Sección "Tablas de Referencia y Consulta" (ordenables y descargables).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * Renderiza solo la pestaña activa para mantener el DOM ligero.
 * Todas las celdas de anomalía usan tinte divergente suave y cada fila navega
 * al mes/fecha correspondiente cuando el dato lo permite.
 */
(function (global) {
  'use strict';

  const MONTH_LABELS = [
    'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
    'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'
  ];
  const PRIMARY_MODEL_ID = 'era5_reanalysis';
  const EXTREME_METRICS = {
    p_max_fit: { label: 'P<sub>max</sub>', digits: 2 },
    area_1020: { label: 'A<sub>1020</sub>', digits: 2 },
    vol_integral: { label: 'I<sub>vol</sub>', digits: 1 },
    dist_decoupling_km: { label: 'D<sub>nc</sub>', digits: 1 }
  };

  function isNum(value) {
    return value !== null && value !== undefined && Number.isFinite(Number(value));
  }

  function formatValue(value, digits = 2) {
    return isNum(value) ? Number(value).toFixed(digits) : 'N/D';
  }

  function regimeLabel(regimeId) {
    return global.ApsRegimes
      ? global.ApsRegimes.getRegime(regimeId).label
      : (regimeId || 'N/D');
  }

  function significance(pValue) {
    const p = Number(pValue);
    if (!Number.isFinite(p)) return 'N/D';
    if (p <= 0.001) return '***';
    if (p <= 0.01) return '**';
    if (p <= 0.05) return '*';
    return 'ns';
  }

  function dominantLabel(regimeId) {
    if (!regimeId || regimeId === 'unknown') return 'N/D';
    return regimeLabel(regimeId);
  }

  class ReferenceTables {
    constructor(analysisStore, options = {}) {
      this.store = analysisStore;
      this.payload = options.data || null;
      this.onDateSelected = options.onDateSelected || null;
      this.modelId = PRIMARY_MODEL_ID;
      this.selectedYear = new Date().getFullYear();
      this.activeTab = 'annual';
      this._sortState = {};
      this._rendered = new Set();
      this._observer = null;
      this.initTabs();
      this.initObserver();
    }

    setData(payload) {
      this.payload = payload || null;
      this._rendered.clear();
      this.renderTab(this.activeTab);
    }

    setSelectedYear(year) {
      const numeric = Number(year);
      if (Number.isFinite(numeric)) {
        if (numeric === this.selectedYear && this._rendered.size > 0) return;
        this.selectedYear = numeric;
        this._rendered.delete('monthly');
        if (this.activeTab === 'monthly') this.renderTab('monthly');
      }
    }

    setActiveModel(modelId) {
      if (!modelId) return;
      const analysis = this.store ? this.store.getModelAnalysis(modelId) : null;
      if (analysis && !analysis.is_forecast) {
        this.modelId = modelId;
        this._rendered.clear();
        this.renderTab(this.activeTab);
      }
    }

    initTabs() {
      document.querySelectorAll('[data-tables-tab]').forEach((button) => {
        button.addEventListener('click', () => this.activateTab(button.dataset.tablesTab));
      });
      const yearSelect = document.getElementById('monthlyTableYearSelect');
      if (yearSelect) {
        yearSelect.addEventListener('change', () => {
          this.selectedYear = Number(yearSelect.value);
          this._rendered.delete('monthly');
          if (this.activeTab === 'monthly') this.renderMonthly();
        });
      }
      const metricSelect = document.getElementById('extremesMetricSelect');
      if (metricSelect) {
        metricSelect.addEventListener('change', () => {
          this._rendered.delete('extremes');
          if (this.activeTab === 'extremes') this.renderExtremes();
        });
      }
    }

    initObserver() {
      const section = document.getElementById('tablesSection');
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
      document.querySelectorAll('[data-tables-tab]').forEach((button) => {
        button.classList.toggle('active', button.dataset.tablesTab === tabId);
      });
      document.querySelectorAll('[data-tables-panel]').forEach((panel) => {
        panel.hidden = panel.dataset.tablesPanel !== tabId;
      });
      this.renderTab(tabId);
    }

    renderTab(tabId) {
      if (!this.store || !this.store.isAvailable()) {
        this._renderUnavailable();
        return;
      }
      try {
        if (tabId === 'annual') { this.renderAnnual(); this._rendered.add('annual'); }
        if (tabId === 'monthly') { this.renderMonthly(); this._rendered.add('monthly'); }
        if (tabId === 'climatology') { this.renderClimatology(); this._rendered.add('climatology'); }
        if (tabId === 'extremes') { this.renderExtremes(); this._rendered.add('extremes'); }
        if (tabId === 'correlations') { this.renderCorrelations(); this._rendered.add('correlations'); }
        if (tabId === 'validation') { this.renderValidation(); this._rendered.add('validation'); }
        if (tabId === 'coverage') { this.renderCoverage(); this._rendered.add('coverage'); }
      } catch (error) {
        console.error('[TABLAS] Error al renderizar:', error);
        this._renderUnavailable();
      }
    }

    _renderUnavailable() {
      const message = '<p class="table-empty">Análisis histórico no disponible (falta aps_analysis.json).</p>';
      document.querySelectorAll('[data-tables-panel]').forEach((panel) => {
        const target = panel.querySelector('.reference-table-host');
        if (target) target.innerHTML = message;
      });
    }

    _monthlySeries() {
      return this.store.getMonthlySeries(this.modelId);
    }

    _annualSeries() {
      return this.store.getAnnualSeries(this.modelId);
    }

    _monthlyClimatology() {
      return this.store.getMonthlyClimatology(this.modelId);
    }

    // ------------------------------------------------------------------
    // Motor de tabla ordenable
    // ------------------------------------------------------------------
    _renderTable(hostId, columns, rows, options = {}) {
      const host = document.getElementById(hostId);
      if (!host) return;
      const state = this._sortState[hostId] || {
        key: options.defaultSortKey || (columns[0] && columns[0].key),
        dir: options.defaultSortDir || 'asc'
      };
      this._sortState[hostId] = state;

      const valueOf = (row, column) => (
        typeof column.value === 'function' ? column.value(row) : row[column.key]
      );

      const sorted = rows.slice().sort((first, second) => {
        const column = columns.find((item) => item.key === state.key) || columns[0];
        const left = valueOf(first, column);
        const right = valueOf(second, column);
        const leftNum = Number(left);
        const rightNum = Number(right);
        let comparison;
        if (Number.isFinite(leftNum) && Number.isFinite(rightNum)) {
          comparison = leftNum - rightNum;
        } else {
          comparison = String(left === undefined || left === null ? '' : left)
            .localeCompare(String(right === undefined || right === null ? '' : right), 'es');
        }
        return state.dir === 'asc' ? comparison : -comparison;
      });

      const wrapper = document.createElement('div');
      wrapper.className = 'table-toolbar';
      const caption = document.createElement('span');
      caption.className = 'table-toolbar-caption';
      caption.textContent = options.caption || '';
      wrapper.appendChild(caption);
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'btn-chip btn-chip-apply';
      download.textContent = 'Descargar CSV';
      download.addEventListener('click', () => {
        this._downloadCsv(options.csvName || `${hostId}.csv`, columns, sorted, valueOf);
      });
      wrapper.appendChild(download);
      host.innerHTML = '';
      host.appendChild(wrapper);

      const scroll = document.createElement('div');
      scroll.className = 'table-scroll';
      const table = document.createElement('table');
      table.className = 'reference-table';

      const thead = document.createElement('thead');
      const headRow = document.createElement('tr');
      columns.forEach((column) => {
        const th = document.createElement('th');
        th.innerHTML = column.label;
        th.title = 'Ordenar por esta columna';
        if (column.key === state.key) {
          th.classList.add(state.dir === 'asc' ? 'sorted-asc' : 'sorted-desc');
        }
        th.addEventListener('click', () => {
          if (state.key === column.key) {
            state.dir = state.dir === 'asc' ? 'desc' : 'asc';
          } else {
            state.key = column.key;
            state.dir = 'asc';
          }
          this._renderTable(hostId, columns, rows, options);
        });
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      if (!sorted.length) {
        const emptyRow = document.createElement('tr');
        const cell = document.createElement('td');
        cell.colSpan = columns.length;
        cell.className = 'table-empty';
        cell.textContent = 'Sin datos disponibles.';
        emptyRow.appendChild(cell);
        tbody.appendChild(emptyRow);
      } else {
        sorted.forEach((row) => {
          const tr = document.createElement('tr');
          if (options.dateOf) {
            const date = options.dateOf(row);
            if (date) {
              tr.classList.add('table-row-clickable');
              tr.title = `Ir a ${date}`;
              tr.addEventListener('click', () => {
                if (this.onDateSelected) this.onDateSelected(date);
              });
            }
          }
          columns.forEach((column) => {
            const td = document.createElement('td');
            const value = valueOf(row, column);
            td.innerHTML = typeof column.format === 'function'
              ? column.format(value, row)
              : formatValue(value, column.digits === undefined ? 2 : column.digits);
            if (column.divergent && isNum(value)) {
              const numeric = Number(value);
              td.classList.add(numeric >= 0 ? 'anom-pos' : 'anom-neg');
            }
            if (column.align) td.style.textAlign = column.align;
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
      }
      table.appendChild(tbody);
      scroll.appendChild(table);
      host.appendChild(scroll);
    }

    _downloadCsv(filename, columns, rows, valueOf) {
      const header = columns.map((column) => `"${String(column.label).replace(/<[^>]+>/g, '')}"`);
      const lines = rows.map((row) => columns.map((column) => {
        const value = valueOf(row, column);
        if (value === null || value === undefined) return '';
        if (typeof value === 'number') return String(value);
        return `"${String(value).replace(/"/g, '""')}"`;
      }).join(','));
      const blob = new Blob([`${header.join(',')}\n${lines.join('\n')}`], {
        type: 'text/csv;charset=utf-8;'
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(link.href);
    }

    // ------------------------------------------------------------------
    // 1. Resumen anual
    // ------------------------------------------------------------------
    renderAnnual() {
      const rows = this._annualSeries()
        .slice()
        .sort((a, b) => Number(b.year) - Number(a.year));
      const columns = [
        { key: 'year', label: 'Año', digits: 0 },
        { key: 'n_days', label: 'Días', digits: 0 },
        { key: 'p_max_fit', label: 'P̄<sub>max</sub> (hPa)', digits: 2 },
        { key: 'anom_p_max_fit', label: 'ΔP<sub>max</sub>', digits: 2, divergent: true },
        { key: 'area_1020', label: 'Ā<sub>1020</sub>', digits: 2 },
        { key: 'vol_integral', label: 'Ī<sub>vol</sub>', digits: 1 },
        { key: 'lat_core', label: 'φ Núcleo', digits: 2 },
        { key: 'lon_core', label: 'λ Núcleo', digits: 2 },
        { key: 'lat_centroid', label: 'φ Centroide', digits: 2 },
        { key: 'lon_centroid', label: 'λ Centroide', digits: 2 },
        { key: 'dist_decoupling_km', label: 'D̄<sub>nc</sub> (km)', digits: 1 },
        {
          key: 'coastal', label: '% Cuña', digits: 1,
          value: (row) => row.regime_shares ? row.regime_shares.coastal : null
        },
        {
          key: 'blocking', label: '% Bloqueo', digits: 1,
          value: (row) => row.regime_shares ? row.regime_shares.blocking : null
        },
        {
          key: 'dominant_regime', label: 'Régimen dominante',
          format: (value) => dominantLabel(value)
        }
      ];
      this._renderTable('tablesAnnualHost', columns, rows, {
        caption: 'Promedio anual de estados sinópticos diarios (metric-first). El año parcial se marca con días < 360.',
        csvName: 'aps_resumen_anual_1994_2026.csv',
        defaultSortKey: 'year',
        defaultSortDir: 'desc',
        dateOf: (row) => {
          const year = Number(row.year);
          const series = this._monthlySeries();
          const first = series.find((item) => Number(item.year) === year);
          return first ? `${first.ym}-01` : `${year}-01-01`;
        }
      });
    }

    // ------------------------------------------------------------------
    // 2. Resumen mensual
    // ------------------------------------------------------------------
    renderMonthly() {
      const select = document.getElementById('monthlyTableYearSelect');
      const annual = this._annualSeries();
      const years = annual.map((row) => Number(row.year)).sort((a, b) => b - a);
      if (select) {
        const current = select.value ? Number(select.value) : this.selectedYear;
        select.innerHTML = years.map((year) => `<option value="${year}">${year}</option>`).join('');
        select.value = years.includes(current) ? String(current) : String(years[0] || this.selectedYear);
        this.selectedYear = Number(select.value);
      }

      const rows = this._monthlySeries()
        .filter((row) => Number(row.year) === this.selectedYear)
        .sort((a, b) => Number(a.month) - Number(b.month));
      const columns = [
        { key: 'month', label: 'Mes', format: (value) => MONTH_LABELS[Number(value) - 1] || 'N/D' },
        { key: 'n_days', label: 'Días', digits: 0 },
        { key: 'p_max_fit', label: 'P<sub>max</sub> (hPa)', digits: 2 },
        { key: 'anom_p_max_fit', label: 'ΔP<sub>max</sub>', digits: 2, divergent: true },
        { key: 'area_1020', label: 'A<sub>1020</sub>', digits: 2 },
        { key: 'anom_area_1020', label: 'ΔA', digits: 2, divergent: true },
        { key: 'vol_integral', label: 'I<sub>vol</sub>', digits: 1 },
        { key: 'anom_vol_integral', label: 'ΔI', digits: 1, divergent: true },
        { key: 'lat_core', label: 'φ Núcleo', digits: 2 },
        { key: 'lon_core', label: 'λ Núcleo', digits: 2 },
        { key: 'lat_centroid', label: 'φ Centroide', digits: 2 },
        { key: 'lon_centroid', label: 'λ Centroide', digits: 2 },
        { key: 'dist_decoupling_km', label: 'D<sub>nc</sub> (km)', digits: 1 },
        { key: 'azimuth_deg', label: 'θ (°)', digits: 1 },
        { key: 'dominant_regime', label: 'Régimen dominante', format: (value) => dominantLabel(value) }
      ];
      this._renderTable('tablesMonthlyHost', columns, rows, {
        caption: `Promedio mensual de estados sinópticos diarios (metric-first) · ${this.selectedYear}`,
        csvName: `aps_resumen_mensual_${this.selectedYear}.csv`,
        defaultSortKey: 'month',
        defaultSortDir: 'asc',
        dateOf: (row) => `${row.ym}-01`
      });
    }

    // ------------------------------------------------------------------
    // 3. Climatología mensual 1994–2023
    // ------------------------------------------------------------------
    renderClimatology() {
      const climatology = this._monthlyClimatology();
      const host = document.getElementById('tablesClimatologyHost');
      if (!climatology || !host) {
        if (host) host.innerHTML = '<p class="table-empty">Climatología mensual no disponible.</p>';
        return;
      }
      const rows = climatology.months.map((month) => {
        const index = month - 1;
        const value = (metric, field) => {
          const block = climatology[metric];
          return block && Array.isArray(block[field]) ? block[field][index] : null;
        };
        return {
          month,
          p_mean: value('p_max_fit', 'mean'),
          p_std: value('p_max_fit', 'std'),
          p_min: value('p_max_fit', 'min'),
          p_min_year: value('p_max_fit', 'min_year'),
          p_max: value('p_max_fit', 'max'),
          p_max_year: value('p_max_fit', 'max_year'),
          area_mean: value('area_1020', 'mean'),
          area_std: value('area_1020', 'std'),
          vol_mean: value('vol_integral', 'mean'),
          vol_std: value('vol_integral', 'std'),
          lat_mean: value('lat_core', 'mean'),
          lon_mean: value('lon_core', 'mean'),
          dnc_mean: value('dist_decoupling_km', 'mean'),
          p_pat_mean: value('p_patagonia', 'mean')
        };
      });
      const columns = [
        { key: 'month', label: 'Mes', format: (value) => MONTH_LABELS[Number(value) - 1] || 'N/D' },
        {
          key: 'p_mean', label: 'P<sub>max</sub> media ± σ', digits: 2,
          format: (value, row) => `${formatValue(value, 2)} ± ${formatValue(row.p_std, 2)}`
        },
        {
          key: 'p_min', label: 'Mín (año)', digits: 2,
          format: (value, row) => `${formatValue(value, 2)} (${row.p_min_year || 'N/D'})`
        },
        {
          key: 'p_max', label: 'Máx (año)', digits: 2,
          format: (value, row) => `${formatValue(value, 2)} (${row.p_max_year || 'N/D'})`
        },
        {
          key: 'area_mean', label: 'A<sub>1020</sub> media ± σ', digits: 2,
          format: (value, row) => `${formatValue(value, 2)} ± ${formatValue(row.area_std, 2)}`
        },
        {
          key: 'vol_mean', label: 'I<sub>vol</sub> media ± σ', digits: 1,
          format: (value, row) => `${formatValue(value, 1)} ± ${formatValue(row.vol_std, 1)}`
        },
        { key: 'lat_mean', label: 'φ Núcleo media', digits: 2 },
        { key: 'lon_mean', label: 'λ Núcleo media', digits: 2 },
        { key: 'dnc_mean', label: 'D<sub>nc</sub> medio (km)', digits: 1 },
        { key: 'p_pat_mean', label: 'p<sub>Patagonia</sub> media', digits: 2 }
      ];
      this._renderTable('tablesClimatologyHost', columns, rows, {
        caption: 'Normal OMM 1994–2023 metric-first: media, σ, mínimo y máximo históricos por mes.',
        csvName: 'aps_climatologia_mensual_metric_first_1994_2023.csv',
        defaultSortKey: 'month',
        defaultSortDir: 'asc',
        dateOf: (row) => `${this.selectedYear}-${String(row.month).padStart(2, '0')}-01`
      });
    }

    // ------------------------------------------------------------------
    // 4. Eventos extremos
    // ------------------------------------------------------------------
    renderExtremes() {
      const select = document.getElementById('extremesMetricSelect');
      const metric = select && select.value ? select.value : 'p_max_fit';
      const meta = EXTREME_METRICS[metric] || EXTREME_METRICS.p_max_fit;
      const extremes = this.store.getExtremes(this.modelId) || {};
      const rows = (extremes[`${metric}_top10`] || []).map((row, index) => ({
        rank: index + 1,
        ...row
      }));
      const columns = [
        { key: 'rank', label: '#', digits: 0 },
        { key: 'date', label: 'Fecha' },
        { key: 'value', label: `${meta.label}`, digits: meta.digits },
        {
          key: 'anomaly', label: 'Anomalía', digits: meta.digits, divergent: true,
          value: (row) => {
            const daily = this.store.getDailyMetric(this.modelId, String(row.date).slice(5), metric);
            if (!daily || !isNum(daily.mean) || !isNum(row.value)) return null;
            return Number(row.value) - Number(daily.mean);
          }
        },
        { key: 'lat_core', label: 'φ Núcleo', digits: 2 },
        { key: 'lon_core', label: 'λ Núcleo', digits: 2 },
        { key: 'lat_centroid', label: 'φ Centroide', digits: 2 },
        { key: 'lon_centroid', label: 'λ Centroide', digits: 2 },
        { key: 'dist_decoupling_km', label: 'D<sub>nc</sub> (km)', digits: 1 },
        { key: 'regime', label: 'Régimen', format: (value) => dominantLabel(value) }
      ];
      this._renderTable('tablesExtremesHost', columns, rows, {
        caption: `Top 10 diario por ${meta.label.replace(/<[^>]+>/g, '')} (1993–2026). Clic en una fecha para inspeccionarla.`,
        csvName: `aps_extremos_${metric}_top10.csv`,
        defaultSortKey: 'rank',
        defaultSortDir: 'asc',
        dateOf: (row) => row.date
      });
    }

    // ------------------------------------------------------------------
    // 5. Correlaciones
    // ------------------------------------------------------------------
    renderCorrelations() {
      const host = document.getElementById('tablesCorrelationsHost');
      if (!host) return;
      const correlations = this.store.getCorrelations(this.modelId);
      if (!correlations) {
        host.innerHTML = '<p class="table-empty">Correlaciones no disponibles.</p>';
        return;
      }
      const labels = {
        p_max_fit: 'P_max', area_1020: 'A_1020', vol_integral: 'I_vol',
        h_eff: 'H_eff', dist_decoupling_km: 'D_nc', lat_core: 'φ Núcleo',
        lon_core: 'λ Núcleo', p_patagonia: 'p_Patagonia'
      };
      const variables = correlations.variables || [];
      const r = correlations.global_matrix ? correlations.global_matrix.r : [];
      const p = correlations.global_matrix ? correlations.global_matrix.p : [];
      const n = correlations.global_matrix ? correlations.global_matrix.n : null;
      const rows = [];
      for (let i = 0; i < variables.length; i += 1) {
        for (let j = i + 1; j < variables.length; j += 1) {
          rows.push({
            first: labels[variables[i]] || variables[i],
            second: labels[variables[j]] || variables[j],
            r: r[i] ? r[i][j] : null,
            p: p[i] ? p[i][j] : null,
            significance: significance(p[i] ? p[i][j] : null),
            n
          });
        }
      }
      const columns = [
        { key: 'first', label: 'Variable 1' },
        { key: 'second', label: 'Variable 2' },
        { key: 'r', label: 'r de Pearson', digits: 3, divergent: true },
        { key: 'p', label: 'p-valor', digits: 4 },
        { key: 'significance', label: 'Significancia' },
        { key: 'n', label: 'n', digits: 0 }
      ];
      this._renderTable('tablesCorrelationsHost', columns, rows, {
        caption: 'Correlaciones globales entre los 8 índices (celda 21 del cuaderno). *** p≤0.001 · ** p≤0.01 · * p≤0.05 · ns no significativo.',
        csvName: 'aps_correlaciones_globales.csv',
        defaultSortKey: 'r',
        defaultSortDir: 'desc'
      });
    }

    // ------------------------------------------------------------------
    // 6. Validación estadística
    // ------------------------------------------------------------------
    renderValidation() {
      const host = document.getElementById('tablesValidationHost');
      if (!host) return;
      const rows = (this.payload && Array.isArray(this.payload.validation_metrics))
        ? this.payload.validation_metrics
        : [];
      const columns = [
        { key: 'model', label: 'Modelo' },
        {
          key: 'reference', label: 'Referencia / Método',
          format: (value, row) => `${value || 'N/D'}<br><small style="color:#94a3b8;">${row.method || 'N/D'}</small>`
        },
        {
          key: 'period', label: 'Periodo',
          format: (value) => value && value.start ? `${value.start} → ${value.end}` : 'N/D'
        },
        { key: 'n_pairs', label: 'n', digits: 0 },
        { key: 'skill_rating', label: 'Calificación' },
        { key: 'rmse_psa_hpa', label: 'RMSE (hPa)', digits: 3 },
        { key: 'bias_psa_hpa', label: 'BIAS (hPa)', digits: 3, divergent: true },
        { key: 'corr_psa', label: 'r(P<sub>max</sub>)', digits: 3 },
        { key: 'corr_lat', label: 'r(Lat)', digits: 3 },
        { key: 'corr_lon', label: 'r(Lon)', digits: 3 },
        { key: 'dist_error_km', label: 'Error espacial (km)', digits: 1 },
        { key: 'willmott_d', label: 'Willmott d', digits: 3 },
        {
          key: 'category', label: 'Categoría',
          format: (value) => value === 'forecast_skill'
            ? 'Skill de pronóstico'
            : 'Concordancia climatológica'
        }
      ];
      this._renderTable('tablesValidationHost', columns, rows, {
        caption: 'Concordancia climatológica mensual metric-first (n=360) y skill de pronóstico por fecha exacta (n≥5). Los valores ausentes se muestran como N/D.',
        csvName: 'aps_validacion_estadistica.csv',
        defaultSortKey: 'category',
        defaultSortDir: 'asc'
      });
    }

    // ------------------------------------------------------------------
    // 7. Cobertura y calidad
    // ------------------------------------------------------------------
    renderCoverage() {
      const host = document.getElementById('tablesCoverageHost');
      if (!host) return;
      const metadata = this.store.getMetadata() || {};
      const coverage = metadata.coverage || {};
      const payloadMetadata = (this.payload && this.payload.metadata) ? this.payload.metadata : {};
      const rows = [
        { item: 'Versión de algoritmo', value: metadata.algorithm_version || payloadMetadata.algorithm_version || 'N/D' },
        { item: 'Normal OMM de referencia', value: metadata.wmo_baseline || '1994-2023' },
        { item: 'Método de agregación', value: metadata.aggregation_method || 'N/D' },
        { item: 'Ventana de suavizado diario', value: metadata.daily_smoothing_window_days ? `${metadata.daily_smoothing_window_days} días` : 'N/D' },
        { item: 'Inicio de cobertura', value: coverage.start_date || 'N/D' },
        { item: 'Fin de cobertura', value: coverage.end_date || 'N/D' },
        { item: 'Días con dato', value: isNum(coverage.n_days) ? String(coverage.n_days) : 'N/D' },
        { item: 'Meses con dato', value: isNum(coverage.n_months) ? String(coverage.n_months) : 'N/D' },
        { item: 'Último mes completo', value: coverage.last_complete_month || 'N/D' },
        { item: 'Brechas detectadas', value: isNum(coverage.missing_dates_count) ? String(coverage.missing_dates_count) : 'N/D' },
        { item: 'Ventana activa publicada', value: payloadMetadata.active_window
            ? `${payloadMetadata.active_window.start_date} → ${payloadMetadata.active_window.end_date} (${payloadMetadata.active_window.n_days} días)`
            : 'N/D' },
        { item: 'Fuente de normal OMM', value: payloadMetadata.climatology_period || '1994-2023' }
      ];
      const columns = [
        { key: 'item', label: 'Control' },
        { key: 'value', label: 'Valor' }
      ];
      this._renderTable('tablesCoverageHost', columns, rows, {
        caption: 'Trazabilidad del documento metric-first y de la ventana publicada.',
        csvName: 'aps_cobertura_calidad.csv',
        defaultSortKey: 'item',
        defaultSortDir: 'asc'
      });
    }
  }

  global.ReferenceTables = ReferenceTables;
})(typeof window !== 'undefined' ? window : globalThis);
