// Pista de los últimos segundos (S17 con el momento de S29): cuando quedan cinco segundos el
// anfitrión dueño publica una o dos celdas de la palabra y todos las ven marcadas. El servidor
// decide: sólo el anfitrión de la lista, sólo desde `openedAt + durationMs - 5000`, como máximo
// dos celdas, cada una de la solución privada de esa ronda (lista privada
// `private/cell0..cell19`) y una sola vez.
//
// Los payloads se escriben acá con rutas literales, no con los constructores del cliente: lo
// que se prueba es la regla del servidor, incluso si el cliente mintiera.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { answerCells, prepareRound } from "../../src/live/round/model.js";
import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import { buildJoinUpdate } from "../../src/live/lobby/updates.js";
import {
	approvedSetup,
	claimRoom,
	closeAllSessions,
	createRoomFor,
	normalizeDenial,
	openHost,
	openSession,
	ownerGet,
	ownerSet,
	resetDatabase,
	snapshotHash,
	viewerPayload,
} from "./helpers.mjs";

after(closeAllSessions);
beforeEach(resetDatabase);

async function denied(operation, label = "la escritura") {
	const error = await operation().then(() => null, (reason) => normalizeDenial(reason));
	assert.equal(error?.code, "PERMISSION_DENIED", `${label} debe ser rechazada por el servidor`);
}

function paths(roomId) {
	return {
		round: `rooms/${roomId}/round`,
		public: `rooms/${roomId}/round/public`,
		private: `rooms/${roomId}/round/private`,
		hint: `rooms/${roomId}/round/hint`,
		attempts: `rooms/${roomId}/round/attempts`,
		receipts: `rooms/${roomId}/round/receipts`,
	};
}

async function fixture(t, { players = 0, viewers = 0 } = {}) {
	const host = await openHost();
	t.after(() => host.close());
	const setup = approvedSetup();
	const { roomId, board } = await createRoomFor(host, { setup });
	const roster = [];
	for (let index = 0; index < players; index += 1) {
		const player = await openSession();
		t.after(() => player.close());
		await claimRoom(player.uid, roomId);
		await player.update(buildJoinUpdate({ roomId, uid: player.uid, seat: index, alias: `Jugador ${index + 1}`, avatar: "dove" }));
		roster.push(player);
	}
	const screens = [];
	for (let index = 0; index < viewers; index += 1) {
		const viewer = await openSession();
		t.after(() => viewer.close());
		await claimRoom(viewer.uid, roomId);
		await viewer.update(viewerPayload({ roomId, uid: viewer.uid, slot: index }));
		screens.push(viewer);
	}
	return { host, roomId, board, setup, roster, screens };
}

/** Celdas de la palabra en el tablero, tal como las escribe el cliente al abrir la ronda. */
function wordCells(round) {
	const cells = answerCells(round.private.answerKeys[0]);
	assert.ok(Array.isArray(cells) && cells.length >= 4, "la palabra de prueba tiene cuatro letras o más");
	return cells;
}

/** Apertura real: la ronda pública y la solución privada, incluidas las celdas privadas. */
function openUpdate(roomId, round) {
	const places = paths(roomId);
	const update = {};
	for (const [field, value] of Object.entries(round.public)) update[`${places.public}/${field}`] = value;
	update[`${places.public}/openedAt`] = SERVER_TIMESTAMP;
	update[`${places.private}/answer0`] = round.private.answerKeys[0];
	update[`${places.private}/answer1`] = round.private.answerKeys.at(-1);
	for (const [index, cell] of wordCells(round).entries()) update[`${places.private}/cell${index}`] = cell;
	update[`rooms/${roomId}/usedWords/${round.public.target}`] = true;
	return update;
}

/** La pista que escribe el cliente: las celdas elegidas y la marca del servidor. */
function hintUpdate(roomId, cells) {
	const update = { [`${paths(roomId).hint}/at`]: SERVER_TIMESTAMP };
	for (const [index, cell] of cells.entries()) update[`${paths(roomId).hint}/cell${index}`] = cell;
	return update;
}

async function openRound(host, roomId, round) {
	if ((await ownerGet(`rooms/${roomId}/meta/locked`)) !== true) await host.set(`rooms/${roomId}/meta/locked`, true);
	await host.update(openUpdate(roomId, round));
	return host.get(paths(roomId).public);
}

