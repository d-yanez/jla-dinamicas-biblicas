// Data paths for the live lobby, and the constants the server rules enforce.
//
// Everything here is pure: building a path never touches the network, and an invalid
// key throws before any write is attempted. The Realtime Database rules in
// `firebase/live/database.rules.json` repeat these constants; a change here that is not
// mirrored there is rejected by the server, never trusted by the client.

/** Schema markers written by the client and validated by the rules. */
export const LIVE_SCHEMA = Object.freeze({
	room: "jla.live.room.v1",
	board: "jla.live.board.v1",
	code: "jla.live.code.v1",
	seat: "jla.live.seat.v1",
	member: "jla.live.member.v1",
	viewer: "jla.live.viewer.v1",
	presence: "jla.live.presence.v1",
	ban: "jla.live.ban.v1",
	roundArchive: "jla.live.round-archive.v1",
	hostBoard: "jla.live.host-board.v1",
});

/** Fixed admission table: thirty player seats, numbered 0..29. */
export const SEAT_CAPACITY = 30;

/** Public screens per room: three slots, numbered 0..2. */
export const VIEWER_SLOTS = 3;

/** Fixed slot ids of the public screens. The rules repeat them as exact children. */
export const VIEWER_SLOT_IDS = Object.freeze(Array.from({ length: VIEWER_SLOTS }, (_, index) => String(index)));

/** Simultaneous connections per participant: four slots, named c0..c3. */
export const PRESENCE_SLOTS = 4;

/** Fixed connection ids. The rules repeat them as exact children; no free identifier fits. */
export const PRESENCE_CONNECTION_IDS = Object.freeze(Array.from({ length: PRESENCE_SLOTS }, (_, index) => `c${index}`));

/** Logical room/code lifetime. The rules compare `now` against the server `createdAt`. */
export const ROOM_TTL_MS = 24 * 60 * 60 * 1000;

/** Minimum wait between two accepted code attempts for the same UID. */
export const CODE_ATTEMPT_COOLDOWN_MS = 2_000;

/** How long one accepted code attempt stays usable for a lookup. */
export const CODE_ATTEMPT_VALID_MS = 20_000;

/**
 * How many of the host's own indexed rooms one safety-net sweep inspects before creating a
 * room. Spark has no scheduled cleanup, so the sweep is bounded per creation instead.
 */
export const HOST_ROOM_SWEEP_LIMIT = 10;

/** Bounded retries when another player takes the seat we tried. */
export const JOIN_ATTEMPTS = 12;

/**
 * Tope de rondas por sala (S13). Diez palabras, una por ronda: el tablero aprobado tiene diez
 * y cada palabra se usa una sola vez. El servidor repite el tope en la regla de apertura.
 */
export const MAX_ROUNDS_PER_ROOM = 10;

/**
 * Celdas de la pista de los últimos segundos (S17, momento de S29): una o dos. El servidor
 * sólo admite esas dos hojas (`cell0`, `cell1`), así que tres celdas nunca entran.
 */
export const HINT_MAX_CELLS = 2;

/** Tope del contador «N la encontraron» (S27): nunca más que las butacas de la sala. */
export const FOUND_MAX_COUNT = 30;

/** Bounded retries when a generated six-digit code already points at another room. */
export const CODE_COLLISION_RETRIES = 5;

/** Room lifecycle states used in this phase. Rounds and scores do not exist yet. */
export const ROOM_STATUS = Object.freeze({
	lobby: "LOBBY",
	cancelled: "GAME_CANCELLED",
	// S25: el anfitrión finalizó el juego. Es un camino de ida: no hay ronda nueva, no
	// entra nadie y sólo queda borrar la partida entera.
	finished: "FINISHED",
});

/** The twelve avatars the lobby accepts. The ids are stable, the glyph is a theme detail. */
export const AVATAR_IDS = Object.freeze([
	"dove",
	"cross",
	"fire",
	"sheep",
	"lion",
	"bible",
	"crown",
	"fish",
	"olive",
	"anchor",
	"light",
	"heart",
]);

import { LIVE_BOARD_SIZE, LIVE_MAX_WORD_LENGTH } from "../../core/sopa-live-setup.js";

/** Realtime Database server timestamp placeholder. The server replaces it, never the client. */
export const SERVER_TIMESTAMP = Object.freeze({ ".sv": "timestamp" });

