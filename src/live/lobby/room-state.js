// Lectura derivada del lobby: estado, vencimiento, lista y conectados.
//
// Todo se calcula en el cliente a partir de datos ya acotados (30 butacas, 30
// membresías, presencia por conexión). El conteo de conectados se deriva de UIDs únicos
// de *miembros* con al menos una conexión: nunca del número de conexiones, y nunca de la
// presencia de alguien que ya no es miembro.

import { ROOM_STATUS, ROOM_TTL_MS, SEAT_CAPACITY, isSeat } from "./paths.js";

/** Vencimiento lógico: `createdAt` del servidor + TTL constante, sin reloj del cliente. */
export function roomExpiresAt(meta) {
	if (!meta || typeof meta.createdAt !== "number") return undefined;
	const ttl = typeof meta.ttlMs === "number" ? meta.ttlMs : ROOM_TTL_MS;
	return meta.createdAt + ttl;
}

export function isRoomExpired(meta, nowMs) {
	const expiresAt = roomExpiresAt(meta);
	return typeof expiresAt === "number" && Number.isFinite(nowMs) ? nowMs >= expiresAt : true;
}

/**
 * Por qué no se puede entrar como jugador nuevo. `reconnect` es distinto: un miembro
 * existente puede volver con la sala bloqueada, pero no con la sala cerrada, finalizada o
 * vencida.
 */
export function joinBlockReason(meta, nowMs) {
	if (!meta || typeof meta !== "object") return "missing";
	// S25: el juego terminó. Tiene su propio motivo para que el mensaje no diga «cerrada».
	if (meta.status === ROOM_STATUS.finished) return "finished";
	if (meta.status !== ROOM_STATUS.lobby) return "cancelled";
	if (isRoomExpired(meta, nowMs)) return "expired";
	if (meta.locked === true) return "locked";
	return null;
}

/** La reconexión sólo exige una sala viva; el bloqueo no expulsa a quien ya está dentro. */
export function reconnectBlockReason(meta, nowMs) {
	if (!meta || typeof meta !== "object") return "missing";
	if (meta.status === ROOM_STATUS.finished) return "finished";
	if (meta.status !== ROOM_STATUS.lobby) return "cancelled";
	if (isRoomExpired(meta, nowMs)) return "expired";
	return null;
}

/** Membresías como lista ordenada por butaca; descarta registros incompletos. */
export function deriveRoster(members) {
	const list = members && typeof members === "object" ? Object.values(members) : [];
	return list
		.filter((member) => member && typeof member.uid === "string" && isSeat(member.seat))
		.map((member) => ({
			uid: member.uid,
			alias: typeof member.alias === "string" ? member.alias : "",
			avatar: typeof member.avatar === "string" ? member.avatar : "",
			seat: Number(member.seat),
			joinedAt: typeof member.joinedAt === "number" ? member.joinedAt : 0,
		}))
		.sort((left, right) => left.seat - right.seat);
}

/**
 * UIDs de miembros con al menos una conexión registrada. La presencia de un UID que ya
 * no es miembro (expulsado) queda fuera aunque sus conexiones tarden en caer.
 */
export function connectedMemberUids(members, presence) {
	const memberUids = new Set(
		members && typeof members === "object" ? Object.values(members).map((member) => member?.uid).filter((uid) => typeof uid === "string") : [],
	);
	const connected = [];
	for (const [uid, node] of Object.entries(presence ?? {})) {
		if (!memberUids.has(uid)) continue;
		const connections = node?.connections;
		if (connections && typeof connections === "object" && Object.keys(connections).length > 0) connected.push(uid);
	}
	return connected.sort();
}

export function countConnectedPlayers(members, presence) {
	return connectedMemberUids(members, presence).length;
}

export function availableSeats(members) {
	const taken = new Set(deriveRoster(members).map((member) => member.seat));
	const free = [];
	for (let seat = 0; seat < SEAT_CAPACITY; seat += 1) if (!taken.has(seat)) free.push(seat);
	return free;
}

/** ¿Está llena la sala según la lista de miembros? Informativo: la butaca real la decide el servidor. */
export function isRoomFull(members) {
	return deriveRoster(members).length >= SEAT_CAPACITY;
}

/**
 * Butacas a intentar, acotadas: un reparto aleatorio del total, empezando por una butaca
 * al azar y siguiendo en orden circular. El servidor sigue siendo la autoridad; si dos
 * jugadores eligen la misma butaca, uno reintenta con la siguiente.
 */
export function seatCandidates(startSeat, limit = SEAT_CAPACITY, randomInt = (max) => Math.floor(Math.random() * max)) {
	const start = Number.isInteger(startSeat) ? ((startSeat % SEAT_CAPACITY) + SEAT_CAPACITY) % SEAT_CAPACITY : randomInt(SEAT_CAPACITY);
	const total = Math.min(Math.max(limit, 1), SEAT_CAPACITY);
	const seats = [];
	for (let offset = 0; offset < total; offset += 1) seats.push((start + offset) % SEAT_CAPACITY);
	return seats;
}

/** URL de ingreso del jugador (la ruta es de la T2; acá sólo se arma el enlace). */
export function buildJoinUrl({ origin, basePath = "/", code }) {
	const base = typeof origin === "string" && origin.length > 0 ? origin : "";
	const path = typeof basePath === "string" ? (basePath.startsWith("/") ? basePath : `/${basePath}`) : "/";
	const prefix = path.endsWith("/") ? path.slice(0, -1) : path;
	return `${base}${prefix}/#/juego/sopa/sala/${code}`;
}

/** Enlace de la pantalla pública: misma sala, otro rol (sin sesión de administrador). */
export function buildProjectorUrl({ origin, basePath = "/", code }) {
	const base = typeof origin === "string" && origin.length > 0 ? origin : "";
	const path = typeof basePath === "string" ? (basePath.startsWith("/") ? basePath : `/${basePath}`) : "/";
	const prefix = path.endsWith("/") ? path.slice(0, -1) : path;
	return `${base}${prefix}/#/juego/sopa/pantalla/${code}`;
}

/** Resumen que el administrador muestra sin filtrar el tablero. */
export function summarizeLobby({ meta, members, presence, nowMs }) {
	const roster = deriveRoster(members);
	const connected = connectedMemberUids(members, presence);
	return {
		roomId: typeof meta?.roomId === "string" ? meta.roomId : "",
		code: typeof meta?.code === "string" ? meta.code : "",
		title: typeof meta?.title === "string" ? meta.title : "",
		status: typeof meta?.status === "string" ? meta.status : "",
		locked: meta?.locked === true,
		capacity: typeof meta?.capacity === "number" ? meta.capacity : SEAT_CAPACITY,
		expiresAt: roomExpiresAt(meta) ?? null,
		expired: isRoomExpired(meta, nowMs),
		seatsTaken: roster.length,
		connectedCount: connected.length,
		connectedUids: connected,
		roster,
	};
}
