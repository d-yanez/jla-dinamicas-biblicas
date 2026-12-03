// Fin de partida sin datos huérfanos (T2b, S3/S8/S12).
//
// Spark no tiene limpieza programada del servidor (Cloud Functions exige Blaze), así que la
// limpieza la maneja el cliente del anfitrión y un barrido de seguridad. Cuatro comportamientos:
// (1) terminar y borrar sala, código e índice en una sola escritura;
// (2) barrido de salas vencidas propias antes de crear una sala nueva;
// (3) borrado del intento de código vencido junto con su código reclamado;
// (4) liberación de los cupos de pantalla pública por el anfitrión.
//
// Cada negativa exige `PERMISSION_DENIED` y el mismo hash de los datos guardados. Las fixtures
// siembran con el bypass del dueño del emulador; el veredicto que se mide es siempre el del
// servidor. Los payloads se escriben con rutas literales para fijar la forma exacta del
// contrato con independencia de los constructores del cliente.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { createLiveClient, resumeMembership } from "../../src/live/lobby/client.js";
import { CODE_ATTEMPT_VALID_MS, ROOM_TTL_MS } from "../../src/live/lobby/paths.js";
import {
	approvedSetup,
	attemptCode,
	closeAllSessions,
	closeSessions,
	createRoomFor,
	joinAs,
	joinAsViewer,
	liveOptions,
	loadFirebase,
	openHost,
	openPlayers,
	openSession,
	ownerGet,
	ownerSet,
	resetDatabase,
	seedAllowlist,
	snapshotHash,
} from "./helpers.mjs";

after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

function denied(operation, label) {
	return assert.rejects(operation, (error) => error.code === "PERMISSION_DENIED", label);
}

/** Fin de partida: sala, código e índice en una sola escritura del anfitrión. */
function roomDeletePayload({ hostUid, roomId, code }) {
	return {
		[`rooms/${roomId}`]: null,
		[`roomCodes/${code}`]: null,
		[`hostRooms/${hostUid}/${roomId}`]: null,
	};
}

/** Intento vencido: las dos hojas se borran juntas o no se borra ninguna. */
function staleAttemptDeletePayload(uid) {
	return { [`codeAttempts/${uid}`]: null, [`codeClaims/${uid}`]: null };
}

/** Liberar un cupo público: cupo y registro recíprocos en la misma escritura. */
function releaseViewerPayload({ roomId, uid, slot }) {
	return {
		[`rooms/${roomId}/viewers/${uid}`]: null,
		[`rooms/${roomId}/viewerSlots/${slot}`]: null,
	};
}

async function freshRoom(t) {
	const host = await openHost();
	t.after(() => host.close());
	const room = await createRoomFor(host);
	return { host, ...room };
}

