/**
 * main.js
 * Orquestador principal del Dashboard del Anticiclón del Pacífico Sur (APS)
 * Implementa Fase V2: modales desacoplados de KPIs, selector de modelo en foco,
 * climatología diaria DOY sin valores fijos, barra de tiempo dinámica de mapas
 * y sincronización bidireccional con series de tiempo.
 * Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile
 */

document.addEventListener('DOMContentLoaded', async () => {
  console.log('🌊 Inicializando Observatorio Científico del APS (LOFA UACh - Fase V2)...');

  let chartsInstance = null;
  let mapsInstance = null;
  let rawData = null;
  let timelineDates = [];
  let currentDateIndex = 0;
  let isPlaying = false;
  let playInterval = null;
  let focusedModelId = 'era5_reanalysis';
  let gridStore = null;
  let mapRequestToken = 0;
  let roiPanel = null;
  let analysisStore = null;
  let analysisCharts = null;
  let referenceTables = null;
  let surface3d = null;

  // 1. Instanciar Selector de Modelos y Mapas
  const modelSelector = new ModelSelector((selectedModelIds) => {
    console.log('[MODELOS] Selección actualizada:', selectedModelIds);
    if (chartsInstance) {
      chartsInstance.updateCharts();
    }
    updateKpis();
    updateMapForCurrentDate();
  });

  mapsInstance = new DashboardMaps();
  gridStore = new GridStore({ baseUrl: 'data/grids/' });

  roiPanel = new RoiPanel({
    getField: () => (mapsInstance ? mapsInstance.getRoiField() : null),
    onBoundsApplied: (bounds) => {
      if (mapsInstance) mapsInstance.setRoiBounds(bounds, { notify: false });
    },
    // Resumen compacto flotante junto a la caja seleccionada. La sección
    // inferior conserva el desglose completo.
    onStats: (resumen) => {
      if (mapsInstance) mapsInstance.renderRoiBadge(resumen);
    }
  });
  mapsInstance.onRoiChange = (bounds) => {
    if (roiPanel) roiPanel.setBounds(bounds);
  };

  // 2. Instanciar Gráficos con callback de clic para sincronización con mapas
  chartsInstance = new DashboardCharts(modelSelector, (selectedDate) => {
    syncTimelineToDate(selectedDate);
  });

  // 3. Cargar Datos del Pipeline (JSON) y el análisis metric-first
  analysisStore = new AnalysisStore();
  const analysisPromise = analysisStore.load();

  try {
    rawData = await loadData();
    if (!rawData || !rawData.models) {
      throw new Error('Estructura de datos incompleta');
    }
    await analysisPromise;

    // Configurar modelos en el selector
    modelSelector.setModels(rawData.models);
    chartsInstance.setData(rawData.models);
    chartsInstance.setDomain(rawData.metadata && rawData.metadata.domain);
    chartsInstance.setAnalysisStore(analysisStore);

    analysisCharts = new AnalysisCharts(analysisStore, {
      data: rawData,
      onDateSelected: (dateStr) => syncTimelineToDate(dateStr)
    });
    referenceTables = new ReferenceTables(analysisStore, {
      data: rawData,
      onDateSelected: (dateStr) => syncTimelineToDate(dateStr)
    });

    // Bloque C · Relieve Barométrico 3D. Se inicializa perezosamente con
    // IntersectionObserver y solo LEE rejillas publicadas y métricas oficiales
    // del payload: nunca calcula métricas científicas por su cuenta.
    if (typeof ApsSurface3D !== 'undefined') {
      surface3d = new ApsSurface3D({
        gridStore,
        elementId: 'surface3dChart',
        sectionId: 'surface3dSection',
        // El comparador A/B usa siempre ERA5, sea cual sea el modelo activo.
        getModelById: (id) => Object.values(rawData.models)
          .find((model) => model && model.id === id) || null
      });
    }

    // Extraer lista temporal unificada de fechas para el timeline
    initTimelineDates();

    // Inicializar selector de Modelo en Foco
    initModelFocusSelector();

    // Inicializar barra de reproducción y control de tiempo de mapas
    initTimelineController();

    // Inicializar todos los modales científicos individuales
    initScienceModals(rawData);

    // Aterrizaje por defecto: primer día del mes calendario anterior.
    // Prioridad: ?fecha= válida en la URL > resolución determinista con
    // retroceso al día disponible anterior > último día del timeline.
    const urlLanding = (typeof ApsUrlState !== 'undefined')
      ? ApsUrlState.read(window.location.href).fecha
      : null;
    const landing = (urlLanding && timelineDates.includes(urlLanding))
      ? { date: urlLanding, reason: 'url' }
      : (typeof ApsDateLogic !== 'undefined'
        ? ApsDateLogic.resolveLanding(timelineDates, new Date())
        : { date: timelineDates[timelineDates.length - 1], reason: 'fallback' });
    const initialDate = landing.date || timelineDates[timelineDates.length - 1];
    console.info(`[TIEMPO] Aterrizaje en ${initialDate} (${landing.reason})`);
    syncTimelineToDate(initialDate);

    const initialYear = Number(String(initialDate).slice(0, 4));
    if (analysisCharts) analysisCharts.setSelectedYear(initialYear);
    if (referenceTables) referenceTables.setSelectedYear(initialYear);

  } catch (error) {
    console.error('[ERROR] Error cargando los datos del APS:', error);
    showDataLoadError();
  }

  // =========================================================================
  // GESTIÓN TEMPORAL (TIMELINE SLIDER & REPRODUCTOR SINÓPTICO)
  // =========================================================================

  function initTimelineDates() {
    const primaryModel = rawData.models['ERA5 Reanálisis'] || Object.values(rawData.models)[0];
    const gfsModel = rawData.models['NOAA GFS Pronóstico'] || Object.values(rawData.models).find(m => m.id === 'noaa_gfs_forecast');

    const datesSet = new Set();
    if (primaryModel && primaryModel.dates) {
      primaryModel.dates.forEach(d => datesSet.add(d));
    }
    if (gfsModel && gfsModel.dates) {
      gfsModel.dates.forEach(d => datesSet.add(d));
    }

    if (datesSet.size > 0) {
      timelineDates = Array.from(datesSet).sort();
    } else {
      timelineDates = [new Date().toISOString().split('T')[0]];
    }
    currentDateIndex = timelineDates.length - 1;
  }

  // -------------------------------------------------------------------------
  // ATERRIZAJE TEMPORAL, PRESETS, SELLO Y AVISO DE COBERTURA (v5.5)
  // -------------------------------------------------------------------------

  function getEra5Model() {
    if (!rawData || !rawData.models) return null;
    return rawData.models['ERA5 Reanálisis'] ||
      Object.values(rawData.models).find((model) => model && model.id === 'era5_reanalysis') ||
      null;
  }

  function getGfsModel() {
    if (!rawData || !rawData.models) return null;
    return rawData.models['NOAA GFS Pronóstico'] ||
      Object.values(rawData.models).find((model) => model && model.id === 'noaa_gfs_forecast') ||
      null;
  }

  function getEra5Dates() {
    const model = getEra5Model();
    return (model && Array.isArray(model.dates)) ? model.dates : [];
  }

  function getGfsDates() {
    const model = getGfsModel();
    return (model && Array.isArray(model.dates)) ? model.dates : [];
  }

  function getGridManifestEntry(modelId, date) {
    if (!gridStore || !gridStore.manifest || !gridStore.manifest.grids) return null;
    const entries = gridStore.manifest.grids[modelId];
    return (entries && entries[date]) || null;
  }

  /**
   * Modelo que alimenta los mapas y el relieve 3D para una fecha dada.
   * Dentro de la ventana de pronóstico manda GFS; fuera de ella, el modelo en
   * foco (con retroceso a ERA5 cuando el foco es el ensamble multimodelo).
   */
  function resolveTargetModel(dateStr) {
    if (!rawData || !rawData.models) return null;
    const gfsModel = getGfsModel();
    const isForecast = !!(gfsModel && gfsModel.dates && gfsModel.dates.includes(dateStr));
    if (isForecast && gfsModel) return gfsModel;

    const focused = Object.values(rawData.models).find(
      (model) => model && model.id === focusedModelId
    );
    if (!focused || focusedModelId === 'ensemble') {
      return getEra5Model() || Object.values(rawData.models)[0];
    }
    return focused;
  }

  /**
   * Sincroniza el Bloque C con la fecha, el modelo y la rejilla ya resuelta.
   * Se invoca desde updateMapForCurrentDate para reutilizar la misma descarga.
   */
  function syncSurface3d(dateStr, model, grid) {
    if (!surface3d) return;
    surface3d.setContext({ date: dateStr, model, grid });
  }

  function updateTimelinePresets() {
    if (typeof ApsDateLogic === 'undefined') return;
    const activeDate = timelineDates[currentDateIndex] || null;
    const presets = ApsDateLogic.buildPresets({
      dates: timelineDates,
      era5Dates: getEra5Dates(),
      gfsDates: getGfsDates(),
      activeDate,
      now: new Date()
    });
    presets.forEach((preset) => {
      const button = document.querySelector(`.btn-preset[data-preset="${preset.id}"]`);
      if (!button) return;
      if (preset.date) {
        button.dataset.targetDate = preset.date;
        button.disabled = false;
        button.title = `Ir a ${preset.date}`;
      } else {
        delete button.dataset.targetDate;
        button.disabled = true;
        button.title = 'Sin cobertura para este periodo';
      }
      button.classList.toggle('active', !!preset.date && preset.date === activeDate);
    });
  }

  function updateStatusSeal(dateStr, isForecast, forecastHour, model) {
    if (typeof ApsDateLogic === 'undefined') return;
    const modelLabel = isForecast
      ? 'GFS'
      : (model && model.id === 'era5_reanalysis' ? 'ERA5' : (model && model.name) || 'ERA5');
    const seal = ApsDateLogic.buildStatusSeal({
      isForecast,
      forecastHour,
      date: dateStr,
      modelLabel
    });
    ['pressureStatusSeal', 'anomalyStatusSeal'].forEach((elementId) => {
      const element = document.getElementById(elementId);
      if (!element) return;
      element.textContent = seal.text;
      element.dataset.kind = seal.kind;
      // El tooltip explicita el contrato temporal de la fuente (24 h vs +Xh).
      if (seal.title) element.title = seal.title;
      element.hidden = !dateStr;
    });
  }

  function updateCoverageNotice(activeDate) {
    if (typeof ApsDateLogic === 'undefined') return;
    const notice = document.getElementById('dataCoverageNotice');
    if (!notice) return;
    const content = ApsDateLogic.buildCoverageNotice({
      activeDate,
      era5Dates: getEra5Dates(),
      now: new Date()
    });
    if (!content) {
      notice.hidden = true;
      notice.removeAttribute('data-kind');
      return;
    }
    const full = notice.querySelector('.notice-full');
    const short = notice.querySelector('.notice-short');
    if (full) full.textContent = content.full;
    if (short) short.textContent = content.short;
    notice.dataset.kind = content.kind;
    notice.hidden = false;
  }

  function updateUrlDate(dateStr) {
    if (!dateStr || typeof ApsUrlState === 'undefined') return;
    try {
      const next = ApsUrlState.write(window.location.href, { fecha: dateStr });
      window.history.replaceState(null, '', next);
    } catch (error) {
      console.warn('[URL] No se pudo actualizar ?fecha en la URL:', error);
    }
  }

  function initTimelineController() {
    const slider = document.getElementById('timelineSlider');
    const datePicker = document.getElementById('timelineDatePicker');
    const activeDateLabel = document.getElementById('timelineActiveDate');

    if (slider) {
      slider.min = 0;
      slider.max = timelineDates.length - 1;
      slider.value = currentDateIndex;

      slider.addEventListener('input', (e) => {
        currentDateIndex = parseInt(e.target.value, 10);
        onDateChanged();
      });
    }

    if (datePicker && timelineDates.length > 0) {
      datePicker.min = timelineDates[0];
      datePicker.max = timelineDates[timelineDates.length - 1];
      datePicker.value = timelineDates[currentDateIndex];

      datePicker.addEventListener('change', (e) => {
        syncTimelineToDate(e.target.value);
      });
    }

    // Botones de paso de tiempo
    const btnFirst = document.getElementById('timeBtnFirst');
    const btnPrev = document.getElementById('timeBtnPrev');
    const btnPlay = document.getElementById('timeBtnPlay');
    const btnNext = document.getElementById('timeBtnNext');
    const btnLast = document.getElementById('timeBtnLast');

    if (btnFirst) btnFirst.addEventListener('click', () => setDateByIndex(0));
    if (btnPrev) btnPrev.addEventListener('click', () => setDateByIndex(currentDateIndex - 1));
    if (btnNext) btnNext.addEventListener('click', () => setDateByIndex(currentDateIndex + 1));
    if (btnLast) btnLast.addEventListener('click', () => setDateByIndex(timelineDates.length - 1));

    if (btnPlay) {
      btnPlay.addEventListener('click', () => {
        togglePlayPause(btnPlay);
      });
    }

    // Presets de periodo: el destino real lo resuelve updateTimelinePresets()
    // y viaja en data-target-date. Un botón deshabilitado no navega.
    document.querySelectorAll('.btn-preset').forEach((button) => {
      button.addEventListener('click', () => {
        if (button.disabled) return;
        const target = button.dataset.targetDate;
        if (target) syncTimelineToDate(target);
      });
    });

    // Teclas de flecha izquierda/derecha para navegar en el tiempo si no se escribe en un input
    document.addEventListener('keydown', (e) => {
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      if (e.key === 'ArrowLeft') {
        setDateByIndex(currentDateIndex - 1);
      } else if (e.key === 'ArrowRight') {
        setDateByIndex(currentDateIndex + 1);
      } else if (e.key === ' ') {
        if (btnPlay) {
          e.preventDefault();
          togglePlayPause(btnPlay);
        }
      }
    });
  }

  function togglePlayPause(playBtn) {
    isPlaying = !isPlaying;
    if (isPlaying) {
      playBtn.textContent = '⏸ Pausa';
      playBtn.classList.add('playing');
      playInterval = setInterval(() => {
        if (currentDateIndex >= timelineDates.length - 1) {
          setDateByIndex(0);
        } else {
          setDateByIndex(currentDateIndex + 1);
        }
      }, 350);
    } else {
      playBtn.textContent = '▶ Play';
      playBtn.classList.remove('playing');
      if (playInterval) {
        clearInterval(playInterval);
        playInterval = null;
      }
    }
  }

  function setDateByIndex(index) {
    if (timelineDates.length === 0) return;
    currentDateIndex = Math.max(0, Math.min(timelineDates.length - 1, index));
    const slider = document.getElementById('timelineSlider');
    if (slider) slider.value = currentDateIndex;
    onDateChanged();
  }

  function syncTimelineToDate(dateStr) {
    if (!dateStr || timelineDates.length === 0) return;
    let idx = timelineDates.indexOf(dateStr);
    if (idx === -1) {
      // Buscar la fecha más cercana disponible
      idx = timelineDates.findIndex(d => d >= dateStr);
      if (idx === -1) idx = timelineDates.length - 1;
    }
    setDateByIndex(idx);
  }

  function onDateChanged() {
    const activeDate = timelineDates[currentDateIndex];
    const activeDateLabel = document.getElementById('timelineActiveDate');
    const datePicker = document.getElementById('timelineDatePicker');

    const gfsModel = getGfsModel();
    const isForecast = !!(gfsModel && gfsModel.dates && gfsModel.dates.includes(activeDate));

    if (activeDateLabel) {
      if (isForecast) {
        const fcIdx = gfsModel.dates.indexOf(activeDate);
        // La hora real vive en el manifiesto de rejillas (forecast_hour).
        // fcIdx * 24 solo se usa como respaldo si el manifiesto aún no cargó.
        const manifestEntry = getGridManifestEntry('noaa_gfs_forecast', activeDate);
        const hours = (manifestEntry && Number.isInteger(manifestEntry.forecast_hour))
          ? manifestEntry.forecast_hour
          : fcIdx * 24;
        activeDateLabel.innerHTML = `${activeDate} <span class="timeline-forecast-badge">🛰️ GFS +${hours}h</span>`;
        activeDateLabel.title =
          `GFS: campo sinóptico instantáneo en +${hours}h. No es un promedio diario.`;
      } else {
        activeDateLabel.textContent = activeDate;
        activeDateLabel.title =
          'ERA5: media diaria de 24 h que filtra la variabilidad subdiurna.';
      }
    }
    if (datePicker) datePicker.value = activeDate;

    updateKpis();
    if (chartsInstance) chartsInstance.setActiveDate(activeDate);
    updateMapForCurrentDate();
    updateTimelinePresets();
    updateCoverageNotice(activeDate);
    updateUrlDate(activeDate);

    const activeYear = Number(String(activeDate).slice(0, 4));
    if (analysisCharts) analysisCharts.setSelectedYear(activeYear);
    if (referenceTables) referenceTables.setSelectedYear(activeYear);
  }

  // =========================================================================
  // GESTIÓN DEL MODELO EN FOCO Y TARJETAS KPI (SECCIÓN 3 PLAN V2)
  // =========================================================================

  function initModelFocusSelector() {
    const select = document.getElementById('kpiModelSelect');
    if (!select) return;

    select.innerHTML = '';

    // Modelos individuales disponibles
    for (const model of Object.values(rawData.models)) {
      const opt = document.createElement('option');
      opt.value = model.id;
      opt.textContent = model.name;
      if (model.id === 'era5_reanalysis') opt.selected = true;
      select.appendChild(opt);
    }

    // Opción de Ensamble Multimodelo
    const optEnsemble = document.createElement('option');
    optEnsemble.value = 'ensemble';
    optEnsemble.textContent = '🌟 Ensamble Multimodelo (Media ± σ)';
    select.appendChild(optEnsemble);

    select.addEventListener('change', (e) => {
      focusedModelId = e.target.value;
      updateKpiFocusHint();
      updateKpis();
      updateMapForCurrentDate();
      if (focusedModelId !== 'ensemble') {
        if (analysisCharts) analysisCharts.setActiveModel(focusedModelId);
        if (referenceTables) referenceTables.setActiveModel(focusedModelId);
      }
    });

    updateKpiFocusHint();
  }

  function updateKpiFocusHint() {
    const hint = document.getElementById('kpiFocusHint');
    if (!hint) return;
    if (focusedModelId === 'ensemble') {
      hint.textContent = 'Mostrando media sinóptica y dispersión estándar (σ) entre modelos activos';
    } else {
      const model = Object.values(rawData.models).find(m => m.id === focusedModelId);
      if (model) {
        hint.textContent = `Mostrando valores calculados para: ${model.name}`;
      }
    }
  }

  /**
   * Obtiene la normal diaria de P_max para la anomalía de la tarjeta KPI.
   *
   * Fuente prioritaria: climatología diaria metric-first suavizada a 15 días
   * (aps_analysis.json). Respaldo: climatology_series.json (interpolación DOY
   * de las 12 medias mensuales) solo si el análisis metric-first no está
   * disponible. Nunca se usan constantes sintéticas.
   */
  function getClimatologyForDate(dateStr) {
    if (analysisStore && analysisStore.isAvailable() && dateStr) {
      const focusedModel = Object.values(rawData.models).find(
        (model) => model && model.id === focusedModelId
      );
      const focusedAnalysis = focusedModel
        ? analysisStore.getModelAnalysis(focusedModel.id)
        : null;
      const modelId = focusedAnalysis && !focusedAnalysis.is_forecast
        ? focusedModel.id
        : 'era5_reanalysis';
      const daily = analysisStore.getDailyMetric(modelId, String(dateStr).slice(5), 'p_max_fit');
      if (daily && Number.isFinite(daily.mean)) {
        return daily.mean;
      }
    }

    // La serie separada se reinserta bajo la clave canónica; el id queda como
    // respaldo por si el nombre visible cambia en el futuro.
    const climModel = rawData.models['Climatología Normal OMM'] ||
      Object.values(rawData.models).find(
        m => m && m.id === 'wmo_climatology_1994_2023'
      );
    if (!climModel ||
        !Array.isArray(climModel.dates) ||
        !Array.isArray(climModel.p_max_fit)) {
      return null;
    }

    let idx = climModel.dates.indexOf(dateStr);
    if (idx === -1) {
      // Búsqueda por día y mes (MM-DD) sobre la Normal OMM 1994-2023.
      const mmdd = String(dateStr).slice(5);
      for (let i = climModel.dates.length - 1; i >= 0; i--) {
        if (climModel.dates[i].slice(5) === mmdd) {
          idx = i;
          break;
        }
      }
    }
    if (idx === -1) return null;

    const value = Number(climModel.p_max_fit[idx]);
    return Number.isFinite(value) ? value : null;
  }

  function updateKpis() {
    if (!rawData || !rawData.models || timelineDates.length === 0) return;

    const activeDate = timelineDates[currentDateIndex];
    const kpiPressure = document.getElementById('kpiPressure');
    const kpiAnomaly = document.getElementById('kpiAnomaly');
    const kpiPosition = document.getElementById('kpiPosition');
    const kpiCentroid = document.getElementById('kpiCentroid');
    const kpiArea = document.getElementById('kpiArea');
    const kpiVolume = document.getElementById('kpiVolume');
    const kpiDecoupling = document.getElementById('kpiDecoupling');
    const kpiDecouplingBadge = document.getElementById('kpiDecouplingBadge');

    const climBaseline = getClimatologyForDate(activeDate);

    // Obtener modelo enfocado
    const model = Object.values(rawData.models).find(m => m.id === focusedModelId) ||
                  rawData.models['ERA5 Reanálisis'] ||
                  Object.values(rawData.models)[0];

    if (model) {
      const dIdx = model.dates.indexOf(activeDate);

      let p = null;
      let latCore = null;
      let lonCore = null;
      let latCent = null;
      let lonCent = null;
      let area1020 = null;
      let vol = null;
      let hEff = null;
      let distDec = null;
      let azimuth = null;

      if (dIdx !== -1) {
        p = model.p_max_fit ? model.p_max_fit[dIdx] : model.pressure_psa[dIdx];
        latCore = model.lat_core ? model.lat_core[dIdx] : model.lat[dIdx];
        lonCore = model.lon_core ? model.lon_core[dIdx] : model.lon[dIdx];
        latCent = model.lat_centroid ? model.lat_centroid[dIdx] : null;
        lonCent = model.lon_centroid ? model.lon_centroid[dIdx] : null;
        area1020 = model.area_1020 ? model.area_1020[dIdx] : null;
        vol = model.vol_integral ? model.vol_integral[dIdx] : null;
        hEff = model.h_eff != null ? Number(model.h_eff[dIdx]) : null;
        distDec = model.dist_decoupling_km != null ? Number(model.dist_decoupling_km[dIdx]) : null;
        azimuth = model.azimuth_deg != null ? Number(model.azimuth_deg[dIdx]) : null;
      }

      const anom = (p !== null && climBaseline !== null)
        ? (p - climBaseline)
        : null;

      // KPI 1: Presión Central
      if (kpiPressure) {
        kpiPressure.innerHTML = p !== null
          ? `${p.toFixed(2)} <small>hPa</small>`
          : 'N/D <small>hPa</small>';
      }
      if (kpiAnomaly) {
        if (anom === null) {
          kpiAnomaly.innerHTML = 'Anomalía OMM (métrica diaria): <strong>N/D</strong>';
        } else {
          const sign = anom >= 0 ? '+' : '';
          kpiAnomaly.innerHTML = `Anomalía OMM (métrica diaria): <strong style="color: ${anom >= 0 ? '#fbbf24' : '#38bdf8'};">${sign}${anom.toFixed(2)} hPa</strong>`;
        }
      }

      // KPI 2: Par Dinámico
      if (kpiPosition) {
        kpiPosition.textContent = (latCore !== null && lonCore !== null)
          ? `Núcleo (+): ${Math.abs(latCore).toFixed(2)}°S, ${Math.abs(lonCore).toFixed(2)}°W`
          : 'Núcleo (+): N/D';
      }
      if (kpiCentroid) {
        kpiCentroid.textContent = (latCent !== null && lonCent !== null)
          ? `Centroide (◇): ${Math.abs(latCent).toFixed(2)}°S, ${Math.abs(lonCent).toFixed(2)}°W`
          : 'Centroide: N/D';
      }

      // KPI 3: Extensión y Masa
      if (kpiArea) kpiArea.innerHTML = area1020 !== null ? `${area1020.toFixed(2)} <small>M km²</small>` : '-- <small>M km²</small>';
      if (kpiVolume) {
        kpiVolume.textContent = vol !== null ?
          `Volumen: ${vol.toFixed(1)} hPa·M km² (H̄: ${Number.isFinite(hEff) ? hEff.toFixed(2) : '--'} hPa)` :
          'Volumen: -- hPa·M km²';
      }

      // KPI 4: Desacople Morfológico
      if (kpiDecoupling) {
        kpiDecoupling.textContent = distDec !== null ? `${distDec.toFixed(1)} km (${Number.isFinite(azimuth) ? azimuth.toFixed(1) : '--'}°)` : '-- km';
      }
      if (kpiDecouplingBadge) {
        if (distDec !== null) {
          const regime = (typeof ApsRegimes !== 'undefined')
            ? ApsRegimes.classifyRegime(distDec, azimuth)
            : { badgeClass: 'badge-regime-oceanic', label: 'Sin datos' };
          kpiDecouplingBadge.innerHTML = `<span class="${regime.badgeClass}">${regime.label}</span>`;
        } else {
          kpiDecouplingBadge.innerHTML = '<span class="badge-regime-oceanic">Sin datos</span>';
        }
      }
    }
  }

  async function updateMapForCurrentDate() {
    if (!mapsInstance || !rawData || timelineDates.length === 0) return;

    const activeDate = timelineDates[currentDateIndex];
    const gfsModel = getGfsModel();
    const isForecast = !!(gfsModel && gfsModel.dates && gfsModel.dates.includes(activeDate));
    const targetModel = resolveTargetModel(activeDate);

    let latCore = null;
    let lonCore = null;
    let latCent = null;
    let lonCent = null;
    let p = null;
    let distDec = null;
    let azimuth = null;
    let area1020 = null;
    let vol = null;

    if (targetModel && targetModel.dates) {
      const dIdx = targetModel.dates.indexOf(activeDate);
      if (dIdx !== -1) {
        latCore = targetModel.lat_core ? targetModel.lat_core[dIdx] : targetModel.lat[dIdx];
        lonCore = targetModel.lon_core ? targetModel.lon_core[dIdx] : targetModel.lon[dIdx];
        latCent = targetModel.lat_centroid ? targetModel.lat_centroid[dIdx] : null;
        lonCent = targetModel.lon_centroid ? targetModel.lon_centroid[dIdx] : null;
        p = targetModel.p_max_fit ? targetModel.p_max_fit[dIdx] : targetModel.pressure_psa[dIdx];
        distDec = targetModel.dist_decoupling_km ? targetModel.dist_decoupling_km[dIdx] : null;
        azimuth = targetModel.azimuth_deg ? targetModel.azimuth_deg[dIdx] : null;
        area1020 = targetModel.area_1020 ? targetModel.area_1020[dIdx] : null;
        vol = targetModel.vol_integral ? targetModel.vol_integral[dIdx] : null;
      }
    }

    const extraMetrics = {
      dist_decoupling_km: distDec,
      azimuth_deg: azimuth,
      area_1020: area1020,
      vol_integral: vol
    };

    const modelId = targetModel && targetModel.id ? targetModel.id : null;
    const requestToken = ++mapRequestToken;

    let spatialGrid = null;
    if (modelId && gridStore) {
      try {
        spatialGrid = await gridStore.getGrid(modelId, activeDate);
      } catch (error) {
        console.warn(`[GRID] ${error.message}`);
      }
    }

    // Descarta respuestas obsoletas si el usuario movió el slider mientras cargaba.
    if (requestToken !== mapRequestToken) return;

    // Sello de estado: análisis ERA5 vs pronóstico GFS. La hora se toma del
    // documento de rejilla ya cargado, nunca de la posición en el slider.
    const forecastHour = (spatialGrid && Number.isInteger(spatialGrid.forecast_hour))
      ? spatialGrid.forecast_hour
      : null;
    updateStatusSeal(activeDate, isForecast, forecastHour, targetModel);

    // Bloque C: misma fecha, mismo modelo y MISMA rejilla ya descargada.
    syncSurface3d(activeDate, targetModel, spatialGrid);

    // Cada mapa se renderiza de forma aislada: un fallo en el mapa de presión
    // no debe impedir que se dibuje el mapa de anomalías.
    try {
      mapsInstance.updatePressureMap(
        latCore, lonCore, p, latCent, lonCent,
        activeDate, isForecast, spatialGrid, extraMetrics, modelId
      );
    } catch (error) {
      console.error('[MAPA PRESIÓN] Error al renderizar el Par Dinámico:', error);
    }

    try {
      mapsInstance.updateAnomalyMap(
        spatialGrid, latCore, lonCore, p, activeDate, modelId
      );
    } catch (error) {
      console.error('[MAPA ANOMALÍAS] Error al renderizar el campo de anomalías:', error);
    }

    if (roiPanel) {
      roiPanel.refresh();
    }
  }

  // =========================================================================
  // GESTIÓN DE MODALES CIENTÍFICOS DESACOPLADOS (INDIVIDUALES)
  // =========================================================================

  function initScienceModals(data) {
    // Textos climatológicos dinámicos: única fuente climatology_monthly.
    populateClimatologyNarrative(data);

    const overlays = document.querySelectorAll('.science-modal-overlay');

    function openModal(modalId) {
      const modal = document.getElementById(modalId);
      if (modal) {
        modal.classList.add('open');
        if (typeof renderMathInElement === 'function') {
          try {
            renderMathInElement(modal, {
              delimiters: [
                { left: '$$', right: '$$', display: true },
                { left: '\\(', right: '\\)', display: false }
              ]
            });
          } catch (e) {
            console.warn('[KaTeX] Error renderizando fórmulas en modal:', e);
          }
        }
      }
    }

    function closeModal(modalId) {
      const modal = document.getElementById(modalId);
      if (modal) modal.classList.remove('open');
    }

    function closeAllModals() {
      overlays.forEach(m => m.classList.remove('open'));
    }

    // Botones de cierre [data-close] y clic en fondo oscuro
    overlays.forEach(overlay => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.remove('open');
      });
      const closeBtn = overlay.querySelector('.modal-close-btn');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          overlay.classList.remove('open');
        });
      }
    });

    // 1. Triggers de los 4 KPIs individuales
    document.querySelectorAll('.kpi-info-trigger').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const modalKey = btn.dataset.modal; // ej: modalPressure, modalPosition, modalAnomaly, modalCoverage
        if (modalKey) {
          openModal(`${modalKey}Overlay`);
        }
      });
    });

    // 2. Modal Validación Estadística
    const openValidationBtn = document.getElementById('openValidationModalBtn');
    if (openValidationBtn) {
      openValidationBtn.addEventListener('click', () => openModal('validationModalOverlay'));
    }

    // 3. Modal Metodología Científica (Navbar y Footer)
    const openMethodologyBtn = document.getElementById('openMethodologyModalBtn');
    const footerMethodologyBtn = document.getElementById('footerMethodologyBtn');
    if (openMethodologyBtn) openMethodologyBtn.addEventListener('click', () => openModal('methodologyModalOverlay'));
    if (footerMethodologyBtn) footerMethodologyBtn.addEventListener('click', () => openModal('methodologyModalOverlay'));

    // 4. Modal Cómo Citar (Navbar y Footer)
    const openCitationBtn = document.getElementById('openCitationModalBtn');
    const footerCitationBtn = document.getElementById('footerCitationBtn');
    if (openCitationBtn) openCitationBtn.addEventListener('click', () => openModal('citationModalOverlay'));
    if (footerCitationBtn) footerCitationBtn.addEventListener('click', () => openModal('citationModalOverlay'));

    // 5. Modal Metodología de Cálculo (menú y botón contextual)
    const openNotebookBtn = document.getElementById('openNotebookModalBtn');
    const footerNotebookBtn = document.getElementById('footerNotebookBtn');
    if (openNotebookBtn) openNotebookBtn.addEventListener('click', () => openModal('modalNotebookOverlay'));
    if (footerNotebookBtn) footerNotebookBtn.addEventListener('click', () => openModal('modalNotebookOverlay'));
    const openNotebookFromPositionBtn = document.getElementById('openNotebookFromPositionBtn');
    if (openNotebookFromPositionBtn) {
      openNotebookFromPositionBtn.addEventListener('click', () => {
        closeModal('modalPositionOverlay');
        openModal('modalNotebookOverlay');
      });
    }

    // 6. Modal Cobertura y Pipeline (menú y footer)
    const openCoverageBtn = document.getElementById('openCoverageModalBtn');
    const footerCoverageBtn = document.getElementById('footerCoverageBtn');
    if (openCoverageBtn) openCoverageBtn.addEventListener('click', () => openModal('modalCoverageOverlay'));
    if (footerCoverageBtn) footerCoverageBtn.addEventListener('click', () => openModal('modalCoverageOverlay'));

    // 7. Enlace desde el modal de presión al mapa de anomalías
    const openAnomalyFromPressureBtn = document.getElementById('openAnomalyFromPressureBtn');
    if (openAnomalyFromPressureBtn) {
      openAnomalyFromPressureBtn.addEventListener('click', () => {
        closeModal('modalPressureOverlay');
        openModal('modalAnomalyOverlay');
      });
    }

    // Copiar Citas al portapapeles con feedback
    const copyApaBtn = document.getElementById('copyApaBtn');
    if (copyApaBtn) {
      copyApaBtn.addEventListener('click', () => {
        const text = document.getElementById('apaCitationText')?.innerText;
        if (text) {
          navigator.clipboard.writeText(text).then(() => {
            copyApaBtn.textContent = '✅ ¡Copiado!';
            setTimeout(() => { copyApaBtn.textContent = '📋 Copiar APA'; }, 2000);
          });
        }
      });
    }

    const copyBibtexBtn = document.getElementById('copyBibtexBtn');
    if (copyBibtexBtn) {
      copyBibtexBtn.addEventListener('click', () => {
        const text = document.getElementById('bibtexCitationText')?.innerText;
        if (text) {
          navigator.clipboard.writeText(text).then(() => {
            copyBibtexBtn.textContent = '✅ ¡Copiado!';
            setTimeout(() => { copyBibtexBtn.textContent = '📋 Copiar BibTeX'; }, 2000);
          });
        }
      });
    }

    // Renderizar tabla de métricas de validación
    const tableBody = document.getElementById('validationTableBody');
    if (tableBody) {
      const rows = Array.isArray(data.validation_metrics) ? data.validation_metrics : [];
      const formatValue = (value, digits = 2) => {
        if (value === null || value === undefined || value === '') return 'N/D';
        const numeric = Number(value);
        return Number.isFinite(numeric) ? numeric.toFixed(digits) : 'N/D';
      };

      if (rows.length === 0) {
        tableBody.innerHTML = '<tr><td colspan="10" style="text-align:center; color:#94a3b8;">Sin métricas de validación disponibles.</td></tr>';
      } else {
        tableBody.innerHTML = '';
        rows.forEach(row => {
          const tr = document.createElement('tr');
          const badgeClass = row.skill_class || 'badge-info';
          const willmottNumeric = Number(row.willmott_d);
          const willmottColor = Number.isFinite(willmottNumeric) && willmottNumeric > 0.8
            ? 'var(--color-accent)'
            : '#e2e8f0';
          const note = row.note || '';
          tr.innerHTML = `
            <td><strong>${row.model}</strong></td>
            <td title="${note}">
              <span style="font-size: 0.8rem; color: #94a3b8;">${row.type || 'N/D'}</span><br>
              <span class="badge badge-info" style="margin-top: 4px;">${row.reference || 'Referencia N/D'}</span><br>
              <small style="color: #64748b;">${row.method || 'N/D'} · n = ${row.n_pairs}</small>
            </td>
            <td><span class="badge ${badgeClass}">${row.skill_rating || 'N/D'}</span></td>
            <td>${formatValue(row.rmse_psa_hpa, 3)}</td>
            <td style="font-family: var(--font-mono);">${formatValue(row.bias_psa_hpa, 3)}</td>
            <td>${formatValue(row.corr_psa, 3)}</td>
            <td>${formatValue(row.corr_lat, 3)}</td>
            <td>${formatValue(row.corr_lon, 3)}</td>
            <td>${formatValue(row.dist_error_km, 1)}</td>
            <td><strong style="color: ${willmottColor}">${formatValue(row.willmott_d, 3)}</strong></td>
          `;
          tableBody.appendChild(tr);
        });
      }
    }

    // 7. Menú Desplegable Institucional de Documentación y Enlaces
    const navDocsDropdownBtn = document.getElementById('navDocsDropdownBtn');
    const navDocsDropdownMenu = document.getElementById('navDocsDropdownMenu');
    if (navDocsDropdownBtn && navDocsDropdownMenu) {
      navDocsDropdownBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = navDocsDropdownMenu.classList.toggle('show');
        navDocsDropdownBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      });

      // Cerrar al hacer clic en cualquier opción dentro del menú
      navDocsDropdownMenu.querySelectorAll('.nav-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
          navDocsDropdownMenu.classList.remove('show');
          navDocsDropdownBtn.setAttribute('aria-expanded', 'false');
        });
      });

      // Cerrar al hacer clic fuera del dropdown
      document.addEventListener('click', (e) => {
        if (!navDocsDropdownMenu.contains(e.target) && e.target !== navDocsDropdownBtn) {
          navDocsDropdownMenu.classList.remove('show');
          navDocsDropdownBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    // Tecla ESC para cerrar cualquier modal abierto o menú desplegable
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAllModals();
        if (navDocsDropdownMenu) {
          navDocsDropdownMenu.classList.remove('show');
          if (navDocsDropdownBtn) navDocsDropdownBtn.setAttribute('aria-expanded', 'false');
        }
      }
    });
  }
});

