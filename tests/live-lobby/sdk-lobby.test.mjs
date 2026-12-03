// Flujo completo con el cliente real del lobby: crear, entrar, presencia con
// `onDisconnect`, reconectar, expulsar y cerrar. Es el contrato que consume la T2.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { createLiveClient, resumeMembership } from "../../src/live/lobby/client.js";
import { LIVE_ERROR } from "../../src/live/lobby/errors.js";
import { SEAT_CAPACITY } from "../../src/live/lobby/paths.js";
import {
	approvedSetup,
	closeAllSessions,
	closeSessions,
	joinPayload,
	liveOptions,
	loadFirebase,
	openHost,
	openPlayers,
	ownerGet,
	ownerSet,
	resetDatabase,
	snapshotHash,
	waitFor,
} from "./helpers.mjs";

// Cierre garantizado: aunque una prueba falle, no quedan apps del SDK ni listeners
// abiertos que puedan mantener vivo el proceso de pruebas.
after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

async function hostClient(t, subject = "jla-demo-host") {
	const client = await createLiveClient({ ...liveOptions({ role: "admin" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInHost({ subject });
	await (await import("./helpers.mjs")).seedAllowlist(client.uid());
	return client;
}

async function playerClient(t) {
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	return client;
}

test("crear, entrar, ver la lista y la presencia, y salir al cerrar la conexión", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala de la juventud", setup: approvedSetup() });
	assert.match(code, /^[0-9]{6}$/u);

	const player = await playerClient(t);
	const joined = await player.joinRoom({ code, alias: "José Pérez", avatar: "lion" });
	assert.equal(joined.roomId, roomId);
	assert.equal(joined.uid, player.uid());
	assert.equal(typeof joined.seat, "number");
	assert.ok(joined.seat >= 0 && joined.seat < 30);
	assert.equal(joined.member.alias, "José Pérez");
	assert.equal(joined.member.uid, player.uid());

	const snapshots = [];
	const unsubscribe = host.subscribeLobby(roomId, (state) => snapshots.push(state));
	t.after(() => unsubscribe());
	await waitFor(() => snapshots.at(-1)?.seatsTaken === 1, { label: "la lista con un jugador" });
	assert.equal(snapshots.at(-1).connectedCount, 0);

	const presence = await player.registerPresence(roomId);
	await waitFor(() => snapshots.at(-1)?.connectedCount === 1, { label: "un conectado" });
	assert.deepEqual(snapshots.at(-1).connectedUids, [player.uid()]);

	// Al cerrar la conexión del jugador, el `onDisconnect` registrado antes de estar
	// online limpia la presencia y el conteo vuelve a cero.
	await player.dispose();
	await waitFor(() => snapshots.at(-1)?.connectedCount === 0, { label: "cero conectados" });
	assert.equal(typeof presence.connectionId, "string");

	const meta = await ownerGet(`rooms/${roomId}/meta`);
	assert.equal(meta.status, "LOBBY");
});

test("el alias y el avatar se validan antes de escribir: nada cambia en la sala", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const player = await playerClient(t);

	const badAlias = await player.joinRoom({ code, alias: "<script>", avatar: "dove" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(badAlias?.code, LIVE_ERROR.invalidAlias);
	assert.equal(await ownerGet(`rooms/${roomId}/members`), null);
	assert.equal(await ownerGet(`rooms/${roomId}/seats`), null);

	const badAvatar = await player.joinRoom({ code, alias: "Ana", avatar: "dragon" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(badAvatar?.code, LIVE_ERROR.invalidAvatar);
	assert.equal(await ownerGet(`rooms/${roomId}/members`), null);

	const badCode = await player.joinRoom({ code: "12345", alias: "Ana", avatar: "dove" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(badCode?.code, LIVE_ERROR.invalidCode);
	assert.equal(await ownerGet(`codeAttempts/${player.uid()}`), null, "un código mal formado no consume intento");
});

test("el miembro existente reconecta con la sala bloqueada y conserva alias y butaca", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const player = await playerClient(t);
	const joined = await player.joinRoom({ code, alias: "Ana", avatar: "cross" });
	const presence = await player.registerPresence(roomId);
	await presence.clear();

	await host.setLocked(roomId, true);
	const late = await playerClient(t);
	const locked = await late.joinRoom({ code, alias: "Beto", avatar: "dove" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(locked?.code, LIVE_ERROR.roomLocked, "con la sala bloqueada nadie nuevo entra");

	// El miembro vuelve a marcar presencia con la sala bloqueada.
	const again = await player.registerPresence(roomId);
	assert.equal(again.connectionId.length > 0, true);
	const member = await player.readOwnMember(roomId);
	assert.equal(member.alias, "Ana");
	assert.equal(Number(member.seat), joined.seat);
	const lateLookup = await late.lookupCode(code, { recordAttempt: false });
	assert.equal(lateLookup.locked, true);

	await host.setLocked(roomId, false);
});

test("expulsar libera la butaca y una identidad nueva entra; el expulsado no vuelve", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });

	// Las 30 butacas se llenan de forma determinista (butaca = índice del jugador): así la
	// única butaca libre después de la expulsión es la de la víctima, sin depender de azar.
	const players = await openPlayers(SEAT_CAPACITY);
	t.after(() => closeSessions(players));
	await Promise.all(players.map((player, index) => player.update(joinPayload({ roomId, uid: player.uid, seat: index }))));

	// `ownerGet` devuelve el JSON crudo del emulador: un mapa de butacas denso 0..29 llega
	// como arreglo, así que `Object.keys`/`length` siguen contando 30 e incluyen el hueco
	// nulo que deja una butaca liberada. Se cuentan las entradas realmente ocupadas (con
	// UID) y se verifica la reciprocidad butaca↔membresía en todo el estado de la sala.
	const occupiedSeats = (seats) => Object.entries(seats ?? {}).filter(([, seat]) => seat && typeof seat.uid === "string");
	const assertSeatMemberState = async () => {
		const seats = await ownerGet(`rooms/${roomId}/seats`);
		const members = (await ownerGet(`rooms/${roomId}/members`)) ?? {};
		const occupied = occupiedSeats(seats);
		assert.equal(occupied.length, Object.keys(members).length, "butacas ocupadas y membresías deben coincidir");
		for (const [seatKey, seat] of occupied) {
			const member = members[seat.uid];
			assert.notEqual(member, undefined, `falta la membresía de la butaca ${seatKey}`);
			assert.equal(String(member.seat), String(seatKey), `la membresía de ${seat.uid} debe apuntar a su butaca`);
			assert.equal(member.uid, seat.uid);
		}
		for (const [uid, member] of Object.entries(members)) {
			assert.equal(seats?.[member.seat]?.uid, uid, `la membresía ${uid} debe tener su butaca ocupada`);
		}
		return { seats, members, occupied };
	};

	const full = await assertSeatMemberState();
	assert.equal(full.occupied.length, SEAT_CAPACITY);

	const victim = players[7];
	const victimSeat = Number((await ownerGet(`rooms/${roomId}/members/${victim.uid}`)).seat);
	const kicked = await host.kick(roomId, victim.uid);
	assert.equal(kicked.seat, victimSeat);
	const ban = await ownerGet(`rooms/${roomId}/bans/${victim.uid}`);
	assert.equal(ban.uid, victim.uid);
	assert.equal(await ownerGet(`rooms/${roomId}/members/${victim.uid}`), null);

	const afterKick = await assertSeatMemberState();
	assert.equal(afterKick.occupied.length, SEAT_CAPACITY - 1, "queda una butaca libre");
	assert.equal(afterKick.members[victim.uid], undefined, "la membresía expulsada ya no existe");
	// La butaca liberada queda nula (arreglo con hueco) o ausente (objeto): nunca ocupada.
	const freedSeat = afterKick.seats?.[victimSeat];
	assert.equal(freedSeat === undefined || freedSeat === null, true, "la butaca liberada no debe estar ocupada");

	// Con la butaca todavía libre, el expulsado no vuelve: la única razón posible es la
	// expulsión (ni butaca ocupada ni sala llena). La sala no cambia con su intento.
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await assert.rejects(
		() => victim.update(joinPayload({ roomId, uid: victim.uid, seat: victimSeat })),
		(error) => error.code === "PERMISSION_DENIED",
		"el UID expulsado no vuelve a entrar",
	);
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);

	// La identidad nueva sólo puede ocupar la butaca liberada y la sala vuelve a estar llena.
	const replacement = await playerClient(t);
	const rejoin = await replacement.joinRoom({ code, alias: "Nuevo", avatar: "heart" });
	assert.equal(rejoin.seat, victimSeat, "la única butaca libre es la que se liberó");
	const restored = await assertSeatMemberState();
	assert.equal(restored.occupied.length, SEAT_CAPACITY, "la sala vuelve a estar llena");
	assert.equal(restored.seats[victimSeat].uid, replacement.uid());
	assert.equal(restored.members[replacement.uid()].seat, String(victimSeat));
});

test("cerrar la sala cancela el ingreso y el código deja de servir para jugar", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	await host.close(roomId);

	const meta = await host.lookupCode(code).then((found) => found.meta);
	assert.equal(meta.status, "GAME_CANCELLED");
	assert.equal(meta.locked, true);

	const late = await playerClient(t);
	const blocked = await late.joinRoom({ code, alias: "Tarde", avatar: "olive" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(blocked?.code, LIVE_ERROR.roomClosed);

	const viewer = await playerClient(t);
	const viewerBlocked = await viewer.joinViewer({ code }).then(
		() => null,
		(error) => error,
	);
	assert.equal(viewerBlocked?.code, LIVE_ERROR.roomClosed);
});

test("el espectador entra sin butaca y no puede administrar la sala", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const spectator = await playerClient(t);
	const viewer = await spectator.joinViewer({ code });
	assert.equal(viewer.role, "viewer");
	assert.equal(await ownerGet(`rooms/${roomId}/seats`), null);

	const forbidden = await spectator.setLocked(roomId, true).then(
		() => null,
		(error) => error,
	);
	assert.equal(forbidden?.code, LIVE_ERROR.permissionDenied);
	assert.equal((await ownerGet(`rooms/${roomId}/meta`)).locked, false);
});

test("el segundo anfitrión no puede leer el tablero privado del primero", async (t) => {
	const first = await hostClient(t, "host-uno");
	const { roomId } = await first.createRoom({ title: "Sala", setup: approvedSetup() });
	const second = await openHost({ subject: "host-dos" });
	t.after(() => second.close());
	await assert.rejects(() => second.get(`rooms/${roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
});

test("suscribirse y disponer deja de emitir y cierra la sesión", async (t) => {
	const host = await hostClient(t);
	const { roomId } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	let emissions = 0;
	const unsubscribe = host.subscribeLobby(roomId, () => {
		emissions += 1;
	});
	await waitFor(() => emissions > 0, { label: "la primera emisión" });
	unsubscribe();
	const afterUnsubscribe = emissions;
	await (await import("./helpers.mjs")).ownerSet(`rooms/${roomId}/meta/locked`, true);
	await new Promise((resolve) => setTimeout(resolve, 300));
	assert.equal(emissions, afterUnsubscribe);

	const disposable = await createLiveClient({ ...liveOptions({ role: "viewer" }), firebase: loadFirebase() });
	await disposable.signInViewer();
	assert.equal(disposable.isSignedIn(), true);
	assert.equal(typeof disposable.uid(), "string");
	await disposable.dispose();
	await disposable.dispose();
	// Tras disponer, el cliente está inactivo aunque el SDK conserve la sesión persistida.
	assert.equal(disposable.isSignedIn(), false);
	assert.equal(disposable.uid(), null);
});

// --- RED (fase 1): bloqueos confirmados por el verificador independiente ---------
// Estas pruebas describen el contrato exigido y hoy FALLAN a propósito: la corrección
// de producción llega en la segunda mitad del lote. No se relaja ninguna aserción.

test("un miembro existente vuelve a entrar con la sala bloqueada conservando butaca y alias", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const player = await playerClient(t);
	const joined = await player.joinRoom({ code, alias: "Ana", avatar: "cross" });

	await host.setLocked(roomId, true);
	// Se envejece el intento propio (fixture del emulador) para medir el reingreso y no
	// la puerta de 2 s: no se duerme, no se toca la regla del servidor.
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	const recovered = await player.joinRoom({ code, alias: "Otro", avatar: "dove" });

	assert.equal(recovered.roomId, roomId);
	assert.equal(recovered.seat, joined.seat, "conserva su butaca");
	assert.equal(recovered.member.alias, "Ana", "no cambia el alias al reingresar");
	assert.equal(recovered.member.avatar, "cross");
	const membersAfter = await ownerGet(`rooms/${roomId}/members`);
	assert.equal(Object.keys(membersAfter).length, 1, "no se crea una membresía nueva");
	assert.equal((await ownerGet(`rooms/${roomId}/seats`))[String(joined.seat)].uid, player.uid());

	// La presencia posterior al reingreso se ve por el contrato público, y el servidor la
	// retira cuando la conexión se cierra (onDisconnect registrado antes de estar online).
	const snapshots = [];
	const stop = host.subscribeLobby(roomId, (state) => snapshots.push(state));
	t.after(() => stop());
	await waitFor(() => snapshots.length > 0, { label: "el estado inicial del lobby" });
	assert.equal(snapshots.at(-1).connectedCount, 0);
	const presence = await player.registerPresence(roomId);
	await waitFor(() => snapshots.at(-1)?.connectedCount === 1, { label: "el miembro reingresado como conectado" });
	assert.deepEqual(snapshots.at(-1).connectedUids, [player.uid()]);
	await presence.clear();
	await waitFor(() => snapshots.at(-1)?.connectedCount === 0, { label: "la presencia retirada" });
});

test("un miembro existente no reingresa a una sala cerrada, vencida o si fue expulsado", async (t) => {
	const host = await hostClient(t);
	const player = await playerClient(t);

	// Cerrada.
	const closed = await host.createRoom({ title: "Cerrada", setup: approvedSetup() });
	await player.joinRoom({ code: closed.code, alias: "Ana", avatar: "cross" });
	await host.close(closed.roomId);
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	const closedAttempt = await player.joinRoom({ code: closed.code, alias: "Ana", avatar: "cross" }).then(() => null, (error) => error);
	assert.equal(closedAttempt?.code, LIVE_ERROR.roomClosed, "una sala cerrada no acepta al miembro existente");

	// Vencida: la sala se vence por el reloj del servidor, no por el cliente.
	const expired = await host.createRoom({ title: "Vencida", setup: approvedSetup() });
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	await player.joinRoom({ code: expired.code, alias: "Ana", avatar: "cross" });
	await ownerSet(`rooms/${expired.roomId}/meta/createdAt`, Date.now() - 24 * 60 * 60 * 1000 - 1_000);
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	const beforeExpiredAttempt = snapshotHash(await ownerGet(`rooms/${expired.roomId}`));
	const expiredAttempt = await player.joinRoom({ code: expired.code, alias: "Ana", avatar: "cross" }).then(() => null, (error) => error);
	assert.equal(expiredAttempt instanceof Error, true, "una sala vencida no acepta al miembro existente");
	assert.equal(expiredAttempt.name, "LiveError");
	assert.equal(
		snapshotHash(await ownerGet(`rooms/${expired.roomId}`)),
		beforeExpiredAttempt,
		"el intento en una sala vencida no cambia butacas ni membresías",
	);
	assert.equal((await ownerGet(`rooms/${expired.roomId}/members/${player.uid()}`)).alias, "Ana", "la membresía previa se conserva");

	// Expulsado: la butaca quedó libre, así que la única razón para rechazarlo es la expulsión.
	const banned = await host.createRoom({ title: "Expulsión", setup: approvedSetup() });
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	await player.joinRoom({ code: banned.code, alias: "Ana", avatar: "cross" });
	await host.kick(banned.roomId, player.uid());
	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	const bannedAttempt = await player.joinRoom({ code: banned.code, alias: "Ana", avatar: "cross" }).then(() => null, (error) => error);
	assert.equal(bannedAttempt?.code, LIVE_ERROR.banned, "el UID expulsado no reingresa");

	// Un desconocido sigue sin poder entrar a una sala bloqueada.
	const guarded = await host.createRoom({ title: "Bloqueada", setup: approvedSetup() });
	await host.setLocked(guarded.roomId, true);
	const outsider = await playerClient(t);
	const outsiderAttempt = await outsider.joinRoom({ code: guarded.code, alias: "Nuevo", avatar: "dove" }).then(() => null, (error) => error);
	assert.equal(outsiderAttempt?.code, LIVE_ERROR.roomLocked, "la sala bloqueada sigue cerrada para jugadores nuevos");
});

test("el nombre de la app de Firebase es estable por proyecto y rol (identidad al recargar)", async (t) => {
	const firebase = loadFirebase();
	const names = [];
	const sdk = { ...firebase, app: { ...firebase.app, initializeApp(options, name) {
		names.push(name);
		return firebase.app.initializeApp(options, name);
	} } };
	const options = { ...liveOptions({ role: "player", instanceKey: undefined }), firebase: sdk };
	const first = await createLiveClient(options);
	t.after(() => first.dispose());
	await first.signInPlayer();
	const uid = first.uid();
	const second = await createLiveClient(options);
	t.after(() => second.dispose());
	await second.signInPlayer();
	assert.ok(second.uid() === uid, "dos propietarios del mismo contexto conservan la identidad");
	assert.equal(names.length, 1, "el SDK se inicializa una vez por contexto activo");
	assert.match(names[0], /demo-jla-live-lobby/u);
	assert.match(names[0], /-player-/u);
	await first.dispose();
	assert.equal(first.isSignedIn(), false);
	assert.ok(second.uid() === uid, "cerrar un propietario no destruye la sesión de otro");
	await second.recordCodeAttempt();
	await assert.rejects(first.recordCodeAttempt(), (error) => error.code === LIVE_ERROR.notSignedIn);
	const viewer = await createLiveClient({ ...liveOptions({ role: "viewer", instanceKey: undefined }), firebase: sdk });
	t.after(() => viewer.dispose());
	await viewer.signInViewer();
	assert.ok(viewer.uid() !== uid, "el espectador tiene otra identidad");
});

test("resumeMembership valida el ciclo de vida y recupera presencia sin consumir otro código", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Recuperación", setup: approvedSetup() });
	const player = await playerClient(t);
	const joined = await player.joinRoom({ code, alias: "Ana", avatar: "cross" });
	await host.setLocked(roomId, true);
	const beforeMembers = snapshotHash(await ownerGet(`rooms/${roomId}/members`));
	const beforeSeats = snapshotHash(await ownerGet(`rooms/${roomId}/seats`));
	const snapshots = [];
	const stop = host.subscribeLobby(roomId, (state) => snapshots.push(state));
	t.after(stop);
	const member = await resumeMembership(player, roomId);
	assert.equal(member.seat, String(joined.seat));
	assert.equal(member.alias, "Ana");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}/members`)), beforeMembers);
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}/seats`)), beforeSeats);
	await waitFor(() => snapshots.at(-1)?.connectedCount === 1, { label: "presencia recuperada" });
	await player.dispose();
	await waitFor(() => snapshots.at(-1)?.connectedCount === 0, { label: "desconexión de la presencia recuperada" });

	for (const kind of ["closed", "expired", "banned"]) {
		const room = await host.createRoom({ title: "Recuperación rechazada", setup: approvedSetup() });
		const denied = await playerClient(t);
		await denied.joinRoom({ code: room.code, alias: "Ana", avatar: "cross" });
		if (kind === "closed") await host.close(room.roomId);
		if (kind === "expired") await ownerSet(`rooms/${room.roomId}/meta/createdAt`, Date.now() - 86_401_000);
		if (kind === "banned") await host.kick(room.roomId, denied.uid());
		const before = snapshotHash(await ownerGet(`rooms/${room.roomId}`));
		await assert.rejects(resumeMembership(denied, room.roomId), (error) => error.name === "LiveError");
		assert.equal(snapshotHash(await ownerGet(`rooms/${room.roomId}`)), before, `${kind}: no cambia la sala`);
	}
});
