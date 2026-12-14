# F1 Telemetry Analytics

Sistem analitik data telemetri Formula 1 secara real-time menggunakan **Apache Kafka**, **MongoDB Time-Series**, **FastAPI**, dan **React + Recharts**. Data telemetri (kecepatan, RPM, gear, throttle, brake, DRS, posisi) di-stream dari sesi balapan historis melalui pipeline Kafka, dibersihkan oleh ETL consumer, lalu disimpan ke MongoDB dan divisualisasikan melalui dashboard interaktif.

## Arsitektur

```mermaid
flowchart TB
    UI[React Dashboard]
    API[FastAPI Backend]
    KC[[f1-stream-control]]
    P[Producer]
    F1[FastF1]
    KT[[f1-telemetry-live]]
    ETL[Consumer ETL]
    DB[(MongoDB)]

    UI <-->|REST, polling 250 ms| API
    API -->|① filter sesi| KC
    KC -->|② consume| P
    P <-->|③ load sesi & telemetry| F1
    P -->|④ produce| KT
    KT -->|⑤ consume| ETL
    ETL -->|⑥ insert_many| DB
    DB -->|query & cek stream_cache| API
```

## Alur Kerja Sistem

Sistem memiliki dua alur yang berjalan bersamaan: alur kontrol dari dashboard ke producer, dan alur data telemetry dari FastF1 menuju MongoDB lalu kembali ke dashboard melalui API.

### 1. Pengguna memilih sesi

1. Frontend memanggil `GET /api/v1/f1/schedule?year=...` untuk mengisi daftar Grand Prix.
2. Setelah Grand Prix dan sesi dipilih, frontend memanggil `GET /api/v1/f1/drivers` untuk mengambil pembalap yang tersedia.
3. Pengguna memilih satu atau beberapa pembalap serta batas `Maks Lap (Stream)`.
4. Tombol **Apply Filter** mengirim `POST /api/v1/stream/control`.

### 2. Backend memeriksa cache dan mengirim perintah Kafka

FastAPI melakukan beberapa validasi:

- Memastikan tahun, sesi, pembalap, dan batas lap valid.
- Membentuk `session_id`, misalnya `2026_monte_carlo_q`.
- Memeriksa collection `stream_cache` berdasarkan kombinasi sesi dan pembalap.
- Jika sebagian lap sudah tersedia, hanya lap yang belum tersimpan yang diminta melalui `start_laps`.
- Jika seluruh pilihan sudah tersedia, backend mengembalikan status `cached` tanpa memulai pengambilan data baru.

Jika masih ada data yang diperlukan, backend mengirim pesan JSON ke topic `f1-stream-control`:

```json
{
  "filtered_year": 2026,
  "grand_prix": "Monaco",
  "session": "Q",
  "drivers": ["ANT", "VER"],
  "max_laps": 5,
  "start_laps": {"ANT": 1, "VER": 1}
}
```

### 3. Producer mengambil dan memproses data FastF1

`streaming/producer.py` menunggu pesan kontrol, kemudian:

1. Memanggil FastF1 untuk memuat sesi yang diminta.
2. Memvalidasi bahwa kode pembalap benar-benar tersedia pada sesi tersebut.
3. Mengambil data lap pembalap sesuai `start_laps` dan `max_laps`.
4. Mengambil telemetry lap melalui `lap.get_telemetry()`.
5. Melakukan downsampling telemetry agar aliran data tidak terlalu berat.
6. Membentuk tiga tipe pesan untuk topic `f1-telemetry-live`:
   - `telemetry`: titik posisi dan telemetry per waktu.
   - `lap_time`: ringkasan `LapTime`, waktu sektor, compound, tyre life, pit marker, dan status akurasi.
7. Mengirim `session_complete` untuk setiap pembalap setelah seluruh lap selesai.

Contoh pesan telemetry yang dikirim producer:

