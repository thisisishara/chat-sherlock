/** Integration tests run against `<db>_test` on the same Postgres as dev (docker compose `db`). */
export function testDatabaseUrl(base: string | undefined): string {
  if (!base) throw new Error("DATABASE_URL is not set (copy .env.example to .env and run `npm run db:up`)");
  const url = new URL(base);
  const name = url.pathname.replace(/^\//, "");
  url.pathname = `/${name.endsWith("_test") ? name : `${name}_test`}`;
  return url.toString();
}

export function databaseName(url: string): string {
  return new URL(url).pathname.replace(/^\//, "");
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}
