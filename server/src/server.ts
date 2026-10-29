import { createServer } from 'node:http';
import { createApp } from './app.js';
import { connectDb } from './config/db.js';
import { env } from './config/env.js';
import { initRealtime } from './services/realtime.service.js';

await connectDb(env.MONGODB_URI);
const server = createServer(createApp());
initRealtime(server);
server.listen(env.PORT, () => console.log(`API listening on :${env.PORT}`));
