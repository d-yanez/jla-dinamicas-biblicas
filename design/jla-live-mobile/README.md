# Prototipo móvil local · participante

Prototipo de interacción **autocontenido** para la selección de palabras de una sopa de
letras de 20 × 20 en pantalla chica. Es un artefacto de diseño y prueba: no hay sala,
backend, Firebase, puntajes reales ni seguridad de producción. La versión clásica de la
aplicación (ESM nativo, `src/`) no se modifica.

- Entrada: [`01-participant.html`](01-participant.html) — abrir directamente en el navegador.
- Manifiesto: [`design.json`](design.json) — vista objetivo 390 × 844, mínimo 360 px.
- Sistema visual: [`../system.md`](../system.md) y [`../system.html`](../system.html).
- Tokens reales: `src/styles/tokens.css` (solo lectura). No se inventó ninguna paleta.
- Etiqueta visible: «Prototipo local · sin sala real».
- Contenido: «El Desafío de la Cruz», las diez palabras reales publicadas (`FE`, `CRUZ`,
  `PODER`, `CRISTO`, `GRACIA`, `PECADO`, `JUSTICIA`, `EVANGELIO`, `SALVACION`,
  `RECONCILIACION`) y una cuadrícula determinista generada con `src/core/sopa.js`
  (`generateVariant`, semilla `jla-movil-2026`) y embebida como letras fijas.

## Cómo ejecutar la verificación

```bash
node tests/live-mobile/browser.mjs
```

- Playwright es una herramienta **opcional de desarrollo**, igual que
  `tests/browser-smoke.mjs`; el proyecto sigue sin dependencias de runtime.
- El canal por defecto es **Google Chrome instalado** (`channel: "chrome"`), sin descargar
  navegadores. Alternativas:
  - `JLA_MOBILE_CHANNEL=chromium node tests/live-mobile/browser.mjs` (Chromium de Playwright).
  - `JLA_MOBILE_CHANNEL=firefox …` **no** está soportado por este script (usa CDP para el
    arrastre táctil) y no se probó.
- El script levanta su propio servidor HTTP local finito, lo cierra al terminar y no hace
  pedidos externos. Verifica que la página tampoco los haga.
- Capturas opcionales (se escriben en `.screenshots/`):
  `JLA_MOBILE_SCREENSHOTS=1 node tests/live-mobile/browser.mjs` (30 checks).

## Evidencia de esta unidad

Ejecutado en macOS, Node v22.23.4, Google Chrome 158.0.8127.89.

| Comando | Resultado observado |
| --- | --- |
| `node tests/live-mobile/browser.mjs` (antes de crear el prototipo) | RED: `ENOENT` del manifiesto y del HTML; 0 celdas, 0 palabras; el resto falla por ausencia de la interfaz. |
| `node tests/live-mobile/browser.mjs` (corrección UX de jerarquía) | RED: la primera fila terminaba en 891,75 px (> 844) y el tablero iba después de la lista de palabras (exit 1). |
| `node tests/live-mobile/browser.mjs` (implementación) | **29 ok, 0 fallidos** (exit 0). |
| `JLA_MOBILE_SCREENSHOTS=1 node tests/live-mobile/browser.mjs` | **30 ok, 0 fallidos** (exit 0); incluye el check de capturas. |

La suite usa solo la interfaz pública: roles (`grid`, `gridcell`, `status`, `alert`),
etiquetas accesibles, `data-row`/`data-col`, texto visible, eventos reales de ratón y
touch (CDP) y estilos calculados. No lee estado privado del script del prototipo.

### Qué verifica, en concreto

1. Manifiesto: feature `odd/tasks/jla-v2-spark-foundation.md`, vista 390 × 844, entrada,
   `externalResources: []` y S1–S3, S7–S9, S15 declaradas.
2. Autocontención: sin `src`/`href` externos, sin scripts ni hojas externas, sin CDN; el
   `<meta viewport>` no bloquea el zoom de accesibilidad.
3. Carga, etiqueta «Prototipo local · sin sala real» y aviso de que no hay sala/servidor.
   La **primera fila del tablero** queda visible sin desplazar a 390×844 y 360×640, y el
   tablero va antes de la lista completa de palabras y del aviso en el DOM.
