// Rondas seguidas por sala (T5b/S13): archivo por ronda, tope de diez, una palabra por ronda,
// ranking acumulado legible por los participantes y ningún comprobante inventado.
//
// Los payloads se escriben acá con rutas literales, no con los constructores del cliente:
// lo que se prueba es la regla del servidor, incluido el caso en que el cliente mienta.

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
	normalizeDenial,
	openHost,
	openSession,
	ownerGet,
	resetDatabase,
	snapshotHash,
} from "./helpers.mjs";

after(closeAllSessions);
beforeEach(resetDatabase);

const MAX_ROUNDS = 10;
const ARCHIVE_SCHEMA = "jla.live.round-archive.v1";

async function denied(operation) {
	const error = await operation().then(() => null, (reason) => normalizeDenial(reason));
	assert.equal(error?.code, "PERMISSION_DENIED");
}

async function fixture(t, { players = 0 } = {}) {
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
	const words = Object.values(board.placements).map((placement) => placement.wordId);
	return { host, roomId, board, setup, roster, words };
}

const paths = (roomId) => ({
	round: `rooms/${roomId}/round`,
	public: `rooms/${roomId}/round/public`,
	private: `rooms/${roomId}/round/private`,
	attempts: `rooms/${roomId}/round/attempts`,
	receipts: `rooms/${roomId}/round/receipts`,
	rounds: `rooms/${roomId}/rounds`,
	usedWords: `rooms/${roomId}/usedWords`,
});

/** Apertura de ronda: lo mismo que escribirá el cliente, incluida la palabra usada. */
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

/** Archivo de una ronda: copia exacta de lo que el servidor ya validó y borra la ronda viva. */
function archiveUpdate(roomId, index, archived, receipts, { deleteRound = true } = {}) {
	const base = `rooms/${roomId}/rounds/${index}`;
	const update = {
		[`${base}/schema`]: ARCHIVE_SCHEMA,
		[`${base}/target`]: archived.target,
		[`${base}/openedAt`]: archived.openedAt,
		[`${base}/durationMs`]: archived.durationMs,
	};
	for (const [uid, receivedAt] of Object.entries(receipts ?? {})) update[`${base}/receipts/${uid}`] = receivedAt;
	if (deleteRound) update[paths(roomId).round] = null;
	return update;
}

async function openRound(host, roomId, round) {
	const locked = await ownerGet(`rooms/${roomId}/meta/locked`);
	if (locked !== true) await host.set(`rooms/${roomId}/meta/locked`, true);
	await host.update(openUpdate(roomId, round));
	return host.get(paths(roomId).public);
}

/** Cierra la ronda viva (fin temprano del anfitrión) y devuelve su comprobante propio. */
async function closeRound(host, roomId) {
	await host.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP);
	return host.get(paths(roomId).public);
}

async function answer(player, roomId, answerKey) {
	await player.update(attemptUpdate(roomId, player.uid, answerKey));
	await player.update(receiptUpdate(roomId, player.uid, answerKey));
	return player.get(`${paths(roomId).receipts}/${player.uid}`);
}

test("una sala acepta la segunda ronda sólo después de archivar la primera", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const first = prepareRound({ board, wordId: setup.words[0].id });
	assert.equal(first.ok, true);
	const opened = await openRound(host, roomId, first);
	const receipt = await answer(player, roomId, first.private.answerKeys[0]);
	assert.equal(typeof receipt.receivedAt, "number");

	const beforeArchive = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(archiveUpdate(roomId, 0, opened, { [player.uid]: receipt.receivedAt }, { deleteRound: false })));
	await denied(() => host.set(paths(roomId).round, null));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), beforeArchive, "sin cerrar la ronda no se toca nada");

	const closed = await closeRound(host, roomId);
	await host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt }));
	const archived = await host.get(`rooms/${roomId}/rounds/0`);
	assert.equal(archived.schema, ARCHIVE_SCHEMA);
	assert.equal(archived.target, first.public.target);
	assert.equal(archived.openedAt, closed.openedAt);
	assert.equal(archived.durationMs, closed.durationMs);
	assert.equal(archived.receipts[player.uid], receipt.receivedAt, "el archivo copia la marca de tiempo del servidor");
	assert.equal(JSON.stringify(archived).includes("answer"), false, "el archivo no guarda soluciones");
	assert.equal(archived.reveal, undefined, "sin revelación del anfitrión el archivo no guarda la ubicación (S15)");
	assert.equal(await ownerGet(paths(roomId).round), null, "la ronda viva se borra al archivar");

	const second = prepareRound({ board, wordId: setup.words[1].id });
	await openRound(host, roomId, second);
	const secondReceipt = await answer(player, roomId, second.private.answerKeys[0]);
	assert.equal(typeof secondReceipt.receivedAt, "number", "el jugador vuelve a responder en la segunda ronda");
	assert.equal(await ownerGet(`rooms/${roomId}/rounds/0/receipts/${player.uid}`), receipt.receivedAt, "el archivo no se pisa");
});

