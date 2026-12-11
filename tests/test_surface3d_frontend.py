#!/usr/bin/env python3
"""
Regresiones del Bloque C · Relieve Barométrico 3D (I_vol) en el cliente.

Cubre los invariantes de rigor de `web/js/surface3d.js`:

* T1 · Enmascaramiento NaN del domo (P ≤ 1020 hPa y centinela 65535).
* T4 · Tolerancia de auditoría entre la integral visual y el I_vol oficial,
        dependiente de la resolución publicada.
* T6 · La vista 3D no calcula ni escribe métricas científicas.
* T7 · Contrato del payload oficial usado por el panel de integridad.

Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de Chile (UACh).
Licencia: GNU AGPLv3.
"""

import json
import re
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

SURFACE_JS = BASE_DIR / "web" / "js" / "surface3d.js"
INDEX_HTML = BASE_DIR / "web" / "index.html"
PAYLOAD_JSON = BASE_DIR / "web" / "data" / "latest_aps_data.json"
MANIFEST_JSON = BASE_DIR / "web" / "data" / "grids" / "manifest.json"
GRIDS_DIR = BASE_DIR / "web" / "data" / "grids"


def _leer_api_js():
    """Carga las funciones puras exportadas por surface3d.js en Node."""
    guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/surface3d.js', 'utf8');
new Function(source)();
const M = globalThis.ApsSurface3DMath;
if (!M) { throw new Error('ApsSurface3DMath no exportado'); }
process.stdout.write('RESULT=' + JSON.stringify(M.__prueba === undefined ? {} : M.__prueba));
"""
    return guion


def _ejecutar_node(guion, timeout=120):
    resultado = subprocess.run(
        ["node", "-"],
        input=guion,
        cwd=str(BASE_DIR),
        capture_output=True,
        text=True,
        timeout=timeout,
    )
    if resultado.returncode != 0:
        raise AssertionError(f"Node falló: {resultado.stderr.strip()}")
    salida = [linea for linea in resultado.stdout.splitlines() if linea.startswith("RESULT=")]
    if not salida:
        raise AssertionError(f"Salida inesperada de Node: {resultado.stdout!r}")
    return json.loads(salida[-1][len("RESULT="):])


class TestSurface3DEnmascaramiento(unittest.TestCase):
    """T1 · El domo solo debe contener el volumen anticiclónico real."""

    @classmethod
    def setUpClass(cls):
        cls.src = SURFACE_JS.read_text(encoding="utf-8")

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t1_domo_enmascara_umbral_y_continente(self):
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const z = M.buildDomeMatrix([[1015, 1019.9, 1020.0, 1020.1, 1030]], 1020);
const fila = z[0];

const conNulo = M.buildDomeMatrix([[null, 1025.0]], 1020);
const mascara = M.buildLandMask([[null, 1025.0], [1030.0, undefined]]);
const quads = M.buildLandQuads([-10, -10.5], [-90, -89.5, -89], [[null, 1025, 1025]], -0.15);
const piso = M.buildFloorSurface([[null, 1025.0, 1019.0]], 1020, 2);

process.stdout.write('RESULT=' + JSON.stringify({
  esNaN: [Number.isNaN(fila[0]), Number.isNaN(fila[1]), Number.isNaN(fila[2])],
  sobre: [fila[3], fila[4]],
  nuloEsNaN: Number.isNaN(conNulo[0][0]),
  nuloSobre: conNulo[0][1],
  mascara: mascara,
  quadsVertices: quads ? quads.x.length : 0,
  quadsTriangulos: quads ? quads.i.length : 0,
  pisoZ: piso.z[0],
  pisoColor: piso.color[0]
}));
"""
        datos = _ejecutar_node(guion)

        self.assertEqual(
            datos["esNaN"], [True, True, True],
            "P ≤ 1020 hPa debe producir NaN, nunca z = 0: un valor 0 dibujaría "
            "una sábana plana sobre el Pacífico y ocultaría el perímetro de A_1020",
        )
        self.assertAlmostEqual(datos["sobre"][0], 0.1, places=3)
        self.assertAlmostEqual(datos["sobre"][1], 10.0, places=3)
        self.assertTrue(datos["nuloEsNaN"], "El centinela 65535 (null) debe ser NaN")
        self.assertAlmostEqual(datos["nuloSobre"], 5.0, places=3)
        self.assertEqual(datos["mascara"], [[True, False], [False, True]])
        self.assertEqual(datos["quadsVertices"], 4, "Una celda de tierra = 4 vértices")
        self.assertEqual(datos["quadsTriangulos"], 2, "Una celda de tierra = 2 triángulos")
        self.assertEqual(
            datos["pisoZ"], [None, 0, 0],
            "El piso cartográfico solo cubre el océano y se apoya en z = 0",
        )
        self.assertEqual(
            datos["pisoColor"], [None, 4, 0],
            "El piso cuantiza ΔP en bandas de 2 hPa: 5 hPa → banda 4; sin domo → 0",
        )

    def test_t1_piso_y_continente_sin_coplanaridad(self):
        """El continente va SOBRE el piso (0.15 hPa): visible y sin Z-fighting."""
        self.assertIn("const LAND_Z_HPA = 0.15;", self.src)
        self.assertIn("const FLOOR_BAND_HPA = 2.0;", self.src)
        self.assertNotIn("const LAND_Z_HPA = -0.15;", self.src)
        self.assertNotIn("BASE_OPACITY", self.src)


