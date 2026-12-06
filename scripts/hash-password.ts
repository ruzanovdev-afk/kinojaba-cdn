/**
 * Хеш пароля для ADMIN_PASSWORD_HASH:
 *   npm run hash-password -- 'мой пароль'
 */
import { hashPassword } from '../apps/api/src/password.ts';

const password = process.argv[2];
if (!password) {
  console.error("Использование: npm run hash-password -- 'пароль'");
  process.exit(1);
}
console.log(await hashPassword(password));
