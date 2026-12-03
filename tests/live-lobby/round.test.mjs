import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { prepareRound } from "../../src/live/round/model.js";
import { SERVER_TIMESTAMP } from "../../src/live/lobby/paths.js";
import { buildJoinUpdate } from "../../src/live/lobby/updates.js";
import { approvedSetup, closeAllSessions, createRoomFor, openHost, openSession, ownerGet, resetDatabase, snapshotHash, normalizeDenial, claimRoom } from "./helpers.mjs";

after(closeAllSessions);
beforeEach(resetDatabase);

async function denied(operation) {
  const error = await operation().then(() => null, (reason) => normalizeDenial(reason));
  assert.equal(error?.code, "PERMISSION_DENIED");
}

async function fixture(t) {
  const host = await openHost();
  t.after(() => host.close());
  const setup = approvedSetup();
  const { roomId, board } = await createRoomFor(host, { setup });
  const player = await openSession();
  t.after(() => player.close());
  await claimRoom(player.uid, roomId);
  await player.update(buildJoinUpdate({ roomId, uid: player.uid, seat: 0, alias: "Ana", avatar: "dove" }));
  return { host, player, roomId, board, setup };
}

test("host publishes only grid/announced word; private solution stays private", async (t) => {
  const { host, player, roomId, board, setup } = await fixture(t);
  const wordId = setup.words[0].id;
  const round = prepareRound({ board, wordId });
  assert.equal(round.ok, true);
  await host.set(`rooms/${roomId}/meta/locked`, true);
  const base = `rooms/${roomId}/round`;
  await host.update({
    ...Object.fromEntries(Object.entries(round.public).map(([key, value]) => [`${base}/public/${key}`, value])),
    [`${base}/public/openedAt`]: SERVER_TIMESTAMP,
    [`${base}/private/answer0`]: round.private.answerKeys[0],
    [`${base}/private/answer1`]: round.private.answerKeys.at(-1),
  });
  const publicRound = await player.get(`${base}/public`);
  assert.equal(publicRound.target, Object.values(board.placements).find((placement) => placement.wordId === wordId).normalized);
  assert.equal(publicRound.grid, board.grid);
  assert.equal(publicRound.durationMs, 60_000);
  assert.equal(typeof publicRound.openedAt, "number");
  assert.equal(JSON.stringify(publicRound).includes("answer"), false);
  await denied(() => player.get(`${base}/private`));
  await denied(() => player.get(`rooms/${roomId}/board`));
  const outsider = await openSession();
  t.after(() => outsider.close());
  await denied(() => outsider.get(`${base}/public`));
  await denied(() => outsider.get(`${base}/receipts`));
  const beforeOutsider = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => outsider.set(`${base}/attempts/${outsider.uid}/answerKey`, round.private.answerKeys[0]));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), beforeOutsider);
  await denied(() => player.set(`${base}/public/target`, "OTRA"));
  const lockedState = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => host.set(`rooms/${roomId}/meta/locked`, false));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), lockedState);

  const receipt = (answerKey) => ({
    [`${base}/receipts/${player.uid}/uid`]: player.uid,
    [`${base}/receipts/${player.uid}/answerKey`]: answerKey,
    [`${base}/receipts/${player.uid}/receivedAt`]: SERVER_TIMESTAMP,
    [`${base}/receipts/${player.uid}/schema`]: "jla.live.receipt.v1",
  });
  const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update(receipt("r9c9-r9c10")));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
  await player.update({
    [`${base}/attempts/${player.uid}/answerKey`]: round.private.answerKeys[0],
    [`${base}/attempts/${player.uid}/at`]: SERVER_TIMESTAMP,
    [`${base}/attempts/${player.uid}/schema`]: "jla.live.attempt.v1",
  });
  await player.update(receipt(round.private.answerKeys[0]));
  const accepted = await player.get(`${base}/receipts/${player.uid}`);
  assert.equal(accepted.answerKey, round.private.answerKeys[0]);
  assert.equal(accepted.uid, player.uid);
  assert.ok(accepted.receivedAt >= publicRound.openedAt);
  const once = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update(receipt(round.private.answerKeys[1])));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), once);
});

test("every valid guess consumes the server cooldown before any receipt", async (t) => {
  const { host, player, roomId, board, setup } = await fixture(t);
  const round = prepareRound({ board, wordId: setup.words[0].id });
  await host.set(`rooms/${roomId}/meta/locked`, true);
  const base = `rooms/${roomId}/round`;
  await host.update({
    ...Object.fromEntries(Object.entries(round.public).map(([field, value]) => [`${base}/public/${field}`, value])),
    [`${base}/public/openedAt`]: SERVER_TIMESTAMP,
    [`${base}/private/answer0`]: round.private.answerKeys[0],
    [`${base}/private/answer1`]: round.private.answerKeys.at(-1),
  });
  const attempt = (key) => ({
    [`${base}/attempts/${player.uid}/answerKey`]: key,
    [`${base}/attempts/${player.uid}/at`]: SERVER_TIMESTAMP,
    [`${base}/attempts/${player.uid}/schema`]: "jla.live.attempt.v1",
  });
  await player.update(attempt("r9c9-r9c10"));
  const first = await player.get(`${base}/attempts/${player.uid}`);
  assert.equal(first.answerKey, "r9c9-r9c10");
  const unchanged = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update(attempt(round.private.answerKeys[0])));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), unchanged);
  await denied(() => player.set(`${base}/receipts/${player.uid}/answerKey`, round.private.answerKeys[0]));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), unchanged);
});