class TestSurface3DAuditoria(unittest.TestCase):
    """T4 · La auditoría visual vs. oficial depende de la resolución."""

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t4_tolerancia_por_resolucion(self):
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const fino = M.auditTolerance(25.053, 25.018, 0.25);
const grueso = M.auditTolerance(40.171, 40.141, 0.5);
const pequeno = M.auditTolerance(0.769, 0.755, 0.25);
const roto = M.auditTolerance(10.0, 12.0, 0.25);
const sinOficial = M.auditTolerance(null, 5.0, 0.5);

process.stdout.write('RESULT=' + JSON.stringify({
  fino, grueso, pequeno, roto, sinOficial
}));
"""
        datos = _ejecutar_node(guion)

        self.assertEqual(datos["fino"]["tolerancePct"], 1.0)
        self.assertEqual(datos["grueso"]["tolerancePct"], 2.5)
        self.assertEqual(datos["fino"]["level"], "ok")
        self.assertEqual(datos["grueso"]["level"], "ok")
        self.assertAlmostEqual(datos["fino"]["deltaPct"], -0.14, places=1)

        self.assertFalse(
            datos["pequeno"]["showPct"],
            "Bajo I_vol < 5 hPa·M km² el porcentaje no es informativo: "
            "solo debe mostrarse la diferencia absoluta",
        )
        self.assertEqual(datos["pequeno"]["level"], "reference")
        self.assertIsNone(datos["pequeno"]["deltaPct"])

        self.assertEqual(datos["roto"]["level"], "alert")
        self.assertEqual(datos["sinOficial"]["level"], "unavailable")
        self.assertFalse(datos["sinOficial"]["available"])

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t4_integral_visual_contra_payload_real(self):
        """
        La integral visual recalculada desde la rejilla publicada debe quedar
        dentro de la tolerancia declarada para esa resolución.
        """
        if not MANIFEST_JSON.exists() or not PAYLOAD_JSON.exists():
            self.skipTest("Manifiesto de rejillas o payload no disponibles")

        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const payload = JSON.parse(fs.readFileSync('web/data/latest_aps_data.json', 'utf8'));
const manifest = JSON.parse(fs.readFileSync('web/data/grids/manifest.json', 'utf8'));

const model = payload.models['ERA5 Reanálisis'];
const indice = {};
model.dates.forEach((fecha, i) => { indice[fecha] = i; });
const entradas = manifest.grids.era5_reanalysis || {};

function decodificar(fecha) {
  const doc = JSON.parse(fs.readFileSync('web/data/grids/' + entradas[fecha].file, 'utf8'));
  const nodata = doc.slp_nodata !== undefined ? doc.slp_nodata : 65535;
  const escala = doc.slp_scale !== undefined ? doc.slp_scale : 0.01;
  const offset = doc.slp_offset !== undefined ? doc.slp_offset : 900.0;
  const buf = Buffer.from(doc.slp_b64, 'base64');
  const filas = doc.lats.length;
  const columnas = doc.lons.length;
  const slp = [];
  let k = 0;
  for (let r = 0; r < filas; r += 1) {
    const fila = new Array(columnas);
    for (let c = 0; c < columnas; c += 1) {
      const code = buf.readUInt16LE(k * 2);
      k += 1;
      fila[c] = code === nodata ? null : Math.round((offset + code * escala) * 100) / 100;
    }
    slp.push(fila);
  }
  return { lats: doc.lats, lons: doc.lons, slp };
}

const fechas = Object.keys(entradas).filter((f) => indice[f] !== undefined).sort();
const reciente = fechas.filter((f) => entradas[f].step_deg === 0.25).pop();
const archivo = fechas.filter((f) => entradas[f].step_deg === 0.5).pop();

const salida = {};
[['reciente', reciente], ['archivo', archivo]].forEach(([clave, fecha]) => {
  if (!fecha) { salida[clave] = null; return; }
  const grid = decodificar(fecha);
  const paso = M.effectiveResolution(grid.lats);
  const visual = M.visualVolumeIntegral(grid.slp, grid.lats, grid.lons, 1020);
  const oficial = model.vol_integral[indice[fecha]];
  const auditoria = M.auditTolerance(oficial, visual.ivol, paso);
  salida[clave] = {
    fecha,
    paso,
    visualIvol: visual.ivol,
    oficialIvol: oficial,
    auditoria
  };
});
process.stdout.write('RESULT=' + JSON.stringify(salida));
"""
        datos = _ejecutar_node(guion)

        for clave, tolerancia in (("reciente", 1.0), ("archivo", 2.5)):
            registro = datos.get(clave)
            if not registro:
                continue
            with self.subTest(muestra=clave, fecha=registro["fecha"]):
                self.assertEqual(registro["auditoria"]["tolerancePct"], tolerancia)
                self.assertTrue(registro["auditoria"]["available"])
                self.assertIn(
                    registro["auditoria"]["level"],
                    {"ok", "warn", "alert", "reference"},
                    "La auditoría debe clasificar el nivel sin excepciones",
                )
                if registro["auditoria"]["showPct"]:
                    self.assertLessEqual(
                        abs(registro["auditoria"]["deltaPct"]),
                        registro["auditoria"]["tolerancePct"],
                        f"La integral visual de {registro['fecha']} excede la "
                        f"tolerancia declarada para {registro['paso']}°: "
                        "la capa visual y el campo crudo se habrían desviado",
                    )
                self.assertGreater(
                    registro["visualIvol"], 0,
                    "La integral visual de un día con domo real no puede ser cero",
                )

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t4_equivalente_hidrostatico(self):
        """m = (1/g)∫ΔP dA: 1 hPa·M km² = 1e14 N."""
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;
process.stdout.write('RESULT=' + JSON.stringify({
  masa: M.excessAtmosphereMass10e14(25.053),
  cero: M.excessAtmosphereMass10e14(0),
  nulo: M.excessAtmosphereMass10e14(null)
}));
"""
        datos = _ejecutar_node(guion)
        self.assertAlmostEqual(datos["masa"], 2.555, places=3)
        self.assertIsNone(datos["cero"])
        self.assertIsNone(datos["nulo"])


class TestSurface3DInvariantes(unittest.TestCase):
    """T6 · La vista 3D no calcula ni escribe métricas científicas."""

    @classmethod
    def setUpClass(cls):
        cls.src = SURFACE_JS.read_text(encoding="utf-8")
        cls.index_html = INDEX_HTML.read_text(encoding="utf-8")

    def test_t6_sin_motor_de_metricas(self):
        prohibidos = [
            "fit_quadratic",
            "argmax",
            "scipy",
            "aps_metrics",
            "maximum_filter",
            "writeFile",
            "fetch(",
        ]
        for token in prohibidos:
            self.assertNotIn(
                token,
                self.src,
                f"surface3d.js no debe contener '{token}': el Bloque C es solo "
                "lectura y render, jamás cálculo de métricas oficiales",
            )

    def test_t6_sin_escritura_en_web_data(self):
        self.assertNotIn("web/data", self.src)
        self.assertNotIn("localStorage", self.src, "No se persisten campos ni métricas")

    def test_t6_rotulos_fisicos_obligatorios(self):
        """El eje Z debe rotularse como sobrepresión, nunca como altura física."""
        self.assertIn("Sobrepresión (P − 1020 hPa)", self.src)
        # Se analiza el código sin comentarios: la cabecera del módulo menciona
        # explícitamente los rótulos prohibidos para documentar la restricción.
        sin_comentarios = re.sub(r"/\*[\s\S]*?\*/", "", self.src)
        sin_comentarios = re.sub(r"//[^\n]*", "", sin_comentarios)
        for prohibido in ("Altura", "metros", "height", "elevación"):
            self.assertNotIn(
                prohibido,
                sin_comentarios,
                f"El rótulo '{prohibido}' está prohibido: el eje Z integra presión "
                "(hPa), no una altura física",
            )

    def test_t6_metricas_oficiales_desde_payload(self):
        for clave in ("area_1020", "vol_integral", "h_eff", "p_max_fit"):
            self.assertIn(
                clave,
                self.src,
                f"El panel de integridad debe leer '{clave}' del payload oficial",
            )

    def test_t6_umbral_fijo_1020(self):
        self.assertIn("const THRESHOLD_HPA = 1020.0;", self.src)

    def test_t6_seccion_y_script_cableados(self):
        self.assertIn('id="surface3dSection"', self.index_html)
        self.assertIn('id="surface3dChart"', self.index_html)
        self.assertIn("js/surface3d.js?v=", self.index_html)
        self.assertLess(
            self.index_html.index("js/surface3d.js?v="),
            self.index_html.index("js/main.js?v="),
            "surface3d.js debe cargarse antes del orquestador main.js",
        )
        for ancla in ("surface3dArea", "surface3dIvol", "surface3dHeff", "surface3dAuditSeal"):
            self.assertIn(f'id="{ancla}"', self.index_html)

    def test_t6_escala_y_metadatos_declarados(self):
        self.assertIn('id="surface3dMeta"', self.index_html)
        self.assertIn("data-surface-z", self.index_html)
        self.assertIn("Resolución efectiva", self.src)
        self.assertIn("Naturaleza temporal", self.src)


class TestSurface3DPayload(unittest.TestCase):
    """T7 · Contrato del payload oficial consumido por el panel de integridad."""

    @classmethod
    def setUpClass(cls):
        if not PAYLOAD_JSON.exists():
            raise unittest.SkipTest("Payload no disponible")
        cls.payload = json.loads(PAYLOAD_JSON.read_text(encoding="utf-8"))

    def test_t7_series_alineadas_por_indice(self):
        claves = ("p_max_fit", "area_1020", "vol_integral", "h_eff")
        for nombre, modelo in self.payload["models"].items():
            with self.subTest(modelo=nombre):
                self.assertIn("dates", modelo)
                n = len(modelo["dates"])
                self.assertGreater(n, 0)
                for clave in claves:
                    self.assertIn(clave, modelo, f"{nombre} no publica '{clave}'")
                    self.assertEqual(
                        len(modelo[clave]),
                        n,
                        f"{nombre}.{clave} no está alineado con dates: el panel de "
                        "integridad indexa por posición y leería el día equivocado",
                    )

    def test_t7_fechas_ordenadas_y_sin_duplicados(self):
        for nombre, modelo in self.payload["models"].items():
            with self.subTest(modelo=nombre):
                fechas = modelo["dates"]
                self.assertEqual(fechas, sorted(fechas))
                self.assertEqual(len(fechas), len(set(fechas)))

    def test_t7_era5_es_analisis_y_gfs_es_pronostico(self):
        era5 = self.payload["models"]["ERA5 Reanálisis"]
        gfs = self.payload["models"]["NOAA GFS Pronóstico"]
        self.assertFalse(era5.get("is_forecast"))
        self.assertTrue(gfs.get("is_forecast"))
        self.assertGreater(len(era5["dates"]), 3000, "ERA5 debe traer el archivo histórico")

    def test_t7_h_eff_es_ivol_sobre_area(self):
        """H̄_eff = I_vol / A_1020 debe cumplirse en el payload oficial."""
        modelo = self.payload["models"]["ERA5 Reanálisis"]
        verificados = 0
        for area, ivol, heff in zip(
            modelo["area_1020"], modelo["vol_integral"], modelo["h_eff"]
        ):
            if not area or area <= 0.05:
                continue
            self.assertAlmostEqual(ivol / area, heff, places=1)
            verificados += 1
            if verificados >= 500:
                break
        self.assertGreater(verificados, 0)


class TestSurface3DComparador(unittest.TestCase):
    """T2, T3 y T5 · Comparador de escenarios sinópticos (D4)."""

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t2_ventana_deslizante_encuentra_par_en_borde_de_bin(self):
        """
        El par óptimo cae a ambos lados de un borde de bin de 0.05 M km²
        (5.049 vs 5.051). Una agrupación por bins fijos lo perdería; la ventana
        deslizante debe encontrarlo.
        """
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const dias = [
  { date: '2010-01-01', area: 5.049, ivol: 2.0, hEff: 0.4, pMax: 1021.0 },
  { date: '2010-01-02', area: 5.051, ivol: 20.0, hEff: 3.9, pMax: 1024.5 },
  { date: '2010-01-03', area: 5.050, ivol: 2.1, hEff: 0.4, pMax: 1021.0 },
  { date: '2010-01-04', area: 6.500, ivol: 40.0, hEff: 6.2, pMax: 1027.0 }
];

const par = M.slidingWindowScenarioPair(dias, { maxDeltaRatio: 0.03 });
const deltaRel = Math.abs(par.high.area - par.low.area) /
  Math.min(par.low.area, par.high.area);

process.stdout.write('RESULT=' + JSON.stringify({
  disponible: par.available,
  razon: par.ratio,
  fechaDebil: par.low.date,
  fechaFuerte: par.high.date,
  deltaRel,
  pool: par.poolCount
}));
"""
        datos = _ejecutar_node(guion)
        self.assertTrue(datos["disponible"])
        self.assertEqual(datos["fechaDebil"], "2010-01-01")
        self.assertEqual(datos["fechaFuerte"], "2010-01-02")
        self.assertAlmostEqual(datos["razon"], 10.0, places=2)
        self.assertLessEqual(datos["deltaRel"], 0.03)
        self.assertEqual(datos["pool"], 4)

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t2_ventana_deslizante_coincide_con_fuerza_bruta(self):
        """Exactitud contra búsqueda exhaustiva sobre el archivo real."""
        if not PAYLOAD_JSON.exists():
            self.skipTest("Payload no disponible")
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const payload = JSON.parse(fs.readFileSync('web/data/latest_aps_data.json', 'utf8'));
const candidatos = M.buildScenarioCandidates(payload.models['ERA5 Reanálisis']);
const rapido = M.slidingWindowScenarioPair(candidatos, {});

