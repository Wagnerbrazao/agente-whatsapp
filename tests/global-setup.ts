import { execSync } from "node:child_process";

export default function setup() {
  try {
    process.loadEnvFile(".env");
  } catch {
    /* ok */
  }
  const url = process.env.DATABASE_URL_TEST ?? "postgresql://agente:agente@localhost:5460/agente_test?schema=public";
  execSync("npx prisma migrate deploy", { env: { ...process.env, DATABASE_URL: url }, stdio: "inherit" });
}
