# Metodología de Cálculo y Dinámica Físico-Oceanográfica del Anticiclón del Pacífico Sur (APS / ASPS)
### Laboratorio de Oceanografía Física (LOFA) — Universidad Austral de Chile (UACh)
*Documento Técnico y Metodológico de Referencia para el Observatorio Multimodelo del APS*  
*Versión:* 6.0 (Diciembre 2026) — `ALGORITHM_VERSION = v6.0_notebook_band`  
*Director Científico:* Dr. José Garcés Vargas  
*Licencia:* GNU Affero General Public License v3 (AGPLv3)

---

## 1. Fundamentos Geofísicos y Oceanográficos del APS

El **Anticiclón del Pacífico Sur (APS)** (*South Pacific Subtropical Anticyclone, ASPS / SPH*) constituye la entidad barométrica motora fundamental de la circulación atmósfera-océano en el Pacífico Suroriental y a lo largo de las costas de Chile y Perú.

```
                              CELDA DE HADLEY
              Ecuador (0°)                       Subtrópico (30°S)
                   ▲                                     │
    Ascenso        │                                     ▼  Subsidencia Adiabática
    Convectivo     │                                  ┌─────┐
    Intertropical  │                                  │ APS │ (Núcleo Submalla + Centroide)
                   └──────────────────────────────────┤     │
                                                      └─────┘
                                                         │
                                                         ▼
                                            Campo de Sobrepresión Barométrica
                                       Masa Integrada (I_vol) y Área (A_1020)
                                                         │
                                                         ▼ Ondas de Rossby / Bloqueo
                                            DESACOPLE NÚCLEO–CENTROIDE (D_nc, θ)
                                            • D_nc < 300 km: Régimen Concéntrico Simétrico
                                            • θ ∈ [30°, 120°]: Cuña Costera / Compresión (Chile Central)
                                            • θ ∈ [120°, 210°]: Bloqueo Patagónico Austral (Norpatagonia)
```

### 1.1 Balance Dinámico y Subsidencia Subtropical
El APS es una componente de gran escala de la rama descendente de la **Celda de Hadley**. En torno a los $25^\circ\text{S} - 35^\circ\text{S}$, masas de aire secas provenientes de la alta troposfera descienden mediante subsidencia adiabática dinámica. Al comprimirse, la masa de aire se calienta adiabáticamente, originando una pronunciada **inversión térmica de subsidencia** entre los $600\text{ m}$ y $1200\text{ m}$ sobre el nivel del mar.

### 1.2 Balance Geostrófico
A escala sinóptica, las fuerzas dominantes en la atmósfera libre sobre el océano son la Fuerza del Gradiente Horizontal de Presión ($\vec{F}_P$) y la Aceleración Aparente de Coriolis ($\vec{F}_C$):
$$-\frac{1}{\rho_a} \nabla_h P - f \hat{k} \times \vec{V}_g = 0$$
Donde $f = 2\Omega \sin\phi < 0$ en el Hemisferio Sur, lo que imprime una circulación anticiclónica en sentido antihorario (levógiro).

---

## 2. Dominio Espacial y Fuentes de Datos

### 2.1 Dominios Separados: Visualización y Núcleo Subtropical

El observatorio distingue dos dominios con responsabilidades diferentes.

**Dominio de visualización** (descarga, rejillas 2D, mapas, ROI, $A_{1020}$,
$I_{\text{vol}}$, $H_{\text{eff}}$ y centroide):

$$\Omega_{\text{display}} = \{ (\phi, \lambda) \mid -56.0^\circ\text{S} \le \phi \le -10.0^\circ\text{S}, \ -130.0^\circ\text{W} \le \lambda \le -70.0^\circ\text{W} \}$$

Es un subconjunto estricto de la descarga ERA5 `[-10, -130, -56, -65]`. La
máscara Natural Earth 10m se aplica **sin tope artificial de -70.5°W** para las
métricas científicas; la capa visual conserva el tope en $-70.5^\circ\text{W}$
para suprimir el efecto muro andino.

**Ventana exclusiva del núcleo subtropical** (detección del máximo del APS):

$$\Omega_{\text{core}} = \{ (\phi, \lambda) \mid -40.0^\circ\text{S} \le \phi \le -21.0^\circ\text{S}, \ -118.0^\circ\text{W} \le \lambda \le -74.0^\circ\text{W}, \ \lambda \le -73.0^\circ\text{W} \}$$

Esta separación evita que altas migratorias subpolares (por ejemplo, un máximo
más intenso cerca de $-50^\circ\text{S}$/$-125^\circ\text{W}$) o la orografía
andina capturen el núcleo. El dominio de publicación llega a $-70^\circ\text{W}$,
pero la máscara visual efectiva termina en $-70.5^\circ\text{W}$; el ROI es un
producto visual/exploratorio sobre esa rejilla y usa el mes calendario para su
anomalía WMO. El centroide añade el límite costero
$\lambda \le -72.0^\circ\text{W}$.

### 2.2 Caja de Monitoreo Norpatagonia
Para diagnosticar la intrusión de dorsales de bloqueo hacia los fiordos y canales chilenos:
$$\Omega_{\text{patagonia}} = \{ (\phi, \lambda) \mid -45.0^\circ\text{S} \le \phi \le -41.0^\circ\text{S}, \ -78.0^\circ\text{W} \le \lambda \le -72.0^\circ\text{W} \}$$