/**
 * Reloj del servidor ya dentro de los últimos cinco segundos (S29): se siembra el `openedAt`
 * con el dueño del emulador, que es lo único que puede mover el tiempo de la ronda.
 */
async function moveClockToFinalSeconds(roomId, { durationMs, elapsedMs }) {
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - elapsedMs);
	assert.ok(elapsedMs >= durationMs - 5_000, "la siembra deja la ronda en sus últimos cinco segundos");
	assert.ok(elapsedMs < durationMs, "la siembra deja la ronda todavía en curso");
}

function attemptUpdate(roomId, uid, answerKey) {
	return {
		[`${paths(roomId).attempts}/${uid}/answerKey`]: answerKey,
		[`${paths(roomId).attempts}/${uid}/at`]: SERVER_TIMESTAMP,
		[`${paths(roomId).attempts}/${uid}/schema`]: "jla.live.attempt.v1",
	};
}

function receiptUpdate(roomId, uid, answerKey) {
	return {
		[`${paths(roomId).receipts}/${uid}/uid`]: uid,
		[`${paths(roomId).receipts}/${uid}/answerKey`]: answerKey,
		[`${paths(roomId).receipts}/${uid}/receivedAt`]: SERVER_TIMESTAMP,
		[`${paths(roomId).receipts}/${uid}/schema`]: "jla.live.receipt.v1",
	};
}

test("el anfitrión publica la pista en los últimos cinco segundos y la ven el jugador y la pantalla", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	assert.equal(round.ok, true);
	await openRound(host, roomId, round);
	const cells = wordCells(round);
	const chosen = [cells[0], cells[2]];

	// Antes de los últimos cinco segundos no hay pista para nadie: el nodo no existe.
	assert.equal(await player.get(paths(roomId).hint), null);
	assert.equal(await viewer.get(paths(roomId).hint), null);

	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	await host.update(hintUpdate(roomId, chosen));
	const stored = await host.get(paths(roomId).hint);
	assert.equal(stored.cell0, chosen[0]);
	assert.equal(stored.cell1, chosen[1]);
	assert.equal(typeof stored.at, "number", "la marca la pone el servidor");

	for (const [label, session] of [["jugador", player], ["pantalla", viewer]]) {
		const seen = await session.get(paths(roomId).hint);
		assert.deepEqual([seen.cell0, seen.cell1], chosen, `${label} ve las celdas de la pista`);
		assert.equal(cells.includes(seen.cell0) && cells.includes(seen.cell1), true, "son celdas de la solución privada");
	}
	await denied(() => player.get(paths(roomId).private), "la solución privada");
	await denied(() => viewer.get(paths(roomId).private), "la solución privada en la pantalla");
});

test("la pista no se publica antes de los últimos cinco segundos", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 600_000 });
	await openRound(host, roomId, round);
	const cells = wordCells(round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[0], cells[2]])), "una pista temprana");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "una pista temprana no deja datos");
});

test("la pista se rechaza a la mitad del tiempo y seis segundos antes del final", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	const cells = wordCells(round);
	// S29: la mitad del tiempo ya no alcanza. Tampoco faltando seis segundos.
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - 15_000);
	let before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[0]])), "una pista a la mitad del tiempo");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la mitad no deja datos");
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - 24_000);
	before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[0]])), "una pista con seis segundos por delante");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "seis segundos antes tampoco deja datos");
	// Faltando exactamente cinco segundos ya entra: el borde es el que pidió el dueño.
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - 25_000);
	await host.update(hintUpdate(roomId, [cells[0], cells[2]]));
	assert.deepEqual([(await host.get(paths(roomId).hint)).cell0, (await host.get(paths(roomId).hint)).cell1], [cells[0], cells[2]]);
});

test("la pista se publica cuando el reloj del servidor llegó a los últimos cinco segundos", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 60_000 });
	await openRound(host, roomId, round);
	const cells = wordCells(round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[0]])), "una pista todavía sin los últimos cinco segundos");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);

	await moveClockToFinalSeconds(roomId, { durationMs: 60_000, elapsedMs: 55_000 });
	await host.update(hintUpdate(roomId, [cells[0]]));
	assert.equal((await host.get(paths(roomId).hint)).cell0, cells[0], "en los últimos cinco segundos sí entra");
});

