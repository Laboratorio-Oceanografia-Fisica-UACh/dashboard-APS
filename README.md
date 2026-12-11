# Dashboard Científico del Anticiclón del Pacífico Sur (APS)
### Laboratorio de Oceanografía Física (LOFA) — Universidad Austral de Chile (UACh)

[![Licence: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![GitHub Pages](https://img.shields.io/badge/Deploy-GitHub%20Pages-brightgreen.svg)](https://laboratorio-oceanografia-fisica-uach.github.io/dashboard-anticiclon-pacifico/)
[![Data Pipeline](https://img.shields.io/badge/Pipeline-Python%20%7C%20xarray-orange.svg)](pipeline/)
[![Open Science](https://img.shields.io/badge/Open%20Science-Reproducible-informational.svg)](#ciencia-abierta-y-reproducibilidad)

<p align="center">
  <img src="web/assets/img/logo_lofa.png" alt="Logo LOFA UACh" width="220"/>
</p>


> [!WARNING]
> ### ⚠️ Estado del Proyecto: Fase Experimental y en Desarrollo Activo
> **Este proyecto y su plataforma web se encuentran actualmente en fase de pruebas, calibración y desarrollo técnico.**  
> Los datos, algoritmos de seguimiento, mapas e indicadores aquí presentados **NO están calificados como referencia definitiva ni 100% fidedigna para la navegación, operaciones marítimas, peritajes, faenas pesqueras ni toma de decisiones críticas o institucionales**. Su propósito en esta etapa es estrictamente experimental, académico y de investigación metodológica interna.

---

##  Acerca del Proyecto

El **Anticiclón del Pacífico Sur (APS)** es el principal modulador de la variabilidad atmosférica y oceanográfica a lo largo de las costas de Chile y Perú, gobernando el régimen de vientos favorables a la surgencia costera, la radiación solar y la dinámica del Sistema de Corrientes de Humboldt.

Este proyecto es una plataforma web científica de **código abierto y acceso público**, desarrollada por el **Laboratorio de Oceanografía Física (LOFA)** del *Instituto de Ciencias Marinas y Limnológicas* de la **Universidad Austral de Chile (UACh)**. 

### Objetivos:
1. **Monitoreo Continuo e Histórico:** Visualizar la posición (latitud, longitud) e intensidad (PSA en hPa) del núcleo del APS sobre el archivo ERA5 (1940+) y la ventana operativa publicada en la web (1993–2026).
2. **Comparación Multimodelo y Pronóstico Operativo:** Contrastar de forma interactiva el reanálisis ERA5, la climatología de referencia histórica y los pronósticos numéricos operativos globales a 7 días (NOAA GFS). El reanálisis NCEP/NCAR queda como módulo legado en cuarentena y no se mezcla con las series versionadas.
3. **Validación Estadística Inter-Modelo (Skill Scores):** Evaluar cuantitativamente la precisión de los modelos frente a las observaciones de referencia mediante métricas estandarizadas en oceanografía física (RMSE, BIAS, Correlación de Pearson $r$, distancia espacial y el índice de Willmott $d$).
4. **Análisis de Anomalías y Bloqueos:** Identificar desplazamientos o intensificaciones anómalas respecto al ciclo anual climatológico medio, detectando patrones de bloqueo atmosférico y condiciones asociadas a olas de calor marinas (*Marine Heatwaves*).
5. **Ciencia Abierta y Reproducible:** Código 100% auditable y datasets consolidados disponibles para descarga directa en formatos estándar abiertos (CSV y JSON).

---

## 📊 Módulos del Dashboard V6.0

- **🗺️ Cartografía Sinóptica e Isobaras Dinámicas (Marching Squares 2D):**  
  Mosaicos cartográficos de alta definición con visualización del **Par Dinámico**: **Núcleo Continuo Submalla (+)** en dorado y **Centroide de Masa (◇)** en cyan eléctrico, unidos por el vector geodésico de desacople. Trazo destacado de la **Isóbara Crítica de 1020 hPa** y herramienta **▣ Área** para delimitar un área de monitoreo (ROI) visual/exploratoria sobre la rejilla real publicada.

- **🌀 Diagrama de Fase Espacial 2D (Longitud vs. Latitud):**  
  Espacio de fase cinemático interactivo (Plotly.js) que mapea la trayectoria del Núcleo y del Centroide con etiquetas de referencia para cuatro configuraciones sinópticas: *Retracción Oceánica*, *Cuña Costera (Chile Central)*, *Bloqueo Patagónico Austral* y *Simetría Estival Típica*. La clasificación formal se realiza con el vector $D_{nc}/\theta$; las etiquetas del gráfico son orientativas.

- **📈 Series Temporales Multimodelo (Plotly.js):**  
  5 paneles sincronizados que cubren: 1) Intensidad central $P_{\max}$ y espesor efectivo $\bar{H}$, 2) Cinemática latitudinal y longitudinal del par dinámico, 3) Extensión areal $A_{1020}$ y masa barométrica $I_{\text{vol}}$, 4) Desacople geodésico $D_{nc}$.

- **🎛️ Selector Multimodelo (Drawer Lateral):**  
  Superposición de productos observacionales y de pronóstico:
  1. *ERA5 Reanálisis (ECMWF)*: Verdad observacional con asimilación 4D-Var de scatterómetros y altimetría satelital.
  2. *Climatología Normal OMM (1994–2023)*: Línea base estándar de 30 años de la era satelital moderna.
  3. *NOAA GFS (Pronóstico Operativo +7 Días)*: Modelo numérico sinóptico global de ecuaciones primitivas (NCEP/NOAA, ciclo 00Z).

- **🧭 Dominios Separados y Campo Crudo (V6.0):**  
  El **dominio de visualización** `[-56°, -10°] × [-130°, -70°]` gobierna descargas, rejillas, mapas, ROI y las métricas de masa. La capa visual y el ROI usan la rejilla publicada con convolución normalizada de `σ = 1.0` celda nativa y tope efectivo en -70.5°W; los últimos 90 días se publican a `0.25°` (~28 km) y el archivo histórico 1993–2026 a `0.5°` (~55 km). Las métricas de masa usan `east_cap=None`. El **núcleo subtropical** se busca solo en la banda `[-40°, -21°] × [-118°, -74°]` con límite costero en 73°W, evitando altas subpolares y la orografía andina. Todas las métricas científicas usan el **campo MSLP crudo**; el suavizado gaussiano es exclusivamente visual. La climatología OMM 1994–2023 se calcula promediando primero los campos medios mensuales crudos de cada año.

- **📓 Metodología de Cálculo:**  
  El modal ℹ️ *método* y `docs/METODOLOGIA.md` §7 reproducen la lógica del cuaderno de investigación (funciones, agregación diaria/mensual/climatológica y diferencias con el pipeline operativo), para que el usuario no necesite abrir el cuaderno original.

- **🔖 Versionado de Algoritmo:**  
  `ALGORITHM_VERSION = "v6.0_notebook_band"` se sella en el caché ERA5, el historial GFS, el payload web y la climatología. Cualquier caché sin la versión vigente se invalida y recomputa para impedir mezclas metodológicas. `download_ncep_reanalysis.py` queda en cuarentena y no se integra al payload.

- **🧪 Suite de Validación y Física (`tests/test_aps_physics.py`):**  
  Pruebas automatizadas de curvatura negativa en el Hessiano ($\det(H) > 10^{-4}$), continuidad del centroide adaptativo en el colapso estacional de mayo ($P_{\max} < 1020\text{ hPa}$), preferencia del núcleo subtropical, equivalencia numérica con el cuaderno de investigación, y cero penetración de centros en tierra continental mediante Natural Earth 10m.

- **📥 Descarga de Datos Científicos:**  
  Exportación directa de la serie temporal consolidada multimodelo en CSV (`aps_multimodel_metrics_lofa.csv`) y JSON estructurado (`latest_aps_data.json`).

---

## 🛠️ Arquitectura Técnica

El proyecto opera bajo una arquitectura desacoplada basada en estándares web abiertos y procesamiento científico automatizado:

1. **Pipeline de Datos (`pipeline/`):**
   - Scripts en Python con librerías científicas (`xarray`, `netCDF4`, `numpy`, `scipy`, `pandas`, `shapely`, `pyshp`).
   - `spatial_geometry.py`: Máscara continental Natural Earth 10m vía Shapely 2.0+ `contains_xy`, elemento diferencial de área esférico $dA(\phi)$, y convolución normalizada marina (supresión del efecto muro).
   - `calculate_aps_metrics.py`: Núcleo subtropical en banda 21–40°S (`find_subtropical_center`), ajuste cuadrático 2D submalla (`fit_quadratic_2d`), centroide adaptativo, métricas de masa sobre campo crudo ($A_{1020}, I_{\text{vol}}, \bar{H}$), desacople geodésico ($D_{nc}, \theta$) y climatología OMM 1994–2023 calculada sobre campos medios mensuales (`--method field`).
   - `download_era5.py`: Descarga automatizada de campos horarios de MSLP desde Copernicus CDS.
   - `download_ncep_reanalysis.py`: **Módulo legado en cuarentena**. Se conserva como referencia, pero no se ejecuta en cron, no alimenta el payload y no se mezcla con las series versionadas ERA5/GFS.
   - `download_gfs_forecast.py`: Extracción directa de pronósticos operativos a 7 días vía NOAA NOMADS.
   - `paths.py` y `file_utils.py`: Resolución de rutas desde la raíz del proyecto y escritura segura de archivos.
2. **Frontend (`web/`):**
   - Interfaz web reactiva en HTML5 semántico, CSS3 modular (tema *Deep Abyss*) y JavaScript Vanilla con Leaflet.js y Plotly.js, libre al 100% de dependencias de frameworks y de residuos del índice de Bakun.

---

## 📁 Estructura del Repositorio

```text
dashboard-anticiclon-pacifico/
├── .github/workflows/              # Automatización y despliegue continuo
├── data/
│   ├── raw/                        # Datos brutos NetCDF / GRIB (ignorados por Git)
│   │   ├── mean_sea_level_pressure/ # NetCDF anuales de ERA5
│   │   └── ncep_reanalysis/        # NetCDF anuales de NCEP/NCAR
│   ├── temp/                       # Archivos temporales de descargas y GFS
│   ├── processed/                  # Métricas consolidadas en JSON y CSV
│   └── shapefiles/                 # Máscara continental Natural Earth 10m
├── pipeline/                       # Pipeline científico en Python
│   ├── paths.py                    # Resolución de rutas desde la raíz del proyecto
│   ├── file_utils.py               # Validación y escritura segura de archivos
│   ├── spatial_geometry.py         # Geometría esférica, Natural Earth 10m y convolución
│   ├── calculate_aps_metrics.py    # Submalla 2D, Par Dinámico, masa y desacople
│   ├── download_era5.py            # Descarga de reanálisis ERA5 Copernicus
│   ├── download_ncep_reanalysis.py # Legado en cuarentena (no operativo)
│   ├── download_gfs_forecast.py    # Descarga operativa de pronóstico NOAA GFS
│   └── requirements.txt            # Dependencias científicas
├── tests/                          # Suite de pruebas unitarias geofísicas
│   └── test_aps_physics.py         # Pruebas de submalla, mayo, costas y desacople
├── web/                            # Visualizador web interactivo
│   ├── index.html                  # Estructura principal, KPIs y modales KaTeX
│   ├── styles/                     # Sistema de diseño CSS moderno
│   ├── js/                         # Orquestador (main), mapas (maps) y gráficos (charts)
│   ├── data/                       # Archivos JSON y CSV para el navegador y descarga
│   └── assets/                     # Recursos gráficos y logo institucional LOFA
├── docs/                           # Documentación oceanográfica y metodológica
│   └── METODOLOGIA.md              # Ecuaciones físicas del Par Dinámico y Masa V6.0
├── CITATION.cff                    # Metadatos estandarizados para citar este software
├── LICENSE                         # Licencia libre GNU AGPLv3
└── README.md
```

---

## 🌐 Acceso Directo a la Plataforma Web

Cualquier usuario, investigador o tomador de decisiones puede consultar el dashboard directamente desde su navegador web **sin necesidad de instalar software, clonar repositorios ni configurar entornos**:

👉 **[Acceder al Observatorio del APS en Vivo](https://laboratorio-oceanografia-fisica-uach.github.io/dashboard-APS/)** 

---

## 💻 Reproducibilidad y Código Fuente

Para investigadores que deseen auditar las rutinas numéricas, verificar la reproducibilidad de los cálculos o procesar sus propios campos de reanálisis, las instrucciones de ejecución técnica están disponibles a continuación:

<details>
<summary><b>🛠️ Desplegar para ver instrucciones de ejecución local del pipeline (Python)</b></summary>

### 1. Clonar el repositorio
```bash
git clone https://github.com/Laboratorio-Oceanografia-Fisica-UACh/dashboard-anticiclon-pacifico.git
cd dashboard-anticiclon-pacifico
```

### 2. Requisitos del sistema

- **Python 3.11 o superior** (recomendado).
- **Credenciales de Copernicus CDS** para descargar ERA5.
- **`cfgrib` y `eccodes`** para procesar el pronóstico GFS en GRIB2. Se instalan con `pipeline/requirements.txt`.
- Espacio en disco suficiente para los NetCDF anuales de ERA5 y NCEP.

> [!TIP]
> En algunos sistemas, `eccodes` puede requerir librerías adicionales del sistema. Si la instalación falla, revisa la documentación de `eccodes` o instálalo desde `conda-forge`.

### 3. Configurar el entorno de Python

> [!TIP]
> Si utilizas **Fish Shell** (muy común en Arch Linux), debes activar con `source venv/bin/activate.fish`. O bien, puedes invocar los binarios directamente sin activar el entorno.

**Opción A: Invocación directa (Universal para Bash, Zsh y Fish — recomendada en Arch Linux):**
```bash
python3 -m venv venv
./venv/bin/pip install -r pipeline/requirements.txt
```

**Opción B: Activando el entorno según tu shell:**
- **Bash / Zsh:**
  ```bash
  python3 -m venv venv
  source venv/bin/activate
  pip install -r pipeline/requirements.txt
  ```
- **Fish Shell:**
  ```fish
  python3 -m venv venv
  source venv/bin/activate.fish
  pip install -r pipeline/requirements.txt
  ```
- **Windows (PowerShell):**
  ```powershell
  py -3 -m venv venv
  .\venv\Scripts\python -m pip install -r pipeline\requirements.txt
  ```

### 4. Configurar credenciales de Copernicus CDS

1. Crea una cuenta en el [Climate Data Store](https://cds.climate.copernicus.eu/).
2. Acepta la licencia del dataset **ERA5 single levels**.
3. Copia el bloque de credenciales que aparece en tu perfil de CDS.
4. Guárdalo en:
   - Linux/macOS: `~/.cdsapirc`
   - Windows: `%USERPROFILE%\.cdsapirc`

El archivo debe tener este formato, usando los valores exactos que entrega Copernicus:

```text
url: <URL indicada por Copernicus>
key: <TU-API-KEY>
```

> [!WARNING]
> No versiones `~/.cdsapirc` ni claves reales en el repositorio.

### 5. Estructura de `data/`

El repositorio versiona la estructura mínima mediante archivos `.gitkeep`, pero **no incluye datos crudos pesados**:

- `data/raw/mean_sea_level_pressure/`: NetCDF anuales de ERA5.
- `data/raw/ncep_reanalysis/`: NetCDF anuales de NCEP/NCAR.
- `data/temp/`: descargas temporales y archivos GFS.
- `data/processed/`: métricas consolidadas en JSON y CSV.
- `data/shapefiles/`: máscara continental Natural Earth 10m.

Los scripts resuelven las rutas relativas contra la raíz del proyecto. Se pueden ejecutar desde cualquier directorio; las rutas absolutas se respetan tal cual.

### 6. Orden recomendado de ejecución

```bash
# 1. Descargar ERA5 (requiere credenciales CDS)
./venv/bin/python pipeline/download_era5.py --years 2024

# 2. Calcular métricas V6.0 (anuales + mensuales, caché versionada)
./venv/bin/python pipeline/calculate_aps_metrics.py --recompute-all

# 3. Climatología OMM sobre campos medios mensuales crudos y su rejilla ROI
./venv/bin/python pipeline/compute_climatology.py --method field \
  --input-dir data/raw/mean_sea_level_pressure --start-year 1994 --end-year 2023
./venv/bin/python pipeline/export_climatology_grid.py

# 4. Descargar y archivar el pronóstico GFS de 7 días
./venv/bin/python pipeline/download_gfs_forecast.py --archive --strict

# 5. Reconstruir el payload web desde la caché versionada
./venv/bin/python pipeline/build_dashboard.py --from-cache \
  --active-start-year 1993 --active-end-year 2026

# 6. Verificar el pronóstico GFS contra ERA5 por fecha exacta
./venv/bin/python pipeline/verify_gfs_forecast.py
```

En Windows, reemplaza `./venv/bin/python` por `.\venv\Scripts\python`.

### 7. Ver el dashboard o recalcular métricas

- **Solo ver el dashboard:** un clon limpio ya incluye los archivos procesados en `web/data/`. Basta con servir `web/`.
- **Recalcular métricas:** necesitas los NetCDF crudos en `data/raw/mean_sea_level_pressure/`. El pipeline falla con un mensaje explícito si no encuentra datos.
- **NCEP/NCAR:** módulo **legado en cuarentena**. No se ejecuta en cron, no está integrado al dashboard ni al JSON principal y su física no se mezcla con las series versionadas ERA5/GFS.
- **GFS:** requiere `cfgrib` y `eccodes`; si faltan, el script lo informa antes de consultar NOAA.

### 8. Servidor de prueba local
Para visualizar la interfaz web de inmediato:
```bash
python3 -m http.server 8000 --directory web
```
Abre en tu navegador: `http://localhost:8000`

### 9. Ejecutar las pruebas
```bash
./venv/bin/python -m unittest discover -s tests -v
```

### 10. Automatización en GitHub Actions

Los workflows desatendidos viven en `.github/workflows/`:

| Workflow | Frecuencia | Función |
|---|---|---|
| `update_gfs.yml` | Diario, 06:15 UTC | Descarga GFS (+7 días), reconstruye el payload, verifica contra ERA5 y despliega Pages |
| `update_era5.yml` | Día 8 de cada mes, 12:00 UTC | Descarga el mes anterior desde Copernicus CDS, hace upsert en la caché, reconstruye y despliega |
| `tests.yml` | Push / Pull Request | Ejecuta la suite geofísica y verifica las interfaces CLI |
| `sync-from-nas.yml` | Manual (`workflow_dispatch`) | Sincroniza NetCDF históricos desde el NAS; no bloquea la operación diaria |

Configura en **Settings → Secrets and variables → Actions**:

- `CDSAPI_KEY`: Token personal de Copernicus CDS para `update_era5.yml` (Ver guía detallada en [docs/GUIA_CREDENCIALES_COPERNICUS.md](docs/GUIA_CREDENCIALES_COPERNICUS.md)).
- `CDSAPI_URL`: *(Opcional)* URL de la API de Copernicus (por defecto `https://cds.climate.copernicus.eu/api`).
- Opcionales para el NAS: `TS_AUTHKEY`, `NAS_HOST`, `NAS_USER`, `NAS_DATA_ROOT`, `NAS_SSH_KEY`, `NAS_KNOWN_HOSTS`.

El flujo diario/mensual no depende del NAS: la caché CSV es la fuente de verdad operativa y los NetCDF crudos solo se necesitan para reprocesos completos.

</details>

---

**Atribución Institucional:**  
Laboratorio de Oceanografía Física (LOFA)  
Instituto de Ciencias Marinas y Limnológicas (ICML)  
Facultad de Ciencias — Universidad Austral de Chile  
Valdivia, Chile.

---

## Declaración de Transparencia: Uso de Asistencia por Inteligencia Artificial para el desarrollo de código y revisión por miembros del proyecto

El desarrollo del código de este repositorio ha contado con la colaboración de **agentes de Inteligencia Artificial (IA)** como herramientas de asistencia técnica avanzada en programación.

No obstante, se establece como principio irrenunciable que **la totalidad del código, los modelos físicos, las formulaciones matemáticas y las salidas de datos son auditados, validados y supervisados por un miembro del equipo científico antes de la aprobación y ejecución de cada *commit***. La responsabilidad final sobre la precisión oceanográfica, la consistencia de las métricas y la veracidad de los resultados recae de manera exclusiva en los miembros del proyecto.

---

##  Licencia y Atribución

Este proyecto es software libre y se distribuye bajo la licencia **GNU Affero General Public License v3.0 (AGPLv3)**. Consulta el archivo [LICENSE](LICENSE) para más detalles.