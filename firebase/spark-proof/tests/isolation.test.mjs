import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
	FIREBASE_JSON_PATH,
	PACKAGE_DIR_PATH,
	PACKAGE_JSON_PATH,
	PROJECT_ID,
	RULES_PATH,
} from './helpers.mjs';

function readJson(path) {
	return JSON.parse(readFileSync(path, 'utf8'));
}

test('S10/S11: the suite runs only against the local emulators, with a demo project id', () => {
	assert.equal(PROJECT_ID.startsWith('demo-'), true);
	assert.equal(typeof process.env.FIREBASE_DATABASE_EMULATOR_HOST, 'string');

	const pkg = readJson(PACKAGE_JSON_PATH);
	assert.match(pkg.scripts.test, /firebase emulators:exec/);
	assert.match(pkg.scripts.test, /--only auth,database/);
	assert.match(pkg.scripts.test, new RegExp(`--project ${PROJECT_ID}`));
	assert.equal(pkg.dependencies, undefined);

	const firebaseJson = readJson(FIREBASE_JSON_PATH);
	assert.equal(firebaseJson.database.rules, 'database.rules.json');
	assert.equal(firebaseJson.emulators.database.host, '127.0.0.1');
	assert.equal(firebaseJson.emulators.auth.host, '127.0.0.1');
	assert.equal(Number.isInteger(firebaseJson.emulators.database.port), true);
	assert.equal(Number.isInteger(firebaseJson.emulators.auth.port), true);
	assert.equal(firebaseJson.emulators.ui.enabled, false);
	assert.equal(firebaseJson.emulators.singleProjectMode, true);
	assert.equal(firebaseJson.hosting, undefined);
	assert.equal(firebaseJson.functions, undefined);
	assert.equal(JSON.stringify(firebaseJson).includes('https://'), false);
	assert.equal(existsSync(join(PACKAGE_DIR_PATH, '.firebaserc')), false);
});

test('S4/S5: rules default to deny and one receipt per player and round is structurally enforced', () => {
	const rules = readJson(RULES_PATH).rules;
	assert.equal(rules['.read'], false);
	assert.equal(rules['.write'], false);
	assert.equal(rules.private['.write'], false);
	assert.equal(typeof rules.private['.read'], 'string');
	assert.equal(rules.private['.read'].includes("root.child('private/admin/uids')"), true);
	assert.match(rules.receipts['$roundId']['.read'], /private\/roles\/projectors/);
	assert.equal(rules.private['.read'].includes('projectors'), false);
	// The only shapes granted at the root are the explicit top-level nodes.
	assert.deepEqual(Object.keys(rules).sort(), ['.read', '.write', 'private', 'public', 'receipts']);

	// The receipt identity is $uid (not the answer key), so only one receipt can exist
	// per player and round. There is no write grant at the receipt node itself.
	const receiptNode = rules.receipts['$roundId']['$uid'];
	assert.equal(receiptNode['.write'], undefined);
	assert.deepEqual(Object.keys(receiptNode).sort(), [
		'.read',
		'.validate',
		'answerKey',
		'originalDurationMs',
		'receivedAt',
		'roundId',
		'schema',
		'segmentEndsAt',
		'uid',
	]);
	for (const leaf of ['uid', 'roundId', 'answerKey', 'receivedAt', 'segmentEndsAt', 'originalDurationMs', 'schema']) {
		assert.equal(typeof receiptNode[leaf]['.write'], 'string', `${leaf} must have its own write rule`);
	}

	const receiptValidation = receiptNode['.validate'];
	assert.match(receiptValidation, /private\/solutions/);
	assert.match(receiptValidation, /receivedAt'\)\.val\(\) === now/);
	assert.match(receiptValidation, /segmentEndsAt'\)\.val\(\) === root\.child\('public\/config'\)/);
	assert.match(receiptValidation, /originalDurationMs'\)\.val\(\) === root\.child\('public\/config'\)/);
	assert.match(receiptValidation, /hasChildren/);

	const receiptWrite = receiptNode.answerKey['.write'];
	assert.match(receiptWrite, /now < root\.child\('public\/config'\)/);
	assert.match(receiptWrite, /paused'\)\.val\(\) === false/);
	assert.match(receiptWrite, /!data\.exists\(\)/);

	const roundValidation = rules.public.config['$roundId']['.validate'];
	assert.match(roundValidation, /originalDurationMs/);
	assert.match(roundValidation, /closesAt/);
	assert.match(roundValidation, /paused/);
	assert.equal(roundValidation.includes("'points'"), false);
});
