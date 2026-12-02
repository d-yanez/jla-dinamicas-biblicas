# JLA V2 — Spark security feasibility proof (local partial prototype)

This package is a bounded, offline **partial prototype** that proves the Firebase
**Spark** Realtime Database rules and derived-scoring model can host the V2 answer
flow. It is not the full backend flow, not the game, not a deployment, and it is
never connected to a cloud project. It never enables billing, Cloud Functions, deploy
commands or production credentials. Everything runs against the local Firebase
Emulator Suite with the demo project `demo-jla-spark-proof`.

The classic JLA app is untouched by this package: no classic source, test or root
package file is edited here.

## The scoring contract this prototype implements

The product rule is the user's original scoring statement, quoted verbatim:

> Respuesta correcta: 500 puntos base. Bonificación por velocidad: hasta 500 puntos
> adicionales. Puntaje máximo por ronda: 1.000 puntos. Una sola respuesta correcta
> contabilizada por jugador y ronda.

```text
points = 500 + round(500 × clamp(segmentEndsAt − receivedAt, 0, originalDurationMs) / originalDurationMs)
```

Only one correct answer per player and round is counted. `scoreReceipt` and
`deriveScores` in `src/score.mjs` implement exactly this formula over trusted,
server-validated receipt fields. The client never writes a computed score.

## Model

```text
public/config/$roundId          { roundId, schema: jla.round.v2, originalDurationMs,
                                  opensAt, closesAt, paused }
                                read: anyone             write: admin allowlist only
private/admin/uids/$uid         read: admin allowlist      write: never by clients
private/roles/projectors/$uid   read: admin allowlist      write: never by clients
private/solutions/$roundId/$key { startCell, endCell, word }
                                read: admin allowlist      write: never by clients
receipts/$roundId/$uid          { uid, roundId, answerKey, receivedAt,
                                  segmentEndsAt, originalDurationMs, schema }
                                read: owner, admin, projector
                                write: own uid, per-leaf, create-only
```

The receipt identity is **the player**, not the answer key. A player therefore has at
most one receipt per round, which is what enforces "una sola respuesta correcta
contabilizada por jugador y ronda". The receipt node itself has **no write rule**:
only the seven named leaves are writable, so an unknown payload field cannot be stored
at all. RTDB rules cannot count children (`numChildren` does not exist), which is why
this leaf-only shape was chosen instead of validating an arbitrary object.

At acceptance the rules require, in the same atomic write:

- `receivedAt === now` (server time, from the server timestamp sentinel; the client
  cannot supply or backdate it);
- `segmentEndsAt === public/config/$roundId/closesAt` (the current segment end);
- `originalDurationMs === public/config/$roundId/originalDurationMs` (the fixed round
  duration);
- `answerKey` is a bounded `rFilaCColumna-rFilaCColumna` canonical key that exists in
  the private solution set;
- the round is open (`now >= opensAt`), strictly before its deadline (`now < closesAt`)
  and not paused;
- `uid` is the authenticated uid and each leaf is create-only (`!data.exists()`).

Because every leaf of a duplicate write already exists, a second answer for the same
player and round is rejected; two concurrent atomic writes converge to exactly one
receipt. The client helper `submitReceipt` (`src/receipts.mjs`) pre-reads and, on a
duplicate or a lost race, returns the already stored receipt without mutating it.

### Frozen snapshot and pause/resume

The score reads only the receipt, never the current config. A historical receipt keeps
the `receivedAt`, `segmentEndsAt` and `originalDurationMs` accepted at that moment, so a
later pause, resume, deadline or config edit cannot change an old score.

Pause/resume is an admin operation: on pause the round is marked `paused`; on resume the
admin writes a new active segment with `opensAt = serverNow` and
`closesAt = serverNow + remainingOnPause`, while `originalDurationMs` stays 30 000.
Paused time is therefore not consumed from the active budget. The expiry test performs
this pause/resume cycle and asserts that the pause duration is not deducted, that a
paused round rejects new receipts, and that a pre-pause receipt is byte-identical and
scores the same after resume.