async function hostClient(t, subject = "jla-demo-host") {
	const client = await createLiveClient({ ...liveOptions({ role: "admin" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInHost({ subject });
	await seedAllowlist(client.uid());
	return client;
}

async function playerClient(t) {
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	return client;
}

// --- (1) Terminar y borrar ---------------------------------------------------------

test("crear la sala registra el índice del anfitrión en la misma escritura", async (t) => {
	const { host, roomId } = await freshRoom(t);
	assert.equal(await ownerGet(`hostRooms/${host.uid}/${roomId}`), true, "la sala nueva queda indexada para su anfitrión");
});

test("el índice del anfitrión no se escribe sin una sala nueva ni en nombre de otra sesión", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const other = await openHost({ subject: "jla-demo-host-b" });
	const player = await openSession();
	t.after(async () => {
		await other.close();
		await player.close();
	});
	// Otra sesión autorizada no indexa la sala ajena.
	await denied(() => other.set(`hostRooms/${other.uid}/${roomId}`, true), "índice ajeno");
	// El propio anfitrión tampoco: la sala ya existe, así que no se creó junto con su índice.
	await denied(() => host.set(`hostRooms/${host.uid}/${roomId}`, true), "índice de una sala existente");
	// Ni un índice suelto sin sala.
	await denied(() => host.set(`hostRooms/${host.uid}/sala-fantasma-0001`, true), "índice sin sala");
	// Un jugador anónimo no escribe el índice de nadie.
	await denied(() => player.set(`hostRooms/${player.uid}/${roomId}`, true), "índice de un jugador");
	assert.equal(await ownerGet(`hostRooms/${other.uid}/${roomId}`), null);
	assert.equal(await ownerGet(`hostRooms/${player.uid}/${roomId}`), null);
});

test("el anfitrión termina la partida y borra sala, código e índice en una sola escritura", async (t) => {
	const { host, roomId, code } = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	await joinAs(player, { roomId, uid: player.uid, seat: 0, alias: "Ana", avatar: "dove" });

	await host.update(roomDeletePayload({ hostUid: host.uid, roomId, code }));

	assert.equal(await ownerGet(`rooms/${roomId}`), null, "la sala, el tablero y los puntajes ya no existen");
	assert.equal(await ownerGet(`roomCodes/${code}`), null, "el código no queda apuntando a una sala borrada");
	assert.equal(await ownerGet(`hostRooms/${host.uid}/${roomId}`), null, "el índice no queda huérfano");
});

test("ni jugador ni espectador ni otro anfitrión borran sala, código o índice", async (t) => {
	const { host, roomId, code } = await freshRoom(t);
	const other = await openHost({ subject: "jla-demo-host-b" });
	const [player] = await openPlayers(1);
	const viewer = await openSession();
	t.after(async () => {
		await other.close();
		await closeSessions([player]);
		await viewer.close();
	});
	await joinAs(player, { roomId, uid: player.uid, seat: 0, alias: "Ana", avatar: "dove" });
	await joinAsViewer(viewer, { roomId, slot: 0 });
	const beforeRoom = snapshotHash(await ownerGet(`rooms/${roomId}`));
	const beforeCode = snapshotHash(await ownerGet(`roomCodes/${code}`));
	const beforeIndex = snapshotHash(await ownerGet(`hostRooms/${host.uid}`));

	for (const [label, session] of [["jugador", player], ["espectador", viewer], ["otro anfitrión", other]]) {
		await denied(() => session.remove(`rooms/${roomId}`), `${label}: borrar la sala`);
		await denied(() => session.remove(`roomCodes/${code}`), `${label}: borrar el código`);
		await denied(
			() => session.update(roomDeletePayload({ hostUid: session.uid, roomId, code })),
			`${label}: borrar todo junto`,
		);
	}
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), beforeRoom);
	assert.equal(snapshotHash(await ownerGet(`roomCodes/${code}`)), beforeCode);
	assert.equal(snapshotHash(await ownerGet(`hostRooms/${host.uid}`)), beforeIndex);
});

test("el cliente del anfitrión borra la partida y un segundo intento no falla", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Final", setup: approvedSetup() });

	const first = await host.deleteRoom({ roomId: room.roomId, code: room.code });
	assert.equal(first.deleted, true);
	assert.equal(await ownerGet(`rooms/${room.roomId}`), null);
	assert.equal(await ownerGet(`roomCodes/${room.code}`), null);
	assert.equal(await ownerGet(`hostRooms/${host.uid()}/${room.roomId}`), null);

	const again = await host.deleteRoom({ roomId: room.roomId, code: room.code });
	assert.equal(again.deleted, false, "un segundo intento no exige que la sala siga existiendo");
	assert.equal(await ownerGet(`rooms/${room.roomId}`), null);
});

test("un jugador no puede borrar la partida con el cliente del anfitrión", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Final", setup: approvedSetup() });
	const player = await playerClient(t);
	await player.joinRoom({ code: room.code, alias: "Ana", avatar: "cross" });
	const before = snapshotHash(await ownerGet(`rooms/${room.roomId}`));

	const failure = await player.deleteRoom({ roomId: room.roomId, code: room.code }).then(
		() => null,
		(error) => error,
	);
	assert.equal(failure?.code, "LIVE_NOT_HOST", "el cliente se niega antes de escribir");
	assert.equal(snapshotHash(await ownerGet(`rooms/${room.roomId}`)), before);
	assert.notEqual(await ownerGet(`roomCodes/${room.code}`), null);
});