> **Nota de vigencia:** esta caja se conserva únicamente como serie de investigación ($p_{\text{patagonia}}$) en los CSV y JSON del pipeline. No forma parte de la interfaz web: la exploración espacial se realiza con la herramienta **▣ Área** (ROI) del mapa de presión.

### 2.3 Climatología Normal Estándar OMM (1994–2023)
Se utiliza como línea base la normal climática internacional de 30 años recomendada por la Organización Meteorológica Mundial (OMM), correspondiente a la era satelital moderna de asimilación variacional 4D-Var en ERA5.

El método vigente (`--method field`) agrupa los NetCDF crudos 1994–2023 en
**campos medios mensuales por año**, promedia equiponderadamente esos campos
entre los 30 años y calcula `find_subtropical_center`, $A_{1020}$, $I_{\text{vol}}$,
$H_{\text{eff}}$ y centroide sobre cada **campo medio mensual crudo**. No se
promedian métricas diarias. La serie diaria del gráfico es una interpolación
estacional (`generate_doy_climatology_series`) de las 12 medias mensuales.

---

## 3. Formulación Matemática del Par Dinámico (V6.0)

### 3.1 Corrección Esférica: Elemento de Área Diferencial $dA(\phi)$
$$dA(\phi) = R_{\oplus}^2 \cdot \cos\left(\frac{\pi \phi}{180}\right) \cdot \left(\frac{\pi \Delta\phi}{180}\right) \cdot \left(\frac{\pi \Delta\lambda}{180}\right) \quad [\text{km}^2]$$
Con $R_{\oplus} = 6371.0088\text{ km}$ y $\Delta\phi = \Delta\lambda = 0.25^\circ$.

### 3.2 Detección del Núcleo Subtropical (`find_subtropical_center`)
Réplica de `find_subtropical_monthly_center` del notebook institucional. Sobre
el **campo MSLP crudo**:

1. Se enmascara tierra (`ocean_mask`) y todo punto $\lambda > -73.0^\circ\text{W}$.
2. Se calculan máximos locales con `maximum_filter(size=7)` y se anulan dos
   celdas de borde.
3. Se elige el candidato de mayor presión dentro de $\Omega_{\text{core}}$. Si
   no existe, se usa el respaldo $[-38^\circ, -22^\circ]\times[-115^\circ, -75^\circ]$
   y se documenta como `core_band = "fallback"`.
4. En la ventana $5 \times 5$ del ajuste, las celdas de tierra se reemplazan por
   $P_{\max}^{\text{local}} - 5.0\text{ hPa}$ para no romper el gradiente.

### 3.3 Ajuste Parabólico 2D Submalla (`fit_quadratic_2d`)
Para superar la limitación de nodos discretos de $0.25^\circ$ y resolver el vértice continuo:
$$P(x, y) = a x^2 + b y^2 + c x y + d x + e y + f$$
Ajustado por Mínimos Cuadrados Ordinarios en ventana $5 \times 5$ ($w=2$) centrada en el máximo discreto. En el vértice continuo $\nabla P = 0$:
$$\begin{pmatrix} 2a & c \\ c & 2b \end{pmatrix} \begin{pmatrix} x_{\text{opt}} \\ y_{\text{opt}} \end{pmatrix} = -\begin{pmatrix} d \\ e \end{pmatrix}$$

**Condiciones Físicas de Validación (Hessiano):**
1. Al menos 9 puntos válidos en el flujo operativo (6 en la réplica del notebook).
2. $a < 0$, $b < 0$ (concavidad negativa).
3. $\det(H) = 4ab - c^2 > 10^{-4}$ (extremo cerrado estable).
4. $|x_{\text{opt}}| \le 0.35^\circ$, $|y_{\text{opt}}| \le 0.35^\circ$ (confinamiento submalla).
5. Consistencia física $|P_{\text{fit}} - P_{\text{disc}}| < 3.0\text{ hPa}$.
6. **Salvaguarda costera:** Si $(\phi_{\max}, \lambda_{\max})$ cae sobre la máscara continental Natural Earth 10m, se recurre al nodo discreto marino.

### 3.4 Extensión Areal ($A_{1020}$) y Masa Integrada ($I_{\text{vol}}$)
Ambas se calculan sobre el **campo crudo** y la máscara oceánica sin tope
-70.5°W. El umbral es siempre fijo en $1020.0\text{ hPa}$:
$$A_{1020} = \frac{1}{10^6} \sum_{\text{mar}, P \ge 1020} dA(\phi) \quad \left[10^6\text{ km}^2\right]$$
$$I_{\text{vol}} = \frac{1}{10^6} \sum_{\text{mar}} \max(P - 1020.0, \, 0.0) \cdot dA(\phi) \quad \left[\text{hPa} \cdot 10^6\text{ km}^2\right]$$
$$\bar{H}_{\text{eff}} = \frac{I_{\text{vol}}}{A_{1020}} \quad [\text{hPa}]$$

### 3.4.1 Interpretación Geométrica del Relieve Barométrico (Bloque C)

La Masa Barométrica Integrada admite una lectura geométrica exacta. Si se
define la superficie de sobrepresión

$$z(\phi, \lambda) = \max\left(P(\phi, \lambda) - 1020.0, \; 0\right) \quad [\text{hPa}]$$

el volumen encerrado bajo ella es, por definición, la propia integral:

$$I_{\text{vol}} = \int\!\!\int_{\text{mar}} z(\phi,\lambda)\, dA(\phi)$$

