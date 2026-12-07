// Espera o Postgres do docker-compose ficar saudável.
import { execSync } from "node:child_process";
for (let i = 0; i < 40; i++) {
  try {
    execSync("docker compose exec -T postgres pg_isready -U agente", { stdio: "ignore" });
    process.exit(0);
  } catch {
    await new Promise((r) => setTimeout(r, 1500));
  }
}
console.error("Postgres não ficou pronto a tempo");
process.exit(1);
