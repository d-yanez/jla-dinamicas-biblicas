// Solución revelada (T6b/S15): el anfitrión dueño publica la ubicación de la palabra que
// acaba de terminar y todos la ven. El servidor decide: sólo el anfitrión de la lista, sólo
// después del cierre (reloj del servidor o `closedAt`), y sólo el valor de la solución privada.
//
// Los payloads se escriben acá con rutas literales, no con los constructores del cliente:
// lo que se prueba es la regla del servidor, incluso si el cliente mintiera.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { prepareRound } from "../../src/live/round/model.js";
import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import { buildJoinUpdate } from "../../src/live/lobby/updates.js";
import {
	approvedSetup,
	claimRoom,
	closeAllSessions,
	createRoomFor,
	joinAsViewer,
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

const ARCHIVE_SCHEMA = "jla.live.round-archive.v1";

async function denied(operation) {
	const error = await operation().then(() => null, (reason) => normalizeDenial(reason));
	assert.equal(error?.code, "PERMISSION_DENIED");
}

function paths(roomId) {
	return {
		round: `rooms/${roomId}/round`,
		public: `rooms/${roomId}/round/public`,
		private: `rooms/${roomId}/round/private`,
		reveal: `rooms/${roomId}/round/reveal`,
		attempts: `rooms/${roomId}/round/attempts`,
		receipts: `rooms/${roomId}/round/receipts`,
		rounds: `rooms/${roomId}/rounds`,
		usedWords: `rooms/${roomId}/usedWords`,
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

function openUpdate(roomId, round) {
	const places = paths(roomId);
	const update = {};
	for (const [field, value] of Object.entries(round.public)) update[`${places.public}/${field}`] = value;
	update[`${places.public}/openedAt`] = SERVER_TIMESTAMP;
	update[`${places.private}/answer0`] = round.private.answerKeys[0];
	update[`${places.private}/answer1`] = round.private.answerKeys.at(-1);
	update[`${places.usedWords}/${round.public.target}`] = true;
	return update;
}

/** La revelación que escribe el cliente: la clave privada y el reloj del servidor. */
function revealUpdate(roomId, answerKey) {
	return {
		[`${paths(roomId).reveal}/answer`]: answerKey,
		[`${paths(roomId).reveal}/at`]: SERVER_TIMESTAMP,
	};
}

function archiveUpdate(roomId, index, archived, receipts, reveal) {
	const base = `rooms/${roomId}/rounds/${index}`;
	const update = {
		[`${base}/schema`]: ARCHIVE_SCHEMA,
		[`${base}/target`]: archived.target,
		[`${base}/openedAt`]: archived.openedAt,
		[`${base}/durationMs`]: archived.durationMs,
	};
	for (const [uid, receivedAt] of Object.entries(receipts ?? {})) update[`${base}/receipts/${uid}`] = receivedAt;
	if (reveal) {
		update[`${base}/reveal/answer`] = reveal.answer;
		update[`${base}/reveal/at`] = reveal.at;
	}
	update[paths(roomId).round] = null;
	return update;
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

async function openRound(host, roomId, round) {
	if ((await ownerGet(`rooms/${roomId}/meta/locked`)) !== true) await host.set(`rooms/${roomId}/meta/locked`, true);
	await host.update(openUpdate(roomId, round));
	return host.get(paths(roomId).public);
}

async function answer(player, roomId, answerKey) {
	await player.update(attemptUpdate(roomId, player.uid, answerKey));
	await player.update(receiptUpdate(roomId, player.uid, answerKey));
	return player.get(`${paths(roomId).receipts}/${player.uid}`);
}

async function closeRound(host, roomId) {
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);
	return host.get(paths(roomId).public);
}

test("el anfitrión revela la solución después del cierre y la ven el jugador y la pantalla", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const round = prepareRound({ board, wordId: setup.words[0].id });
	assert.equal(round.ok, true);
	await openRound(host, roomId, round);
	await answer(player, roomId, round.private.answerKeys[0]);
	await closeRound(host, roomId);

	// Antes de revelar, la ubicación simplemente no existe para nadie (el nodo está vacío).
	assert.equal(await player.get(paths(roomId).reveal), null);
	assert.equal(await viewer.get(paths(roomId).reveal), null);

	const answerKey = round.private.answerKeys[0];
	await host.update(revealUpdate(roomId, answerKey));
	const stored = await host.get(paths(roomId).reveal);
	assert.equal(stored.answer, answerKey);
	assert.equal(typeof stored.at, "number", "la marca la pone el servidor");

	for (const [label, session] of [["jugador", player], ["pantalla", viewer]]) {
		const seen = await session.get(paths(roomId).reveal);
		assert.equal(seen.answer, answerKey, `${label} ve la ubicación revelada`);
		assert.equal(round.private.answerKeys.includes(seen.answer), true, "es la misma ubicación privada del servidor");
	}
	await denied(() => player.get(paths(roomId).private));
	await denied(() => viewer.get(paths(roomId).private));
});

test("la solución no se revela antes de que la ronda termine", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[0].id, durationMs: 600_000 });
	await openRound(host, roomId, round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(revealUpdate(roomId, round.private.answerKeys[0])));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "una revelación temprana no deja datos");
});

