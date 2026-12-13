# BeShare AI untuk ChatGPT

Server MCP stateless ini menyediakan perbandingan empat pakej daripada halaman harga awam BeShare dan pengiraan prestasi menggunakan fungsi `metrics` dalam `marketing/core.js`. Hanya angka yang dihantar pengguna digunakan untuk pengiraan. Katalog disegarkan setiap lima minit apabila ada permintaan. Server memulangkan ralat jika sumber harga gagal dibaca selepas cache luput.

## Pembangunan

Jalankan arahan berikut dari folder `chatgpt-plugin` menggunakan Node.js 22 atau lebih baharu.

```bash
npm ci
npm test
npm start
```

Alamat pembangunan ialah `http://127.0.0.1:8787/mcp`. Gunakan klien MCP Streamable HTTP untuk proses initialize, tools/list dan tools/call. GET biasa memberikan status 405.

## Staging

Bina imej dengan akar repositori sebagai konteks. Pemetaan port di bawah membenarkan akses dari VPS sendiri. Nama hos untuk penggunaan melalui proksi HTTPS boleh ditetapkan dengan `MCP_PUBLIC_HOST`.

```bash
docker build -f chatgpt-plugin/Dockerfile -t beshare-chatgpt-staging .
docker run -d --name beshare-chatgpt-staging --restart unless-stopped \
  -p 127.0.0.1:18787:8787 beshare-chatgpt-staging
```

Untuk ujian dalaman, sambungkan Secure MCP Tunnel dari VPS ke `http://127.0.0.1:18787/mcp`. Pilih tunnel milik workspace berkenaan semasa membuat plugin peribadi di ChatGPT. Untuk pakej dengan endpoint HTTPS BeShare, jalankan `python3 package_plugin.py "$MCP_HTTPS_URL" /tmp/beshare-ai.zip` dari folder ini. ZIP mengandungi manifest dan takrif sambungan. Server berjalan di Hostinger.

## Ujian penerimaan

- “Saya perlukan AI untuk balas WhatsApp pelanggan. Berapa kos bulan pertama dan bulan seterusnya?” Bandingkan harga dan syarat AI OS dengan halaman rasmi.
- “Belanja RM200, jualan RM800, 20 pertanyaan.” Jangkakan ROAS 4× dan RM10 bagi setiap pertanyaan.
- “Ada 1,000 paparan dan 50 klik.” Jangkakan kadar klik 5%.
- Jika pengguna hanya beri belanja, minta satu angka tambahan yang sesuai. Jika pembahagi sifar, laporkan bahawa metrik itu tidak dapat dikira.
