// Límites de crecimiento y de tiempo de la sala (T2/S3-S4, S6, S8):
// tres pantallas públicas por sala, cuatro conexiones por participante y lecturas
// compartidas que vencen junto con la sala. Cada negativa comprueba además que el estado
// guardado no cambió (hash del nodo de la sala).
//
// Las fixtures siembran cupos y tiempos con el bypass del dueño del emulador, igual que
// el resto de la suite: lo que se mide siempre es el veredicto del servidor.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { createLiveClient, resumeMembership } from "../../src/live/lobby/client.js";
import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import {
	ROOM_TTL_MS,
	closeAllSessions,
	closeSessions,
	claimRoom,
	createRoomFor,
	joinAs,
	liveOptions,
	loadFirebase,
	openHost,
	openPlayers,
	openSession,
	ownerGet,
	ownerSet,
	presencePayload,
	resetDatabase,
	snapshotHash,
	viewerPayload,
} from "./helpers.mjs";

after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

async function freshRoom(t) {
	const host = await openHost();
	t.after(() => host.close());
	const room = await createRoomFor(host);
	return { host, ...room };
}

/** Registro de espectador sembrado: representa un cupo ya ocupado, sin pasar por reglas. */
async function seedViewer(roomId, uid, slot) {
	await ownerSet(`rooms/${roomId}/viewerSlots/${slot}`, { uid });
	await ownerSet(`rooms/${roomId}/viewers/${uid}`, {
		uid,
		slot: String(slot),
		since: Date.now(),
		role: "viewer",
		schema: "jla.live.viewer.v1",
	});
}

async function seedPublicRound(roomId) {
	await ownerSet(`rooms/${roomId}/round/public`, {
		schema: "jla.live.round.v1",
		grid: "A".repeat(400),
		size: 20,
		target: "LUZ",
		durationMs: 60_000,
		openedAt: Date.now(),
	});
}

function denied(operation, label) {
	return assert.rejects(operation, (error) => error.code === "PERMISSION_DENIED", label);
}

// --- (a) Pantallas públicas: tres cupos, ni una más ----------------------------------