/**
 * Carga el archivo JSON de métricas desde la ruta relativa.
 * Si ninguna ruta responde, retorna null y la interfaz muestra un estado de
 * error explícito. No se usan datos sintéticos de respaldo.
 */
async function loadData() {
  const possiblePaths = [
    'data/latest_aps_data.json',
    '../data/processed/latest_aps_data.json',
    './data/latest_aps_data.json'
  ];

  for (const path of possiblePaths) {
    try {
      const climatologyPath = path.replace(
        /latest_aps_data\.json$/,
        'climatology_series.json'
      );
      const res = await fetch(path);
      if (!res.ok) continue;

      const payload = await res.json();
      try {
        const climRes = await fetch(climatologyPath);
        if (climRes.ok) {
          const climDoc = await climRes.json();
          if (climDoc && climDoc.model && climDoc.model.name) {
            payload.models['Climatología Normal OMM'] = climDoc.model;
          }
        } else {
          console.warn(
            '[CLIM] climatology_series.json no disponible; ' +
            'la anomalía WMO se mostrará como N/D.'
          );
        }
      } catch (error) {
        console.warn('[CLIM] No se pudo cargar la climatología separada:', error);
      }
      return payload;
    } catch (e) {
      // Intentar siguiente ruta
    }
  }

  console.error('[ERROR] No se pudo cargar latest_aps_data.json desde ninguna ruta conocida.');
  return null;
}