test("la solución se revela cuando vence el reloj del servidor, sin cierre del anfitrión", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[0].id, durationMs: 600_000 });
	await openRound(host, roomId, round);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(revealUpdate(roomId, round.private.answerKeys[0])));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);

	// Reloj del servidor vencido: la ronda abrió hace más que su duración (semilla del dueño).
	await ownerSet(`rooms/${roomId}/round/public/openedAt`, Date.now() - 700_000);
	await host.update(revealUpdate(roomId, round.private.answerKeys.at(-1)));
	assert.equal((await host.get(paths(roomId).reveal)).answer, round.private.answerKeys.at(-1));
});

test("una revelación que no coincide con la solución privada se rechaza", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	await closeRound(host, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	for (const invented of ["r19c19-r19c0", "r0c0-r0c1", ""]) {
		await denied(() => host.update(revealUpdate(roomId, invented)));
	}
	await denied(() => host.update({ [`${paths(roomId).reveal}/answer`]: round.private.answerKeys[0] }), "media revelación no basta");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna revelación falsa deja datos");
	await host.update(revealUpdate(roomId, round.private.answerKeys[0]));
	assert.equal((await host.get(paths(roomId).reveal)).answer, round.private.answerKeys[0], "la verdadera sí entra");
});

test("sólo el anfitrión dueño y autorizado escribe la revelación", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const other = await openHost({ subject: "jla-demo-otro" });
	t.after(() => other.close());
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	await closeRound(host, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.update(revealUpdate(roomId, round.private.answerKeys[0])));
	await denied(() => viewer.update(revealUpdate(roomId, round.private.answerKeys[0])));
	await denied(() => other.update(revealUpdate(roomId, round.private.answerKeys[0])));
	await denied(() => other.update({ [`${paths(roomId).reveal}/at`]: SERVER_TIMESTAMP }));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna escritura ajena deja datos");
});

test("la revelación se escribe una sola vez y no se puede cambiar", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	await closeRound(host, roomId);
	await host.update(revealUpdate(roomId, round.private.answerKeys[0]));
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(revealUpdate(roomId, round.private.answerKeys.at(-1))));
	await denied(() => host.update({ [`${paths(roomId).reveal}/answer`]: round.private.answerKeys.at(-1) }));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la revelación publicada queda fija");
});

test("revelar no reabre los intentos ni los comprobantes de la ronda terminada", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 2 });
	const [fast, late] = roster;
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	const credited = await answer(fast, roomId, round.private.answerKeys[0]);
	await closeRound(host, roomId);
	await host.update(revealUpdate(roomId, round.private.answerKeys[0]));

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => late.update(attemptUpdate(roomId, late.uid, round.private.answerKeys[0])));
	await denied(() => late.update(receiptUpdate(roomId, late.uid, round.private.answerKeys[0])));
	await denied(() => fast.update(receiptUpdate(roomId, fast.uid, round.private.answerKeys[0])));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "un comprobante tardío no entra con la revelación");
	assert.equal((await ownerGet(`${paths(roomId).receipts}/${fast.uid}`)).receivedAt, credited.receivedAt, "lo ya acreditado no se toca");
});

test("la revelación sobrevive al archivo y sigue legible para jugadores y pantalla", async (t) => {
	const { host, roomId, board, setup, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const [player] = roster;
	const [viewer] = screens;
	const outsider = await openSession();
	t.after(() => outsider.close());
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	const receipt = await answer(player, roomId, round.private.answerKeys[0]);
	const closed = await closeRound(host, roomId);
	await host.update(revealUpdate(roomId, round.private.answerKeys[0]));
	const reveal = await host.get(paths(roomId).reveal);

	await host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt }, reveal));
	const archived = await ownerGet(`rooms/${roomId}/rounds/0`);
	assert.equal(archived.reveal.answer, reveal.answer, "el archivo copia la revelación publicada");
	assert.equal(archived.reveal.at, reveal.at);
	assert.equal(await ownerGet(paths(roomId).round), null, "la ronda viva se borra entera, con su revelación");

	for (const [label, session] of [["jugador", player], ["pantalla", viewer]]) {
		const rounds = await session.get(paths(roomId).rounds);
		assert.equal(rounds["0"].reveal.answer, reveal.answer, `${label} sigue viendo la revelación archivada`);
	}
	await denied(() => outsider.get(paths(roomId).rounds));
});

test("el archivo no admite una revelación inventada ni cambiada", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const round = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, round);
	const receipt = await answer(player, roomId, round.private.answerKeys[0]);
	const closed = await closeRound(host, roomId);
	const receipts = { [player.uid]: receipt.receivedAt };

	// Sin revelación previa, el archivo no puede inventar una.
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(archiveUpdate(roomId, 0, closed, receipts, { answer: round.private.answerKeys[0], at: Date.now() })));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "una revelación archivada inventada no deja datos");

	await host.update(revealUpdate(roomId, round.private.answerKeys[0]));
	const reveal = await host.get(paths(roomId).reveal);
	const withReveal = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(archiveUpdate(roomId, 0, closed, receipts, { ...reveal, answer: round.private.answerKeys.at(-1) })));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), withReveal, "el archivo copia exactamente lo revelado");

	await host.update(archiveUpdate(roomId, 0, closed, receipts, reveal));
	const archived = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.update(archiveUpdate(roomId, 1, closed, receipts, reveal)));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), archived, "un participante no escribe el archivo");
});
