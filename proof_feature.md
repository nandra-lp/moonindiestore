# Unggah bukti pembayaran

## Ringkasan

Fitur ini menyimpan **bukti pembayaran saja** di bucket privat Supabase Storage. Data order tetap berada di Cloud Firestore. Gambar produk, desain custom, dan file lain tetap menggunakan Firebase Storage seperti sebelumnya.

Bucket yang digunakan bernama `payment-proofs`. Migration `supabase/migrations/20261110220000_create_private_payment_proofs_bucket.sql` mengonfigurasi bucket privat dengan batas 5 MB dan MIME type JPG, PNG, serta WebP. Status bucket pada project Supabase perlu diverifikasi saat deployment.

## Alur unggah

1. Customer memilih file gambar JPG, PNG, atau WebP dengan ukuran maksimal 5 MB. Form menampilkan progres unggah.
2. Aplikasi mengirim Firebase ID token ke `POST /api/payment-proofs/upload-url`.
3. Server memverifikasi token dengan Firebase Admin, lalu membaca order dan profil customer dari Firestore. Server hanya menerbitkan URL unggah jika:
   - pengguna memiliki role `customer` dan email terverifikasi jika diwajibkan oleh profil;
   - order tersebut milik pengguna;
   - order berstatus `diproses`, siap diproses, memakai metode BCA/QRIS, dan pembayaran belum terverifikasi.
4. Server membuat signed upload URL Supabase untuk object key unik `bukti-pembayaran/{orderId}/{firebaseUid}/{uploadId}` tanpa upsert. Browser mengunggah file langsung ke URL tersebut; service-role key tidak pernah dikirim ke browser.
5. Setelah unggah selesai, aplikasi memanggil Route Handler Next.js dengan Firebase ID token. Server memeriksa objek di bucket, memvalidasi ulang kepemilikan dan status order, lalu menyimpan status, path, nama file, MIME type, ukuran, dan waktu pembuatan objek ke dokumen order di Firestore. ID dokumen order menjadi referensi transaksi dan `bukti_pembayaran_url` berisi penanda `supabase:private`. Client tidak dapat mengubah metadata pembayaran langsung.

Jika upload berhasil tetapi finalisasi Firestore gagal, file tetap berada di Supabase. Customer dapat mencoba finalisasi kembali tanpa mengunggah ulang selama halaman masih terbuka.

## Akses dan penghapusan

- Bucket privat; file tidak dapat dibuka melalui URL publik.
- Customer hanya dapat meminta URL baca untuk bukti order miliknya.
- Admin dan owner dapat meminta URL baca untuk memeriksa bukti.
- Endpoint baca menerbitkan signed URL dengan masa berlaku 60 detik.
- Customer dapat menghapus bukti Supabase yang belum terverifikasi untuk order miliknya; server membersihkan metadata Firestore dan objek Storage.
- Setiap upload menggunakan object key unik dan tidak dapat menimpa bukti sebelumnya menggunakan signed URL yang sama. Setelah bukti baru difinalisasi, server membersihkan versi lama pada order tersebut.
- Penghapusan order menunggu keberhasilan penghapusan bukti Supabase. Ketika order lama masih menunjuk Firebase Storage, proses penghapusan tetap memakai Firebase seperti sebelumnya.
- Bukti Firebase yang sudah tersimpan tetap dapat dibuka melalui URL lama. Bukti lama tidak dipindahkan otomatis.

## Konfigurasi environment

Set variabel berikut di environment aplikasi Next.js. Kredensial server tidak boleh tersedia di bundle browser:

| Variabel | Penggunaan | Rahasia? |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Header API untuk unggah dengan signed URL di browser | Tidak; publishable/anon key |
| `SUPABASE_URL` | URL project Supabase untuk Next.js server | Tidak |
| `SUPABASE_SERVICE_ROLE_KEY` | Akses Supabase Storage dari Next.js server | **Ya — rahasia server** |
| `FIREBASE_PROJECT_ID` | Project ID yang dipakai Firebase Admin | Tidak |
| `FIREBASE_SERVICE_ACCOUNT_JSON_BASE64` | Kredensial Firebase Admin jika hosting tidak menyediakan ADC | **Ya — rahasia server** |

