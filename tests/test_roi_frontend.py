#!/usr/bin/env python3
"""
Regresiones del área de monitoreo seleccionable (ROI) en el cliente.

Cubre el flujo de dibujo de ``web/js/maps.js``, que no estaba protegido por
ninguna prueba: los tests previos solo ejercitaban las funciones puras de
``web/js/roi.js`` y por eso un error de orden en los manejadores de mouse pasó
inadvertido. Laboratorio de Oceanografía Física (LOFA) - Universidad Austral de
Chile (UACh). Licencia: GNU AGPLv3.
"""

import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

MAPS_JS = BASE_DIR / "web" / "js" / "maps.js"
INDEX_HTML = BASE_DIR / "web" / "index.html"


def _cuerpo_metodo(texto, nombre):
    """Extrae el cuerpo de un método de clase por su nombre."""
    marca = f"  {nombre}("
    inicio = texto.index(marca)
    fin = texto.index("\n  }\n", inicio)
    return texto[inicio:fin]


class TestRoiFrontend(unittest.TestCase):

    @classmethod
    def setUpClass(cls):
        cls.maps_js = MAPS_JS.read_text(encoding="utf-8")
        cls.index_html = INDEX_HTML.read_text(encoding="utf-8")

    def test_representatividad_espacial_esta_cableada(self):
        """El ROI debe exponer el umbral de 9 celdas y el mínimo recomendado."""
        roi_js = (BASE_DIR / "web" / "js" / "roi.js").read_text(encoding="utf-8")
        self.assertIn("const ROI_MIN_CELLS_RECOMMENDED = 9;", roi_js)
        self.assertIn("roiRecommendedMinSpanDeg", roi_js)
        self.assertIn("lowRepresentativity", roi_js)
        self.assertIn("roiRecommendedMinSpanDeg", self.maps_js)
        self.assertIn('id="roiRepresentativityNotice"', self.index_html)

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_aviso_representatividad_con_menos_de_nueve_celdas(self):
        """nCells < 9 activa el aviso; nCells >= 9 lo desactiva."""
        guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/roi.js', 'utf8');
const api = new Function(source + '\nreturn { roiComputeStats, roiRecommendedMinSpanDeg };')();