4. **400 celdas** con letra A–Z, coordenadas únicas y un solo `tabindex="0"`.
5. Las diez palabras aparecen en línea recta en las ocho direcciones.
6. La página se desplaza **fuera** del tablero; el bloqueo de gesto es solo interno.
7. Zoom Ajustar deja la cuadrícula completa sin desbordar la página.
8. Selección por **primera y última letra**, directa e **inversa**, en horizontal,
   vertical y diagonal: resaltado exacto, color distinto al fondo, anuncio y confirmación.
9. Un trazo **no recto** se rechaza con `role="alert"` y no modifica las encontradas.
10. **Limpiar** borra el resaltado pendiente y conserva lo encontrado.
11. **Arrastre con puntero** (captura, Pointer Events) selecciona una palabra horizontal.
12. **Arrastre táctil real** vía CDP selecciona una palabra vertical.
13. Arrastrar **fuera del tablero** no produce celdas fuera de rango (0..19).
14. **Sin reloj:** no hay `role="timer"` ni cuenta regresiva; el anuncio de una selección
    sigue igual después de 700 ms.
15. **pointercancel** limpia la selección, anuncia la cancelación y no marca nada.
16. **Mover** desplaza el tablero con arrastre y devuelve `touch-action`; **Seleccionar**
    vuelve a `none`. El zoom 2,2× genera scroll interno sin desbordar el documento.
17. **Forzar incorrecta** rechaza una selección válida como simulación explícita y no
    suma palabras; el texto aclara que no hay validación del servidor.
18. No hay `data-score`, ranking ni leaderboard; el progreso dice «sin puntaje oficial».
19. **Teclado**: Tab llega a la cuadrícula en menos de 12 paradas (un solo tab stop),
    flechas mueven el foco, Enter marca inicio/fin, Escape limpia y Enter confirma. El
    foco visible se comprueba con un anillo sólido de 3 px.
20. A **360 px** no hay desbordes, todos los controles quedan dentro de pantalla y su
    letra mide al menos 12 px.
21. **prefers-reduced-motion: reduce** deja animaciones y transiciones en 0 s.

## Mapa de specs

| Spec | Dónde se cubre | Evidencia |
| --- | --- | --- |
| S1 (sin costos extra) | Sin servicios, cuentas, CDN ni dependencias de runtime; Chrome local y Playwright opcional. | Manifiesto `externalResources: []`; test de autocontención. |
| S2 (treinta jóvenes) | Prototipo de un participante con vista de 390/360 px; no simula sala multijugador. | Vista y límites declarados. |
| S3 (clásico intacto) | Solo se agregan `design/**` y `tests/live-mobile/**`; `src/` no se toca. | `git status` en el reporte de la unidad. |
| S7 (selección) | Arrastre, extremos, 8 direcciones, inverso, resaltado. | Checks 8, 11, 12, 13, 18. |
| S8 (sin scroll accidental) | `touch-action: none` y captura **solo** dentro del tablero en modo Seleccionar; fuera, la página se mueve. | Checks 6 y 15. |
| S9 (20 × 20 usable) | Zoom Ajustar/1,6×/2,2×, modo Mover, extremos y teclado; análisis abajo. | Checks 7, 15, 18, 19. |
| S15 (mockups como referencia) | Se tomó identidad/tipografía/componentes reales, no código definitivo. | `design/system.md` con tokens y fuentes. |

## Usabilidad de 20 × 20 en pantalla chica (S9)

Medido en Chrome a 390 px (contenedor útil 322 px) y 360 px (311 px):

| Zoom | Celda | Letra | Tablero | Comportamiento |
| --- | --- | --- | --- | --- |
| Ajustar (1×) | 15,7–16,1 px | ~9 px | 322–311 px | Se ve todo el tablero; sirve de mapa, no de lectura cómoda. |
| Detalle (1,6×, inicial) | 25,8–24,9 px | ~14 px | 515–498 px | Lectura y toque razonables; scroll interno horizontal y vertical. |
| 2,2× | ~35 px | ~20 px | ~710 px | Letra grande; requiere Mover o scroll interno. |

Conclusiones honestas:

- Un 20 × 20 fijo a ancho de pantalla deja letras de ~9 px: no es usable como único modo.
  Por eso el valor inicial es **Detalle 1,6×** y Ajustar queda como vista general.
- El zoom es del tablero, no del navegador: no se usan `user-scalable=no` ni
  `maximum-scale`, y el zoom de accesibilidad sigue disponible.