The clamp is deliberate: a segment longer than the original duration caps at 1000 points
rather than exceeding the round maximum, and a receipt at/past the deadline maps to 500.

## Run it

Prerequisites already expected on this machine:

- Node 22 (verified with 22.23.4; `engines.node >= 20`).
- Java 17 for the database emulator (verified 17.0.17). Java is only used locally;
  nothing is upgraded globally.
- First run only: network access to download the emulator jar into
  `~/.cache/firebase/emulators` (outside this repository).

```bash
npm --prefix firebase/spark-proof install
npm --prefix firebase/spark-proof test
```

`test` is:

```bash
firebase emulators:exec --only auth,database --project demo-jla-spark-proof \
  "node --test tests/*.test.mjs"
```

That command starts the Auth emulator on `127.0.0.1:9299` and the Database emulator on
`127.0.0.1:9200` (explicit host/ports in `firebase.json`), runs every test, and shuts
them down. It needs no GCP credentials and makes no cloud calls: `demo-` project ids are
offline-only, the config contains no production URL, there is no `.firebaserc`, and the
hosting/functions sections are absent.

**What "Auth emulator" means here:** the isolated Auth emulator process is started by
`emulators:exec`, but the rules tests attach mock auth tokens through
`@firebase/rules-unit-testing`, not through real Google/phone/anonymous sign-in. Real
auth provider flows, token refresh and account linking are **not** exercised by this
prototype.

Unit-only (pure functions, no emulators):

```bash
npm --prefix firebase/spark-proof run test:unit
```

Manual emulator session (inspection only):

```bash
npm --prefix firebase/spark-proof run emulators
```

Versions are pinned exactly in `package.json` / `package-lock.json`
(`firebase-tools 14.27.0`, `firebase 12.19.0`,
`@firebase/rules-unit-testing 5.0.2`). `firebase-tools` 14 still supports Java 17;
the current 15.x line warns that it will require Java 21, so this package stays pinned
to 14 until the environment is upgraded deliberately.

## What this proof covers

| Spec | Evidence in this package |
| --- | --- |
| S1, S11 | Zero paid resources: demo-project emulators only, no Functions (Blaze), no deploy or billing surface. |
| S2 | 30 concurrent unique players succeed in one round. |
| S3 | Only `firebase/spark-proof/**` exists in this unit; classic source and tests are untouched. |
| S4 | Own-UID-only create-only receipts; no score/player/room/admin/config writes; private solutions and role tables unreadable; projector reads receipts but not solutions; roles come from a seeded DB allowlist, not client claims. |
| S5 | Receipt identity is (round, uid); one accepted placement is counted once; duplicate and concurrent writes converge to one receipt/score; `submitReceipt` is idempotent and non-mutating. |
| S6 | `receivedAt === now`; forged/missing/textual/backdated times and forged snapshot values are rejected; score uses only server-verified frozen fields and the advertised 500 + speed-bonus formula (exact 1000/750/500 unit tests; 30s round integration buckets). |
| S10 | `npm test` starts the isolated Auth + Database emulators. |
| S12 | A reconnect with the same uid sees the same receipt and score; retries return the stored receipt; no second answer is accepted. |
| S13 | Window/deadline (`now < closesAt`)/pause gating, duplicate convergence, reconnect and pause/resume arithmetic are tested; rejected writes leave stored data unchanged. |
| S14 | No clock polling: rules compare server `now`; the client never syncs a timer. |
| S16 | A subscribed device receives the admin pause change pushed by RTDB with no polling. |

S7–S9 and S15 belong to the separate mobile prototype unit and are not claimed here.

## Canonical placement and the alternative-occurrence tradeoff

A selection is normalized to the cell with the smaller row, then column:
`r{row}c{col}-r{row}c{col}`. A horizontal, vertical or diagonal swipe in **either**
direction produces the same canonical key, so either orientation maps to the same
receipt. The rules bound the key format (`r0..r19`, `c0..c19`) and require it to exist in
the private canonical solution set.