Por lo tanto el relieve 3D del cliente **no es una simulación ni una
aproximación**: es la representación de la misma cantidad ya publicada. Tres
consecuencias operativas:

1. **La altura del relieve es presión, no geometría.** El eje vertical se rotula
   siempre «Sobrepresión (P − 1020 hPa)». No existen "metros" ni altura física
   en esta vista, y por lo tanto tampoco una exageración vertical geográfica: lo
   que se declara en pantalla es la equivalencia de escala
   $1\ \text{hPa} \equiv k \cdot \Delta x_{\text{km}} / z_{\max}$ km.

2. **La superficie publicada es la capa visual.** Las rejillas de
   `web/data/grids/**` contienen $P_{\text{smooth}}$ ($\sigma = 1$ celda nativa,
   §4). Por eso la vista 3D **nunca** calcula las métricas oficiales: $A_{1020}$,
   $I_{\text{vol}}$ y $\bar{H}_{\text{eff}}$ se leen del payload, calculados por
   el pipeline sobre el campo crudo. La integral recalculada en el cliente se
   usa solo como **auditoría de coherencia**, con tolerancia dependiente de la
   resolución publicada:

   | Resolución | Tolerancia de auditoría | Diferencia medida en el archivo real |
   |---|---|---|
   | $0.25^\circ$ (ventana reciente) | $\lvert \Delta \rvert \le 1.0\%$ | $-0.14\%$ … $-1.77\%$ |
   | $0.5^\circ$ (archivo 1993–2026) | $\lvert \Delta \rvert \le 2.5\%$ | $-0.07\%$ … $+1.30\%$ |

   Bajo $I_{\text{vol}} < 5\ \text{hPa}\cdot10^6\text{km}^2$ el porcentaje deja de
   ser informativo y se muestra solo la diferencia absoluta. La diferencia mide
   el artefacto de suavizado y remuestreo, **no** un error de la métrica oficial.

3. **Equivalente hidrostático de masa.** Con presión superficial, la masa de la
   columna por unidad de área es $p/g$. La sobrepresión integrada admite entonces
   una lectura en masa excedente:
   $$m = \frac{1}{g}\int\!\!\int_{\text{mar}} \Delta P\, dA, \qquad g = 9.80665\ \text{m s}^{-2}$$
   con $1\ \text{hPa}\cdot10^6\text{km}^2 = 10^{14}\ \text{N}$. Se rotula siempre
   «Masa de atmósfera excedente (equivalente hidrostático)» y **no** debe
   confundirse con masa de agua ni con transporte integrado de vapor (IVT).

**Advertencia de dominio (hallazgo del archivo real).** $A_{1020}$ e
$I_{\text{vol}}$ integran sobre `DISPLAY_DOMAIN` ($10^\circ$S–$56^\circ$S),
mientras el núcleo subtropical se busca solo en `CORE_DOMAIN`
($21^\circ$S–$40^\circ$S). En **1.778 de 10.665 días (17 %)** el pico del dominio
cae fuera de la banda subtropical y la masa integrada queda dominada por un
sistema extratropical o subpolar. Caso emblemático: **2000-09-08**, con máximo
de $1049.54\ \text{hPa}$ a $56^\circ$S y núcleo subtropical de solo
$1019.80\ \text{hPa}$. El cliente aplica la condición necesaria
$P_{\max,\text{core}} - 1020 \ge \bar{H}_{\text{eff}}$ (válida porque
$\bar{H}_{\text{eff}}$ es una media y no puede superar el máximo global) para
avisar en la vista 3D y para excluir esos días del comparador de escenarios.

### 3.5 Centroide Barométrico Adaptativo ($\phi_c, \lambda_c$)
Calculado sobre el campo crudo con máscara oceánica restringida a
$\lambda \le -72.0^\circ\text{W}$ (réplica del notebook). Resuelve la
desaparición estacional de la isóbara de 1020 hPa en mayo:
$$P_{\text{ref}} = \begin{cases} 1020.0\text{ hPa} & \text{si } P_{\max} \ge 1020.0\text{ hPa} \\ P_{\max} - 4.0\text{ hPa} & \text{si } P_{\max} < 1020.0\text{ hPa} \end{cases}$$
$$\phi_c = \frac{\sum_{\text{mar}} \phi \cdot \max(P - P_{\text{ref}}, 0) \cdot dA}{\sum_{\text{mar}} \max(P - P_{\text{ref}}, 0) \cdot dA}, \quad \lambda_c = \frac{\sum_{\text{mar}} \lambda \cdot \max(P - P_{\text{ref}}, 0) \cdot dA}{\sum_{\text{mar}} \max(P - P_{\text{ref}}, 0) \cdot dA}$$

En la normal *field-first* 1994–2023, mayo es el mínimo: $A_{1020} = 0$,
$I_{\text{vol}} = 0$ y $H_{\text{eff}} = 0$ por convención. Esto ocurre en el
campo medio mensual de 30 años; en campos diarios de mayo la isóbara de
$1020\text{ hPa}$ se observa en la mayoría de los días. El motor fija
$H_{\text{eff}} = 0$ cuando $A_{1020} \le 0.05 \times 10^6\text{ km}^2$ para
evitar una división por cero.