test("la segunda ronda no se abre mientras la primera sigue viva, aunque haya terminado", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const first = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, first);
	const second = prepareRound({ board, wordId: setup.words[1].id });

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(openUpdate(roomId, second)));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la ronda viva no se reemplaza");
	await closeRound(host, roomId);
	await denied(() => host.update(openUpdate(roomId, second)));
	assert.equal((await ownerGet(`${paths(roomId).public}`)).target, first.public.target, "la ronda terminada sigue siendo la única");
});

test("el cierre temprano corta los comprobantes sin borrar los ya acreditados", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const first = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, first);
	const credited = await answer(player, roomId, first.private.answerKeys[0]);
	await closeRound(host, roomId);
	const afterClose = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.update(attemptUpdate(roomId, player.uid, first.private.answerKeys[0])));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), afterClose);
	assert.equal((await ownerGet(`${paths(roomId).receipts}/${player.uid}`)).receivedAt, credited.receivedAt);
});

test("el archivo no admite comprobantes ni tiempos inventados", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const first = prepareRound({ board, wordId: setup.words[0].id });
	const opened = await openRound(host, roomId, first);
	const receipt = await answer(player, roomId, first.private.answerKeys[0]);
	const closed = await closeRound(host, roomId);

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt - 5000 })));
	await denied(() => host.update(archiveUpdate(roomId, 0, { ...closed, openedAt: closed.openedAt - 5000 }, { [player.uid]: receipt.receivedAt })));
	await denied(() => host.update(archiveUpdate(roomId, 0, { ...closed, durationMs: 1000 }, { [player.uid]: receipt.receivedAt })));
	await denied(() => host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt, "inventado-uid": receipt.receivedAt })));
	await denied(() => host.update(archiveUpdate(roomId, MAX_ROUNDS, closed, { [player.uid]: receipt.receivedAt })));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna copia falsa deja datos");

	// El archivo copiado de verdad sí se acepta, y una vez creado no se reescribe.
	await host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt }));
	const archived = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(archiveUpdate(roomId, 0, { ...closed, target: "ZZ" }, { [player.uid]: receipt.receivedAt }, { deleteRound: false })));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), archived, "el índice archivado no se pisa");
	assert.equal(opened.openedAt, closed.openedAt);
});

test("cada palabra se usa una sola vez por sala y no hay una ronda once", async (t) => {
	const { host, roomId, board, words } = await fixture(t);
	assert.equal(words.length, MAX_ROUNDS, "el tablero aprobado tiene diez palabras");

	for (const [index, wordId] of words.entries()) {
		const round = prepareRound({ board, wordId });
		assert.equal(round.ok, true);
		const opened = await openRound(host, roomId, round);
		const closed = await closeRound(host, roomId);
		await host.update(archiveUpdate(roomId, index, closed, {}));
		assert.equal(opened.target, round.public.target);
	}
	assert.equal(Object.keys(await ownerGet(`rooms/${roomId}/rounds`)).length, MAX_ROUNDS);
	assert.equal((await ownerGet(paths(roomId).usedWords))[prepareRound({ board, wordId: words[0] }).public.target], true);

	const repeated = prepareRound({ board, wordId: words[0] });
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(openUpdate(roomId, repeated)));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la palabra repetida no se acepta");

	const extra = { ...repeated, public: { ...repeated.public, target: "ZZ" } };
	await denied(() => host.update(openUpdate(roomId, extra)));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la ronda once no entra por el tope de diez");
});

