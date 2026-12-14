# F1 Telemetry Analytics

Sistem analitik data telemetri Formula 1 secara real-time menggunakan **Apache Kafka**, **MongoDB Time-Series**, **FastAPI**, dan **React + Recharts**. Data telemetri (kecepatan, RPM, gear, throttle, brake, DRS, posisi) di-stream dari sesi balapan historis melalui pipeline Kafka, dibersihkan oleh ETL consumer, lalu disimpan ke MongoDB dan divisualisasikan melalui dashboard interaktif.

## Arsitektur

```
FastF1 API ──► Producer ──► Kafka ──► Consumer ETL ──► MongoDB (Time-Series)
                                                            │
                                                      FastAPI Backend
                                                            │
                                                      React Dashboard
```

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

### 2. Jalankan Docker Container (Zookeeper, Kafka, MongoDB)

Jalankan infrastruktur (Zookeeper, Kafka, dan MongoDB) menggunakan Docker Compose:

```bash
docker compose up -d zookeeper kafka mongodb
```

Tunggu sekitar **15-30 detik** sampai semua container siap. Verifikasi status container:

```bash
docker compose ps
```

Pastikan ketiga container (`zookeeper`, `kafka`, `mongodb`) berstatus **running**.

> [!TIP]
> Anda bisa mengecek log masing-masing container dengan:
> ```bash
> docker compose logs zookeeper
> docker compose logs kafka
> docker compose logs mongodb
> ```

### 3. Buat Virtual Environment Python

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

### 4. Install Dependencies Python

```bash
pip install -r requirements.txt
```

### 5. Jalankan Producer (Streaming Data Telemetri ke Kafka)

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

**Environment variables opsional:**

| Variable | Default | Keterangan |
|----------|---------|------------|
| `KAFKA_BOOTSTRAP_SERVERS` | `localhost:9092` | Alamat Kafka broker |
| `KAFKA_TOPIC` | `f1-telemetry-live` | Nama Kafka topic |
| `KAFKA_CONTROL_TOPIC` | `f1-stream-control` | Topic permintaan sesi dari dashboard |
| `STREAM_DELAY` | `0.05` | Jeda antar pesan (detik). Gunakan `0.25`-`0.5` untuk demo live |

Pilih minimal satu pembalap di dashboard. Batas awal adalah 5 lap dan dapat diubah sebelum menekan **Apply Filter**.

### 6. Jalankan Consumer ETL (Kafka → MongoDB)

Buka terminal baru lagi (pastikan virtual environment aktif), lalu jalankan:

```bash
python streaming/consumer_etl.py
```

Consumer akan:
- Membaca pesan dari Kafka topic `f1-telemetry-live`
- Membersihkan dan memvalidasi data (via `cleaner.py`)
- Menyimpan data ke MongoDB collection `telemetry_live` (Time-Series)
- Menyimpan ringkasan waktu lap dan sektor ke collection `lap_times` (Time-Series)

### 7. Jalankan FastAPI Backend

Buka terminal baru lagi (pastikan virtual environment aktif), lalu jalankan:

```bash
uvicorn backend.main:app --reload --host 0.0.0.0 --port 8000
```

Backend akan berjalan di **http://localhost:8000**.

Buka dokumentasi API interaktif di browser:
- **Swagger UI:** [http://localhost:8000/docs](http://localhost:8000/docs)
- **ReDoc:** [http://localhost:8000/redoc](http://localhost:8000/redoc)

### 8. Jalankan Frontend Dashboard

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
3. **Pilih 2 Pembalap** — Untuk perbandingan head-to-head (maks. 2 pembalap).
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
