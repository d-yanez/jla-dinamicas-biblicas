// S27: la ronda no termina cuando alguien acierta. Varios jugadores pueden encontrar la misma
// palabra mientras quede tiempo (o hasta que el anfitrión cierre) y cada uno suma según el reloj
// del servidor (S18). Para que el anfitrión y la pantalla pública lo muestren sin leer
// comprobantes, el anfitrión dueño escribe un solo entero en `round/public/found`: cuántos la
// encontraron, nunca quién ni con qué respuesta.
//
// Los payloads se escriben acá con rutas literales, no con los constructores del cliente: lo
// que se prueba es la regla del servidor, incluso si el cliente mintiera.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { prepareRound, scoreReceipt, cumulativeScores } from "../../src/live/round/model.js";
import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import { buildJoinUpdate, buildRoundArchiveUpdate } from "../../src/live/lobby/updates.js";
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
		found: `rooms/${roomId}/round/public/found`,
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

/** Apertura real de la ronda, con la solución privada y sus celdas. */
function openUpdate(roomId, round) {
	const places = paths(roomId);
	const update = {};
	for (const [field, value] of Object.entries(round.public)) update[`${places.public}/${field}`] = value;
	update[`${places.public}/openedAt`] = SERVER_TIMESTAMP;
	update[`${places.private}/answer0`] = round.private.answerKeys[0];
	update[`${places.private}/answer1`] = round.private.answerKeys.at(-1);
	for (const [index, cell] of round.private.cells.entries()) update[`${places.private}/cell${index}`] = cell;
	update[`rooms/${roomId}/usedWords/${round.public.target}`] = true;
	return update;
}

async function openRound(host, roomId, round) {
	if ((await ownerGet(`rooms/${roomId}/meta/locked`)) !== true) await host.set(`rooms/${roomId}/meta/locked`, true);
	await host.update(openUpdate(roomId, round));
	return host.get(paths(roomId).public);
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

async function answerCorrectly(player, roomId, answerKey) {
	await player.update(attemptUpdate(roomId, player.uid, answerKey));
	await player.update(receiptUpdate(roomId, player.uid, answerKey));
}

test("el anfitrión publica cuántos la encontraron y lo ven el jugador y la pantalla", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	assert.equal(round.ok, true);
	await openRound(host, roomId, round);
	assert.equal(await player.get(paths(roomId).found), null, "al abrir todavía no hay nadie");

	await host.set(paths(roomId).found, 1);
	assert.equal(await player.get(paths(roomId).found), 1, "el jugador lee sólo el número");
	assert.equal(await viewer.get(paths(roomId).found), 1, "la pantalla pública también");
	const publicRound = await player.get(paths(roomId).public);
	assert.equal(publicRound.found, 1);
	assert.equal(Object.keys(publicRound).some((key) => key === "receipts" || key === "private"), false, "el nodo público no expone comprobantes ni solución");
	assert.equal(JSON.stringify(publicRound).includes(player.uid), false, "ningún UID viaja en la ronda pública");
	await denied(() => player.get(paths(roomId).receipts), "los comprobantes de la sala");
	await denied(() => viewer.get(paths(roomId).receipts), "los comprobantes en la pantalla");

	await host.set(paths(roomId).found, 2);
	assert.equal(await viewer.get(paths(roomId).found), 2, "el contador crece mientras la ronda sigue abierta");
});

test("sólo el anfitrión dueño y autorizado escribe el contador", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const other = await openHost({ subject: "jla-demo-otro" });
	t.after(() => other.close());
	const intruder = await openSession({ kind: "google", subject: "jla-demo-intruso" });
	t.after(() => intruder.close());
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.set(paths(roomId).found, 1), "el contador del jugador");
	await denied(() => viewer.set(paths(roomId).found, 1), "el contador de la pantalla");
	await denied(() => other.set(paths(roomId).found, 1), "el contador de otro anfitrión");
	await denied(() => intruder.set(paths(roomId).found, 1), "el contador de una cuenta fuera de la lista");
	await denied(() => player.set(`rooms/${roomId}/round/public/found/uid`, "x"), "un hijo inventado del contador");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ningún contador ajeno deja datos");
	await host.set(paths(roomId).found, 1);
	assert.equal(await ownerGet(paths(roomId).found), 1, "el dueño sí escribe");
});

test("el contador no baja, no pasa de 30 y es un entero", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 600_000 });
	await openRound(host, roomId, round);
	await host.set(paths(roomId).found, 2);
	// Escribir el mismo número otra vez es idempotente: la regla no deja bajar, no prohíbe repetir.
	await host.set(paths(roomId).found, 2);
	assert.equal(await ownerGet(paths(roomId).found), 2);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.set(paths(roomId).found, 1), "un contador que baja");
	await denied(() => host.set(paths(roomId).found, 31), "un contador de 31");
	await denied(() => host.set(paths(roomId).found, 2.5), "un contador con decimales");
	await denied(() => host.set(paths(roomId).found, "3"), "un contador con texto");
	await denied(() => host.set(paths(roomId).found, -1), "un contador negativo");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ningún valor inválido deja datos");
	await host.set(paths(roomId).found, 3);
	assert.equal(await ownerGet(paths(roomId).found), 3, "un valor mayor sí entra");
	await host.set(paths(roomId).found, 30);
	assert.equal(await ownerGet(paths(roomId).found), 30, "30 es el tope del cupo");
});

