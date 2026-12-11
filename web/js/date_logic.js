/**
 * date_logic.js
 * Lógica pura de calendario, cobertura temporal y resolución de fechas del
 * Observatorio del APS. Sin DOM, sin red y sin estado global.
 *
 * Reglas implementadas:
 *  - "Mes pasado" = mes calendario anterior a la fecha de consulta.
 *  - Aterrizaje por defecto = día 1 de ese mes, con retroceso al día
 *    disponible más cercano anterior (nunca salta hacia adelante).
 *  - Aviso de cobertura: solo se promete fecha de retorno cuando la corrida
 *    mensual del día 8 aún no ha ocurrido.
 *
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile
 * Licencia: GNU AGPLv3
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ApsDateLogic = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const ISO_MONTH = /^(\d{4})-(\d{2})$/;
  const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
  const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun',
    'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

  const pad2 = (value) => String(value).padStart(2, '0');
  const capitalize = (value) => (value ? value.charAt(0).toUpperCase() + value.slice(1) : value);

  function parseMonth(monthKey) {
    if (typeof monthKey !== 'string') return null;
    const match = ISO_MONTH.exec(monthKey);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) return null;
    return { year, month };
  }

  function daysInMonth(monthKey) {
    const parsed = parseMonth(monthKey);
    if (!parsed) return 0;
    return new Date(Date.UTC(parsed.year, parsed.month, 0)).getUTCDate();
  }

  function parseDate(iso) {
    if (typeof iso !== 'string') return null;
    const match = ISO_DATE.exec(iso);
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1) return null;
    if (day > daysInMonth(`${match[1]}-${match[2]}`)) return null;
    return { year, month, day };
  }

  function monthKeyOf(dateIso) {
    const parsed = parseDate(dateIso);
    return parsed ? `${parsed.year}-${pad2(parsed.month)}` : null;
  }

  function firstDayOfMonth(monthKey) {
    const parsed = parseMonth(monthKey);
    return parsed ? `${parsed.year}-${pad2(parsed.month)}-01` : null;
  }

  function previousMonthKey(monthKey) {
    const parsed = parseMonth(monthKey);
    if (!parsed) return null;
    if (parsed.month === 1) return `${parsed.year - 1}-12`;
    return `${parsed.year}-${pad2(parsed.month - 1)}`;
  }

  function todayIso(now) {
    const date = (now instanceof Date && !Number.isNaN(now.getTime())) ? now : new Date();
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function previousMonthKeyOfToday(now) {
    return previousMonthKey(monthKeyOf(todayIso(now)));
  }

  function normalizeDates(dates) {
    if (!Array.isArray(dates)) return [];
    return dates.filter((value) => parseDate(value)).slice().sort();
  }

  function datesInMonth(dates, monthKey) {
    if (!parseMonth(monthKey)) return [];
    return normalizeDates(dates).filter((date) => date.slice(0, 7) === monthKey);
  }

  function lastDateInMonth(dates, monthKey) {
    const list = datesInMonth(dates, monthKey);
    return list.length ? list[list.length - 1] : null;
  }

  function resolveBackward(dates, targetIso) {
    if (!parseDate(targetIso)) return null;
    const list = normalizeDates(dates);
    let best = null;
    for (let i = 0; i < list.length; i += 1) {
      if (list[i] <= targetIso) best = list[i];
      else break;
    }
    return best;
  }

  function resolveLanding(dates, now) {
    const list = normalizeDates(dates);
    if (!list.length) return { date: null, reason: 'empty' };
    const target = firstDayOfMonth(previousMonthKeyOfToday(now));
    const backward = resolveBackward(list, target);
    if (backward) {
      return { date: backward, reason: backward === target ? 'exact' : 'backward' };
    }
    return { date: list[0], reason: 'forward-fallback' };
  }

  function sameMonthLastYear(dateIso) {
    const parsed = parseDate(dateIso);
    if (!parsed || parsed.year <= 1) return null;
    const year = parsed.year - 1;
    const total = daysInMonth(`${year}-${pad2(parsed.month)}`);
    const day = Math.min(parsed.day, total);
    return `${year}-${pad2(parsed.month)}-${pad2(day)}`;
  }

  function era5RunForMonth(monthKey) {
    const parsed = parseMonth(monthKey);
    if (!parsed) return null;
    const isDecember = parsed.month === 12;
    const month = isDecember ? 1 : parsed.month + 1;
    const year = isDecember ? parsed.year + 1 : parsed.year;
    return `${year}-${pad2(month)}-08T12:00:00Z`;
  }

  function nextEra5Run(now) {
    const date = (now instanceof Date && !Number.isNaN(now.getTime())) ? now : new Date();
    const current = new Date(Date.UTC(
      date.getUTCFullYear(), date.getUTCMonth(), 8, 12, 0, 0, 0
    ));
    if (current.getTime() > date.getTime()) return current.toISOString();
    return new Date(Date.UTC(
      date.getUTCFullYear(), date.getUTCMonth() + 1, 8, 12, 0, 0, 0
    )).toISOString();
  }

  function formatMonthYearEs(monthKey) {
    const parsed = parseMonth(monthKey);
    return parsed ? `${MESES[parsed.month - 1]} ${parsed.year}` : null;
  }

  function formatMonthShortEs(monthKey) {
    const parsed = parseMonth(monthKey);
    return parsed ? `${MESES_CORTOS[parsed.month - 1]} ${parsed.year}` : null;
  }

  function formatDayMonthEs(isoInstant, options) {
    if (typeof isoInstant !== 'string' || isoInstant.length < 10) return null;
    const parsed = parseDate(isoInstant.slice(0, 10));
    if (!parsed) return null;
    const withYear = !!(options && options.withYear);
    const base = `${parsed.day} de ${MESES[parsed.month - 1]}`;
    return withYear ? `${base} de ${parsed.year}` : base;
  }

  /**
   * Construye el aviso de cobertura del mes activo.
   * Devuelve null cuando el mes está completo (no se muestra aviso).
   * kinds: 'pending' | 'overdue' | 'gap' | 'empty'
   */
  function buildCoverageNotice(options) {
    const activeDate = options && options.activeDate;
    const parsed = parseDate(activeDate);
    if (!parsed) return null;

    const monthKey = monthKeyOf(activeDate);
    const monthDates = datesInMonth(options.era5Dates, monthKey);
    const published = monthDates.length;
    const total = daysInMonth(monthKey);
    if (published >= total) return null;

    const monthLabel = formatMonthYearEs(monthKey);
    const previousKey = previousMonthKeyOfToday(options.now);
    const short = `${formatMonthShortEs(monthKey)} · ${published}/${total} días`;
    const runIso = era5RunForMonth(monthKey);
    const runParsed = parseDate(runIso.slice(0, 10));
    const runLabel = formatDayMonthEs(runIso, { withYear: runParsed.year !== parsed.year });
    const now = (options.now instanceof Date && !Number.isNaN(options.now.getTime()))
      ? options.now
      : new Date();

    if (monthKey < previousKey) {
      if (published === 0) {
        return { kind: 'empty', full: `${capitalize(monthLabel)} no tiene días publicados.`, short };
      }
      return { kind: 'gap', full: `${capitalize(monthLabel)}: ${published} de ${total} días publicados.`, short };
    }

    if (published === 0) {
      return {
        kind: 'pending',
        full: `${capitalize(monthLabel)} aún no está publicado. El reanálisis ERA5 se actualiza el día 8 a las 12:00 UTC. Vuelva el día ${runLabel} para ver ${MESES[parsed.month - 1]} completo.`,
        short: `${short} · actualización ${runParsed.day} ${MESES_CORTOS[runParsed.month - 1]}`
      };
    }

    if (now.getTime() < Date.parse(runIso)) {
      return {
        kind: 'pending',
        full: `${capitalize(monthLabel)} tiene ${published} de ${total} días. El reanálisis ERA5 se actualiza el día 8 a las 12:00 UTC. Vuelva el día ${runLabel} para ver ${MESES[parsed.month - 1]} completo.`,
        short: `${short} · actualización ${runParsed.day} ${MESES_CORTOS[runParsed.month - 1]}`
      };
    }

    return {
      kind: 'overdue',
      full: `${capitalize(monthLabel)} tiene ${published} de ${total} días. La actualización del día ${runLabel} está pendiente.`,
      short
    };
  }

  /**
   * Resuelve los tres accesos rápidos de periodo.
   * Cada elemento devuelve { id, label, date|null }.
   */
  function buildPresets(options) {
    const now = (options.now instanceof Date && !Number.isNaN(options.now.getTime()))
      ? options.now
      : new Date();
    const previousKey = previousMonthKeyOfToday(now);
    const previousEnd = lastDateInMonth(options.era5Dates, previousKey);
    const yearAgoTarget = options.activeDate ? sameMonthLastYear(options.activeDate) : null;
    const yearAgo = yearAgoTarget ? resolveBackward(options.dates, yearAgoTarget) : null;
    const gfsDates = normalizeDates(options.gfsDates);
    return [
      { id: 'prev-month-end', label: 'Fin de mes pasado', date: previousEnd },
      { id: 'same-month-last-year', label: 'Mismo mes, año anterior', date: yearAgo },
      { id: 'forecast', label: 'Pronóstico', date: gfsDates.length ? gfsDates[gfsDates.length - 1] : null }
    ];
  }

  /**
   * Sello de estado del campo mostrado.
   * Devuelve { kind: 'analysis'|'forecast', text, title }.
   *
   * Contrato temporal explícito:
   *  - ERA5: media diaria de 24 h (filtra la variabilidad subdiurna).
   *  - GFS: campo sinóptico instantáneo en la hora de pronóstico +Xh.
   */
  function buildStatusSeal(options) {
    const date = options && options.date;
    const parsed = parseDate(date);
    const label = (options && options.modelLabel) || (options && options.isForecast ? 'GFS' : 'ERA5');
    const dateLabel = parsed
      ? `${parsed.day} ${MESES_CORTOS[parsed.month - 1]} ${parsed.year}`
      : '--';
    if (options && options.isForecast) {
      const hourLabel = Number.isInteger(options.forecastHour) ? `+${options.forecastHour}h` : '';
      return {
        kind: 'forecast',
        text: [label, 'Instantáneo', hourLabel, dateLabel].filter(Boolean).join(' · '),
        title: 'GFS: campo sinóptico instantáneo en la hora de pronóstico ' +
          (hourLabel || '+Xh') + '. No es un promedio diario.'
      };
    }
    return {
      kind: 'analysis',
      text: `${label} · Media diaria (24 h) · ${dateLabel}`,
      title: 'ERA5: promedio de 24 h que filtra la variabilidad subdiurna y ' +
        'resume el estado sinóptico diario del anticiclón.'
    };
  }

  return {
    parseDate,
    parseMonth,
    daysInMonth,
    monthKeyOf,
    firstDayOfMonth,
    previousMonthKey,
    todayIso,
    previousMonthKeyOfToday,
    normalizeDates,
    datesInMonth,
    lastDateInMonth,
    resolveBackward,
    resolveLanding,
    sameMonthLastYear,
    era5RunForMonth,
    nextEra5Run,
    formatMonthYearEs,
    formatMonthShortEs,
    formatDayMonthEs,
    buildCoverageNotice,
    buildPresets,
    buildStatusSeal
  };
});