function field(rows, cols) {
  const lats = [];
  const lons = [];
  for (let i = 0; i < rows; i += 1) lats.push(-10 - i * 0.5);
  for (let j = 0; j < cols; j += 1) lons.push(-90 + j * 0.5);
  const grid = lats.map(() => lons.map(() => 1022.0));
  return { lats, lons, grid, date: '2026-01-01', modelId: 'era5_reanalysis' };
}
function boundsOf(f) {
  return {
    south: Math.min(...f.lats), north: Math.max(...f.lats),
    west: Math.min(...f.lons), east: Math.max(...f.lons)
  };
}
const chico = field(2, 2);
const justo = field(3, 3);
const statsChico = api.roiComputeStats(chico, boundsOf(chico), null, '2026-01-01');
const statsJusto = api.roiComputeStats(justo, boundsOf(justo), null, '2026-01-01');
process.stdout.write('RESULT=' + JSON.stringify({
  chico: statsChico.lowRepresentativity,
  chicoCeldas: statsChico.nCells,
  justo: statsJusto.lowRepresentativity,
  justoCeldas: statsJusto.nCells,
  min025: api.roiRecommendedMinSpanDeg(0.25),
  min05: api.roiRecommendedMinSpanDeg(0.5),
  min10: api.roiRecommendedMinSpanDeg(1.0)
}));
"""
        resultado = subprocess.run(
            ["node", "-"],
            input=guion,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            resultado.returncode, 0, f"Node falló: {resultado.stderr.strip()}"
        )
        salida = [l for l in resultado.stdout.splitlines() if l.startswith("RESULT=")]
        self.assertTrue(salida, f"Salida inesperada: {resultado.stdout!r}")
        datos = json.loads(salida[-1][len("RESULT="):])
        self.assertEqual(datos["chicoCeldas"], 4)
        self.assertTrue(datos["chico"], "2×2 celdas debe activar el aviso")
        self.assertEqual(datos["justoCeldas"], 9)
        self.assertFalse(datos["justo"], "3×3 celdas ya es representativo")
        self.assertEqual(datos["min025"], 1.0)
        self.assertEqual(datos["min05"], 1.5)
        self.assertEqual(datos["min10"], 3.0)

    def test_origen_del_arrastre_sobrevive_al_preview(self):
        """
        removeRoiPreview() reinicia roiStart: debe llamarse ANTES de guardarlo.

        Si se llama después, el arrastre queda sin punto de partida, el
        rectángulo nunca crece y toda selección se rechaza por pequeña.
        """
        cuerpo = _cuerpo_metodo(self.maps_js, "onRoiMouseDown")
        self.assertIn("this.removeRoiPreview();", cuerpo)
        self.assertIn("this.roiStart = event.latlng;", cuerpo)
        self.assertLess(
            cuerpo.index("this.removeRoiPreview();"),
            cuerpo.index("this.roiStart = event.latlng;"),
            "onRoiMouseDown debe limpiar el preview antes de fijar roiStart",
        )

    def test_suelta_fuera_del_mapa_cierra_el_trazo(self):
        """Soltar el mouse fuera del mapa no puede dejar la herramienta colgada."""
        cuerpo = _cuerpo_metodo(self.maps_js, "initRoiTool")
        self.assertIn("document.addEventListener('mouseup'", cuerpo)

    def test_mensajes_de_error_diferenciados(self):
        """La falta de rejilla no debe reportarse como área demasiado pequeña."""
        cuerpo = _cuerpo_metodo(self.maps_js, "onRoiMouseUp")
        self.assertIn("Campo 2D no disponible", cuerpo)
        self.assertIn("mínimo 1°", cuerpo)
        self.assertLess(
            cuerpo.index("Campo 2D no disponible"),
            cuerpo.index("mínimo 1°"),
            "la comprobación de rejilla debe preceder a la de tamaño",
        )

    def test_boton_area_elimina_el_area_vigente(self):
        """
        El botón "▣ Área" debe borrar el área existente en lugar de exigir
        dibujar otra: sin esto, una selección no se puede quitar.
        """
        cuerpo = _cuerpo_metodo(self.maps_js, "handleRoiToggleClick")
        self.assertIn("this.roiBounds", cuerpo)
        self.assertIn("clearRoiAndNotify", cuerpo)
        self.assertLess(
            cuerpo.index("if (this.roiBounds)"),
            cuerpo.index("this.setRoiToolActive(true)"),
            "primero se elimina el área y solo después se ofrece dibujar",
        )
        init = _cuerpo_metodo(self.maps_js, "initRoiTool")
        self.assertIn("handleRoiToggleClick", init)

    def test_tarjeta_flotante_cableada(self):
        """
        El resumen compacto debe publicarse desde el panel y pintarse en el
        mapa, sin sustituir la sección inferior de detalle.
        """
        roi_js = (BASE_DIR / "web" / "js" / "roi.js").read_text(encoding="utf-8")
        main_js = (BASE_DIR / "web" / "js" / "main.js").read_text(encoding="utf-8")

        self.assertIn("this.onStats = options.onStats", roi_js)
        self.assertIn("publishCompactStats", roi_js)
        self.assertIn("this.onStats(null)", roi_js)
        self.assertIn("onStats", main_js)
        self.assertIn("renderRoiBadge", main_js)
        self.assertIn("positionRoiBadge", self.maps_js)
        self.assertIn("L.DomEvent.disableClickPropagation", self.maps_js)
        self.assertIn('id="roiSection"', self.index_html)

    def test_tarjeta_arrastrable_y_fijable(self):
        """
        La tarjeta debe poder moverse con el mouse y conservar la posición
        elegida: si no se fija, cada zoom la devuelve junto a la caja y vuelve
        a tapar el mapa.
        """
        self.assertIn("enableRoiBadgeDrag", self.maps_js)
        self.assertIn("window.addEventListener('pointermove'", self.maps_js)
        self.assertIn("this._roiBadgePinned = true", self.maps_js)
        self.assertIn(
            "this._roiBadgePinned = false",
            _cuerpo_metodo(self.maps_js, "setRoiBounds"),
            "una caja nueva debe volver a colocar la tarjeta",
        )
        self.assertIn(
            "this._roiBadgePinned = false",
            _cuerpo_metodo(self.maps_js, "clearRoi"),
            "al borrar el área se suelta la posición fijada",
        )
        posicion = _cuerpo_metodo(self.maps_js, "positionRoiBadge")
        self.assertIn("if (this._roiBadgePinned)", posicion)

    def test_roi_js_se_carga_antes_de_maps_js(self):
        """maps.js usa ROI_MIN_SPAN_DEG, declarada en roi.js."""
        self.assertLess(
            self.index_html.index('src="js/roi.js'),
            self.index_html.index('src="js/maps.js'),
        )

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_arrastre_completo_produce_un_area_valida(self):
        """
        Ejecuta los manejadores reales de maps.js en Node con un Leaflet mínimo.

        Se extrae el bloque de métodos del ROI tal como está en el archivo (sin
        reescribirlo) para que la prueba falle si vuelve el error de orden.
        """
        guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/maps.js', 'utf8');
const inicio = source.indexOf('  initRoiTool() {');
const fin = source.indexOf('  updatePressureMap(');
if (inicio < 0 || fin < 0 || fin <= inicio) {
  throw new Error('No se pudo aislar el bloque ROI de maps.js');
}
const cuerpo = source.slice(inicio, fin);

function bounds(s, w, n, e) {
  return { getSouth: () => s, getWest: () => w, getNorth: () => n, getEast: () => e };
}
const L = {
  latLngBounds: (a, b) => bounds(
    Math.min(a.lat, b.lat), Math.min(a.lng, b.lng),
    Math.max(a.lat, b.lat), Math.max(a.lng, b.lng)
  ),
  rectangle: (inicial) => {
    let caja = Array.isArray(inicial)
      ? L.latLngBounds(inicial[0], inicial[1])
      : bounds(0, 0, 0, 0);
    return {
      setBounds(nuevo) { caja = nuevo; return this; },
      getBounds() { return caja; },
      addTo() { return this; }
    };
  }
};

const Clase = new Function('L', 'ROI_MIN_SPAN_DEG', `return class { ${cuerpo} }`)(L, 1.0);
const inst = new Clase();

const lats = [];
const lons = [];
for (let v = -10; v >= -12; v -= 0.25) lats.push(Number(v.toFixed(2)));
for (let v = -90; v <= -88; v += 0.25) lons.push(Number(v.toFixed(2)));

const capturado = { bounds: null, toast: null };
Object.assign(inst, {
  roiToolActive: true,
  roiPreview: null,
  roiStart: null,
  _pressureField: { lats, lons, grid: lats.map(() => lons.map(() => 1022)) },
  pressureMap: { removeLayer() {} },
  showRoiToast(mensaje) { capturado.toast = mensaje; },
  setRoiBounds(b) { capturado.bounds = b; },
  setRoiToolActive() {}
});

inst.onRoiMouseDown({ latlng: { lat: -11.9, lng: -89.9 } });
if (inst.roiStart === null) {
  throw new Error('roiStart se perdió durante mousedown');
}
inst.onRoiMouseMove({ latlng: { lat: -10.1, lng: -88.1 } });
const dibujado = inst.roiPreview.getBounds();
if (dibujado.getNorth() - dibujado.getSouth() < 1) {
  throw new Error('el rectángulo de preview no creció durante el arrastre');
}
inst.onRoiMouseUp();

process.stdout.write('RESULT=' + JSON.stringify(capturado));
"""
        resultado = subprocess.run(
            ["node", "-"],
            input=guion,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            resultado.returncode, 0,
            f"Node falló: {resultado.stderr.strip()}",
        )
        salida = [l for l in resultado.stdout.splitlines() if l.startswith("RESULT=")]
        self.assertTrue(salida, f"Salida inesperada: {resultado.stdout!r}")
        datos = json.loads(salida[-1][len("RESULT="):])
        self.assertIsNone(datos["toast"], f"Se rechazó una selección válida: {datos['toast']}")
        caja = datos["bounds"]
        self.assertIsNotNone(caja, "El área no llegó al panel")
        self.assertAlmostEqual(caja["south"], -11.75, places=6)
        self.assertAlmostEqual(caja["north"], -10.25, places=6)
        self.assertAlmostEqual(caja["west"], -89.75, places=6)
        self.assertAlmostEqual(caja["east"], -88.25, places=6)

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_boton_area_alterna_entre_borrar_y_dibujar(self):
        """
        Comprueba el ciclo completo del botón con los métodos reales:
        dibujar → cancelar → borrar el área vigente → volver a habilitar.
        """
        guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/maps.js', 'utf8');
