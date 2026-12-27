"""Vercel entry point: Vercel imports a ready-made `app` and cannot call web.asgi's factory."""

from web.asgi import create_app

app = create_app()