// --- (2) Barrido de seguridad al crear la sala -------------------------------------

test("crear una sala barre las vencidas propias y poda índices huérfanos", async (t) => {
	const host = await hostClient(t);
	const expired = await host.createRoom({ title: "Vencida", setup: approvedSetup() });
	const alive = await host.createRoom({ title: "Viva", setup: approvedSetup() });
	const otherHost = await hostClient(t, "jla-demo-host-b");
	const otherExpired = await otherHost.createRoom({ title: "Ajena vencida", setup: approvedSetup() });

	await ownerSet(`rooms/${expired.roomId}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);
	await ownerSet(`rooms/${otherExpired.roomId}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);
	await ownerSet(`hostRooms/${host.uid()}/sala-huerfana-0001`, true);

	const created = await host.createRoom({ title: "Nueva", setup: approvedSetup() });

	assert.equal(await ownerGet(`rooms/${expired.roomId}`), null, "la sala vencida se borra");
	assert.equal(await ownerGet(`roomCodes/${expired.code}`), null, "su código queda libre");
	assert.equal(await ownerGet(`hostRooms/${host.uid()}/${expired.roomId}`), null, "su índice se borra");
	assert.equal(await ownerGet(`hostRooms/${host.uid()}/sala-huerfana-0001`), null, "un índice sin sala se poda");
	assert.notEqual(await ownerGet(`rooms/${alive.roomId}`), null, "una sala viva no se toca");
	assert.equal(await ownerGet(`hostRooms/${host.uid()}/${alive.roomId}`), true);
	assert.notEqual(await ownerGet(`rooms/${created.roomId}`), null);
	assert.equal(await ownerGet(`hostRooms/${host.uid()}/${created.roomId}`), true, "la sala nueva queda indexada");
	assert.notEqual(await ownerGet(`rooms/${otherExpired.roomId}`), null, "las salas de otro anfitrión no se tocan");
});

// --- (3) Intentos de código vencidos ----------------------------------------------

test("el intento vencido se borra junto con su código reclamado", async (t) => {
	const player = await openSession();
	t.after(() => player.close());
	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - CODE_ATTEMPT_VALID_MS - 1_000);
	await ownerSet(`codeClaims/${player.uid}`, "042731");

	await player.update(staleAttemptDeletePayload(player.uid));

	assert.equal(await ownerGet(`codeAttempts/${player.uid}`), null);
	assert.equal(await ownerGet(`codeClaims/${player.uid}`), null);
});

test("un intento fresco no se borra y un borrado por partes se rechaza", async (t) => {
	const { code } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	await attemptCode(player, code);
	const beforeAttempt = snapshotHash(await ownerGet(`codeAttempts/${player.uid}`));
	const beforeClaim = snapshotHash(await ownerGet(`codeClaims/${player.uid}`));

	await denied(() => player.remove(`codeAttempts/${player.uid}`), "borrar el intento fresco");
	await denied(() => player.update(staleAttemptDeletePayload(player.uid)), "borrar ambos estando fresco");
	assert.equal(snapshotHash(await ownerGet(`codeAttempts/${player.uid}`)), beforeAttempt);
	assert.equal(snapshotHash(await ownerGet(`codeClaims/${player.uid}`)), beforeClaim);

	// Vencido: cada mitad sola sigue rechazada, porque se borran juntas.
	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - CODE_ATTEMPT_VALID_MS - 1_000);
	await denied(() => player.remove(`codeAttempts/${player.uid}`), "borrar sólo el intento vencido");
	await denied(() => player.remove(`codeClaims/${player.uid}`), "borrar sólo el código reclamado");
	assert.notEqual(await ownerGet(`codeAttempts/${player.uid}`), null);
	assert.notEqual(await ownerGet(`codeClaims/${player.uid}`), null);
});

