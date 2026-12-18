import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { CustomPrismaAdapter } from "./adapter";
import { Adapter } from "next-auth/adapters";
import { OAuthConfig } from "next-auth/providers";
import { reportRiotRelinkAttempt } from "./riotRelink";
import { onLinkAccount, onSignIn } from "./signInEvents";

declare module "next-auth" {
  interface User {
    roles?: string;
  }
}

export type RiotProfile = {
  sub: string;
};

export const RiotProvider = (): OAuthConfig<RiotProfile> => ({
  id: "riot",
  name: "Riot",
  type: "oidc",
  wellKnown: "https://auth.riotgames.com/.well-known/openid-configuration",
  clientId: process.env.RIOT_CLIENT_ID!,
  clientSecret: process.env.RIOT_CLIENT_SECRET!,
  issuer: "https://auth.riotgames.com",
  // Save none of Riot's tokens on the Account row: nothing uses them after the
  // link (the bot reads Riot IDs by PUUID with the API key). Sign-in events
  // still get them for the one Riot ID refresh during the link itself.
  account: () => ({}),
  async profile(_, tokens) {
    const res = await fetch(
      "https://americas.api.riotgames.com/riot/account/v1/accounts/me",
      { headers: { Authorization: `Bearer ${tokens.access_token}` } }
    );
    if (!res.ok) {
      throw new Error("Failed to fetch Riot account info");
    }
    const data = await res.json();
    return {
      id: data.puuid,
      name: `${data.gameName}#${data.tagLine}`,
      email: null,
      image: null,
    };
  },
});

export const { handlers, signIn, signOut, auth } = NextAuth({
  providers: [
    Discord({
      authorization:
        "https://discord.com/api/oauth2/authorize?scope=identify+guilds.join",
      issuer: "https://discord.com",
    }),
    RiotProvider(),
  ],
  pages: {
    signIn: "/signin",
    // Server-side failures too (Auth.js's own page just says "Server error"),
    // so players get the same message and a pointer to open a ticket.
    error: "/signin",
  },
  adapter: CustomPrismaAdapter as Adapter,
  session: {
    strategy: "jwt",
  },
  callbacks: {
    signIn: async ({ account }) => {
      if (account?.provider !== "riot") return true;
      // Riot is link-only: it can be attached to a signed-in Discord user,
      // but can never create a user or start a session on its own.
      const userId = await currentUserId();
      if (!userId) return "/signin?error=riot-link-only";
      // A Riot account that's linked to someone else is refused after this
      // (Auth.js's OAuthAccountNotLinked, or Prisma's unique key on
      // providerAccountId); this records who tried, for staff to follow up.
      await reportRiotRelinkAttempt(account.providerAccountId, userId);
      return true;
    },
    redirect: ({ url, baseUrl }) => {
      if (url.startsWith("/") && !url.startsWith("//")) {
        return `${baseUrl}${url}`;
      }
      try {
        if (new URL(url).origin === new URL(baseUrl).origin) return url;
      } catch {
        // fall through to the site root
      }
      return baseUrl;
    },
    jwt({ token, user, account }) {
      if (account && user) {
        token.id = user.id;
        token.roles = user.roles;
      }
      return token;
    },
    session: async ({ session, token }) => {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.roles = token.roles as string;
      }
      return session;
    },
  },
  events: {
    signIn: onSignIn,
    linkAccount: onLinkAccount,
  },
});

async function currentUserId(): Promise<string | null> {
  try {
    const session = await auth();
    return session?.user?.id ?? null;
  } catch (error) {
    console.error("[auth] could not read the current session", error);
    return null;
  }
}