```json
{
  "timestamp": "2026-06-06T15:00:00+00:00",
  "race_info": {"year": 2026, "grand_prix": "Monaco", "session": "Q"},
  "driver": "VER",
  "team": "Red Bull Racing",
  "lap_number": 25,
  "compound": "SOFT",
  "tyre_life": 3,
  "session_time_sec": 4875.394,
  "telemetry": {
    "speed": 270,
    "rpm": 12480,
    "gear": 7,
    "throttle": 100,
    "brake": false,
    "drs": 0,
    "distance": 3299,
    "x": 123.4,
    "y": -56.7,
    "z": 0
  }
}
```

### 4. Kafka menjadi buffer streaming

Kafka memisahkan producer dan consumer sehingga keduanya tidak harus bekerja pada kecepatan yang sama.

| Topic | Producer | Consumer | Isi |
|-------|----------|----------|-----|
| `f1-stream-control` | FastAPI | Producer | Permintaan sesi, pembalap, dan batas lap |
| `f1-telemetry-live` | Producer | Consumer ETL | Telemetry, ringkasan lap, dan marker selesai sesi |

Consumer ETL harus dijalankan sebelum producer agar pesan tidak terlewat ketika consumer menggunakan offset awal `latest`.

### 5. Consumer ETL membersihkan data

`streaming/consumer_etl.py` melakukan polling topic telemetry, lalu membedakan pesan berdasarkan `event_type`:

- Pesan tanpa `event_type` dianggap sebagai telemetry biasa dan diproses oleh `clean_telemetry_data()`.
- Pesan `event_type: "lap_time"` diproses oleh `clean_lap_time_data()`.
- Pesan `event_type: "session_complete"` digunakan untuk memperbarui cache sesi.

Proses cleaning meliputi:

- Normalisasi timestamp menjadi UTC.
- Pembentukan metadata sesi dan driver.
- Konversi tipe data string/NumPy/Pandas menjadi tipe JSON/Python.
- Pembatasan nilai speed, throttle, dan gear ke rentang yang masuk akal.
- Normalisasi compound dan driver code menjadi huruf kapital.
- Validasi nomor lap dan waktu sektor.
- Konversi pit marker serta `is_accurate` menjadi boolean.

Data yang valid dikumpulkan dalam batch dan dikirim menggunakan `insert_many()` agar penulisan ke MongoDB lebih efisien.

### 6. Data pipeline ke MongoDB

MongoDB menggunakan tiga collection utama:

#### `telemetry_live`

Collection time-series untuk titik telemetry. Setiap dokumen menyimpan satu titik dari satu pembalap:

```text
timestamp
metadata.session_id
metadata.driver_code
metadata.year
metadata.grand_prix
metadata.session
metadata.team
lap_number
compound
tyre_life
session_time_sec
speed, rpm, gear, throttle, brake, drs
distance
location.x, location.y, location.z
```

#### `lap_times`

Collection time-series untuk satu ringkasan per lap dan pembalap:

```text
timestamp
metadata.session_id
metadata.driver_code
metadata.team
lap_number
lap_time_sec
sector_1_sec, sector_2_sec, sector_3_sec
compound
tyre_life
is_pit_in, is_pit_out
track_status
is_accurate
```

#### `stream_cache`

Collection biasa untuk menandai progres pemrosesan sesi:

```text
session_id
driver_code
max_laps
completed_at
```

Saat `session_complete` diterima, consumer menjalankan update dengan `$max` pada `max_laps`. Dengan demikian, permintaan berikutnya dapat melanjutkan dari lap terakhir tanpa mengulang seluruh sesi.

### 7. Backend membaca MongoDB

FastAPI membaca collection sesuai kebutuhan frontend:

- `/telemetry/latest` mengambil telemetry terbaru secara incremental menggunakan `since_ts`.
- `/telemetry/summary` menghitung top speed, average speed, throttle, braking ratio, dan RPM melalui aggregation pipeline.
- `/laps/fastest` mengambil lap tercepat per pembalap setelah deduplikasi berdasarkan `(driver_code, lap_number)`.
- `/laps/pace` mengembalikan waktu lap dan tren pace/degradasi per stint.
- `/laps/sectors` menghitung best sector dan theoretical best lap.

