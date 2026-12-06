import GitHub from "next-auth/providers/github";
import type { NextAuthConfig } from "next-auth";

/** Edge-safe part of the Auth.js config (no database access). Used by proxy.ts. */
export const authConfig = {
  trustHost: true,
  providers: [GitHub],
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  callbacks: {
    // Only answers "is there a session?". Approval is checked against the DB in server code,
    // so an admin's decision takes effect on the very next request.
    authorized({ auth, request: { nextUrl } }) {
      const loggedIn = Boolean(auth?.user);
      const p = nextUrl.pathname;
      const isPublic = p === "/login" || p.startsWith("/api/auth") || p === "/api/health";
      if (isPublic) {
        if (loggedIn && p === "/login") return Response.redirect(new URL("/", nextUrl));
        return true;
      }
      return loggedIn;
    },
  },
} satisfies NextAuthConfig;
