// Privacidad por rol: el tablero privado no sale del anfitrión, el espectador es de sólo
// lectura, y un anfitrión no puede tocar la sala privada de otro.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import { buildViewerUpdate } from "../../src/live/lobby/updates.js";
import {
	closeAllSessions,
	closeSessions,
	createRoomFor,
	joinPayload,
	openHost,
	openPlayers,
	openSession,
	ownerGet,
	rawJoinUpdate,
	resetDatabase,
	seedAllowlist,
	snapshotHash,
	waitFor,
	claimRoom,
	joinAs,
} from "./helpers.mjs";

// Cierre garantizado: aunque una prueba falle, no quedan apps del SDK ni listeners
// abiertos que puedan mantener vivo el proceso de pruebas.
after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

async function roomWithPlayer(t) {
	const host = await openHost();
	t.after(() => host.close());
	const { roomId, code } = await createRoomFor(host);
	const [player] = await openPlayers(1);
	t.after(() => player.close());
	await joinAs(player, { roomId, uid: player.uid, seat: 0, alias: "Ana" });
	return { host, player, roomId, code };
}

async function openViewer(t, roomId) {
	const viewer = await openSession();
	t.after(() => viewer.close());
	await claimRoom(viewer.uid, roomId);
	await viewer.update(buildViewerUpdate({ roomId, uid: viewer.uid }));
	return viewer;
}

