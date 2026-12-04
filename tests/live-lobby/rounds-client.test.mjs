// Rondas seguidas con el cliente real del lobby (T5b/S13): abrir, cerrar, archivar y sumar.
//
// El servidor sigue siendo la autoridad (reglas en `rounds-multi.test.mjs`); acá se prueba el
// contrato que consume la pantalla: tope de diez, palabra no repetida, ranking acumulado y
// negativas con código estable sin escribir datos.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { createLiveClient } from "../../src/live/lobby/client.js";
import { LIVE_ERROR } from "../../src/live/lobby/errors.js";
import { MAX_ROUNDS_PER_ROOM } from "../../src/live/lobby/paths.js";
import { buildCumulativeRanking } from "../../src/live/lobby/ranking.js";
import {
	approvedSetup,
	closeAllSessions,
	liveOptions,
	loadFirebase,
	ownerGet,
	resetDatabase,
	seedAllowlist,
	snapshotHash,
} from "./helpers.mjs";

after(closeAllSessions);
beforeEach(resetDatabase);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function hostClient(t) {
	const client = await createLiveClient({ ...liveOptions({ role: "admin" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInHost({ subject: "jla-demo-host" });
	await seedAllowlist(client.uid());
	return client;
}

async function playerClient(t) {
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();
	return client;
}

/** Primera lectura de una suscripción: es la misma ruta que usa la pantalla. */
function readOnce(client, subscribe) {
	return new Promise((resolve, reject) => {
		let stop;
		const timer = setTimeout(() => { stop?.(); reject(new Error("Timeout esperando el ranking acumulado.")); }, 8_000);
		stop = subscribe((value) => {
			clearTimeout(timer);
			stop();
			resolve(value ?? {});
		}, (error) => {
			clearTimeout(timer);
			stop();
			reject(error);
		});
	});
}

function parseSelection(key) {
	const match = /^r(\d+)c(\d+)-r(\d+)c(\d+)$/u.exec(key);
	assert.ok(match, `clave de respuesta válida: ${key}`);
	return {
		start: { row: Number(match[1]), col: Number(match[2]) },
		end: { row: Number(match[3]), col: Number(match[4]) },
	};
}

test("dos rondas seguidas: el acumulado suma los comprobantes del servidor", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala de dos rondas", setup: approvedSetup() });
	const ana = await playerClient(t);
	await ana.joinRoom({ code, alias: "Ana", avatar: "dove" });

	const words = await host.listRoundWords(roomId);
	assert.equal(words.length, MAX_ROUNDS_PER_ROOM);
	assert.ok(words.every((word) => word.used === false), "al empezar no hay palabras usadas");

	const first = await host.startRound(roomId, { wordId: words[0].wordId, durationMs: 30_000 });
	assert.equal(typeof first.openedAt, "number");
	assert.equal(first.durationMs, 30_000);
	const answer1 = parseSelection((await ownerGet(`rooms/${roomId}/round/private`)).answer0);
	const submitted1 = await ana.submitAnswer(roomId, answer1.start, answer1.end);
	assert.equal(submitted1.accepted, true);
	const score1 = host.roundScore(first, submitted1.receipt).score;
	assert.ok(score1 >= 100 && score1 <= 1000, `puntaje del servidor en rango (S18: 100 a 1000): ${score1}`);

	// Con la ronda viva no se puede archivar ni abrir otra palabra, y nada cambia.
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await assert.rejects(host.startRound(roomId, { wordId: words[1].wordId, durationMs: 30_000 }), { code: LIVE_ERROR.roundStillOpen });
	await assert.rejects(host.archiveRound(roomId), { code: LIVE_ERROR.roundStillOpen });
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);

	await host.closeRound(roomId);
	const archived = await host.archiveRound(roomId);
	assert.equal(archived.index, 0);
	assert.equal(archived.receipts, 1);
	const afterArchive = await readOnce(host, (onValue, onError) => host.subscribeRoundArchives(roomId, onValue, onError));
	assert.equal(afterArchive["0"].target, first.target);
	assert.equal(afterArchive["0"].receipts[ana.uid()], submitted1.receipt.receivedAt);

	// La palabra repetida se rechaza antes de tocar la sala.
	await assert.rejects(host.startRound(roomId, { wordId: words[0].wordId, durationMs: 30_000 }), { code: LIVE_ERROR.wordAlreadyUsed });
	const remaining = await host.listRoundWords(roomId);
	assert.equal(remaining[0].used, true);
	assert.equal(remaining[1].used, false);

	const second = await host.startRound(roomId, { wordId: words[1].wordId, durationMs: 30_000 });
	await sleep(1_100); // Enfriamiento de un intento por segundo y por identidad (servidor).
	const answer2 = parseSelection((await ownerGet(`rooms/${roomId}/round/private`)).answer1);
	const submitted2 = await ana.submitAnswer(roomId, answer2.start, answer2.end);
	assert.equal(submitted2.accepted, true);
	assert.notEqual(submitted2.receipt.receivedAt, submitted1.receipt.receivedAt, "es un comprobante nuevo, de la segunda ronda");
	const score2 = host.roundScore(second, submitted2.receipt).score;

	await host.closeRound(roomId);
	assert.equal((await host.archiveRound(roomId)).index, 1);
	const archives = await readOnce(ana, (onValue, onError) => ana.subscribeRoundArchives(roomId, onValue, onError));
	assert.deepEqual(Object.keys(archives).sort(), ["0", "1"], "el jugador ve las dos rondas archivadas");
	assert.equal(Object.keys(archives["1"].receipts).length, 1);

	const ranking = buildCumulativeRanking({
		archives,
		roster: [{ uid: ana.uid(), alias: "Ana" }, { uid: "sin-comprobantes", alias: "Beto" }],
	});
	assert.deepEqual(ranking.map((row) => [row.position, row.alias, row.score, row.rounds]), [
		[1, "Ana", score1 + score2, 2],
		[2, "Beto", 0, 0],
	]);
	assert.equal(JSON.stringify(archives).includes("answer"), false, "el ranking no expone soluciones");
});

test("la sala se detiene a las diez rondas y no reabre una palabra jugada", async (t) => {
	const host = await hostClient(t);
	const { roomId } = await host.createRoom({ title: "Sala de diez rondas", setup: approvedSetup() });
	const words = await host.listRoundWords(roomId);
	assert.equal(words.length, MAX_ROUNDS_PER_ROOM);

	for (const [index, word] of words.entries()) {
		await host.startRound(roomId, { wordId: word.wordId, durationMs: 30_000 });
		await host.closeRound(roomId);
		const archived = await host.archiveRound(roomId);
		assert.equal(archived.index, index, `la ronda ${index + 1} se archiva en su índice`);
	}
	const archives = await readOnce(host, (onValue, onError) => host.subscribeRoundArchives(roomId, onValue, onError));
	assert.equal(Object.keys(archives).length, MAX_ROUNDS_PER_ROOM);

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await assert.rejects(host.startRound(roomId, { wordId: words[1].wordId, durationMs: 30_000 }), { code: LIVE_ERROR.roundsExhausted });
	await assert.rejects(host.archiveRound(roomId), { code: LIVE_ERROR.noRound });
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "la negativa no escribe nada");
	assert.equal((await host.listRoundWords(roomId)).filter((word) => word.used === false).length, 0);
});

test("un jugador no archiva, no cierra la ronda ni cambia la palabra anunciada", async (t) => {
	const host = await hostClient(t);
	const { roomId, code } = await host.createRoom({ title: "Sala ajena", setup: approvedSetup() });
	const ana = await playerClient(t);
	await ana.joinRoom({ code, alias: "Ana", avatar: "dove" });
	const words = await host.listRoundWords(roomId);
	await host.startRound(roomId, { wordId: words[0].wordId, durationMs: 30_000 });

	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await assert.rejects(ana.archiveRound(roomId), { code: LIVE_ERROR.notHost });
	await assert.rejects(ana.closeRound(roomId), { code: LIVE_ERROR.notHost });
	await assert.rejects(ana.listRoundWords(roomId), { code: LIVE_ERROR.notHost });
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});
