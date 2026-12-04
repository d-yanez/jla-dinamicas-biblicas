// Rondas de sopa: la grilla es pública, las soluciones no. Varias palabras por sala (S13):
// el anfitrión anuncia cada palabra, ve el ranking acumulado entre rondas y descarga el total.
import { el } from "./dom.js";
import { LIVE_BOARD_SIZE } from "../core/sopa-live-setup.js";
import { answerCells, selectionKey } from "../live/round/model.js";
import { MAX_ROUNDS_PER_ROOM } from "../live/lobby/paths.js";

// S19: el tablero en vivo es de 12 × 12; la sopa clásica conserva su propio tamaño.
const SIZE = LIVE_BOARD_SIZE;
function point(button) {
  const index = Number(button?.dataset.roundCell);
  return Number.isInteger(index) && index >= 0 && index < SIZE * SIZE
    ? { row: Math.floor(index / SIZE), col: index % SIZE } : null;
}

export function createRoundView({ role, onStart, onSelect, onClose, onNext, onReveal }) {
  const admin = role === "admin";
  const player = role === "player";
  const root = el("section", { class: "panel live-round", "data-live-round": "", hidden: true },
    el("h2", {}, "Rondas de sopa de letras"));
  const progress = admin ? el("p", { class: "field__hint", "data-round-progress": "", role: "status" }, `Hasta ${MAX_ROUNDS_PER_ROOM} palabras por sala.`) : null;
  const status = el("p", { class: "live-lobby__state", "data-round-status": "", role: "status", "aria-live": "polite" });
  const accumulated = player ? el("p", { "data-round-accumulated": "", role: "status" }) : null;
  const goal = el("p", { "data-round-target": "", role: "status" });
  const clock = el("p", { "data-round-timer": "", role: "timer" });
  // Aviso accesible propio de la revelación: no pisa el estado de la ronda ni del jugador.
  const revealNote = el("p", { class: "field__hint", "data-round-reveal": "", role: "status", hidden: true });
  // Aviso de la pista de mitad de ronda (S17): distinto del de la solución revelada.
  const hintNote = el("p", { class: "field__hint", "data-round-hint-note": "", role: "status", hidden: true });
  const feedback = el("p", { "data-round-feedback": "", role: "status", "aria-live": "polite" });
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
  const playing = el("div", { hidden: true }, goal, clock, revealNote, hintNote,
    actions,
    el("label", { for: "round-zoom" }, "Zoom del tablero"), zoom,
    el("p", { class: "field__hint" }, player ? "Arrastrá una línea o elegí la primera y la última letra. Podés volver a intentar sin perder puntos." : "Tablero público: las soluciones siguen privadas."),
    board, feedback);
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
  let anchor;
  let dragging;
  let cells = [];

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
    cells.forEach((cell) => { cell.disabled = true; });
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
    const selected = new Set(answerCells(answerKey) ?? []);
    if (selected.size === 0 || cells.length === 0) return;
    revealed = true;
    cells.forEach((cell, index) => {
      if (selected.has(index)) {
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
   * Marca en el tablero las celdas de la pista de mitad de ronda (S17). Es un estilo propio
   * (`data-hint`), distinto del de la solución (`data-reveal`): ninguna celda de la pista se
   * confunde con la palabra resuelta.
   */
  function markHint(list) {
    const selected = new Set((Array.isArray(list) ? list : []).filter((index) => Number.isInteger(index) && index >= 0 && index < cells.length));
    if (selected.size === 0) return;
    cells.forEach((cell, index) => {
      if (selected.has(index) && cell.dataset.hint !== "true") {
        cell.dataset.hint = "true";
        cell.setAttribute("aria-label", `${cell.getAttribute("aria-label")}, pista de mitad de ronda`);
      }
    });
    hintNote.textContent = selected.size === 1
      ? "Pista de mitad de ronda: una letra de la palabra está marcada."
      : "Pista de mitad de ronda: dos letras de la palabra están marcadas.";
    hintNote.hidden = false;
  }

  function highlight(from, to) {
    const deltaRow = to.row - from.row;
    const deltaCol = to.col - from.col;
    const valid = selectionKey(from, to);
    const length = Math.max(Math.abs(deltaRow), Math.abs(deltaCol));
    const rowStep = Math.sign(deltaRow);
    const colStep = Math.sign(deltaCol);
    const selected = new Set(valid ? Array.from({ length: length + 1 }, (_, step) => (from.row + rowStep * step) * SIZE + from.col + colStep * step) : [from.row * SIZE + from.col]);
    cells.forEach((button, index) => { button.setAttribute("aria-pressed", String(selected.has(index))); });
  }
  const fromPointer = (event) => point(document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-round-cell]"));
  function commit(from, to) {
    if (!from || !to || !selectionKey(from, to)) { feedback.textContent = "Elegí una línea recta dentro del tablero."; return; }
    anchor = undefined;
    highlight(from, to);
    void onSelect(from, to);
  }
  if (player) {
    grid.addEventListener("pointerdown", (event) => {
      const initial = point(event.target.closest("[data-round-cell]"));
      if (!initial || !active || ended) return;
      dragging = { initial, from: anchor ?? initial };
      highlight(dragging.from, initial);
      event.preventDefault();
    });
    grid.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      const to = fromPointer(event);
      if (to) highlight(dragging.from, to);
      event.preventDefault();
    });
    grid.addEventListener("pointerup", (event) => {
      if (!dragging) return;
      const { initial, from } = dragging;
      dragging = undefined;
      const to = fromPointer(event);
      if (!to) { anchor = undefined; return; }
      if (initial.row !== to.row || initial.col !== to.col || anchor) commit(from, to);
      else { anchor = initial; highlight(initial, initial); feedback.textContent = "Ahora elegí la última letra."; }
      event.preventDefault();
    });
    grid.addEventListener("pointercancel", () => { dragging = undefined; anchor = undefined; cells.forEach((cell) => cell.setAttribute("aria-pressed", "false")); });
    grid.addEventListener("click", (event) => {
      if (event.detail !== 0) return; // pointerup already handles mouse and touch
      const to = point(event.target.closest("[data-round-cell]"));
      if (!to || !active || ended) return;
      if (anchor) commit(anchor, to);
      else { anchor = to; highlight(to, to); feedback.textContent = "Ahora elegí la última letra."; }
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
      // El zoom arranca ajustado al ancho del teléfono: el control muestra el tamaño real.
      const rendered = cells[0]?.getBoundingClientRect?.().width;
      if (Number.isFinite(rendered) && rendered > 0) zoom.value = String(Math.round(rendered));
      if (typeof round.closedAt === "number") markEnded();
    },
    /** No hay ronda viva: la palabra revelada sigue visible hasta la próxima (S15). */
    betweenRounds() {
      active = undefined;
      ended = false;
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
      feedback.textContent = typeof score === "number" ? `${message} ${score} puntos.` : message;
      if (typeof score === "number") cells.forEach((cell) => { cell.disabled = true; });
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
    /** Pista de mitad de ronda (S17): celdas de la palabra que el servidor ya validó. */
    hint(list) {
      markHint(list);
    },
    /** Puntaje acumulado propio del jugador, con la ronda en curso si ya respondió. */
    accumulated(text) {
      if (!accumulated) return;
      accumulated.textContent = text;
    },
  };
}
