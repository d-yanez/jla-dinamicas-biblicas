// Contrato público del lobby en vivo (T1). La T2 consume este módulo y nada más.
//
// Módulos puros (sin red, sin `window`, sin `localStorage`): los alias, las rutas, los
// códigos, el tablero y el estado derivado. El SDK real se carga de forma perezosa en
// `createLiveClient`. Hay dos modos: `emulator` (emuladores locales) y `publico` (sitio
// publicado, sólo con el interruptor de compilación encendido; hoy falla cerrado).

export {
	ALIAS_MAX_LENGTH,
	ALIAS_MIN_LENGTH,
	TITLE_MAX_LENGTH,
	normalizeAlias,
	validateAlias,
	validateAvatar,
	validateCode,
	validateJoinInput,
	validateTitle,
} from "./alias.js";
export { boardWordList, prepareBoardArtifact } from "./board.js";
export { buildDemoGoogleIdToken, createLiveClient, hostAllowlistMessage, resumeMembership } from "./client.js";
export { CODE_DIGITS, createCodeCandidates, generateRoomCode } from "./codes.js";
export {
	LIVE_DEMO_DATABASE_NAMESPACE,
	LIVE_DEMO_PROJECT_ID,
	LIVE_EMULATOR_CONFIG,
	LIVE_EMULATOR_PORTS,
	LIVE_LOOPBACK_HOSTS,
	LIVE_PAGES_BASE_PATH,
	LIVE_PAGES_ORIGIN,
	LIVE_PUBLIC_CONFIG,
	LIVE_PUBLIC_DATABASE_NAMESPACE,
	LIVE_PUBLIC_DISABLED_MESSAGE,
	LIVE_PUBLIC_ENABLED,
	LIVE_PUBLIC_PROJECT_ID,
	assertEmulatorConfig,
	assertLiveConfig,
	isLoopbackHostname,
	isPagesSite,
	resolveLiveConfig,
	resolveLiveMode,
	resolvePublicLiveConfig,
} from "./config.js";
export { LIVE_ERROR, LiveError, isPermissionDenied, toLiveError } from "./errors.js";
export { loadLiveFirebase, loadLiveQr } from "./firebase.js";
export {
	AVATAR_IDS,
	BAN_FIELDS,
	BOARD_FIELDS,
	CODE_ATTEMPT_COOLDOWN_MS,
	CODE_ATTEMPT_VALID_MS,
	CODE_COLLISION_RETRIES,
	CODE_FIELDS,
	HOST_ROOM_SWEEP_LIMIT,
	JOIN_ATTEMPTS,
	LIVE_SCHEMA,
	MEMBER_FIELDS,
	PRESENCE_CONNECTION_IDS,
	PRESENCE_FIELDS,
	PRESENCE_SLOTS,
	ROOM_FIELDS,
	ROOM_STATUS,
	ROOM_TTL_MS,
	SEAT_CAPACITY,
	SEAT_FIELDS,
	SERVER_TIMESTAMP,
	VIEWER_FIELDS,
	VIEWER_SLOTS,
	VIEWER_SLOT_IDS,
	allowlistPath,
	banPath,
	bansPath,
	boardPath,
	codeAttemptPath,
	connectionPath,
	hostRoomPath,
	hostRoomsPath,
	isCode,
	isConnectionId,
	isRoomId,
	isSeat,
	isUid,
	isViewerSlot,
	memberPath,
	membersPath,
	presenceConnectionsPath,
	presencePath,
	roomCodePath,
	roomMetaPath,
	roomPath,
	seatPath,
	seatsPath,
	viewerPath,
	viewerSlotPath,
	viewerSlotsPath,
	viewersPath,
} from "./paths.js";
export {
	availableSeats,
	buildJoinUrl,
	buildProjectorUrl,
	connectedMemberUids,
	countConnectedPlayers,
	deriveRoster,
	isRoomExpired,
	isRoomFull,
	joinBlockReason,
	reconnectBlockReason,
	roomExpiresAt,
	seatCandidates,
	summarizeLobby,
} from "./room-state.js";
export {
	buildCloseUpdate,
	buildCodeAttemptUpdate,
	buildHostRoomIndexUpdate,
	buildJoinUpdate,
	buildKickUpdate,
	buildLockUpdate,
	buildPresenceUpdate,
	buildReleaseViewerUpdate,
	buildRoomCreateUpdate,
	buildRoomDeleteUpdate,
	buildStaleCodeAttemptDeleteUpdate,
	buildViewerUpdate,
} from "./updates.js";
export { RANKING_CSV_COLUMNS, buildRankingCsv, normalizeRanking } from "./ranking.js";
export { createJoinQrDataUrl, createJoinQrSvg, joinUrlFor, projectorUrlFor, readQrFromImageData } from "./qr.js";
export { liveRoomLinks } from "./links.js";
export { lobbyCopy } from "./copy.js";
