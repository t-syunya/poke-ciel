import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";

export function productAuthOptions(db, config, now = Date.now) {
  const ensureAccess = async (userId) => {
    await db
      .prepare(
        "INSERT INTO resource_access(user_id,status,role) VALUES (?,'pending','member') ON CONFLICT(user_id) DO NOTHING",
      )
      .bind(userId)
      .run();
  };
  const origin = new URL(config.origin);
  if (
    origin.origin !== config.origin ||
    (origin.protocol !== "https:" &&
      !["localhost", "127.0.0.1"].includes(origin.hostname))
  )
    throw new Error("canonical HTTPS origin required");
  if (typeof config.secret !== "string" || config.secret.length < 32)
    throw new Error("auth secret required");
  const socialProviders = {};
  for (const name of ["discord", "google"]) {
    const provider = config[name];
    if (!provider?.clientId || !provider?.clientSecret)
      throw new Error("both OAuth providers required");
    socialProviders[name] = provider;
  }
  return {
    database: db,
    baseURL: config.origin,
    basePath: "/api/auth",
    secret: config.secret,
    trustedOrigins: [config.origin],
    socialProviders,
    emailAndPassword: { enabled: false },
    account: { accountLinking: { enabled: false } },
    session: { cookieCache: { enabled: false } },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const invitation = await db
              .prepare("SELECT expires_at FROM invitations WHERE email=?")
              .bind(user.email.toLowerCase())
              .first();
            if (
              !user.emailVerified ||
              !invitation ||
              now() >= invitation.expires_at
            )
              throw new APIError("FORBIDDEN", {
                message: "Invitation required",
              });
            return { data: user };
          },
          after: async (user) => {
            await ensureAccess(user.id);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            // User creation hooks run after commit; retry missing access on login.
            await ensureAccess(session.userId);
            return { data: session };
          },
        },
      },
    },
  };
}

export function createAuth(db, config, now = Date.now) {
  return betterAuth(productAuthOptions(db, config, now));
}
