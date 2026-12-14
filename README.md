# crud-api-web-function

The users CRUD API (Express + MongoDB Atlas) running on **AWS Lambda Web Functions**,
deployed by GitHub Actions on every push to `main`.

## How it differs from the Event Function version

- No `serverless-http`, no handler: `index.js` starts a normal Express server.
- It listens on the host:port that Lambda puts in `AWS_LAMBDA_HTTP_ENDPOINT`.
- HTTPS endpoint comes with the Web Function (no API Gateway).
- The MongoDB connection string is read at startup from **SSM Parameter Store**
  (`/crud-api-web-function/MONGO_URI`, encrypted), not from an environment variable.

## Run locally

```bash
npm install
cp .env.example .env      # put your Atlas URI in MONGO_URI
npm run dev               # http://localhost:3000/health
```

## Deploy

Push to `main`. The workflow runs CI checks, logs in to AWS with OIDC, and runs
`aws lambda-web deploy`, which uploads the code and creates a new revision. The
`dev` endpoint switches to each new revision automatically once it is Active.

## Endpoints

| Method | Path |
|---|---|
| GET | /health |
| GET, POST | /api/users |
| GET, PUT, DELETE | /api/users/:id |
