# Pesan untuk pengembang CGS Pay — webhook & Relay

Berkas ini berisi teks siap-salin. Blok abu-abu di bawah bisa disalin apa adanya (tombol **Copy** pada blok kode).
Jangan pernah menyertakan `CGS_WH_SECRET`, `CGS_APP_API_KEY`, atau token diag di dalam pesan.

---

## 1. Versi lengkap (email / tiket dukungan)

```text
Topik: Webhook aplikasi quran-cgs — 401 invalid_signature pada Tes webhook dan delivery Relay tertahan

Halo tim CGS Pay,

Kami mengintegrasikan CGS Pay di aplikasi QuranKu dengan data berikut:

- App ID          : quran-cgs (status ACTIVE)
- Webhook URL     : https://quran.cgs.my.id/api/cgs/webhook
- Metode          : QRIS (POST /api/v1/payments/create, status GET /api/v1/payments/{id})
- Build endpoint  : cgs-routes-2026-12 (GET /api/cgs/webhook menjawab 405 + build ini)

Ada dua masalah yang kami alami.

MASALAH 1 — Tes webhook selalu gagal
Tombol "Tes webhook" di dasbor selalu menjawab HTTP 401 dengan pesan invalid_signature
(terakhir 18 Des 2026 pukul 15.27, sebelumnya 16 Des 2026 pukul 12.14).
Permintaan tersebut sampai ke endpoint kami (tercatat di sisi kami), jadi yang gagal hanya
verifikasi tanda tangan — bukan jangkauan jaringan.

MASALAH 2 — Delivery Relay tertahan / masuk Dead Letter
Ada transaksi yang berhasil di mutasi CGS Pay, tetapi delivery di Relay tetap PENDING dan
transaksi sebelumnya berakhir di Dead Letter. Akibatnya status pembayaran di aplikasi kami
tidak pernah berubah menjadi lunas walaupun dana sudah diterima.

Cara kami memverifikasi tanda tangan saat ini (mohon dikoreksi bila keliru):
- Algoritme  : HMAC-SHA256 memakai whSecret aplikasi
- Pesan      : "{timestamp}.{rawBody}"
- Header     : X-CGS-Signature (prefix "sha256="), X-CGS-Timestamp (detik, 10 digit),
               X-CGS-Event-Id
- Jawaban    : 200 bila sah (termasuk webhook.test dengan challenge), non-2xx bila perlu diulang

Kami sudah melonggarkan verifikasi agar kompatibel: menerima X-CGS-Signature, X-Signature,
X-Webhook-Signature, dan X-Hub-Signature-256; digest hex maupun base64; dengan atau tanpa
prefix sha256= / v1=; atas pesan ts.body maupun body saja; serta stempel waktu detik atau
milidetik. Hasilnya masih 401.

Mohon dibantu menjawab:
1. Spesifikasi persis tanda tangan webhook: nama header, string yang ditandatangani (body
   mentah saja, ts.body, atau lain), encoding digest (hex/base64), ada/tidak prefix, dan
   satuan timestamp.
2. Apakah whSecret yang dipakai Relay sama persis dengan yang tampil di dasbor aplikasi kami?
   Bila memungkinkan mohon rotasi/regenerate, lalu sampaikan nilai terbaru lewat kanal aman
   (jangan di tiket publik).
3. Format X-CGS-Event-Id, dan apakah field "id" di body dijamin sama dengan header tersebut.
4. Kebijakan retry Relay: berapa kali, jeda berapa lama, dan apakah tanda tangan/timestamp
   dibuat ulang saat retry atau memakai header asli. Bila memakai header asli dengan toleransi
   umur 5 menit, semua retry akan selalu ditolak.
5. Kebijakan Dead Letter: apakah bisa di-replay sendiri, dan apakah ada API/log delivery
   (status, kode respons, isi respons) yang bisa kami akses.
6. Contoh potongan kode (Node/Go/PHP) yang benar-benar dipakai Relay untuk membuat
   X-CGS-Signature.

Di sisi kami, endpoint sudah diperbarui dan aktif. Kami juga menjalankan rekonsiliasi
server-to-server lewat GET /api/v1/payments/{payment_id} agar transaksi tertahan tetap bisa
dilunasi, tetapi kami ingin jalur webhook berjalan normal seperti seharusnya.

Mohon konfirmasi setelah diperiksa, atau kabari bila tim Anda memerlukan ID delivery/event
yang gagal dari sisi kami.

Terima kasih.
Pengelola aplikasi QuranKu
```

---

## 2. Versi singkat (WhatsApp / chat)

