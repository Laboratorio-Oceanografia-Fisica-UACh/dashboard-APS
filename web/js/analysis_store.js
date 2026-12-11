/**
 * analysis_store.js
 * Carga y acceso seguro a data/aps_analysis.json (agregación metric-first).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * Reglas de degradación:
 *   - Si el documento no existe o su esquema es inválido, load() devuelve false
 *     y la interfaz debe mostrar "Análisis histórico no disponible" / "N/D".
 *   - Nunca se inventan series ni constantes de respaldo.
 */
(function (global) {
  'use strict';

  const DEFAULT_CANDIDATES = [
    'data/aps_analysis.json',
    '../data/processed/aps_analysis.json',
    './data/aps_analysis.json'
  ];

  class AnalysisStore {
    constructor(options = {}) {
      this.candidates = Array.isArray(options.candidates) && options.candidates.length
        ? options.candidates
        : DEFAULT_CANDIDATES;
      this.document = null;
      this.loaded = false;
      this.error = null;
      this._dailyIndexCache = new Map();
    }

    /** Descarga y valida el documento de análisis. */
    async load() {
      this.loaded = false;
      this.error = null;
      for (const path of this.candidates) {
        try {
          const response = await fetch(path);
          if (!response.ok) continue;
          const document = await response.json();
          if (!this._isValid(document)) {
            this.error = 'Esquema de aps_analysis.json inválido';
            continue;
          }
          this.document = document;
          this.loaded = true;
          this._dailyIndexCache.clear();
          return true;
        } catch (error) {
          this.error = error && error.message ? error.message : String(error);
        }
      }
      this.document = null;
      return false;
    }

    _isValid(document) {
      return Boolean(
        document &&
        document.metadata &&
        document.models &&
        typeof document.models === 'object' &&
        Object.keys(document.models).length > 0
      );
    }

    isAvailable() {
      return this.loaded && Boolean(this.document);
    }

    getMetadata() {
      return this.isAvailable() ? this.document.metadata : null;
    }

    getCoverage() {
      const metadata = this.getMetadata();
      return metadata && metadata.coverage ? metadata.coverage : null;
    }

    getModelIds() {
      if (!this.isAvailable()) return [];
      return Object.keys(this.document.models);
    }

    getModelAnalysis(modelId) {
      if (!this.isAvailable()) return null;
      return this.document.models[modelId] || null;
    }

    getDailyClimatology(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && model.daily_climatology_15d
        ? model.daily_climatology_15d
        : null;
    }

    _dailyIndex(modelId) {
      if (this._dailyIndexCache.has(modelId)) {
        return this._dailyIndexCache.get(modelId);
      }
      const daily = this.getDailyClimatology(modelId);
      const map = new Map();
      if (daily && Array.isArray(daily.mmdd)) {
        daily.mmdd.forEach((mmdd, index) => map.set(mmdd, index));
      }
      this._dailyIndexCache.set(modelId, map);
      return map;
    }

    /**
     * Devuelve { mean, std } de una métrica para un día MM-DD.
     * Retorna null si no hay cobertura.
     */
    getDailyMetric(modelId, mmdd, metric) {
      const daily = this.getDailyClimatology(modelId);
      if (!daily || typeof mmdd !== 'string') return null;
      const index = this._dailyIndex(modelId).get(mmdd);
      if (index === undefined) return null;
      const means = daily[`${metric}_mean`];
      const stds = daily[`${metric}_std`];
      if (!Array.isArray(means)) return null;
      const mean = Number(means[index]);
      if (!Number.isFinite(mean)) return null;
      const std = Array.isArray(stds) ? Number(stds[index]) : NaN;
      return {
        mean,
        std: Number.isFinite(std) ? std : null
      };
    }

    /** Serie de medias diarias climatológicas de una métrica. */
    getDailySeries(modelId, metric) {
      const daily = this.getDailyClimatology(modelId);
      if (!daily) return null;
      const means = daily[`${metric}_mean`];
      const stds = daily[`${metric}_std`];
      if (!Array.isArray(means) || !Array.isArray(daily.mmdd)) return null;
      return { mmdd: daily.mmdd, mean: means, std: stds };
    }

    getMonthlyClimatology(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && model.monthly_climatology
        ? model.monthly_climatology
        : null;
    }

    getMonthlySeries(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && Array.isArray(model.monthly_series)
        ? model.monthly_series
        : [];
    }

    getAnnualSeries(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && Array.isArray(model.annual_series)
        ? model.annual_series
        : [];
    }

    getTrends(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && model.trends_1994_last_full_year
        ? model.trends_1994_last_full_year
        : null;
    }

    getCorrelations(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && model.correlations ? model.correlations : null;
    }

    getExtremes(modelId) {
      const model = this.getModelAnalysis(modelId);
      return model && model.extremes ? model.extremes : null;
    }
  }

  global.AnalysisStore = AnalysisStore;
})(typeof window !== 'undefined' ? window : globalThis);