### 3.6 Vector de Desacople Físico ($D_{nc}$ y $\theta$)
* **Distancia Ortoédrica (Haversine):**
  $$D_{nc} = 2 R_{\oplus} \arcsin\left(\sqrt{\sin^2\left(\frac{\Delta\phi}{2}\right) + \cos\phi_{\max}\cos\phi_c \sin^2\left(\frac{\Delta\lambda}{2}\right)}\right) \quad [\text{km}]$$
* **Rumbo Náutico Esférico ($\theta$):**
  $$\theta = \left(\operatorname{atan2}(\sin\Delta\lambda \cos\phi_c, \, \cos\phi_{\max}\sin\phi_c - \sin\phi_{\max}\cos\phi_c \cos\Delta\lambda) \cdot \frac{180}{\pi} + 360\right) \pmod{360}$$

**Clasificación sinóptica (umbrales del cliente, `main.js` y `maps.js`):**

| Condición | Régimen (UI) | Nombre interno del pipeline |
|---|---|---|
| $D_{nc} < 300\text{ km}$ | Simétrico Concéntrico | `Simétrico Concéntrico` |
| $D_{nc} \ge 300\text{ km}$, $30^\circ \le \theta < 120^\circ$ | Cuña Costera (Chile Central) | `Dorsal Costera / Compresión` |
| $D_{nc} \ge 300\text{ km}$, $120^\circ \le \theta < 210^\circ$ | Bloqueo Patagónico Austral | `Bloqueo Patagónico / Migración Austral` |
| $D_{nc} \ge 300\text{ km}$, $\theta < 30^\circ$ o $\theta \ge 210^\circ$ | Elongación Oceánica | `Desacople Débil / Transición` |

---

## 4. Supresión del Efecto Muro: Convolución Normalizada (Capa Visual)

La convolución normalizada se conserva **únicamente como capa visual** de los
mapas. Ninguna métrica científica ($P_{\max}$, $A_{1020}$, $I_{\text{vol}}$,
$H_{\text{eff}}$, centroide, $p_{\text{patagonia}}$) se calcula sobre el campo
suavizado:
$$P_{\text{smooth}}(\phi, \lambda) = \frac{G_\sigma * [P(\phi, \lambda) \cdot W(\phi, \lambda)]}{G_\sigma * W(\phi, \lambda) + \epsilon}$$
Donde $W(\phi, \lambda) = 1.0$ en mar abierto y $0.0$ en tierra firme, derivado de la máscara vectorial Natural Earth 10m (`ne_10m_land.shp`). Los valores sobre tierra se mantienen como `NaN` estricto.

**Justificación física de $\sigma = 1.0$ celda nativa.** La reducción
barométrica al nivel del mar sobre la Cordillera de los Andes introduce un
salto artificial de presión entre las celdas continentales y las oceánicas
adyacentes en la franja $70^\circ\text{W}$–$73^\circ\text{W}$. Con una
convolución de una sola celda nativa, el filtro normalizado suaviza únicamente
ese borde continental sin alterar la escala sinóptica del APS ($\sim 2000$–
$4000\text{ km}$), preservando la posición del núcleo, del centroide y de la
isóbara de $1020\text{ hPa}$. Un núcleo gaussiano más ancho difuminaría el
gradiente costero real y desplazaría la franja de surgencia; un filtro más
estrecho dejaría dientes de sierra en la costa. Por ello $\sigma = 1.0$ actúa
como anti-aliasing costero determinista y no como un suavizado sinóptico. Esta
capa es exclusivamente visual: la regeneración de `web/data/grids/**` se hace
solo con el exportador oficial y nunca modifica las métricas científicas, que
se calculan sobre el campo crudo.

---

## 5. Nota Metodológica: Exclusión del Índice de Bakun

En acuerdo con el Dr. José Garcés Vargas, el **Índice de Surgencia de Bakun ($UI$)** y las estimaciones de transporte de Ekman costero fueron **excluidos formalmente de esta versión del observatorio**.

**Motivación:**
El modelamiento riguroso de la surgencia costera requiere descomponer la Capa Límite Atmosférica Marina (CLAM), considerar el arrastre no lineal del Chorro Costero de Bajo Nivel (CLLJ) y contar con densidad oceanográfica in-situ ($\rho_w(S, T, p)$). Intentar derivar la surgencia a partir de gradientes isobáricos sinópticos generales introduce distorsiones de orden de magnitud. Se prioriza consolidar la física, morfología, masa y desacople del domo del APS antes de abordar cadenas tróficas acopladas.

Versiones iniciales del proyecto intentaron estimar el transporte de Ekman y la surgencia; esos términos se retiraron porque excedían el objetivo de monitoreo estructural del APS y requerían viento superficial, batimetría, estratificación y densidad in situ. El observatorio se limita al forzante atmosférico.

---

## 6. Validación Estadística y Verificación de Pronóstico

Se emplean métricas estándar de verificación (RMSE, BIAS, correlación de Pearson
y Willmott), habituales en intercomparación de reanálisis (p. ej., SPARC S-RIP) y
en verificación de pronóstico:
* Error Cuadrático Medio: $\text{RMSE} = \sqrt{\frac{1}{N}\sum (M_i - O_i)^2}$ [hPa].
* Sesgo Sistemático: $\text{BIAS} = \overline{M} - \overline{O}$ [hPa].
* Índice de Habilidad de Willmott: $d = 1 - \frac{\sum (M_i - O_i)^2}{\sum (|M_i - \overline{O}| + |O_i - \overline{O}|)^2}$.
* Error de posición geodésico: Distancia ortodrómica media por Gran Círculo en kilómetros, con $R = 6371.0088\text{ km}$.