```text
Halo, minta bantuan soal webhook CGS Pay untuk aplikasi quran-cgs (status ACTIVE).

1) Tombol "Tes webhook" di dasbor selalu 401 dengan pesan invalid_signature (18 Des 15.27 dan
   16 Des 12.14). Permintaan sampai ke endpoint kami, jadi yang gagal hanya verifikasi tanda
   tangan.

2) Ada transaksi yang sukses di mutasi, tapi delivery Relay tetap PENDING dan yang sebelumnya
   masuk Dead Letter, sehingga status di aplikasi kami tidak pernah jadi lunas.

Webhook kami: https://quran.cgs.my.id/api/cgs/webhook (build cgs-routes-2026-12).
Sisi kami memakai HMAC-SHA256 atas "{timestamp}.{rawBody}" dari header X-CGS-Signature, dan
sudah kami coba terima juga varian hex/base64, dengan/tanpa prefix sha256= atau v1=, pesan
ts.body maupun body saja, serta timestamp detik/milidetik — tetap 401.

Mohon dibantu:
- spesifikasi persis pembuatan X-CGS-Signature (header, string yang ditandatangani, encoding,
  satuan timestamp);
- memastikan whSecret yang dipakai Relay sama dengan yang di dasbor aplikasi kami (boleh
  dirotasi, kirim lewat kanal aman);
- apakah retry Relay memakai timestamp asli atau dibuat ulang;
- cara replay delivery yang sudah Dead Letter dan apakah ada API log delivery.

Tanpa menyertakan rahasia apa pun di chat ini. Terima kasih.
```

---

## 3. English version (for their engineering team)

```text
Subject: Webhook for app quran-cgs — 401 invalid_signature on webhook test, and Relay deliveries stuck

Hello CGS Pay team,

We integrate CGS Pay in our app QuranKu:

- App ID        : quran-cgs (status ACTIVE)
- Webhook URL   : https://quran.cgs.my.id/api/cgs/webhook
- Method        : QRIS (POST /api/v1/payments/create, status GET /api/v1/payments/{id})
- Endpoint build: cgs-routes-2026-12 (GET /api/cgs/webhook returns 405 with this build id)

Issue 1 — The dashboard "Test webhook" button always fails
It returns HTTP 401 with "invalid_signature" (last on 18 Dec 2026 15:27, previously 16 Dec 2026
12:14). The request does reach our endpoint (we log every call), so only the signature check
fails — this is not a reachability problem.

Issue 2 — Relay deliveries stay PENDING or land in Dead Letter
A payment succeeded in the CGS Pay mutation list, but the Relay delivery stayed PENDING, and an
earlier one ended in Dead Letter. As a result our app never marks the payment as paid even though
the money was received.

How we currently verify the signature (please correct us if wrong):
- Algorithm : HMAC-SHA256 with the application whSecret
- Message   : "{timestamp}.{rawBody}"
- Headers   : X-CGS-Signature (with "sha256=" prefix), X-CGS-Timestamp (seconds, 10 digits),
              X-CGS-Event-Id
- Response  : 200 when valid (including webhook.test with challenge), non-2xx to trigger retries

We already relaxed verification for compatibility: we accept X-CGS-Signature, X-Signature,
X-Webhook-Signature and X-Hub-Signature-256; hex or base64 digests; with or without the
sha256=/v1= prefix; over "ts.body" or over the raw body only; and second- or millisecond
timestamps. It still returns 401.

Could you please clarify:
1. The exact signature specification: header name, the signed string (raw body only, ts.body,
   or something else), digest encoding (hex/base64), prefix or not, and timestamp unit.
2. Whether the whSecret used by the Relay is exactly the one shown in our dashboard. If possible,
   rotate/regenerate it and share the new value over a secure channel (not in a public ticket).
3. The X-CGS-Event-Id format, and whether the body "id" is guaranteed to equal that header.
4. Relay retry policy: how many attempts, what backoff, and whether the signature/timestamp is
   recomputed on retry or reuses the original headers. If it reuses the original timestamp with a
   5-minute tolerance, every retry will always be rejected.
5. Dead Letter handling: can we replay it ourselves, and is there a delivery API/log (status,
   response code, response body) we can access.
6. A code snippet (Node/Go/PHP) of the exact logic the Relay uses to build X-CGS-Signature.

On our side the endpoint is updated and deployed. We also run a server-to-server reconciliation
via GET /api/v1/payments/{payment_id} so stuck payments can still be settled, but we want the
webhook path to work normally as intended.

Please confirm once checked, or tell us if you need the failing delivery/event IDs from our side.

Thank you,
QuranKu maintainer
```

---

## 4. Data yang perlu Anda siapkan sebelum mengirim

| Keperluan | Nilai |
| --- | --- |
| App ID | `quran-cgs` |
| Webhook URL | `https://quran.cgs.my.id/api/cgs/webhook` |
| Penanda build | `cgs-routes-2026-12` (dari `GET /api/cgs/webhook`) |
| Waktu tes gagal | 18 Des 2026 15.27 dan 16 Des 2026 12.14 (dari dasbor) |
| Hasil diagnosa | `GET /api/cgs/diag?token=…` → `last_webhook` (`reason`, `sig_header`, `sig_len`, `sig_form`) |

Petunjuk membacanya:

- `reason: "invalid_signature"` + `sig_form: "hex"`/`"base64"` → format tanda tangan berbeda; masalah ada di sisi mereka.
- `webhook_secret.api_key_prefix: true` → yang tersimpan di Cloudflare adalah API key, bukan webhook secret (salah tempel).
- `webhook_secret.long_enough: false` → nilai secret terpotong saat disimpan.
- `last_webhook.reason: "stale_timestamp"` sebelum perbaikan → bukti retry memakai header asli; layak ditanyakan pada poin 4.