const inicio = source.indexOf('  initRoiTool() {');
const fin = source.indexOf('  updatePressureMap(');
if (inicio < 0 || fin < 0 || fin <= inicio) {
  throw new Error('No se pudo aislar el bloque ROI de maps.js');
}
const cuerpo = source.slice(inicio, fin);

const toggle = { classList: { toggle() {} }, setAttribute() {}, title: '', addEventListener() {} };
globalThis.document = {
  getElementById: (id) => (id === 'roiToggleBtn' ? toggle : null),
  addEventListener() {}
};

const L = { rectangle: () => ({ addTo() { return this; } }) };

const Clase = new Function('L', 'ROI_MIN_SPAN_DEG', `return class { ${cuerpo} }`)(L, 1.0);
const inst = new Clase();
const avisos = [];
Object.assign(inst, {
  roiToolActive: false,
  roiPreview: null,
  roiStart: null,
  roiBounds: null,
  onRoiChange: (b) => avisos.push(b),
  roiLayer: { clearLayers() {} },
  roiLayerAnomaly: { clearLayers() {} },
  pressureMap: {
    getContainer: () => ({ classList: { toggle() {} } }),
    dragging: { disable() {}, enable() {} },
    doubleClickZoom: { disable() {}, enable() {} },
    removeLayer() {}
  }
});

