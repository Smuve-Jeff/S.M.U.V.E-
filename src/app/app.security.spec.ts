import {
  PRODUCTION_API_ORIGIN,
  buildSecurityConfig,
  detectNativeAndroidRuntime,
} from "./app.security";

describe("APP_SECURITY_CONFIG native Android origin", () => {
  it("detects the Capacitor Android WebView origin", () => {
    expect(
      detectNativeAndroidRuntime({
        location: { origin: "https://localhost" },
      }),
    ).toBe(true);
    expect(
      detectNativeAndroidRuntime({
        location: { origin: "https://smuvejeffpresents.com" },
        Capacitor: { getPlatform: () => "android" },
      }),
    ).toBe(true);
    expect(
      detectNativeAndroidRuntime({
        location: { origin: "https://smuvejeffpresents.com" },
      }),
    ).toBe(false);
  });

  it("maps native Android localhost endpoints to the production API origin", () => {
    const config = buildSecurityConfig(
      {
        API_URL: "https://localhost/api",
        AUTH_API_URL: "https://localhost/api",
        SOCKET_URL: "https://localhost",
      },
      true,
    );

    expect(config.api_url).toBe(`${PRODUCTION_API_ORIGIN}/api`);
    expect(config.auth_api_url).toBe(`${PRODUCTION_API_ORIGIN}/api`);
    expect(config.socket_url).toBe(PRODUCTION_API_ORIGIN);
    expect(config.legacy_auth_fallback).toBe(false);
  });

  it("uses the production origin when native Android has no endpoint override", () => {
    const config = buildSecurityConfig({}, true);

    expect(config.api_url).toBe(`${PRODUCTION_API_ORIGIN}/api`);
    expect(config.auth_api_url).toBe(`${PRODUCTION_API_ORIGIN}/api`);
    expect(config.socket_url).toBe(PRODUCTION_API_ORIGIN);
    expect(config.legacy_auth_fallback).toBe(false);
  });

  it("keeps same-origin web and localhost development behaviour unchanged", () => {
    const web = buildSecurityConfig(
      {
        API_URL: "https://smuvejeffpresents.com/api",
        AUTH_API_URL: "https://smuvejeffpresents.com/api",
        SOCKET_URL: "https://smuvejeffpresents.com",
      },
      false,
    );
    expect(web.api_url).toBe("https://smuvejeffpresents.com/api");
    expect(web.auth_api_url).toBe("https://smuvejeffpresents.com/api");
    expect(web.socket_url).toBe("https://smuvejeffpresents.com");
    expect(web.legacy_auth_fallback).toBe(false);

    const dev = buildSecurityConfig(
      {
        API_URL: "http://localhost:4000/api",
        AUTH_API_URL: "http://localhost:4000/api",
        SOCKET_URL: "http://localhost:4000",
      },
      false,
    );
    expect(dev.api_url).toBe("http://localhost:4000/api");
    expect(dev.auth_api_url).toBe("http://localhost:4000/api");
    expect(dev.socket_url).toBe("http://localhost:4000");
    expect(dev.legacy_auth_fallback).toBe(true);
  });
});
