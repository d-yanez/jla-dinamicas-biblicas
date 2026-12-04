// Payloads de escritura: mapas de "ruta exacta → valor" para un único `update()`.
//
// Cada mapa es atómico (una sola escritura de Realtime Database) y toca únicamente hojas
// exactas. Ningún payload escribe un nodo contenedor: el servidor no concede `.write` en
// `rooms/<id>`, `seats` ni `members`, así que un campo inventado no tiene dónde entrar.

import { validateAlias, validateAvatar, validateTitle } from "./alias.js";
import { validateCode } from "./alias.js";
import { normalizeWord } from "../../core/letters.js";
import { LIVE_BOARD_SIZE, LIVE_MAX_WORD_LENGTH } from "../../core/sopa-live-setup.js";
import { answerCells } from "../round/model.js";
import { prepareBoardArtifact } from "./board.js";
import { isConnectionId, isRoundIndex, isRoomId, isSeat, isUid, isViewerSlot } from "./paths.js";
import {
	BAN_FIELDS,
	BOARD_FIELDS,
	CODE_FIELDS,
	FOUND_MAX_COUNT,
	HINT_MAX_CELLS,
	HOST_BOARD_FIELDS,
	LIVE_SCHEMA,
	MEMBER_FIELDS,
	PRESENCE_FIELDS,
	ROOM_FIELDS,
	ROOM_STATUS,
	ROOM_TTL_MS,
	SEAT_CAPACITY,
	SEAT_FIELDS,
	SERVER_TIMESTAMP,
	VIEWER_FIELDS,
	VIEWER_SLOTS,
	banPath,
	boardPath,
	codeAttemptPath,
	codeClaimPath,
	connectionPath,
	hostRoomPath,
	hostBoardsPath,
	memberPath,
	roomCodePath,
	roomMetaPath,
	roomPath,
	roundArchivePath,
	roundArchiveReceiptPath,
	roundArchiveRevealPath,
	roundHintPath,
	roundPath,
	roundPrivateCellPath,
	roundFoundPath,
	roundPrivatePath,
	roundPublicPath,
	roundRevealPath,
	seatPath,
	usedWordPath,
	viewerPath,
	viewerSlotPath,
} from "./paths.js";

function requireRoomId(roomId) {
	if (!isRoomId(roomId)) throw new TypeError("El identificador de la sala no es válido.");
	return roomId;
}

function requireUid(uid) {
	if (!isUid(uid)) throw new TypeError("El identificador de la sesión no es válido.");
	return uid;
}

function requireSeat(seat) {
	if (!isSeat(seat)) throw new TypeError(`La butaca debe estar entre 0 y ${SEAT_CAPACITY - 1}.`);
	return String(seat);
}

/**
 * Crear sala: `rooms/<id>/meta/*` + `rooms/<id>/board/*` + `roomCodes/<code>/*` en una
 * sola escritura. Si el código ya existe (o cualquier hoja falla), el servidor rechaza
 * todo y no queda una sala a medio crear.
 */
export function buildRoomCreateUpdate({ roomId, code, title, hostUid, board }) {
	requireRoomId(roomId);
	requireUid(hostUid);
	const validCode = validateCode(code);
	if (!validCode.ok) throw new TypeError(validCode.error);
	const validTitle = validateTitle(title);
	if (!validTitle.ok) throw new TypeError(validTitle.error);
	if (typeof board !== "object" || board === null) throw new TypeError("Falta el tablero aprobado.");

	const update = {};
	const meta = {
		schema: LIVE_SCHEMA.room,
		roomId,
		code,
		title: validTitle.title,
		hostUid,
		createdAt: SERVER_TIMESTAMP,
		ttlMs: ROOM_TTL_MS,
		status: ROOM_STATUS.lobby,
		locked: false,
		capacity: SEAT_CAPACITY,
	};
	for (const field of ROOM_FIELDS) update[roomMetaPath(roomId, field)] = meta[field];
	for (const field of BOARD_FIELDS) {
		if (board[field] === undefined) throw new TypeError(`El tablero no tiene el campo ${field}.`);
		update[boardPath(roomId, field)] = board[field];
	}
	const codeRecord = {
		schema: LIVE_SCHEMA.code,
		code,
		roomId,
		hostUid,
		createdAt: SERVER_TIMESTAMP,
		ttlMs: ROOM_TTL_MS,
	};
	for (const field of CODE_FIELDS) update[`${roomCodePath(code)}/${field}`] = codeRecord[field];
	// Índice propio del anfitrión en la misma escritura: la regla sólo lo acepta junto a una
	// sala nueva, así que no existe un índice suelto ni escrito en nombre de otra sesión.
	update[hostRoomPath(hostUid, roomId)] = true;
	return update;
}

