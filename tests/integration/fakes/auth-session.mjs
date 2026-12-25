/** Sesión de prueba para importar acciones y servicios que llaman a `auth()`. */
let currentUser = null;

export function signInAs(user) {
  currentUser = user;
}

export async function auth() {
  return currentUser ? { user: currentUser, expires: "2100-01-01T00:00:00.000Z" } : null;
}
export const handlers = {};
export async function signIn() {}
export async function signOut() {}
