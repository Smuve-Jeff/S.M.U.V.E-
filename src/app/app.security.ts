export interface SmuveEnv {
  AUTH_SALT?: string;
  SESSION_TIMEOUT?: number;
  API_URL?: string;
  AUTH_API_URL?: string;
  SOCKET_URL?: string;
  /** Sentry-compatible DSN for external crash reporting (optional). */
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
}

interface CapacitorRuntimeGlobal {
  getPlatform?: () => string;
  isNativePlatform?: () => boolean;
}

interface RuntimeWindowLike {
  Capacitor?: CapacitorRuntimeGlobal;
  location?: { origin?: string };
}

/** The unified production host serves both the Studio and the API. */
export const PRODUCTION_API_ORIGIN = "https://smuvejeffpresents.com";
const LOCAL_DEV_API_URL = "http://localhost:4000/api";

const normalizeBaseUrl = (url: string): string => url.replace(/\/+$/, "");

function isLoopbackOrRelativeUrl(value: string | undefined): boolean {
  if (!value || value.startsWith("/")) return true;
  try {
    const host = new URL(value).hostname;
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "[::1]"
    );
  } catch {
    return false;
  }
}

/**
 * Detect the bundled Android app. Capacitor serves local assets from
 * `https://localhost`; a normal web build keeps its HTTP(S) origin.
 */
export function detectNativeAndroidRuntime(
  runtimeWindow: RuntimeWindowLike | undefined =
    typeof window !== "undefined"
      ? (window as unknown as RuntimeWindowLike)
      : undefined,
): boolean {
  if (!runtimeWindow) return false;
  const capacitor = runtimeWindow.Capacitor;
  if (capacitor?.getPlatform?.() === "android") return true;
  const origin = runtimeWindow.location?.origin;
  return origin === "https://localhost" || origin === "capacitor://localhost";
}

/**
 * Resolve API, auth and socket endpoints. Native Android must never call the
 * Capacitor loopback origin; an absent or loopback override resolves to the
 * deployed production origin. Web builds keep their same-origin/development
 * behaviour.
 */
export function buildSecurityConfig(
  env: SmuveEnv = {},
  nativeAndroid = false,
) {
  const configuredValue = (value: string | undefined): string | undefined =>
    usableOverride(value, nativeAndroid);

  const defaultApi = nativeAndroid
    ? `${PRODUCTION_API_ORIGIN}/api`
    : LOCAL_DEV_API_URL;
  const api_url = normalizeBaseUrl(configuredValue(env.API_URL) ?? defaultApi);
  const auth_api_url = normalizeBaseUrl(
    configuredValue(env.AUTH_API_URL) ?? api_url,
  );
  const socketFallback = api_url.replace(/\/api\/?$/, "");
  const socket_url = normalizeBaseUrl(
    configuredValue(env.SOCKET_URL) ?? socketFallback,
  );

  return {
    auth_salt: env.AUTH_SALT || "SMUVE_SALT_V4_SECURE_HASH",
    session_timeout: env.SESSION_TIMEOUT || 3600000,
    sentry_dsn: env.SENTRY_DSN?.trim() || undefined,
    sentry_environment: env.SENTRY_ENVIRONMENT?.trim() || undefined,
    api_url,
    auth_api_url,
    socket_url,
    // Demo auth is useful when developing with no API, but must never silently
    // mask a production API outage or CORS/deployment problem.
    legacy_auth_fallback: isLoopbackOrRelativeUrl(auth_api_url),
    pbkdf2_iterations: 210000,
    key_length: 512,
  };
}

function usableOverride(
  value: string | undefined,
  nativeAndroid: boolean,
): string | undefined {
  if (!value) return undefined;
  if (nativeAndroid && isLoopbackOrRelativeUrl(value)) return undefined;
  return value;
}

const runtimeEnv: SmuveEnv =
  typeof window !== "undefined"
    ? ((window as unknown as { env?: SmuveEnv }).env as SmuveEnv) || {}
    : {};

export const APP_SECURITY_CONFIG = buildSecurityConfig(
  runtimeEnv,
  detectNativeAndroidRuntime(),
);