/**
 * Último tablero aprobado del anfitrión (S23-S24): el mismo artefacto validado que viaja a
 * `rooms/<id>/board` —se reutiliza `prepareBoardArtifact`, nunca un tablero sin aprobar—, más
 * las diez palabras normalizadas y la dificultad para el resumen, y una marca de tiempo del
 * servidor. Se escribe entero en `hostBoards/<uid>`: cada aprobación reemplaza el anterior.
 */
export function buildHostBoardUpdate({ uid, setup } = {}) {
	requireUid(uid);
	const prepared = prepareBoardArtifact(setup);
	if (!prepared.ok) throw new TypeError(prepared.error);
	const words = (Array.isArray(setup?.words) ? setup.words : []).map((word) => {
		const normalized = normalizeWord(typeof word?.text === "string" ? word.text : "");
		if (!normalized || normalized.length > LIVE_MAX_WORD_LENGTH) {
			throw new TypeError("El tablero aprobado tiene una palabra inválida.");
		}
		return { id: String(word?.id ?? ""), text: normalized };
	});
	if (words.length === 0) throw new TypeError("El tablero aprobado no tiene palabras.");
	const values = {
		schema: LIVE_SCHEMA.hostBoard,
		size: prepared.board.size,
		wordCount: prepared.board.wordCount,
		difficulty: prepared.board.difficulty,
		seed: prepared.board.seed,
		grid: prepared.board.grid,
		placements: prepared.board.placements,
		words,
		updatedAt: SERVER_TIMESTAMP,
	};
	const record = {};
	for (const field of HOST_BOARD_FIELDS) record[field] = values[field];
	// El registro es una sola unidad: se escribe el nodo de la cuenta entero (nunca hojas
	// sueltas), así una aprobación no puede dejar un tablero a medio reemplazar.
	return { [hostBoardsPath(uid)]: record };
}

/** Índice del anfitrión suelto: alta (sólo con sala nueva) o baja del anfitrión dueño. */
export function buildHostRoomIndexUpdate({ hostUid, roomId, present }) {
	requireUid(hostUid);
	requireRoomId(roomId);
	if (typeof present !== "boolean") throw new TypeError("El índice del anfitrión se marca o se borra.");
	return { [hostRoomPath(hostUid, roomId)]: present ? true : null };
}

/**
 * Fin de partida: sala, código e índice en una sola escritura. El servidor sólo acepta el
 * borrado entero de la sala por su anfitrión, así que no queda un tablero a medio borrar.
 * `includeRoom: false` cubre el caso idempotente de una sala que ya no existe.
 */
export function buildRoomDeleteUpdate({ hostUid, roomId, code, includeRoom = true }) {
	requireRoomId(roomId);
	requireUid(hostUid);
	const update = { [hostRoomPath(hostUid, roomId)]: null };
	if (code !== undefined) {
		const valid = validateCode(code);
		if (!valid.ok) throw new TypeError(valid.error);
		update[roomCodePath(valid.code)] = null;
	}
	if (includeRoom) update[roomPath(roomId)] = null;
	return update;
}

/** Intento de código vencido: se borra con su código reclamado o no se borra ninguno. */
export function buildStaleCodeAttemptDeleteUpdate({ uid }) {
	requireUid(uid);
	return { [codeAttemptPath(uid)]: null, [codeClaimPath(uid)]: null };
}

/**
 * Liberar un cupo de pantalla pública: cupo y registro recíprocos en la misma escritura, sólo
 * por el anfitrión. Sin la otra mitad el servidor rechaza ambas.
 */
export function buildReleaseViewerUpdate({ roomId, uid, slot }) {
	requireRoomId(roomId);
	requireUid(uid);
	if (!isViewerSlot(slot)) throw new TypeError(`El cupo de pantalla pública debe estar entre 0 y ${VIEWER_SLOTS - 1}.`);
	return { [viewerPath(roomId, uid)]: null, [viewerSlotPath(roomId, slot)]: null };
}

