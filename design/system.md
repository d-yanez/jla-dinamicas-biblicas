# Sistema visual JLA — fuente real y tablero de referencia

Este documento sincroniza el sistema visual que ya usa la aplicación clásica con el
prototipo móvil local. **No propone una paleta nueva**: cada valor de abajo se copia de
`src/styles/tokens.css`, que es la única fuente de verdad del tema. El tablero visual de
1440 px está en [`system.html`](system.html) y se abre directamente en el navegador.

- Fuente: `src/styles/tokens.css` (92 líneas, sin dependencias).
- Consumidores actuales: `src/styles/base.css` (reset, tipografía, foco) y
  `src/styles/components.css` (botones, tarjetas, avisos, segmentados, cuadrícula).
- Consumidor nuevo: `design/jla-live-mobile/01-participant.html`, autocontenido.
- Alcance: documentación y prototipo. La versión clásica no se modifica (S3).
- Fecha de sincronización: 2026-12-02, contra `src/styles/tokens.css` en `main` (c343f9e).

## 1. Identidad y tokens semánticos

| Token | Valor | Rol | Fuente |
| --- | --- | --- | --- |
| `--jla-green` | `#173b31` | Verde bosque de marca; superficie de marca | `tokens.css:14` |
| `--jla-green-deep` | `#102a23` | Verde profundo para sombras y énfasis | `tokens.css:15` |
| `--jla-green-soft` | `#1f4a3e` | Verde de marca en hover | `tokens.css:16` |
| `--jla-cream` | `#f8f5ec` | Fondo base de la aplicación | `tokens.css:17` |
| `--jla-cream-raised` | `#fffdf6` | Superficie elevada (tarjetas) | `tokens.css:18` |
| `--jla-gold` | `#e8c988` | Acento dorado suave | `tokens.css:19` |
| `--jla-gold-deep` | `#c9a257` | Borde/acento dorado profundo | `tokens.css:20` |
| `--jla-gold-ink` | `#7b5e1f` | Texto y foco sobre fondo claro | `tokens.css:21` |
| `--surface` | `var(--jla-cream)` | Fondo de página | `tokens.css:24` |
| `--surface-raised` | `var(--jla-cream-raised)` | Tarjetas, celdas | `tokens.css:25` |
| `--surface-brand` | `var(--jla-green)` | Cabecera, botón primario | `tokens.css:26` |
| `--surface-brand-soft` | `var(--jla-green-soft)` | Hover del botón primario | `tokens.css:27` |
| `--on-surface` | `#1b2a26` | Texto principal | `tokens.css:28` |
| `--on-surface-muted` | `#4e5f59` | Texto secundario | `tokens.css:29` |
| `--on-brand` | `var(--jla-cream)` | Texto sobre marca | `tokens.css:30` |
| `--on-brand-muted` | `#c7d6cf` | Texto secundario sobre marca | `tokens.css:31` |
| `--accent` | `var(--jla-gold)` | Acento y anillo sobre marca | `tokens.css:32` |
| `--accent-ink` | `var(--jla-gold-ink)` | Texto de acento sobre claro | `tokens.css:33` |
| `--border` | `rgba(23, 59, 49, 0.16)` | Bordes suaves | `tokens.css:34` |
| `--border-strong` | `rgba(23, 59, 49, 0.42)` | Bordes de controles | `tokens.css:35` |
| `--focus` | `#7b5e1f` | Anillo de foco visible | `tokens.css:36` |
| `--danger` | `#8c2f1f` | Error y acciones destructivas | `tokens.css:37` |
| `--danger-surface` | `#fbe9e4` | Fondo de error | `tokens.css:38` |
| `--success` | `#1f5e45` | Acierto / confirmación | `tokens.css:39` |

### Contrastes medidos sobre los tokens reales

Calculados con la fórmula WCAG 2.1 (sRGB) sobre los valores de arriba; no son estimaciones.