test("el contador sólo se escribe con la ronda abierta", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	const beforeOpen = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.set(paths(roomId).found, 1), "un contador sin ronda");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), beforeOpen, "sin ronda no hay contador");

	await openRound(host, roomId, round);
	await host.set(paths(roomId).found, 1);
	// Ronda cerrada por el anfitrión: el contador se congela con lo que había.
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);
	const closed = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.set(paths(roomId).found, 2), "un contador con la ronda cerrada");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), closed, "ni un valor mayor entra tras el cierre");

	// Ronda pasada por reloj del servidor: tampoco se escribe.
	await ownerSet(`rooms/${roomId}/round/public/closedAt`, null);
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - 40_000);
	const expired = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.set(paths(roomId).found, 2), "un contador después del tiempo");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), expired, "el reloj vencido cierra el contador");
});

test("la ronda con contador se archiva y se borra entera", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	await answerCorrectly(player, roomId, round.private.answerKeys[0]);
	await host.set(paths(roomId).found, 1);
	// La ronda entera no se puede leer: el archivo se arma con su parte pública y los
	// comprobantes, que son lo único que el anfitrión lee.
	const stored = await host.get(paths(roomId).public);
	const receipts = await host.get(paths(roomId).receipts);
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);
	const ended = { target: stored.target, openedAt: stored.openedAt, durationMs: stored.durationMs };
	// El archivo borra la ronda viva —contador incluido— en la misma escritura.
	await host.update(buildRoundArchiveUpdate({ roomId, index: 0, round: ended, receipts }));
	assert.equal(await ownerGet(paths(roomId).round), null, "la ronda y su contador desaparecen");
	assert.equal((await ownerGet(`${paths(roomId).receipts}/${player.uid}`)), null, "los comprobantes viven en el archivo");
	assert.equal(typeof (await ownerGet(`rooms/${roomId}/rounds/0/receipts/${player.uid}`)), "number", "el archivo guarda la marca del servidor");
});

test("dos jugadores encuentran la misma palabra en la misma ronda y ambos suman", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 2 });
	const [fast, late] = roster;
	const round = prepareRound({ board, wordId: setup.words[1].id, durationMs: 30_000 });
	await openRound(host, roomId, round);
	const answerKey = round.private.answerKeys[0];
	const opened = await host.get(paths(roomId).public);

	// El primero acierta y su comprobante queda acreditado.
	await answerCorrectly(fast, roomId, answerKey);
	const fastReceipt = await host.get(`${paths(roomId).receipts}/${fast.uid}`);
	assert.equal(fastReceipt.uid, fast.uid);
	assert.equal(typeof fastReceipt.receivedAt, "number", "la marca la pone el servidor");
	// La ronda sigue abierta: nadie la cerró y el reloj todavía no venció.
	const stillOpen = await late.get(paths(roomId).public);
	assert.equal(stillOpen.closedAt, undefined, "un acierto no cierra la ronda");

	// Cuatro segundos después el segundo jugador también la encuentra.
	await new Promise((done) => setTimeout(done, 4_000));
	await answerCorrectly(late, roomId, answerKey);
	const lateReceipt = await host.get(`${paths(roomId).receipts}/${late.uid}`);
	assert.equal(lateReceipt.uid, late.uid);
	assert.notEqual(lateReceipt.receivedAt, fastReceipt.receivedAt, "cada comprobante conserva su hora");

	// S18: cada uno suma con su propio tiempo restante; el que llegó después suma menos.
	const fastScore = scoreReceipt({ openedAt: opened.openedAt, durationMs: opened.durationMs }, fastReceipt.receivedAt);
	const lateScore = scoreReceipt({ openedAt: opened.openedAt, durationMs: opened.durationMs }, lateReceipt.receivedAt);
	assert.equal(fastScore.ok, true);
	assert.equal(lateScore.ok, true);
	assert.ok(fastScore.score > lateScore.score, `el que acierta antes suma más (${fastScore.score} > ${lateScore.score})`);
	assert.ok(lateScore.score > 0, "el segundo también recibe puntos, no cero");

	// El archivo de la ronda acredita a los dos, sin perder a nadie.
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);
	const receipts = await host.get(paths(roomId).receipts);
	const ended = { target: opened.target, openedAt: opened.openedAt, durationMs: opened.durationMs };
	await host.update(buildRoundArchiveUpdate({ roomId, index: 0, round: ended, receipts }));
	const archives = await ownerGet(`rooms/${roomId}/rounds`);
	const totals = cumulativeScores(archives);
	assert.equal(totals.length, 2, "el ranking acumulado tiene dos jugadores");
	assert.deepEqual(totals.map((row) => row.uid).sort(), [fast.uid, late.uid].sort());
	for (const row of totals) {
		const expected = row.uid === fast.uid ? fastScore.score : lateScore.score;
		assert.equal(row.score, expected, "cada acumulado es el puntaje de su comprobante");
	}
});