test("el jugador descarta su intento vencido y un intento fresco no se descarta", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const player = await playerClient(t);
	await player.joinRoom({ code: room.code, alias: "Ana", avatar: "cross" });

	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - CODE_ATTEMPT_VALID_MS - 1_000);
	const cleared = await player.clearStaleCodeAttempt();
	assert.equal(cleared.deleted, true, "el intento vencido se descarta");
	assert.equal(await ownerGet(`codeAttempts/${player.uid()}`), null);
	assert.equal(await ownerGet(`codeClaims/${player.uid()}`), null);

	await player.recordCodeAttempt(room.code);
	const fresh = await player.clearStaleCodeAttempt();
	assert.equal(fresh.deleted, false, "un intento fresco no se descarta");
	assert.equal(typeof (await ownerGet(`codeAttempts/${player.uid()}`)), "number");
});

// --- (4) Cupos de pantalla pública -------------------------------------------------

test("el anfitrión libera un cupo público con su registro y nadie más puede", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const [one, two] = await openPlayers(2);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([one, two, player]));
	await joinAsViewer(one, { roomId, slot: 0 });
	await joinAsViewer(two, { roomId, slot: 1 });
	await joinAs(player, { roomId, uid: player.uid, seat: 0, alias: "Ana", avatar: "dove" });
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	for (const [label, session] of [["jugador", player], ["otro espectador", two]]) {
		await denied(
			() => session.update(releaseViewerPayload({ roomId, uid: one.uid, slot: 0 })),
			`${label}: liberar un cupo ajeno`,
		);
		await denied(() => session.remove(`rooms/${roomId}/viewers/${one.uid}`), `${label}: borrar el registro ajeno`);
		await denied(() => session.remove(`rooms/${roomId}/viewerSlots/0`), `${label}: borrar el cupo ajeno`);
	}
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);

	await host.update(releaseViewerPayload({ roomId, uid: one.uid, slot: 0 }));
	assert.equal(await ownerGet(`rooms/${roomId}/viewers/${one.uid}`), null);
	assert.equal(await ownerGet(`rooms/${roomId}/viewerSlots/0`), null);
	assert.notEqual(await ownerGet(`rooms/${roomId}/viewerSlots/1`), null, "los demás cupos siguen ocupados");

	const third = await openSession();
	t.after(() => third.close());
	await joinAsViewer(third, { roomId, slot: 0 });
	assert.equal((await ownerGet(`rooms/${roomId}/viewerSlots/0`)).uid, third.uid, "el cupo liberado se vuelve a reservar");
});

