import mongoose from 'mongoose';
import { SSMClient, GetParameterCommand } from '@aws-sdk/client-ssm';

// Where is the connection string?
// - On your computer: MONGO_URI in .env (falls back to local MongoDB)
// - On AWS: MONGO_URI_PARAM holds the NAME of an encrypted SSM parameter,
//   and we read the real value from there (so the password is never
//   visible in the Lambda settings or in GitHub)
async function getMongoUri() {
  if (process.env.MONGO_URI_PARAM) {
    const ssm = new SSMClient();
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name: process.env.MONGO_URI_PARAM, WithDecryption: true })
    );
    return Parameter.Value;
  }
  return process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/crud_api';
}

export async function connectDB() {
  try {
    await mongoose.connect(await getMongoUri());
    console.log('MongoDB connected');
  } catch (err) {
    console.error('MongoDB connection failed:', err.message);
    process.exit(1); // can't run without a database
  }
}