const pool = candidatos.slice().sort((a, b) => a.area - b.area);
let bruto = null;
for (let i = 0; i < pool.length; i += 1) {
  for (let j = i + 1; j < pool.length; j += 1) {
    if (pool[j].area > pool[i].area * 1.03) break;
    if (!(pool[i].ivol > 0) || !(pool[j].ivol > 0)) continue;
    const razon = Math.max(pool[i].ivol, pool[j].ivol) /
      Math.min(pool[i].ivol, pool[j].ivol);
    if (!bruto || razon > bruto) bruto = razon;
  }
}

process.stdout.write('RESULT=' + JSON.stringify({
  candidatos: candidatos.length,
  rapido: rapido.ratio,
  bruto: Math.round(bruto * 100) / 100
}));
"""
        datos = _ejecutar_node(guion)
        self.assertEqual(datos["candidatos"], 8887)
        self.assertAlmostEqual(datos["rapido"], datos["bruto"], places=2)

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t3_rango_z_y_aspecto_compartidos(self):
        """Ambas escenas deben recibir el mismo zaxis.range y el mismo aspecto."""
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const compartido = M.sharedZRange(9.3, 12.1);
const aspectoGrueso = M.buildAspect([-10, -56], [-130, -70], 0.35).ratio;
const aspectoFino = M.buildAspect([-10, -56], [-130, -70], 0.35).ratio;
const aspectoOtra = M.buildAspect(
  Array.from({ length: 185 }, (_, i) => -10 - i * 0.25),
  Array.from({ length: 241 }, (_, j) => -130 + j * 0.25),
  0.35
).ratio;

process.stdout.write('RESULT=' + JSON.stringify({
  compartido,
  aspectoGrueso,
  aspectoFino,
  aspectoOtra
}));
"""
        datos = _ejecutar_node(guion)
        self.assertEqual(datos["compartido"]["zMax"], 13)
        self.assertAlmostEqual(datos["compartido"]["peak"], 12.1, places=2)
        self.assertEqual(datos["aspectoGrueso"], datos["aspectoFino"])
        self.assertEqual(datos["aspectoGrueso"], datos["aspectoOtra"])

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t5_filtro_de_dominancia_obligatorio(self):
        """
        2000-09-08 (máximo de 1049.54 hPa a 56°S) debe quedar excluido del
        comparador; 2026-11-30 debe quedar elegible.
        """
        if not PAYLOAD_JSON.exists():
            self.skipTest("Payload no disponible")
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const payload = JSON.parse(fs.readFileSync('web/data/latest_aps_data.json', 'utf8'));
const modelo = payload.models['ERA5 Reanálisis'];
const indice = {};
modelo.dates.forEach((fecha, i) => { indice[fecha] = i; });