Hosting dapat memakai Application Default Credentials untuk Firebase Admin; jika demikian, `FIREBASE_SERVICE_ACCOUNT_JSON_BASE64` tidak diperlukan. `FIREBASE_PROJECT_ID` harus sama dengan project ID Firebase client. Jangan commit atau kirim secret. Jika service-role key pernah terekspos, rotasi key di Supabase.

`NEXT_PUBLIC_SUPABASE_ANON_KEY` harus tersedia saat build Next.js karena digunakan browser untuk permintaan upload bertanda tangan. `SUPABASE_SERVICE_ROLE_KEY` dan kredensial Firebase Admin hanya boleh tersedia pada runtime server. `cors.json` di root proyek mengatur Firebase Storage untuk file produk/desain; file tersebut tidak mengatur CORS Supabase. Untuk upload bukti langsung dari browser, pastikan origin aplikasi diizinkan oleh konfigurasi CORS proyek Supabase.

## Deployment

1. Pastikan bucket `payment-proofs` ada, berstatus private, maksimal 5 MB, dan mengizinkan `image/jpeg`, `image/png`, serta `image/webp`. Migration di atas mengatur nilai tersebut.
2. Pastikan Firebase Admin pada hosting Next.js memakai project yang sama dengan Firebase Auth dan Firestore.
3. Publikasikan `firestore.rules` agar customer tidak lagi memiliki jalur tulis langsung untuk status/metadata Payment Proof.
4. Deploy aplikasi Next.js setelah seluruh environment server tersedia.
5. Uji upload, finalisasi, view, dan delete dengan customer terautentikasi pada order yang eligible. Storage Firebase tidak perlu diaktifkan untuk bukti baru; Firebase Auth dan Firestore tetap diperlukan.

## Pengujian setelah deploy

- Customer dengan order `diproses`, metode BCA/QRIS, status pembayaran `menunggu` dapat mengunggah file yang valid.
- Customer tidak dapat membuat URL unggah untuk order milik pengguna lain.
- Order yang masih `menunggu`, dibatalkan, belum siap, atau sudah terverifikasi tidak dapat menerima bukti.
- File >5 MB atau MIME type selain JPG/PNG/WebP ditolak.
- Setelah unggah, Firestore menyimpan marker `supabase:private`, path object, nama file, MIME type, ukuran, waktu unggah dari Supabase Storage, dan status `bukti_dikirim` pada dokumen order yang menjadi referensi transaksi.
- Customer dan admin/owner yang berhak dapat membuka bukti melalui signed URL; pengguna lain tidak dapat.
- Gambar produk dan desain custom masih berfungsi memakai Firebase Storage.

## Pemecahan masalah

| Gejala / kode respons | Kemungkinan penyebab | Tindakan |
|---|---|---|
| `401 unauthorized` | Token hilang, invalid, kedaluwarsa, dicabut, atau ditolak | Pastikan Bearer token berasal dari project Firebase yang sama; login ulang jika token memang invalid |
| `503 auth-service-unavailable` | Firebase Admin gagal memverifikasi token karena konfigurasi atau layanan | Periksa project ID, ADC/service-account credentials, dan log Next.js server |
| `403 forbidden` | Bukan pemilik order, role tidak sesuai, atau verifikasi email belum selesai | Periksa role/profil Firestore, UID pemilik order, dan status verifikasi email |
| `409 order-not-payable` | Status order/metode pembayaran belum memenuhi syarat | Pastikan order siap dan berstatus `diproses`, metode BCA/QRIS, serta belum terverifikasi |
| `500 server-error` | Firebase Admin atau Supabase Admin tidak tersedia di hosting | Periksa environment server dan log Next.js server |
| Upload jaringan gagal/CORS | Browser gagal mengakses endpoint Supabase atau jaringan terputus | Periksa origin situs, Network tab, dan izin CORS pada proyek Supabase; `cors.json` hanya mengatur Firebase Storage dan tidak memperbaiki CORS Supabase |
| Link bukti tidak dapat dibuka | Marker/path Firestore tidak cocok dengan object di bucket atau signed URL kedaluwarsa | Minta link baru dengan membuka ulang bukti; periksa object `bukti-pembayaran/{orderId}/{uid}/{uploadId}` dan field order |

Jangan pernah mengubah bucket menjadi public untuk mengatasi kegagalan akses. Gunakan endpoint aplikasi dan signed URL yang berumur pendek.