/**
 * Ingreso de un jugador: butaca y membresía en la misma escritura, con el UID real de la
 * sesión. El alias y el avatar son exactamente los mismos en las dos hojas; la regla del
 * servidor compara ambas direcciones.
 */
export function buildJoinUpdate({ roomId, uid, seat, alias, avatar }) {
	requireRoomId(roomId);
	requireUid(uid);
	const seatId = requireSeat(seat);
	const aliasResult = validateAlias(alias);
	if (!aliasResult.ok) throw new TypeError(aliasResult.error);
	const avatarResult = validateAvatar(avatar);
	if (!avatarResult.ok) throw new TypeError(avatarResult.error);

	const seatRecord = {
		uid,
		alias: aliasResult.alias,
		avatar: avatarResult.avatar,
		joinedAt: SERVER_TIMESTAMP,
		schema: LIVE_SCHEMA.seat,
	};
	const memberRecord = {
		uid,
		alias: aliasResult.alias,
		avatar: avatarResult.avatar,
		seat: seatId,
		joinedAt: SERVER_TIMESTAMP,
		schema: LIVE_SCHEMA.member,
		role: "player",
	};
	const update = {};
	for (const field of SEAT_FIELDS) update[seatPath(roomId, seatId, field)] = seatRecord[field];
	for (const field of MEMBER_FIELDS) update[memberPath(roomId, uid, field)] = memberRecord[field];
	return update;
}

/**
 * Espectador de sólo lectura: no ocupa butaca y no se mezcla con la membresía de juego.
 * El cupo (`viewerSlots/<slot>/uid`) y el registro (`viewers/<uid>`, con el mismo `slot`)
 * van en la misma escritura: el servidor no acepta ninguna mitad sola, y así el número de
 * pantallas públicas queda acotado por la tabla fija de cupos.
 */
export function buildViewerUpdate({ roomId, uid, slot }) {
	requireRoomId(roomId);
	requireUid(uid);
	if (!isViewerSlot(slot)) throw new TypeError(`El cupo de pantalla pública debe estar entre 0 y ${VIEWER_SLOTS - 1}.`);
	const slotId = String(slot);
	const record = { uid, slot: slotId, since: SERVER_TIMESTAMP, schema: LIVE_SCHEMA.viewer, role: "viewer" };
	const update = { [`${viewerSlotPath(roomId, slotId)}/uid`]: uid };
	for (const field of VIEWER_FIELDS) update[viewerPath(roomId, uid, field)] = record[field];
	return update;
}

/** Una conexión concreta del jugador; el `onDisconnect` se registra antes de estar online. */
export function buildPresenceUpdate({ roomId, uid, connectionId }) {
	requireRoomId(roomId);
	requireUid(uid);
	if (!isConnectionId(connectionId)) throw new TypeError("El identificador de conexión no es válido.");
	const record = { id: connectionId, at: SERVER_TIMESTAMP, schema: LIVE_SCHEMA.presence };
	const update = {};
	for (const field of PRESENCE_FIELDS) update[`${connectionPath(roomId, uid, connectionId)}/${field}`] = record[field];
	return update;
}

/**
 * Expulsión: la expulsión, la butaca liberada y la membresía borrada van en la misma
 * escritura. Las reglas exigen esa reciprocidad: sin la expulsión la butaca no se libera,
 * y sin liberar la butaca la membresía no se borra.
 */
export function buildKickUpdate({ roomId, uid, seat, hostUid }) {
	requireRoomId(roomId);
	requireUid(uid);
	requireUid(hostUid);
	const seatId = requireSeat(seat);
	const ban = { uid, at: SERVER_TIMESTAMP, by: hostUid, schema: LIVE_SCHEMA.ban };
	const update = {};
	for (const field of BAN_FIELDS) update[banPath(roomId, uid, field)] = ban[field];
	update[seatPath(roomId, seatId)] = null;
	update[memberPath(roomId, uid)] = null;
	return update;
}

