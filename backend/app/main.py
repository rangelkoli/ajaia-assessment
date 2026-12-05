from fastapi import FastAPI


def create_app() -> FastAPI:
    app = FastAPI(title="Ajaia Docs API")

    @app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    return app


app = create_app()
