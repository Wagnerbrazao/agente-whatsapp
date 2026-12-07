// Troca a senha de um usuário do painel.
// Uso: npx tsx scripts/set-password.ts admin@drywash.local "nova-senha-forte"
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const [email, password] = process.argv.slice(2);
if (!email || !password || password.length < 10) {
  console.error('Uso: npx tsx scripts/set-password.ts <email> "<senha com 10+ caracteres>"');
  process.exit(1);
}
const prisma = new PrismaClient();
prisma.user
  .updateMany({ where: { email }, data: { passwordHash: bcrypt.hashSync(password, 10) } })
  .then((res) => console.log(res.count ? `Senha de ${email} trocada.` : `Usuário ${email} não encontrado.`))
  .finally(() => prisma.$disconnect());