const ROOM_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const UID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const CODE_PATTERN = /^[0-9]{6}$/;
const CONNECTION_ID_PATTERN = /^c[0-3]$/;
const VIEWER_SLOT_PATTERN = /^[0-2]$/;
const SEAT_PATTERN = /^(?:[0-9]|[12][0-9])$/;
/** Índices de ronda archivada: 0..9, o sea el tope de `MAX_ROUNDS_PER_ROOM`. */
const ROUND_INDEX_PATTERN = /^[0-9]$/;
/** Palabra anunciada en mayúsculas: el mismo patrón que exige la regla del servidor (2 a 12 letras). */
const ROUND_WORD_PATTERN = new RegExp(`^[A-Z]{2,${LIVE_BOARD_SIZE}}$`, "u");

export function isRoomId(value) {
	return typeof value === "string" && ROOM_ID_PATTERN.test(value);
}

export function isUid(value) {
	return typeof value === "string" && UID_PATTERN.test(value);
}

export function isCode(value) {
	return typeof value === "string" && CODE_PATTERN.test(value);
}

export function isConnectionId(value) {
	return typeof value === "string" && CONNECTION_ID_PATTERN.test(value);
}

export function isSeat(value) {
	return typeof value === "string" ? SEAT_PATTERN.test(value) : Number.isInteger(value) && value >= 0 && value < SEAT_CAPACITY;
}

/** Índice de ronda archivada: entero 0..9 o su texto (el servidor usa hijos 0..9). */
export function isRoundIndex(value) {
	if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value < MAX_ROUNDS_PER_ROOM;
	return typeof value === "string" && ROUND_INDEX_PATTERN.test(value);
}

/** Palabra anunciada válida para el servidor (mayúsculas sin acentos, 2 a 12 letras). */
export function isRoundWord(value) {
	return typeof value === "string" && ROUND_WORD_PATTERN.test(value);
}

/** Cupo de pantalla pública: 0..2, como texto (los hijos de las reglas son exactos). */
export function isViewerSlot(value) {
	if (typeof value === "number") return Number.isInteger(value) && value >= 0 && value < VIEWER_SLOTS;
	return typeof value === "string" && VIEWER_SLOT_PATTERN.test(value);
}

function required(value, pattern, label) {
	if (typeof value === "number" && label === "seat") value = String(value);
	if (typeof value !== "string" || !pattern.test(value)) {
		throw new TypeError(`Identificador inválido para ${label}.`);
	}
	return value;
}

/** Root of one room. Never writable as a whole: the rules grant exact leaves only. */
export function roomPath(roomId) {
	return `rooms/${required(roomId, ROOM_ID_PATTERN, "la sala")}`;
}

export function roomMetaPath(roomId, field) {
	const base = `${roomPath(roomId)}/meta`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la sala")}`;
}

export function boardPath(roomId, field) {
	const base = `${roomPath(roomId)}/board`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo del tablero")}`;
}

export function seatsPath(roomId) {
	return `${roomPath(roomId)}/seats`;
}

export function seatPath(roomId, seat, field) {
	const base = `${seatsPath(roomId)}/${required(seat, SEAT_PATTERN, "la butaca")}`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la butaca")}`;
}

export function membersPath(roomId) {
	return `${roomPath(roomId)}/members`;
}

export function memberPath(roomId, uid, field) {
	const base = `${membersPath(roomId)}/${required(uid, UID_PATTERN, "el jugador")}`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo del jugador")}`;
}

export function viewersPath(roomId) {
	return `${roomPath(roomId)}/viewers`;
}

export function viewerPath(roomId, uid, field) {
	const base = `${viewersPath(roomId)}/${required(uid, UID_PATTERN, "el espectador")}`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo del espectador")}`;
}

export function viewerSlotsPath(roomId) {
	return `${roomPath(roomId)}/viewerSlots`;
}

export function viewerSlotPath(roomId, slot) {
	return `${viewerSlotsPath(roomId)}/${required(String(slot), VIEWER_SLOT_PATTERN, "el cupo de pantalla")}`;
}

export function presencePath(roomId) {
	return `${roomPath(roomId)}/presence`;
}

