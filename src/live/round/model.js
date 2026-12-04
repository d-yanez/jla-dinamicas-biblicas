// Public round preparation and read-only scoring projection. Security is enforced by
// emulator rules; these functions cannot authorize a score or a membership by themselves.
import { pathCells, directionById } from "../../core/sopa.js";
import { LIVE_BOARD_SIZE } from "../../core/sopa-live-setup.js";
import { MAX_ROUNDS_PER_ROOM } from "../lobby/paths.js";

export const ROUND_SCHEMA = "jla.live.round.v1";
export const ROUND_ARCHIVE_SCHEMA = "jla.live.round-archive.v1";
export const ROUND_DEFAULT_DURATION_MS = 60_000;
export const ROUND_MIN_DURATION_MS = 10_000;
export const ROUND_MAX_DURATION_MS = 600_000;

function validPoint(point) {
  return Number.isInteger(point?.row) && point.row >= 0 && point.row < LIVE_BOARD_SIZE
    && Number.isInteger(point?.col) && point.col >= 0 && point.col < LIVE_BOARD_SIZE;
}

/** Straight, bounded endpoint selection; reverse orientation remains distinct. */
export function selectionKey(start, end) {
  if (!validPoint(start) || !validPoint(end)) return null;
  const dr = end.row - start.row;
  const dc = end.col - start.col;
  if (dr === 0 && dc === 0) return null;
  if (dr !== 0 && dc !== 0 && Math.abs(dr) !== Math.abs(dc)) return null;
  return `r${start.row}c${start.col}-r${end.row}c${end.col}`;
}

/** Clave de selección tal como la valida el servidor: dos coordenadas dentro de 12x12. */
const ANSWER_KEY_PATTERN = /^r([0-9]|1[01])c([0-9]|1[01])-r([0-9]|1[01])c([0-9]|1[01])$/u;

/**
 * Celdas de una solución revelada (S15): sólo las de esa palabra, en orden. La clave usa el
 * mismo formato que ya valida el servidor (`rXcY-rXcY`) y sólo admite líneas rectas, así que
 * una revelación publicada nunca puede marcar el tablero entero ni otra palabra.
 */
export function answerCells(answerKey, size = LIVE_BOARD_SIZE) {
	if (typeof answerKey !== "string") return null;
	const match = ANSWER_KEY_PATTERN.exec(answerKey);
	if (!match) return null;
	const start = { row: Number(match[1]), col: Number(match[2]) };
	const end = { row: Number(match[3]), col: Number(match[4]) };
	if (!validPoint(start) || !validPoint(end)) return null;
	if (start.row >= size || start.col >= size || end.row >= size || end.col >= size) return null;
	const dr = end.row - start.row;
	const dc = end.col - start.col;
	if (dr === 0 && dc === 0) return null;
	if (dr !== 0 && dc !== 0 && Math.abs(dr) !== Math.abs(dc)) return null;
	const steps = Math.max(Math.abs(dr), Math.abs(dc));
	const rowStep = Math.sign(dr);
	const colStep = Math.sign(dc);
	return Array.from({ length: steps + 1 }, (_, step) => (start.row + rowStep * step) * size + start.col + colStep * step);
}

/**
 * Pista de los últimos segundos (S17, momento de S29): una o dos celdas de la palabra, separadas entre sí por al
 * menos una letra, elegidas con el generador aleatorio que se inyecte (así la prueba es
 * determinista). Nunca devuelve la palabra entera: con tres letras o menos la pista es una
 * sola celda, y dos celdas consecutivas no valen porque se leería un fragmento contiguo.
 */
export function hintCells({ cells, random = Math.random } = {}) {
	if (!Array.isArray(cells)) return null;
	const positions = [...new Set(cells)];
	if (positions.length < 2) return null;
	const source = typeof random === "function" ? random : Math.random;
	const pick = (list) => list[Math.min(list.length - 1, Math.max(0, Math.floor(Number(source()) * list.length)))];
	const firstIndex = positions.indexOf(pick(positions));
	const away = positions.map((_, index) => index).filter((index) => Math.abs(index - firstIndex) >= 2);
	if (positions.length <= 3 || away.length === 0) return [positions[firstIndex]];
	const secondIndex = pick(away);
	const chosen = [positions[firstIndex], positions[secondIndex]].sort((left, right) => left - right);
	return [...new Set(chosen)];
}