- Modos explícitos: en Seleccionar el gesto no desplaza la página; en Mover se recupera
  el desplazamiento nativo (y arrastre de ratón). Así no se secuestra el scroll global.
- Selección accesible sin 400 tab stops: una sola celda es tab stop, las flechas mueven
  un foco móvil y los extremos se marcan con Enter/Espacio. Los anuncios usan
  `role="status"` sin reloj ni cuenta regresiva.
- Para producción se propone evaluar además tamaño configurable de cuadrícula
  (por ejemplo 12 × 12 / 16 × 16 / 20 × 20) y lista de palabras como alternativa; este
  prototipo demuestra que 20 × 20 es viable con zoom/mover, no que sea óptimo para todos.

## Decisiones de interacción

- **Arrastre:** Pointer Events con `setPointerCapture` en el contenedor; la celda se
  calcula desde el rectángulo real del tablero, con dirección bloqueada a la octava más
  cercana y pasos acotados al borde. `pointerup` confirma la selección pendiente;
  `pointercancel` la descarta sin marcar nada.
- **Extremos:** tocar (touch, ratón o Enter) la primera letra y luego la última. El
  sentido inverso se valida comparando la palabra y su reverso.
- **Rechazo:** solo se aceptan líneas rectas (horizontal, vertical, diagonal) y dentro
  del tablero. Un segundo extremo torcido no crea resaltado y muestra un `alert`.
- **Validación simulada:** el prototipo compara letras contra la lista local. El
  interruptor «Forzar respuesta incorrecta» demuestra el rechazo de forma explícita y
  rotulada; **no** se presenta como validación segura ni como puntaje del backend.
- **Jerarquía móvil:** el título compacto y la etiqueta de prototipo quedan arriba; el
  tablero y sus controles (modo, zoom, confirmar/limpiar) van antes de la lista completa
  de palabras, el progreso y el aviso de simulación. Así la primera fila jugable entra
  en el viewport inicial de 390×844 y 360×640; el resto se descubre al desplazar.

## Sistema visual

`design/system.md` documenta los tokens reales (identidad, semánticos, contraste alto,
tipografía, espacio, radios, sombras y componentes) con archivo y línea de origen, y los
ratios de contraste WCAG medidos. `design/system.html` es el tablero de referencia de
**1440 px** con swatches, tipografía, espaciado, componentes, estados de celda, foco,
contraste alto y una vista comparativa de 390/360 px. Ninguno carga recursos externos.

## Capturas de evidencia

En `design/jla-live-mobile/.screenshots/` (artefactos opcionales, no los usa la app):

- `390-participante.png`, `360-participante.png`, `360x640-participante.png`: carga
  inicial con título compacto y primera fila del tablero a la vista.
- `390-palabras.png`, `360x640-palabras.png`: lista completa, progreso y aviso de
  simulación debajo del tablero.
- `390-zoom-2x.png`: zoom grande.
- `tablero-390-ajustar.png`, `tablero-360-ajustar.png`, `tablero-390-detalle.png`,
  `tablero-360-detalle.png`: tablero a los dos anchos.
- `sistema-1440.png`: tablero de sistema a 1440 px.

Auto-control visual con Chrome 158 (no reemplaza el test): el tablero de sistema mide
1440 px de ancho, su documento mide 1440 px (sin scroll horizontal a ese ancho) y no
emite errores de página; el prototipo no desborda el documento ni a 390 ni a 360 px. En
la carga inicial sin desplazamiento, la primera fila del tablero queda en 446–472 px
(viewport 844) y en 436–461 px (viewport 640, ancho 360); en Detalle 1,6× usa celdas de
25,75 px (390) y 24,89 px (360).

## Límites explícitos

- **Emulación de navegador, no dispositivo real.** Se probó Chrome 158 en macOS con
  viewport y touch emulados. No hay evidencia de hardware iOS/Android, Safari, VoiceOver
  ni TalkBack; no se afirma compatibilidad real con dispositivos.
- Sin Firebase, emulador, sala, reconexión, reloj de servidor ni seguridad multijugador:
  eso pertenece a otras tareas de la unidad y no se simula como si existiera.
- La validación y el «puntaje» son locales y de demostración; no hay backend ni ranking.
- No se modificaron rutas de producción, el clásico, `package.json` ni el tracker de la
  tarea.
