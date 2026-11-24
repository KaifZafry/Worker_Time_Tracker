import mongoose, { type ClientSession, type Types } from 'mongoose';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';

// Propagate the active transaction to Mongoose operations in the callback.
mongoose.set('transactionAsyncLocalStorage', true);

/**
 * Serialize attendance mutations for one account using a transaction-scoped
 * write to the same account document. All attendance writers must participate.
 * MongoDB transactions require a replica set or sharded cluster.
 */
export async function withAttendanceTransaction<T>(
  accountId: string | Types.ObjectId,
  operation: (session: ClientSession) => Promise<T>,
): Promise<T> {
  let result: T | undefined;
  await mongoose.connection.transaction(async (session) => {
    const account = await User.updateOne({ _id: accountId, role: 'worker' }, { $inc: { attendanceRevision: 1 } }, { session });
    if (!account.matchedCount) throw AppError.notFound('Worker not found');
    result = await operation(session);
  });
  return result as T;
}