| Combinación | Ratio | Uso |
| --- | --- | --- |
| `--on-surface` `#1b2a26` sobre `--surface` `#f8f5ec` | 13.70:1 | Texto principal |
| `--on-surface-muted` `#4e5f59` sobre `#f8f5ec` | 6.20:1 | Texto secundario |
| `--on-brand` `#f8f5ec` sobre `--surface-brand` `#173b31` | 11.29:1 | Texto sobre marca |
| `--on-brand-muted` `#c7d6cf` sobre `#173b31` | 8.17:1 | Secundario sobre marca |
| `--accent` `#e8c988` sobre `#173b31` | 7.70:1 | Acento sobre marca |
| `--accent-ink` `#7b5e1f` sobre `#f8f5ec` | 5.56:1 | Acento legible en claro |
| `#241a06` (tinta de selección) sobre `--jla-gold` `#e8c988` | 10.72:1 | Letras seleccionadas |
| `#ffffff` sobre `--success` `#1f5e45` | 7.65:1 | Letras ya encontradas |
| `--danger` `#8c2f1f` sobre `--danger-surface` `#fbe9e4` | 7.03:1 | Mensajes de error |

El prototipo móvil agrega una tinta propia `#241a06` **solo** para texto sobre el dorado
de selección; no introduce colores de marca nuevos.

## 2. Contraste alto (`html[data-contrast="alto"]`)

Los mismos roles, con separación más fuerte (`tokens.css:73-92`). Es un interruptor
independiente del tamaño y nunca reemplaza el estilo JLA por defecto.

| Token | Valor en contraste alto |
| --- | --- |
| `--surface`, `--surface-raised` | `#ffffff` |
| `--surface-brand`, `--surface-brand-soft` | `#0b241d` |
| `--on-surface` | `#07130f` |
| `--on-surface-muted` | `#1e2b26` |
| `--on-brand` | `#ffffff` |
| `--on-brand-muted` | `#eaf2ee` |
| `--accent` | `#ffd98a` |
| `--accent-ink` | `#5c420f` |
| `--focus` | `#0b57d0` |
| `--danger` / `--danger-surface` | `#8c1d18` / `#ffe9e6` |
| `--success` | `#14532d` |

## 3. Tipografía

| Token | Valor | Fuente |
| --- | --- | --- |
| `--font-body` | `system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` | `tokens.css:55` |
| `--font-display` | `Georgia, "Iowan Old Style", "Times New Roman", serif` | `tokens.css:56` |
| `--font-mono` | `ui-monospace, "SF Mono", Menlo, Consolas, monospace` | `tokens.css:57` |

Escala real de `base.css`:

| Elemento | Tamaño | Fuente |
| --- | --- | --- |
| `body` | `1rem`, línea 1.6 | `base.css:14-28` |
| `h1` | `clamp(1.8rem, 1.2rem + 2.2vw, 2.9rem)` | `base.css:45-47` |
| `h2` | `clamp(1.35rem, 1.1rem + 1vw, 1.8rem)` | `base.css:49-51` |
| `h3` | `1.15rem` | `base.css:53-55` |
| Cuadrícula clásica | `0.72rem` mono; en juego `--cell × 0.5` | `components.css:806-810`, `1148-1156` |
| Encabezado de cuadrícula | `0.58rem`; en juego `--cell × 0.3` | `components.css:813-818`, `1158-1160` |

Dos tamaños de proyección (`tokens.css:63-69`): `data-size="grande"` → `18px`,
`data-size="normal"` → `16px`. El prototipo móvil usa 16 px de base y no cambia el
tamaño global del documento: el zoom es del tablero, no del navegador (S9).

## 4. Espaciado, radios, sombras y medidas

| Token | Valor | Fuente |
| --- | --- | --- |
| `--space-1` | `0.4rem` | `tokens.css:48` |
| `--space-2` | `0.7rem` | `tokens.css:49` |
| `--space-3` | `1rem` | `tokens.css:50` |
| `--space-4` | `1.5rem` | `tokens.css:51` |
| `--space-5` | `2.25rem` | `tokens.css:52` |
| `--space-6` | `3.5rem` | `tokens.css:53` |
| `--radius-sm` | `0.45rem` | `tokens.css:42` |
| `--radius-md` | `0.9rem` | `tokens.css:43` |
| `--radius-lg` | `1.4rem` | `tokens.css:44` |
| `--shadow-card` | `0 1.4rem 2.8rem -1.8rem rgba(16, 42, 35, 0.55)` | `tokens.css:45` |
| `--shadow-raised` | `0 0.5rem 1.1rem -0.6rem rgba(16, 42, 35, 0.45)` | `tokens.css:46` |
| `--content-width` | `64rem` | `tokens.css:59` |
| `--tap-size` | `2.75rem` (44 px) | `tokens.css:60` |

