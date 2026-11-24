import mongoose from 'mongoose';

export async function connectDb(uri: string): Promise<void> {
  mongoose.set('strictQuery', true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  if ((!hello.setName && hello.msg !== 'isdbgrid') || hello.logicalSessionTimeoutMinutes == null) {
    await mongoose.disconnect();
    throw new Error('Attendance requires MongoDB transactions: connect to a replica set or sharded cluster with sessions enabled.');
  }
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