/**
 * Rellena los textos climatológicos dinámicos de los modales ℹ️.
 * Fuente única: data.climatology_monthly (WMO 1994-2023, field_monthly).
 * Si falta la fuente o un valor no es finito, escribe "N/D".
 * No se usan valores de respaldo ni constantes climáticas en el HTML.
 */
function populateClimatologyNarrative(data) {
  const clim = data && data.climatology_monthly;
  const MONTHS = [
    'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
    'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'
  ];

  if (!clim) {
    console.warn('[CLIM] climatology_monthly no disponible; los textos dinámicos se muestran como N/D.');
  }

  const isNum = (v) => v !== null && v !== undefined && v !== ''
    && Number.isFinite(Number(v));
  const num = (v) => (isNum(v) ? Number(v) : null);

  const values = (key) => {
    const arr = clim && Array.isArray(clim[key]) ? clim[key] : null;
    if (!arr || arr.length !== 12) return null;
    return arr.map(num);
  };

  const meanMonths = (arr, months) => {
    if (!arr) return null;
    const vals = months.map((m) => arr[m - 1]);
    if (vals.some((v) => v === null)) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  };

  const monthName = (index) => (
    Number.isInteger(index) && index >= 0 && index < 12
      ? MONTHS[index]
      : 'N/D'
  );

  const argExtreme = (arr, mode) => {
    if (!arr) return { index: null, value: null };
    let best = null;
    let bestIndex = null;
    arr.forEach((v, i) => {
      if (v === null) return;
      if (best === null || (mode === 'max' ? v > best : v < best)) {
        best = v;
        bestIndex = i;
      }
    });
    return { index: bestIndex, value: best };
  };

  const circularMeanDeg = (arr) => {
    if (!arr) return null;
    const vals = arr.filter((v) => v !== null);
    if (!vals.length) return null;
    const rad = vals.map((v) => (v * Math.PI) / 180);
    const sin = rad.reduce((a, v) => a + Math.sin(v), 0) / rad.length;
    const cos = rad.reduce((a, v) => a + Math.cos(v), 0) / rad.length;
    const deg = (Math.atan2(sin, cos) * 180) / Math.PI;
    return ((deg % 360) + 360) % 360;
  };

  const fmt = (v, digits = 1) => (v === null ? 'N/D' : v.toFixed(digits));
  const fmtLat = (v) => (v === null ? 'N/D' : Math.abs(v).toFixed(1));

  const pMax = values('p_max');
  const latCore = values('lat_core');
  const area = values('area_1020');
  const vol = values('vol_integral');
  const hEff = values('h_eff');
  const azimuth = values('azimuth_deg');

  const djf = [12, 1, 2];
  const jja = [6, 7, 8];
  const south = argExtreme(latCore, 'min');
  const areaMax = argExtreme(area, 'max');
  const pMaxMax = argExtreme(pMax, 'max');
  const pMaxMin = argExtreme(pMax, 'min');

  const valuesByKey = {
    'lat-core-djf': meanMonths(latCore, djf),
    'lat-core-jja': meanMonths(latCore, jja),
    'lat-core-south': south.value,
    'lat-core-south-month': monthName(south.index),
    'pmax-djf': meanMonths(pMax, djf),
    'pmax-jja': meanMonths(pMax, jja),
    'pmax-max': pMaxMax.value,
    'pmax-max-month': monthName(pMaxMax.index),
    'pmax-min': pMaxMin.value,
    'pmax-min-month': monthName(pMaxMin.index),
    'area-may': area ? area[4] : null,
    'vol-may': vol ? vol[4] : null,
    'heff-may': hEff ? hEff[4] : null,
    'area-max': areaMax.value,
    'area-max-month': monthName(areaMax.index),
    'area-djf': meanMonths(area, djf),
    'area-jja': meanMonths(area, jja),
    'azimuth-mean': circularMeanDeg(azimuth),
    'oceanic-months': azimuth
      ? azimuth.filter((v) => v !== null && (v < 30 || v >= 210)).length
      : null
  };

  const formatters = {
    'lat-core-djf': fmtLat,
    'lat-core-jja': fmtLat,
    'lat-core-south': fmtLat,
    'lat-core-south-month': (v) => (v === null ? 'N/D' : v),
    'pmax-djf': (v) => fmt(v, 2),
    'pmax-jja': (v) => fmt(v, 2),
    'pmax-max': (v) => fmt(v, 2),
    'pmax-max-month': (v) => (v === null ? 'N/D' : v),
    'pmax-min': (v) => fmt(v, 2),
    'pmax-min-month': (v) => (v === null ? 'N/D' : v),
    'area-may': (v) => fmt(v, 2),
    'vol-may': (v) => fmt(v, 2),
    'heff-may': (v) => fmt(v, 2),
    'area-max': (v) => fmt(v, 2),
    'area-max-month': (v) => (v === null ? 'N/D' : v),
    'area-djf': (v) => fmt(v, 2),
    'area-jja': (v) => fmt(v, 2),
    'azimuth-mean': (v) => fmt(v, 1),
    'oceanic-months': (v) => (v === null ? 'N/D' : String(v))
  };

  const formatted = {};
  for (const [key, raw] of Object.entries(valuesByKey)) {
    formatted[key] = formatters[key] ? formatters[key](raw) : 'N/D';
  }

  if (typeof document === 'undefined') return formatted;

  document.querySelectorAll('[data-clim]').forEach((el) => {
    const key = el.dataset.clim;
    el.textContent = formatted[key] !== undefined ? formatted[key] : 'N/D';
  });

  return formatted;
}

function showDataLoadError() {
  const kpiPressure = document.getElementById('kpiPressure');
  if (kpiPressure) {
    kpiPressure.innerHTML = `<span style="font-size: 1rem; color: #ef4444;">Error al cargar datos</span>`;
  }
}