test("el tablero privado lo lee sólo el anfitrión, nunca el jugador ni el espectador", async (t) => {
	const { host, player, roomId } = await roomWithPlayer(t);
	const viewer = await openViewer(t, roomId);

	const board = await host.get(`rooms/${roomId}/board`);
	assert.equal(board.size, 20);
	await assert.rejects(() => player.get(`rooms/${roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => viewer.get(`rooms/${roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.get(`rooms/${roomId}/board/placements`), (error) => error.code === "PERMISSION_DENIED");
});

test("el espectador lee lo público y no escribe nada de la sala", async (t) => {
	const { player, roomId } = await roomWithPlayer(t);
	const viewer = await openViewer(t, roomId);

	// Presencia real del jugador: sin una conexión publicada, `presence` sería `null` por
	// ausencia de datos y no por permisos. Se publica la conexión propia antes de leer.
	await player.update({
		[`rooms/${roomId}/presence/${player.uid}/connections/viewer-read-1/id`]: "viewer-read-1",
		[`rooms/${roomId}/presence/${player.uid}/connections/viewer-read-1/at`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/presence/${player.uid}/connections/viewer-read-1/schema`]: "jla.live.presence.v1",
	});
	const presence = await viewer.get(`rooms/${roomId}/presence`);
	assert.deepEqual(Object.keys(presence), [player.uid]);
	assert.deepEqual(Object.keys(presence[player.uid].connections), ["viewer-read-1"]);

	for (const path of ["meta", "seats", "members", "presence", "viewers"]) {
		assert.notEqual(await viewer.get(`rooms/${roomId}/${path}`), null, `el espectador debería leer ${path}`);
	}

	for (const [label, action] of [
		["butaca propia", () => joinAs(viewer, { roomId, uid: viewer.uid, seat: 2 })],
		["estado", () => viewer.update({ [`rooms/${roomId}/meta/status`]: "GAME_CANCELLED" })],
		["candado", () => viewer.update({ [`rooms/${roomId}/meta/locked`]: true })],
		["expulsión", () => viewer.update({ [`rooms/${roomId}/bans/otro/uid`]: "otro" })],
		["tablero", () => viewer.update({ [`rooms/${roomId}/board/grid`]: "A".repeat(400) })],
		["espectador ajeno", () => viewer.update(buildViewerUpdate({ roomId, uid: "otro-uid" }))],
	]) {
		await assert.rejects(action, (error) => error.code === "PERMISSION_DENIED", label);
	}
});

test("un jugador que se registra como espectador no gana ningún privilegio", async (t) => {
	const { player, roomId } = await roomWithPlayer(t);
	await claimRoom(player.uid, roomId);
	await player.update(buildViewerUpdate({ roomId, uid: player.uid }));

	await assert.rejects(() => player.get(`rooms/${roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.update({ [`rooms/${roomId}/meta/locked`]: true }), (error) => error.code === "PERMISSION_DENIED");
	assert.equal((await ownerGet(`rooms/${roomId}/members/${player.uid}`)).role, "player");
});

test("un espectador registrado no reserva butaca y la sala queda intacta", async (t) => {
	const { roomId } = await roomWithPlayer(t);
	const viewer = await openViewer(t, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	await assert.rejects(
		() => joinAs(viewer, { roomId, uid: viewer.uid, seat: 4 }),
		(error) => error.code === "PERMISSION_DENIED",
		"un espectador no reserva butaca",
	);
	// Tampoco por hojas sueltas, por la butaca o por contenedores: la admisión completa
	// excluye a quien ya está registrado como espectador en la sala.
	await assert.rejects(
		() => viewer.update({ [`rooms/${roomId}/seats/4/uid`]: viewer.uid }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(
		() => viewer.update({ [`rooms/${roomId}/members/${viewer.uid}/seat`]: "4" }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(
		() => viewer.update({ [`rooms/${roomId}/seats`]: { 4: { uid: viewer.uid } } }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(
		() => viewer.update({ [`rooms/${roomId}/members/${viewer.uid}`]: { seat: "4" } }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	// Nada cambió: ni butacas, ni membresías, ni contadores de la sala.
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("registrar el espectador y la butaca en la misma escritura tampoco habilita la admisión", async (t) => {
	const { roomId } = await roomWithPlayer(t);
	const [intruder] = await openPlayers(1);
	t.after(() => closeSessions([intruder]));
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	await claimRoom(intruder.uid, roomId);
	// Una sola actualización atómica: registro de espectador + butaca + membresía. La
	// regla mira la vista fusionada de la escritura, no sólo el estado anterior.
	await assert.rejects(
		() => intruder.update({ ...buildViewerUpdate({ roomId, uid: intruder.uid }), ...rawJoinUpdate({ roomId, uid: intruder.uid, seatKey: "5" }) }),
		(error) => error.code === "PERMISSION_DENIED",
		"espectador y butaca en la misma escritura",
	);
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("el segundo anfitrión no lee ni escribe la sala privada del primero", async (t) => {
	const { roomId } = await roomWithPlayer(t);
	const secondHost = await openSession({ kind: "google", subject: "host-dos" });
	t.after(() => secondHost.close());
	await seedAllowlist(secondHost.uid);

	await assert.rejects(() => secondHost.get(`rooms/${roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => secondHost.get(`rooms/${roomId}/meta`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => secondHost.get(`rooms/${roomId}/bans`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => secondHost.update({ [`rooms/${roomId}/meta/locked`]: true }), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => secondHost.update({ [`rooms/${roomId}/meta/status`]: "GAME_CANCELLED" }), (error) => error.code === "PERMISSION_DENIED");
});

test("cada uno lee su propia expulsión y el anfitrión lee todas", async (t) => {
	const { host, roomId } = await roomWithPlayer(t);
	const [expelled, other] = await openPlayers(2);
	t.after(() => {
		expelled.close();
		other.close();
	});
	await joinAs(expelled, { roomId, uid: expelled.uid, seat: 1, alias: "Beto" });
	await host.update({
		[`rooms/${roomId}/bans/${expelled.uid}/uid`]: expelled.uid,
		[`rooms/${roomId}/bans/${expelled.uid}/at`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/bans/${expelled.uid}/by`]: host.uid,
		[`rooms/${roomId}/bans/${expelled.uid}/schema`]: "jla.live.ban.v1",
	});

	assert.equal((await expelled.get(`rooms/${roomId}/bans/${expelled.uid}`)).uid, expelled.uid);
	await assert.rejects(() => other.get(`rooms/${roomId}/bans/${expelled.uid}`), (error) => error.code === "PERMISSION_DENIED");
	assert.notEqual(await host.get(`rooms/${roomId}/bans`), null);
});

test("no hay lecturas ni listeners sobre la raíz, sobre la sala ni sobre los índices", async (t) => {
	const { player, roomId } = await roomWithPlayer(t);
	const paths = ["", "rooms", `rooms/${roomId}`, "roomCodes", "codeAttempts", "allowlist"];

	// Lectura directa: la negativa es del servidor, también para la raíz real.
	for (const path of paths) {
		await assert.rejects(() => player.get(path), (error) => error.code === "PERMISSION_DENIED", `lectura ${path || "raíz"}`);
	}

	// Listener real: el rechazo llega por el callback de error y no se emite ningún dato.
	for (const path of ["", "rooms", `rooms/${roomId}`]) {
		const events = [];
		const errors = [];
		const stop = player.watch(path, {
			onValue: (value) => events.push(value),
			onError: (error) => errors.push(error),
		});
		try {
			await waitFor(() => errors.length > 0, { timeout: 5_000, label: `el rechazo del listener en ${path || "raíz"}` });
			assert.equal(errors[0].code, "PERMISSION_DENIED", `listener ${path || "raíz"}`);
			assert.deepEqual(events, [], `un listener denegado no debe emitir datos en ${path || "raíz"}`);
		} finally {
			stop();
		}
	}
});

test("la presencia es por conexión y sólo del propio UID", async (t) => {
	const { player, roomId } = await roomWithPlayer(t);
	const [intruder] = await openPlayers(1);
	t.after(() => intruder.close());

	await player.update({
		[`rooms/${roomId}/presence/${player.uid}/connections/conn-aaaa/id`]: "conn-aaaa",
		[`rooms/${roomId}/presence/${player.uid}/connections/conn-aaaa/at`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/presence/${player.uid}/connections/conn-aaaa/schema`]: "jla.live.presence.v1",
	});
	await assert.rejects(
		() =>
			intruder.update({
				[`rooms/${roomId}/presence/${player.uid}/connections/conn-bbbb/id`]: "conn-bbbb",
				[`rooms/${roomId}/presence/${player.uid}/connections/conn-bbbb/at`]: SERVER_TIMESTAMP,
			}),
		(error) => error.code === "PERMISSION_DENIED",
	);
	// Un UID que no es miembro ni espectador tampoco escribe su propia presencia.
	await assert.rejects(
		() =>
			intruder.update({
				[`rooms/${roomId}/presence/${intruder.uid}/connections/conn-cccc/id`]: "conn-cccc",
				[`rooms/${roomId}/presence/${intruder.uid}/connections/conn-cccc/at`]: SERVER_TIMESTAMP,
				[`rooms/${roomId}/presence/${intruder.uid}/connections/conn-cccc/schema`]: "jla.live.presence.v1",
			}),
		(error) => error.code === "PERMISSION_DENIED",
	);
	const presence = await ownerGet(`rooms/${roomId}/presence`);
	assert.deepEqual(Object.keys(presence), [player.uid]);
});