/** Cerrar la sala: cancelada y bloqueada, en una sola escritura. */
export function buildCloseUpdate({ roomId }) {
	requireRoomId(roomId);
	return {
		[roomMetaPath(roomId, "status")]: ROOM_STATUS.cancelled,
		[roomMetaPath(roomId, "locked")]: true,
	};
}

/**
 * Fin del juego (S25): la sala pasa a `FINISHED` y queda bloqueada en una sola escritura. El
 * servidor sólo lo acepta del anfitrión dueño, con la sala en `LOBBY` y sin ronda viva (la
 * última ronda se cierra y se archiva antes), y desde ahí ya no se abre otra ronda ni entra
 * nadie: sólo queda borrar la partida entera.
 */
export function buildFinishUpdate({ roomId }) {
	requireRoomId(roomId);
	return {
		[roomMetaPath(roomId, "status")]: ROOM_STATUS.finished,
		[roomMetaPath(roomId, "locked")]: true,
	};
}

export function buildLockUpdate({ roomId, locked }) {
	requireRoomId(roomId);
	if (typeof locked !== "boolean") throw new TypeError("El bloqueo es verdadero o falso.");
	return { [roomMetaPath(roomId, "locked")]: locked };
}

/**
 * Apertura de una ronda: la ronda viva y la palabra marcada como usada en la **misma**
 * escritura. El servidor exige la marca para aceptar la palabra y rechaza una repetida, así
 * que una ronda nunca anuncia dos veces la misma palabra de la sala.
 */
export function buildRoundOpenUpdate({ roomId, round }) {
	requireRoomId(roomId);
	if (!round?.public || !round?.private) throw new TypeError("Falta la ronda preparada para abrir.");
	const update = {};
	for (const [field, value] of Object.entries(round.public)) update[roundPublicPath(roomId, field)] = value;
	update[roundPublicPath(roomId, "openedAt")] = SERVER_TIMESTAMP;
	update[roundPrivatePath(roomId, "answer0")] = round.private.answerKeys[0];
	update[roundPrivatePath(roomId, "answer1")] = round.private.answerKeys.at(-1);
	// Celdas privadas de la palabra (S17): el servidor valida contra esta lista cada celda de la
	// pista de los últimos segundos. Son tan privadas como la solución: no las leen los jugadores.
	for (const [index, cell] of (round.private.cells ?? []).entries()) {
		if (!Number.isInteger(cell) || cell < 0 || cell >= LIVE_BOARD_SIZE * LIVE_BOARD_SIZE || index >= LIVE_MAX_WORD_LENGTH) {
			throw new TypeError("La ronda preparada tiene celdas privadas inválidas.");
		}
		update[roundPrivateCellPath(roomId, index)] = cell;
	}
	update[usedWordPath(roomId, round.public.target)] = true;
	return update;
}

/**
 * Pista de los últimos segundos (S17, momento de S29): una o dos celdas de la palabra con la
 * marca del servidor en la misma escritura. El servidor exige que falten cinco segundos o menos,
 * como máximo esas dos hojas, una sola escritura y que cada celda sea una celda de la solución
 * privada.
 * S30: la aplicación ya no publica pistas; este armador y sus reglas quedan dormidos.
 */
export function buildHintUpdate({ roomId, cells }) {
	requireRoomId(roomId);
	if (!Array.isArray(cells) || cells.length === 0 || cells.length > HINT_MAX_CELLS) {
		throw new TypeError(`La pista debe tener entre 1 y ${HINT_MAX_CELLS} celdas.`);
	}
	const update = { [roundHintPath(roomId, "at")]: SERVER_TIMESTAMP };
	for (const [index, cell] of cells.entries()) {
		if (!Number.isInteger(cell) || cell < 0 || cell >= LIVE_BOARD_SIZE * LIVE_BOARD_SIZE) throw new TypeError("La pista tiene una celda inválida.");
		update[roundHintPath(roomId, `cell${index}`)] = cell;
	}
	return update;
}

/** Cierre adelantado de la ronda viva: la marca la pone el servidor y corta los envíos. */
export function buildRoundCloseUpdate({ roomId }) {
	requireRoomId(roomId);
	return { [roundPublicPath(roomId, "closedAt")]: SERVER_TIMESTAMP };
}

