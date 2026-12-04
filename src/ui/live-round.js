// Rondas de sopa: la grilla es pública, las soluciones no. Varias palabras por sala (S13):
// el anfitrión anuncia cada palabra, ve el ranking acumulado entre rondas y descarga el total.
import { el } from "./dom.js";
import { LIVE_BOARD_SIZE } from "../core/sopa-live-setup.js";
import { answerCells } from "../live/round/model.js";
import { SELECTION_NOT_A_LINE, lineCells, lineFromCells } from "../live/round/selection.js";
import { flameState } from "../live/round/flame.js";
import { createAnswerFeedback } from "../live/round/feedback.js";
import { MAX_ROUNDS_PER_ROOM } from "../live/lobby/paths.js";

// S19: el tablero en vivo es de 12 × 12; la sopa clásica conserva su propio tamaño.
const SIZE = LIVE_BOARD_SIZE;

/** Gérmenes del confeti: piezas deterministas, sin azar ni librerías (S21). */
const CONFETTI_PIECES = 12;

function safeStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

/** Mejor esfuerzo: en iPhone no existe `navigator.vibrate` y entonces no vibra nada. */
function vibrateIfAvailable(pattern) {
  const vibrate = globalThis.navigator?.vibrate;
  return typeof vibrate === "function" ? vibrate.call(globalThis.navigator, pattern) : false;
}

/** Estructura del fuego (S22): un núcleo con forma de llama y un poco de humo de brasa. */
function createFlameMeter() {
  const root = el("span", {
    class: "live-round__flame", "data-round-flame": "", "data-flame-stage": "yellow", "aria-hidden": "true",
  },
  el("span", { class: "live-round__flame-core", "aria-hidden": "true" }),
  el("span", { class: "live-round__flame-smoke", "aria-hidden": "true" }));
  return { root };
}

function point(button) {
  const index = Number(button?.dataset.roundCell);
  return Number.isInteger(index) && index >= 0 && index < SIZE * SIZE
    ? { row: Math.floor(index / SIZE), col: index % SIZE } : null;
}

