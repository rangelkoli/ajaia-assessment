# Vercel entrypoint: Vercel imports a module-level `app`. Locally, uvicorn uses the create_app factory.
from app.main import create_app

app = create_app()