test("una pista con tres celdas o sin celdas se rechaza entera", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	const cells = wordCells(round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[0], cells[1], cells[2]])), "una pista de tres celdas");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la tercera celda no deja datos");

	// Las dos mitades de la pista viajan juntas: sin celdas o sin la marca del servidor no entra.
	await denied(() => host.update({ [`${paths(roomId).hint}/at`]: SERVER_TIMESTAMP }), "una pista sin celdas");
	await denied(() => host.update({ [`${paths(roomId).hint}/cell0`]: cells[0] }), "una celda sin marca");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna pista incompleta deja datos");

	await host.update(hintUpdate(roomId, [cells[0], cells[1]]));
	assert.deepEqual([(await host.get(paths(roomId).hint)).cell0, (await host.get(paths(roomId).hint)).cell1], [cells[0], cells[1]]);
});

test("una celda que no es de la palabra se rechaza", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	const cells = wordCells(round);
	const outsider = Array.from({ length: 144 }, (_, index) => index).find((index) => !cells.includes(index));
	assert.equal(typeof outsider, "number");
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [outsider])), "una celda ajena a la palabra");
	await denied(() => host.update(hintUpdate(roomId, [cells[0], outsider])), "una pista con una celda ajena");
	await denied(() => host.update(hintUpdate(roomId, ["r0c0-r0c1"])), "una pista con texto en lugar de una celda");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna celda inventada deja datos");
	await host.update(hintUpdate(roomId, [cells[0], cells[2]]));
	assert.equal((await host.get(paths(roomId).hint)).cell1, cells[2], "las celdas de la palabra sí entran");
});

test("la pista se escribe una sola vez y no se puede cambiar", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	const cells = wordCells(round);
	await host.update(hintUpdate(roomId, [cells[0], cells[2]]));
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(hintUpdate(roomId, [cells[1], cells[3]])), "una segunda pista");
	await denied(() => host.update({ [`${paths(roomId).hint}/cell0`]: cells[1] }), "una celda cambiada");
	await denied(() => host.update({ [`${paths(roomId).hint}/cell2`]: cells[3] }), "una tercera celda");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la pista publicada queda fija");
});

test("sólo el anfitrión dueño y autorizado publica la pista", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const other = await openHost({ subject: "jla-demo-otro" });
	t.after(() => other.close());
	const intruder = await openSession({ kind: "google", subject: "jla-demo-intruso" });
	t.after(() => intruder.close());
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	const cells = wordCells(round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.update(hintUpdate(roomId, [cells[0], cells[2]])), "la pista del jugador");
	await denied(() => viewer.update(hintUpdate(roomId, [cells[0], cells[2]])), "la pista de la pantalla");
	await denied(() => other.update(hintUpdate(roomId, [cells[0], cells[2]])), "la pista de otro anfitrión");
	await denied(() => intruder.update(hintUpdate(roomId, [cells[0], cells[2]])), "la pista de una cuenta fuera de la lista");
	await denied(() => other.update({ [`${paths(roomId).hint}/at`]: SERVER_TIMESTAMP }), "la marca ajena de la pista");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna pista ajena deja datos");
});

test("la pista no reabre los intentos ni cambia el puntaje de la ronda", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 2 });
	const [fast, late] = roster;
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	const answerKey = round.private.answerKeys[0];
	await fast.update(attemptUpdate(roomId, fast.uid, answerKey));
	await fast.update(receiptUpdate(roomId, fast.uid, answerKey));
	const credited = await host.get(`${paths(roomId).receipts}/${fast.uid}`);
	await moveClockToFinalSeconds(roomId, { durationMs: 30_000, elapsedMs: 25_000 });
	await host.update(hintUpdate(roomId, wordCells(round).slice(0, 2)));
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => late.update(attemptUpdate(roomId, late.uid, answerKey)), "un intento después del cierre");
	await denied(() => late.update(receiptUpdate(roomId, late.uid, answerKey)), "un comprobante después del cierre");
	await denied(() => fast.update(receiptUpdate(roomId, fast.uid, answerKey)), "un comprobante repetido");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la pista no abre la ronda terminada");
	assert.equal((await ownerGet(`${paths(roomId).receipts}/${fast.uid}`)).receivedAt, credited.receivedAt, "lo ya acreditado no se toca");
});
