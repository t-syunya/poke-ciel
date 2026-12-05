import { describe, expect, it } from "vitest";
import { authRedirect } from "./authRedirect";

describe("OAuth遷移先", () => {
  it("providerごとの正規HTTPS originとqueryを保持する", () => {
    for (const [provider, origin] of [
      ["discord", "https://discord.com"],
      ["google", "https://accounts.google.com"],
    ] as const) {
      const url = `${origin}/oauth2/authorize?state=synthetic&code_challenge=fixture`;
      expect(authRedirect(provider, url)).toBe(url);
    }
  });
  it("未指定、別origin、資格情報、非標準port、非HTTPSを拒否する", () => {
    for (const input of [
      undefined,
      {},
      "/relative",
      "javascript:alert(1)",
      "http://discord.com/oauth2/authorize",
      "https://discord.com:8443/oauth2/authorize",
      "https://user:password@discord.com/oauth2/authorize",
      "https://discord.com.untrusted.invalid/oauth2/authorize",
      "https://accounts.google.com/oauth2/authorize",
    ])
      expect(() => authRedirect("discord", input)).toThrow();
  });
});
