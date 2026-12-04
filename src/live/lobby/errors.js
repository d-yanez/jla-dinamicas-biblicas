// Errores del lobby: código estable para la UI y mensaje en castellano para la persona.

export const LIVE_ERROR = Object.freeze({
	productionDisabled: "LIVE_PRODUCTION_DISABLED",
	emulatorOnly: "LIVE_EMULATOR_ONLY",
	invalidAlias: "LIVE_INVALID_ALIAS",
	invalidAvatar: "LIVE_INVALID_AVATAR",
	invalidCode: "LIVE_INVALID_CODE",
	invalidTitle: "LIVE_INVALID_TITLE",
	noApprovedBoard: "LIVE_NO_APPROVED_BOARD",
	notSignedIn: "LIVE_NOT_SIGNED_IN",
	notHost: "LIVE_NOT_HOST",
	codeCooldown: "LIVE_CODE_COOLDOWN",
	codeNotFound: "LIVE_CODE_NOT_FOUND",
	roomLocked: "LIVE_ROOM_LOCKED",
	roomClosed: "LIVE_ROOM_CLOSED",
	roomExpired: "LIVE_ROOM_EXPIRED",
	roomFull: "LIVE_ROOM_FULL",
	viewerFull: "LIVE_VIEWER_FULL",
	roundStillOpen: "LIVE_ROUND_STILL_OPEN",
	roundsExhausted: "LIVE_ROUNDS_EXHAUSTED",
	wordAlreadyUsed: "LIVE_WORD_ALREADY_USED",
	noRound: "LIVE_NO_ROUND",
	banned: "LIVE_BANNED",
	permissionDenied: "LIVE_PERMISSION_DENIED",
	createFailed: "LIVE_ROOM_CREATE_FAILED",
	joinFailed: "LIVE_JOIN_FAILED",
	notAMember: "LIVE_NOT_A_MEMBER",
	unavailable: "LIVE_UNAVAILABLE",
});

export class LiveError extends Error {
	constructor(code, message, options = {}) {
		super(message, options);
		this.name = "LiveError";
		this.code = code;
		this.cause = options.cause;
	}
}

const PERMISSION_CODES = new Set(["PERMISSION_DENIED", "permission-denied", "permission_denied"]);

export function isPermissionDenied(error) {
	return PERMISSION_CODES.has(error?.code) || /permission[_ ]?denied/i.test(String(error?.message ?? ""));
}

export function isAuthError(error) {
	return typeof error?.code === "string" && error.code.startsWith("auth/");
}

/** Traduce lo que devuelve el SDK a un error del lobby, sin filtrar detalles internos. */
export function toLiveError(error, fallbackCode = LIVE_ERROR.unavailable, fallbackMessage = "No se pudo completar la operación con el lobby.") {
	if (error instanceof LiveError) return error;
	if (isPermissionDenied(error)) {
		return new LiveError(LIVE_ERROR.permissionDenied, "El servidor rechazó la operación para esta sesión.", { cause: error });
	}
	return new LiveError(fallbackCode, fallbackMessage, { cause: error });
}
