# Auto Aim Cam

Kamera berbasis web untuk iPhone yang membantu membidik foto: AI mencari objek paling menarik, memberi arahan geser HP, zoom otomatis, mengecek cahaya dan kemiringan, lalu menjepret otomatis. Setelah itu foto bisa diberi filter, diatur, diberi bingkai, dan disimpan ke app Foto.

**Buka:** https://zhngyming.github.io/auto-aim-cam/

## Cara pasang di iPhone

1. Buka link di atas lewat **Safari**.
2. Ketuk tombol **Share**, lalu pilih **Add to Home Screen** (Tambahkan ke Layar Utama).
3. Buka **Auto Aim Cam** dari ikonnya, lalu izinkan **Kamera** dan **Gerakan & Orientasi**.

## Fitur

- Cari bidikan otomatis (80 jenis benda umum + deteksi objek menonjol)
- Kotak bidik yang mengikuti objek dan arahan "geser HP ke …"
- Zoom digital otomatis (sampai 3×), rasio 3:4 / 4:5 / 1:1 / 9:16, garis grid
- Cek cahaya (gelap, silau, melawan cahaya, cahaya hangat) dan garis level
- Jepret otomatis saat posisi pas dan HP stabil (bisa dimatikan)
- Editor: 8 gaya, 5 pengaturan, 4 bingkai, cap tanggal, simpan lewat lembar Share

## Privasi

Semua pemrosesan AI berjalan langsung di HP. Foto tidak dikirim ke server mana pun.

## Komponen pihak ketiga

- [MediaPipe Tasks Vision](https://github.com/google-ai-edge/mediapipe) 0.10.21 (Apache License 2.0) — `vendor/mediapipe/`
- Model EfficientDet-Lite0 dari MediaPipe (Apache License 2.0) — `models/`