---

## 6.1 Publicación de Campos 2D Reales por Fecha

El trazado de isóbaras del cliente (`web/js/maps.js`, método Marching Squares)
no modela el campo de presión: únicamente dibuja contornos sobre una rejilla
real ya publicada. Para que cualquier fecha del cronograma muestre isóbaras,
`pipeline/export_historical_grids.py` genera **un documento por día real**
presente en cada NetCDF de ERA5:

1. Se promedia la presión a nivel del mar a resolución diaria y se recorta al
   dominio de visualización ($[-56^\circ\text{S}, -10^\circ\text{S}] \times
   [-130^\circ\text{W}, -70^\circ\text{W}]$). La capa visual conserva la
   convolución normalizada de $\sigma = 1.0$ celda nativa y el tope -70.5°W;
   no altera las métricas.
2. La resolución sigue el **Escenario 2** de publicación (§6.2): los últimos
   `90` días disponibles se publican a $0.25^\circ$ (185×241 celdas) y todo el
   archivo histórico `1993–2026` a $0.5^\circ$ (93×121 celdas), sin la antigua
   ventana intermedia a $1.0^\circ$. La invocación operativa es
   `--recent-days 90 --mid-days 3650 --archival-res 0.5`. No se interpola ni
   se rellena ninguna fecha ausente.
3. Cada documento se valida contra el contrato de `pipeline/grid_export.py` y
   se escribe de forma atómica, registrándose en
   `web/data/grids/manifest.json`. Un pase reducido posterior no degrada una
   rejilla ya publicada: `export_grid_documents` conserva la de mayor
   resolución salvo `--force` explícito.

Esta estrategia garantiza que **toda isóbara visible provenga de datos
institucionales reales**, en concordancia con la directiva 2.3 de `AGENTS.md`.
Las rejillas se sirven bajo demanda desde `web/data/grids/`, sin incorporar
campos al payload principal ni introducir herramientas de compilación en `web/`.

---

## 6.2 Resolución de las Rejillas Publicadas y Área de Monitoreo

| Ventana | Paso | Celdas | Resolución aproximada |
|---|---|---|---|
| Últimos 90 días | 0.25° | 185 × 241 | ~28 km |
| Archivo histórico 1993–2026 | 0.5° | 93 × 121 | ~55 km |

El **Escenario 2** publica una serie histórica homogénea a $0.5^\circ$ para
todo el archivo `1993–2026` (~12 387 documentos) y reserva la resolución nativa
de $0.25^\circ$ para los últimos `90` días. El peso total ronda los
$\sim 388\text{ MiB}$, lo que deja más de un $60\%$ de margen bajo el límite de
$1\text{ GB}$ de GitHub Pages. La invocación
`--recent-days 90 --mid-days 3650 --archival-res 0.5` hace explícito este
contrato en los workflows; `--archival-res 1.0` permanece disponible solo por
compatibilidad con llamadas legadas.

El tope de 0.25° no es una limitación de publicación: es la resolución nativa
del reanálisis ERA5 para presión al nivel del mar. Por debajo de ~25 km el
gradiente barométrico del APS (~0.3–1 hPa por 100 km) queda dentro del error
del reanálisis (~0.5–1 hPa), por lo que una malla más fina solo aportaría
interpolación, no información.

El área de monitoreo es un agregador espacial, no una lupa. El mínimo efectivo
recomendado es $\max(1.0^\circ, 3\cdot\Delta)$ donde $\Delta$ es el paso real
de la rejilla; el panel informa siempre el número de celdas, el paso y la
resolución efectiva. Cuando el área contiene menos de $9$ celdas oceánicas se
muestra un aviso no bloqueante de *baja representatividad espacial*, sin
rechazar áreas guardadas en `?roi=` ni en `localStorage`.

---

## 6.3 Versionado de Algoritmo y Módulos Legados

Toda salida científica se sella con `ALGORITHM_VERSION =
"v6.0_notebook_band"`:

* `data/processed/era5_daily_aps_metrics.csv` (columna `algorithm_version`).
* `data/processed/gfs_forecast_history.csv` (columna `algorithm_version`).
* `web/data/latest_aps_data.json` (`metadata.algorithm_version`).
* `data/processed/wmo_climatology_1994_2023.json` (`metadata.algorithm_version`).

El pipeline **invalida y recomputa** cualquier caché cuya versión falte o no
coincida, y `build_dashboard.py` / `update_era5_monthly.py` / `validation_metrics.py`
se niegan a mezclar filas de versiones distintas. El historial GFS previo a la
migración se conserva como `data/processed/backup_pre_v6/gfs_forecast_history_v53_legacy.csv`
y no se publica.

`pipeline/download_ncep_reanalysis.py` queda **en cuarentena**: no se ejecuta
en cron, no alimenta el payload y su física no se mezcla con las series
versionadas ERA5/GFS.

---

## 7. Anexo: Trazabilidad con el Cuaderno Institucional

> **Nota de procedencia.** El cuaderno de investigación original se conserva en el
> repositorio institucional y no forma parte del sitio web público. Este anexo
> reproduce su lógica, parámetros y salidas para que el lector no necesite abrirlo.
> La implementación operativa es `pipeline/aps_metrics.py`, sellada con
> `ALGORITHM_VERSION = "v6.0_notebook_band"`.