/**
 * Cuántos la encontraron (S27): un solo entero en la ronda pública, sin nombres ni respuestas.
 * El servidor exige que sea el anfitrión dueño y autorizado, que la ronda siga abierta, que sea
 * un entero de 0 a 30 y que nunca baje.
 */
export function buildFoundUpdate({ roomId, count }) {
	requireRoomId(roomId);
	if (!Number.isInteger(count) || count < 0 || count > FOUND_MAX_COUNT) {
		throw new TypeError(`El contador de encontrados debe ser un entero entre 0 y ${FOUND_MAX_COUNT}.`);
	}
	return { [roundFoundPath(roomId)]: count };
}

/**
 * Solución revelada (S15): la ubicación de la palabra que acaba de terminar y la marca del
 * servidor. El servidor exige que la ronda ya terminó y que el valor sea exactamente la
 * solución privada de esa ronda, así que este payload no puede publicar otra cosa.
 */
export function buildRevealUpdate({ roomId, answerKey }) {
	requireRoomId(roomId);
	if (!Array.isArray(answerCells(answerKey))) throw new TypeError("Falta la ubicación de la palabra para revelar.");
	return {
		[roundRevealPath(roomId, "answer")]: answerKey,
		[roundRevealPath(roomId, "at")]: SERVER_TIMESTAMP,
	};
}

/**
 * Archivo de la ronda que terminó: copia exacta de lo que el servidor ya validó
 * (palabra, tiempos y marcas de recepción) y borrado de la ronda viva en una sola escritura.
 * El servidor compara cada copia con su original y exige que la ronda desaparezca, así que
 * no se puede inventar un comprobante ni archivar dos veces la misma ronda.
 */
export function buildRoundArchiveUpdate({ roomId, index, round, receipts, reveal }) {
	requireRoomId(roomId);
	if (!isRoundIndex(index)) throw new TypeError("El índice de la ronda archivada debe estar entre 0 y 9.");
	if (!round || typeof round.target !== "string" || !Number.isSafeInteger(round.openedAt) || !Number.isSafeInteger(round.durationMs)) {
		throw new TypeError("Falta la ronda terminada (palabra y tiempos del servidor) para archivar.");
	}
	const base = roundArchivePath(roomId, index);
	const update = {
		[`${base}/schema`]: "jla.live.round-archive.v1",
		[`${base}/target`]: round.target,
		[`${base}/openedAt`]: round.openedAt,
		[`${base}/durationMs`]: round.durationMs,
		[roundPath(roomId)]: null,
	};
	// La revelación viaja en la misma escritura que el archivo: la ronda viva desaparece
	// entera y la palabra revelada sigue visible entre rondas (S15).
	if (reveal) {
		if (!Array.isArray(answerCells(reveal.answer))) throw new TypeError("La revelación archivada no tiene la ubicación de la palabra.");
		if (!Number.isSafeInteger(reveal.at)) throw new TypeError("La revelación archivada no tiene la marca del servidor.");
		update[roundArchiveRevealPath(roomId, index, "answer")] = reveal.answer;
		update[roundArchiveRevealPath(roomId, index, "at")] = reveal.at;
	}
	for (const [uid, receipt] of Object.entries(receipts ?? {})) {
		if (!isUid(uid)) throw new TypeError("El comprobante archivado tiene un jugador inválido.");
		const receivedAt = receipt?.receivedAt;
		if (!Number.isSafeInteger(receivedAt)) throw new TypeError("El comprobante archivado no tiene una marca de recepción del servidor.");
		update[roundArchiveReceiptPath(roomId, index, uid)] = receivedAt;
	}
	return update;
}

/**
 * Intento de código aceptado. El valor es el timestamp del servidor: la regla exige que
 * sea exactamente `now` y aplica el enfriamiento contra el valor anterior. Con `code`, el
 * mismo update fija el código probado: el servidor sólo deja leer ese código, los
 * metadatos de su sala y registrar un ingreso nuevo en ella.
 */
export function buildCodeAttemptUpdate({ uid, code }) {
	requireUid(uid);
	const update = { [codeAttemptPath(uid)]: SERVER_TIMESTAMP };
	if (code !== undefined) {
		const valid = validateCode(code);
		if (!valid.ok) throw new TypeError(valid.error);
		update[codeClaimPath(uid)] = valid.code;
	}
	return update;
}