test("la cuarta pantalla pública no se registra y la sala queda igual", async (t) => {
	const { roomId } = await freshRoom(t);
	await seedViewer(roomId, "espectador-uno", 0);
	await seedViewer(roomId, "espectador-dos", 1);
	await seedViewer(roomId, "espectador-tres", 2);
	const fourth = await openSession();
	t.after(() => fourth.close());
	await claimRoom(fourth.uid, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	// Los tres cupos están ocupados: ninguna escritura de cupo libre entra.
	for (const slot of [0, 1, 2]) {
		await denied(() => fourth.update(viewerPayload({ roomId, uid: fourth.uid, slot })), `cupo ${slot}`);
	}
	// Y el registro sin cupo, que era el camino ilimitado, tampoco.
	await denied(
		() =>
			fourth.update({
				[`rooms/${roomId}/viewers/${fourth.uid}/uid`]: fourth.uid,
				[`rooms/${roomId}/viewers/${fourth.uid}/since`]: SERVER_TIMESTAMP,
				[`rooms/${roomId}/viewers/${fourth.uid}/role`]: "viewer",
				[`rooms/${roomId}/viewers/${fourth.uid}/schema`]: "jla.live.viewer.v1",
			}),
		"registro de espectador sin cupo",
	);

	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
	assert.equal(Object.keys((await ownerGet(`rooms/${roomId}/viewers`)) ?? {}).length, 3);
	assert.equal(await ownerGet(`rooms/${roomId}/viewers/${fourth.uid}`), null);
});

test("ninguna mitad del cupo de espectador se acepta sola", async (t) => {
	const { roomId } = await freshRoom(t);
	const viewer = await openSession();
	t.after(() => viewer.close());
	await claimRoom(viewer.uid, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	const record = { uid: viewer.uid, since: SERVER_TIMESTAMP, role: "viewer", schema: "jla.live.viewer.v1" };
	const recordOnly = Object.fromEntries(
		Object.entries(record).map(([field, value]) => [`rooms/${roomId}/viewers/${viewer.uid}/${field}`, value]),
	);

	await denied(() => viewer.update({ [`rooms/${roomId}/viewerSlots/0`]: viewer.uid }), "cupo sin registro");
	await denied(() => viewer.update(recordOnly), "registro sin cupo");
	await denied(
		() => viewer.update({ ...recordOnly, [`rooms/${roomId}/viewers/${viewer.uid}/slot`]: "0" }),
		"registro con slot pero sin cupo reservado",
	);
	// Un cupo a nombre de otra identidad tampoco reserva nada.
	await denied(
		() =>
			viewer.update({
				...viewerPayload({ roomId, uid: viewer.uid, slot: 0 }),
				[`rooms/${roomId}/viewerSlots/0/uid`]: "otra-identidad",
			}),
		"cupo a nombre ajeno",
	);
	// Ni un cuarto cupo inventado.
	await denied(() => viewer.update(viewerPayload({ roomId, uid: viewer.uid, slot: 3 })), "cupo 3 inexistente");

	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
	assert.equal(await ownerGet(`rooms/${roomId}/viewerSlots`), null);
	assert.equal(await ownerGet(`rooms/${roomId}/viewers`), null);
});

test("el cliente ocupa los tres cupos y la cuarta pantalla recibe LIVE_VIEWER_FULL", async (t) => {
	const { roomId, code } = await freshRoom(t);
	const viewers = [];
	t.after(() => Promise.all(viewers.map((client) => client.dispose())));
	for (let index = 0; index < 3; index += 1) {
		const client = await createLiveClient({ ...liveOptions({ role: "viewer" }), firebase: loadFirebase() });
		viewers.push(client);
		await client.signInViewer();
		const joined = await client.joinViewer({ code });
		assert.equal(joined.role, "viewer");
		assert.equal(joined.slot, String(index), "el cliente toma el primer cupo libre");
	}

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	const fourth = await createLiveClient({ ...liveOptions({ role: "viewer" }), firebase: loadFirebase() });
	viewers.push(fourth);
	await fourth.signInViewer();
	const error = await fourth.joinViewer({ code }).then(
		() => null,
		(failure) => failure,
	);
	assert.equal(error?.code, "LIVE_VIEWER_FULL", "la pantalla pública completa tiene su propio código");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
	assert.deepEqual(Object.keys((await ownerGet(`rooms/${roomId}/viewers`)) ?? {}).sort(), [...viewers.slice(0, 3)].map((client) => client.uid()).sort());
	assert.deepEqual(Object.keys((await ownerGet(`rooms/${roomId}/viewerSlots`)) ?? {}).sort(), ["0", "1", "2"]);
});

// --- (b) Presencia: cuatro conexiones por participante -------------------------------

test("un identificador de conexión inventado no se acepta", async (t) => {
	const { roomId } = await freshRoom(t);
	const [member] = await openPlayers(1);
	t.after(() => closeSessions([member]));
	await joinAs(member, { roomId, uid: member.uid, seat: 0, alias: "Ana" });
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	await denied(
		() => member.update(presencePayload({ roomId, uid: member.uid, connectionId: "presence-legacy-1" })),
		"identificador de conexión libre",
	);
	await denied(() => member.update(presencePayload({ roomId, uid: member.uid, connectionId: "c4" })), "quinto cupo");

	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
	assert.equal(await ownerGet(`rooms/${roomId}/presence/${member.uid}`), null);
});

test("sólo existen los cupos c0..c3 y la conexión de otro UID sigue prohibida", async (t) => {
	const { roomId } = await freshRoom(t);
	const [member, other] = await openPlayers(2);
	t.after(() => closeSessions([member, other]));
	await joinAs(member, { roomId, uid: member.uid, seat: 0, alias: "Ana" });
	await joinAs(other, { roomId, uid: other.uid, seat: 1, alias: "Beto" });

	for (const connectionId of ["c0", "c1", "c2", "c3"]) {
		await member.update(presencePayload({ roomId, uid: member.uid, connectionId }));
	}
	await denied(() => member.update(presencePayload({ roomId, uid: member.uid, connectionId: "c4" })), "quinto cupo");
	await denied(() => other.update(presencePayload({ roomId, uid: member.uid, connectionId: "c0" })), "presencia ajena");

	const connections = (await ownerGet(`rooms/${roomId}/presence/${member.uid}/connections`)) ?? {};
	assert.deepEqual(Object.keys(connections).sort(), ["c0", "c1", "c2", "c3"]);
	assert.equal(await ownerGet(`rooms/${roomId}/presence/${other.uid}`), null);
});

test("el cliente reutiliza el cupo más viejo en lugar de crear una quinta conexión", async (t) => {
	const { roomId, code } = await freshRoom(t);
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	await client.joinRoom({ code, alias: "Ana", avatar: "cross" });

	const ids = [];
	for (let index = 0; index < 4; index += 1) {
		const presence = await client.registerPresence(roomId);
		ids.push(presence.connectionId);
	}
	assert.deepEqual(ids, ["c0", "c1", "c2", "c3"], "el cliente usa los cuatro cupos en orden");
	// El cupo más viejo se vuelve a usar, marcando la conexión nueva: nunca una quinta.
	await ownerSet(`rooms/${roomId}/presence/${client.uid()}/connections/c0/at`, Date.now() - 60_000);
	const fifth = await client.registerPresence(roomId);
	assert.equal(fifth.connectionId, "c0", "el cupo más viejo se recicla");
	const connections = (await ownerGet(`rooms/${roomId}/presence/${client.uid()}/connections`)) ?? {};
	assert.deepEqual(Object.keys(connections).sort(), ["c0", "c1", "c2", "c3"]);
	assert.ok(connections.c0.at > Date.now() - 60_000, "el cupo reciclado queda con un `at` fresco");
});

// --- (c) Sala vencida: las lecturas compartidas y la presencia vencen ----------------

test("miembro y espectador dejan de leer y de escribir en una sala vencida", async (t) => {
	const { roomId } = await freshRoom(t);
	const [member] = await openPlayers(1);
	t.after(() => closeSessions([member]));
	await joinAs(member, { roomId, uid: member.uid, seat: 0, alias: "Ana" });
	// El espectador y su presencia se siembran con el bypass del dueño: lo que se mide es
	// la lectura del espectador ya registrado, no el alta (cubierta arriba).
	const viewer = await openSession();
	t.after(() => viewer.close());
	await ownerSet(`rooms/${roomId}/viewerSlots/0`, viewer.uid);
	await ownerSet(`rooms/${roomId}/viewers/${viewer.uid}`, {
		uid: viewer.uid,
		slot: "0",
		since: Date.now(),
		role: "viewer",
		schema: "jla.live.viewer.v1",
	});
	await seedPublicRound(roomId);
	await ownerSet(`rooms/${roomId}/presence/${member.uid}/connections/c0`, {
		id: "c0",
		at: Date.now(),
		schema: "jla.live.presence.v1",
	});

	await ownerSet(`rooms/${roomId}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);
	// El intento de código del ingreso queda viejo: así la lectura de `meta` no entra por la
	// puerta de admisión (20 s) y lo que se mide es la rama de miembro/espectador.
	await ownerSet(`codeAttempts/${member.uid}`, Date.now() - 60_000);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	for (const path of ["meta", "seats", "members", "viewers", "presence", "round/public"]) {
		await denied(() => member.get(`rooms/${roomId}/${path}`), `miembro lee ${path}`);
		await denied(() => viewer.get(`rooms/${roomId}/${path}`), `espectador lee ${path}`);
	}
	// La presencia propia tampoco se puede refrescar después del vencimiento.
	await denied(() => member.update(presencePayload({ roomId, uid: member.uid, connectionId: "c0" })), "presencia en sala vencida");
	await denied(
		() => member.update(presencePayload({ roomId, uid: member.uid, connectionId: "presence-legacy-1" })),
		"presencia libre en sala vencida",
	);

	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

// --- Comportamientos existentes que deben seguir igual (S6) --------------------------

test("el jugador reconecta y vuelve a marcar su presencia", async (t) => {
	const { host, roomId, code } = await freshRoom(t);
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	const joined = await client.joinRoom({ code, alias: "Ana", avatar: "cross" });
	const first = await client.registerPresence(roomId);
	await first.clear();
	assert.equal(await ownerGet(`rooms/${roomId}/presence/${client.uid()}`), null);

	await host.update({ [`rooms/${roomId}/meta/locked`]: true });
	const member = await resumeMembership(client, roomId);
	assert.equal(Number(member.seat), joined.seat);
	assert.equal(member.alias, "Ana");
	const connections = (await ownerGet(`rooms/${roomId}/presence/${client.uid()}/connections`)) ?? {};
	assert.equal(Object.keys(connections).length, 1, "una sola conexión tras reconectar");
	assert.equal(typeof Object.values(connections)[0].at, "number");
});

test("el espectador sigue leyendo la sala vigente", async (t) => {
	const { roomId } = await freshRoom(t);
	const [member] = await openPlayers(1);
	t.after(() => closeSessions([member]));
	await joinAs(member, { roomId, uid: member.uid, seat: 0, alias: "Ana" });
	const viewer = await openSession();
	t.after(() => viewer.close());
	await ownerSet(`rooms/${roomId}/viewers/${viewer.uid}`, {
		uid: viewer.uid,
		slot: "0",
		since: Date.now(),
		role: "viewer",
		schema: "jla.live.viewer.v1",
	});
	await ownerSet(`rooms/${roomId}/viewerSlots/0`, viewer.uid);
	await seedPublicRound(roomId);
	await ownerSet(`rooms/${roomId}/presence/${member.uid}/connections/c0`, {
		id: "c0",
		at: Date.now(),
		schema: "jla.live.presence.v1",
	});

	for (const path of ["meta", "seats", "members", "viewers", "presence", "round/public"]) {
		assert.notEqual(await viewer.get(`rooms/${roomId}/${path}`), null, `el espectador lee ${path} en una sala vigente`);
	}
});

test("el anfitrión sigue leyendo una sala vencida", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const [member] = await openPlayers(1);
	t.after(() => closeSessions([member]));
	await joinAs(member, { roomId, uid: member.uid, seat: 0, alias: "Ana" });
	await ownerSet(`rooms/${roomId}/presence/${member.uid}/connections/c0`, {
		id: "c0",
		at: Date.now(),
		schema: "jla.live.presence.v1",
	});
	await ownerSet(`rooms/${roomId}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);

	assert.notEqual(await host.get(`rooms/${roomId}/meta`), null, "el anfitrión ve la sala vencida");
	assert.notEqual(await host.get(`rooms/${roomId}/members`), null);
	assert.notEqual(await host.get(`rooms/${roomId}/seats`), null);
	assert.notEqual(await host.get(`rooms/${roomId}/presence`), null);
});