Untuk mencegah duplikasi pada collection `lap_times`, endpoint lap mengurutkan dokumen terbaru lalu mengambil satu dokumen terakhir untuk setiap kombinasi driver dan nomor lap.

### 8. Frontend melakukan polling dan visualisasi

Setelah filter diterapkan, `Dashboard.jsx` melakukan polling setiap 250 ms:

1. Request pertama mengambil data berdasarkan sesi, pembalap, dan `max_lap`.
2. Request berikutnya mengirim `since_ts` dari timestamp terakhir yang sudah diterima.
3. Frontend melakukan deduplikasi berdasarkan driver, lap, session time, dan distance.
4. Data diproses menjadi bin distance untuk grafik telemetry.
5. Track map menginterpolasi posisi pembalap berdasarkan `session_time_sec`.
6. `LapAnalytics.jsx` mengambil data pace, sektor, dan fastest lap dari endpoint lap.

Dengan pola ini, MongoDB menjadi sumber data persisten, Kafka menjadi buffer streaming, dan frontend tidak perlu mengakses FastF1 secara langsung.

## Prasyarat

Pastikan software berikut sudah terinstal di komputer Anda:

| Software | Versi Minimum | Link Download |
|----------|--------------|---------------|
| **Docker Desktop** | 4.x | [docker.com/get-docker](https://www.docker.com/products/docker-desktop/) |
| **Python** | 3.10+ | [python.org/downloads](https://www.python.org/downloads/) |
| **Node.js** | 18+ | [nodejs.org](https://nodejs.org/) |
| **Git** | 2.x | [git-scm.com](https://git-scm.com/) |

> [!IMPORTANT]
> Pastikan **Docker Desktop sudah berjalan** sebelum melanjutkan ke langkah berikutnya.

---

## Cara Menjalankan

### 1. Clone Repository

```bash
git clone <URL_REPOSITORY>
cd F1_Analytic
```

### 2. Siapkan Environment Variables

Salin template konfigurasi ke `.env` pada root project:

```bash
cp .env.example .env
```

Nilai penting yang dapat disesuaikan:

| Variable | Default | Dipakai oleh |
|----------|---------|--------------|
| `KAFKA_BOOTSTRAP_SERVERS` | `localhost:9092` | Producer, consumer, backend |
| `KAFKA_TOPIC` | `f1-telemetry-live` | Producer dan consumer |
| `KAFKA_CONTROL_TOPIC` | `f1-stream-control` | Frontend melalui backend dan producer |
| `KAFKA_GROUP_ID` | `f1-etl-mongo-group` | Consumer ETL |
| `KAFKA_OFFSET_RESET` | `latest` | Consumer ETL |
| `MONGO_URI` | URI MongoDB lokal | Backend dan consumer |
| `MONGO_DB` | `f1_analytics` | Backend dan consumer |
| `MONGO_COLLECTION` | `telemetry_live` | Consumer telemetry |
| `STREAM_DELAY` | `0.18` | Kecepatan simulasi streaming |
| `F1_EMAIL` / `F1_PASSWORD` | kosong | Login FastF1 jika diperlukan |

Jangan commit file `.env` atau mengisi kredensial asli ke `.env.example`. Gunakan file `.env` lokal untuk konfigurasi pribadi.

### 3. Jalankan Docker Container (Zookeeper, Kafka, MongoDB)

Jalankan infrastruktur (Zookeeper, Kafka, dan MongoDB) menggunakan Docker Compose:

```bash
docker compose up -d zookeeper kafka mongodb
```

Tunggu sekitar **15-30 detik** sampai semua container siap. Verifikasi status container:

```bash
docker compose ps
```

Pastikan ketiga container (`zookeeper`, `kafka`, `mongodb`) berstatus **running**.

Panduan ini menjalankan backend, producer, consumer, dan frontend secara lokal agar mudah dikembangkan dan di-debug. Docker Compose digunakan untuk infrastruktur Kafka, Zookeeper, dan MongoDB.

> [!TIP]
> Anda bisa mengecek log masing-masing container dengan:
> ```bash
> docker compose logs zookeeper
> docker compose logs kafka
> docker compose logs mongodb
> ```

### 4. Buat Virtual Environment Python

```bash
python -m venv venv
```

Aktifkan virtual environment:

- **Windows (PowerShell):**
  ```powershell
  .\venv\Scripts\Activate.ps1
  ```
- **Windows (CMD):**
  ```cmd
  venv\Scripts\activate.bat
  ```
- **macOS / Linux:**
  ```bash
  source venv/bin/activate
  ```

### 5. Install Dependencies Python

```bash
pip install -r requirements.txt
```

### 6. Jalankan Producer (Streaming Data Telemetri ke Kafka)

Buka terminal baru (pastikan virtual environment aktif), lalu jalankan:

```bash
python streaming/producer.py
```

Producer akan:
- Menunggu permintaan sesi yang dikirim dashboard melalui Kafka topic `f1-stream-control`
- Mengambil data telemetri sesi terpilih dari **FastF1 API**
- Mengirimkan data pembalap dan batas lap yang dipilih ke Kafka topic `f1-telemetry-live`

> [!NOTE]
> Pada kunjungan pertama ke suatu sesi, FastF1 mengunduh data dan menyimpan cache lokal di folder `cache/`. Proses ini bisa memakan waktu beberapa menit tergantung koneksi internet. Data telemetri hanya disimpan untuk pembalap dan lap yang dipilih. Sesi yang sudah selesai diproses digunakan kembali dari MongoDB; jika batas lap ditambah, producer melanjutkan dari lap berikutnya.

**Environment variables tambahan:**

| Variable | Default | Keterangan |
|----------|---------|------------|
| `KAFKA_BOOTSTRAP_SERVERS` | `localhost:9092` | Alamat Kafka broker |
| `KAFKA_TOPIC` | `f1-telemetry-live` | Nama Kafka topic |
| `KAFKA_CONTROL_TOPIC` | `f1-stream-control` | Topic permintaan sesi dari dashboard |
| `STREAM_DELAY` | `0.18` | Jeda antar batch pesan (detik). Gunakan `0.25`-`0.5` untuk demo live |

Pilih minimal satu pembalap di dashboard. Batas awal adalah 5 lap dan dapat diubah sebelum menekan **Apply Filter**.

### 7. Jalankan Consumer ETL (Kafka → MongoDB)

Buka terminal baru lagi (pastikan virtual environment aktif), lalu jalankan:

```bash
python streaming/consumer_etl.py
```

Consumer akan:
- Membaca pesan dari Kafka topic `f1-telemetry-live`
- Membersihkan dan memvalidasi data (via `cleaner.py`)
- Menyimpan data ke MongoDB collection `telemetry_live` (Time-Series)
- Menyimpan ringkasan waktu lap dan sektor ke collection `lap_times` (Time-Series)

### 8. Jalankan FastAPI Backend

Buka terminal baru lagi (pastikan virtual environment aktif), lalu jalankan:

```bash
uvicorn backend.main:app --reload --host 0.0.0.0 --port 8000
```

Backend akan berjalan di **http://localhost:8000**.

Buka dokumentasi API interaktif di browser:
- **Swagger UI:** [http://localhost:8000/docs](http://localhost:8000/docs)
- **ReDoc:** [http://localhost:8000/redoc](http://localhost:8000/redoc)

### 9. Jalankan Frontend Dashboard

Buka terminal baru, masuk ke folder `frontend/`, install dependencies, dan jalankan dev server:

```bash
cd frontend
npm install
npm run dev
```

Dashboard akan berjalan di **http://localhost:3000**.

> [!NOTE]
> Vite dev server otomatis mem-proxy request `/api` ke backend di port 8000, jadi pastikan backend sudah berjalan terlebih dahulu.

---

## Ringkasan Urutan Menjalankan

```
Terminal 1: docker compose up -d zookeeper kafka mongodb    ← Infrastruktur
Terminal 2: python streaming/consumer_etl.py                ← Simpan data ke MongoDB
Terminal 3: python streaming/producer.py                    ← Menunggu permintaan dashboard
Terminal 4: uvicorn backend.main:app --reload --port 8000   ← API Backend
Terminal 5: cd frontend && npm run dev                      ← Dashboard (port 3000)
```

> [!IMPORTANT]
> Pastikan menjalankan sesuai urutan di atas. Docker harus sudah running sebelum menjalankan producer dan consumer. Consumer dan producer harus sudah berjalan sebelum mengirim filter dari dashboard. Backend harus sudah running sebelum membuka dashboard.

---

## Cara Menggunakan Dashboard

### Alur Cascading Filter

1. **Pilih Tahun** — Dropdown Grand Prix otomatis terisi sesuai kalender resmi tahun tersebut.
2. **Pilih Grand Prix & Sesi** — Dropdown pembalap otomatis terisi daftar pembalap yang turun di balapan tersebut.
3. **Pilih Pembalap** — Pilih satu sampai maksimal 25 pembalap untuk dianalisis bersama.
4. **Klik "Apply Filter"** — Dashboard akan memicu streaming data baru dan menampilkan grafik.
5. **Pilih Lap** — Gunakan dropdown Lap untuk membandingkan lap tertentu.
6. **Fastest Lap Compare** — Gunakan tombol ini untuk menyelaraskan lap tercepat masing-masing pembalap, terutama untuk sesi Qualifying/Sprint Qualifying.
7. **Pause / Resume** — Gunakan tombol pause untuk membekukan grafik saat presentasi.

### Fitur Dashboard

| Fitur | Keterangan |
|-------|------------|
| **Speed vs Distance** | Grafik utama perbandingan kecepatan, sumbu X = distance (meter dari garis start) |
| **Throttle vs Distance** | Visualisasi zona akselerasi |
| **Brake Zone vs Distance** | Visualisasi zona pengereman (step chart) |
| **Gear vs Distance** | Pola perpindahan gigi |
| **RPM vs Distance** | Putaran mesin sepanjang lintasan |
| **Fastest Lap Compare** | Membandingkan lap tercepat per pembalap dengan garis start waktu yang sama |
| **Lap Analytics** | Tren pace, degradasi ban, sektor terbaik, theoretical best lap, dan gap |
| **Pause / Resume** | Hentikan/lanjutkan polling data real-time |
| **Dark Mode** | Tema gelap dengan warna tim F1 resmi |

### Warna Tim

| Pembalap | Tim | Warna |
|----------|-----|-------|
| VER | Red Bull | 🔵 `#3671C6` |
| LEC | Ferrari | 🔴 `#E80020` |
| Throttle indicator | — | 🟢 `#22C55E` |
| Brake indicator | — | 🔴 `#EF4444` |

---

## Endpoint API

| Method | Endpoint | Deskripsi |
|--------|----------|-----------|
| `GET` | `/api/v1/telemetry/latest` | Ambil data telemetri terbaru (dengan filter opsional) |
| `GET` | `/api/v1/laps/pace` | Tren waktu lap dan degradasi ban per stint |
| `GET` | `/api/v1/laps/sectors` | Best sector dan theoretical best lap per pembalap |
| `GET` | `/api/v1/laps/fastest` | Lap tercepat keseluruhan dan per pembalap |
| `GET` | `/api/v1/f1/schedule` | Daftar Grand Prix berdasarkan tahun |
| `GET` | `/api/v1/f1/drivers` | Daftar pembalap pada GP & sesi tertentu |
| `POST` | `/api/v1/stream/control` | Kirim filter streaming ke producer via Kafka |

**Contoh penggunaan:**

```bash
# Ambil 50 data telemetri terbaru
curl "http://localhost:8000/api/v1/telemetry/latest?limit=50"

# Filter berdasarkan tahun, GP, sesi, dan pembalap
curl "http://localhost:8000/api/v1/telemetry/latest?year=2024&grand_prix=Monza&session=R&drivers=VER,LEC"

# Lihat jadwal GP tahun 2024
curl "http://localhost:8000/api/v1/f1/schedule?year=2024"

# Lihat lap tercepat VER dan LEC
curl "http://localhost:8000/api/v1/laps/fastest?year=2024&grand_prix=Monza&session=R&drivers=VER,LEC"
```

### Catatan Akurasi Analitik Lap

- Waktu lap resmi berasal dari field `LapTime` FastF1 dan dikirim melalui event `lap_time`.
- Lap pit, lap tidak akurat, dan lap dengan status lintasan tertentu harus diperlakukan hati-hati saat membaca tren pace.
- Jika collection `lap_times` belum berisi data, frontend dapat menggunakan estimasi dari rentang timestamp telemetry. Estimasi tersebut bukan pengganti waktu lap resmi karena downsampling dapat menghilangkan sample awal/akhir lap.
- Untuk hasil fastest lap dan sektor yang akurat, jalankan consumer ETL sebelum producer dan pastikan log menunjukkan pesan `lap_times tersimpan`.

## Pengujian

Aktifkan virtual environment terlebih dahulu, lalu jalankan test backend dan streaming:

```bash
venv/bin/python -m unittest discover -s backend -p 'test_*.py' -v
venv/bin/python -m unittest discover -s streaming -p 'test_*.py' -v
```

Untuk Windows, gunakan interpreter dari environment aktif:

```powershell
python -m unittest discover -s backend -p "test_*.py" -v
python -m unittest discover -s streaming -p "test_*.py" -v
```

Build frontend:

```bash
cd frontend
npm run build
```

Test yang membutuhkan broker Kafka atau MongoDB aktif harus dijalankan setelah service Docker tersedia.

---

## Menghentikan Semua Service

```bash
# Hentikan producer, consumer & frontend dengan Ctrl+C di masing-masing terminal

# Hentikan dan hapus container Docker
docker compose down

# Hentikan dan hapus container beserta volume data MongoDB
docker compose down -v
```

---

## Struktur Proyek

```
F1_Analytic/
├── backend/
│   ├── main.py                # Entrypoint FastAPI
│   ├── database.py            # Koneksi MongoDB
│   ├── schemas.py             # Pydantic schemas
│   └── routers/
│       ├── telementry.py      # Endpoint telemetri
│       ├── stream_control.py  # Endpoint kontrol streaming & filter
│       └── lap_times.py       # Endpoint pace, sektor, dan fastest lap
├── streaming/
│   ├── producer.py            # Kafka producer (FastF1 → Kafka)
│   ├── consumer_etl.py        # Kafka consumer + ETL (Kafka → MongoDB)
│   └── cleaner.py             # Fungsi pembersihan & validasi data
├── frontend/
│   ├── package.json           # Dependencies Node.js
│   ├── vite.config.js         # Konfigurasi Vite (proxy ke backend)
│   ├── index.html             # Entry HTML
│   └── src/
│       ├── main.jsx           # Entry React
│       ├── App.jsx            # Root component
│       ├── index.css          # Global styles (dark theme)
│       ├── api/
│       │   └── f1Api.js       # Fungsi pemanggilan API backend
│       ├── constants/
│       │   └── teamColors.js  # Warna tim F1 & mapping pembalap
│       ├── utils/
│       │   └── dataProcessor.js  # Merge data per distance bin
│       └── components/
│           ├── Dashboard.jsx     # Layout utama & state management
│           ├── FilterPanel.jsx   # Cascading filter (Year → GP → Driver)
│           ├── TelemetryChart.jsx # Grafik Recharts (speed, throttle, brake, gear, rpm)
│           └── LapAnalytics.jsx   # Fastest lap, pace, degradasi, dan analisis sektor
├── database/
│   └── mongo-init.js          # Script inisialisasi MongoDB (user, collection, index)
├── docker-compose.yml         # Konfigurasi Docker (Zookeeper, Kafka, MongoDB)
├── requirements.txt           # Dependensi Python
└── README.md
```
