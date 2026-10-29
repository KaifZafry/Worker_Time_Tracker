import bcrypt from 'bcryptjs';
import { User, type UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';

const BCRYPT_ROUNDS = 12;
// Compared against when the email is unknown so response time doesn't reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

export const hashPassword = (plain: string) => bcrypt.hash(plain, BCRYPT_ROUNDS);

export async function authenticate(email: string, password: string): Promise<UserDoc> {
  const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok || !user.isActive) throw AppError.unauthorized('Invalid email or password');
  user.lastLoginAt = new Date();
  await user.save();
  return user;
}

/** Shape returned to the client. Never includes passwordHash/tokenVersion. */
export function toPublicUser(user: UserDoc) {
  return {
    id: user.id as string,
    name: user.name,
    email: user.email,
    role: user.role,
  };
}
