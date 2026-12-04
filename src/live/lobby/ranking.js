// Ranking final descargable: CSV puro, sin red, sin DOM y sin dependencias.
//
// S12: antes de borrar la partida el anfitrión se lleva el ranking. El archivo es un CSV
// UTF-8 con BOM (Excel muestra los acentos), ordenado por puntaje y con posiciones que
// comparten empate. Los alias son texto de otras personas: una celda que empiece con
// `=`, `+`, `-`, `@`, tabulación o retorno se prefija con `'` para que la planilla no la
// ejecute como fórmula, y las comillas/comas/saltos se citan según RFC 4180.
//
// S13: con rondas seguidas el puntaje de cada jugador es el acumulado de sus comprobantes
// del servidor (`cumulativeScores`), no el de una sola palabra.

import { cumulativeScores } from "../round/model.js";

export const RANKING_CSV_COLUMNS = Object.freeze(["posicion", "alias", "puntaje"]);

const BOM = "\uFEFF";
const LINE_BREAK = "\r\n";
const FORMULA_LEAD = /^[=+\-@\t\r]/u;
const NEEDS_QUOTES = /[",\r\n]/u;

/** Puntaje acotado a entero no negativo: la planilla nunca recibe una celda ambigua. */
function normalizeScore(score) {
	return Number.isFinite(score) ? Math.max(0, Math.trunc(score)) : 0;
}

/**
 * Filas ordenadas por puntaje (mayor primero) y, a igual puntaje, por alias ascendente.
 * Los empates comparten posición y la siguiente posición salta: 1, 2, 2, 4.
 */
export function normalizeRanking(entries) {
	const rows = (Array.isArray(entries) ? entries : []).map((entry) => ({
		uid: typeof entry?.uid === "string" ? entry.uid : "",
		alias: typeof entry?.alias === "string" ? entry.alias : "",
		score: normalizeScore(entry?.score),
		rounds: Number.isInteger(entry?.rounds) && entry.rounds >= 0 ? entry.rounds : 0,
	}));
	rows.sort((left, right) => {
		if (right.score !== left.score) return right.score - left.score;
		if (left.alias < right.alias) return -1;
		return left.alias > right.alias ? 1 : 0;
	});
	const ranked = [];
	for (const [index, row] of rows.entries()) {
		const previous = ranked.at(-1);
		ranked.push({ position: previous && previous.score === row.score ? previous.position : index + 1, ...row });
	}
	return ranked;
}

function csvCell(value) {	const raw = String(value ?? "");
	const safe = FORMULA_LEAD.test(raw) ? `'${raw}` : raw;
	return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
}

/**
 * Podio (S25): las filas del ranking con posición 1 a 3, con sus empates. Una sala con menos
 * de tres jugadores devuelve sólo las filas que tiene y una lista vacía no inventa puestos.
 */
export const PODIUM_SIZE = 3;

export function podiumEntries(ranking) {
	return (Array.isArray(ranking) ? ranking : []).filter((row) =>
		Number.isInteger(row?.position) && row.position >= 1 && row.position <= PODIUM_SIZE);
}

const POINTS_FORMAT = new Intl.NumberFormat("es-CL", { maximumFractionDigits: 0 });

/** Puntaje con el separador de miles de es-CL: 3250 se muestra «3.250» (S25). */
export function formatScore(score) {
	return POINTS_FORMAT.format(normalizeScore(score));
}

/**
 * Línea del jugador (S25): «Quedaste 4º de 28 · 3.250 puntos», con «1º» y «1 punto» en
 * singular. Sin identidad clasificada no hay línea: nunca se inventa un puesto.
 */
export function resultLine({ ranking, uid } = {}) {
	const rows = Array.isArray(ranking) ? ranking : [];
	if (rows.length === 0 || typeof uid !== "string" || uid.length === 0) return null;
	const mine = rows.find((row) => row?.uid === uid);
	if (!mine || !Number.isInteger(mine.position)) return null;
	const points = normalizeScore(mine.score);
	return `Quedaste ${mine.position}º de ${rows.length} · ${formatScore(points)} ${points === 1 ? "punto" : "puntos"}`;
}

/**
 * Ranking acumulado de la partida (S13): cada integrante del roster con la suma de sus
 * comprobantes archivados, sus rondas contestadas y la posición de competencia (1, 2, 2, 4).
 * Quien no respondió aparece con 0 puntos: nunca desaparece de la lista ni del CSV.
 */
export function buildCumulativeRanking({ archives, roster } = {}) {
	const totals = new Map(cumulativeScores(archives).map((entry) => [entry.uid, entry]));
	const rows = (Array.isArray(roster) ? roster : []).map((person) => ({
		uid: typeof person?.uid === "string" ? person.uid : "",
		alias: typeof person?.alias === "string" ? person.alias : "",
		score: totals.get(person?.uid)?.score ?? 0,
		rounds: totals.get(person?.uid)?.rounds ?? 0,
	}));
	return normalizeRanking(rows);
}

/** CSV completo del ranking, con BOM y encabezado fijo. Nunca toca la red. */
export function buildRankingCsv(entries) {
	const lines = [RANKING_CSV_COLUMNS.join(",")];
	for (const row of normalizeRanking(entries)) {
		lines.push([row.position, row.alias, row.score].map(csvCell).join(","));
	}
	return `${BOM}${lines.join(LINE_BREAK)}`;
}

/**
 * Comprobantes de la ronda viva como los ve el anfitrión: `{ uid: receivedAt }`. Sólo copia
 * marcas de recepción del servidor; nunca puntajes, respuestas ni soluciones.
 */
export function receiptsByUid(receipts) {
	const result = {};
	for (const [uid, receipt] of Object.entries(receipts && typeof receipts === "object" ? receipts : {})) {
		if (typeof uid !== "string" || uid.length === 0) continue;
		const receivedAt = typeof receipt?.receivedAt === "number" ? receipt.receivedAt : undefined;
		if (Number.isFinite(receivedAt)) result[uid] = receivedAt;
	}
	return result;
}

/**
 * Comprobante propio de la ronda viva: el jugador no puede leer los de los demás, así que su
 * acumulado sólo suma el suyo. Sin comprobante no hay entrada y no se inventa un cero jugado.
 */
export function ownReceiptEntry({ uid, receipt } = {}) {
	if (typeof uid !== "string" || uid.length === 0) return {};
	const receivedAt = typeof receipt?.receivedAt === "number" ? receipt.receivedAt : undefined;
	return Number.isFinite(receivedAt) ? { [uid]: receivedAt } : {};
}

/**
 * Rondas que cuenta el ranking acumulado: las archivadas más la ronda viva (L26). La ronda viva
 * entra con la forma de las archivadas —palabra, tiempos del servidor y marcas de recepción—
 * así `cumulativeScores` la suma igual y sin un camino de puntaje distinto.
 */
export function mergeLiveRound({ archives, round, receipts } = {}) {
	const source = archives && typeof archives === "object" ? archives : {};
	const merged = { ...source };
	if (!round || typeof round.openedAt !== "number" || typeof round.durationMs !== "number") return merged;
	merged.live = {
		target: typeof round.target === "string" ? round.target : "",
		openedAt: round.openedAt,
		durationMs: round.durationMs,
		receipts: receipts && typeof receipts === "object" ? { ...receipts } : {},
	};
	return merged;
}
