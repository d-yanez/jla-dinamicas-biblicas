// Puerta del código: intento aceptado con reloj del servidor, enfriamiento de 2 s,
// validez corta, sin enumeración y sin borrado. Un código equivocado consume el intento.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { CODE_ATTEMPT_COOLDOWN_MS, CODE_ATTEMPT_VALID_MS } from "../../src/live/lobby/paths.js";
import { buildJoinUpdate } from "../../src/live/lobby/updates.js";
import {
	closeAllSessions,
	closeSessions,
	createRoomFor,
	liveOptions,
	loadFirebase,
	openHost,
	openPlayers,
	openSession,
	ownerGet,
	ownerSet,
	attemptCode,
	resetDatabase,
	ROOM_TTL_MS,
	snapshotHash,
} from "./helpers.mjs";

// Cierre garantizado: aunque una prueba falle, no quedan apps del SDK ni listeners
// abiertos que puedan mantener vivo el proceso de pruebas.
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

test("leer un código exige un intento aceptado para ese UID", async (t) => {
	const { code } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());

	await assert.rejects(() => player.get(`roomCodes/${code}`), (error) => error.code === "PERMISSION_DENIED");
	await attemptCode(player, code);
	const record = await player.get(`roomCodes/${code}`);
	assert.equal(typeof record.roomId, "string");
});

test("el enfriamiento de 2 s se aplica al intento anterior del servidor", async (t) => {
	const { code } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	await player.set(`codeAttempts/${player.uid}`, { ".sv": "timestamp" });
	const first = await ownerGet(`codeAttempts/${player.uid}`);
	assert.equal(typeof first, "number");

	await assert.rejects(() => player.set(`codeAttempts/${player.uid}`, { ".sv": "timestamp" }), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`codeAttempts/${player.uid}`), first, "el intento anterior queda intacto");
	assert.equal(CODE_ATTEMPT_COOLDOWN_MS, 2_000);

	// Pasado el enfriamiento, el siguiente intento se acepta.
	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - CODE_ATTEMPT_COOLDOWN_MS - 500);
	await player.set(`codeAttempts/${player.uid}`, { ".sv": "timestamp" });
	assert.ok((await ownerGet(`codeAttempts/${player.uid}`)) > first);
	assert.equal(typeof code, "string");
});

test("un timestamp falsificado, un borrado o un reinicio se rechazan", async (t) => {
	await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	await player.set(`codeAttempts/${player.uid}`, { ".sv": "timestamp" });
	const stored = await ownerGet(`codeAttempts/${player.uid}`);

	await assert.rejects(() => player.set(`codeAttempts/${player.uid}`, Date.now()), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.set(`codeAttempts/${player.uid}`, stored), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.remove(`codeAttempts/${player.uid}`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.set(`codeAttempts/${player.uid}`, 0), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`codeAttempts/${player.uid}`), stored);
});

test("el intento vence: uno viejo no habilita el código y uno fresco sí", async (t) => {
	const { code } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());

	await ownerSet(`codeClaims/${player.uid}`, code);
	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - CODE_ATTEMPT_VALID_MS - 1_000);
	await assert.rejects(() => player.get(`roomCodes/${code}`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(CODE_ATTEMPT_VALID_MS, 20_000);

	await ownerSet(`codeAttempts/${player.uid}`, Date.now() - 500);
	assert.equal(typeof (await player.get(`roomCodes/${code}`)).roomId, "string");
});

test("un código válido pero equivocado consume el intento y no toca butacas ni membresías", async (t) => {
	const { code, roomId } = await freshRoom(t);
	const [player] = await openPlayers(1);
	t.after(() => closeSessions([player]));
	const before = snapshotHash(await ownerGet(`rooms/${roomId}`));

	const { createLiveClient } = await import("../../src/live/lobby/client.js");
	const client = await createLiveClient({ ...liveOptions({ role: "player" }), firebase: loadFirebase() });
	t.after(() => client.dispose());
	await client.signInPlayer();

	// El cliente registra el intento y busca un código exacto que no existe.
	const wrong = code === "999999" ? "999998" : "999999";
	const failure = await client.joinRoom({ code: wrong, alias: "Ana", avatar: "dove" }).then(
		() => null,
		(error) => error,
	);
	assert.equal(failure?.code, "LIVE_CODE_NOT_FOUND");
	const attempt = await ownerGet(`codeAttempts/${client.uid()}`);
	assert.equal(typeof attempt, "number", "el intento aceptado quedó consumido");

	// Sin cambios persistidos en la sala (ni butacas, ni membresías, ni estado).
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
	// El segundo intento inmediato queda frenado por el enfriamiento.
	const again = await client.lookupCode(code).then(
		() => null,
		(error) => error,
	);
	assert.equal(again?.code, "LIVE_CODE_COOLDOWN");
});

