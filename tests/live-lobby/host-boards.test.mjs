// Tablero guardado en la cuenta del anfitrión (T6f/S23-S24): `hostBoards/<uid>` guarda el
// último tablero aprobado, con las palabras y la dificultad para el resumen, y una marca de
// tiempo del servidor. Sólo el anfitrión Google de la lista blanca, dueño de ese UID, lo lee
// y lo escribe; se sobrescribe en cada aprobación, está acotado como el tablero de la sala y
// el fin de partida no lo borra (S12: es el único dato de juego persistente, unos pocos KB).
//
// Cada negativa comprueba además que el estado guardado no cambió (hash del nodo), y el
// sembrado usa el bypass del dueño del emulador: lo que se mide es el veredicto del servidor.

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";

import { prepareBoardArtifact } from "../../src/live/lobby/board.js";
import { hostBoardsPath } from "../../src/live/lobby/paths.js";
import { buildHostBoardUpdate, buildRoomDeleteUpdate } from "../../src/live/lobby/updates.js";
import {
	ROOM_TTL_MS,
	approvedSetup,
	closeAllSessions,
	createRoomFor,
	openHost,
	openSession,
	ownerGet,
	ownerSet,
	resetDatabase,
	snapshotHash,
} from "./helpers.mjs";

const GOOGLE = { kind: "google" };

after(async () => {
	await closeAllSessions();
});

beforeEach(async () => {
	await resetDatabase();
});

function recordFor(uid, setup = approvedSetup()) {
	const payload = buildHostBoardUpdate({ uid, setup });
	return { payload, record: payload[hostBoardsPath(uid)] };
}

/** Realtime Database devuelve los mapas densos como arreglos: se comparan por clave. */
function canonical(value) {
	if (value && typeof value === "object") {
		return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, canonical(child)]));
	}
	return value;
}

test("el anfitrión autorizado guarda su último tablero y lo sobrescribe en cada aprobación", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const setup = approvedSetup();
	const prepared = prepareBoardArtifact(setup);
	assert.equal(prepared.ok, true);
	const { payload, record } = recordFor(host.uid, setup);

	await host.update(payload);
	const stored = await ownerGet(hostBoardsPath(host.uid));
	assert.equal(stored.schema, "jla.live.host-board.v1");
	assert.equal(stored.size, 12, "S19: el tablero guardado es de 12 × 12");
	assert.equal(stored.wordCount, 10);
	assert.equal(stored.grid, prepared.board.grid);
	assert.equal(stored.seed, prepared.board.seed);
	assert.equal(stored.difficulty, "facil");
	assert.equal(Object.keys(stored.placements).length, 10);
	assert.equal(stored.words.length, 10, "las palabras viajan para el resumen del anfitrión");
	assert.match(stored.words[0].text, /^[^<>]{1,12}$/u);
	assert.ok(Math.abs(stored.updatedAt - Date.now()) < 60_000, "updatedAt lo pone el servidor");
	assert.ok(JSON.stringify(stored).length < 8_000, "el registro entero ocupa unos pocos KB");
	assert.deepEqual(canonical(stored.placements), canonical(record.placements));

	// Una segunda aprobación reemplaza el registro: nunca hay dos tableros por anfitrión.
	await host.update(buildHostBoardUpdate({ uid: host.uid, setup: approvedSetup("dificil") }));
	const overwritten = await ownerGet(hostBoardsPath(host.uid));
	assert.equal(overwritten.difficulty, "dificil");
	assert.notEqual(overwritten.grid, stored.grid, "la aprobación nueva reemplaza la cuadrícula anterior");
	assert.deepEqual(Object.keys(await ownerGet("hostBoards")), [host.uid], "un solo registro por anfitrión");
});

test("otro anfitrión, un jugador, una pantalla y un Google sin lista no lo leen ni lo escriben", async (t) => {
	const host = await openHost();
	const other = await openHost({ subject: "jla-demo-host-b" });
	const player = await openSession();
	const screen = await openSession();
	const outsider = await openSession({ ...GOOGLE, subject: "google-sin-lista" });
	t.after(async () => {
		await host.close();
		await other.close();
		await player.close();
		await screen.close();
		await outsider.close();
	});

	await host.update(recordFor(host.uid).payload);
	const before = snapshotHash(await ownerGet(hostBoardsPath(host.uid)));
	assert.ok(before.length > 0);

	// Cada uno con su propio payload válido: la negativa es de propiedad, no de forma.
	// El otro anfitrión está en la lista, así que su propio registro sí entra: lo que no puede
	// es leer ni escribir el de esta cuenta.
	const intruders = [
		["otro anfitrión", other, false, host.uid],
		["jugador anónimo", player, true, host.uid],
		["pantalla pública", screen, true, host.uid],
		["Google sin lista", outsider, true, host.uid],
	];
	for (const [label, session, ownDenied, targetUid] of intruders) {
		await assert.rejects(
			() => session.get(hostBoardsPath(targetUid)),
			(error) => error.code === "PERMISSION_DENIED",
			`${label}: leer el tablero ajeno se rechaza`,
		);
		await assert.rejects(
			() => session.update(recordFor(targetUid).payload),
			(error) => error.code === "PERMISSION_DENIED",
			`${label}: escribir el tablero ajeno se rechaza`,
		);
		if (ownDenied) {
			await assert.rejects(
				() => session.update(recordFor(session.uid).payload),
				(error) => error.code === "PERMISSION_DENIED",
				`${label}: ni siquiera su propio registro si no es anfitrión de la lista`,
			);
		}
		await assert.rejects(
			() => session.get("hostBoards"),
			(error) => error.code === "PERMISSION_DENIED",
			`${label}: el nodo raíz no se puede listar`,
		);
	}
	assert.equal(snapshotHash(await ownerGet(hostBoardsPath(host.uid))), before, "ninguna negativa cambió el tablero guardado");
	assert.equal(snapshotHash(await ownerGet("hostBoards")), snapshotHash({ [host.uid]: await ownerGet(hostBoardsPath(host.uid)) }), "no apareció otro registro");
});