test("otro anfitrión no libera los cupos públicos de una sala ajena", async (t) => {
	const { roomId } = await freshRoom(t);
	const other = await openHost({ subject: "jla-demo-host-b" });
	const viewer = await openSession();
	t.after(async () => {
		await other.close();
		await viewer.close();
	});
	await joinAsViewer(viewer, { roomId, slot: 2 });
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	await denied(
		() => other.update(releaseViewerPayload({ roomId, uid: viewer.uid, slot: 2 })),
		"otro anfitrión: liberar el par",
	);
	await denied(() => other.remove(`rooms/${roomId}/viewers/${viewer.uid}`), "otro anfitrión: registro");
	await denied(() => other.remove(`rooms/${roomId}/viewerSlots/2`), "otro anfitrión: cupo");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("liberar todas las pantallas públicas deja los tres cupos libres", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Pantallas", setup: approvedSetup() });
	const [one, two, three] = await openPlayers(3);
	t.after(() => closeSessions([one, two, three]));
	await joinAsViewer(one, { roomId: room.roomId, slot: 0 });
	await joinAsViewer(two, { roomId: room.roomId, slot: 1 });
	await joinAsViewer(three, { roomId: room.roomId, slot: 2 });

	const released = await host.releaseViewers(room.roomId);
	assert.equal(released.released, 3);
	assert.equal(await ownerGet(`rooms/${room.roomId}/viewers`), null);
	assert.equal(await ownerGet(`rooms/${room.roomId}/viewerSlots`), null);

	// Una pantalla recargada vuelve a entrar con su nuevo UID anónimo.
	const projector = await createLiveClient({ ...liveOptions({ role: "viewer" }), firebase: loadFirebase() });
	t.after(() => projector.dispose());
	await projector.signInViewer();
	const joined = await projector.joinViewer({ code: room.code });
	assert.equal(joined.role, "viewer");
	assert.equal((await ownerGet(`rooms/${room.roomId}/viewerSlots/0`)).uid, projector.uid());
});

test("un jugador no libera cupos públicos con el cliente del anfitrión", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Pantallas", setup: approvedSetup() });
	const [viewer] = await openPlayers(1);
	t.after(() => closeSessions([viewer]));
	const player = await playerClient(t);
	await joinAsViewer(viewer, { roomId: room.roomId, slot: 0 });
	await player.joinRoom({ code: room.code, alias: "Ana", avatar: "cross" });
	const before = snapshotHash(await ownerGet(`rooms/${room.roomId}`));

	const failure = await player.releaseViewers(room.roomId).then(
		() => null,
		(error) => error,
	);
	assert.ok(failure, "el jugador no libera cupos");
	assert.equal(failure.code, "LIVE_PERMISSION_DENIED");
	assert.equal(snapshotHash(await ownerGet(`rooms/${room.roomId}`)), before);
});

// --- PRESERVE: comportamiento existente que el cambio toca -------------------------

test("PRESERVE: cerrar la sala sigue dejando GAME_CANCELLED sin borrar datos", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Cierre", setup: approvedSetup() });

	await host.close(room.roomId);

	const meta = await ownerGet(`rooms/${room.roomId}/meta`);
	assert.equal(meta.status, "GAME_CANCELLED");
	assert.equal(meta.locked, true);
	assert.notEqual(await ownerGet(`roomCodes/${room.code}`), null, "el cierre no borra el código");
});

test("PRESERVE: un miembro se reconecta a una sala viva después del barrido", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Sala", setup: approvedSetup() });
	const player = await playerClient(t);
	const joined = await player.joinRoom({ code: room.code, alias: "Ana", avatar: "cross" });
	await host.createRoom({ title: "Otra", setup: approvedSetup() });

	await ownerSet(`codeAttempts/${player.uid()}`, Date.now() - 5_000);
	const member = await resumeMembership(player, room.roomId);

	assert.equal(Number(member.seat), joined.seat, "conserva su butaca");
	assert.equal(member.alias, "Ana", "conserva su alias");
	assert.notEqual(await ownerGet(`rooms/${room.roomId}`), null, "la sala viva sigue existiendo");
});

test("PRESERVE: el enfriamiento de 2 s sigue vigente después de descartar un intento vencido", async (t) => {
	const { code } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - CODE_ATTEMPT_VALID_MS - 1_000);
	await ownerSet(`codeClaims/${player.uid}`, code);

	await player.update(staleAttemptDeletePayload(player.uid));
	await attemptCode(player, code);
	await denied(() => attemptCode(player, code), "segundo intento inmediato");
});

test("liberar pantallas públicas recupera un cupo cuyo registro ya no existe", async (t) => {
	const host = await hostClient(t);
	const room = await host.createRoom({ title: "Pantallas", setup: approvedSetup() });
	// Fixture del dueño: el cupo quedó ocupado pero su registro de espectador desapareció.
	await ownerSet(`rooms/${room.roomId}/viewerSlots/1`, { uid: "espectador-huerfano" });

	const released = await host.releaseViewers(room.roomId);

	assert.equal(released.released, 1, "el cupo huérfano se libera igual");
	assert.equal(await ownerGet(`rooms/${room.roomId}/viewerSlots/1`), null);
});