/** Never place the seed, word IDs, or coordinates in a participant-readable node. */
export function prepareRound({ board, wordId, durationMs = ROUND_DEFAULT_DURATION_MS } = {}) {
  if (!Number.isInteger(durationMs) || durationMs < ROUND_MIN_DURATION_MS || durationMs > ROUND_MAX_DURATION_MS || durationMs % 1000 !== 0) {
    return { ok: false, error: "La duración debe ser de 10 a 600 segundos enteros." };
  }
  if (board?.size !== LIVE_BOARD_SIZE || typeof board.grid !== "string" || !/^[A-Z]{144}$/.test(board.grid)) {
    return { ok: false, error: "El tablero aprobado no es válido." };
  }
  const placement = Object.values(board.placements ?? {}).find((item) => item?.wordId === wordId);
  const word = placement?.normalized;
  const direction = directionById(placement?.direction);
  if (!direction || typeof word !== "string" || !/^[A-Z]{2,12}$/.test(word) || !validPoint(placement.start)) {
    return { ok: false, error: "Elegí una palabra válida del tablero aprobado." };
  }
  const cells = pathCells({ size: LIVE_BOARD_SIZE, start: placement.start, directionId: direction.id, length: word.length });
  if (!cells || cells.map((index) => board.grid[index]).join("") !== word) {
    return { ok: false, error: "La ubicación de la palabra no coincide con el tablero aprobado." };
  }
  const last = cells.at(-1);
  const end = { row: Math.floor(last / LIVE_BOARD_SIZE), col: last % LIVE_BOARD_SIZE };
  const keys = [...new Set([selectionKey(placement.start, end), selectionKey(end, placement.start)])];
  return {
    ok: true,
    public: { schema: ROUND_SCHEMA, grid: board.grid, size: LIVE_BOARD_SIZE, target: word, durationMs },
    // `cells` son las celdas de la palabra en orden: la pista sólo puede
    // publicar celdas de esta lista privada (las reglas del servidor la comparan una a una).
    private: { answerKeys: keys, cells },
  };
}

/** Receipts carry the server-validated timestamp; local clocks only display countdown. */
export function scoreReceipt(round, receivedAt) {
  const openedAt = round?.openedAt;
  const durationMs = round?.durationMs;
  if (!Number.isSafeInteger(openedAt) || !Number.isSafeInteger(durationMs)
    || durationMs < ROUND_MIN_DURATION_MS || durationMs > ROUND_MAX_DURATION_MS || durationMs % 1000 !== 0
    || !Number.isSafeInteger(receivedAt) || receivedAt < openedAt || receivedAt >= openedAt + durationMs) {
    return { ok: false };
  }
  const remainingMs = openedAt + durationMs - receivedAt;
  // S18: 100 puntos por responder dentro de la ventana y hasta 900 más según el tiempo que
  // quedaba: con el reloj del servidor, responder al abrir da 1000 y al cerrar, 100.
  return { ok: true, remainingMs, score: 100 + Math.round(900 * remainingMs / durationMs) };
}

/**
 * Índice libre para archivar la ronda que acaba de terminar: el primero de 0..9 sin usar, o
 * `null` si la sala ya jugó sus `MAX_ROUNDS_PER_ROOM` palabras. El servidor repite el tope.
 */
export function nextRoundIndex(archives) {
  const used = new Set(
    Object.keys(archives ?? {}).filter((key) => Number.isInteger(Number(key)) && Number(key) >= 0 && Number(key) < MAX_ROUNDS_PER_ROOM),
  );
  for (let index = 0; index < MAX_ROUNDS_PER_ROOM; index += 1) {
    if (!used.has(String(index))) return index;
  }
  return null;
}

/**
 * Puntaje acumulado por jugador (S13): suma de los comprobantes que el servidor ya validó en
 * cada ronda archivada. Nunca hay un nodo de puntaje escrito por el cliente: lo único que se
 * suma son marcas de recepción del servidor copiadas por el anfitrión con igualdad exacta.
 * Un jugador sin comprobante en una ronda suma cero y no pierde lo ya ganado.
 */
export function cumulativeScores(archives) {
  const totals = new Map();
  const rounds = Object.values(archives ?? {}).filter((archive) => archive && typeof archive === "object");
  for (const archive of rounds) {
    const round = { openedAt: archive.openedAt, durationMs: archive.durationMs };
    for (const [uid, receivedAt] of Object.entries(archive.receipts ?? {})) {
      const scored = scoreReceipt(round, receivedAt);
      if (!scored.ok || typeof uid !== "string" || uid.length === 0) continue;
      const total = totals.get(uid) ?? { uid, score: 0, rounds: 0 };
      total.score += scored.score;
      total.rounds += 1;
      totals.set(uid, total);
    }
  }
  return [...totals.values()];
}