Tradeoff: if a word incidentally occurs twice in the grid, only the seeded canonical
pair is accepted; the second occurrence is rejected unless it is explicitly seeded as a
separate solution. "Find any occurrence" would require the client to submit word text
(which rules cannot verify) or a Cloud Function (which requires Blaze). This proof keeps
the check server-side and Spark-only.

## Explicitly not proved / remaining gaps

- **Not a full backend flow.** This is a rules-and-scoring prototype; the production
  round lifecycle, lobby, UI and classic integration are out of scope.
- **Invalid-request throttling is not implemented.** The rules count nothing and the
  receipt tree only stores accepted answers. Invalid or denied writes are not
  observable there, so a rejected-request limiter would need a separately accepted
  attempt log (itself a write path with its own abuse rules) and a rate policy. A
  frontend cooldown is not presented as security. This proof shows the write-side
  checks only; it does not claim that enforceable Spark-wide throttling is impossible.
- Code allocation and join abuse (who may join a round, invite codes, capacity).
- Admin authentication bootstrap, admin key custody and multi-tab/multi-admin
  conflict handling. The seeded allowlist is test setup; production bootstrap is open.
- The rules validate the frozen snapshot the admin publishes, but they cannot verify
  that the admin's resume arithmetic (`closesAt = serverNow + remainingOnPause`)
  preserved the paused budget. The expiry test proves the intended admin behavior;
  enforcing it server-side would need a trusted backend, not Spark rules.
- Automatic cleanup/retention of old rounds, receipts and attempt logs.
- Projection transport and leaderboard UI. Only the projector read grant and the pure
  derivation are proved.
- Production writing of server-frozen config times. Tests seed explicit absolute
  milliseconds; the trust boundary is that only the admin may write config, not how
  that write is produced.
- Auth provider flows, token refresh, alias storage/editing and account recovery.
- Mobile touch behavior, 20×20 usability and the mobile prototype (separate unit).
- Emulator speed jitter: the exact 1000/750/500 values are proved by pure formula
  tests; the 30 s integration test asserts the 1000 cap exactly, ~750 and ~500
  buckets, and equality with the formula derived from the stored receipt.
- Firebase Spark quotas (100 connections, 1 GB storage, 10 GB/month download) are not
  load-tested beyond 30 concurrent emulator clients.

## Test layout

- `tests/canonical.test.mjs` — canonical keys, either orientation, bounds, parsing.
- `tests/score.test.mjs` — exact 500 + speed-bonus formula, clamping, one-counted-
  answer dedupe, frozen-snapshot independence, deterministic ranking.
- `tests/isolation.test.mjs` — demo-only emulator wiring, default-deny structure,
  round-identity receipt namespace, strict deadline and projector separation.
- `tests/rules.test.mjs` — emulator rules proof: acceptance, server time, frozen
  snapshot, private reads, duplicate/concurrency, 30 players, reconnect, pause/resume,
  payload limits and pushed state updates.

- `tests/adversarial.mjs` — independent public-client regressions, imported by the
  rules test process to avoid concurrent resets of the same emulator namespace.
  Covers 118 denied operations with unchanged database hashes, 30 raw clients,
  eight same-UID clients racing two keys, frozen scoring snapshots, pushed pause,
  and the exact formula across all 30,001 millisecond values of a 30-second round.

The final integrated run of `npm --prefix firebase/spark-proof test`: **43 tests,
43 pass, 0 fail, 0 skipped, exit code 0**, against local Auth + Database emulators.
Independent verification also ran the original 37-test suite and six adversarial
cases in isolated scratch state. This approves only the bounded proof, not the
full V2 security model or production readiness.

The pinned Firebase CLI 14 emits a warning that CLI 15 will require Java 21;
this verified local environment remains on Java 17. No global tools were upgraded.
