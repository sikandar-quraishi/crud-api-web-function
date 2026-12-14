// Entry point. Lambda Web Functions load index.js at the package root and wait
// for the HTTP server to listen on the address in AWS_LAMBDA_HTTP_ENDPOINT.
// Locally (no such variable) it falls back to localhost and loads .env.
import app from './src/app.js';
import { disconnectDB } from './src/config/db.js';

const onLambda = Boolean(process.env.AWS_LAMBDA_HTTP_ENDPOINT);
if (!onLambda) await import('dotenv/config'); // dev-only dependency

const [host, port] = (process.env.AWS_LAMBDA_HTTP_ENDPOINT || 'localhost:3000').split(':');

const server = app.listen(Number(port), host, () => {
  console.log(`Server listening on ${host}:${port} (${onLambda ? 'Lambda Web Function' : 'local'})`);
});

// Lambda sends SIGTERM before shutting an execution environment down
process.on('SIGTERM', () => {
  server.close(async () => {
    await disconnectDB();
    process.exit(0);
  });
});
