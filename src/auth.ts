import NextAuth from "next-auth";
import { authConfig } from "./auth.config";
import { upsertGithubUser } from "./server/data/users";

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  callbacks: {
    ...authConfig.callbacks,
    async signIn({ profile }) {
      return Boolean(profile?.id && profile?.login);
    },
    async jwt({ token, profile }) {
      // `profile` is only present on sign-in: create/refresh the DB user and remember its id.
      if (profile) {
        const user = await upsertGithubUser({
          githubId: String(profile.id),
          login: String(profile.login),
          name: (profile.name as string | null | undefined) ?? null,
          avatarUrl: (profile.avatar_url as string | undefined) ?? null,
        });
        token.userId = user.id;
        token.githubLogin = user.githubLogin;
      }
      return token;
    },
    async session({ session, token }) {
      if (typeof token.userId === "string") session.user.id = token.userId;
      return session;
    },
  },
});
