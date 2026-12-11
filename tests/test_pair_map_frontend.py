#!/usr/bin/env python3
"""
Contratos del Bloque A del cliente: mapa Leaflet de la trayectoria del par
dinámico, controles de encuadre y ventana temporal dependiente de los filtros.

Protege la corrección de los tres defectos confirmados en el Bloque A:
  1. el filtro de fechas debe afectar la ventana del mapa;
  2. debe existir zoom/paneo real (Leaflet, no un gráfico con ejes fijos);
  3. el mapa Leaflet es el fondo del mismo contenedor, sin panel adicional.

Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh).
Licencia: GNU AGPLv3.
"""

import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

INDEX_HTML = BASE_DIR / "web" / "index.html"
CHARTS_JS = BASE_DIR / "web" / "js" / "charts.js"
PAIR_MAP_JS = BASE_DIR / "web" / "js" / "pair_map.js"
MAIN_JS = BASE_DIR / "web" / "js" / "main.js"
APS_REGIMES_JS = BASE_DIR / "web" / "js" / "aps_regimes.js"


class TestPairMapFrontend(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.index_html = INDEX_HTML.read_text(encoding="utf-8")
        cls.charts_js = CHARTS_JS.read_text(encoding="utf-8")
        cls.pair_map_js = PAIR_MAP_JS.read_text(encoding="utf-8")
        cls.main_js = MAIN_JS.read_text(encoding="utf-8")

    # ------------------------------------------------------------------
    # Contratos de index.html
    # ------------------------------------------------------------------
    def test_contenedores_y_controles_del_mapa(self):
        """El Bloque A expone el mapa, el badge y los dos botones de encuadre."""
        for marcador in (
            'id="pairMap"',
            'id="pairWindowBadge"',
            'id="pairFitDataBtn"',
            'id="pairFitDomainBtn"',
            'class="pair-map-shell"',
        ):
            self.assertIn(marcador, self.index_html, f"Falta {marcador} en index.html")

    def test_scripts_ordenados(self):
        """pair_map.js debe cargarse antes de charts.js."""
        self.assertIn("js/pair_map.js?v=", self.index_html)
        self.assertLess(
            self.index_html.index("js/pair_map.js?v="),
            self.index_html.index("js/charts.js?v="),
            "pair_map.js debe declararse antes de charts.js",
        )

    def test_roi_antes_de_maps_se_conserva(self):
        """Regresión: roi.js sigue cargándose antes de maps.js."""
        self.assertLess(
            self.index_html.index('src="js/roi.js'),
            self.index_html.index('src="js/maps.js'),
        )

    # ------------------------------------------------------------------
    # Contratos de charts.js
    # ------------------------------------------------------------------
    def test_ventana_temporal_del_bloque_a(self):
        """La ventana respeta el rango activo y degrada a diario en rangos cortos."""
        for marcador in (
            "getPairWindow",
            "_resolvePairBounds",
            "_spanDays",
            "effective",
            "Mostrando:",
        ):
            self.assertIn(marcador, self.charts_js)

    def test_mapa_sustituye_al_grafico_plotly(self):
        """El Bloque A usa PairTrajectoryMap y no conserva el nodo Plotly previo."""
        self.assertIn("PairTrajectoryMap", self.charts_js)
        self.assertIn("renderPairMap", self.charts_js)
        self.assertIn("pairFitDataBtn", self.charts_js)
        self.assertIn("pairFitDomainBtn", self.charts_js)
        self.assertNotIn("phaseSpaceChart", self.charts_js)

    def test_bloque_b_intacto(self):
        """Los render del Bloque B deben seguir existiendo."""
        for metodo in (
            "renderPressureChart",
            "renderPositionChart",
            "renderMorphologyChart",
            "renderPatagoniaChart",
            "renderDecouplingCompanion",
            "renderAzimuthCompanion",
            "_renderEmptyPlot",
        ):
            self.assertIn(metodo, self.charts_js)

    def test_timeline_resalta_la_fecha_activa(self):
        """main.js debe informar la fecha activa al mapa del Bloque A."""
        self.assertIn("chartsInstance.setActiveDate(activeDate)", self.main_js)
        self.assertIn("setActiveDate(dateStr)", self.charts_js)

    # ------------------------------------------------------------------
    # Contratos de pair_map.js
    # ------------------------------------------------------------------
    def test_api_del_mapa_de_trayectoria(self):
        """El módulo expone la API mínima exigida por charts.js."""
        for marcador in (
            "L.map",
            "fitBounds",
            "L.rectangle",
            "L.polyline",
            "renderAnomaly",
            "setActiveDate",
            "pair-graticule-label",
            "PairTrajectoryMap = PairTrajectoryMap",
        ):
            self.assertIn(marcador, self.pair_map_js, f"Falta {marcador} en pair_map.js")

    def test_sin_geometrias_sinteticas(self):
        """El mapa no puede inventar trayectorias ni constantes de respaldo."""
        self.assertIn("Mapa no disponible.", self.pair_map_js)
        for prohibido in ("Math.random", "gaussian", "synthetic"):
            self.assertNotIn(prohibido, self.pair_map_js)

    # ------------------------------------------------------------------
    # Prueba de humo con Node
    # ------------------------------------------------------------------
    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_humo_node_renderiza_trayectoria_y_anomalia(self):
        """render(), renderAnomaly() y setActiveDate() deben operar sin excepciones."""
        guion = r"""
const fs = require('fs');

function chainable() {
  const obj = {
    addTo() { return obj; },
    bindTooltip() { return obj; },
    on() { return obj; },
    clearLayers() { return obj; }
  };
  return obj;
}

function stubLayerGroup() {
  const obj = {
    capas: [],
    addTo() { return obj; },
    addLayer(layer) { obj.capas.push(layer); return obj; },
    clearLayers() { obj.capas = []; return obj; }
  };
  return obj;
}

const L = {
  map(id, options) {
    return {
      id,
      options,
      fitBounds() {},
      invalidateSize() {},
      addLayer() {}
    };
  },
  tileLayer(url, options) { return chainable(); },
  control: {
    zoom(options) { return chainable(); },
    scale(options) { return chainable(); }
  },
  layerGroup() { return stubLayerGroup(); },
  polyline(latlngs, options) { return chainable(); },
  rectangle(bounds, options) { return chainable(); },
  circleMarker(latlng, options) { return chainable(); },
  marker(latlng, options) { return chainable(); },
  divIcon(options) { return Object.assign({}, options); },
  latLng(lat, lon) { return { lat: Number(lat), lng: Number(lon) }; },
  latLngBounds(inicial) {
    const puntos = [];
    const api = {
      extend(punto) { puntos.push(punto); return api; },
      pad() { return api; },
      isValid() { return puntos.length > 0; }
    };
    (inicial || []).forEach((punto) => api.extend(punto));
    return api;
  }
};

const contenedor = { innerHTML: '' };
globalThis.document = { getElementById: (id) => (id === 'pairMap' ? contenedor : null) };
globalThis.L = L;

eval(fs.readFileSync('web/js/aps_regimes.js', 'utf8'));
eval(fs.readFileSync('web/js/pair_map.js', 'utf8'));

const mapa = new PairTrajectoryMap('pairMap', { onDateSelected: () => {} });

const diario = { mode: 'daily', core: [], centroid: [], climCore: [], climCentroid: [], fit: true };
for (let i = 0; i < 5; i += 1) {
  const fecha = '2026-11-0' + (i + 1);
  diario.core.push({
    date: fecha, lat: -30 - i * 0.4, lon: -95 - i * 0.6,
    pMax: 1024 + i * 0.3, dnc: 400 + i * 10, azimuth: 150, regime: 'blocking'
  });
  diario.centroid.push({ date: fecha, lat: -33 - i * 0.3, lon: -101 - i * 0.5 });
}
mapa.render(diario);
mapa.setActiveDate('2026-11-03');

const mensual = {
  mode: 'monthly', core: [], centroid: [], climCore: [], climCentroid: [], fit: true
};
const etiquetas = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun'];
for (let i = 0; i < 12; i += 1) {
  const mes = String(i + 1).padStart(2, '0');
  mensual.core.push({
    date: '2026-' + mes + '-01', lat: -32 - i * 0.2, lon: -95 - i * 0.4,
    pMax: 1025, dnc: 500, azimuth: 90, regime: 'coastal',
    label: etiquetas[i % etiquetas.length]
  });
  mensual.centroid.push({ date: '2026-' + mes + '-01', lat: -34 - i * 0.2, lon: -101 });
  mensual.climCore.push({ month: i + 1, lat: -33, lon: -96 });
  mensual.climCentroid.push({ month: i + 1, lat: -35, lon: -102 });
}
mapa.render(mensual);

mapa.renderAnomaly({
  monthLabel: '2026-11',
  normalCore: { lat: -33.9, lon: -96.6 },
  normalCentroid: { lat: -34.4, lon: -102.2 },
  observedCore: {
    lat: -35.0, lon: -98.9, date: '2026-11-01',
    pMax: 1026.7, dnc: 740.9, azimuth: 298.1, regime: 'oceanic'
  },
  observedCentroid: { lat: -34.4, lon: -103.5 }
});

mapa.renderAnomaly(null);
mapa.fitToData();
mapa.fitToDomain();
mapa.clearLayers();
mapa.invalidateSize();
mapa.setDomain({ lat_north: -10, lat_south: -56, lon_west: -130, lon_east: -70 });

if (mapa.disabled) {
  process.stdout.write('SMOKE_ERROR=mapa deshabilitado');
} else {
  process.stdout.write('SMOKE_OK');
}
"""
        carpeta = tempfile.mkdtemp(prefix="pair_map_smoke_")
        archivo = Path(carpeta) / "pair_map_smoke.js"
        archivo.write_text(guion, encoding="utf-8")
        try:
            resultado = subprocess.run(
                ["node", str(archivo)],
                cwd=str(BASE_DIR),
                capture_output=True,
                text=True,
                timeout=60,
            )
        finally:
            shutil.rmtree(carpeta, ignore_errors=True)

        self.assertEqual(
            resultado.returncode,
            0,
            f"Node falló: {(resultado.stderr or resultado.stdout).strip()}",
        )
        self.assertIn("SMOKE_OK", resultado.stdout, resultado.stdout)


if __name__ == "__main__":
    unittest.main()