const pasos = [];
inst.handleRoiToggleClick();
pasos.push({ paso: 'sin area', activo: inst.roiToolActive });
inst.handleRoiToggleClick();
pasos.push({ paso: 'cancelar dibujo', activo: inst.roiToolActive });

inst.setRoiBounds({ south: -12, west: -90, north: -10, east: -88 }, { notify: false });
pasos.push({ paso: 'area creada', hayArea: inst.roiBounds !== null });

const avisosPrevios = avisos.length;
inst.handleRoiToggleClick();
pasos.push({
  paso: 'click con area',
  activo: inst.roiToolActive,
  hayArea: inst.roiBounds !== null,
  aviso: avisos.slice(avisosPrevios)
});

inst.handleRoiToggleClick();
pasos.push({ paso: 'click sin area', activo: inst.roiToolActive });

process.stdout.write('RESULT=' + JSON.stringify(pasos));
"""
        resultado = subprocess.run(
            ["node", "-"],
            input=guion,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            resultado.returncode, 0,
            f"Node falló: {resultado.stderr.strip()}",
        )
        salida = [l for l in resultado.stdout.splitlines() if l.startswith("RESULT=")]
        self.assertTrue(salida, f"Salida inesperada: {resultado.stdout!r}")
        pasos = json.loads(salida[-1][len("RESULT="):])

        self.assertTrue(pasos[0]["activo"], "sin área, el botón debe habilitar el dibujo")
        self.assertFalse(pasos[1]["activo"], "un segundo clic debe cancelar el dibujo")
        self.assertTrue(pasos[2]["hayArea"], "el área de prueba no se registró")
        self.assertFalse(pasos[3]["activo"], "con área vigente no debe entrar en modo dibujo")
        self.assertFalse(pasos[3]["hayArea"], "con área vigente el clic debe eliminarla")
        self.assertEqual(pasos[3]["aviso"], [None], "el panel debe recibir el aviso de borrado")
        self.assertTrue(pasos[4]["activo"], "sin área, el clic debe volver a habilitar el dibujo")

    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_tarjeta_flotante_se_pinta_y_se_acota_al_mapa(self):
        """
        Con el área vigente la tarjeta muestra el resumen, se voltea a la
        izquierda si no cabe a la derecha y se oculta cuando no hay datos.
        """
        guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/maps.js', 'utf8');
const inicio = source.indexOf('  initRoiTool() {');
const fin = source.indexOf('  updatePressureMap(');
if (inicio < 0 || fin < 0 || fin <= inicio) {
  throw new Error('No se pudo aislar el bloque ROI de maps.js');
}
const cuerpo = source.slice(inicio, fin);

const card = {
  className: '', hidden: true, innerHTML: '', style: {},
  offsetWidth: 196, offsetHeight: 84,
  setAttribute() {}, appendChild() {},
  querySelector() { return null; }, addEventListener() {}
};
const container = { appendChild() {} };
globalThis.document = { createElement: () => card, getElementById: () => null };

let intersects = true;
const L = {
  DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
  latLngBounds: () => ({})
};
const Clase = new Function('L', 'ROI_MIN_SPAN_DEG', `return class { ${cuerpo} }`)(L, 1.0);
const inst = new Clase();
Object.assign(inst, {
  roiBounds: { south: -43.3, west: -86.5, north: -24.3, east: -74.0 },
  pressureMap: {
    getContainer: () => container,
    getSize: () => ({ x: 800, y: 500 }),
    getBounds: () => ({ intersects: () => intersects }),
    // NW y SE de la caja en píxeles: rectángulo 300..700 x 100..400.
    latLngToContainerPoint: (ll) => (ll[0] === -24.3
      ? { x: 300, y: 100 }
      : { x: 700, y: 400 })
  }
});

const resumen = {
  extent: '43.3–24.3°S · 86.5–74.0°W',
  mean: '1018.8 hPa',
  delta: '+6.2 hPa',
  coverage: '34 %',
  anomaly: '-1.4 hPa (z=-0.4)',
  foot: '3918 celdas · paso 0.25° ≈ 28 km',
  gfs: false
};

const resultados = {};
inst.renderRoiBadge(resumen);
resultados.visible = card.hidden === false;
resultados.contenido = ['1018.8 hPa', '+6.2 hPa', '34 %', '-1.4 hPa (z=-0.4)']
  .every((t) => card.innerHTML.includes(t));
resultados.posicion = { left: card.style.left, top: card.style.top };

inst.renderRoiBadge(null);
resultados.ocultaSinDatos = card.hidden === true;

intersects = false;
inst.renderRoiBadge(resumen);
resultados.fueraDeVista = card.style.visibility;

// Posición fijada por el usuario: no debe volver a la caja al mover el mapa.
inst._roiBadgePinned = true;
card.style.left = '120px';
card.style.top = '80px';
inst.positionRoiBadge();
resultados.fijada = {
  left: card.style.left,
  top: card.style.top,
  visible: card.style.visibility
};

process.stdout.write('RESULT=' + JSON.stringify(resultados));
"""
        resultado = subprocess.run(
            ["node", "-"],
            input=guion,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            resultado.returncode, 0,
            f"Node falló: {resultado.stderr.strip()}",
        )
        salida = [l for l in resultado.stdout.splitlines() if l.startswith("RESULT=")]
        self.assertTrue(salida, f"Salida inesperada: {resultado.stdout!r}")
        datos = json.loads(salida[-1][len("RESULT="):])

        self.assertTrue(datos["visible"], "la tarjeta no se mostró con datos")
        self.assertTrue(datos["contenido"], "faltan métricas en la tarjeta flotante")
        # 700 + 6 + 196 no cabe a la derecha: se abre a la izquierda (98 px)
        # y queda completamente fuera de la caja (98 + 196 = 294 < 300).
        self.assertEqual(datos["posicion"]["left"], "98px")
        self.assertEqual(datos["posicion"]["top"], "100px")
        self.assertTrue(datos["ocultaSinDatos"], "sin datos la tarjeta debe ocultarse")
        self.assertEqual(datos["fueraDeVista"], "hidden",
                         "con la caja fuera de la vista la tarjeta debe ocultarse")
        self.assertEqual(datos["fijada"]["left"], "120px",
                         "la posición fijada por el usuario no debe recalcularse")
        self.assertEqual(datos["fijada"]["top"], "80px")
        self.assertEqual(datos["fijada"]["visible"], "visible")


    @unittest.skipUnless(shutil.which("node"), "Node.js no disponible")
    def test_arrastre_de_la_tarjeta_fija_la_posicion(self):
        """
        Arrastrar mueve la tarjeta, la deja fijada y la acota al mapa; al
        soltar se retiran los escuchas para no dejar arrastres colgados.
        """
        guion = r"""
const fs = require('fs');
const source = fs.readFileSync('web/js/maps.js', 'utf8');
const inicio = source.indexOf('  initRoiTool() {');
const fin = source.indexOf('  updatePressureMap(');
if (inicio < 0 || fin < 0 || fin <= inicio) {
  throw new Error('No se pudo aislar el bloque ROI de maps.js');
}
const cuerpo = source.slice(inicio, fin);

const handlers = {};
const windowListeners = {};
const card = {
  hidden: false, innerHTML: '', style: { left: '100px', top: '50px' },
  offsetWidth: 196, offsetHeight: 84,
  classList: { add() {}, remove() {} },
  setAttribute() {}, appendChild() {},
  querySelector() { return null; },
  addEventListener: (tipo, fn) => { handlers[tipo] = fn; }
};
globalThis.document = { createElement: () => card, getElementById: () => null };
globalThis.window = {
  addEventListener: (tipo, fn) => { windowListeners[tipo] = fn; },
  removeEventListener: (tipo) => { delete windowListeners[tipo]; }
};

const L = {
  DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
  latLngBounds: () => ({})
};
const Clase = new Function('L', 'ROI_MIN_SPAN_DEG', `return class { ${cuerpo} }`)(L, 1.0);
const inst = new Clase();
Object.assign(inst, {
  roiBounds: { south: -43.3, west: -86.5, north: -24.3, east: -74.0 },
  pressureMap: {
    getSize: () => ({ x: 800, y: 500 }),
    getContainer: () => ({ appendChild() {} })
  }
});

inst.enableRoiBadgeDrag(card);
const evento = (x, y) => ({
  button: 0, clientX: x, clientY: y, target: null,
  preventDefault() {}, stopPropagation() {}
});

handlers.pointerdown(evento(200, 150));
windowListeners.pointermove(evento(260, 190));
const normal = {
  left: card.style.left,
  top: card.style.top,
  fijada: inst._roiBadgePinned === true
};

// Arrastre fuera del mapa: debe quedar acotado al contenedor.
windowListeners.pointermove(evento(9999, 9999));
const acotada = { left: card.style.left, top: card.style.top };

windowListeners.pointerup(evento(9999, 9999));
const soltada = { escuchasRestantes: Object.keys(windowListeners).length };

process.stdout.write('RESULT=' + JSON.stringify({ normal, acotada, soltada }));
"""
        resultado = subprocess.run(
            ["node", "-"],
            input=guion,
            cwd=str(BASE_DIR),
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(
            resultado.returncode, 0,
            f"Node falló: {resultado.stderr.strip()}",
        )
        salida = [l for l in resultado.stdout.splitlines() if l.startswith("RESULT=")]
        self.assertTrue(salida, f"Salida inesperada: {resultado.stdout!r}")
        datos = json.loads(salida[-1][len("RESULT="):])

        self.assertEqual(datos["normal"]["left"], "160px",
                         "el arrastre debe mover la tarjeta con el puntero")
        self.assertEqual(datos["normal"]["top"], "90px")
        self.assertTrue(datos["normal"]["fijada"],
                        "arrastrar debe fijar la tarjeta para que no vuelva a la caja")
        self.assertEqual(datos["acotada"]["left"], "598px",
                         "la tarjeta no puede salir del mapa por la derecha")
        self.assertEqual(datos["acotada"]["top"], "410px",
                         "la tarjeta no puede salir del mapa por abajo")
        self.assertEqual(datos["soltada"]["escuchasRestantes"], 0,
                         "al soltar deben retirarse los escuchas de arrastre")


if __name__ == "__main__":
    unittest.main()