## 5. Componentes reales

| Componente | Clase | Medidas y colores tomados de |
| --- | --- | --- |
| Botón base | `.btn` | `min-height: var(--tap-size)`, radio 999 px, `components.css:146-176` |
| Botón primario | `.btn--primary` | marca + `--on-brand`, `components.css:178-187` |
| Botón fantasma / peligro | `.btn--ghost`, `.btn--danger` | `components.css:189-206` |
| Insignia | `.badge`, `.badge--gold` | `components.css:227-252` |
| Panel / tarjeta | `.panel` | `--surface-raised`, `--radius-lg`, `--shadow-raised`, `components.css:254-264` |
| Aviso | `.notice--info`, `.notice--warn` | `components.css:375-398` |
| Segmentado | `.segmented`, `.segmented__option` | `components.css:490+` |
| Cuadrícula clásica | `.sopa-grid`, `.sopa-grid__cell` | tabla, mono, borde `--border`, `components.css:806-846` |
| Cuadrícula en juego | `.play .sopa-grid` | `--cell: clamp(1.5rem, min(3.1vw, 3.4vh), 3rem)`, `components.css:1148-1160` |
| Foco visible | `:focus-visible` | `3px solid var(--focus)`, offset 2 px, `base.css:83-87` |
| Movimiento reducido | media query global | duración `.001ms!important`, `base.css:151-160` |

## 6. Decisiones del prototipo móvil

Todo esto vive en `design/jla-live-mobile/01-participant.html`, es local y no toca el
clásico (S3). El detalle de interacción y la evidencia están en el README del prototipo.

- **Cuadrícula 20 × 20 (S9).** Se mantiene la esencia: 20 filas por 20 columnas y las
  diez palabras reales de `El Desafío de la Cruz`. El tamaño de celda se deriva del ancho
  del contenedor con una unidad de contenedor (`100cqw / 20`) multiplicada por el zoom.
- **Zoom explícito (S9).** `Ajustar` (todo el tablero a lo ancho), `Detalle 1,6×` (lectura
  cómoda, valor inicial) y `2,2×` (letra grande con desplazamiento interno). No hay
  gesto de pellizco que secuestre el zoom de accesibilidad del navegador: el `<meta
  viewport>` no usa `user-scalable=no` ni `maximum-scale`.
- **Modos explícitos (S8, S9).** `Seleccionar` pone `touch-action: none` **solo** en el
  contenedor del tablero y captura el puntero; `Mover` devuelve el gesto al navegador y
  desplaza el tablero con arrastre de ratón o scroll táctil. Fuera del tablero la página
  se desplaza siempre.
- **Dos formas de seleccionar (S7).** Arrastrar con dedo/ratón (Pointer Events con
  captura y bloqueo a una de las ocho direcciones) o tocar la primera y la última letra.
  Ambas aceptan sentido inverso.
- **Estados visuales.** Selección pendiente: fondo `--jla-gold` con tinta `#241a06` y
  ancla con anillo `--jla-green-deep`; palabra confirmada: fondo `--success` con blanco.
  Foco de teclado: `3px solid var(--focus)`.
- **Jerarquía móvil (S9).** Título compacto y etiqueta «Prototipo local · sin sala real»
  arriba; el tablero con sus controles (modo, zoom, confirmar/limpiar) va **antes** de la
  lista completa de palabras, el progreso y el aviso de simulación. Así la primera fila
  jugable queda en el viewport inicial de 390×844 y 360×640 sin exigir que entren todas
  las filas ni todas las acciones a la vez.
- **Accesibilidad.** La cuadrícula es un solo tab stop con foco móvil (una celda con
  `tabindex="0"`, el resto `-1`); flechas mueven el foco, `Enter`/`Espacio` marcan inicio
  y fin, `Escape` limpia. Los cambios se anuncian por `role="status"` sin reloj ni
  cuenta regresiva. El prototipo no simula ser seguro: dice «Prototipo local · sin sala
  real» y aclara que la validación ocurre solo en el navegador.
