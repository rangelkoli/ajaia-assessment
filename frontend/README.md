# Ajaia Docs

Run the backend from `backend/`. These commands use a local SQLite database and generate a signing key for the current shell.

```sh
export SECRET_KEY="$(openssl rand -hex 32)"
uv sync --locked
uv run uvicorn app.main:create_app --factory --reload
```

Run the frontend from `frontend/`.

```sh
cp .env.local.example .env.local
npm ci
npm run dev
```

Open `http://localhost:3000` to sign in or create an account. Demo accounts are listed on the sign-in page. The default demo password is `ajaia-demo-2026`. If you change `DEMO_PASSWORD` before the demo accounts are created, set `NEXT_PUBLIC_DEMO_PASSWORD` to the same public value before starting or building the frontend. Use empty values on both sides to skip seeding and hide the demo panel on a fresh database.

A backend restart keeps existing accounts and their passwords. Keep the same `SECRET_KEY` across restarts to preserve active sessions.

After five failed sign-in attempts, the API temporarily blocks sign-in for that email address. The limit applies to public demo accounts too. Use another demo account or retry after 15 minutes.