export function createRoundView({ role, onStart, onSelect, onClose, onNext, onReveal, now }) {
  const admin = role === "admin";
  const player = role === "player";
  const projector = role === "viewer";
  const root = el("section", { class: "panel live-round", "data-live-round": "", hidden: true },
    el("h2", {}, "Rondas de sopa de letras"));
  const progress = admin ? el("p", { class: "field__hint", "data-round-progress": "", role: "status" }, `Hasta ${MAX_ROUNDS_PER_ROOM} palabras por sala.`) : null;
  const status = el("p", { class: "live-lobby__state", "data-round-status": "", role: "status", "aria-live": "polite" });
  const accumulated = player ? el("p", { "data-round-accumulated": "", role: "status" }) : null;
  const goal = el("p", { "data-round-target": "", role: "status" });
  const clock = el("p", { "data-round-timer": "", role: "timer" });
  // S22: el fuego va junto al reloj, en el teléfono y en la pantalla pública; nunca tapa el
  // tablero porque ocupa su propia línea del flujo, no una capa encima. El anfitrión no lo ve.
  const flame = player || projector ? createFlameMeter() : null;
  const clockRow = el("div", { class: "live-round__clock-row" }, clock, flame?.root);
  // S21: sonido, vibración y silencio sólo en el teléfono del jugador. El AudioContext se crea
  // recién en el toque de la selección (`prime`), nunca al dibujar la vista.
  const answerFeedback = player ? createAnswerFeedback({ storage: safeStorage(), vibrate: vibrateIfAvailable }) : null;
  const muteButton = player ? el("button", {
    class: "btn btn--ghost live-round__mute", type: "button", "data-action": "feedback-mute",
    "aria-pressed": "false", "aria-label": "Silenciar los sonidos", onclick: () => toggleAnswerSound(),
  }, "🔊") : null;
  const playerTools = player ? el("div", { class: "live-round__player-tools" }, muteButton) : null;
  // Aviso accesible propio de la revelación: no pisa el estado de la ronda ni del jugador.
  const revealNote = el("p", { class: "field__hint", "data-round-reveal": "", role: "status", hidden: true });
  // Aviso de la pista de los últimos segundos (S17, S29): distinto del de la solución revelada.
  const hintNote = el("p", { class: "field__hint", "data-round-hint-note": "", role: "status", hidden: true });
  // S27: cuántos la encontraron. Sólo el anfitrión y la pantalla pública; los comprobantes
  // siguen privados y el número nunca dice quién.
  const foundNote = admin || projector ? el("p", { class: "live-round__found", "data-round-found": "", role: "status", hidden: true }) : null;
  const feedback = el("p", { "data-round-feedback": "", role: "status", "aria-live": "polite" });
  // S26: nada se envía al tocar; el jugador elige y deselecciona y recién «Confirmar» envía.
  // Los botones viven debajo del tablero para que la grilla de 12 × 12 siga entrando entera.
  const confirmButton = player ? el("button", {
    class: "btn btn--primary live-round__confirm", type: "button", "data-action": "confirm-selection",
    disabled: true, "data-ineligible": "true", onclick: () => confirmSelection(),
  }, "Confirmar") : null;
  const clearButton = player ? el("button", {
    class: "btn btn--ghost live-round__clear", type: "button", "data-action": "clear-selection",
    disabled: true, "data-ineligible": "true", onclick: () => clearSelection(),
  }, "Limpiar") : null;
  const selectionActions = player ? el("div", { class: "live-round__selection-actions" }, confirmButton, clearButton) : null;
  const word = el("select", { id: "round-word", class: "input" });
  const duration = el("input", { id: "round-duration", class: "input", type: "number", min: "10", max: "600", step: "1", value: "60" });
  const startButton = el("button", { type: "submit", class: "btn btn--primary", "data-action": "start-round" }, "Iniciar ronda");
  const setup = admin ? el("form", { class: "live-round__setup" },
    el("label", { for: "round-word" }, "Palabra que se anuncia"), word,
    el("label", { for: "round-duration" }, "Duración en segundos (10–600)"), duration,
    startButton) : null;
  setup?.addEventListener("submit", (event) => {
    event.preventDefault();
    void onStart({ wordId: word.value, durationMs: Number(duration.value) * 1000 });
  });
  // Ronda en curso: el anfitrión puede cerrarla antes de tiempo (S13) y, al terminar, lanzar
  // la palabra siguiente. Los botones viven fuera del formulario de preparación.
  const closeButton = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "close-round", hidden: true, onclick: () => void onClose?.() }, "Terminar la ronda ahora") : null;
  // S15: sólo el anfitrión revela, sólo cuando la palabra ya terminó y una sola vez.
  const revealButton = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "reveal-solution", "aria-label": "Mostrar solución", hidden: true, onclick: () => void onReveal?.() }, "Mostrar solución") : null;
  const nextButton = admin ? el("button", { class: "btn btn--primary", type: "button", "data-action": "next-round", hidden: true, onclick: () => void onNext?.() }, "Siguiente palabra") : null;
  const rankingToggle = admin ? el("button", { class: "btn btn--ghost", type: "button", "data-action": "ranking-toggle", "aria-expanded": "false", onclick: () => toggleRanking() }, "Ver ranking") : null;
  const ranking = admin || role === "viewer"
    ? el("ol", { class: "live-round__ranking", "data-round-ranking": "", "aria-label": "Ranking acumulado de la partida", hidden: true })
    : null;
  if (setup) root.append(setup);
  if (progress) root.append(progress);
  const zoom = el("input", { id: "round-zoom", type: "range", min: "22", max: "48", step: "2", value: "32" });
  const board = el("div", { class: "live-round__viewport" },
    el("div", { class: "live-round__grid", "data-round-grid": "", role: "grid", "aria-label": "Tablero de sopa de letras" }));
  const grid = board.firstElementChild;
  zoom.addEventListener("input", () => grid.style.setProperty("--live-cell", `${zoom.value}px`));
  const actions = admin ? el("div", { class: "form-actions" }, closeButton, revealButton, nextButton) : null;
  const boardHint = el("p", { class: "field__hint" }, player
    ? "Tocá una letra para elegirla y tocála otra vez para quitarla; también podés arrastrar la línea completa. Nada se envía hasta que pulses «Confirmar»."
    : "Tablero público: las soluciones siguen privadas.");
  const playing = el("div", { hidden: true }, goal, clockRow, foundNote, revealNote, hintNote,
    actions,
    el("label", { for: "round-zoom" }, "Zoom del tablero"), zoom,
    boardHint,
    board, selectionActions, feedback, playerTools);
  root.append(playing);
  // Debajo del tablero: el acumulado propio y el estado entre rondas no empujan la grilla
  // fuera de la pantalla móvil (360x640 / 390x844).
  if (accumulated) root.append(accumulated);
  root.append(status);
  const scores = admin ? el("ol", { "data-round-scores": "", "aria-label": "Puntajes de esta ronda" }) : null;
  if (scores) root.append(scores);
  if (ranking) {
    if (rankingToggle) root.append(rankingToggle);
    root.append(ranking);
  }
  let active;
  let ended = false;
  let revealed = false;
  let hasBoard = false;
  let dragging;
  let cells = [];
  // S26: conjunto de celdas elegidas por el jugador; vacío significa «Confirmar» deshabilitado.
  let selected = new Set();
  let solved = false;
  let flameLoop;
  let flameIsFrame = false;
  let flamePaintedAt = 0;
  let flareTimer;
  let confettiTimer;
  const nowMs = typeof now === "function" ? now : () => Date.now();

  /** Escribe el estado del fuego como propiedades CSS: tamaño y ritmo de parpadeo. */
  function applyFlameState(state) {
    if (!flame || !state) return;
    flame.root.dataset.flameStage = state.stage;
    flame.root.style.setProperty("--flame-scale", String(state.scale));
    flame.root.style.setProperty("--flame-flicker", `${state.flickerMs}ms`);
    if (state.lastFive) flame.root.dataset.flameHot = "true";
    else delete flame.root.dataset.flameHot;
  }

  /**
   * S22: el fuego se calcula sólo con el tiempo que queda de la ronda, sin una escritura por
   * segundo (S7). Un solo bucle, que se detiene al terminar la ronda o al cerrarse la vista.
   */
  function paintFlame() {
    if (!flame || !active) return;
    const state = flameState(Math.max(0, active.openedAt + active.durationMs - nowMs()), active.durationMs);
    if (!state) return;
    applyFlameState(state);
    if (state.ended) markEnded();
  }

  function stopFlame() {
    if (flameLoop === undefined) return;
    if (flameIsFrame) globalThis.cancelAnimationFrame?.(flameLoop);
    else globalThis.clearInterval?.(flameLoop);
    flameLoop = undefined;
  }

  function startFlame() {
    if (!flame) return;
    stopFlame();
    flame.root.hidden = false;
    flamePaintedAt = 0;
    paintFlame();
    if (!active || ended) return;
    if (typeof globalThis.requestAnimationFrame !== "function") {
      flameIsFrame = false;
      flameLoop = globalThis.setInterval?.(paintFlame, 250);
      return;
    }
    flameIsFrame = true;
    const step = (time) => {
      // Repintar cada 200 ms alcanza para tamaño y color y es barato en teléfonos viejos.
      if (time - flamePaintedAt >= 200) { flamePaintedAt = time; paintFlame(); }
      if (!active || ended) { flameLoop = undefined; return; }
      flameLoop = globalThis.requestAnimationFrame?.(step);
    };
    flameLoop = globalThis.requestAnimationFrame?.(step);
  }

  /** Destello corto: al aparecer la pista de los últimos segundos y en el acierto del jugador. */
  function flare() {
    if (!flame) return;
    flame.root.dataset.flameFlare = "true";
    if (flareTimer !== undefined) clearTimeout(flareTimer);
    flareTimer = setTimeout(() => {
      flareTimer = undefined;
      if (flame) delete flame.root.dataset.flameFlare;
    }, 700);
  }

  /** Confeti del acierto (S21): DOM y CSS, sin librerías, y se quita solo. */
  function celebrate() {
    if (!player) return;
    root.querySelector("[data-round-confetti]")?.remove();
    if (confettiTimer !== undefined) clearTimeout(confettiTimer);
    const pieces = Array.from({ length: CONFETTI_PIECES }, (_, index) => {
      const piece = el("span", { class: "live-round__confetti-piece", "data-confetti-piece": String(index) });
      piece.style.setProperty("--confetti-x", `${index * 7 - 38}%`);
      piece.style.setProperty("--confetti-delay", `${index * 40}ms`);
      piece.style.setProperty("--confetti-hue", String((index * 47) % 360));
      piece.style.setProperty("--confetti-drift", `${(index % 2 === 0 ? 1 : -1) * (8 + index)}%`);
      return piece;
    });
    const burst = el("div", { class: "live-round__confetti", "data-round-confetti": "", "aria-hidden": "true" }, pieces);
    root.append(burst);
    confettiTimer = setTimeout(() => { confettiTimer = undefined; burst.remove(); }, 1_400);
  }

  function toggleAnswerSound() {
    if (!answerFeedback || !muteButton) return;
    applySoundButton(answerFeedback.toggleMute());
  }

  function applySoundButton(muted = answerFeedback?.muted ?? false) {
    if (!muteButton) return;
    muteButton.textContent = muted ? "🔇" : "🔊";
    muteButton.setAttribute("aria-pressed", String(muted));
    muteButton.setAttribute("aria-label", muted ? "Activar los sonidos" : "Silenciar los sonidos");
  }
  applySoundButton();

  /** El formulario de preparación se oculta sólo mientras hay una ronda viva. */
  function syncSetup() {
    if (setup) setup.hidden = Boolean(active);
  }

  function toggleRanking() {
    if (!ranking || !rankingToggle) return;
    ranking.hidden = !ranking.hidden;
    rankingToggle.setAttribute("aria-expanded", String(!ranking.hidden));
    rankingToggle.textContent = ranking.hidden ? "Ver ranking" : "Ocultar ranking";
  }

  /** La ronda terminó (reloj del servidor o cierre del anfitrión): no admite más selecciones. */
  function markEnded() {
    if (ended) return;
    ended = true;
    stopFlame();
    if (flame && active) applyFlameState(flameState(0, active.durationMs));
    cells.forEach((cell) => { cell.disabled = true; });
    // Al terminar la ronda no queda ninguna selección pendiente (S26).
    selected.clear();
    paintSelection();
    clock.textContent = typeof active?.closedAt === "number" ? "La ronda terminó" : "Tiempo terminado";
    if (admin) {
      closeButton.hidden = true;
      if (revealButton) revealButton.hidden = revealed;
      nextButton.hidden = false;
    }
  }

  /**
   * Marca en el tablero las celdas de la palabra revelada (S15). Sólo esas celdas: la clave la
   * validó el servidor contra la solución privada de la ronda, así que no hay otra palabra.
   */
  function markRevealed(answerKey) {
    const answer = new Set(answerCells(answerKey) ?? []);
    if (answer.size === 0 || cells.length === 0) return;
    revealed = true;
    cells.forEach((cell, index) => {
      if (answer.has(index)) {
        cell.dataset.reveal = "true";
        cell.setAttribute("aria-label", `${cell.getAttribute("aria-label")}, parte de la solución`);
      } else if (cell.dataset.reveal === "true") {
        delete cell.dataset.reveal;
      }
    });
    if (revealButton) revealButton.hidden = true;
    revealNote.textContent = "Solución marcada en el tablero.";
    revealNote.hidden = false;
  }

  /** Apaga la pista (S17): al empezar la palabra siguiente el tablero se vuelve a dibujar. */
  function clearHintMarks() {
    cells.forEach((cell, index) => {
      if (cell.dataset.hint !== "true") return;
      delete cell.dataset.hint;
      cell.setAttribute("aria-label", `Fila ${Math.floor(index / SIZE) + 1}, columna ${index % SIZE + 1}, ${cell.textContent ?? ""}`);
    });
    hintNote.hidden = true;
    hintNote.textContent = "";
  }

  /**
   * Marca en el tablero las celdas de la pista de los últimos segundos (S17, S29). Es un estilo propio
   * (`data-hint`), distinto del de la solución (`data-reveal`): ninguna celda de la pista se
   * confunde con la palabra resuelta.
   */
  function markHint(list) {
    const hinted = new Set((Array.isArray(list) ? list : []).filter((index) => Number.isInteger(index) && index >= 0 && index < cells.length));
    if (hinted.size === 0) return;
    cells.forEach((cell, index) => {
      if (hinted.has(index) && cell.dataset.hint !== "true") {
        cell.dataset.hint = "true";
        cell.setAttribute("aria-label", `${cell.getAttribute("aria-label")}, pista de los últimos segundos`);
      }
    });
    hintNote.textContent = hinted.size === 1
      ? "Pista de los últimos segundos: una letra de la palabra está marcada."
      : "Pista de los últimos segundos: dos letras de la palabra están marcadas.";
    hintNote.hidden = false;
    // S22: la pista enciende el fuego un instante.
    flare();
  }

  /** Índice del tablero de un punto tocado. */
  function cellIndex(at) {
    return at.row * SIZE + at.col;
  }

  /**
   * S26: pinta la selección en el tablero y ajusta los dos botones. `aria-pressed` es el
   * resaltado visible y también lo que anuncia el lector de pantalla; «Confirmar» queda
   * deshabilitado mientras no haya ninguna letra elegida.
   */
  function paintSelection() {
    cells.forEach((button, index) => { button.setAttribute("aria-pressed", String(selected.has(index))); });
    if (confirmButton) {
      const unavailable = selected.size === 0 || solved || ended || !active;
      confirmButton.disabled = unavailable;
      confirmButton.dataset.ineligible = String(unavailable);
    }
    if (clearButton) {
      const unavailable = selected.size === 0;
      clearButton.disabled = unavailable;
      clearButton.dataset.ineligible = String(unavailable);
    }
  }

  function setSelection(next) {
    selected = new Set(next);
    paintSelection();
  }

  /** Un toque elige la letra; otro toque en la misma letra la deselecciona (S26). */
  function toggleCell(at) {
    const index = cellIndex(at);
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
    feedback.textContent = "";
    delete feedback.dataset.feedbackKind;
    paintSelection();
  }

  function clearSelection() {
    if (selected.size === 0) { paintSelection(); return; }
    setSelection([]);
  }

  /**
   * S26: «Confirmar» envía recién ahora. Si las letras elegidas no son exactamente una línea
   * recta contigua, se avisa y no se envía nada; si lo son, el intento sale por el mismo
   * camino de siempre (guardia de un segundo, validación y puntaje del servidor).
   */
  function confirmSelection() {
    if (!active || ended || solved || selected.size === 0) return;
    const line = lineFromCells([...selected], SIZE);
    if (!line.ok) {
      feedback.textContent = line.error ?? SELECTION_NOT_A_LINE;
      delete feedback.dataset.feedbackKind;
      return;
    }
    // S21: el AudioContext nace dentro de este toque, que es lo que iOS exige para sonar.
    answerFeedback?.prime();
    clearSelection();
    void onSelect(line.start, line.end);
  }

  const fromPointer = (event) => point(document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-round-cell]"));
  if (player) {
    // Arrastrar sigue eligiendo la línea completa entre la primera y la última letra.
    grid.addEventListener("pointerdown", (event) => {
      const initial = point(event.target.closest("[data-round-cell]"));
      if (!initial || !active || ended || solved) return;
      dragging = { initial };
      event.preventDefault();
    });
    grid.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const to = fromPointer(event);
      if (!to) return;
      const line = lineCells(cellIndex(dragging.initial), cellIndex(to), SIZE);
      setSelection(line ?? [cellIndex(dragging.initial)]);
      event.preventDefault();
    });
    grid.addEventListener("pointerup", (event) => {
      if (!dragging) return;
      const { initial } = dragging;
      dragging = undefined;
      const to = fromPointer(event);
      // Sin arrastre, el toque elige o deselecciona una sola letra (S26).
      if (!to || (to.row === initial.row && to.col === initial.col)) toggleCell(initial);
      event.preventDefault();
    });
    grid.addEventListener("pointercancel", () => { dragging = undefined; });
    grid.addEventListener("click", (event) => {
      if (event.detail !== 0) return; // el puntero ya resolvió ratón y tacto
      const to = point(event.target.closest("[data-round-cell]"));
      if (!to || !active || ended || solved) return;
      toggleCell(to);
    });
  }
  return {
    root,
    /** Palabras todavía disponibles del tablero aprobado; el contador sale de las usadas. */
    words(options) {
      if (!admin || !Array.isArray(options)) return;
      const available = options.filter((option) => option?.used !== true);
      const used = options.length - available.length;
      word.replaceChildren(...available.map(({ wordId, text }) => el("option", { value: wordId }, text)));
      startButton.disabled = available.length === 0;
      startButton.dataset.ineligible = String(available.length === 0);
      if (progress) {
        progress.textContent = available.length === 0
          ? `Se jugaron las ${MAX_ROUNDS_PER_ROOM} palabras de esta sala. Descargá el ranking y terminá la partida.`
          : `Palabra ${used + 1} de ${Math.min(options.length, MAX_ROUNDS_PER_ROOM)} · quedan ${available.length} del tablero aprobado.`;
      }
      status.textContent = used === 0 ? "" : "Ronda cerrada: elegí la próxima palabra y su duración.";
      root.hidden = false;
      // Entre rondas se vuelve al formulario; con una ronda viva el formulario sigue oculto.
      syncSetup();
    },
    draw(round) {
      if (!round || round.schema !== "jla.live.round.v1" || typeof round.grid !== "string" || round.grid.length !== SIZE * SIZE) return;
      root.hidden = false;
      playing.hidden = false;
      hasBoard = true;
      if (active?.openedAt === round.openedAt) {
        active = { ...active, closedAt: round.closedAt };
        syncSetup();
        if (typeof round.closedAt === "number") markEnded();
        return;
      }
      active = round;
      syncSetup();
      ended = false;
      revealed = false;
      solved = false;
      selected.clear();
      status.textContent = "";
      feedback.textContent = "";
      revealNote.hidden = true;
      revealNote.textContent = "";
      hintNote.hidden = true;
      hintNote.textContent = "";
      if (closeButton) closeButton.hidden = typeof round.closedAt === "number";
      if (revealButton) revealButton.hidden = true;
      if (nextButton) nextButton.hidden = true;
      goal.textContent = `Buscá: ${round.target}`;
      clock.textContent = "";
      grid.replaceChildren(...[...round.grid].map((letter, index) => el("button", {
        type: "button", class: "live-round__cell", "data-round-cell": String(index),
        "aria-label": `Fila ${Math.floor(index / SIZE) + 1}, columna ${index % SIZE + 1}, ${letter}`, "aria-pressed": "false",
        disabled: !player,
      }, letter)));
      cells = [...grid.children];
      paintSelection();
      // El zoom arranca ajustado al ancho del teléfono: el control muestra el tamaño real.
      const rendered = cells[0]?.getBoundingClientRect?.().width;
      if (Number.isFinite(rendered) && rendered > 0) zoom.value = String(Math.round(rendered));
      if (typeof round.closedAt === "number") markEnded();
      else startFlame();
    },
    /** No hay ronda viva: la palabra revelada sigue visible hasta la próxima (S15). */
    betweenRounds() {
      active = undefined;
      ended = false;
      solved = false;
      // Entre rondas no queda ninguna selección ni contador de la palabra anterior (S26/S27).
      selected.clear();
      paintSelection();
      if (foundNote) { foundNote.hidden = true; foundNote.textContent = ""; }
      stopFlame();
      if (flame) flame.root.hidden = true;
      syncSetup();
      // El tablero queda a la vista con la solución marcada; el reloj y los botones se apagan.
      playing.hidden = !hasBoard;
      if (closeButton) closeButton.hidden = true;
      if (revealButton) revealButton.hidden = true;
      if (nextButton) nextButton.hidden = true;
      clearHintMarks();
      clock.textContent = "";
      status.textContent = admin
        ? "Ronda archivada en el ranking acumulado."
        : player ? "Esperando la próxima palabra del anfitrión." : "Ronda archivada: esperando la próxima palabra.";
      root.hidden = root.hidden && !admin;
    },
    tick(nowMs) {
      if (!active || ended) return;
      const remaining = Math.max(0, active.openedAt + active.durationMs - nowMs);
      clock.textContent = remaining > 0 ? `Quedan ${Math.ceil(remaining / 1000)} segundos` : "Tiempo terminado";
      if (remaining === 0) markEnded();
    },
    result(message, score) {
      // Un aviso posterior no pisa el acierto ya mostrado (S27): el jugador tiene que ver que
      // «los demás siguen buscando» en esta ronda.
      if (feedback.dataset.feedbackKind === "correct") return;
      feedback.textContent = typeof score === "number" ? `${message} ${score} puntos.` : message;
      delete feedback.dataset.feedbackKind;
      if (typeof score === "number") cells.forEach((cell) => { cell.disabled = true; });
    },
    /**
     * Acierto del jugador (S21 y S27): «¡Correcto! +N puntos · los demás siguen buscando», con
     * los puntos del servidor, sonido alegre, vibración breve donde se pueda, confeti que se
     * quita solo y un destello del fuego. La ronda no termina: los demás siguen jugando.
     */
    correct(score) {
      const points = typeof score === "number" ? ` +${score} puntos` : "";
      feedback.textContent = `¡Correcto!${points} · los demás siguen buscando`;
      feedback.dataset.feedbackKind = "correct";
      solved = true;
      selected.clear();
      cells.forEach((cell) => { cell.disabled = true; });
      paintSelection();
      celebrate();
      flare();
      answerFeedback?.correct();
    },
    /** Selección equivocada: sólo un tono grave y suave; no hay castigo visual ni vibración. */
    wrong(message) {
      feedback.textContent = message;
      feedback.dataset.feedbackKind = "wrong";
      answerFeedback?.wrong();
    },
    /** Cierre de la vista: no queda ningún bucle, temporizador ni audio abierto. */
    dispose() {
      stopFlame();
      if (flareTimer !== undefined) { clearTimeout(flareTimer); flareTimer = undefined; }
      if (confettiTimer !== undefined) { clearTimeout(confettiTimer); confettiTimer = undefined; }
      root.querySelector("[data-round-confetti]")?.remove();
      answerFeedback?.dispose();
    },
    leaderboard(entries) {
      if (!scores) return;
      scores.replaceChildren(...entries.map(({ name, score }) => el("li", {}, `${name}: ${score} puntos`)));
    },
    /** Ranking acumulado: posiciones compartidas en empate, una fila por jugador. */
    ranking(entries) {
      if (!ranking) return;
      ranking.replaceChildren(...(entries ?? []).map(({ position, alias, score }) =>
        el("li", { class: "live-round__ranking-row" }, `${position}. ${alias} · ${score} puntos`)));
      if (!admin) {
        ranking.hidden = (entries ?? []).length === 0;
        if (!ranking.hidden) root.hidden = false;
      }
    },
    /** Marca la solución (S15): la clave ya validada contra la solución privada del servidor. */
    reveal(answerKey) {
      markRevealed(answerKey);
    },
    /** Pista de los últimos segundos (S17, S29): celdas que el servidor ya validó. */
    hint(list) {
      markHint(list);
    },
    /**
     * S27: cuántos la encontraron. Sólo lo reciben el anfitrión y la pantalla pública; el
     * teléfono del jugador no tiene este aviso y su acierto ya dice que los demás siguen.
     */
    found(count) {
      if (!foundNote) return;
      if (!Number.isInteger(count) || count <= 0) {
        foundNote.hidden = true;
        foundNote.textContent = "";
        return;
      }
      foundNote.textContent = `${count} la encontraron`;
      foundNote.hidden = false;
    },
    /** Puntaje acumulado propio del jugador, con la ronda en curso si ya respondió. */
    accumulated(text) {
      if (!accumulated) return;
      accumulated.textContent = text;
    },
  };
}