### 7.1 Estructura del cuaderno

| Celda | Tipo | Contenido | Salida |
|---|---|---|---|
| 1 | Markdown | Título, período 1994–2026 y entorno | — |
| 2 | Código | Google Colab / Drive y rutas de datos | Configuración local |
| 3 | Markdown | Presentación de las funciones matemáticas | — |
| 4 | Código | Máscara, núcleo, áreas, masa, centroide y rastreador diario | Funciones de cálculo |
| 5 | Markdown | Diagnóstico diario 2026 y variabilidad interanual | — |
| 6 | Código | Serie diaria 2026, histórico 1994–2026, resumen anual y 5 paneles | CSV y figura interanual |
| 7 | Markdown | Base mensual unificada y climatologías 1994–2023 | — |
| 8 | Código | Base mensual, 12 mapas climatológicos y ciclo de 5 paneles | `df_monthly_all`, `clim_monthly_2d`, `df_clim_period` |
| 9 | Markdown | Cinemática y morfología mensual 2025–2026 | — |
| 10 | Código | Comparación mensual 2025–2026 vs climatología | 5 paneles |
| 11 | Markdown | Mapas mensuales de presión y anomalías 2026 | — |
| 12 | Código | Mapas mensuales enero–septiembre 2026 | 3 × 3 mapas |
| 13 | Markdown | Bloqueos costeros y cuñas australes | — |
| 14 | Código | Caja Norpatagonia 41–45°S / 78–72°W | Serie, insets y mapas |
| 15 | Markdown | Diagrama de fase espacial 2D | — |
| 16 | Código | Diagrama de fase y \(D_{nc}\)/\(\theta\) mensual 2026 | Trayectoria y panel de distancia |
| 17 | Markdown | Anomalía vectorial de posición | — |
| 18 | Código | Vectores de posición 2026 vs climatología | Mapas de desplazamiento |
| 19 | Markdown | Vacía | — |
| 20 | Código | Diagnóstico integral 2D 2026 vs climatología | Mapas y métricas comparadas |
| 21 | Markdown | Correlación de los índices | — |
| 22 | Código | Pearson \(P_{\max}\)–\(A_{1020}\)–\(I_{\text{vol}}\) global y mensual | Matriz y ciclo de correlaciones |

### 7.2 Funciones de cálculo

#### 7.2.1 `get_ocean_mask(lats, lons)`

Construye la máscara oceánica global con los polígonos Natural Earth 10m. Une
todas las geometrías de tierra con `unary_union` y evalúa cada celda con
`shapely.contains_xy`; el océano es el complemento de la tierra.

```python
LAND_UNION_GLOBAL = unary_union(shpreader.Reader(land_shp).geometries())
is_land = shapely.contains_xy(LAND_UNION_GLOBAL, lon_grid.ravel(), lat_grid.ravel())
ocean_mask = ~is_land.reshape(lon_grid.shape)
```

El pipeline operativo usa `generate_ocean_mask_10m(..., east_cap=...)`, que añade
el tope oriental y un respaldo de costa si el shapefile no está disponible.

#### 7.2.2 `fit_quadratic_2d(lat_subset, lon_subset, slp_subset)`

Toma el máximo discreto de la ventana \(5\times5\), ajusta por mínimos cuadrados
ordinarios la parábola

$$P(x,y)=a x^2+b y^2+c x y+d x+e y+f$$

y resuelve \(\nabla P=\mathbf{0}\):

```python
M = np.column_stack([x**2, y**2, x*y, x, y, np.ones_like(x)])
coeff, *_ = np.linalg.lstsq(M, z, rcond=None)
a, b, c, d, e, f = coeff
H = np.array([[2*a, c], [c, 2*b]])
if a < 0 and b < 0 and 4*a*b - c**2 > 1e-4:
    x_opt, y_opt = np.linalg.solve(H, [-d, -e])
```

Se acepta el vértice solo si \(|x_{\text{opt}}|\le0.35^\circ\),
\(|y_{\text{opt}}|\le0.35^\circ\) y
\(|P_{\text{fit}}-P_{\text{disc}}|<3.0\text{ hPa}\). Si falla, se conserva el
nodo discreto. El mínimo de puntos válidos es 6 en la réplica del núcleo; 9 es el
valor genérico por defecto del motor web.

#### 7.2.3 `compute_cell_areas_km2(lats, lons)`

```python
dA = R_EARTH**2 * dlat_rad * dlon_rad * np.cos(np.radians(lat_grid))
```

El cuaderno usa \(R_{\text{EARTH}}=6371.0\text{ km}\). El dashboard usa
\(R_{\oplus}=6371.0088\text{ km}\) (IUGG) y calcula los gradientes de latitud y
longitud de la rejilla real.

#### 7.2.4 `compute_area_and_volume_indices(...)`

```python
delta_p = np.maximum(slp_2d - p_threshold, 0.0)
active = (slp_2d >= p_threshold) & ocean_mask
area_106 = np.sum(cell_area_km2[active]) / 1e6
vol_106 = np.sum(delta_p * cell_area_km2 * ocean_mask) / 1e6
```

Con \(p_{\text{threshold}}=1020.0\text{ hPa}\). Si no hay celdas activas,
devuelve 0 para ambas. El dashboard añade \(H_{\text{eff}}=I_{\text{vol}}/A_{1020}\)
y lo fija en 0 cuando \(A_{1020}\le0.05\times10^6\text{ km}^2\).