function estado(fecha) {
  const p = modelo.p_max_fit[indice[fecha]];
  const h = modelo.h_eff[indice[fecha]];
  return {
    dominante: M.isSubtropicalDominant(p, h),
    pMax: p,
    hEff: h
  };
}

const candidatos = M.buildScenarioCandidates(modelo);
const fechas = candidatos.map((c) => c.date);

process.stdout.write('RESULT=' + JSON.stringify({
  subpolar: estado('2000-09-08'),
  subtropical: estado('2026-11-30'),
  excluido: fechas.indexOf('2000-09-08') === -1,
  incluido: fechas.indexOf('2026-11-30') !== -1,
  total: fechas.length
}));
"""
        datos = _ejecutar_node(guion)
        self.assertFalse(
            datos["subpolar"]["dominante"],
            "2000-09-08 debe fallar el filtro: H̄_eff supera a P_max,core − 1020",
        )
        self.assertTrue(datos["subtropical"]["dominante"])
        self.assertTrue(datos["excluido"])
        self.assertTrue(datos["incluido"])
        self.assertEqual(datos["total"], 8887)


class TestSurface3DColumnas(unittest.TestCase):
    """T8 · Columnas de sobrepresión local (magnitud escalar, sin punta)."""

    @classmethod
    def setUpClass(cls):
        cls.src = SURFACE_JS.read_text(encoding="utf-8")

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t8_submuestreo_determinista(self):
        guion = r"""
