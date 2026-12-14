// Builds the Express app. Shared by Lambda (lambda.js) and local runs (local.js).
import express from 'express';
import mongoose from 'mongoose';
import { connectDB } from './config/db.js';
import userRoutes from './routes/user.js';
import errorHandler from './middlewares/errorHandler.js';
import asyncHandler from './middlewares/asyncHandler.js';

const app = express();
app.use(express.json({ limit: '100kb' }));

// Health check: does not need the database to answer
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    runtime: process.env.AWS_LAMBDA_HTTP_ENDPOINT ? 'lambda-web-function' : 'local',
    db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  });
});

// Make sure the DB is connected before any /api request
app.use('/api', asyncHandler(async (req, res, next) => { await connectDB(); next(); }));
app.use('/api/users', userRoutes);

app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errorHandler);

export default app;
