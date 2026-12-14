db = db.getSiblingDB('f1_analytics');

db.createUser({
    user: "f1_app_user",
    pwd: "f1banjutjaya", 
    roles: [
        { role: "readWrite", db: "f1_analytics" }
    ]
});

db.createCollection(
    "telemetry_live",
    {
       timeseries: {
          timeField: "timestamp",     
          metaField: "metadata",     
          granularity: "seconds"
       },
    }
);

db.createCollection(
    "lap_times",
    {
       timeseries: {
          timeField: "timestamp",
          metaField: "metadata",
          granularity: "minutes"
       }
    }
);

db.telemetry_live.createIndex(
    { "metadata.session_id": 1, "metadata.driver_code": 1, "timestamp": 1 },
    { name: "idx_session_driver_time" }
);

db.telemetry_live.createIndex(
    { "metadata.session_id": 1, "metadata.driver_code": 1, "lap_number": 1 },
    { name: "idx_session_driver_lap" }
);

db.lap_times.createIndex(
    { "metadata.session_id": 1, "metadata.driver_code": 1 },
    { name: "idx_session_driver" }
);

db.createCollection("stream_cache");

db.stream_cache.createIndex(
    { "session_id": 1, "driver_code": 1 },
    { unique: true, name: "idx_stream_cache_session_driver" }
);