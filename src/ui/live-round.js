// One local Sopa round: the 20×20 grid is public, the answer coordinates are not.
import { el } from "./dom.js";
import { selectionKey } from "../live/round/model.js";

const SIZE = 20;
function point(button) {
  const index = Number(button?.dataset.roundCell);
  return Number.isInteger(index) && index >= 0 && index < SIZE * SIZE
    ? { row: Math.floor(index / SIZE), col: index % SIZE } : null;
}

export function createRoundView({ role, onStart, onSelect }) {
  const admin = role === "admin";
  const player = role === "player";
  const root = el("section", { class: "panel live-round", "data-live-round": "", hidden: true },
    el("h2", {}, "Ronda de sopa de letras"));
  const goal = el("p", { "data-round-target": "", role: "status" });
  const clock = el("p", { "data-round-timer": "", role: "timer" });
  const feedback = el("p", { "data-round-feedback": "", role: "status", "aria-live": "polite" });
  const word = el("select", { id: "round-word", class: "input" });
  const duration = el("input", { id: "round-duration", class: "input", type: "number", min: "10", max: "600", step: "1", value: "60" });
  const setup = admin ? el("form", { class: "live-round__setup" },
    el("label", { for: "round-word" }, "Palabra que se anuncia"), word,
    el("label", { for: "round-duration" }, "Duración en segundos (10–600)"), duration,
    el("button", { type: "submit", class: "btn btn--primary", "data-action": "start-round" }, "Iniciar ronda")) : null;
  setup?.addEventListener("submit", (event) => {
    event.preventDefault();
    void onStart({ wordId: word.value, durationMs: Number(duration.value) * 1000 });
  });
  if (setup) root.append(setup);
  const zoom = el("input", { id: "round-zoom", type: "range", min: "22", max: "48", step: "2", value: "32" });
  const board = el("div", { class: "live-round__viewport" },
    el("div", { class: "live-round__grid", "data-round-grid": "", role: "grid", "aria-label": "Tablero de sopa de letras" }));
  const grid = board.firstElementChild;
  zoom.addEventListener("input", () => grid.style.setProperty("--live-cell", `${zoom.value}px`));
  grid.style.setProperty("--live-cell", `${zoom.value}px`);
  const playing = el("div", { hidden: true }, goal, clock,
    el("label", { for: "round-zoom" }, "Zoom del tablero"), zoom,
    el("p", { class: "field__hint" }, player ? "Arrastrá una línea o elegí la primera y la última letra. Podés volver a intentar sin perder puntos." : "Tablero público: las soluciones siguen privadas."),
    board, feedback);
  root.append(playing);
  const scores = admin ? el("ol", { "data-round-scores": "", "aria-label": "Puntajes de esta ronda" }) : null;
  if (scores) root.append(scores);
  let active;
  let anchor;
  let dragging;
  let cells = [];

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
      if (!initial || !active) return;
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
      if (!to || !active) return;
      if (anchor) commit(anchor, to);
      else { anchor = to; highlight(to, to); feedback.textContent = "Ahora elegí la última letra."; }
    });
  }
  return {
    root,
    words(options) {
      if (!admin || !Array.isArray(options) || options.length === 0) return;
      word.replaceChildren(...options.map(({ wordId, text }) => el("option", { value: wordId }, text)));
      root.hidden = false;
    },
    draw(round) {
      if (!round || round.schema !== "jla.live.round.v1" || typeof round.grid !== "string" || round.grid.length !== 400) return;
      root.hidden = false;
      setup && (setup.hidden = true);
      playing.hidden = false;
      if (active?.openedAt === round.openedAt) return;
      active = round;
      goal.textContent = `Buscá: ${round.target}`;
      grid.replaceChildren(...[...round.grid].map((letter, index) => el("button", {
        type: "button", class: "live-round__cell", "data-round-cell": String(index),
        "aria-label": `Fila ${Math.floor(index / SIZE) + 1}, columna ${index % SIZE + 1}, ${letter}`, "aria-pressed": "false",
        disabled: !player,
      }, letter)));
      cells = [...grid.children];
    },
    tick(nowMs) {
      if (!active) return;
      const remaining = Math.max(0, active.openedAt + active.durationMs - nowMs);
      clock.textContent = remaining > 0 ? `Quedan ${Math.ceil(remaining / 1000)} segundos` : "Tiempo terminado";
      if (remaining === 0) cells.forEach((cell) => { cell.disabled = true; });
    },
    result(message, score) {
      feedback.textContent = typeof score === "number" ? `${message} ${score} puntos.` : message;
      if (typeof score === "number") cells.forEach((cell) => { cell.disabled = true; });
    },
    leaderboard(entries) {
      if (!scores) return;
      scores.replaceChildren(...entries.map(({ name, score }) => el("li", {}, `${name}: ${score} puntos`)));
    },
  };
}