/** Conexiones propias: es la única lectura que necesita `registerPresence` para elegir cupo. */
export function presenceConnectionsPath(roomId, uid) {
	return `${presencePath(roomId)}/${required(uid, UID_PATTERN, "el jugador")}/connections`;
}

export function connectionPath(roomId, uid, connectionId) {
	return `${presencePath(roomId)}/${required(uid, UID_PATTERN, "el jugador")}/connections/${required(
		connectionId,
		CONNECTION_ID_PATTERN,
		"la conexión",
	)}`;
}

export function bansPath(roomId) {
	return `${roomPath(roomId)}/bans`;
}

export function banPath(roomId, uid, field) {
	const base = `${bansPath(roomId)}/${required(uid, UID_PATTERN, "el jugador expulsado")}`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la expulsión")}`;
}

/** Ronda viva de la sala. Es una sola: la palabra siguiente sólo empieza cuando se archivó. */
export function roundPath(roomId) {
	return `${roomPath(roomId)}/round`;
}

export function roundPublicPath(roomId, field) {
	const base = `${roundPath(roomId)}/public`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la ronda")}`;
}

export function roundPrivatePath(roomId, field) {
	const base = `${roundPath(roomId)}/private`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z0-9]{2,16}$/, "el campo privado de la ronda")}`;
}

/**
 * Solución revelada de la ronda viva (S15): la ubicación de la palabra que ya terminó. La
 * escribe sólo el anfitrión dueño, sólo después del cierre y sólo con el valor privado; desde
 * ese momento la leen el anfitrión, los jugadores y la pantalla pública.
 */
export function roundRevealPath(roomId, field) {
	const base = `${roundPath(roomId)}/reveal`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la solución revelada")}`;
}

/**
 * Pista de los últimos segundos (S17, momento de S29): vive dentro de la ronda viva, así que
 * desaparece cuando la palabra termina y se archiva. La escribe sólo el anfitrión dueño, sólo
 * cuando quedan cinco segundos o menos y sólo con celdas de la solución privada.
 * S30: la aplicación ya no publica pistas; el nodo y sus reglas quedan dormidos.
 */
export function roundHintPath(roomId, field) {
	const base = `${roundPath(roomId)}/hint`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z0-9]{2,16}$/, "el campo de la pista")}`;
}

/**
 * Cuántos la encontraron (S27): un entero que escribe sólo el anfitrión dueño mientras la
 * ronda sigue abierta. Viaja con la ronda pública, así que lo leen el anfitrión, los jugadores
 * y la pantalla pública; nunca dice quién ni con qué respuesta, y los comprobantes siguen
 * siendo privados.
 */
export function roundFoundPath(roomId) {
	return `${roundPublicPath(roomId)}/found`;
}

/** Celdas privadas de la palabra (`cell0`..`cell11`, una por letra): el servidor las usa para validar la pista. */
export function roundPrivateCellPath(roomId, index) {
	if (!Number.isInteger(index) || index < 0 || index >= LIVE_MAX_WORD_LENGTH) {
		throw new TypeError(`La celda privada de la palabra debe estar entre 0 y ${LIVE_MAX_WORD_LENGTH - 1}.`);
	}
	return roundPrivatePath(roomId, `cell${index}`);
}

export function roundAttemptsPath(roomId) {
	return `${roundPath(roomId)}/attempts`;
}

export function roundReceiptsPath(roomId) {
	return `${roundPath(roomId)}/receipts`;
}

/**
 * Rondas ya jugadas: `rooms/<id>/rounds/<0..9>`. Cada índice guarda la palabra anunciada, los
 * tiempos del servidor y la marca de recepción de cada jugador, y sólo se escribe una vez.
 */
export function roundsPath(roomId) {
	return `${roomPath(roomId)}/rounds`;
}

export function roundArchivePath(roomId, index, field) {
	const base = `${roundsPath(roomId)}/${required(String(index), ROUND_INDEX_PATTERN, "la ronda archivada")}`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la ronda archivada")}`;
}

export function roundArchiveReceiptsPath(roomId, index) {
	return `${roundArchivePath(roomId, index)}/receipts`;
}

export function roundArchiveReceiptPath(roomId, index, uid) {
	return `${roundArchiveReceiptsPath(roomId, index)}/${required(uid, UID_PATTERN, "el jugador")}`;
}

