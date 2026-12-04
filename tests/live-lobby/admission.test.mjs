// Admisión: butaca + membresía atómicas, capacidad 30, reciprocidad, candado, cierre,
// vencimiento y expulsión. Todo se prueba a través del SDK real contra las reglas.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { buildKickUpdate } from "../../src/live/lobby/updates.js";
import { SEAT_CAPACITY, SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import {
	closeAllSessions,
	closeSessions,
	createRoomFor,
	joinAs,
	joinPayload,
	claimRoom,
	liveOptions,
	loadFirebase,
	openHost,
	openPlayers,
	openSession,
	ownerGet,
	ownerSet,
	rawJoinUpdate,
	normalizeDenial,
	resetDatabase,
	snapshotHash,
	ROOM_TTL_MS,
} from "./helpers.mjs";

// Cierre garantizado: aunque una prueba falle, no quedan apps del SDK ni listeners
// abiertos que puedan mantener vivo el proceso de pruebas.
after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

async function freshRoom(t, options) {
	const host = await openHost();
	t.after(() => host.close());
	const room = await createRoomFor(host, options);
	return { host, ...room };
}

test("treinta jugadores distintos entran a la vez en treinta butacas distintas", async (t) => {
	const { roomId } = await freshRoom(t);
	const players = await openPlayers(SEAT_CAPACITY);
	t.after(() => closeSessions(players));

	const results = await Promise.all(
		players.map((player, index) => joinAs(player, { roomId, uid: player.uid, seat: index, alias: `Jugador ${index}` })),
	);
	assert.equal(results.length, SEAT_CAPACITY);

	const seats = await ownerGet(`rooms/${roomId}/seats`);
	const members = await ownerGet(`rooms/${roomId}/members`);
	assert.equal(Object.keys(seats).length, SEAT_CAPACITY);
	assert.equal(Object.keys(members).length, SEAT_CAPACITY);
	assert.equal(new Set(Object.values(seats).map((seat) => seat.uid)).size, SEAT_CAPACITY);
	assert.equal(new Set(Object.keys(seats)).size, SEAT_CAPACITY);
});

test("el jugador 31 no entra: la sala está llena y no hay butaca 30", async (t) => {
	const { host, roomId, code } = await freshRoom(t);
	const players = await openPlayers(SEAT_CAPACITY);
	t.after(() => closeSessions(players));
	await Promise.all(players.map((player, index) => joinAs(player, { roomId, uid: player.uid, seat: index })));

	const extra = await openSession();
	t.after(() => extra.close());
	// El armador de producción se niega a crear la butaca 30 (validación previa); el
	// sondeo adversarial escribe la misma estructura a mano para que decida el servidor.
	await assert.rejects(
		() => extra.update(rawJoinUpdate({ roomId, uid: extra.uid, seatKey: "30" })),
		(error) => error.code === "PERMISSION_DENIED",
		"no existe la butaca 30",
	);
	// Las 30 butacas están ocupadas: cualquier butaca válida también se rechaza.
	for (const seat of [0, 17, 29]) {
		await assert.rejects(() => joinAs(extra, { roomId, uid: extra.uid, seat }), (error) => error.code === "PERMISSION_DENIED");
	}
	const fullSeats = await ownerGet(`rooms/${roomId}/seats`);
	assert.equal(Object.keys(fullSeats).length, SEAT_CAPACITY);
	assert.equal("30" in fullSeats, false);
	assert.equal((await ownerGet(`rooms/${roomId}/members/${extra.uid}`)), null);

	// El cliente real informa "sala completa" después de agotar sus reintentos acotados.
	const { createLiveClient } = await import("../../src/live/lobby/client.js");
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	const error = await client.joinRoom({ code, alias: "Tarde", avatar: "dove" }).then(
		() => null,
		(failure) => failure,
	);
	assert.equal(error?.code, "LIVE_ROOM_FULL");
	assert.equal((await ownerGet(`rooms/${roomId}/seats`)) !== null, true);
	assert.equal(Object.keys(await ownerGet(`rooms/${roomId}/seats`)).length, SEAT_CAPACITY);
	assert.equal(host.uid.length > 0, true);
});

test("butaca sola, membresía sola o escritura de contenedor: rechazadas sin dejar rastro", async (t) => {
	const { roomId } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	await claimRoom(player.uid, roomId);
	const full = joinPayload({ roomId, uid: player.uid, seat: 4 });

	const seatOnly = Object.fromEntries(Object.entries(full).filter(([path]) => path.includes("/seats/")));
	const memberOnly = Object.fromEntries(Object.entries(full).filter(([path]) => path.includes("/members/")));

	await assert.rejects(() => player.update(seatOnly), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.update(memberOnly), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.update({ [`rooms/${roomId}/seats`]: { 4: { uid: player.uid } } }), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.update({ [`rooms/${roomId}/members/${player.uid}`]: { seat: "4" } }), (error) => error.code === "PERMISSION_DENIED");

	assert.equal(await ownerGet(`rooms/${roomId}/seats`), null);
	assert.equal(await ownerGet(`rooms/${roomId}/members`), null);
});

test("nadie puede ocupar una butaca a nombre de otro UID", async (t) => {
	const { roomId } = await freshRoom(t);
	const [alice, bob] = await openPlayers(2);
	t.after(() => closeSessions([alice, bob]));

	await assert.rejects(
		() => joinAs(alice, { roomId, uid: bob.uid, seat: 2, alias: "Soy Beto" }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	// La butaca a nombre propio sí funciona; el UID de la membresía sale de la sesión.
	await joinAs(alice, { roomId, uid: alice.uid, seat: 2, alias: "Ana" });
	await assert.rejects(
		() => joinAs(bob, { roomId, uid: alice.uid, seat: 3, alias: "Otra" }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	const members = await ownerGet(`rooms/${roomId}/members`);
	assert.deepEqual(Object.keys(members), [alice.uid]);
});

test("un UID no puede ocupar dos butacas ni sobrescribir la butaca tomada", async (t) => {
	const { roomId } = await freshRoom(t);
	const [alice, bob] = await openPlayers(2);
	t.after(() => closeSessions([alice, bob]));

	await joinAs(alice, { roomId, uid: alice.uid, seat: 3, alias: "Ana" });
	await assert.rejects(() => joinAs(alice, { roomId, uid: alice.uid, seat: 4, alias: "Ana" }), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => joinAs(bob, { roomId, uid: bob.uid, seat: 3, alias: "Beto" }), (error) => error.code === "PERMISSION_DENIED");

	const seats = await ownerGet(`rooms/${roomId}/seats`);
	assert.deepEqual(Object.keys(seats), ["3"]);
	assert.equal(seats["3"].uid, alice.uid);
	assert.equal((await ownerGet(`rooms/${roomId}/members/${alice.uid}`)).seat, "3");
});

test("la membresía y la butaca son inmutables para el jugador: no se editan ni se borran", async (t) => {
	const { roomId } = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	await joinAs(player, { roomId, uid: player.uid, seat: 5, alias: "Ana", avatar: "lion" });

	for (const [label, action] of [
		["cambiar alias", () => player.update({ [`rooms/${roomId}/members/${player.uid}/alias`]: "Otro" })],
		["cambiar butaca", () => player.update({ [`rooms/${roomId}/members/${player.uid}/seat`]: "6" })],
		["cambiar rol", () => player.update({ [`rooms/${roomId}/members/${player.uid}/role`]: "host" })],
		["puntaje inventado", () => player.update({ [`rooms/${roomId}/members/${player.uid}/score`]: 999 })],
		["borrar membresía", () => player.remove(`rooms/${roomId}/members/${player.uid}`)],
		["borrar butaca", () => player.remove(`rooms/${roomId}/seats/5`)],
	]) {
		await assert.rejects(action, (error) => error.code === "PERMISSION_DENIED", label);
	}
	const member = await ownerGet(`rooms/${roomId}/members/${player.uid}`);
	assert.equal(member.alias, "Ana");
	assert.equal(member.seat, "5");
	assert.equal(member.role, "player");
	assert.equal("score" in member, false);
});

test("sala bloqueada: jugador nuevo no entra, miembro existente sí reconecta", async (t) => {
	const { host, roomId, code } = await freshRoom(t);
	const [member, newcomer] = await openPlayers(2);
	t.after(() => closeSessions([member, newcomer]));
	await joinAs(member, { roomId, uid: member.uid, seat: 1, alias: "Dentro" });

	await host.update({ [`rooms/${roomId}/meta/locked`]: true });
	await assert.rejects(() => joinAs(newcomer, { roomId, uid: newcomer.uid, seat: 2 }), (error) => error.code === "PERMISSION_DENIED");

	// Reconexión: la membresía se puede releer y la presencia propia se vuelve a marcar.
	const own = await member.get(`rooms/${roomId}/members/${member.uid}`);
	assert.equal(own.alias, "Dentro");
	await member.update({
		[`rooms/${roomId}/presence/${member.uid}/connections/c0/id`]: "c0",
		[`rooms/${roomId}/presence/${member.uid}/connections/c0/at`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/presence/${member.uid}/connections/c0/schema`]: "jla.live.presence.v1",
	});
	assert.equal((await ownerGet(`rooms/${roomId}/presence/${member.uid}`)) !== null, true);

	await host.update({ [`rooms/${roomId}/meta/locked`]: false });
	await joinAs(newcomer, { roomId, uid: newcomer.uid, seat: 2 });
	assert.equal((await ownerGet(`rooms/${roomId}/members/${newcomer.uid}`)).alias, "Jugador");
	assert.equal(typeof code, "string");
});

test("sala cerrada o vencida: nadie nuevo entra", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const [player, late] = await openPlayers(2);
	t.after(() => closeSessions([player, late]));
	await joinAs(player, { roomId, uid: player.uid, seat: 0 });

	await host.update({ [`rooms/${roomId}/meta/status`]: "GAME_CANCELLED", [`rooms/${roomId}/meta/locked`]: true });
	await assert.rejects(() => joinAs(late, { roomId, uid: late.uid, seat: 1 }), (error) => error.code === "PERMISSION_DENIED");
	assert.equal((await ownerGet(`rooms/${roomId}/members/${late.uid}`)), null);

	// Vencimiento lógico: createdAt viejo del servidor (sembrado por el dueño del emulador).
	const { roomId: expiredRoom } = await createRoomFor(host);
	await ownerSet(`rooms/${expiredRoom}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);
	await assert.rejects(() => joinAs(late, { roomId: expiredRoom, uid: late.uid, seat: 2 }), (error) => error.code === "PERMISSION_DENIED");
	assert.equal((await ownerGet(`rooms/${expiredRoom}/members/${late.uid}`)), null);
});

test("la expulsión banea, libera la butaca y borra la membresía de una sola vez", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const [kicked, replacement] = await openPlayers(2);
	t.after(() => closeSessions([kicked, replacement]));
	await joinAs(kicked, { roomId, uid: kicked.uid, seat: 6, alias: "Ruidoso" });

	await host.update(buildKickUpdate({ roomId, uid: kicked.uid, seat: "6", hostUid: host.uid }));
	const ban = await ownerGet(`rooms/${roomId}/bans/${kicked.uid}`);
	assert.equal(ban.uid, kicked.uid);
	assert.equal(ban.by, host.uid);
	assert.equal(await ownerGet(`rooms/${roomId}/seats/6`), null);
	assert.equal(await ownerGet(`rooms/${roomId}/members/${kicked.uid}`), null);

	// El mismo UID no vuelve a entrar; una identidad nueva sí ocupa la butaca liberada.
	await assert.rejects(() => joinAs(kicked, { roomId, uid: kicked.uid, seat: 6 }), (error) => error.code === "PERMISSION_DENIED");
	await joinAs(replacement, { roomId, uid: replacement.uid, seat: 6, alias: "Nuevo" });
	assert.equal((await ownerGet(`rooms/${roomId}/members/${replacement.uid}`)).seat, "6");
});

test("no se puede liberar una butaca sin expulsar ni banear sin liberar la butaca", async (t) => {
	const { host, roomId } = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	await joinAs(player, { roomId, uid: player.uid, seat: 9 });

	await assert.rejects(() => host.update({ [`rooms/${roomId}/seats/9`]: null }), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(
		() =>
			host.update({
				[`rooms/${roomId}/bans/${player.uid}/uid`]: player.uid,
				[`rooms/${roomId}/bans/${player.uid}/at`]: SERVER_TIMESTAMP,
			}),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(() => player.remove(`rooms/${roomId}/bans/${player.uid}`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal((await ownerGet(`rooms/${roomId}/seats/9`)).uid, player.uid);

	// Un tercero tampoco puede expulsar: no es el anfitrión.
	const outsider = await openSession({ kind: "google", subject: "otro-host" });
	t.after(() => outsider.close());
	await assert.rejects(
		() => outsider.update(buildKickUpdate({ roomId, uid: player.uid, seat: "9", hostUid: outsider.uid })),
		(error) => error.code === "PERMISSION_DENIED",
	);
});

test("aislamiento entre salas: la sala propia no da acceso a la otra", async (t) => {
	const first = await freshRoom(t);
	const second = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	await joinAs(player, { roomId: first.roomId, uid: player.uid, seat: 0 });

	// Ser miembro de una sala no otorga nada en la otra: ni lectura de sus contenedores
	// públicos, ni el tablero privado, ni escrituras de estado o expulsiones.
	await assert.rejects(() => player.get(`rooms/${second.roomId}/members`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.get(`rooms/${second.roomId}/meta`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.get(`rooms/${second.roomId}/board`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(
		() => player.update({ [`rooms/${second.roomId}/meta/status`]: "GAME_CANCELLED" }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(
		() => player.update({ [`rooms/${second.roomId}/bans/${player.uid}/uid`]: player.uid }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	assert.equal(await ownerGet(`rooms/${second.roomId}/members`), null);

	// El aislamiento es por sala, no una prohibición global: con un código válido de la
	// segunda sala la misma identidad puede entrar, y cada membresía vive en su sala.
	await joinAs(player, { roomId: second.roomId, uid: player.uid, seat: 1 });
	assert.equal((await ownerGet(`rooms/${second.roomId}/members/${player.uid}`)).seat, "1");
	assert.equal((await ownerGet(`rooms/${first.roomId}/members/${player.uid}`)).seat, "0");
	assert.equal(first.roomId === second.roomId, false);
});

test("el jugador no puede cambiar estado, temporizador, roles ni el tablero", async (t) => {
	const { roomId } = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	await joinAs(player, { roomId, uid: player.uid, seat: 0 });

	for (const [label, action] of [
		["estado de la sala", () => player.update({ [`rooms/${roomId}/meta/status`]: "GAME_CANCELLED" })],
		["candado", () => player.update({ [`rooms/${roomId}/meta/locked`]: true })],
		["temporizador", () => player.update({ [`rooms/${roomId}/timer`]: { endsAt: 1 } })],
		["estado de ronda", () => player.update({ [`rooms/${roomId}/state/phase`]: "PLAYING" })],
		["rol administrativo", () => player.update({ [`rooms/${roomId}/roles/${player.uid}`]: "host" })],
		["tablero", () => player.update({ [`rooms/${roomId}/board/grid`]: "A".repeat(144) })],
		["soluciones", () => player.update({ [`rooms/${roomId}/private/solutions`]: { 0: "A" } })],
	]) {
		await assert.rejects(action, (error) => error.code === "PERMISSION_DENIED", label);
	}
});

test("el alias admite hasta 20 caracteres, como valida la app; 21 no entra", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const { roomId } = await createRoomFor(host);
	const aliases = ["iPhone dyanez", "Veinte caracteres ok"];
	for (const [seat, alias] of aliases.entries()) {
		const player = await openSession();
		t.after(() => player.close());
		await joinAs(player, { roomId, uid: player.uid, seat, alias });
		assert.equal(await ownerGet(`rooms/${roomId}/members/${player.uid}/alias`), alias);
		assert.equal(await ownerGet(`rooms/${roomId}/seats/${seat}/alias`), alias);
	}
	const long = await openSession();
	t.after(() => long.close());
	await claimRoom(long.uid, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	// El constructor del cliente ya rechaza 21 caracteres: se escribe a mano para probar al servidor.
	const error = await long.update(rawJoinUpdate({ roomId, uid: long.uid, seatKey: "5", alias: "Veintiun caracteres x" }))
		.then(() => null, (reason) => normalizeDenial(reason));
	assert.equal(error?.code, "PERMISSION_DENIED");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});