#### 7.2.5 `compute_baric_centroid_adaptativo(...)`

```python
mask_mar = ocean_mask & (lon_grid <= -72.0)
p_ref = 1020.0 if p_max >= 1020.0 else (p_max - 4.0)
weights = np.maximum(slp_2d - p_ref, 0.0) * cell_area_km2 * mask_mar
cent_lat = np.sum(lat_grid * weights) / np.sum(weights)
cent_lon = np.sum(lon_grid * weights) / np.sum(weights)
```

Si la suma de pesos es nula, o si \(\lambda_c>-72.0^\circ\text{W}\), devuelve
`NaN`. El dashboard añade la salvaguarda de tierra: si el centroide cae en el
continente, lo desplaza a la celda oceánica válida más cercana.

#### 7.2.6 `find_subtropical_monthly_center(...)`

```python
slp_ocean[~ocean_mask] = -9999.0
slp_ocean[lon_grid > -73.0] = -9999.0
neighborhood = (maximum_filter(slp_ocean, size=7) == slp_ocean)
# anular dos celdas de borde
# candidatos en 21°S-40°S / 118°W-74°W
# respaldo en 22°S-38°S / 115°W-75°W
sub_slp_fit[sub_slp_fit < -1000.0] = slp_ocean[i_lat, j_lon] - 5.0
```

Se elige el candidato de mayor presión dentro de la banda subtropical. Si no
existe, se usa el respaldo documentado. En la ventana \(5\times5\), las celdas de
tierra se reemplazan por \(P_{\max}^{\text{local}}-5.0\text{ hPa}\) y se llama a
`fit_quadratic_2d`. El motor web añade metadatos `candidate`, `fallback` y
`boundary`, y una salvaguarda final si el vértice cae en tierra.

#### 7.2.7 `track_spsh_daily(nc_path, p_threshold=P_THRESHOLD)`

```python
ds = xr.open_dataset(nc_path)
domain = ds.sel(latitude=slice(-48.0, -18.0), longitude=slice(-120.0, -70.0))
slp_all = (domain['msl'] / 100.0).values
cell_area_km2 = compute_cell_areas_km2(lats, lons)
ocean_mask = get_ocean_mask(lats, lons)
for t in range(len(times)):
    ...
```

Reordena la latitud si viene descendente, recorta el dominio, convierte de Pa a
hPa y recorre cada `valid_time`. Guarda `time`, `core_lat`, `core_lon`, `p_max`,
`cent_lat`, `cent_lon`, `area_1020` y `vol_1020`. El pipeline web parte de ERA5
horario, promedia a diario y añade el sello de versión y la caché.

### 7.3 Agregación temporal y climatología

- **Serie diaria:** `track_spsh_daily` sobre cada NetCDF diario.
- **Base mensual:** `resample(valid_time='1MS').mean()` y métricas sobre cada
  campo mensual. Se usa para `df_monthly_all` (1994–2026).
- **Resumen anual:** media anual del campo (`mean('valid_time')`) y métricas
  sobre ese campo medio.
- **Climatología field-first:** para cada mes \(m\),

$$\bar{P}_m(\phi,\lambda)=\frac{1}{N_y}\sum_{y=1994}^{2023}\bar{P}_{y,m}(\phi,\lambda)$$

  y luego se calculan las métricas sobre \(\bar{P}_m\). Es la base de los 12
  mapas y de `climatology_monthly`.
- **Ciclo metric-first:** el cuaderno también calcula

$$\bar{X}_m=\frac{1}{N_y}\sum_y X_{y,m}$$

  para el ciclo de 5 paneles. No es idéntico al field-first.
- **Anomalía de campo:**

$$\Delta P_{2026,m}=P_{2026,m}-P_{\text{clim},m}$$

- **Correlaciones:** Pearson entre \(P_{\max}\), \(A_{1020}\) e \(I_{\text{vol}}\),
  global y por mes.

El dashboard usa field-first + interpolación cúbica periódica por día del año
(DOY) para la climatología. La anomalía del mapa es espacial respecto a la media
diaria del dominio; la anomalía WMO del KPI es temporal respecto a la normal DOY.

### 7.4 Figuras y salidas del cuaderno

- Serie diaria 2026 (3 paneles: \(P_{\max}\), latitud y longitud).
- Variabilidad interanual 1994–2026 (5 paneles: \(P_{\max}\), \(A_{1020}\),
  \(I_{\text{vol}}\), latitud y longitud).
- `ASPS_indices_diarios_1994_2026.csv` y
  `ASPS_centros_anuales_1994_2026.csv`.
- 12 mapas climatológicos 1994–2023 con núcleo (+) y centroide (◇).
- Ciclo estacional climatológico de 5 paneles.
- Cinemática y morfología mensual 2025–2026 vs climatología (5 paneles).
- Mapas mensuales de presión y anomalías enero–septiembre 2026 (3 × 3).
- Caja Norpatagonia 41–45°S / 78–72°W: serie, insets mayo/septiembre y mapas
  junio/septiembre.
- Diagrama de fase espacial 2D y panel de \(D_{nc}\).
- Anomalía vectorial de posición 2026 vs climatología.
- Diagnóstico integral 2D 2026 vs climatología.
- Matriz de correlación global y ciclo mensual de correlaciones.

### 7.5 Correspondencia con el pipeline