/** Revelación copiada al archivo: sobrevive entre rondas junto con la palabra jugada. */
export function roundArchiveRevealPath(roomId, index, field) {
	const base = `${roundArchivePath(roomId, index)}/reveal`;
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/, "el campo de la solución archivada")}`;
}

/** Palabras ya anunciadas en la sala: `<PALABRA> = true`, escritas una sola vez por el anfitrión. */
export function usedWordsPath(roomId) {
	return `${roomPath(roomId)}/usedWords`;
}

export function usedWordPath(roomId, word) {
	return `${usedWordsPath(roomId)}/${required(word, ROUND_WORD_PATTERN, "la palabra anunciada")}`;
}

export function roomCodePath(code) {
	return `roomCodes/${required(code, CODE_PATTERN, "el código")}`;
}

export function codeAttemptPath(uid) {
	return `codeAttempts/${required(uid, UID_PATTERN, "el jugador")}`;
}

/** Código exacto que respalda el intento vigente: lectura, metadatos e ingreso quedan atados a él. */
export function codeClaimPath(uid) {
	return `codeClaims/${required(uid, UID_PATTERN, "el jugador")}`;
}

export function allowlistPath(uid) {
	return `allowlist/${required(uid, UID_PATTERN, "el administrador")}`;
}

/**
 * Índice propio del anfitrión: `hostRooms/<uid>/<roomId> = true`. Sólo lo escribe la sala nueva
 * que lo crea junto con ella y sólo lo borra su anfitrión. Es lo que permite el barrido de
 * salas vencidas sin listar la base ni leer datos ajenos.
 */
export function hostRoomsPath(hostUid) {
	return `hostRooms/${required(hostUid, UID_PATTERN, "el anfitrión")}`;
}

export function hostRoomPath(hostUid, roomId) {
	return `${hostRoomsPath(hostUid)}/${required(roomId, ROOM_ID_PATTERN, "la sala")}`;
}

/**
 * Último tablero aprobado del anfitrión (S23-S24): `hostBoards/<uid>`. Un solo registro por
 * cuenta, unos pocos KB, que se sobrescribe en cada aprobación y sobrevive al fin de partida
 * (S12: es el único dato de juego persistente además de `allowlist`). Sólo lo lee y escribe
 * el anfitrión Google de la lista blanca dueño de ese UID; lo decide el servidor.
 */
export function hostBoardsPath(hostUid) {
	return `hostBoards/${required(hostUid, UID_PATTERN, "el anfitrión")}`;
}

export function hostBoardPath(hostUid, field) {
	const base = hostBoardsPath(hostUid);
	return field === undefined ? base : `${base}/${required(field, /^[A-Za-z]{2,16}$/u, "el campo del tablero guardado")}`;
}

/** Field lists are shared by the payload builders and the tests. */
export const ROOM_FIELDS = Object.freeze(["schema", "roomId", "code", "title", "hostUid", "createdAt", "ttlMs", "status", "locked", "capacity"]);
export const BOARD_FIELDS = Object.freeze(["schema", "size", "wordCount", "difficulty", "seed", "grid", "placements"]);
export const CODE_FIELDS = Object.freeze(["schema", "code", "roomId", "hostUid", "createdAt", "ttlMs"]);
export const SEAT_FIELDS = Object.freeze(["uid", "alias", "avatar", "joinedAt", "schema"]);
export const MEMBER_FIELDS = Object.freeze(["uid", "alias", "avatar", "seat", "joinedAt", "schema", "role"]);
export const VIEWER_FIELDS = Object.freeze(["uid", "slot", "since", "schema", "role"]);
export const PRESENCE_FIELDS = Object.freeze(["id", "at", "schema"]);
export const BAN_FIELDS = Object.freeze(["uid", "at", "by", "schema"]);
/** Hojas de la revelación: la ubicación de la palabra y la marca del servidor. */
export const REVEAL_FIELDS = Object.freeze(["answer", "at"]);

/**
 * Registro del tablero guardado: el mismo artefacto validado de la sala (`schema`…`placements`),
 * las palabras para el resumen y la marca de tiempo del servidor. El servidor repite la lista.
 */
export const HOST_BOARD_FIELDS = Object.freeze([
	"schema",
	"size",
	"wordCount",
	"difficulty",
	"seed",
	"grid",
	"placements",
	"words",
	"updatedAt",
]);
