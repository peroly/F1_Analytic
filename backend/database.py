import os
from dotenv import load_dotenv
from pymongo import MongoClient

load_dotenv()

MONGO_URI = os.getenv(
    "MONGO_URI",
    "mongodb://f1_app_user:f1banjutjaya@localhost:27017/f1_analytics?authSource=f1_analytics",
)
DB_NAME = os.getenv("MONGO_DB", "f1_analytics")

client = MongoClient(MONGO_URI)
db = client[DB_NAME]


def get_database():
    return db