// MongoDB connection, opened once per execution environment and reused.
// On AWS, the connection string is read from SSM Parameter Store (encrypted),
// named by MONGO_URI_PARAM. Locally, it comes from MONGO_URI in .env.
import mongoose from 'mongoose';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';

let connection = null;

async function getMongoUri() {
  const paramName = process.env.MONGO_URI_PARAM;
  if (paramName) {
    const ssm = new SSMClient({});
    const out = await ssm.send(new GetParameterCommand({ Name: paramName, WithDecryption: true }));
    return out.Parameter.Value;
  }
  if (process.env.MONGO_URI) return process.env.MONGO_URI;
  throw new Error('Set MONGO_URI (local) or MONGO_URI_PARAM (AWS)');
}

export async function connectDB() {
  if (connection) return connection;
  mongoose.set('bufferCommands', false); // fail fast instead of hanging
  connection = getMongoUri()
    .then((uri) => mongoose.connect(uri, { serverSelectionTimeoutMS: 5000, maxPoolSize: 10 }))
    .catch((err) => {
      connection = null; // allow a retry on the next request
      throw err;
    });
  return connection;
}

export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}