const fs = require('fs');
new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();
const M = globalThis.ApsSurface3DMath;

const slp = [
  [1025.5, null, 1019.0],
  [1021.0, 1018.0, 1030.0]
];
const lats = [-10.0, -10.5];
const lons = [-90.0, -89.5, -89.0];

const todas = M.sampledColumns(slp, lats, lons, 10, 1020);
const otraVez = M.sampledColumns(slp, lats, lons, 10, 1020);
const una = M.sampledColumns(slp, lats, lons, 1, 1020);
const vacio = M.sampledColumns([[1019.0]], [-10.0], [-90.0], 10, 1020);
const trazas = M.buildColumnTraces(todas);

process.stdout.write('RESULT=' + JSON.stringify({
  n: todas.length,
  deterministico: JSON.stringify(todas) === JSON.stringify(otraVez),
  dp: todas.map((c) => c.dp),
  unaSola: una.length,
  vacio: vacio.length,
  nulosLinea: trazas[0].x.filter((v) => v === null).length,
  puntosLinea: trazas[0].x.length,
  marcadores: trazas[1].x.length,
  simbolo: trazas[1].marker.symbol,
  modoLinea: trazas[0].mode
}));
"""
        datos = _ejecutar_node(guion)
        self.assertEqual(datos["n"], 3)
        self.assertTrue(datos["deterministico"])
        self.assertCountEqual(datos["dp"], [5.5, 1.0, 10.0])
        self.assertEqual(datos["unaSola"], 1)
        self.assertEqual(datos["vacio"], 0)
        self.assertEqual(datos["puntosLinea"], 9)
        self.assertEqual(datos["nulosLinea"], 3)
        self.assertEqual(datos["marcadores"], 3)
        self.assertEqual(datos["simbolo"], "circle")
        self.assertEqual(datos["modoLinea"], "lines")

    def test_t8_sin_punta_de_flecha_ni_lenguaje_de_flujo(self):
        """La capa es escalar: no puede rotularse como flujo ni usar puntas."""
        self.assertIn("Columnas de sobrepresión local", self.src)
        sin_comentarios = re.sub(r"/\*[\s\S]*?\*/", "", self.src)
        sin_comentarios = re.sub(r"//[^\n]*", "", sin_comentarios)
        for prohibido in ("triangle-up", "triangle-up-dot", "cone", "quiver"):
            self.assertNotIn(prohibido, sin_comentarios)
        self.assertIn("const COLUMN_DENSITIES = [24, 40, 80];", self.src)
        self.assertIn("this.columnsOn = false;", self.src)

    def test_t8_nota_de_subsidencia_presente(self):
        html = INDEX_HTML.read_text(encoding="utf-8")
        self.assertIn('id="surface3dColumnsToggle"', html)
        self.assertIn('id="surface3dColumnDensity"', html)
        self.assertIn('id="surface3dColumnsNote"', html)
        self.assertIn("subsidencia", html)
        self.assertIn("magnitud escalar", html)


class TestSurface3DIntegracion(unittest.TestCase):
    """
    T9 · Integración end-to-end del Bloque C con DOM y Plotly simulados.

    Los tests T1–T8 ejercitan funciones puras; ninguno instancia `Surface3D`.
    Por eso dos defectos reales pasaron desapercibidos: una variable fuera de
    alcance en `renderCompareScenes` (rompía el pie del comparador y bloqueaba
    `bindCameraSync`) y un guardia de eco de cámara invertido (un `relayout`
    espurio por arrastre). Esta prueba cubre exactamente esas rutas.
    """

    @classmethod
    def setUpClass(cls):
        cls.src = SURFACE_JS.read_text(encoding="utf-8")

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_t9_piso_integrado_y_comparador_sin_errores(self):
        guion = r"""
