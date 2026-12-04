// Límites de espera de la pantalla del lobby.
//
// Las operaciones de red se cortan a los 10 s para no dejar la pantalla ocupada. El ingreso
// del anfitrión con Google espera a una persona que elige su cuenta en otra ventana, así que
// tiene su propio límite, más largo.

export const OPERATION_TIMEOUT_MS = 10_000;
export const HOST_SIGN_IN_TIMEOUT_MS = 120_000;
