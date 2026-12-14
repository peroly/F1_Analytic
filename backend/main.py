from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from .database import get_database
from .routers import telementry, stream_control, lap_times

app = FastAPI(
    title="F1 Telementry Analytics API",
    version="1.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_headers=["*"],
    allow_methods=["*"],
)

db = get_database()
app.include_router(telementry.router)
app.include_router(stream_control.router)
app.include_router(lap_times.router)