const fs = require('fs');
let rechazo = null;
process.on('unhandledRejection', (e) => { rechazo = String(e && e.message ? e.message : e); });

const elementos = new Map();
function crear(id) {
  return { id, style: {}, dataset: {}, classList: { toggle(){}, add(){}, remove(){} },
    textContent: '', innerHTML: '', hidden: false, className: '', options: [], value: '', _l: {},
    setAttribute(k, v){ this[k] = v; },
    addEventListener(e, f){ (this._l[e] = this._l[e] || []).push(f); },
    appendChild(c){ this.options.push(c); },
    on(e, f){ (this._l[e] = this._l[e] || []).push(f); },
    removeListener(e, f){ const a = this._l[e] || []; const i = a.indexOf(f); if (i >= 0) a.splice(i, 1); },
    emit(e, p){ (this._l[e] || []).forEach((f) => f(p)); } };
}
global.document = {
  getElementById(id){ if (!elementos.has(id)) elementos.set(id, crear(id)); return elementos.get(id); },
  querySelectorAll(){ return []; },
  createElement(t){ return crear('c:' + t); }
};
global.IntersectionObserver = undefined;

const plotly = { calls: [] };
global.Plotly = {
  newPlot(el, tr, la){ plotly.calls.push({ tipo: 'newPlot', id: el.id, traces: tr, layout: la }); },
  react(el, tr, la){ plotly.calls.push({ tipo: 'react', id: el.id, traces: tr, layout: la }); },
  purge(el){ plotly.calls.push({ tipo: 'purge', id: el.id }); },
  relayout(el, u){ plotly.calls.push({ tipo: 'relayout', id: el.id, upd: u }); }
};

