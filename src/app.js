// ---------------------------------------------------------------
// server.js — the single app file: sets up Express, mounts the
// routes, connects to MongoDB and starts listening.
// (index.js in the project root just loads this file, because
//  Lambda Web Functions always start index.js.)
// ---------------------------------------------------------------

// 1. Load .env first so process.env has PORT, MONGO_URI, etc.
import 'dotenv/config';

import { readFileSync } from 'node:fs';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import userRoutes from './routes/user.js';

// Where to listen: Lambda Web Functions give us "host:port" in
// AWS_LAMBDA_HTTP_ENDPOINT; on your computer we use PORT (default 3000)
const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT || `0.0.0.0:${process.env.PORT || 3000}`).split(':');

// App version comes from package.json (shown on /health)
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

// ---------------------------------------------------------------
// 2. Express setup
// ---------------------------------------------------------------
const app = express();
app.use(helmet()); // basic security headers
app.use(express.json({ limit: '100kb' })); // parse JSON request bodies
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev')); // request logs

// ---------------------------------------------------------------
// 3. Routes
// ---------------------------------------------------------------

// Health check — used by the deploy pipeline
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    version,
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    uptime: Math.round(process.uptime()),
  });
});

app.use('/api/users', userRoutes); // all user CRUD routes

// Anything else -> 404
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));

// ---------------------------------------------------------------
// 4. Start: connect to MongoDB, then listen
// ---------------------------------------------------------------
await connectDB();
app.listen(Number(port), host, () => console.log(`API listening on ${host}:${port}`));