test("sólo el anfitrión dueño cierra, archiva y marca la palabra usada", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const other = await openHost({ subject: "jla-demo-otro" });
	t.after(() => other.close());

	const first = prepareRound({ board, wordId: setup.words[0].id });
	const opened = await openRound(host, roomId, first);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => player.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP));
	await denied(() => other.set(`${paths(roomId).public}/closedAt`, SERVER_TIMESTAMP));
	await denied(() => player.set(paths(roomId).round, null));
	await denied(() => player.update(archiveUpdate(roomId, 0, opened, {})));
	await denied(() => other.update(archiveUpdate(roomId, 0, opened, {})));
	await denied(() => player.set(`${paths(roomId).usedWords}/${first.public.target}`, true));
	await denied(() => player.set(`${paths(roomId).round}/public/target`, "ZZ"));
	await denied(() => player.set(`${paths(roomId).round}/receipts/otro-uid/uid`, "otro-uid"));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "ninguna escritura ajena deja datos");
});

test("el ranking acumulado es legible por jugador y pantalla, nunca por ajenos", async (t) => {
	const { host, roomId, board, setup, roster } = await fixture(t, { players: 1 });
	const [player] = roster;
	const viewer = await openSession();
	t.after(() => viewer.close());
	await claimRoom(viewer.uid, roomId);
	await viewer.update({
		[`rooms/${roomId}/viewerSlots/0/uid`]: viewer.uid,
		[`rooms/${roomId}/viewers/${viewer.uid}/uid`]: viewer.uid,
		[`rooms/${roomId}/viewers/${viewer.uid}/slot`]: "0",
		[`rooms/${roomId}/viewers/${viewer.uid}/since`]: SERVER_TIMESTAMP,
		[`rooms/${roomId}/viewers/${viewer.uid}/role`]: "viewer",
		[`rooms/${roomId}/viewers/${viewer.uid}/schema`]: "jla.live.viewer.v1",
	});

	const first = prepareRound({ board, wordId: setup.words[0].id });
	await openRound(host, roomId, first);
	const receipt = await answer(player, roomId, first.private.answerKeys[0]);
	await closeRound(host, roomId);
	const closed = await host.get(paths(roomId).public);
	await host.update(archiveUpdate(roomId, 0, closed, { [player.uid]: receipt.receivedAt }));

	const forPlayer = await player.get(paths(roomId).rounds);
	assert.equal(forPlayer["0"].receipts[player.uid], receipt.receivedAt);
	assert.equal(JSON.stringify(forPlayer).includes("answer"), false, "el ranking no expone soluciones");
	assert.equal((await viewer.get(paths(roomId).rounds))["0"].target, first.public.target);
	await denied(() => player.get(paths(roomId).private));
	await denied(() => player.get(`rooms/${roomId}/board`));
	await denied(() => viewer.get(paths(roomId).receipts));

	const outsider = await openSession();
	t.after(() => outsider.close());
	await denied(() => outsider.get(paths(roomId).rounds));
	await denied(() => outsider.set(`rooms/${roomId}/rounds/0/receipts/${outsider.uid}`, 1));
});

test("la sala borrada se lleva también el archivo de rondas y las palabras usadas", async (t) => {
	const { host, roomId, board, setup } = await fixture(t);
	const first = prepareRound({ board, wordId: setup.words[0].id });
	const opened = await openRound(host, roomId, first);
	await closeRound(host, roomId);
	await host.update(archiveUpdate(roomId, 0, opened, {}));
	assert.equal((await ownerGet(`rooms/${roomId}/rounds/0`)).target, first.public.target);
	assert.equal((await ownerGet(paths(roomId).usedWords))[first.public.target], true);
	// El borrado entero de la sala sigue siendo una sola escritura del anfitrión (T2b/S12).
	const { buildRoomDeleteUpdate } = await import("../../src/live/lobby/updates.js");
	const code = await ownerGet(`rooms/${roomId}/meta/code`);
	await host.update(buildRoomDeleteUpdate({ hostUid: host.uid, roomId, code }));
	assert.equal(await ownerGet(`rooms/${roomId}`), null, "el archivo y las palabras usadas se borran con la sala");
});