new Function(fs.readFileSync('web/js/surface3d.js', 'utf8'))();

const payload = JSON.parse(fs.readFileSync('web/data/latest_aps_data.json', 'utf8'));
const modelo = payload.models['ERA5 Reanálisis'];

function decod(fecha) {
  const doc = JSON.parse(fs.readFileSync('web/data/grids/era5_reanalysis/' + fecha + '.json', 'utf8'));
  const buf = Buffer.from(doc.slp_b64, 'base64');
  const slp = [];
  let k = 0;
  for (let r = 0; r < doc.lats.length; r += 1) {
    const fila = new Array(doc.lons.length);
    for (let c = 0; c < doc.lons.length; c += 1) {
      const code = buf.readUInt16LE(k * 2);
      k += 1;
      fila[c] = code === doc.slp_nodata
        ? null
        : Math.round((doc.slp_offset + code * doc.slp_scale) * 100) / 100;
    }
    slp.push(fila);
  }
  return { model_id: 'era5_reanalysis', date: fecha, forecast_hour: null,
    lats: doc.lats, lons: doc.lons, slp };
}

const vista = new globalThis.ApsSurface3D({
  gridStore: { async getGrid(m, f) { return decod(f); } },
  elementId: 'surface3dChart',
  sectionId: 'surface3dSection',
  getModelById: (id) => (id === 'era5_reanalysis' ? modelo : null)
});

const fecha = '2026-11-30';
vista.setContext({ date: fecha, model: modelo, grid: decod(fecha) });

const escena3d = plotly.calls.find((c) => c.id === 'surface3dChart');
const piso = escena3d && escena3d.traces.find((t) => t.name === 'Mapa 2D del umbral 1020 hPa');
const continente = escena3d && escena3d.traces.find((t) => t.name === 'Continente');
const domo3d = escena3d && escena3d.traces.find((t) => t.name === 'Domo barométrico');
const antesCompare = plotly.calls.length;
vista.openCompare();