test("concurrent guesses from one UID admit only one server attempt and one credited receipt", async (t) => {
  const { host, player, roomId, board, setup } = await fixture(t);
  const round = prepareRound({ board, wordId: setup.words[0].id });
  await host.set(`rooms/${roomId}/meta/locked`, true);
  const base = `rooms/${roomId}/round`;
  await host.update({
    ...Object.fromEntries(Object.entries(round.public).map(([field, value]) => [`${base}/public/${field}`, value])),
    [`${base}/public/openedAt`]: SERVER_TIMESTAMP,
    [`${base}/private/answer0`]: round.private.answerKeys[0],
    [`${base}/private/answer1`]: round.private.answerKeys.at(-1),
  });
  const attempt = {
    [`${base}/attempts/${player.uid}/answerKey`]: round.private.answerKeys[0],
    [`${base}/attempts/${player.uid}/at`]: SERVER_TIMESTAMP,
    [`${base}/attempts/${player.uid}/schema`]: "jla.live.attempt.v1",
  };
  const results = await Promise.allSettled([player.update(attempt), player.update(attempt)]);
  assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
  assert.equal(normalizeDenial(results.find((result) => result.status === "rejected").reason).code, "PERMISSION_DENIED");
  assert.equal((await player.get(`${base}/attempts/${player.uid}`)).answerKey, round.private.answerKeys[0]);
  const receipt = {
    [`${base}/receipts/${player.uid}/uid`]: player.uid,
    [`${base}/receipts/${player.uid}/answerKey`]: round.private.answerKeys[0],
    [`${base}/receipts/${player.uid}/receivedAt`]: SERVER_TIMESTAMP,
    [`${base}/receipts/${player.uid}/schema`]: "jla.live.receipt.v1",
  };
  await player.update(receipt);
  const once = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update(receipt));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), once);
});

test("server rejects a late or forged receipt without changing score data", async (t) => {
  const { host, player, roomId, board, setup } = await fixture(t);
  const round = prepareRound({ board, wordId: setup.words[0].id });
  await host.set(`rooms/${roomId}/meta/locked`, true);
  const base = `rooms/${roomId}/round`;
  await host.update({
    ...Object.fromEntries(Object.entries(round.public).map(([key, value]) => [`${base}/public/${key}`, value])),
    [`${base}/public/openedAt`]: SERVER_TIMESTAMP,
    [`${base}/private/answer0`]: round.private.answerKeys[0],
    [`${base}/private/answer1`]: round.private.answerKeys.at(-1),
  });
  const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update({
    [`${base}/receipts/${player.uid}/uid`]: player.uid,
    [`${base}/receipts/${player.uid}/answerKey`]: round.private.answerKeys[0],
    [`${base}/receipts/${player.uid}/receivedAt`]: 1,
    [`${base}/receipts/${player.uid}/schema`]: "jla.live.receipt.v1",
  }));
  await denied(() => player.set(`${base}/scores/${player.uid}`, 1000));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
  await (await import("./helpers.mjs")).ownerSet(`${base}/public/openedAt`, 1);
  const expired = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update({
    [`${base}/receipts/${player.uid}/uid`]: player.uid,
    [`${base}/receipts/${player.uid}/answerKey`]: round.private.answerKeys[0],
    [`${base}/receipts/${player.uid}/receivedAt`]: SERVER_TIMESTAMP,
    [`${base}/receipts/${player.uid}/schema`]: "jla.live.receipt.v1",
  }));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), expired);
});

test("non-host cannot start round; unrelated UID cannot claim a receipt", async (t) => {
  const { host, player, roomId, board, setup } = await fixture(t);
  const round = prepareRound({ board, wordId: setup.words[0].id });
  const base = `rooms/${roomId}/round`;
  const before = snapshotHash(await ownerGet(`rooms/${roomId}`));
  await denied(() => player.update({ [`${base}/public/schema`]: round.public.schema, [`${base}/public/openedAt`]: SERVER_TIMESTAMP }));
  await denied(() => player.update({ [`${base}/receipts/someone-else/uid`]: "someone-else" }));
  assert.equal(snapshotHash(await ownerGet(`rooms/${roomId}`)), before);
  assert.ok(host.uid);
});
