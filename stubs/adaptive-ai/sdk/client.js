export function useAuth() { return { status: "unauthenticated", userId: null, signIn() {}, signOut() {} }; }
export function initializeClientEnvironment() {}
export function apiClient() { return new Proxy({}, { get: () => async () => undefined }); }
