// Ranking final descargable: CSV puro, sin red, sin DOM y sin dependencias.
//
// S12: antes de borrar la partida el anfitrión se lleva el ranking. El archivo es un CSV
// UTF-8 con BOM (Excel muestra los acentos), ordenado por puntaje y con posiciones que
// comparten empate. Los alias son texto de otras personas: una celda que empiece con
// `=`, `+`, `-`, `@`, tabulación o retorno se prefija con `'` para que la planilla no la
// ejecute como fórmula, y las comillas/comas/saltos se citan según RFC 4180.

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
		alias: typeof entry?.alias === "string" ? entry.alias : "",
		score: normalizeScore(entry?.score),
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

function csvCell(value) {
	const raw = String(value ?? "");
	const safe = FORMULA_LEAD.test(raw) ? `'${raw}` : raw;
	return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
}

/** CSV completo del ranking, con BOM y encabezado fijo. Nunca toca la red. */
export function buildRankingCsv(entries) {
	const lines = [RANKING_CSV_COLUMNS.join(",")];
	for (const row of normalizeRanking(entries)) {
		lines.push([row.position, row.alias, row.score].map(csvCell).join(","));
	}
	return `${BOM}${lines.join(LINE_BREAK)}`;
}
