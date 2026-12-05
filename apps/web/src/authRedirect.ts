export function authRedirect(provider: "discord" | "google", input: unknown) {
  if (typeof input !== "string") throw new TypeError("OAuth URL required");
  const url = new URL(input);
  const origin =
    provider === "discord"
      ? "https://discord.com"
      : "https://accounts.google.com";
  if (url.origin !== origin || url.username || url.password)
    throw new TypeError("Unexpected OAuth origin");
  return url.href;
}