test("no se puede enumerar el índice de códigos ni leer intentos ajenos", async (t) => {
	const { code } = await freshRoom(t);
	const [alice, bob] = await openPlayers(2);
	t.after(() => closeSessions([alice, bob]));
	await alice.set(`codeAttempts/${alice.uid}`, { ".sv": "timestamp" });

	await assert.rejects(() => alice.get("roomCodes"), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => alice.get("codeAttempts"), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => bob.get(`codeAttempts/${alice.uid}`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => alice.get(`roomCodes/${code.slice(0, 5)}`), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => alice.get("roomCodes/99999a"), (error) => error.code === "PERMISSION_DENIED");
});

test("el código de una sala vencida ya no resuelve", async (t) => {
	const { host } = await freshRoom(t);
	const { roomId: expiredRoom, code: expiredCode } = await createRoomFor(host);
	await ownerSet(`rooms/${expiredRoom}/meta/createdAt`, Date.now() - ROOM_TTL_MS - 1_000);

	const player = await openSession();
	t.after(() => player.close());
	await attemptCode(player, expiredCode);
	await assert.rejects(() => player.get(`roomCodes/${expiredCode}`), (error) => error.code === "PERMISSION_DENIED");
});

test("el enfriamiento es por UID: dos jugadores prueban a la vez sin estorbarse", async (t) => {
	const { code } = await freshRoom(t);
	const players = await openPlayers(2);
	t.after(() => closeSessions(players));
	const results = await Promise.all(players.map((player) => attemptCode(player, code)));
	assert.equal(results.length, 2);
	for (const player of players) {
		assert.equal(typeof (await player.get(`roomCodes/${code}`)).roomId, "string");
	}
});

test("un intento de código no autoriza leer otro código válido", async (t) => {
	const { host, code, roomId } = await freshRoom(t);
	const other = await createRoomFor(host);
	const player = await openSession();
	t.after(() => player.close());
	await attemptCode(player, code);
	assert.equal((await player.get(`roomCodes/${code}`)).roomId, roomId);
	const beforeAttempt = snapshotHash(await ownerGet(`codeAttempts/${player.uid}`));
	const beforeRoom = snapshotHash(await ownerGet(`rooms/${other.roomId}`));

	await assert.rejects(() => player.get(`roomCodes/${other.code}`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(snapshotHash(await ownerGet(`codeAttempts/${player.uid}`)), beforeAttempt);
	assert.equal(snapshotHash(await ownerGet(`rooms/${other.roomId}`)), beforeRoom);
});

test("un intento no autoriza metadatos de una sala distinta", async (t) => {
	const { host, code } = await freshRoom(t);
	const other = await createRoomFor(host);
	const player = await openSession();
	t.after(() => player.close());
	await attemptCode(player, code);
	assert.equal(typeof (await player.get(`roomCodes/${code}`)).roomId, "string");
	const beforeAttempt = snapshotHash(await ownerGet(`codeAttempts/${player.uid}`));
	const beforeRoom = snapshotHash(await ownerGet(`rooms/${other.roomId}`));

	await assert.rejects(() => player.get(`rooms/${other.roomId}/meta`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(snapshotHash(await ownerGet(`codeAttempts/${player.uid}`)), beforeAttempt);
	assert.equal(snapshotHash(await ownerGet(`rooms/${other.roomId}`)), beforeRoom);
});

test("conocer el ID de sala sin probar el código no permite reclamar una butaca", async (t) => {
	const { roomId } = await freshRoom(t);
	const player = await openSession();
	t.after(() => player.close());
	const beforeRoom = snapshotHash(await ownerGet(`rooms/${roomId}`));
	const update = buildJoinUpdate({ roomId, uid: player.uid, seat: 0, alias: "Ana", avatar: "dove" });

	await assert.rejects(() => player.update(update), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), beforeRoom);
	assert.equal(await ownerGet(`codeAttempts/${player.uid}`), null);
});

test("el código reclamado sólo se fija junto a un intento nuevo y no se cambia después", async (t) => {
	const { host, code } = await freshRoom(t);
	const other = await createRoomFor(host);
	const player = await openSession();
	t.after(() => player.close());

	await assert.rejects(() => player.set(`codeClaims/${player.uid}`, code), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`codeClaims/${player.uid}`), null);
	await attemptCode(player, code);
	await assert.rejects(() => player.set(`codeClaims/${player.uid}`, other.code), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.set(`codeClaims/${player.uid}`, "12a456"), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => player.remove(`codeClaims/${player.uid}`), (error) => error.code === "PERMISSION_DENIED");
	assert.equal(await ownerGet(`codeClaims/${player.uid}`), code);
	assert.equal(typeof (await player.get(`roomCodes/${code}`)).roomId, "string");
	await assert.rejects(() => player.get(`roomCodes/${other.code}`), (error) => error.code === "PERMISSION_DENIED");
});