test("el segundo anfitrión autorizado es dueño de su propio tablero y sólo de ese", async (t) => {
	const first = await openHost();
	const second = await openHost({ subject: "jla-demo-host-b" });
	t.after(async () => {
		await first.close();
		await second.close();
	});
	await first.update(recordFor(first.uid).payload);
	await second.update(recordFor(second.uid, approvedSetup("medio")).payload);
	assert.equal((await ownerGet(hostBoardsPath(first.uid))).difficulty, "facil");
	assert.equal((await ownerGet(hostBoardsPath(second.uid))).difficulty, "medio");
	await assert.rejects(() => second.get(hostBoardsPath(first.uid)), (error) => error.code === "PERMISSION_DENIED");
});

test("un tablero inválido o de 20 × 20 no se guarda y deja intacto el anterior", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	const { payload, record } = recordFor(host.uid);
	await host.update(payload);
	const before = snapshotHash(await ownerGet(hostBoardsPath(host.uid)));

	const cases = [
		["tamaño 20 × 20", { ...record, size: 20, grid: "A".repeat(400) }],
		["cuadrícula de 143 letras", { ...record, grid: "A".repeat(143) }],
		["cuadrícula de 145 letras", { ...record, grid: "A".repeat(145) }],
		["dificultad inventada", { ...record, difficulty: "imposible" }],
		["palabra de 13 letras", { ...record, words: { ...record.words, 0: { ...record.words[0], text: "TRECE_LETRAS!" } } }],
		["nueve palabras", { ...record, words: Object.fromEntries(Object.entries(record.words).filter(([key]) => key !== "9")) }],
		["nueve ubicaciones", { ...record, placements: Object.fromEntries(Object.entries(record.placements).filter(([key]) => key !== "9")) }],
		[
			"ubicación fuera del tablero",
			{ ...record, placements: { ...record.placements, 0: { ...record.placements[0], start: { row: 12, col: 0 } } } },
		],
		["marca de tiempo del cliente", { ...record, updatedAt: Date.now() - 1_000 }],
		["campo extra gigante", { ...record, words: { ...record.words, 0: { ...record.words[0], extra: "x".repeat(5_000) } } }],
		["esquema desconocido", { ...record, schema: "jla.live.board.v1" }],
	];
	for (const [label, forged] of cases) {
		await assert.rejects(
			() => host.update({ [hostBoardsPath(host.uid)]: forged }),
			(error) => error.code === "PERMISSION_DENIED",
			label,
		);
		assert.equal(
			snapshotHash(await ownerGet(hostBoardsPath(host.uid))),
			before,
			`${label}: el tablero guardado queda intacto`,
		);
	}

	// En una cuenta vacía tampoco entra un tablero a medias.
	await ownerSet(hostBoardsPath(host.uid), null);
	await assert.rejects(
		() => host.update({ [hostBoardsPath(host.uid)]: { ...record, grid: "A".repeat(400), size: 20 } }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	assert.equal(await ownerGet(hostBoardsPath(host.uid)), null, "no queda un registro a medio guardar");
});

test("el anfitrión no borra su tablero guardado y el fin de partida tampoco lo toca", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	await host.update(recordFor(host.uid).payload);
	const before = snapshotHash(await ownerGet(hostBoardsPath(host.uid)));

	await assert.rejects(() => host.remove(hostBoardsPath(host.uid)), (error) => error.code === "PERMISSION_DENIED");
	await assert.rejects(() => host.set(hostBoardsPath(host.uid), null), (error) => error.code === "PERMISSION_DENIED");

	const room = await createRoomFor(host);
	await host.update(buildRoomDeleteUpdate({ hostUid: host.uid, roomId: room.roomId, code: room.code }));
	assert.equal(await ownerGet(`rooms/${room.roomId}`), null, "el fin de partida sí borra la sala");
	assert.equal(await ownerGet(`hostRooms/${host.uid}/${room.roomId}`), null);
	assert.equal(snapshotHash(await ownerGet(hostBoardsPath(host.uid))), before, "S12: el tablero de la cuenta sobrevive al fin de partida");
	assert.equal(ROOM_TTL_MS, 86_400_000);
});

test("un registro guardado por el dueño con forma ajena no se puede completar por partes", async (t) => {
	const host = await openHost();
	t.after(() => host.close());
	// Sembrado por el dueño: un registro incompleto que nunca llegó por las reglas.
	await ownerSet(hostBoardsPath(host.uid), { schema: "jla.live.board.v1", grid: "A".repeat(400) });
	const before = snapshotHash(await ownerGet(hostBoardsPath(host.uid)));
	await assert.rejects(
		() => host.update({ [`${hostBoardsPath(host.uid)}/updatedAt`]: { ".sv": "timestamp" } }),
		(error) => error.code === "PERMISSION_DENIED",
	);
	await assert.rejects(
		() => host.set(`${hostBoardsPath(host.uid)}/grid`, "A".repeat(144)),
		(error) => error.code === "PERMISSION_DENIED",
	);
	assert.equal(snapshotHash(await ownerGet(hostBoardsPath(host.uid))), before);
});
