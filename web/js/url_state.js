/**
 * url_state.js
 * Estado compartible del dashboard en la cadena de consulta.
 * Contrato:
 *   ?fecha=YYYY-MM-DD   fecha activa de los mapas
 *   ?roi=s,w,n,e        área de monitoreo (cuatro flotantes separados por coma)
 * Compatibilidad: se lee el hash heredado "#roi=s,w,n,e" y se migra a query.
 * Sin dependencias. Laboratorio de Oceanografía Física (LOFA) - UACh.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ApsUrlState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const ROI_PATTERN = /^-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?){3}$/;
  const LEGACY_ROI = /roi=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/;

  function isValidIsoDate(value) {
    const match = typeof value === 'string' ? ISO_DATE.exec(value) : null;
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1) return false;
    return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function toUrl(href) {
    try {
      return new URL(String(href || ''), 'http://localhost/');
    } catch (_error) {
      return null;
    }
  }

  /**
   * Lee el estado desde un href. Devuelve {} si no hay estado válido.
   */
  function read(href) {
    const url = toUrl(href);
    if (!url) return {};
    const state = {};

    const fecha = url.searchParams.get('fecha');
    if (isValidIsoDate(fecha)) state.fecha = fecha;

    let roi = url.searchParams.get('roi');
    if (!roi || !ROI_PATTERN.test(roi)) roi = null;
    if (!roi) {
      const legacy = String(url.hash || '').match(LEGACY_ROI);
      if (legacy) roi = legacy.slice(1).join(',');
    }
    if (roi) state.roi = roi;

    return state;
  }

  /**
   * Escribe un subconjunto del estado en el href y devuelve la URL relativa.
   * patch: { fecha?: string|null, roi?: string|null }
   * - null o '' elimina el parámetro.
   * - Escribir 'roi' elimina el hash heredado "#roi=...".
   */
  function write(href, patch) {
    const url = toUrl(href);
    if (!url) return String(href || '');
    const values = patch || {};

    if ('fecha' in values) {
      if (values.fecha) url.searchParams.set('fecha', String(values.fecha));
      else url.searchParams.delete('fecha');
    }

    if ('roi' in values) {
      if (values.roi) url.searchParams.set('roi', String(values.roi));
      else url.searchParams.delete('roi');
      url.hash = '';
    }

    return `${url.pathname}${url.search}${url.hash}`.replace(/%2C/gi, ',');
  }

  return { read, write, isValidIsoDate };
});