setTimeout(() => {
  const escenas = plotly.calls.slice(antesCompare).filter((c) => c.tipo === 'react');
  const pie = elementos.get('surface3dCompareCaption').textContent;

  const elA = elementos.get('surface3dSceneA');
  const elB = elementos.get('surface3dSceneB');
  const c0 = plotly.calls.length;
  elA.emit('plotly_relayout', { 'scene.camera': { eye: { x: 2, y: -2, z: 1.5 } } });
  const propaga = plotly.calls.slice(c0).filter((c) => c.tipo === 'relayout');
  const c1 = plotly.calls.length;
  elB.emit('plotly_relayout', { 'scene.camera': { eye: { x: 2, y: -2, z: 1.5 } } });
  const eco = plotly.calls.slice(c1).filter((c) => c.tipo === 'relayout');

  process.stdout.write('RESULT=' + JSON.stringify({
    pisoDibujado: Boolean(piso),
    pisoConColor: Boolean(piso && Array.isArray(piso.surfacecolor)),
    pisoPlano: Boolean(piso && piso.z.every((fila) => fila.every((v) => v === 0 || v === null))),
    pisoBandaCero: Boolean(piso && piso.colorscale[0][1] === '#1d4a66'),
    pisoComparteEscala: Boolean(piso && domo3d && piso.cmin === domo3d.cmin && piso.cmax === domo3d.cmax),
    continenteSobrePiso: Boolean(continente && continente.z.every((v) => v === 0.15)),
    continenteVisible: Boolean(continente && continente.color === '#7c8ba1'),
    domoIluminado: Boolean(domo3d && domo3d.lighting.ambient >= 0.9),
    escenas: escenas.length,
    rangoCompartido: escenas.length === 2 &&
      JSON.stringify(escenas[0].layout.scene.zaxis.range) ===
      JSON.stringify(escenas[1].layout.scene.zaxis.range),
    pieConConteo: pie.includes('8887'),
    pieNoCongelado: !pie.startsWith('Cargando'),
    propagacion: propaga.length === 1 && propaga[0].id === 'surface3dSceneB',
    ecoRelayouts: eco.length,
    rechazo
  }));
}, 800);
"""
        datos = _ejecutar_node(guion, timeout=180)

        self.assertIsNone(datos["rechazo"], f"Promesa rechazada en el comparador: {datos['rechazo']}")
        self.assertTrue(datos["pisoDibujado"], "Falta el piso cartográfico integrado en el 3D")
        self.assertTrue(datos["pisoConColor"], "El piso debe colorearse con surfacecolor (ΔP)")
        self.assertTrue(datos["pisoPlano"], "El piso debe ser plano en z = 0")
        self.assertTrue(datos["pisoBandaCero"], "La banda 0 del piso debe ser legible")
        self.assertTrue(datos["pisoComparteEscala"],
                        "El piso debe compartir cmin/cmax con el domo")
        self.assertTrue(datos["continenteSobrePiso"],
                        "El continente debe quedar por encima del piso (0.15 hPa)")
        self.assertTrue(datos["continenteVisible"], "El continente debe ser claramente visible")
        self.assertTrue(datos["domoIluminado"],
                        "El domo debe iluminarse con ambient ≥ 0.9 para no verse apagado")
        self.assertEqual(datos["escenas"], 2, "El comparador debe dibujar ambas escenas")
        self.assertTrue(datos["rangoCompartido"], "Ambas escenas deben compartir zaxis.range")
        self.assertTrue(datos["pieNoCongelado"], "El pie quedó en 'Cargando…': hay una excepción")
        self.assertTrue(datos["pieConConteo"], "El pie debe declarar los días elegibles")
        self.assertTrue(datos["propagacion"], "Rotar A debe propagar la cámara a B")
        self.assertEqual(datos["ecoRelayouts"], 0, "El eco de cámara no debe generar relayout")

    def test_t9_overlay_de_estado_respeta_hidden(self):
        """
        `.surface3d-status` usa `display: flex`, y una regla de autor gana al
        `[hidden]` del navegador. Sin la regla explícita, el overlay oscuro
        (rgba(8,14,30,0.55)) queda siempre encima del canvas y apaga el domo,
        el piso, el continente, los ejes y la colorbar.
        """
        css = (BASE_DIR / "web" / "styles" / "main.css").read_text(encoding="utf-8")
        self.assertIn(".surface3d-status[hidden]", css)
        self.assertRegex(
            css,
            r"\.surface3d-status\[hidden\][\s\S]{0,240}display:\s*none",
            "Falta `display: none` para el overlay oculto",
        )

    def test_t9_sin_variables_fuera_de_alcance(self):
        """
        Guardia estática: `renderCompareScenes` recibe `candidates` como
        parámetro y no lo captura del ámbito de `renderCompare`.
        """
        self.assertIn("renderCompareScenes(gridA, gridB, pair, band, candidates)", self.src)
        self.assertIn("this.renderCompareScenes(gridA, gridB, pair, band, candidates);", self.src)


if __name__ == "__main__":
    unittest.main()