| Cuaderno | Pipeline | Diferencia |
|---|---|---|
| `get_ocean_mask` | `generate_ocean_mask_10m` | Añade `east_cap` y respaldo de costa |
| `fit_quadratic_2d` | `fit_quadratic_2d` | Añade nodo discreto, `min_valid` y redondeo |
| `compute_cell_areas_km2` | `compute_cell_areas_km2` | \(R=6371.0088\) km y gradientes reales |
| `compute_area_and_volume_indices` | `compute_morphology_and_mass_metrics` | Añade \(H_{\text{eff}}\), centroide y salvaguarda de tierra |
| `compute_baric_centroid_adaptativo` | `compute_morphology_and_mass_metrics` | Misma física + salvaguarda de tierra |
| `find_subtropical_monthly_center` | `find_subtropical_center` | Metadatos, `min_valid=6`, `round_output=False` |
| `track_spsh_daily` | `calculate_aps_metrics.py` + `compute_daily_aps_metrics` | ERA5 horario → diario, caché y sello de versión |

### 7.6 Diferencias controladas

| Aspecto | Cuaderno | Dashboard | Impacto |
|---|---|---|---|
| Dominio | -48/-18, -120/-70 | -56/-10, -130/-70 | \(A_{1020}\), \(I_{\text{vol}}\) y centroide no son idénticos |
| Radio terrestre | 6371.0 km | 6371.0088 km | Diferencia < 0.001 % |
| Entrada | NetCDF diario | ERA5 horario → diario | Misma física, distinto preprocesamiento |
| \(H_{\text{eff}}\) | No se calcula | \(I_{\text{vol}}/A_{1020}\) | Métrica derivada del dashboard |
| \(D_{nc}/\theta\) | Bloque mensual de fase | Diario | Misma fórmula, distinta frecuencia |
| Climatología | Field-first + metric-first | Field-first + DOY | El ciclo de 5 paneles no es idéntico |
| Anomalía | Campo vs climatología | Espacial vs media diaria + WMO DOY | Productos distintos |
| Pronóstico | No | GFS +0–168 h | El cuaderno no pronostica |
| Validación | No | RMSE, BIAS, r, Willmott | El cuaderno no valida modelos |
| Correlaciones | \(P_{\max}\)–\(A_{1020}\)–\(I_{\text{vol}}\) | No se publican | El dashboard usa validación multimodelo |
| Salidas | CSV y figuras | Payload, CSV y mapas 2D | Formatos y resolución distintos |

### 7.7 Glosario

| Término | Definición |
|---|---|
| \(P_{\max}\) | Presión máxima del núcleo, resuelta por el ajuste parabólico submalla. |
| Núcleo (+) | Vértice continuo de máxima presión y subsidencia. |
| Centroide (◇) | Centro de masa de la sobrepresión oceánica sobre \(P_{\text{ref}}\). |
| \(A_{1020}\) | Área oceánica con \(P\ge1020\) hPa. |
| \(I_{\text{vol}}\) | Integral de la sobrepresión sobre 1020 hPa. |
| \(H_{\text{eff}}\) | Espesor efectivo \(I_{\text{vol}}/A_{1020}\), derivado en el dashboard. |
| \(P_{\text{ref}}\) | Umbral 1020 hPa o \(P_{\max}-4\) hPa en meses débiles. |
| \(D_{nc}\) | Distancia ortodrómica entre núcleo y centroide. |
| \(\theta\) | Rumbo náutico del vector núcleo → centroide. |
| DOY | Día del año usado para interpolar la normal climatológica. |
| Field-first | Promediar campos y luego calcular métricas. |
| Metric-first | Promediar métricas mensuales calculadas previamente. |

### 7.8 Reproducibilidad

La implementación operativa es `pipeline/aps_metrics.py`, sellada con
`ALGORITHM_VERSION = "v6.0_notebook_band"`. El cuaderno es el prototipo
metodológico; el pipeline es la versión versionada que alimenta el payload, las
rejillas y las series. Los tests de física y contratos verifican curvatura
negativa, continuidad del centroide, núcleo subtropical, cero centros en tierra y
consistencia del payload.

Para reproducir:

```bash
./venv/bin/python -m unittest discover -s tests -v
./venv/bin/python pipeline/calculate_aps_metrics.py --start-year 1940 --end-year 2026 --recompute-all --active-start-year 1993 --active-end-year 2026
./venv/bin/python pipeline/compute_climatology.py --method field --input-dir data/raw/mean_sea_level_pressure --start-year 1994 --end-year 2023
./venv/bin/python pipeline/build_dashboard.py --from-cache --active-start-year 1993 --active-end-year 2026
```

---

## 8. Referencias Científicas Clave

1. **Garcés-Vargas, J., et al. (2026):** *Cinemática, Morfología 2D y Desacople Barométrico del Anticiclón del Pacífico Sur*. Laboratorio de Oceanografía Física (LOFA), Universidad Austral de Chile.
2. **Hersbach, H., et al. (2020):** *The ERA5 global reanalysis*. Quarterly Journal of the Royal Meteorological Society, 146(730), 1999–2049.
3. **Hoskins, B. J., et al. (1985):** *On the use and significance of isentropic potential vorticity maps*. Q. J. R. Meteorol. Soc., 111, 877–946.
4. **Peixoto, J. P., & Oort, A. H. (1992):** *Physics of Climate*. American Institute of Physics.
5. **Willmott, C. J. (1981):** *On the validation of models*. Physical Geography, 2(2), 184–194.
