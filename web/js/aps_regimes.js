/**
 * aps_regimes.js
 * Fuente única de clasificación de regímenes sinópticos del APS (V6.0).
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh)
 * Licencia: GNU AGPLv3
 *
 * Centraliza los umbrales de AGENTS.md §3.6 para que main.js, charts.js,
 * analysis_charts.js y tables.js no dupliquen la física:
 *   - D_nc < 300 km                       -> Simétrico Concéntrico
 *   - D_nc >= 300 km y 30° <= θ < 120°    -> Cuña Costera (Chile Central)
 *   - D_nc >= 300 km y 120° <= θ < 210°   -> Bloqueo Patagónico Austral
 *   - resto                               -> Elongación Oceánica
 */
(function (global) {
  'use strict';

  const REGIMES = Object.freeze({
    symmetric: {
      id: 'symmetric',
      label: 'Simétrico Concéntrico',
      short: 'Simétrico',
      badgeClass: 'badge-regime-symmetric',
      color: '#34d399'
    },
    coastal: {
      id: 'coastal',
      label: 'Cuña Costera (Chile Central)',
      short: 'Cuña Costera',
      badgeClass: 'badge-regime-coastal',
      color: '#fbbf24'
    },
    blocking: {
      id: 'blocking',
      label: 'Bloqueo Patagónico Austral',
      short: 'Bloqueo Patagónico',
      badgeClass: 'badge-regime-blocking',
      color: '#f87171'
    },
    oceanic: {
      id: 'oceanic',
      label: 'Elongación Oceánica',
      short: 'Elongación',
      badgeClass: 'badge-regime-oceanic',
      color: '#38bdf8'
    },
    unknown: {
      id: 'unknown',
      label: 'Sin datos',
      short: 'N/D',
      badgeClass: 'badge-regime-oceanic',
      color: '#94a3b8'
    }
  });

  const REGIME_ORDER = ['symmetric', 'coastal', 'blocking', 'oceanic'];

  /**
   * Clasifica el régimen sinóptico a partir de D_nc (km) y el acimut θ (°).
   * Devuelve la definición canónica del régimen.
   */
  function classifyRegime(distKm, azimuthDeg) {
    const distance = Number(distKm);
    if (!Number.isFinite(distance)) {
      return REGIMES.unknown;
    }
    if (distance < 300) {
      return REGIMES.symmetric;
    }
    const azimuth = Number(azimuthDeg);
    if (!Number.isFinite(azimuth)) {
      return REGIMES.unknown;
    }
    const normalized = ((azimuth % 360) + 360) % 360;
    if (normalized >= 30 && normalized < 120) {
      return REGIMES.coastal;
    }
    if (normalized >= 120 && normalized < 210) {
      return REGIMES.blocking;
    }
    return REGIMES.oceanic;
  }

  function getRegime(regimeId) {
    return REGIMES[regimeId] || REGIMES.unknown;
  }

  /** Formatea una latitud con signo sur. */
  function formatLatS(lat) {
    const value = Number(lat);
    if (!Number.isFinite(value)) return 'N/D';
    return `${Math.abs(value).toFixed(2)}°S`;
  }

  /** Formatea una longitud con signo oeste. */
  function formatLonW(lon) {
    const value = Number(lon);
    if (!Number.isFinite(value)) return 'N/D';
    return `${Math.abs(value).toFixed(2)}°W`;
  }

  /** Media circular de ángulos en grados: atan2(mean(sin), mean(cos)). */
  function circularMeanDeg(angles) {
    if (!Array.isArray(angles)) return null;
    let sinSum = 0;
    let cosSum = 0;
    let count = 0;
    angles.forEach((angle) => {
      const value = Number(angle);
      if (!Number.isFinite(value)) return;
      const radians = (value * Math.PI) / 180;
      sinSum += Math.sin(radians);
      cosSum += Math.cos(radians);
      count += 1;
    });
    if (count === 0) return null;
    const mean = Math.atan2(sinSum / count, cosSum / count);
    return ((mean * 180) / Math.PI + 360) % 360;
  }

  const ApsRegimes = {
    REGIMES,
    REGIME_ORDER,
    classifyRegime,
    getRegime,
    formatLatS,
    formatLonW,
    circularMeanDeg
  };

  global.ApsRegimes = ApsRegimes;
})(typeof window !== 'undefined' ? window : globalThis);
