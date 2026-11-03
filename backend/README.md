# U-Path backend foundation

This is a standalone Express 5 API package. It uses JavaScript ES modules and does not connect to a database.

## Installation

From this directory, install the dependencies:

```sh
npm install
```

## Configuration

Copy `.env.example` to `.env` and set `PORT` and `NODE_ENV` as needed. The API defaults to port `3001` when `PORT` is not set.

## Start the API

Run the development server with automatic restarts:

```sh
npm run dev
```

Run the server normally with:

```sh
npm start
```

## Health check

With the server running, request `GET http://localhost:3001/api/health` (replace `3001` if using another port). A successful response is:

```json
{
  "status": "ok",
  "message": "API is running"
}
```
