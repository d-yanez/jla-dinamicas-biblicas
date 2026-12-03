// Public round preparation and read-only scoring projection. Security is enforced by
// emulator rules; these functions cannot authorize a score or a membership by themselves.
import { pathCells, directionById, SOPA_SIZE } from "../../core/sopa.js";

export const ROUND_SCHEMA = "jla.live.round.v1";
export const ROUND_DEFAULT_DURATION_MS = 60_000;
export const ROUND_MIN_DURATION_MS = 10_000;
export const ROUND_MAX_DURATION_MS = 600_000;

function validPoint(point) {
  return Number.isInteger(point?.row) && point.row >= 0 && point.row < SOPA_SIZE
    && Number.isInteger(point?.col) && point.col >= 0 && point.col < SOPA_SIZE;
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

/** Never place the seed, word IDs, or coordinates in a participant-readable node. */
export function prepareRound({ board, wordId, durationMs = ROUND_DEFAULT_DURATION_MS } = {}) {
  if (!Number.isInteger(durationMs) || durationMs < ROUND_MIN_DURATION_MS || durationMs > ROUND_MAX_DURATION_MS || durationMs % 1000 !== 0) {
    return { ok: false, error: "La duración debe ser de 10 a 600 segundos enteros." };
  }
  if (board?.size !== SOPA_SIZE || typeof board.grid !== "string" || !/^[A-Z]{400}$/.test(board.grid)) {
    return { ok: false, error: "El tablero aprobado no es válido." };
  }
  const placement = Object.values(board.placements ?? {}).find((item) => item?.wordId === wordId);
  const word = placement?.normalized;
  const direction = directionById(placement?.direction);
  if (!direction || typeof word !== "string" || !/^[A-Z]{2,20}$/.test(word) || !validPoint(placement.start)) {
    return { ok: false, error: "Elegí una palabra válida del tablero aprobado." };
  }
  const cells = pathCells({ size: SOPA_SIZE, start: placement.start, directionId: direction.id, length: word.length });
  if (!cells || cells.map((index) => board.grid[index]).join("") !== word) {
    return { ok: false, error: "La ubicación de la palabra no coincide con el tablero aprobado." };
  }
  const last = cells.at(-1);
  const end = { row: Math.floor(last / SOPA_SIZE), col: last % SOPA_SIZE };
  const keys = [...new Set([selectionKey(placement.start, end), selectionKey(end, placement.start)])];
  return {
    ok: true,
    public: { schema: ROUND_SCHEMA, grid: board.grid, size: SOPA_SIZE, target: word, durationMs },
    private: { answerKeys: keys },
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
  return { ok: true, remainingMs, score: 500 + Math.round(500 * remainingMs / durationMs) };
}
