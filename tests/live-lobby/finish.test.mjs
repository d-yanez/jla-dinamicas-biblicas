// «Finalizar juego» (T6g/S25): el anfitrión dueño pasa la sala de LOBBY a FINISHED cuando
// no hay ronda viva. Es un camino de ida: después no se abre otra ronda, no entra nadie y
// no se vuelve atrás; sólo queda borrar la partida entera.
//
// Los payloads usan rutas literales: lo que se prueba es la regla del servidor.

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
	viewerPayload,
} from "./helpers.mjs";

after(closeAllSessions);
beforeEach(resetDatabase);

async function denied(operation) {
	const error = await operation().then(() => null, (reason) => normalizeDenial(reason));
	assert.equal(error?.code, "PERMISSION_DENIED");
}

function finishUpdate(roomId) {
	return {
		[`rooms/${roomId}/meta/status`]: "FINISHED",
		[`rooms/${roomId}/meta/locked`]: true,
	};
}

function openUpdate(roomId, round) {
	const update = {};
	for (const [field, value] of Object.entries(round.public)) update[`rooms/${roomId}/round/public/${field}`] = value;
	update[`rooms/${roomId}/round/public/openedAt`] = SERVER_TIMESTAMP;
	update[`rooms/${roomId}/round/private/answer0`] = round.private.answerKeys[0];
	update[`rooms/${roomId}/round/private/answer1`] = round.private.answerKeys.at(-1);
	update[`rooms/${roomId}/usedWords/${round.public.target}`] = true;
	return update;
}

async function fixture(t, { players = 0, viewers = 0 } = {}) {
	const host = await openHost();
	t.after(() => host.close());
	const setup = approvedSetup();
	const { roomId, board, code } = await createRoomFor(host, { setup });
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
	return { host, roomId, board, code, setup, roster, screens };
}

test("el anfitrión dueño finaliza el juego sin ronda viva y la sala queda cerrada a nuevas rondas", async (t) => {
	const { host, roomId, board, setup } = await fixture(t, { players: 1 });
	await host.update(finishUpdate(roomId));
	assert.equal(await ownerGet(`rooms/${roomId}/meta/status`), "FINISHED");
	assert.equal(await ownerGet(`rooms/${roomId}/meta/locked`), true);

	const round = prepareRound({ board, wordId: setup.words[0].id });
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(openUpdate(roomId, round)));
	await denied(() => host.set(`rooms/${roomId}/meta/status`, "LOBBY"));
	await denied(() => host.set(`rooms/${roomId}/meta/status`, "GAME_CANCELLED"));
	await denied(() => host.set(`rooms/${roomId}/meta/locked`, false));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before, "nada cambia después de finalizar");
});

test("después de finalizar no entra ningún jugador nuevo", async (t) => {
	const { host, roomId } = await fixture(t);
	await host.update(finishUpdate(roomId));
	const latecomer = await openSession();
	t.after(() => latecomer.close());
	await claimRoom(latecomer.uid, roomId);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => latecomer.update(buildJoinUpdate({ roomId, uid: latecomer.uid, seat: 0, alias: "Tarde", avatar: "dove" })));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("no se finaliza con una ronda viva: primero se cierra y se archiva", async (t) => {
	const { host, roomId, board, setup } = await fixture(t, { players: 1 });
	await host.set(`rooms/${roomId}/meta/locked`, true);
	await host.update(openUpdate(roomId, prepareRound({ board, wordId: setup.words[0].id })));
	await host.set(`rooms/${roomId}/round/public/closedAt`, SERVER_TIMESTAMP);
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	await denied(() => host.update(finishUpdate(roomId)));
	await denied(() => host.set(`rooms/${roomId}/meta/status`, "FINISHED"));
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("jugador, pantalla pública y otro anfitrión autorizado no pueden finalizar", async (t) => {
	const { roomId, roster, screens } = await fixture(t, { players: 1, viewers: 1 });
	const other = await openHost({ subject: "jla-demo-other-host" });
	t.after(() => other.close());
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
	for (const session of [roster[0], screens[0], other]) {
		await denied(() => session.update(finishUpdate(roomId)));
		await denied(() => session.set(`rooms/${roomId}/meta/status`, "FINISHED"));
	}
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
});

test("una sala cancelada no pasa a finalizada", async (t) => {
	const { host, roomId } = await fixture(t);
	await host.set(`rooms/${roomId}/meta/status`, "GAME_CANCELLED");
	await denied(() => host.set(`rooms/${roomId}/meta/status`, "FINISHED"));
	assert.equal(await ownerGet(`rooms/${roomId}/meta/status`), "GAME_CANCELLED");
});

test("después de finalizar, el dueño borra sala, código e índice de una vez", async (t) => {
	const { host, roomId, code } = await fixture(t, { players: 1 });
	await host.update(finishUpdate(roomId));
	await host.update({
		[`rooms/${roomId}`]: null,
		[`roomCodes/${code}`]: null,
		[`hostRooms/${host.uid}/${roomId}`]: null,
	});
	assert.equal(await ownerGet(`rooms/${roomId}`), null);
	assert.equal(await ownerGet(`roomCodes/${code}`), null);
	assert.equal(await ownerGet(`hostRooms/${host.uid}/${roomId}`), null);
});
