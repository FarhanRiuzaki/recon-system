# Keputusan SunnyGo

Diperbarui 8 November 2026. DEC-001–008 mempertahankan riwayat sesi Core; DEC-009 dst berasal dari mandat Product Lead Sesi 1 dan arahan pemilik berikutnya. Keputusan rencana tidak berarti perubahan sudah diterapkan.

## Riwayat yang dipertahankan

| ID | Status / sumber | Keputusan, alasan dan batas |
| --- | --- | --- |
| DEC-001 | Diterapkan; README/manifest | Template aplikasi internal/admin yang disalin per produk, paket workspace source-only, bukan penerbitan library. |
| DEC-002 | Diterapkan; source/tes arsitektur | Next BFF menjaga browser boundary, API modular privat memegang data/otorisasi, kontrak shared membatasi drift. |
| DEC-003 | Diterapkan; kernel/modules dan tes concurrency | PostgreSQL menyimpan shared state; transaksi/lock menjaga invariant, tanpa Redis/broker. |
| DEC-004 | Diterapkan; standar UI | Semantic tokens, reusable UI, lima state dan tiga viewport sebagai fondasi konsistensi/aksesibilitas. |
| DEC-005 | Keputusan pemilik; kebijakan Figma | Baseline desain v1.0.0; perubahan berikut memakai duplikat page patch dan menjaga masters/tokens/styles lama. Catatan Core dahulu menyebut migrasi belum diterapkan; kebijakan kini mencatat completed/verified. Rekonsiliasi status lewat DEC-012, bukan mengulang migrasi. |
| DEC-006 | Historis; catatan otorisasi sesi Core | Sesi Core mengintegrasikan checkout/branch ke main dan mempertahankan pekerjaan lain. Bukan instruksi integrasi/deployment baru untuk Sesi 1. |
| DEC-007 | Historis; keputusan pemilik yang dicatat sesi Core | Projects ikut integrasi sebagai contoh end-to-end dengan search migration/tests. Tidak mengubah produk menjadi project management. |
| DEC-008 | Prosedur integrasi Core; catatan tim | Konflik dipadukan berdasarkan perilaku/tes; tooling/cache/worktree lokal di luar produk. Tidak ada integrasi branch baru pada Sesi 1. |

## Keputusan aktif Sesi 1

### DEC-009 — mandat dan target rilis pertama

**Status:** diputuskan dalam perencanaan. **Sumber:** instruksi role pemilik dan jawaban eksplisit “Template siap dipakai lokal; kapasitas belum ditentukan”.

Produk: prioritaskan reproduksibilitas setup, contoh projects dan fondasi akses/UI yang sudah ada. Product Lead menggabungkan keputusan produk dan arsitektur; Designer, Developer, QA tetap memegang bidangnya.

Teknis: pertahankan stack dan boundary yang ada. Staging, provider nyata dan operasi produksi menjadi tahap lanjutan. Alternatif memasukkan seluruh deployment/integrasi sekarang menambah dependency akses dan verifikasi yang tidak dibutuhkan target lokal.

Konsekuensi: OPS-001 menjadi P2 untuk tahap berikutnya; dukungan adapter existing tidak dihapus. Tidak mengklaim template siap produksi. Konteks team.md dari sesi Core akan diselaraskan melalui PL-002.

### DEC-010 — MVP berupa stabilisasi, tanpa fitur domain baru

**Status:** keputusan Product Lead untuk scope kerja saat ini.

Produk: pertahankan auth/account/users/RBAC/audit/dashboard, UI bersama dan contoh projects. Tunda tenant, billing, signup baru, server upload, queue dan domain tambahan. Alternatif menambah modul contoh kedua tidak memperkuat bukti yang belum terpenuhi: projects sudah menguji pola perluasan.

Teknis: zod contracts + API registry + schema/migration + thin page/prefetch + query keys + tests adalah kontrak perluasan minimum. Tanpa database/layanan baru. Mail fire-and-forget dan keterbatasan rotasi encryption key tetap didokumentasikan; bukan janji delivery/recovery produksi.

Konsekuensi: Developer berfokus pada temuan yang direproduksi, bukan refactor umum. Permintaan baru mendapat task/AC dan dampak target sebelum implementasi.

### DEC-011 — timeline bersyarat dan bukti kandidat

**Status:** target perencanaan, bukan komitmen tanggal atau persetujuan rilis.

Skenario awal tanpa implementasi perubahan filter: 7–10 hari kerja bila Developer penuh waktu, Designer/QA masing-masing 2–3 hari fokus/minggu, Product Lead tersedia. Kapasitas aktual belum diketahui. M0 selesai, tugas Ready berjalan paralel, koreksi dibatasi anggaran awal 1–2 hari Developer lalu diestimasi ulang jika melebihi.

Gate: QA menilai revisi kandidat dengan pinned runtime, check/build/budget/E2E dan quick start independen. Bukti Sesi 1 (1.528 tes, Bun host 1.4.4) adalah diagnostik; tidak mengubah verdict QA. Riwayat full E2E dengan dua gagal dan retest tetap disimpan apa adanya. Headroom `/users` hampir nol: target kerja 245 kB, gate resmi tetap 250 kB; jangan menaikkan budget.

Konsekuensi: tanpa kapasitas tidak ada tanggal komitmen. REL-001 harus merekam go/no-go, risiko, owner dan mitigasi. Gagal akses/data/setup/flow inti tidak dapat dilewati untuk rilis lokal. Dampak permintaan filter dijelaskan di DEC-014.

### DEC-012 — rekonsiliasi status desain melalui pemiliknya

**Status:** koreksi sumber perencanaan diterapkan; pembaruan design.md menunggu Designer.

Audit menemukan design.md/backlog lama mengatakan migrasi Figma belum selesai, tetapi standards/figma-versioning.md mencatat completed/verified dengan index dan bukti preservasi. Gunakan catatan kebijakan tersebut sebagai status tertulis terbaru. Sesi 1 tidak mengakses atau mengubah Figma dan tidak mengklaim verifikasi live.

Konsekuensi: DES-001 kini rekonsiliasi dokumen; bukan menjalankan ulang baseline migration. Designer menilai bukti dan memperbarui design.md. Review projects DES-002 menjadi P1. Perubahan Figma selanjutnya tetap memerlukan duplikasi page/patch dan preservasi sesuai kebijakan yang sudah diotorisasi.

### DEC-013 — distribusi dan operasi tidak diasumsikan

**Status:** keputusan distribusi masih terbuka; batas implementasi diputuskan.

Produk: tidak ada LICENSE terlacak; pemilik memilih bentuk distribusi/lisensi melalui PL-003. Product Lead tidak memilih izin distribusi atas namanya. Local-first tidak menyelesaikan keputusan distribusi.

Teknis: tidak membuat tooling/layanan baru sebelum dibutuhkan. Gunakan scripts setup/test/build/budget existing, database uji terpisah, artifacts gitignored. Sebelum tahap deployment, tetapkan RPO/RTO/backup/restore/secret recovery/monitoring dan provider yang aktif melalui OPS-002; buktikan lewat OPS-001/INT-001.

Konsekuensi: rilis template dan deployment memiliki gate berbeda. Missing staging tidak menghalangi template lokal; missing keputusan distribusi tetap perlu ditutup sebelum distribusi rilis.

### DEC-014 — arah perubahan filter dari pemilik

**Status:** kebutuhan posisi/perilaku disetujui pemilik; detail desain dan implementasi belum diterapkan.

**Sumber:** permintaan review dengan referensi Filter Panel: komponen filter sendiri, default collapse, floating di kanan layar dan tombol tidak berada di header tab.

Produk: terima arah tersebut. Audit source menunjukkan FilterLayout sudah shared/default closed, tetapi trigger berada di Panel toolbar dan panel desktop sticky dalam flex gutter yang menyempitkan hasil. Rekomendasi Product Lead adalah launcher pada tepi kanan dan panel floating overlay dengan kelompok field; Designer memutuskan posisi rinci, ukuran, dismissal, responsive dan perlindungan kontrol/fokus.

Teknis: evolusi shared component existing; pertahankan draft/Apply, URL/Back/saved views, active chips/badge dan API. Referensi visual bukan mandat menambah facet counts, field domain baru atau multiselect. Scalar contracts tetap; counts yang tidak ada tidak boleh dipalsukan atau dihitung dari page yang sedang tampil. Tidak ada endpoint/schema/dependency baru untuk perubahan posisi ini.

Tradeoff: overlay menjaga lebar hasil tetapi dapat menutupi kontrol/fokus; Designer wajib menangani collision/viewport, QA membuktikannya. Alternatif gutter existing lebih mudah menjaga hasil selalu terlihat namun tidak memenuhi arah floating layar pemilik. Arahan pemilik menggantikan ketentuan lokasi trigger toolbar lama; Designer/Developer menyelaraskan standar/test saat menerapkannya.

Urutan: FIL-DES-001 → FIL-DEV-001 → FIL-QA-002; QA menyusun skenario bersamaan dengan desain. Review dan paket handoff dilakukan sekarang. Jika implementasi diambil sebelum rilis MVP, estimasi tambahan Designer 0,5–1 hari, Developer 1–2 hari, QA 0,5–1 hari; jalur kritis berpotensi bertambah 2–3 hari menjadi target **9–13 hari kerja** pada skenario kapasitas yang sama. Angka ini bersyarat hasil desain/diagnosis, bukan janji atau klaim penugasan sesi lain. Tidak ada kode UI diubah oleh Product Lead dalam review ini.

## Status koordinasi Sesi 1

Inventory menemukan sesi sunny-designer, sunny-developer dan sunny-qa. Read-only status mengonfirmasi hasil migrasi baseline Designer, Developer menunggu penugasan, dan QA memiliki pekerjaan/bukti sendiri. Percobaan awal ditolak dengan `already has an active writer`. Retry berikutnya atas instruksi pemilik berhasil: send_message_to_thread mengembalikan threadId tanpa error untuk Designer `01a1ba80-2190-7240-b31d-74865833dbe7`, Developer `01a1baa4-a415-7212-a49b-c19f784f64eb` dan QA `01a1baa5-df70-7c03-ada0-b73bff5ac6e5`. Handoff sudah dikirim; pelaksanaan/hasil belum dinyatakan selesai. Perubahan qa.md dari QA dipertahankan; Product Lead hanya mengedit empat dokumen miliknya.

### DEC-015 — triase koreksi yang sudah dibuktikan

**Status:** diotorisasi Product Lead; implementasi/penutupan temuan belum dinyatakan selesai. Sumber: handoff Developer, design.md DES-002A/B, qa.md S4-BUG-001/002/003 dan S4-TEST-001, serta pembacaan source ProjectForm/useLeaveGuard/budget script.

Produk: S4-BUG-003 P0 karena gate memberi false pass; DES-002A P0 karena Cancel menghilangkan draft tanpa konfirmasi. DES-002B dan S4-BUG-001/002 P1, wajib diperbaiki sebelum kandidat lokal. Severity QA tetap S3 untuk tiga bug S4; Product Lead tidak mengubahnya. S4-TEST-001 P1 untuk diagnosis terbatas, belum dinyatakan bug produk atau fixed. Baseline belum layak rilis: gate tepat-byte dan satu full E2E masih gagal meskipun check serta retest tertentu lulus.

Teknis: bandingkan byte tanpa rounding pada batas yang sama, 250×1024 = 256.000; pembulatan hanya tampilan. Kurangi bundle melalui patch terukur tanpa menaikkan budget atau mengubah cakupan hitung. Form menggunakan tujuan internal deterministik dan guard Cancel yang konsisten, field-linked duplicate, validasi canonical trim dan stale notice/Retry yang mempertahankan draft. Ekstensi minimal backward-compatible useLeaveGuard diizinkan untuk explicit Cancel; tidak memperluas ke native Back/Forward, command palette atau intersepsi router global. Perubahan guard mendapat review Product Lead dan test boundary yang berlaku sebelum merge; Developer tetap pemilik implementasi.

Tradeoff: kehilangan draft dan kejujuran gate didahulukan dari polish atau fitur baru. Normalisasi, duplicate dan stale memperbaiki kontrak/perilaku existing, tidak membutuhkan endpoint/schema/concurrency baru. Spesifikasi Designer boleh diimplementasikan untuk koreksi tersebut; Figma In review dan implementasi belum approved tetap dicatat sampai review ulang. Tidak ada persetujuan publikasi/library/deployment.

Konsekuensi: DEV-003 Ready dengan child finding/AC di backlog, tidak menunggu DEV-001 selesai. DEV-002 In progress sesuai pengakuan Developer. Koreksi awal diperkirakan 1,75–3 hari Developer plus diagnosis ≤0,5 hari; gate/bundle bagian DEV-002 tidak dihitung dua kali. Jika melebihi anggaran/cadangan, target bersyarat bergeser hingga 1–2 hari; Developer mengonfirmasi estimasi sebelum komitmen. Desain filter dan perencanaan QA tetap paralel. QA memverifikasi ID perbaikan pada revisi kandidat yang sama dan melaporkan fail/skip apa adanya; Product Lead tidak menutup temuan dari klaim patch.

Pembaruan handoff DEC-015: Developer menerima triase dan estimasi 1,75–3 hari fokus + diagnosis ≤0,5 hari. Ia melaporkan regression gate fail dahulu lalu pass dan baseline pinned `/users` 256.048 byte; ini laporan implementor, belum penutupan QA. DEV-001 install/setup/ulang seed dilaporkan lulus, browser smoke masih berjalan. Risiko race filter, guard focus dan budget dicatat; diff guard tetap menunggu review Product Lead sebelum merge.

Review lanjutan DEC-015: Product Lead membaca setup-results/fresh-smoke-results Developer baseline 2ba4b9f; DEV-001 selesai sebagai tugas reproduksi setup, tanpa sign-off rilis. Guard diff additive opener/restoreFocus dan Cancel Link internal diterima sebagai arah implementasi, **belum persetujuan merge**. Review menemukan disabled pada anchor callsite tidak cukup untuk mencegah Cancel selama saving ketika guard off; Developer/QA menerima handoff blocker dan regression pending pointer/Enter, draft/payload serta dirty/clean create/edit. Native Back/Forward tetap di luar scope. FIL-QA-001 selesai menurut laporan/matriks QA; FIL-QA-002 dan QA-REL-001 tetap conditional, slot build/database QA terpisah disepakati tanpa eksekusi baru.

Review source berikutnya DEC-015: pending Cancel kini native disabled button, seluruh kontrol form dalam disabled fieldset dan save memakai synchronous latch. Temuan anchor-disabled tertangani pada source yang dibaca; guard additive/internal Link diterima sebagai hasil review source, bukan klaim regresi lulus/merge approval. Satu tes invalid input memakai Enter sesudah observasi blur-validation menggeser submit; keyboard test tidak menggantikan bukti pointer. Artifact observasi dipertahankan, QA memasukkan pointer/pending/focus dalam CANCEL-T01–08; tidak ada refactor shared form baru yang diotorisasi dari observasi tunggal ini.

### DEC-016 — pemisahan kode menu akun untuk menutup budget

**Status:** patch terbatas diotorisasi dalam DEV-002; hasil ukuran/perilaku belum diterima sebagai lulus. Developer melaporkan kandidat filter menghasilkan `/users` 256.717 byte (+717) dan `/audit/auth` 256.065 byte (+65) di atas 256.000. Desktop terkait dilaporkan 23 pass/23 skip, bukan gate lintas viewport atau hasil QA independen. NO-GO dipertahankan.

Produk: pertahankan trigger avatar/nama dan seluruh aksi akun; tidak ada fitur atau perubahan desain baru. Teknis: isi menu akun boleh dimuat pada pembukaan pertama, memakai deferred root existing dan fallback recoverable, untuk mengurangi JS awal common shell. Ini alternatif lebih kecil daripada refactor aplikasi atau menaikkan budget; estimasi penghematan bukan bukti sampai build diukur.

Review source WIP menemukan risiko loading DropdownMenuContent mengonsumsi flag keyboard-open one-shot sebelum item nyata siap, serta fallback generic ChunkBoundary di luar konten menu. Developer wajib membuktikan first keyboard open dengan chunk ditunda/ditolak, fokus item enabled, Escape/reopen dan fallback/reload yang dapat dioperasikan di konteks menu. Profile/security/sessions/theme/palette/density/shortcuts/logout, compact rail dan phone drawer tetap bekerja. Jangan mengubah logout/API/auth atau shared deferred protocol secara luas tanpa diagnosis tambahan. Semua route dihitung ulang tepat-byte pada kandidat; QA/Designer menilai perilaku yang terdampak.

Pengukuran geometri akhir filter boleh menunggu settleAnimations, karena panel memakai enter transform; assertion lebar hasil/posisi/fokus tidak dihapus. Reduced motion, resize dan navigasi keyboard tetap dicakup. Ini penerimaan metode ukur akhir, bukan penghapusan pemeriksaan gangguan interaksi saat transisi.

### DEC-017 — sidebar filter Bifrost, auto-apply dan multiselect

**Status: keputusan aktif dari instruksi pemilik terbaru**, menggantikan ketentuan modal/scalar/draft-Apply DEC-014 dan spesifikasi FIL-DES-001. Referensi pengguna: CleanShot 2026-11-08 at 18.42.38@2x.png (bentuk open) dan 18.44.01@2x.png (expanded vs collapsed rail). Kode/tes lama tidak dihapus sebagai riwayat; hasil lulusnya tidak membuktikan kebutuhan baru.

Produk: default collapsed berupa rail vertikal floating kanan dengan toggle, ikon, label Filters dan badge; expanded menjadi sidebar berkelompok seperti referensi. Desktop nonmodal tanpa scrim yang menghalangi hasil; Designer menentukan ukuran/offset dan penanganan fokus/coverage serta phone variant. Checkbox mendukung banyak pilihan dalam satu group; pilihan langsung berlaku tanpa Apply, panel tetap terbuka. Clear all langsung menghapus kriteria filter. Tidak ada perubahan radio untuk form domain, theme, density atau saved-view picker; perubahan checkbox hanya field kategori pada filter list. Search tetap text; Roles yang hanya memiliki search tidak diberi kategori palsu. Tidak menambah Outcome/Team/Model ke domain starterkit atau angka facet dummy. Facet count server belum diminta sebagai fitur terpisah.

Teknis/semantik yang diputuskan:

- OR di dalam group, AND antar-group. Tidak terpilih = tidak ada batasan group. Memilih seluruh status tetap mempertahankan checkbox/URL pilihan, meskipun hasilnya setara Any. Users dengan dua role cukup memegang salah satunya dan tidak terduplikasi.
- Gunakan nama key query lama dan **repeated parameters** untuk multi: `status=active&status=archived`, `role=Admin&role=Viewer`. Scalar lama tetap diterima sebagai singleton; jangan split comma karena nama role dapat mengandung comma. Browser canonical: dedupe exact string, sort UTF-16 code-unit ordinal stabil, append setiap nilai, omit group kosong; query keys/prefetch/views menggunakan bentuk canonical yang sama. Case-insensitive matching role yang sudah ada tetap dipertahankan.
- API menerima string atau array string pada field kategori: users role/status, projects status, permissions module, activity action, auth log event/method. Array maksimum **50 elemen raw per field sebelum dedupe**; input array kosong berarti tidak membatasi. Enum invalid/unknown, non-string atau >50 memberi 400 sebelum guard pada list GET. Scalar role/action bebas mengikuti batas existing 64 dan unknown yang valid tetap menghasilkan kosong, bukan kesalahan permission; empty scalar legacy tetap no filter, elemen array kosong ditolak. Jangan menambah global route atau migration.
- Normalisasi/SQL predicate dipakai konsisten pada list, count, CSV dan users bulk filter. BulkUserFilter role/status menerima scalar/array sesuai semantik yang sama; BulkUserBody.role untuk assignRole tetap scalar. Gunakan bound values, IN/OR/EXISTS sesuai query builder; jangan mengubah guard, rank, limit 1000 bulk atau cap export. Kontrak/schema docs dan tes query-check-order diperbarui.
- Checkbox: commit segera, history push per aksi pengguna, page 1, tanpa close panel. Search: debounce **300 ms** sesuai keputusan Designer (hanya filter baru; consumer QueryInput lain tidak diubah), Enter/blur/collapse flush nilai terbaru; history replace untuk search. Pending debounce dibatalkan pada Clear all/Back/saved-view/external state, tidak boleh memunculkan filter lama lagi. Rapid toggle harus menggabungkan state terbaru, bukan closure URL stale. Sort/pageSize/header date/refresh tidak ikut dihapus oleh Clear all; text search dan semua category group dibersihkan.
- Badge adalah total opsi checkbox terpilih + satu untuk search nonempty; header date range tidak dihitung. Chip per opsi dapat dihapus tanpa menghapus sibling pilihan; group summary menunjukkan pilihan aktif, tidak ada draft Applied/Unapplied. Loading/error hasil tetap recoverable dengan data sebelumnya sesuai query yang benar; error GET tidak me-reset checked state atau membuka/menutup panel sendiri.
- Back/view/deep link lama dan baru harus roundtrip server prefetch→browser; helper yang masih memakai sp.get/Object.fromEntries harus diaudit agar repeated values tidak hilang. Named saved-view query server dinaikkan dari 300 menjadi **4096 karakter** (kontrak DTO/body, tanpa migration karena kolom text); preference cookie tetap **300 karakter per remembered view**. Jangan memperbesar cookie atau men-truncate pilihan. Di atas 300, hapus remembered view lama untuk halaman itu dan jelaskan bahwa view ini tidak diingat otomatis tetapi dapat disimpan sebagai named view. Di atas 4096, URL/filter tetap bekerja, Save view menjelaskan batas secara recoverable dan tidak mengaku tersimpan. Canonical ordering menghindari view duplikat karena urutan checkbox.
- Static group yang lebih panjang boleh Show more/less menurut Designer. Role options tetap server-paged/searchable; pilihan yang sedang tidak ada di page opsi tidak hilang, dapat dihapus. Error lookup tidak menghapus pilihan atau dianggap hasil kosong sah. UI menolak pilihan ke-51 dengan alasan, selalu boleh uncheck/Clear.

Audit feasibility final: production `kernel/plugins/context.ts` sudah mengganti query dari raw URL melalui firstValues sebelum validasi. Bare Elysia mengubah comma menjadi array, tetapi itu bukan boundary produksi repo ini. Diotorisasi menambah queryValues(url, allowedMultiKeys) pada hook existing: getAll raw hanya untuk enam key kategori di shared pure allow-list, scalar lain tetap first value, prototype-safe. Tidak ada plugin/route hook baru; JSON literal tetap nilai string literal, bukan format array alternatif. Developer wajib membuktikan comma/Unicode/repeats dan 400 sebelum guard pada pin 1.4.3/route nyata. Proposal singkat plural JSON-array lewat pesan dibatalkan setelah audit boundary ini; kontrak final tertulis tetap repeated key. Tidak ada dependency baru yang diperlukan. Developer memilih detail generics/helpers, tetap murni di lib/shared dan kontrak shared tanpa zod client.

Tradeoff: ini perubahan FE+kontrak/API, bukan sekadar mengganti radio menjadi checkbox atau memfilter page browser. Pemilik secara eksplisit meminta multiselect/auto-apply; perluasan kontrak kini diotorisasi, menggantikan pembatas scalar sebelumnya. Pertahankan bugfix/account-menu yang sudah dikerjakan; tidak mengulang setup atau provider work tanpa perubahan terkait.

Urutan: FIL-DES-002 dan FIL-API-001 paralel; FIL-DEV-002 mengikuti handoff desain per bagian/kontrak; FIL-QA-003 menyusun skenario sekarang, FIL-QA-004 memverifikasi kandidat terbaru. Developer mengestimasi **3,5–5 hari fokus** untuk FE+API/contract/tests+budget, menggantikan estimasi filter lama 1–2 hari; Designer/QA mengonfirmasi effort. Target skenario lokal dengan perubahan filter kini **12–18 hari kerja**, menggantikan 9–13 sebelumnya, kapasitas belum diketahui sehingga bukan komitmen. Prioritaskan rail/live multi sekarang; polish yang tidak menghalangi acceptance ditunda. Keputusan rilis tetap NO-GO sampai kandidat terbaru lulus dan Designer/QA mereview.

Klarifikasi final lintas role: **wire repeated singular keys; bukan plural JSON**. Search debounce 300 ms memakai **history replace**, checkbox (termasuk flush search) dan Clear all satu **history push**. Geometri Designer diterima: rail fixed 48 px dengan constant end clearance 64 px pada ≥md, expanded 320 px tanpa tambahan gutter; hasil identik closed/open. Desktop nonmodal, outside pointer/focus boleh melanjutkan aksi target sambil collapse tanpa mencuri fokus; phone launcher horizontal + modal sheet live. Ketentuan ini menggantikan pesan-pesan sementara yang saling menyilang sebelum audit production boundary.

Review boundary awal DEC-017: queryValues raw getAll allow-list, context existing dan predicate projects IN dibaca Product Lead; tidak ditemukan blocker source pada diff awal tersebut. Pengujian luas/QA tetap menunggu kandidat. Internal JSON string codec tidak mengotorisasi JSON decoding pada URL publik: legacy nama role JSON-looking harus dipertahankan literal melalui raw getAll→internal encoding; regression URL/SSR/browser/view wajib meliputnya. Empty scalar dan array kosong diperlakukan Any; elemen array kosong tetap invalid. Developer melaporkan tests projects/boundary red→green; bukan penutupan FIL-API-001.

Review predicate DEC-017: users EXISTS menghindari duplikasi, audit list/CSV tetap shared predicate dan permission module OR prefix sesuai arah. Developer diminta menjaga normalisasi role case-insensitive pada PostgreSQL kedua sisi seperti baseline; memindah lower input ke JavaScript memerlukan bukti parity Unicode/collation, bukan asumsi. Ini kompatibilitas existing, bukan aturan akses baru. QA menyelesaikan FIL-QA-003 dan mengestimasi 2–3 hari fokus total perencanaan+kandidat+retest, tanpa menghitung gate QA-REL dua kali; FIL-QA-004 tetap menunggu kandidat.

Handoff desain DEC-017 selesai: FIL-DES-002 memenuhi spesifikasi dan paket handoff, Figma v1.0.2 In review (review190:5669/spec193:8299). Product Lead membaca final-audit Designer:20pages,8viewport+6state,2486editable nodes/604resolved instances/0raster, resultrect rail/open identik1062×527, predecessor v1.0.1 terjaga. Header Clear all satu baris dan separator telah dikoreksi Designer. Ini menerima arah/paket desain untuk implementasi, bukan mengesahkan runtime; FIL-DEV-002 dapat meneruskan UI terbaru dan FIL-QA-004/visual review tetap menunggu kandidat.

Triase DES-FIL-002A: P1 dalam FIL-DEV-002, koreksi expected geometry yang sudah disepakati. Designer melaporkan runtime panel top128 ketika actualheader56+gap16 seharusnya72; Product Lead mengonfirmasi source portal memakai root topbar112 sementara rail di app-shell mendapat56. Developer/QA sudah menerima handoff inheritance/offset fix, test rail/open/header/timecontrol/resize dan capture railclosed+checkboxexpanded. Ini source review + bukti Designer, bukan reproduksi QA atau approval implementasi.

Koreksi geometri DES-FIL-002A dari Designer: oracle adalah actual rendered header bottom+16, minimum16 ketika offscreen. Contoh Projects header y8+h56 berarti top80; angka72 awal hanya height+gap dan mengabaikan shell inset8, sehingga tidak dipakai assertion. Top128 tetap mismatch menurut bukti Designer. Developer/QA menerima koreksi ini; tidak ada perubahan arah visual atau global token baru.

### DEC-018 — anchor filter di bawah PageHeader, sejajar konten pertama

**Status: keputusan aktif dari revisi pemilik**, menggantikan seluruh oracle posisi global shell-header bottom+16, top72/top80 dan DES-FIL-002A sebelumnya. Screenshot pemilik menunjukkan rail menutupi Add permissions. Kebutuhan baru: **rail dan expanded sidebar mulai di bawah PageHeader, tepi atasnya sejajar komponen konten utama pertama**; pada Permissions ialah card/table hasil. Tidak menambahkan gap16 lagi terhadap tepi komponen tersebut.

Produk: area judul/deskripsi/aksi PageHeader tetap bebas, khususnya Add permissions. Rail/open memakai titik awal yang sama. Bentuk rail/sidebar, multiple checkbox, auto-apply, Clear all dan kontrak API DEC-017 tidak berubah. Ini revisi anchor, bukan alasan mengulang backend/account/form yang sudah dikerjakan.

Teknis: shared FilterLayout/result/content anchor menjadi sumber posisi; jangan hardcode angka per route atau mengambil tinggi/token navbar global sebagai titik awal. Designer menentukan scroll/sticky/clamp dan phone tanpa menutupi header page atau fokus; Developer memilih mekanisme ref/measurement yang mengikuti reflow, resize dan notice/loading. Package UI tetap tidak mengimpor aplikasi. Capture default rail dan open checkbox harus menunjukkan actual first component bbox dan PageHeader actions, bukan hanya panel.

Urutan: FIL-DES-003 segera menyerahkan koreksi geometry; FIL-ANCHOR-001 mengimplementasikan dalam kandidat FIL-DEV-002; FIL-QA-004 mengganti oracle posisi dan merekam bahwa expected lama superseded, tanpa mengubah hasil fail lama menjadi pass. Jika Figma diubah, duplikasi area affected menjadi patch berikutnya v1.0.3 dan pertahankan v1.0.2. Desain/implementasi belum dinyatakan selesai dari pengiriman handoff.

Dampak: koreksi FE/geometry dan retest tambahan di jalur kandidat; tidak ada scope query/API baru. Designer/Developer mengonfirmasi delta effort setelah audit, kapasitas tetap unknown. Estimasi keseluruhan tetap forecast 12–18 hari kerja yang perlu ditinjau terhadap sisa koreksi; tidak ada tanggal komitmen. NO-GO tetap sampai kandidat terbaru memenuhi gate.

Detail geometry utama FIL-DES-003 diterima Product Lead: first visible content surface mencakup Notice jika lebih dahulu, selain outer card/table/KPI; tidak thead atau global header. Top rail/panel=bbox surface tanpa extra gap, scrollbound max(16,contentTop,visiblePageHeader.bottom). Header adalah perlindungan, bukan anchor lama. Rail belum terlihat bila konten di bawah viewport; demo /ds mengikuti owning demo content. Track scroll/layout/resize/async Notice/font tanpa reset fokus/state. Detail short-height dan audit patch masih menyusul; Developer/QA menerima handoff sehingga implementasi utama dapat dilanjutkan.

Pembaruan budget/DEV-002 setelah anchor: artifact Developer `anchor-budget-first.json` dibaca Product Lead: `/users` 256.049 byte (+49), `/audit/auth` 255.180 (headroom820), activity255.084 (headroom916). Laporan +554 sebelumnya salah salin dan dibatalkan; gate tetap gagal. Ekstraksi handler confirmUserAction dari users-page ke chunk UsersActionDialog yang sudah lazy diizinkan setelah review diff: endpoint/payload, toast done/skipped, selection reset dan invalidation tetap secara source. Ini pemisahan kode lokal, bukan perubahan bisnis atau lazy geometry. Developer menjaga no mutation on import/preload, exactly-once confirm, snapshot scope/role, recoverable error dan regression bulk/permissions existing; QA memverifikasi kandidat. Belum ada klaim budget patch lulus/freeze.

### DEC-019 — collapsed rail pendek, ikon sidebar dan refresh tanpa flicker

**Status: revisi aktif pemilik**, screenshot terbaru menunjukkan collapsed rail terlalu panjang dan pemilik melaporkan flicker saat refresh. Tiga kebutuhan: collapsed rail **hug content** (ikon, badge opsional, label Filters dan padding), toggle memakai keluarga ikon yang sama dengan sidebar, refresh stabil dan halus. Ini mengganti aturan collapsed rail full-height/bottom16 di desain lama. Expanded panel masih memakai tinggi tersedia; anchor DEC-018 di bawah PageHeader/sejajar first content tetap.

Produk/desain: Designer mengatur ukuran hug-content dan fallback viewport pendek yang menjaga touch target, bukan memberi tinggi kosong sampai dasar viewport. Reuse SidebarCollapseIcon/SidebarExpandIcon dari icons.ts, arah disesuaikan dengan right panel; tidak membuat glyph/chevron custom baru. Phone launcher tetap mengikuti desain phone kecuali koreksi spesifik diperlukan. Jika Figma diubah, patch berikut v1.0.4 menjaga v1.0.3 dan riwayat sebelumnya.

Teknis: FIL-COLLAPSE-001 mengoreksi tinggi collapsed dan ikon tanpa mengganti API/multiselect/auto-apply. FIL-REFRESH-001 mereproduksi cold/warm reload dengan frame/trace dari SSR first paint sampai hydration dan ready. Source WIP menunjukkan kemungkinan perpindahan inline launcher ke body portal, posisi awal top16/room1000 dan late anchor measurement; ini **hipotesis source**, bukan akar masalah yang sudah dibuktikan. Developer membuktikan penyebab dan memperbaikinya; tidak menutupi flicker dengan timeout, opacity/visibility delay atau fade buatan. Struktur/posisi/state/theme awal harus stabil; motion hanya untuk aksi open/collapse pengguna sesuai token/reduced-motion. Prefetch/session/query/hydration behavior yang sudah ada tidak boleh dikorbankan.

Acceptance: refresh tidak menampilkan rail full-height/di posisi salah lalu melompat ke bentuk benar, tidak blink hilang-muncul atau menggandakan launcher; tidak ada hydration warning atau flash loading singkat yang dilarang standar existing. Data region tetap sesuai no-flicker/prefetch standard. Capture cold+warm, light+dark, desktop/tablet/mobile dan URL berfilter, lalu user toggle/resize tetap berfungsi. QA menentukan bukti/metrik dan verdict; hasil reported dari pengguna/source tetap dibedakan dari reproduksi QA.

Urutan: Designer FIL-DES-004 dan diagnosis FIL-REFRESH-001 dapat paralel sekarang; FIL-COLLAPSE-001 mengikuti spesifikasi kecil yang siap; FIL-QA-004 menambah regresi tiga kebutuhan pada kandidat sama. Target saat ini tetap forecast, delta effort dikonfirmasi setelah reproduksi; diagnosis awal dibatasi 0,5 hari fokus sebelum eskalasi jika penyebab lebih luas. Tidak ada permintaan ulang persetujuan atas revisi pemilik, dan belum ada klaim implementasi selesai.

Implementasi arah DEC-019: Product Lead mengizinkan usulan Developer berupa collapsed rail CSS-sticky di dalam owning first-content wrapper yang transparan/absolute. Tujuannya SSR DOM dan anchor stabil sejak first paint, tanpa memindahkan collapsed launcher dari inline ke portal sesudah hydration; expanded portal boleh diukur pada user open. Wrapper harus bounded ke region dan tidak menutup pointer/fokus konten, Notice-first/async reflow/DS/phone tetap memenuhi oracle Designer. Ini penerimaan pendekatan teknis, bukan penetapan ukuran visual atau root-cause verdict; pre/post frame cold/warm dan QA tetap diperlukan. Full browser/check yang sedang berjalan pada build lama tidak dipakai meluluskan revisi setelahnya.

Pembaruan implementasi DEC-017/019: Developer menemukan AuditTable.onApply masih memaksa history push dan membuang options.history dari shared FilterLayout. Regresi browser dibuat dahulu lalu opsi diteruskan ke t.set; ini koreksi kontrak search-replace/category-push existing, bukan scope baru. QA menerima gap untuk kedua halaman audit. Full browser candidate yang sedang berjalan dihentikan graceful pada99 pass/exit130 karena steering DEC-019; tidak disebut full pass/final candidate. Targeted refresh reproduction mengambil slot serial Developer, tanpa eksekusi QA baru. Designer telah menyerahkan geometry kecil rail48/hug py3-gap3 dan existing sidebar icon family yang dimirror untuk right panel; audit dokumen/Figma final masih menyusul.

Bukti awal FIL-REFRESH-001 dibaca Product Lead dari refresh-red-artifacts/refresh-{cold,warm}-frames.json:200/204samples, styled frame awal rail x1344/y116/h868 terhadap anchor174 (delta−58); akhir x1376/y162atau156/h722atau728. Node identity berpindah1→3, tetapi copies=1, sehingga bukan tiga launcher bersamaan. Sample0×0 yang ditandai visible tidak membuktikan paint. Ini bukti reproduksi Developer/artifact review, belum verifikasi QA atau fix lulus. Post-fix harus meliputi actual paint/bounds/fokus, bukan hanya metrik node wrapper.

Handoff token FIL-DES-004: rail width48, paddingY12/gap12, icon16+16, badge18 jika aktif, vertical label box44; tinggi AUTO/HUG sekitar156 denganbadge/126 tanpa badge, bukan fixedheight. Sideclearance menjaga badge2–3digit, hitarea≥44, compact fallback existing untuk viewport pendek. Family SidebarCollapse/Expand dimirror untuk right filter, phoneClose tetap X. No entry pop/fade/translate pada refresh; motion aksi pengguna mengikuti token/reduced-motion. Developer dapat mengimplementasikan bagian siap sambil audit patchFigma menyusul.

Klarifikasi short-height FIL-DES-004 diterima dari Designer: collapsed desktop compact ditentukan CSS pada viewport height≤399 px; height≥400 memakai normal hug-content. Ini mengganti perpindahan collapsed-height mode berdasarkan JS availableH setelah hydration, agar first paint stabil. Actual availableH<160 tetap relevan hanya pada explicit open untuk controlled scroll/expanded anchor DEC-018; bukan mengubah tinggi rail saat load. Resize melintasi399/400 boleh mengganti mode dengan values/fokus terjaga. QA menambah cold/warm399/400 normal/reduced-motion; oracle compact JS lama superseded, bukan dinyatakan fixed.

Review source lanjutan DEC-019: Product Lead membaca FilterSurface dan FilterPanel baru. Owning surface rendered pada SSR, collapsed wrapper di luar deferred Root, tidak memakai portal/posisi measured setelah hydrate, sticky lane dibatasi region dengan pointer-events pelindung, ikon sidebar existing dan hug token sesuai Designer. Tidak ditemukan blocker source baru pada arah ini. Ini review source, bukan post-fix runtime pass, budget pass atau persetujuan merge; early trigger/focus, actual paint dan viewport transitions tetap menunggu evidence/regresi kandidat.

Klarifikasi offscreen FIL-DES-004 diterima: aturan JS availableH<44 hide/notTab superseded. Collapsed rail tetap di DOM owning surface dengan CSS, secara alami di luar viewport/clipped sampai area itu terlihat; tidak memakai aria-hidden/inert semata karena offscreen. Fokus keyboard boleh membuat browser menggulir owning surface ke layar, tanpa hoist/reparent ke fallbacktop16 di atas bagian sebelumnya. CSS viewport height≤399 adalah satu-satunya pemilih compact saat initial paint; pengukuran JS hanya pada explicit open. QA memperbarui oracle ANCHOR terkait tanpa mengubah hasil historis. QA-FIL-001 tetap Open/S3 berdasarkan artifact review QA, belum post-fix pass.

Pembaruan verifikasi DEC-019: Developer melaporkan sticky-second32/32 pass, mencakup filter/anchor/audit history, cold/warm900/399/400/active/reduced dan bulk retry. Run itu mendahului refinement CSS terakhir (compact badge gap2 dan penghapusan md min-height), sehingga bukan bukti source final. Product Lead membaca filter-refresh.spec: probe dimulai sebelum script halaman dan assertion memakai seluruh styled-visible frames; READY hanya menutup window capture setelah primitive siap, bukan menghapus fase awal. Final Mac/Linux targeted runs dan artifact mapping masih menyusul. Tidak ada perluasan tes/refactor tambahan tanpa failure/risiko baru; target245KiB tetap aspirasi, gate keras semua route≤256000 byte dan headroom kecil dicatat sebagai residual risk, bukan alasan memperluas scope diam-diam.

Klarifikasi istilah DEC-017: canonical order berarti JS default sort yang shared, yaitu UTF-16 code-unit ordinal, bukan comparator Unicode scalar atau locale collation. Kebutuhan produk ialah exact-dedupe dan urutan deterministik yang sama untuk URL/query key/views/server-client. Implementasi .sort() saat ini dipertahankan; tidak menambah comparator atau refactor/gzip hanya untuk perbedaan istilah. Comment/prose diperbaiki tanpa perubahan runtime, fingerprint final mencakupnya; tidak mengulang gate yang sedang berjalan hanya karena klarifikasi dokumen.

QA-EVID-001 diterima sebagai masalah keterlacakan bukti refresh, bukan defect produk baru atau bukti fix. QA/Designer menemukan sticky-first JSON menunjukkan hug sementara film8 hug dan film20 full-track, tanpa manifest run; stale tail mungkin tetapi belum dibuktikan. Klaim post-fix tidak diterima dari delta0/onecopy saja. Developer diminta final capture pada folder run unik/kosong perOS/build, manifest hanya file frame run tersebut beserta count/hash/waktu/navigation ID/source/probe/build/runtime, dari initial/preREADY melalui READY+natural settled/final shot. Old artifacts dipertahankan, tidak ditimpa/dihapus. Jika paket final sudah memenuhi, reuse; jika belum, targeted recapture diperlukan. QA-FIL-001 tetap Open/S3, NO-GO tidak berubah.

Handoff FIL-DES-003/004 diselesaikan Designer dan artifact final-audit lokal dibaca Product Lead. V1.0.3 memuat13 contoh viewport/anchor,3872nodes/936instances; v1.0.4 memuat15 contoh/anatomi,4518nodes/1099resolved instances/0image/0unresolved,22pages. Reviewv104211:10924/handoff211:11089/railvariants213:10336, predecessor dipertahankan. Keduanya Done sebagai spesifikasi/handoff desain dengan Figma In review; approval runtime tetap pending kandidat/fingerprint/clean filmstrip/QA. Canonical ID implementasi ialah FIL-COLLAPSE-001 dan FIL-REFRESH-001; alias HUG/FLICKER di design.md diminta dikoreksi melalui Designer, tanpa pekerjaan duplikat.

Designer menerima supplied Permissions rail/refresh matrix Linux pada runtime-source SHA2567baa40b391212ceb142afe667b7882705bdf98930561f420d27b5a5d0b66f117 dan buildpPqSrrRBoEB-UWyhRGPFX. Catatan/audit final-linux-refresh-review.json menyatakan8manifest/frameSHA/probe konsisten,8settled+2frame005 diperiksa, visible delta0/satu node-copy/rail126-156-44 stabil dan own motionnone hingga sesudahSETTLED. Ini penerimaan visual terbatas Linux oleh Designer, bukan independentQA, seluruh consumer, Mac atau rilis. Figma tetap In review; Mac finaltarget/check, paket sourcefreeze/slot dan QA masih menunggu. Developer diminta segera menyerahkan kandidat setelah checks selesai tanpa memperluas scope tanpa temuan baru.

Kandidat siap independentQA: completion/HANDOFF/fingerprint Developer diterima, runtime-source7baa40b391212ceb142afe667b7882705bdf98930561f420d27b5a5d0b66f117 dan product-source0b2fb1e94c8ad765f2daeaa3fad3d211ca0ecf7c26b945af366553fea1bd216d dihitung ulang Product Lead dan cocok476/685files. Root manifest/lockfile tidak berubah. Artifact budget Mac/Linux dibaca:22route/noover, users255800/headroom200. Residual headroom kecil diterima untuk kandidat lokal dengan gateCI256000 tetap; tidak melakukan refactor tambahan mengejar245KiB. Scoped visual Permissions Mac+Linux diterima Designer; QA diminta START targeted independen sourcefrozen dan slotterpisah. Check1547/frozenLinux36/Mac13+9console adalah bukti Developer, broad226/96preborder bukan fullfinal. Preview3453/readyz4453dicekHTTP200, memakaistandalonecopy/DBbaru, bukan deployment. Temuan QA-FIL-001/QA-EVID-001 dan QA verdict tetap menunggu QA; sourcefreeze bukan izin merge/rilis.

QA independen mulai pada Mac build final existing.next-e2e dengan slot3123/4123 yang dilepas Developer dan database baru _qa_fil_e2e; preview3453/4453 tidak disentuh. QA melaporkan runtime/product/build cocok,16manifest/262JPEG exactset+hash/probe/preREADY-postSETTLED valid, core48pass/0fail/0skip (filter23/refresh9/account5/projects8/sidebar2/bulk1). Probe audit dua route/50cap/lookup/BFF/responsive/security masih berjalan; ini kemajuan QA, bukan final closure atau persetujuan rilis.


## DEC-020 — Penerimaan revisi filter untuk penggunaan lokal

8 November 2026 — Product Lead menerima hasil implementasi DEC-017/018/019 pada runtime-source `7baa40b391212ceb142afe667b7882705bdf98930561f420d27b5a5d0b66f117`, product/test-source `0b2fb1e94c8ad765f2daeaa3fad3d211ca0ecf7c26b945af366553fea1bd216d`; fingerprint cocok sebelum/sesudah retest QA. Mac build `Cp4GjCl9aN94ZxtW5Fxq0`, Linux `pPqSrrRBoEB-UWyhRGPFX`.

Produk: revisi pengguna selesai untuk dicoba/dipakai lokal: default collapsed dengan rail pendek mengikuti isi, toggle ikon sidebar existing, anchor sejajar konten pertama di bawah PageHeader, expanded sidebar berkelompok, multiple checkbox/auto-apply tanpa Apply. Designer menerima supplied Permissions rail/refresh matrix Mac+Linux; ini scoped runtime acceptance, Figma tetap In review. Penerimaan perubahan UI ini tidak menunggu keputusan lisensi/versi template.

Teknis: QA menyelesaikan FIL-QA-004 dan menutup S4-BUG-001/002/003, QA-FIL-001 dan QA-EVID-001 sebagai Closed / verified. Independen95browserpass/0fail/50skip viewport, API143pass, web38pass; probes terpisah membuktikan clock299/300ms, raw limits/literal/check-order, filtered fullset dan prefs/view/Back. Delapan cold/warm Mac4×CPU: delta0, satu node/copy, rail126/156/44 stabil sejak visible frame, own motion none dan consoleerror0. QA memvalidasi16manifest/262JPEG Developer beserta source/probe/hash/navigation; JPEG sampling bukan rekaman semua paint. Bukti red/mixed stale-tail/harness gagal historis tetap dipertahankan. Check1547 dan scoped Linux36/Mac13/console9 merupakan bukti Developer; broad226/96preborder bukan fullfinal. Tidak mengklaim QA menjalankan Linux/full check/fullfinalE2E ulang.

Risiko tersisa diterima untuk scope lokal: `/users`255800byte/headroom200byte, gateCI tepat256000 tetap, target245KiB bukan alasan refactor tambahan; owner Developer/QA mengukur kembali pada perubahan bundle berikutnya. Tooltip S4-TEST-001 tidak tereproduksi pada kandidat, akar intermittent awal unknown; owner Developer/QA monitoring dan menyimpan bukti awal. Tidak ada blocker teknis baru menurut QA pada scope yang diuji.

Keputusan: **GO penggunaan/review lokal revisi filter**, preview http://127.0.0.1:3453 pada standalonecopy/database khusus. **REL-001 rilis template keseluruhan belum diputuskan**, QA-REL-001 tetap Conditional untuk konsolidasi desain/distribusi/versi. Tidak ada merge, commit, deployment atau perluasan uji provider/produksi dari keputusan ini. Tidak meminta rerun atau perubahan source tanpa temuan baru; source kandidat tetap beku.


## DEC-021 — Riset next scope dan invariant permission Superadmin

8 November2026 — pemilik meminta riset fungsi berikutnya, dengan contoh konsolidasi menu Users dan activity log lebih jelas; kemudian menegaskan permission baru pasti otomatis didapat Superadmin. Scope saat ini adalah riset/source audit/pembanding/penyiapan backlog, bukan implementasi seluruh rekomendasi. Kandidat DEC-020 tetap tidak berubah.

**Produk:** rekomendasikan batch A satu Users (status via filter/views), audit readability dari data existing, dan pesan invitation sesuai fakta delivery. Batch B shareable entry+target investigation dan inbox SMTP lokal opsional. Lifecycle invitation memerlukan discovery authoritative state; account consolidation, access explanation, request metadata dan DX doctor/generator tahap berikutnya. Roles dan Permissions bukan submenu filter Users sehingga tetap fungsi terpisah. Navigation simplification mempertahankan remembered view, bukan reset All diam-diam. Tidak menambah billing/tenant/notification/realtime/impersonation tanpa kebutuhan.

**Teknis:** tidak mengganti stack/auth vendor atau menambah service default. Activity sudah punya actor/target/time/diff; pisahkan format UI dari kontrak GET-by-ID/target filtering dan migration request context. Source mailer tidak mengonfirmasi delivery pada response user-created, sehingga kata “sent” di toast adalah mismatch source yang perlu diperbaiki, bukan alasan langsung membangun outbox. Invitation status tidak dapat diturunkan dari token hilang karena janitor/reset/credential changes. Initial contracts/dependencies berada di architecture/backlog; perubahan besar direview lagi setelah scope dipilih.

**Keputusan tegas dari tambahan pemilik:** semua permission yang berhasil didaftarkan melalui API/UI atau system seed menjadi hak role Superadmin otomatis, termasuk akun aktif yang sudah login pada request berikutnya. Ini invariant existing yang dipertahankan, bukan fitur opsional atau bypass guard. createPermissions transaction dan system-seed crossjoin dibaca; integration rbac existing membuktikan auto-grant dan grant onward dengan sesi lama, seed twice/session resolve diuji secara terpisah. Belum ada run baru; gap targeted tests (auth-context nextrequest, customcatalog seed/idempotency/non-SA unchanged, overlap/rollback) dicatat NEXT-RBAC-001. Admin/Viewer existing tidak otomatis mendapat permission baru. New module tetap membutuhkan guard dan registrasi seed; catalog entry tidak menciptakan implementasi fitur.

**Tradeoff dan urutan:** audit readability tanpa schema adalah manfaat cepat; deep link lookup harus terpisah supaya tidak bergantung row di page aktif. Account settings satu entrance mengurangi repetisi tetapi menambah langkah ke Security/appearance; quick access diputuskan Designer. Metadata IP/UA meningkatkan investigasi sekaligus data yang perlu dibatasi, sehingga ditunda sesudah dasar. Forecast awal batch A Developer2–4hari fokus, Designer0,5–1hari, QA1–1,5hari, target elapsed3–6hari bila kapasitas tersedia; bukan komitmen/tanggal rilis, estimasi source-only Developer telah diterima untuk NAV/AUD/INV/inbox/doctor/generator, buffer forecast Product Lead tetap. Penentuan kapasitas/versi/lisensi sebelumnya tetap terbuka.

**Koordinasi nyata:** review source-only telah dikirim lewat tool ke sunny-designer, sunny-developer, sunny-qa. Designer memberi tiga tradeoff Users/audit/account; QA memberi failure cases dan gap auto-Superadmin serta truthful delivery. Tidak ada penugasan coding/Figma atau tes baru. Fakta source, sintesis rekomendasi dan sumber primer publik dicatat product.md; hasil QA tetap milik QA.

Review feasibility Developer kemudian diterima tanpa source/build/preview changes: NAV0,5–1hari, readable audit0,5–1, detail/target1,5–3, metadata1,5–2,5, INV3–5, inbox0,5–1, doctor1–1,5, generator2–4 (hari fokus, bukan jam; di luar QA/Designer). QA juga mengusulkan discovery failure-path logout sebelum cosmetic account entry; dicatat NEXT-SIGNOUT-001 sebagai risiko source, belum defect runtime. Semua hasil review diatribusikan source-only, bukan rerun suite/approval implementasi.


## DEC-022 — Go implementasi batch A

Pemilik memberi “go” setelah rekomendasi batch pertama. Product Lead menafsirkan persetujuan pada paket yang disebut eksplisit: NEXT-NAV-001 satu Users, NEXT-AUD-001 audit readability, NEXT-MAIL-001 truthful invitation message, serta NEXT-RBAC-001 regresi invariant auto-Superadmin. Bukan seluruh roadmap DEC-021. Task desain/QA/koordinasi tambahan ditulis dengan owner/dependency/AC di backlog.

Keputusan produk: Users mempertahankan remembered view/status filters/URL lama; Roles/Permissions tetap. Audit memakai data existing dengan semantic presentation, label manusia, delta roles/permissions, fallback aman dan phone readability. Copy tidak mengklaim sent/delivered/queued tanpa bukti; Designer memiliki wording. Superadmin otomatis mendapat seluruh catalog pada jalur API/seed dan sesi berikutnya; existing non-SA tidak berubah. Designer dilibatkan sebelum implementasi UX dikunci dan QA sebelum oracle dibuat.

Keputusan teknis: Developer pemilik coding. Nav dan RBAC tests dapat mulai sambil Designer menyiapkan spesifikasi audit/copy; tidak menunggu seluruh roadmap. Baseline DEC-020 source hash/build/evidence tidak ditimpa. Developer/QA memakai DB/build slot terisolasi yang dikoordinasikan serial, preview baseline tetap sampai kandidat baru reviewable. Tidak ada dependency/migration/API baru atau relaksasi budget256000 sebagai default; setiap kebutuhan di luar paket harus dibuktikan/ditriase. Fullcheck pinned dan targeted E2E, frozen fingerprint, QA independen dan scoped Designer review menjadi bukti penerimaan lokal. Forecast2–4hariDev+0,5–1Designer+1–1,5QA, elapsed3–6hari bersyarat; bukan komitmen kalender. Tidak ada commit/merge/deploy dari go ini.

Handoff NEXT-DES-002 tertulis dibaca Product Lead: satu Users tetap remembered, summary `By actor · Type: target`, phone metadata/diff stacked, action+shape-aware known set/delta, legacy fallback masked, presence/null/empty dibedakan, CSV fakta konsisten. Copy invite-only success `Email delivery isn't confirmed here.`; title Created dari response. Handoff memakai komponen/token existing tanpa Figma edit dan tidak mengklaim runtime approved. Developer/QA menerima bagian siap; implementasi/retest tetap berjalan.

BA-TEST-001 memiliki bukti kausal Developer: 4×CPU mereproduksi14fail/16pass pada30trials; DOM held-loader menguji preload resolved tetapi closed handoff belum commit, lalu key pada stand-in menyebabkan6/6red. Product Lead membaca diff17baris shared deferred-overlay: fresh late intent ditransfer dari cached module, queued closed functional update mempertahankan intent yang lebih baru, explicit press mengalahkan initial defaultOpen=false, controlled open=false tetap dapat menolak. Arah patch diterima untuk verifikasi; pointer/popover dan late-focus/rejected controlled cases diminta sebelum gate final. Tidak mengubah expiry intent atau menambah delay/skip/timeout. Designer menerima semantics source; QA tetap pemilik verdict. Fullcheck1566/budget sebelumnya tidak disebut gate final untuk shared patch ini; runtime819f sebelumnya superseded saat primitive berubah.

Architect review lanjutan BA-TEST-001: late-focus controlled rejection direproduksi red (focus BODY) lalu satu baris refocus dari currently-active twin memperbaikinya. New10 DOM cases dipisah ke deferred-overlay-handoff.test.ts; old deferred-overlay-dom.test.ts dipulihkan byte-exact dari baseline sehingga tes lama tidak hilang. Root membaca diff terakhir dan menerima arah source tanpa blocker baru. Developer melaporkan5suite28pass, finalCPU4same30trials30pass0fail dan fullcheck1576(UI741/shared23/web270/API542), budget22route Users255600/headroom400. Semua ini bukti Developer; prepatch/stress14fail/16pass serta intermediate28pass2fail tetap historis. Final63browser/fingerprint/build/QAindep dan visual binding masih menunggu.

Handoff final Batch A diterima: runtimeca1f803c1d7cc72abc64d22b3ce757295c9a6cf69d7da9148b2cb4bb878d359c/product3790e085ee1738a5e6027690786158cbc7028193e89c34cf5ba23cc2864714ba, build6itnZmu8wVgOUoML63Na2; root menghitung ulang478/693files cocok, membaca completion/HANDOFF/exactbudget22routeUsers255600/headroom400 dan mengecek preview3454/loginHTTP200. FinalDevbrowser63pass/fullcheck1576 ditinjau log; CPU4cold30pass memakai buildDLFj3jpR2A3pRRrO1eVgj runtime sama (cpu-stress-evidence.json), bukan dicampur dengan finalbuild. QA menerima slot dan memvalidasi362artifact+8refreshmanifest lalu memulai independen di3223/4223/DBQAbaru; source/preview3453+3454 tidak diubah. Designer finalbindingreview juga dimulai. Belum penerimaan final, sumber dan verdict masing-masing role dipertahankan.


## DEC-023 — Penerimaan lokal batch A

8 November2026 — Product Lead memutuskan **GO penggunaan lokal batch A**: NEXT-NAV-001, NEXT-AUD-001, NEXT-MAIL-001 dan NEXT-RBAC-001 selesai, termasuk koreksi stabilisasi BA-TEST-001 serta findings BA-REV-001/002/003 dan BA-QA-001. Ini keputusan scope yang diotorisasi DEC-022, bukan seluruh daftar riset atau rilis/deployment template keseluruhan.

Kandidat: HEAD2ba4b9f dengan WIP runtime SHA256 `ca1f803c1d7cc72abc64d22b3ce757295c9a6cf69d7da9148b2cb4bb878d359c`, product/test SHA256 `3790e085ee1738a5e6027690786158cbc7028193e89c34cf5ba23cc2864714ba`,478runtime/693productfiles; build `6itnZmu8wVgOUoML63Na2`. Root menghitung ulang fingerprint dan review22filedelta terhadap exactbaseline DEC-020; QA menghitung ulang sebelum/sesudah independen dan tidak berubah.

Bukti: QA final completion.json di qa-batch-a/final merekomendasikan scoped local acceptance, menutup lima findings, mencatat63browser+30CPU4cold0fail0skip,135API(691assertions), shared23/UI28/web11 serta independentUI/CSV/canary/presence/array/prototype/focus probes. Designer scoped visual accepted melalui final-visual-review.json:362indexed artifact dan22source delta valid,13finalPNG NAV/AUD/MAIL pada viewport/theme terkait dilihat, tanpa koreksi. Developer fullcheck1576(UI741/shared23/web270/API542), browser63 dan source-matchingCPU4cold30 di buildterpisahDLFj adalah bukti Developer; tidak digabung sebagai coverage QA baru. Budget22route lulus tepat-byte dan dihitung ulang QA, `/users`255600byte, headroom400byte.

Pertimbangan produk: satu Users mengurangi navigasi yang menduplikasi filter sambil menjaga view/URL; audit menyampaikan recorded evidence dan delta yang jelas tanpa mengarang data, user tetap dapat membaca phone; pesan invitation tidak menyamakan account-created dengan delivered. Auto-permission Superadmin sudah merupakan invariant dan dibuktikan melalui jalur resmi/sesi aktif, existing non-SA tidak mendapat grant baru. Root menerima perilaku dan scoped visual berdasarkan owner masing-masing.

Pertimbangan teknis: semantic model bersama UI/CSV menjaga masking dan fakta sama tanpa DTO/schema/endpoint baru. Shared primitive patch diterima setelah kausal red dan focused controlled/uncontrolled/pointer/popover/late-focus tests serta CPU stress; tidak menutupi race dengan delay/skip/timeout. No extra refactor mengejar target245KiB. Risiko headroom400byte diterima untuk lokal, owner Developer/QA menjaga gate256000 pada setiap perubahan bundle berikutnya. Old tooltip S4-TEST-001 tetap monitoring dengan akar unknown. Intermediate failures/harness issues/transport stalls dan red focus trace yang hilang tidak dihapus atau disebut terbukti fixed oleh retest lain.

Batas keputusan: macOS/Chromium emulation pada scope terkait, bukan fullfinalLinux/WebKit/real-device/provider-real/production verification. QA-REL-001/REL-001, versi/lisensi/distribusi template keseluruhan tetap Conditional/terbuka sesuai pemilik; tidak menghalangi perubahan UI lokal ini. Preview diterima http://127.0.0.1:3454 pada standalonecopy/DBkhusus; baseline3453 tetap. QA servers berhenti, preview dipertahankan. Tidak ada commit/merge/deploy atau otorisasi batch B/C dari keputusan ini. Tidak diperlukan perubahan atau rerun tambahan tanpa temuan baru.


## DEC-024 — Stabilkan CI sebelum batch fitur berikutnya

9 November2026 — menanggapi “what next”, Product Lead membaca runGitHub42502573858 untuk mainc459bb0. Check/gitleaks success; E2E shards1/2/4 failure, shard3success; total5kasus gagal. Dua disebabkan oracle lama yang jelas: nav-tree-branch Users yang sekarang leaf, radio/helper Send an invitation link yang sudah diganti Invite by email. Dua screenshot mobile DS berubah-ubah antara37119/38012px dan satu blank firstpaint Users dark/reduced belum diberi akar masalah. Tidak disebut semata flake atau diterima sebagai pass.

Produk: prioritas berikutnya adalah CI-DEV-001/002/003 dan CI-QA-001, sebelum shareable audit NEXT-AUD-002 dan lifecycle invitation NEXT-INV-001. Keputusan penerimaan lokal DEC-023 tetap pada batas Mac/Chromium targeted; tidak diperluas menjadi fullLinuxCI hijau. Research/task readiness ditulis di backlog, belum implementasi dari pertanyaan ini.

Teknis: perbaiki stale tests sesuai perilaku disepakati sambil mempertahankan cakupan; diagnosis screenshot/layout/firstpaint dengan artifact before/after, preserve SSR/prefetch/URL/fokus. Baseline/tolerance/timeout/skip tidak diubah untuk membuat hijau tanpa sebab. Timebox diagnosis3kasus0,5hari fokus, estimasi fix setelah bukti; kapasitas tetap unknown. Role ownership tetap Designer visual, Developer implementasi, QA verdict, PL triase/kontrak.

Preferensi runtime terbaru dari pemilik: **frontend hanya3000**, backend internal4000. Preview3453/3454/4453/4454 dihentikan, Node24/Next dev3000 dan cache dibangun ulang, DB/akun dipertahankan. Link preview345x dalam evidence lama bersifat historis. Tidak ada izin menjalankan preview host baru otomatis atau memperluas roadmap dari keputusan prioritas ini.


## DEC-025 — Pemilik memilih audit investigasi sebagai batch berikutnya

9 November2026 — “gas 1 deh” merujuk opsi1 audit investigasi (copy link, exact actor/target filter, history dari user/project), bukan task CI pertama. Produk: laksanakan NEXT-AUD-002 sekarang; rekomendasi urutan CI-first DEC-024 ditimpa oleh pilihan pemilik, bukan menghapus lima hasil gagal CI main42502573858. CI cleanup bergeser sebagai pekerjaan terpisah; invitation lifecycle/request metadata audit tetap di luar scope. Target Developer1,5–3hari fokus merupakan forecast, belum tanggal komitmen tanpa kapasitas.

Teknis: gunakan existing ActivityDto, audit.view dan append-only snapshot; satu read-by-ID endpoint dan exact SQL predicates yang sama untuk list/count/CSV. Actor UUID-shape, target pair opaque bounded64/512, nonempty/no-trim/casefold, scalar repeats first; query invalid400 sebelum guard, GETid guard→UUID404→read. Tidak menambah index/migration/dependency tanpa pengukuran. Userrecenthistory wajib type=user+id. Detail URL query entry independen list dan transient untuk saved/rememberedviews; exact filters persisten. History links90d eksplisit dan Open record dibatasi user/project permission+UUID+read200, unknown/deleted tetap terbaca sebagai evidence. Handoff Designer memegang interaksi/fokus, QA oracle/verdict.

Operasional: preferensi frontend host hanya3000 tetap; backend4000 existing tidak diganggu. Docker internal tanpa publishedports dengan fixtureDB/akun/cache sendiri disetujui sebagai tooling verifikasi, bukan preview host baru. Tidak reset/menebak akun dev, forgecookie atau menyalin session/secret live. Tidak ada otorisasi commit/push/deploy baru. Penugasan nyata dikirim ke thread Designer, Developer dan QA; Developer mulai API/shared/tests tanpa menunggu seluruh desain. Review arsitektur/QA/visual dan budget harus mengikat source/build kandidat sebelum penerimaan lokal; fullLinuxCI masih knownred, tidak diklaim green.

Klarifikasi bersama Designer: MVP exact actor/target dipilih lewat context actions/history links/URL dan removable chips, tanpa input ID manual atau lookupAPI baru. Target pair satu pilihan atomik; entry action mempertahankan filter/range/sort/size lain dengan AND, resetpage1 dan menutup entry. Zeroresults tidak memicu silentclear. Native checkbox autoapply existing tetap.

QA API dapat berjalan sebelum seluruh UI selesai: bekukan component input manifest API/shared/UI-lib beserta configs/lock yang relevan, gunakan derived image pin+fixture PostgreSQL sendiri tanpa host ports atau mutasi workbench Developer. QA menjalankan independently dan memberi subset hash/evidence; penerimaan final hanya memakai hasil itu bila component hash tetap identik, jika input berubah rerun affected tests. Browser/visual tetap menunggu whole candidate freeze. Ini dependency readiness bertahap, bukan persetujuan fitur parsial atau perluasan scope.

Component handoff sudah selesai lebih dahulu melalui host macOS Node24.21/Bun1.4.3, DB QA sendiri `_qa_aud2_test`, app.handle tanpa server/ports. Ini memenuhi isolasi API test; Docker wajib untuk browser produksi internal, bukan kewajiban mengulang API host yang sah. Arahan derived Docker API bertabrakan dengan completedhandoff dan dibatalkan agar tidak menduplikasi tes tanpa alasan. QA188API/869assertions +3independentprobes/50assertions +shared27 lulus,230input hash59fc263dec48f367311397446481b8dc1dce2d170825074a5280675fe2a135de sama pre/post. PL menghitung ulang230leaf+9evidence SHA dan envelope dependencies tanpa mismatch. Ini component evidence, bukan GO fitur; final subset binding/browser/visual/budget tetap pending.

Actual visual review membuka AUD2-DES-001 P1 pada kandidat754e741a/buildiyOjDEw: Target metadata memakai normal-whitespace sehingga leading/trailing/newline opaque identity collapsed; chip sudah JSONquoted. Produk: identitas investigasi harus jelas, sehingga koreksi dilakukan sebelum scoped visual acceptance. Teknis: formatter presentasi lokal hanya di lazy detail, quote/escape ambiguous type/id, plain UUID unchanged; DTO/filter/CSV tidak berubah. QA menyelesaikan baseline review pada frozen workbench, Developer menyiapkan host patch tanpa rebuild/reset concurrent. Setelah slot kembali, newfreeze/build+exactbytegate dan affectedretest/DesignerboundPNG diperlukan; hasil lama tetap pada revision lama, tidak dilabel ulang pass. Tidak memperluas fitur atau mengubah verdict owner.

Final evidence clarification: first focused phone probe passed but reported body.scrollTop0, so QA retracted actual-scroll coverage; it is not a new product defect. Two narrow checks are authorized on unchanged R2: real overflowing inner-body scroll with positive scrollTop and Close bbox/focus/reachability, plus known-user entry viewport after settled route transition. Preserve earlier facts/correction; no broad rerun/source change. Final QA/Designer verdict waits these facts, not an assumed pass.


## DEC-026 — Penerimaan lokal audit investigasi R2

9 November2026 — Product Lead menerima **NEXT-AUD-002 untuk penggunaan lokal** setelah rekomendasi QA berdasarkan eksekusi independen dan final scoped visual acceptance Designer. Kandidat: runtime`4f29f9d4455c36eff8b7f6fda499cbbc53362f10d3ccacde9cf8ad031afc966e`, product`71796c39790608b06ed2d8e9f49d2a8cc89e220e6e73172e39ac61dd31d96ec8`,711product/486runtime, build`vw_fJi0Zpw9N0jU-Y-2sr`,5761compiled SHA`6a4360af5a6a278960f9de89b37c5c2b8a54fe242d726bd398fcd12c4e149742`. Immutable image`starterkit-aud2-s3:candidate-4f29f9d4455c`, ID`sha256:6e57faec5a714ea1e82d6045881c821b3a50cdbc861174b889637fe765950ce4`.

Produk: shareable incident lookup, exact actor/paired target investigation, dan user/project history90d memenuhi scope yang dipilih. Link mengikuti audit.view, Open record hanya known user/project+permission+read200; evidence tetap tersedia ketika target deleted. UI invalid exact URL tidak silently broaden, context actions tetap AND, range/paging/Close/history/fokus deterministik. Metadata opaque ambiguous kini diquote/escape sehingga recorded identity jelas tanpa mengubah DTO/filter/CSV. Tidak menambahkan manual ID form, auth-log deep endpoint, invitation lifecycle atau request metadata.

Teknis: existing ActivityDto, satu guarded read endpoint dan shared SQL predicates memenuhi kebutuhan tanpa migration/index/dependency baru. Existing indexes dibuktikan pada200k rows; angka3–4ms dari fixture lokal bukan SLA. Raw-presence opt-in/client edit callback dan lightweight lazy entry/export boundaries menjaga kontrak tanpa membebani seluruh UI. Reserved Next history keys tidak disalin ke payload aplikasi. API230inputs tetap sama dengan komponen QA; source/build final dan bytegate diverifikasi ulang.

Bukti dengan atribusi: Developer typecheck/lint dan1619tests (UI742/shared27/web288/API562),18browser pada R2 lulus. QA independen API188/869assertions +3scratchprobes/50assertions +shared27 pada230input yang tidak berubah; R2 replay18 dan10probe sendiri lulus, point userhistory terpisah lulus. Dua final settled checks membuktikan inner scroll0→331/Close tetap visible-focusable-clickable→h1 serta known-user entry tanpa old-route bleed. Initial focused scroll0→0 tidak dianggap bukti scroll; koreksi dan R1 product/harness failures dipertahankan. AUD2-DES-001 Closed / QA verified R2, Designer melihat koreksi metadata pada8width/theme serta final4settledPNG dan menerima scoped visual; tidak ada edit Figma.

PL menghitung ulang711source leaves,5761compiled leaves,15candidatePNG, imageID dan22route exactbudget tanpa mismatch.51QAartifact SHA dan Designer ledger/screenshots cocok dengan kandidat. QA juga menyatakan posthash source/build/API tidak berubah. Evidence root di`product-lead-audit-2/r2-{source-build-budget-review,owner-evidence-review}.json`, Developer`candidate-r2.json`/`handoff-r2.txt`, QA`qa-audit-2/r2/completion.json`, Designer`designer/audit-2/r2-visual-review.json`.

Risiko yang diterima: Activity255997byte/headroom3, Users255965/35, Auth255742/258 terhadap gate256000; tidak ada rounding/threshold exception dan revisi berikutnya wajib ukur ulang. CI main42502573858 masih5failure DEC-024 (dua staleoracles, dua mobileDSheight, satu Users firstpaint); tidak dinyatakan fixed atau fullLinuxCI hijau. Evidence bounded pada Node24/Bun1.4.3/Postgres18 dan Chromium desktop/mobile emulation; bukan WebKit/realdevice/provider-real atau distribusi/produksi readiness keseluruhan. QA-REL-001/REL-001 yang lebih luas tetap terpisah.

Operasional/otorisasi: frontend host3000/API4000 tetap dan DB/akun dev tidak disentuh. Verifikasi memakai internal Docker fixture tanpa publishedports, API tests memakai DB test sendiri; source/build/evidence R1/R2 dipertahankan. Tidak ada commit/merge/push/deploy dari keputusan lokal ini. Tidak ada pekerjaan fitur batch lain yang otomatis dimulai; CI stabilization tetap usulan prioritas berikutnya.

Setelah seluruh slot dikembalikan, verification Docker workbench+Postgres dihentikan tanpa menghapus volume, compiled images atau evidence. Pemeriksaan akhir login3000/ready4000 tetap200; hanya frontend host3000 dan APIinternal4000 milik dev yang dipertahankan. GitHEAD tetapc459bb0; tidak ada commit/merge/push.


## DEC-027 — Otorisasi commit dan push audit investigasi

9 November2026 — setelah local acceptance DEC-026, pemilik meminta **push**. Ini mengotorisasi commit perubahan audit investigasi yang telah diterima dan push normal ke origin/main, menggantikan batas no-commit/push pada keputusan penerimaan sebelumnya. Tidak memperluas scope fitur atau memperbaiki lima kegagalan CI lama secara diam-diam. Saat pemeriksaan awal main dan origin/main sama-sama c459bb0,711leaf kandidat R2 masih identik.

Sebelum commit, jalankan bun run check pada pin Bun1.4.3/Node24 dengan DB test terpisah, periksa staged diff/whitespace dan scan secret dari snapshot index tanpa live env. Bukti browser/QA/visual/bytegate R2 tetap berlaku hanya bila product source hash tidak berubah. Push memakai fast-forward normal, tanpa force; jika remote berubah, integrasi dan pemeriksaan yang relevan dilakukan sebelum melanjutkan. Runtime frontend tetap3000 dan APIinternal4000; data/akun dev dan verification images/evidence dipertahankan. Hasil akhir commit/push dicatat pada artifact product-lead-audit-push dan respons kepada pemilik; CI baru mengikuti push, sedangkan lima kegagalan lama tetap tercatat sebagai risiko terpisah sampai ada hasil perbaikannya.

Review staged menemukan satu blankline berlebih pada EOF raw-table-state.ts yang tidak terdeteksi ketika file masih untracked. Hanya satu byte LF dihapus, tanpa token/behavior change. Integration record menyimpan perbandingan accepted source dan transpiled output, fresh fullcheck sesudah hygiene, serta pengukuran build/budget ulang karena margin sangat tipis. Evidence R2 tidak dilabel ulang menjadi raw source hash baru; delta integration satu-byte didokumentasikan terpisah.


## DEC-028 — Item gratis affectUI di-vendor 1:1

14 November 2026 — pemilik meminta semua komponen, design system, animasi dan micro-interaction affectUI (https://www.affectui.com, https://github.com/flohoeller/affectui) diambil 1:1, lalu menjawab "go semua" atas pilihan port bertahap. Core memutuskan sendiri bentuknya; pemilik belum meninjau hasilnya.

Keputusan: 73 dari 74 item gratis (MIT) disalin apa adanya ke `packages/ui/src/affect/` dan ditampilkan di `/ds/affect`; Text Reveal diport ke token motion (design-system §7.8 R10). 141 item Pro berbayar tidak diambil. Folder vendor dikecualikan dari aturan token warna/motion di `architecture.test.ts`, dari ESLint, dan dari typecheck (`// @ts-nocheck`); aturan dan batasnya di design-system §7.10 dan AGENTS §1, §6, §8.

Alasan: tiap berkas membawa warna dan timing sendiri (1.595 literal hex, 769 literal durasi/easing di 74 berkas). Memetakannya ke token berarti menulis ulang gayanya, jadi tidak lagi 1:1. Typecheck mentah: 160 error `noUncheckedIndexedAccess`; ESLint mentah: 137 temuan.

Belum diputuskan (wewenang Designer/Product Owner): apakah motion item yang punya padanan di `ui/`/`ds/` dicangkok ke komponen yang ada (NEXT-UI-001), dan apakah variabel `--aui-*` dipetakan ke token Tray. Risiko yang diketahui: kontras teks redup beberapa item di mode gelap (axe `color-contrast`), logo merek nyata pada empat ilustrasi, dan dua bahasa visual berdampingan.

## DEC-029 — affectUI: tema lewat alias token, dua motion dicangkok

14 November 2026 — setelah melihat perbandingan tiga cara menerapkan affectUI, pemilik memilih cara 1 (pakai item yang belum ada padanannya) dan cara 2 (cangkok motion ke komponen yang ada); cara 3 (mengganti komponen) tidak dipilih. Core memilih sendiri motion mana yang dicangkok; pemilik belum meninjau hasilnya.

Keputusan:
- `tokens.css` memetakan 31 variabel `--aui-*` ke token app (ink, surface, garis, fokus, warna status, radius, font, bayangan). `--aui-blue` dan `--aui-info` dipetakan ke `--primary` karena biru muda bawaan upstream hanya sekitar 2:1 sebagai teks di permukaan terang. Berkas vendor tidak diubah.
- Field yang invalid diberi isi merah tipis, bukan hanya border (`--invalid-wash`: 4% terang, 6% gelap, nilai upstream), di CSS global untuk input, select, textarea, input-affix dan number-input. Pemilik menyebut ini sebagai contoh hal yang ia mau dari affectUI: perlakuan visual di komponen bersama, bukan penggantian komponen.
- Dua motion dibawa ke komponen starterkit dengan token yang sudah ada: menu dan popover masuk dari sisi tempatnya terbuka (`--shift-enter`), dan pesan error `Field` naik masuk (`animate-enter`). Rinciannya di design-system §7.9.

Alasan pilihan motion: keduanya CSS saja di atas token yang ada, jadi tidak menambah JS first-load (sisa budget `/audit/activity` 3 byte) dan tidak butuh pengecualian aturan §8. Tooltip tetap opacity saja (spec §5.14).

Tambahan di hari yang sama, atas daftar pemilik (checkbox, kalender, centang filter, OTP, number input, select, switch, text area, time picker): centang digambar (ruling R11), kotak checkbox ikut tertekan, knob switch meluncur `DUR.enter`, minggu kalender masuk dari arah bulan dan hari terpilih settle sekali, digit OTP naik masuk, nilai number input bergulir saat di-step. Semuanya di CSS global atau komponen bersama.

Tidak dibawa, tetap di NEXT-UI-001: sorot opsi yang meluncur antar-baris di select dan time picker (butuh pengukuran JS; `Select` starterkit adalah `<select>` native, panelnya tidak bisa dianimasikan), tinggi text area yang meluncur (animasi layout), caret OTP berkedip, shimmer verifikasi dan pil sukses OTP, pergantian label/ikon button dan sweep loading (butuh JS di chunk first-load), overshoot pada hari terpilih (diganti `pop` tanpa overshoot), nudge validasi (§7.9 melarang shake), blur pada pesan dan digit.

Sisa risiko: axe `color-contrast` masih 31 node di mode terang dan 14 di mode gelap pada warna yang ditulis langsung di berkas vendor (daftar per item di `packages/ui/src/affect/README.md`); pemetaan warna status affectUI ke token Healthy/Degraded/Down adalah tafsiran Core atas §3.1 dan menunggu tinjauan Designer.

## DEC-030 — Bagian design system dipecah jadi delapan halaman dengan submenu

14 November 2026 — pemilik meminta bagian design system dipecah menjadi beberapa halaman dengan submenu di sidebar, disusun seperti kategori affectUI. Core memilih sendiri pengelompokannya; pemilik belum meninjau hasilnya.

Keputusan:
- Item sidebar "Design system" punya submenu delapan halaman, berurutan: Overview (`/ds`, h1 tetap "Design system": katalog komponen dan tautan ke tujuh halaman lain), Foundations (`/ds/foundations`: token dan pustaka ikon), Components (`/ds/components`: tombol, input, chip, tab, meter, menu, dialog dan contoh navigasi), Forms (`/ds/forms`: kontrol form, kalender dan waktu, komposisi form, "Forms and flows"), Feedback (`/ds/feedback`: dialog, drawer, popover, command palette, toast), Data display (`/ds/data`: angka utama, chart, tabel beserta state-nya, matriks permission, komposisi data), Illustrations (`/ds/visuals`) dan Motion (`/ds/motion`). Sumbernya `DS_PAGES` di `apps/web/src/features/ds/pages.ts` dan `NAV` di `apps/web/src/lib/shared/nav.ts`.
- `/ds/affect` dihapus dan dilebur: lima grup affectUI pindah ke halaman kategorinya, di bawah bagian starterkit (actions ke Components, inputs ke Forms, feedback ke Feedback, content ke Data display, visuals ke Illustrations; `AFFECT_PAGE`). Ini menggantikan lokasi tampil di DEC-028; folder vendor dan aturannya (design-system §7.10) tidak berubah.
- Anchor `#ds-*`, teks heading, label tombol dan atribut `data-*` tidak diubah, hanya halamannya. Tautan lama `/ds#ds-…` tidak dialihkan: katalog memakai `sectionHref`, dan `docs/standards/figma-component-coverage.md` sudah menunjuk halaman barunya.
- `NavItem.children` sekarang menerima dua bentuk: view dari halaman yang sama (query, seperti sebelumnya) dan halaman di bawahnya (sub-route). Halaman anak memakai permission dan breadcrumb item induknya. Users tetap satu tujuan tanpa submenu (DEC-022).
- 141 item Pro affectUI tetap tidak disalin (berbayar, DEC-028). Komponen untuk kebutuhan yang sama ditulis dari nol di atas token starterkit, bukan diambil dari sumber Pro; pekerjaannya NEXT-UI-002 dan menunggu daftar dari pemilik.

Batas yang diketahui:
- Budget first-load 250 kB: tambahan submenu di `nav.ts` dibayar dengan menghapus `users-all`, `users-active` dan `users-inactive` dari `NavIcon` dan `nav-icon.tsx`, yang tidak dipakai item navigasi mana pun. Diukur 14 November 2026 dengan `NEXT_DIST_DIR=.next-e2e bun run build && NEXT_DIST_DIR=.next-e2e bun run budget`: 29 route lulus; sisa `/audit/activity` 190 byte, `/users` 217 byte; delapan route `/ds*` 229,4–237,9 kB (sisa 12.340–21.060 byte).
- Isi tiap halaman dimuat lewat `next/dynamic` (`ssr: false`) sesudah hydration, jadi HTML server hanya berisi header; pengecualiannya layar pertama `/ds/data`.
- Pengelompokan, nama halaman, deskripsi di header dan ringkasan di Overview adalah pilihan dan copy baru dari Core; belum ditinjau pemilik atau Designer.
- Verifikasi 14 November 2026 (macOS, Chromium): `bun run check` lulus; `bun run e2e` 526 lulus, 99 skip, 1 gagal. Yang gagal `permissions.spec.ts:76` (mencari radio "Send an invitation link", sedangkan `user-form.tsx` di `HEAD` berlabel "Invite by email"): oracle usang yang sudah ada sebelum perubahan ini (CI-DEV-001), bukan akibat pemecahan halaman. Screenshot `docs/assets/screenshots/design-system.png` di README sudah diambil ulang dari `/ds/data`.
- Baseline `ds.spec.ts`: 28 berkas macOS (`ds-<halaman>-<skema>-<project>-darwin.png`, tujuh halaman × terang/gelap × desktop/mobile) ada; 28 berkas Linux belum ada, jadi kasus screenshot itu gagal di runner CI sampai berkasnya diambil dari artifact `playwright-<shard>` run CI pertama, ditinjau dan di-commit (prosedur di README, bagian perintah). Tidak bisa dibuat di mesin ini tanpa runner Linux.
- Hasil tinjauan sesudah integrasi: tautan Example di katalog membuka halaman yang merender komponennya (sepuluh entri pindah `section`; `pages.test.ts`); garis batang submenu digambar di `::after` karena `::before` adalah area sentuh 44 px baris itu (`base.css`); pencarian halaman (⌘K) memuat tujuh halaman sebagai "Design system / <halaman>"; selama chunk isi halaman dimuat, tampil loading shape halamannya (`DS_BODY_SHAPE` di `features/ds/shapes.ts`); pengecualian target sentuh untuk item vendor disempitkan menjadi tick Cover Flow saja (README folder affect, "Touch targets").
- Back/Forward ke URL ber-hash (`/ds/forms#ds-time`): posisi scroll yang ditinggalkan tidak dipulihkan. Diukur di Chromium: hasilnya sama dengan atau tanpa `useHashScroll` berjalan lagi (3847 px dari posisi dalam, 1046 px dari posisi 241–2000 px, tanpa panggilan scroll dari skrip), jadi penyebabnya penanganan fragment oleh browser saat isi halaman baru terpasang sesudah hydration; tidak diubah.

## DEC-031 — Tampilan affectUI di komponen bersama, tinggi kontrol tetap, dan dua komponen sendiri

14 November 2026 — pemilik menjawab "oke go semua" atas tiga pertanyaan: (1) commit pemecahan halaman design system; (2) jalankan re-skin komponen bersama ke tampilan affectUI, dengan pemberitahuan bahwa tinggi kontrol dan radius akan berubah; (3) mulai komponen sendiri untuk kebutuhan yang dijawab item berbayar affectUI, dimulai dari Inputs dan Data display. Rincian di bawah diputuskan Core sendiri; pemilik dan Designer belum meninjau hasilnya.

Berbeda dari yang disampaikan ke pemilik: **tinggi kontrol tidak berubah**. Pemilik diberi tahu tinggi kontrol akan ikut berubah; Core mempertahankan 28 / 32 / 36 px (login 40). Alasannya: kontrol default starterkit 32 px sama dengan ukuran `sm` affectUI (button `sm` 32 px, text field `sm` 32 px; default-nya 40 dan 36 px di `packages/ui/src/affect/button.tsx` dan `text-field.tsx`), dan aturan kepadatan (design-system §0, §3.6; AGENTS §7) serta `ds-components.spec.ts` "header time controls share one height and baseline with search" mengunci 32 px. Jadi yang berubah radius dan permukaan, bukan ukuran, padding, skala type, aturan sentuh 44 px atau token spacing. Bila pemilik memang menginginkan kontrol 40 px, itu keputusan baru yang mengubah aturan dan tes tersebut.

Keputusan:
- Pemecahan halaman design system (DEC-030) di-commit sebagai `74a0462`. Re-skin dan dua komponen di-commit tepat di atas commit itu, di branch `feat/affectui-port`.
- Skala radius: `--radius-md` 8 → 10 px, `--radius-lg` 12 → 16 px, `--radius-xl` 16 → 20 px; `xs`, `sm`, `tick`, `ctl`, `full` tetap. Aturan nesting tetap berlaku (20 − 4 = 16). Turun satu langkah: segmen dan thumb segmented/tabs, tombol di dalam field (stepper number input, toggle password, tombol kalender date picker), status chip multi-baris, rail filter, `Notice` dan pesan galat form sign-in (satu baris 40 px: lg → md, karena 16 px di kotak 40 px terbaca sebagai pil), gelembung galat rentang waktu (26 px: md → sm) (design-system §3.4).
- Tombol primary: gradien dari atas, ring 1 px dan tepi terang, sebagai token `--action-top`/`-bottom`, `--action-hover-*`, `--action-edge-*`, `--action-ring` dengan nilai blok terang dan gelap `affect/button.tsx`. Semuanya digambar di dalam kotak: ring adalah border 1 px, tepi terang tiga inset shadow tepat di dalamnya. Upstream menggambar ring di luar kotak (spread 1 px), sehingga tombol 32 px tergambar 34 px di samping kontrol 32 px lain dan jarak outline fokus tinggal 1 px; itu melanggar tinggi tergambar 32 px kontrol header (design-system §5.2). Di gelap ring bernilai `#d4d4d8` (stop tepi paling gelap), karena ring upstream (hitam 60 %) hilang di halaman gelap. Kontras label di tiap stop: terang 12,88 / 16,49 (hover 11,07 / 14,73), gelap 16,59 / 14,37 (hover 18,24 / 15,47). Di palet selain Current tombol tetap `--action` datar (stop, tepi dan ring dialiaskan ke `--action`), karena stop-nya hanya disetel untuk Current. Drop `0 2px 4px` bawaan affectUI tidak diambil: tombol bukan layer melayang.
- Tombol Danger: isi `--down-soft` dengan teks `--down-ink`, tanpa border; hover `--down-soft-hover` (token baru; kontras 4,58:1 terang, 5,39:1 gelap). Satu-satunya state bertepi adalah disabled (`--down-mark`): pada opacity 0,4 isi lembutnya hanya 1,05:1 terhadap card (gelap 1,02:1), jadi tanpa tepi kotaknya hilang. Tombol secondary: tepi `--line` menggantikan `--line-strong`, `--shadow-xs` tetap; grup tombol header yang digambar tangan dengan tampilan yang sama (trigger search, grup rentang waktu, grup refresh) ikut ke `--line` supaya satu baris punya satu bobot tepi. `--press-scale` 0,98 → 0,97. Tombol disabled 0,5 → 0,4; `BlockedButton` tetap 0,5 karena bisa difokus dan labelnya harus terbaca.
- Field: batas tetap `--control-border` (3,65:1 di card terang, 4,21:1 gelap); tepi tipis affectUI `#e6e6e8` hanya 1,25:1, di bawah 3:1 WCAG 1.4.11. `Textarea`, catatan audit di `ConfirmActionDialog` dan field combobox (`ds/combobox-search.tsx`) ikut pindah dari `--line-strong` (1,37:1) ke `--control-border`. Ditambah `--shadow-xs` di bawah input, select, textarea, affix dan number input lewat satu aturan `base.css`. Ring fokus, wash invalid dan placeholder tidak berubah.
- Menu dan popover: radius saja. Padding 5 px affectUI tidak ada di skala spacing dan tepat di tengah 4 dan 6, jadi tetap 4 px; baris 34 px di luar tinggi 28 / 32 / 36, jadi tetap 32 px.
- Segmented dan tabs default: track tanpa garis (border 1 px dibuat transparan supaya kotaknya tetap 34 px). Pagination: halaman aktif tanpa garis. Card dan panel hanya mengikuti token radius; bayangan, tangga surface, warna, ink dan warna primary/fokus tidak berubah.
- Tidak diambil dari affectUI: kontrol 40 px, tepi field tipis, ring fokus biru (`rgba(0, 96, 226, 0.7)`; fokus tetap `--primary`), blur, dan ukuran type-nya. Alasan dan tempat tiap aturan ditegakkan ada di design-system §3.7.
- Item vendor tetap mengikuti app lewat alias `--aui-*`; dengan token radius baru mereka tampil 6 / 10 / 16 px (bawaan upstream: button 12, text field 10, card 16).
- Item Pro affectUI tetap tidak disalin (berbayar, DEC-028, DEC-030). Dua komponen ditulis dari kebutuhan, bukan dari implementasi item Pro, di atas token dan komponen yang sudah ada: `BreakdownCard` (`packages/ui/src/charts/breakdown-card.tsx`: satu total dipecah jadi bagian berperingkat, lima state; design-system §6.9, tampil di `/ds/data`) dan `SetupChecklist` (`packages/ui/src/ds/setup-checklist.tsx`: tugas setup berkelompok dengan progres; design-system §5.17, tampil di `/ds/feedback`). Tidak ada komponen input baru di `packages/ui`; contoh "Connected service settings" di `/ds/forms` menyusun komponen yang sudah ada.
- Experiment card, prompt library dan billing schedule dilewati: tidak ada modul starterkit yang membutuhkannya.
- Figma tidak diperbarui oleh pekerjaan ini. Kode mendahului Figma untuk re-skin dan dua komponen; draft berversi terutang ke Designer (NEXT-DES-004, `docs/standards/figma-versioning.md` "Code ahead of Figma"). Tidak ada migrasi Figma yang diklaim.

Batas yang diketahui:
- Nilai gradien, skala radius, pengecualian satu langkah dan pilihan komponen adalah pilihan Core; Designer boleh menolak atau mengubahnya saat membuat draft Figma.
- Verifikasi 14 November 2026 sesudah integrasi dan perbaikan tinjauan (macOS, Chromium; log di `.superpowers/scratch/reskin-fix/`): `bun run check` lulus (ui 837 tes, shared 27, web 299, api 562). Build `.next-e2e` lulus; `bun run budget` 29 dari 29 rute di bawah 250 kB, dua yang paling sempit `/audit/activity` (233 byte tersisa) dan `/users` (260 byte). `bun run e2e` penuh: 532 lulus, 99 skip, 1 gagal. Yang gagal `permissions.spec.ts:76`: tes mencari radio "Send an invitation link", sedangkan `user-form.tsx:160` berlabel "Invite by email"; kedua berkas tidak diubah di working tree ini, jadi itu oracle usang yang sama dengan catatan DEC-030 (CI-DEV-001), bukan akibat re-skin.
- Baseline macOS `ds.spec.ts` dibuat ulang (15 dari 28 berkas berubah) dan lulus dua run berikutnya serta run penuh. Dua kali pembuatan ulang tidak identik byte demi byte di 6 berkas: paling banyak 60 piksel berbeda, selisih kanal paling besar 2, rasio paling besar 0,000015 terhadap toleransi tes 0,002. Baseline Linux tetap belum ada (DEC-030).
- Dilihat di browser (terang dan gelap, 3×): tombol primary 32 px di samping tombol lain, Danger disabled, baris kontrol header, `Notice`, popover date picker, field combobox, contoh "Connected service settings". Belum dilihat: mode forced-colors, palet selain Current, state hover dan pressed gradien, tombol primary saat fokus (jarak outline 2 px diturunkan dari CSS: semua bayangan `inset`, `outline-offset` 2 px), dan apakah `<select>` native menggambar box-shadow di browser selain Chromium.
- Hasil tinjauan sesudah integrasi, selain yang sudah disebut di atas: `SetupChecklist` memindahkan fokus yang hilang saat aksi tugas ter-unmount (aksi berikutnya di grup, lalu summary grup yang terbuka, lalu pesan selesai) lewat satu bagian client `ds/setup-checklist-root.tsx`, dan hitungan di header jadi live region; `BreakdownCard` tidak lagi memberi wash ke bagian yang hanya keluar dari lipatan atau ke baris lipatan, tidak memberi dua baris bernama warna yang sama saat bagian lebih dari enam tanpa `slot`, dan `max` yang bukan angka jatuh ke 5; popover date picker tidak lagi bertepi ganda; contoh "Connected service settings" memakai `Checkbox`, bukan `Switch`, karena form-nya disimpan belakangan.
- Mode gelap: tepi tombol secondary `--line` di atas card hanya 1,18:1 dan `--shadow-xs` bernilai `none`, jadi garis luarnya nyaris tak terlihat. Di `ConfirmActionDialog` tombol konfirmasi Danger dan pesan gagal kini memakai isi dan ink yang sama.
- Grup header (search, rentang waktu, refresh) kini `--line` seperti tombol secondary: di gelap tepinya 1,18:1 di atas card. Grup itu tidak punya `--shadow-xs`, sedangkan tombol secondary di sampingnya punya (terang saja). Field combobox dan sel OTP tidak punya drop saat diam.
- Contoh "Form and validation" di `/ds/forms` (sudah ada di `HEAD`, di luar perubahan ini) masih menaruh `Switch` di form yang disimpan belakangan (`forms-section.tsx`, tombol "Save profile"); aturan `Switch` menyuruh `Checkbox`. Belum diubah.
- `OnboardingChecklist` (`ds/saas-patterns.tsx`, daftar datar dengan hitungan) dihapus atas keputusan pemilik (2026-11-19) dan digantikan `SetupChecklist`; contohnya di `/ds/forms` dihapus, entri katalog node Figma 65:922 kini menunjuk `SetupChecklist` di `/ds/feedback`. Node Figma itu sendiri belum diubah (NEXT-DES-004).
- Screenshot `docs/assets/screenshots/design-system.png` di README diambil dari `/ds/data` sebelum re-skin (DEC-030).

## DEC-032 — Stabilisasi CI sebelum merge ke main

19 November 2026 — pemilik meminta branch `feat/affectui-port` di-merge ke `main` dalam keadaan stabil. `main` di GitHub merah pada tiga push terakhir (run 42471589733, 42502573858, 42541582451), jadi CI dihijaukan dulu lewat PR #8.

- Gitleaks: dua temuan `generic-api-key` di commit `f453239` adalah prosa dokumen ("margin3/35/258byte" di `docs/product.md`, "independentbudget22rows" di `docs/architecture.md`), bukan secret. Keduanya dicatat di `.gitleaksignore` dengan fingerprint-nya; aturan gitleaks lain tidak diubah.
- `permissions.spec.ts` (CI-DEV-001): tes opsi undangan mengikuti label sekarang "Invite by email" dan alasan "Activate this user to use an invitation." (`user-form.tsx`); tetap membuktikan nonaktif = disabled dan tidak terpilih, aktif lagi = enabled. Oracle `ds-components` soal child Users, bagian lain CI-DEV-001, tidak gagal di dua run PR ini.
- Baseline Linux `ds.spec.ts`: 28 berkas diambil dari artifact run 44465788522 (run pertama PR, tempat 28 kasus itu gagal karena berkasnya belum ada), lalu run 44467962556 lulus terhadap berkas itu. Itu satu kali pencocokan antar dua render di runner yang sama jenisnya, bukan uji berulang.
- `audit-investigation.spec.ts`: dua kasus gagal di runner CI dan lulus di macOS. Sebabnya tes memanggil `history.pushState` sebelum router Next hydrate dan mengganti fungsi native-nya, sehingga alamat berubah tetapi router tidak tahu. Tes kini menunggu penggantian itu (`pushUrl`). Direproduksi di macOS dengan CPU 6× lebih lambat: 5 dari 7 kasus "controlled" gagal sebelum, 7 dari 7 lulus sesudah. Kode produk tidak diubah.
- Hasil run 44467962556 pada `b87ee04` (ubuntu-24.04, Chromium): gitleaks, check dan empat shard E2E sukses; 533 lulus, 99 dilewati, 0 gagal; budget lulus, tersempit `/users` 260 byte.
- Tidak didiagnosis: osilasi tinggi screenshot galeri mobile (CI-DEV-002) dan first paint kosong `/users` gelap/reduced di mobile (CI-DEV-003). Galeri tunggal itu sudah dipecah jadi tujuh halaman (DEC-030) dan kasus `/users` lulus di kedua run PR; akar masalah lama tetap tidak diketahui, jadi keduanya dipantau, bukan ditutup.


## DEC-033 — Produk recon dibangun di atas Starterkit sebagai modulith

19 November 2026 — pemilik menyetujui desain `docs/superpowers/specs/2026-11-19-recon-architecture-design.md` (sesi core-recon). Engine recon generik (jenis recon apa pun lewat config), modul baru `spaces`, `sources`, `ingest`, `recon`, `engine`, `breaks`, `approvals` di `apps/api` dengan feature web pasangannya. Matching set-based di PostgreSQL 18; DuckDB dan engine terpisah (Go/Rust) ditunda/ditolak (§5 desain). Throughput belum terukur: spike S1 dulu sebelum janji SLA.

## DEC-034 — Space multi-tim + RLS (mengubah "Tidak ada tenant")

Satu aplikasi dipakai banyak tim (Treasury, CTOP, FICO, …), tiap tim punya space dan membership sendiri. Model pool: tabel bersama dengan `space_id` + Row Level Security (`FORCE`, role app non-owner tanpa `BYPASSRLS`, `SET LOCAL` per transaksi), `space_id` di setiap unique/FK. Role global yang ada tetap untuk administrasi aplikasi; enam role per space (enum tetap di fase 1; kini tujuh role, lihat DEC-037). `docs/architecture.md` bagian "Tidak ada tenant" perlu diperbarui saat modul `spaces` dibangun. Terbuka: penerimaan IT risk bank atas isolasi logis.

Catatan 19 November 2026 (Task 5, route `spaces`): seed default memberi role Admin `space.view` + `space.manage`, jadi Admin bisa menambahkan dirinya ke space mana pun (tercatat di activity sebagai `space.member_set`; tanpa approval kedua sesuai spec §11b). Menghapusnya cukup satu pengecualian di permission Admin pada `apps/api/src/db/seed/system.ts`.

## DEC-035 — Proses worker + pg-boss, tanpa broker baru

`apps/api` punya dua entrypoint dari image yang sama: `api` dan `worker`. Job dan jadwal (interval tiap N menit, daily) lewat `pg-boss` di PostgreSQL yang sama; bukan k8s CronJob, bukan Redis/broker. Deploy: RKE untuk aplikasi, PostgreSQL HA di VM terpisah. Worker stateless dan auto catch-up dari watermark/file yang tersimpan. Perilaku pg-boss (gabung job per kunci, cap konkurensi, failover) diverifikasi di spike S2.

## DEC-036 — Pengecualian sempit aturan AGENTS.md untuk engine dan ingest

Disetujui sebagai bagian desain, diterapkan beserta tesnya saat modul dibangun: SQL hasil kompilasi rule hanya di `modules/engine/sql/*` dan `COPY` hanya di `modules/ingest/copy.ts` (allowlist `boundaries.test.ts`, nilai tetap parameter terikat); pool koneksi worker dengan `statement_timeout` per queue (pool api tetap 5 s); tabel berpartisi lewat migration SQL custom. Dependency baru dipin exact: `pg-boss`, `@marcbachmann/cel-js`, `csv-parse`, driver DB sumber (`mssql`, `oracledb`, `mysql2`/`ibm_db` bila perlu), `@xyflow/react` (web, di-load lazy; dibatalkan oleh DEC-037, tidak dipasang).

## DEC-037 — Record generik, mode snapshot, builder pipeline, role source_admin

19 November 2026 — keputusan core-recon atas delegasi pemilik (tim recon berjalan otomatis), dicatat di spec §8, §11a, §11b.
- Inti data recon bernama `record` (bukan `txn`): KSEI adalah recon posisi (FSD-UREQ-9797). Amount/currency/direction/event_time opsional; config mendeklarasikan `measure` opsional.
- Mode pull `snapshot` per business_date dengan aktivasi atomik setelah sukses penuh; snapshot lama disimpan (menutup risiko legacy R-7).
- Builder config = pipeline kolom tetap (varian A prototipe designer); `@xyflow/react` dan spike S6 batal.
- Role space ketujuh `source_admin` untuk IT pemegang kredensial source; mapping boleh diselesaikan IT atau `config_maker` (pemilik).

## DEC-038 — Budget first-load JS 252 kB

19 November 2026 — keputusan core-recon (delegasi pemilik). SpaceSwitcher sekarang ada di shell setiap halaman (± 0,5 kB) dan potongan route-local tidak tersedia (halaman /users, /users/[id], /audit/activity, /audit/auth merender kodenya di first paint; dialog sudah lazy); kelebihan terbesar 740 B (/users/[id] 250,7 kB). Budget dinaikkan ke 252 kB. Tindak lanjut REC-PERF-1: Turbopack menduplikasi modul DS di beberapa chunk first-load (StatusChip ×3, EmptyState ×4 di /users/[id]); diselidiki sebelum Plan 4 menambah kode shell/live day.

## DEC-039 — PostgreSQL dikelola tim sendiri

19 November 2026 — info pemilik: PostgreSQL disetup tim kita sendiri; keputusan core-recon atas REC-Q2/Q3.
- Replikasi synchronous (mis. Patroni dengan 1 standby sync): aksi manual user (manual match, approval) tidak hilang saat failover.
- Tanpa PgBouncer mode transaction: engine memakai LISTEN/NOTIFY (progres SSE) dan advisory lock per transaksi; bila pooler diperlukan, mode session. Pool aplikasi dibatasi lewat `DB_POOL_MAX`, `WORKER_DB_POOL_MAX`, `JOBS_POOL_MAX`.
- Role aplikasi bukan superuser dan tanpa `BYPASSRLS` (syarat RLS antar space, DEC-034); migrasi berjalan sebagai owner schema.

## DEC-040 — Budget first-load JS 300 kB; UX dan library interaktif didahulukan

19 November 2026 — arahan pemilik: budget di atas 250 kB tidak masalah selama UI/UX bagus dan library interaktif yang tepat dipakai. Budget menjadi pagar terhadap pembengkakan yang tidak disengaja, bukan target: 300 kB gzip per route. Pemeriksaan `next/dynamic` harus `ssr: false` tetap berlaku supaya angka budget jujur. REC-PERF-1 (duplikasi modul DS antar chunk) turun dari penghalang ke perbaikan biasa. Menggantikan angka DEC-038.

## DEC-041 — UI interaktif dengan React Flow (hybrid lajur terkunci)

19 November 2026 — keputusan pemilik atas usulan core-recon (sebagai PO). Membalik keputusan builder varian A di DEC-037: alasan budget sudah gugur (DEC-040) dan kekhawatiran "urutan eksekusi tidak terlihat" dijawab dengan lajur terkunci. `@xyflow/react` 13 + `elkjs` + `@dnd-kit/sortable` dipakai untuk builder config (Sources → Sides → Passes berurutan → Outcomes, angka simulasi di edge), Space map di Today, pipeline Live day dan graf Explain. Setiap kanvas punya "View as list"; phone memakai list. Spike REC-S6 (200+ node, keyboard, tema, ukuran) sebelum Plan 3. Detail di spec §11a.

## DEC-042 — Baca source yang di-share lewat policy SELECT tambahan

20 November 2026 — core-recon (Plan 2 Task 2). Spec §11 dan komentar `0007_space_rls.sql` menetapkan policy RLS hanya memeriksa baris sendiri (`recon_space_visible(space_id)`). Share source lintas space (§11 "dibagi ke space lain lewat `source_share` read-only") tidak bisa dinyatakan begitu, jadi `sources` dan `source_versions` mendapat satu policy permisif `FOR SELECT` tambahan (`<tabel>_shared`) dengan sub-select ke `source_shares`, dan `source_shares` mendapat policy `FOR SELECT` atas `recon_space_visible(to_space_id)`. Policy semua-perintah yang standar tetap satu per tabel, sehingga tulis tetap hanya di space pemilik. Pemeriksa RLS di `boundaries.test.ts` memuat daftar policy SELECT tambahan ini dengan alasannya; entri basi menggagalkan tes. Versi `retired` ikut terbaca karena record lama (Task 5) menunjuk versi source yang dipakai saat ingest. Policy yang sama dipakai untuk `records`/`raw_rows` di Task 5. Biaya bila keliru: sub-select per baris pada baca lintas space; diukur saat data volume Plan 2 Task 5.

## DEC-043 — Aturan break/hari untuk Plan 5 (jawaban audit page 05)

20 November 2026 — core-recon, atas pertanyaan designer-recon (Build notes 05). Usulan bawaan; angka ambang tetap data milik bank.
- **Purge**: fase 1 tanpa purge manual. Data lama dihapus oleh retensi terjadwal (janitor, per tabel, dicatat di activity). Baris "purge" di matriks approval §11 berlaku saat purge manual dibuat (fase 2); layar tidak didesain sekarang.
- **Batas write-off**: diatur `space_admin` di halaman pengaturan space ("Write-off limit for reviewers", per mata uang). Kosong = setiap write-off dan adjust di-approve `space_admin`. Tidak ada angka bawaan; contoh di desain hanya ilustrasi.
- **Hari macet di Closing**: hari pindah ke Closing pada `close_at` config; bila source belum lengkap sampai `close_at + grace_minutes`, hari ditutup sebagai Closed dengan tanda "Data incomplete" (alasan per source), item tanpa pasangan menjadi break. Data yang datang kemudian menutup break lewat AUTO_MATCHED_LATE_DATA hanya bila `carry_over_days` > 0.
- **Perubahan batas**: dicatat di activity log. Approver ditentukan saat approve dengan aturan yang lebih ketat dari (batas saat request dikirim, batas saat approve): batas yang diturunkan berlaku juga untuk request yang menunggu, batas yang dinaikkan tidak melonggarkan request yang sudah dikirim.
- **Approve Adjusted**: sama dengan write-off: `reviewer` bila nilai penyesuaian dalam batas, `space_admin` bila di atas batas; maker ≠ checker per user id.
- **Konfirmasi non-destruktif**: `ConfirmActionDialog` mendapat varian tombol primary untuk aksi massal yang tidak destruktif (assign, resolve tanpa approval); dikerjakan di Plan 5.

**Amandemen 22–23 November 2026** (pemilik lewat Captain, spec `docs/superpowers/specs/2026-11-22-match-unmatch-design.md`, plan `docs/superpowers/plans/2026-11-22-match-unmatch.md`). Bullet "Hari macet di Closing" di atas kini dibaca dengan tiga mode carry over:
- **Carry over 0 / N / selalu** (`ReconSpec.carry_over_days`: `0..31 | null`): 0 = unmatch hanya dicek pada run harinya (`late_match` false, tidak pernah ikut pool hari berikutnya); N = dicek sampai business date + N; `null` = selalu, sampai match atau ditutup orang. Untuk `null` engine memakai carry efektif per run: hari sejak unmatch tertua yang masih dicek (open, atau break "No counterpart" dengan `late_match`) sampai tanggal run, paling sedikit 31 (data telat yang bertanggal sebelum unmatch tertua tetap masuk) dan paling banyak 3660 (`effectiveCarry`, `apps/api/src/modules/engine/service.ts`; dicatat di `counters.carry` run agar jendelanya tidak bergeser).
- **Kata di layar**: **Match** dan **Unmatch** untuk item; membatalkan pasangan = **Undo match** ("Request undo match"); menerbitkan unmatch ke bank = **Request posting**. Kunci internal (`break`, kind `unmatch`, route `breaks`) tidak berganti nama.
- **Posting**: ditawarkan hanya bila versi live recon memposting unmatch (`posts` di `BreakDetailDto`); pada approval terakhir item ditutup sebagai `POSTED` dan aksi postingnya diantrekan (`apps/api/src/modules/engine/break-requests.ts`, tes `break-actions.test.ts` "on final approval it closes as POSTED"). Posting yang gagal tampil di Posting dan Today; item tetap tertutup.
- **Menu**: Breaks menjadi **Unmatch** (`apps/web/src/lib/shared/nav.ts`), dengan judul, daftar dan detail yang sama.
- **Antrian Unmatch** (Batch 8): default = semua state yang belum resolved, tanpa default assignee; "Mine or unassigned" adalah filter cepat, bukan bawaan. Item yang tidak dicek lagi (recheck `no`, atau carry over-nya lewat hari ini) bertanda "Not checked again"; filter "Checked again" yes/no dan rentang nominal (unit mayor per mata uang item, nilai absolut) ikut list, facets dan summary.

## DEC-044 — Database dan tabel source dipilih dari katalog server

20 November 2026 — permintaan pemilik lewat Captain (berperan PO), dicatat po-recon. Setelah Test connection lulus, wizard source (baru dan edit) mengisi Database dan Table dari katalog server yang bisa dibaca akun itu, bukan teks bebas; Oracle tetap mengetik service name lalu memilih schema/tabel. Teks bebas tetap tersedia sebagai jalan keluar ("Type a name instead") untuk katalog yang dibatasi hak akses. Koneksi yang diubah setelah test menandai daftar usang tanpa menghapus pilihan. Query katalog mengikuti aturan konektor yang ada: allowlist per dialect, guard `source_admin`, tanpa kredensial ke browser. Keputusan atas review po-recon (Captain, 20 Nov): daftar/pencarian katalog limit sendiri 60/menit per user (Test tetap 20/menit), debounce di klien, satu log per ambil daftar; koneksi tersimpan yang diubah (host/port/user/engine/database) mewajibkan password diketik ulang, ditegakkan di server, password tersimpan tidak pernah ke host lain; ganti Database = ubah koneksi tanpa versi baru, ganti Table = versi source baru lewat maker-checker; perubahan berantai menandai daftar/field usang, tidak menghapus; saran id hanya PK/unique NOT NULL, watermark NOT NULL diutamakan terindeks; hasil test menghitung tabel di database yang terhubung saja; picker hanya untuk `db_watermark` "A table" ("A SELECT" dan `db_snapshot` tidak berubah). AC di backlog REC-F2a.

## DEC-045 — Plan 3: engine dan builder list dulu, kanvas menyusul

20 November 2026 — keputusan pemilik lewat Captain (PO), dicatat po-recon. DEC-041 tetap berlaku; yang berubah hanya urutan. Plan 3 membangun engine dan builder versi list lebih dulu sebagai walking skeleton: config + versi + maker-checker minimal → pass exact + toleransi + mutual unique best → run manual/simulasi → hasil per pass di app; jadwal interval/daily dan catch-up sesudahnya. Gerbang pertama: config `source1` vs `source2` di `recon_source_test` menghasilkan angka kunci jawaban `docs/recon/source-test-db.md`. Builder list harus layak dipakai sendiri (urutan pass lewat Alt+panah dan drag, angka simulasi per pass). Spike REC-S6 dan kanvas React Flow menyusul di atas data nyata, sebagai task terakhir Plan 3 atau awal plan berikutnya, memakai data dan kontrak yang sama. Tes hanya yang terdampak, tanpa E2E. Backlog REC-F3, REC-S6.

## DEC-046 — Suggested saat tutup hari menjadi break

20 November 2026 — core-recon atas rekomendasi po-recon, dikonfirmasi Captain (PO) untuk aturan suggested. Pass bertoleransi menghasilkan *suggested* yang tidak pernah menjadi match tanpa keputusan operator; selama belum diterima, item dihitung open di match rate dan sign-off, dan hasil run menampilkan delta (selisih jumlah / hari) serta pass pengusulnya. Saat tutup hari, suggested yang belum dikonfirmasi menjadi break dengan alasan dari pass-nya ("Amount differs" / "Date differs"); pasangan yang disarankan tetap tersimpan sebagai resolusi satu klik di break, ageing dari D0. Alternatif yang ditolak: memblok sign-off selama ada suggested (satu suggestion terlupa menahan seluruh hari). Menerima di dalam toleransi = manual match tanpa approval; di luar toleransi = force match dengan approval (REC-F5).

## DEC-047 — Break lintas hari tetap kandidat dalam jendela carry-over

21 November 2026 — keputusan Captain atas delegasi pemilik, dicatat po-recon. Break yang `business_date`-nya masih di dalam jendela `carry_over_days` (`business_date ≥ run_date − carry_over_days`) tetap menjadi kandidat untuk **semua** pass pada run berikutnya, bukan hanya item `open`. **Batas pool** (Captain, 21 Nov): hanya break berasal "No counterpart" (`NEAR_MISS.none`, `apps/api/src/modules/engine/sql/breaks.ts:56`) yang masuk pool lintas hari. Duplicate, suggestion yang tidak dikonfirmasi (DEC-046) dan near-miss ("Currency differs", "Amount differs" di luar toleransi) tetap di luar, karena sudah punya pasangan atau keputusan sendiri. Hasilnya bergantung pada jenis pass yang menemukan pasangan:
- **Pass `accept: auto`** (`PASS_ACCEPT`, `packages/shared/src/recon.ts:8`): break ditutup sebagai `AUTO_MATCHED_LATE_DATA` tanpa approval; bila hari break sudah sign-off, match dicatat di hari berjalan dengan tautan ke hari beku dan sign-off tidak dibuka ulang (spec §11b).
- **Pass `accept: suggest`**: break tetap break; pasangan usulan dan pass pengusulnya dilampirkan, dan operator menerimanya dengan "Match pair" satu klik di halaman break (aturan toleransi/approval DEC-046 dan REC-F5 berlaku).

`carry_over_days = 0` (KSEI) tidak berubah: break tidak pernah ikut pool hari berikutnya. Spec §9 langkah 3 ("pass berurutan atas item `open` saja") perlu disesuaikan dengan keputusan ini. Backlog REC-F3, REC-F5.

## DEC-048 — Run harian: tidak ada jendela EOD global; statement pass dibatasi umur job antreannya

21 November 2026 — pemilik: jendela EOD tidak punya ukuran tetap, bisa jam berapa saja, dan tiap recon punya jendelanya sendiri (jam run `schedule.at` dan `close_at` di spec config). Gerbang REC-P1 (2) karena itu bukan target menit: run harian 3 juta/sisi harus selesai (`succeeded`) di pool worker tanpa kena batas statement atau umur job; durasinya dicatat sebagai acuan bagi tim untuk memilih `schedule.at` sebelum `close_at` recon mereka. Captain: statement pass satu tanggal memakai `statement_timeout` = umur job antrean run-nya (`recon.tick` 600 s, `recon.daily` 3.600 s, `recon.heavy` 28.800 s; `passTimeoutMs`, `apps/api/src/modules/engine/service.ts`), bukan `JOB_STATEMENT_TIMEOUT_MS` 120 s, sesuai DEC-036 ("`statement_timeout` per queue"): waktu statement pass tumbuh dengan volume tulisnya (klaim, grup, anggota, cek FK), bukan karena plan buruk. Bila satu tanggal melewati umur job, langkah berikutnya: pass dipecah per bucket hash kunci di atas pool sementara (temp table). Peringatan "run harian diperkirakan melewati jam tutup recon" = REC-FUT baru, belum dikerjakan.

## DEC-049 — Baris kembar dalam satu file atau snapshot adalah dua transaksi

21 November 2026 — pemilik: ada data tanpa kolom unik ("tidak ada data uniq"), sehingga dua transaksi asli bisa sama persis di semua kolom. Sebelumnya dedup `(row_hash, business_date, snapshot)` membuang baris kedua tanpa jejak. Captain: di dalam satu file atau satu snapshot, baris yang sama ke-n (n ≥ 2) disimpan dengan `row_hash` = sha256(hash + "#n") (`Origin.seen`, `apps/api/src/modules/ingest/service.ts`); kemunculan ke-1 tetap hash aslinya, jadi file yang dikirim ulang atau versi koreksinya tetap tidak menggandakan apa pun, dan snapshot diganti utuh per tanggal. Pull watermark tidak dinomori: lookback membaca ulang baris dengan sengaja, dan `id_column` (unik bersama watermark-nya) yang membedakan barisnya; source tanpa kolom unik memakai snapshot. Tes: `pipeline.test.ts` "rows with no unique column".

## DEC-050 — Today dan Live day: angka dari `days` run, snapshot per 15 s, alert freshness per config

21 November 2026 — core-recon (Plan 4, keputusan yang bisa dibalik pemilik):

- **Angka hari = `days` run live terakhir yang sudah final dan mencakup tanggal itu** (`recon_runs.days`, ditulis
  `finalizeRun`, ditulis ulang setelah tutup hari; `apps/api/src/modules/engine/today.ts`). Layar tidak menghitung
  `recon_items` tiap kali dibuka: pada volume S1 (±18M item/sisi/hari) hitung ulang per baca tidak muat dalam statement
  timeout 5 s. Angka berubah sekali per run, sesuai spec §11a ("beranimasi sekali per tick"). Break terbuka dihitung dari
  indeks parsial `recon_items_breaks` (0040).
- **Snapshot tiap 15 s selama tab terlihat, bukan SSE** (`LIVE_POLL_MS`, `apps/web/src/lib/shared/queries.ts`). Spec §9
  "Progres ke UI" menyebut SSE dari `pg_notify`; itu butuh stream panjang lewat BFF (batas 10 s dan relay jawaban utuh di
  `apps/web/src/lib/server/backend.ts`, AGENTS.md §3) dan satu koneksi LISTEN di API. AC REC-F4 "reconnect menampilkan
  snapshot terkini" terpenuhi karena setiap baca adalah snapshot. SSE dikerjakan bila ada kebutuhan latensi < 15 s.
- **Alert freshness disimpan per config** (`recon_alerts`, `alertStale` di `schedule.ts`): satu keadaan stale (spec §9:
  tanpa run terjadwal sukses dalam 2× interval, selama masih ada yang dijalankan) = satu alert, diulang paling cepat tiap
  jam; upsert bersyarat, jadi dispatch yang bersamaan mengalert sekali (tes `schedule.test.ts` "a stale spell alerts
  once"). Alertnya masih baris log; kanal di luar app tetap REC-FUT-10.

## DEC-051 — Superadmin melakukan dan membuka semuanya, termasuk melewati maker-checker

22 November 2026 — pemilik (sesi core-recon). User yang memegang role global **Superadmin** (`isSuperadmin`,
`packages/shared/src/permissions.ts`):

- membuka setiap space yang ada seolah memegang ketujuh role space (`authenticateInSpace` di
  `apps/api/src/modules/auth/guard.ts`; GET /v1/spaces mendaftar semua space dengan semua role). Space yang tidak ada
  tetap 403;
- boleh meng-approve atau me-reject versi source dan recon yang dia buat, ubah, atau kirim sendiri: `notAContributor`
  (`modules/recon/service.ts`, `modules/sources/service.ts`) dan `approvalBlocked` tidak menghalanginya. Pilihan pemilik
  dari dua opsi; opsi "akses penuh, SoD tetap" ditolak. Risiko yang diterima: kontrol maker ≠ checker bisa dilewati satu
  orang yang memegang Superadmin; jejaknya tetap di activity log (maker dan checker dengan user id yang sama).

Yang **tidak** berubah: Superadmin tidak bisa menonaktifkan, menghapus, atau reset password dirinya sendiri, dan
Superadmin aktif terakhir tetap dilindungi (`self_action`, `last_superadmin`), karena itu penjaga agar aplikasi tidak
terkunci, bukan batas wewenang. Ini menggantikan spec §11 "`platform_admin` (tanpa akses data default)" untuk Superadmin;
role global lain (Admin dengan `space.manage`) tetap tanpa akses data space. Tes: `spaces.test.ts` "a Superadmin …",
`recon.test.ts` "a Superadmin (owner rule, 22 Nov)", `approvals.test.ts`.

Bersamaan: seeder dipecah menjadi `permissions.ts`, `roles.ts` (Superadmin, Admin, Viewer, **Maker**, **Approver**) dan
`users.ts` (Superadmin dari `SEED_SUPERADMIN_*`; `maker` dan `approver` default bila `SEED_MAKER_PASSWORD` /
`SEED_APPROVER_PASSWORD` diisi) di `apps/api/src/db/seed/`; `db:seed:local` memberi maker source_admin + config_maker dan
approver config_checker di Treasury. User `checker` lama tidak lagi dibuat (yang sudah ada di database dibiarkan).

Tambahan 22 November 2026 (pemilik: "remove roles dummy dan user dummy"): seed sistem hanya membuat role Superadmin, Maker
dan Approver; Admin dan Viewer beserta user demo hanya dari seed demo (tes dan E2E), yang tidak lagi dijalankan stack dev
(`scripts/docker-dev.sh`). Superadmin stack dev dibuat dari `SEED_SUPERADMIN_*` di `docker-compose.dev.yml`. Di database
dev, user selain superadmin, maker dan approver serta role Admin dan Viewer dihapus.


## DEC-052 — Approval jadi workflow engine yang diatur admin; Superadmin lewat override

22 November 2026 — pemilik (sesi core-recon), atas desain `docs/superpowers/specs/2026-11-22-approval-workflow-engine-design.md`
(benchmark Oracle AME, SAP release strategy, Salesforce, ServiceNow, Power Automate, PeopleSoft write-off). Approval
tidak lagi di-hardcode per modul: satu engine untuk semua aksi yang butuh approval (force match, unmatch, write-off,
versi source/recon termasuk recon baru, sign-off, reopen hari, rerun). Workflow diatur per space dan per aksi: aturan
berkondisi atas atribut aksi (yang pertama cocok dipakai), tiap aturan 1–N level berurutan, tiap level satu atau lebih
grup approver (role space, role global, user) dengan any / all / N, grup dalam satu level digabung AND. Lantai SoD
tidak bisa dimatikan: peminta tidak menyetujui permintaannya sendiri, satu orang satu level per request. Rantai
di-snapshot saat request diajukan. Mengubah workflow sendiri butuh approval orang lain dengan rantai tetap di kode.

Jawaban pemilik atas empat pertanyaan desain:
- **Superadmin: hanya lewat override.** Superadmin tidak lagi otomatis lolos maker-checker. Ia tidak ikut rantai
  biasa, tetapi bisa memaksa approve dengan alasan wajib, dicatat terpisah (keputusan `override`). Ini **menggantikan
  bagian maker-checker dari DEC-051** saat engine fase A dirilis (sampai itu, perilaku DEC-051 berlaku). Akses
  Superadmin ke semua space dan semua role space tetap.
- **Yang mengedit workflow:** space admin di space-nya dan pemegang izin global baru `workflow.manage`. Perubahan tetap
  disetujui orang lain.
- **Reject di level mana pun:** request selesai dan kembali ke peminta dengan catatan. Peminta mengajukan ulang.
- **Delegasi, SLA/eskalasi, notifikasi email:** fase C, menyusul. Fase A: engine, rantai bertingkat, editor dengan
  "Who approves", timeline, inbox, migrasi request break. Fase B: versi source/recon, sign-off, reopen, rerun.

Yang masih terbuka (desain §9): template global lintas space, perilaku saat tidak ada aturan cocok (usulan: rantai
default), ambang nominal per mata uang tanpa konversi kurs, dan cakupan "360 derajat".

**Amandemen 22 November 2026 (pemilik):** workflow jadi modul tersendiri yang bisa di-binding dari modul lain
(desain `docs/superpowers/specs/2026-11-22-workflow-library-and-bindings-design.md`). Workflow = **library global**
(rantai level bernama, berversi); hanya pemegang `workflow.manage` yang membuat dan mengubahnya, orang lain yang
mem-publish. Tiap space punya **approval rules** per pemicu (force match, unmatch, write-off; fase B menambah pemicu):
aturan berkondisi yang memilih workflow, lalu `otherwise` (kosong = rantai default). Request memakai versi live terbaru
dari workflow yang dipilih dan menyimpan salinannya. Keputusan builder yang diterima bersama desain: approver hanya
dihitung bila anggota aktif space request (termasuk lewat role aplikasi); ganti nama workflow lewat draft yang
direview; publish tidak diblok bila satu space kekurangan orang (ditandai di Used by, request di space itu tetap
ditolak saat dibuka); Used by memperlihatkan semua space kepada pemegang izin workflow.

**Amandemen 2, 22 November 2026 (pemilik; menggantikan library global dan approval rules per space):** desain
`docs/superpowers/specs/2026-11-22-recon-approval-and-posting-design.md`, keputusan O1–O10. Workflow **milik space**
(O1; space admin space itu atau pemegang `workflow.manage` yang mengubah, orang lain yang mem-publish). Siapa yang
menyetujui sebuah perubahan diatur **di versi config recon** (O3, `spec.approvals`): per perubahan (force match,
unmatch, write-off) workflow default dan aturan berkondisi di atas katalog field versi itu (field break, kode recon,
field record sisi A/B), aturan pertama yang cocok menang, tanpa setup = rantai default. Workflow disematkan
`{id, version}`: publish versi baru tidak memindahkan recon (Used by menandai yang tertinggal). Mengubah approval saja
tidak menuntut simulasi ulang (`matching_hash` = hash spec tanpa `approvals`). Submit dan approve versi recon menolak
workflow yang hilang, beda space, diarsipkan atau versi yang tak pernah publish, dan field aturan yang tak lagi dibaca;
saat simpan hal itu peringatan. Arsip workflow ditolak selama versi recon (live atau terbuka) memakainya. Tabel
`approval_bindings` dihapus (migrasi 0050). Tahap 3–5 (connector Open API, aksi posting per level, mode grup; O2, O4–O10
dan keputusan builder §10) menyusul dengan rencana sendiri.

**Amandemen 3, 22 November 2026 (tahap 4, aksi dan posting; rencana
`docs/superpowers/plans/2026-11-22-approval-actions-stage-4.md`):** tiap perubahan di `spec.approvals` boleh punya
sampai 10 **aksi** (`posting` atau `notify`) yang dipicu `level_approved` (level N), `approved` atau `rejected`. Aksi
punya varian (maks 20): varian pertama yang kondisinya cocok dipakai, `when` kosong = setiap break; varian menyematkan
operasi `{connectorId, version, key}` dari versi connector yang sudah direview, mapping field request (field dengan
transform, nilai tetap, template, lookup, akun bernama), `per` (satu panggilan per break atau per request) dan perlakuan
amount 0. Akun dan tabel lookup ada di setup recon (`accounts`, `lookups`). Submit versi recon menolak aksi yang memakai
connector/operasi yang tak ada, field yang tak dibaca versi itu, akun tanpa nomor, dan field request wajib yang kosong.
Keputusan approve/reject/override menulis baris **outbox** `action_runs` (milik space, RLS) di transaksi yang sama;
indeks unik (request, aksi, event, level, break) membuat event yang sama tak pernah mengirim dua kali. Worker
(`integrations.action`) mengambil run sekali (queued → sending), menunggu run sebelumnya dari request yang sama,
memakai env aktif di versi connector yang disematkan, dan menutup run sebagai `posted`, `failed`, `not_sent` atau
`timeout`; payload hanya disimpan tersamar setelah dikirim. Lima kegagalan transport berturut-turut menahan panggilan
connector 60 detik; connector yang dimatikan tidak dipanggil; run `sending` lebih dari 120 detik jadi `timeout` dan
tidak dikirim ulang (cek ke bank sebelum bertindak). Tampilan: panel Posting di halaman break, halaman Posting (Work)
dengan filter status/jenis dan CSV, hitungan gagal/timeout/tidak terkirim 24 jam terakhir per recon di Today, dan
"What gets posted" di langkah Approval yang memakai break nyata. Tahap 5 (mode grup) menyusul.

**Amandemen 4, 23 November 2026 (tahap 5, mode grup; rencana `docs/superpowers/plans/2026-11-23-group-posting-stage-5.md`,
keputusan builder R1–R20 di sana dengan biayanya bila salah; owner: "ambil rekomendasi lo"):** varian aksi `posting`
yang dipicu `approved`/`level_approved` boleh `per: "group"` dengan `group: { key (≤ 5 field katalog text/date/list/number,
mis. Merchant ID), at: cutoff HH:MM | day_close }`. Break yang disetujui masuk grup terbuka (`posting_groups`, milik
space, RLS) per (versi recon, perubahan, aksi, varian, nilai kunci, mata uang, periode) di transaksi approval, di bawah
row lock grup, sekali per (request, aksi, break) (`posting_group_items`). Periode = tanggal approval Asia/Jakarta; di
atau setelah cutoff, atau setelah hari recon periode itu mulai Closing, atau bila grupnya sudah ditutup → hari
berikutnya. Kunci kosong tetap satu grup ("No Merchant id"). 500 break per grup; berikutnya membuka part 2. Grup
ditutup oleh job per menit (cutoff lewat) dan oleh `closeDay` saat waktu tutup hari lewat (semua grup periode ≤ hari
itu, cutoff ikut lebih awal); penutupan membangun satu payload dari nilai break saat approval (`group.sum`,
`group.count`, `group.period`, `group.key.<field>`, field di bawah array request = satu elemen per break) dan menulis
satu `action_runs` (`group_id` unik, tanpa request) yang dikirim worker tahap 4 sekali. Grup kosong tidak mengirim.
Sign-off (prepare/sign) ditolak selama ada grup periode ≤ hari itu yang terbuka atau run-nya queued/sending. Layar:
tab Posting groups di recon (detail `?group=`), "In the … group · … · waiting until …" di panel Posting break, baris
"Group of N items" di halaman Posting. Tanpa "send now" manual.

Sesudah review tahap 5 (23 November 2026, keputusan R21–R28 di rencana yang sama): dalam konteks grup, field uang
break (`break.amount`, jumlah tiap sisi) = total grup per field, bertanda; field biasa lain tetap break pertama, dan
simpan/submit memberi peringatan (tidak menolak) bila varian grup membacanya di luar array. Tanda jumlah ikut identitas
grup (kolom `negative`, migrasi 0060): jumlah negatif membentuk grupnya sendiri, tidak pernah dinet dengan yang positif.
Gabung grup memegang advisory lock per config (shared), penutupan grup memegangnya exclusive, sehingga approval saat
`closeDay` berjalan menunggu lalu masuk periode berikutnya. Grup day_close menyimpan `closes_at` = waktu tutup hari
periodenya menurut jadwal versi; bila tutup hari tidak datang, job per menit mengirimnya sesudah `closes_at` + grace
versi (60 menit bila tidak ada), dan grup yang masih terbuka 5 menit lewat `closes_at` tampil Degraded "Open past its
close" di tab dan Today. Nilai angka yang tidak muat persis di angka JSON (> 2^53 − 1, atau desimal > 15 digit) →
`build_error`. Nilai break di `posting_group_items` dienkripsi seperti payload run (`context_enc`).

## DEC-053 — Connector Open API global, berversi dengan maker-checker; rahasia per environment di luar versi

22 November 2026 — pemilik ("go" atas rencana `docs/superpowers/plans/2026-11-22-open-api-connectors-stage-3.md`, tahap 3
desain `docs/superpowers/specs/2026-11-22-recon-approval-and-posting-design.md` §4.2). Modul baru `integrations` (global,
tanpa space, tanpa RLS; menu Access → Open API). Satu connector = satu versi yang direview berisi profil keamanan
(`bank_mega_openapi_2_1`), environment dev dan prod (alamat, Host, partner id, channel id) dan operasinya (method, path,
batas waktu, pohon field request/response dari contoh JSON atau file OpenAPI, aturan sukses, field referensi, field yang
dimask, nilai tetap). `integration.manage` mengedit, orang lain yang mem-publish (Superadmin miliknya sendiri hanya override
dengan alasan); hanya pembuat draft yang menyimpannya. Versi recon (tahap 4) merujuk `{ connector, versi, kunci operasi }`,
bukan versi per operasi. Rahasia (client id, client secret, public key bank, CA bundle) disimpan per environment di
`connector_secrets` (`encryptSecret`), tidak masuk versi, tidak pernah dijawab API, activity hanya menyebut nama nilai
yang diganti. Panggilan: token di-cache per connector dan environment di bawah advisory lock (satu permintaan token
sekaligus, diperbarui 30 s sebelum habis); `X-EXTERNAL-ID` = tanggal (Asia/Jakarta) + nomor 12 digit per connector dan
hari, tidak pernah dipakai ulang; TLS selalu diverifikasi dengan CA bundle environment; format kabel mengikuti Recon-QR
(RSA PKCS#1 v1.5 atas `base64(key):base64(iv)`, AES-256-CBC, HMAC-SHA512, timestamp UTC `+00:00`). Hasil: ok, rejected
(401/403 atau bank menolak), not_sent (belum keluar), timeout (terkirim, jawaban tidak terbaca atau lewat waktu). "Try it"
hanya ke dev, 20 per menit per user, jawaban dimask. Connector bisa dimatikan darurat dengan alasan. Circuit breaker dan
grant `password` (LDAP) masuk runtime tahap 4.

**Amandemen DEC-053, 22 November 2026 (pemilik):** sertifikat TLS Open API bank tidak dicek secara bawaan ("normalnya ga
pernah ada sertifikat dev atau prod"; Recon-QR memakai `CURLOPT_SSL_VERIFYPEER false`). Tiap environment punya setelan
`verifyTls` (bawaan mati, bagian dari versi yang direview); CA bundle opsional dan hanya dipakai bila `verifyTls` hidup
(kosong = sertifikat tepercaya server; Bun memakai daftar CA-nya sendiri, CA internal lewat `NODE_EXTRA_CA_CERTS`).
Body dan jawaban tetap terenkripsi oleh profil keamanan; yang tidak terlindung tanpa cek sertifikat adalah panggilan
token (Basic auth client id dan secret) bila jaringan internal disadap. Field request dapat bernilai otomatis (message
ID = X-EXTERNAL-ID, tanggal-jam panggilan dengan format), diisi server di setiap panggilan, tidak pernah diketik user.

## DEC-054 — Pull watermark berhenti (pause) daripada melewati baris

24 November 2026 — review pull watermark DB. Baris sumber yang terlewat diam-diam menjadi unmatch palsu, jadi setiap
kasus yang tidak bisa diletakkan keyset membuat source pause dengan alasannya (`connectors/index.ts` `pullWatermark`):
baris yang mengulang watermark dan semua id column tepat di batas halaman (tiap halaman membaca satu baris lebih), dan
watermark atau id yang NULL (dicek per halaman; kolom yang bisa NULL, misalnya SELECT dengan LEFT JOIN, dicari sekali per
pull sebelum paging). Id teks diurutkan dan dibandingkan lewat satu ekspresi biner di kedua sisi pada SQL Server, MySQL
dan Oracle (`dialect.ts` `idExpr`); index pada id teks tidak lagi dipakai untuk ORDER BY di luar PostgreSQL. Cursor
menyimpan nama id column bersama id-nya (`{ columns, ids }`); id column lain (nama, urutan, jumlah) mulai lagi dari
watermark (`>=`).

- Watermark integer (sequence) tidak pernah mengisi `complete_through`: sequence tidak membawa waktu, dan transaksi
  dengan id lebih kecil bisa commit setelah id yang lebih besar terbaca, kapan pun. Margin waktu dari jam pull akan
  menjadi angka karangan yang bisa menutup tanggal sebelum baris terlambat tiba. Recon atas source seperti ini menutup
  tanggal pada close time + grace-nya; wizard menyebutnya di catatan look back (`model.ts` `lookbackNote`).
- Spec tersimpan dengan watermark date-only dan `lookback_seconds` di bawah 1 hari (86.400 s) akan pause pada pull
  berikutnya dengan alasannya (`lookbackOf`): perlu versi baru dengan look back minimal 1 hari.

## DEC-055 — Recon satu arah (A ke B): sisi B tanpa pasangan "Not required", bukan unmatch (aturan sisi B diperluas DEC-062)

24 November 2026 — pemilik: "recon itu bisa oneway, bisa two way … sisi A sebagai pintu, cek ke sisi B sebagai settle …
ada juga yg 2 arah". Versi recon punya `direction` (`two_way` | `a_to_b`; tanpa kunci = two-way, jadi spec lama tetap
sama), bagian dari spec dan matching hash: mengubahnya lewat draft, simulasi dan approval seperti setting lain. Desain:
`docs/superpowers/specs/2026-11-24-one-way-recon-design.md`.

- Representasi: status item baru `not_required` (migration 0069), bukan penanda di `break`, supaya semua pembaca break
  (Unmatch list, facets, summary, nav count, Today, dashboard, counter hari, sign-off) mengecualikannya tanpa diubah.
- Hanya kasus "No counterpart" polos sisi B yang not required. Near miss (currency, amount, date differs), Duplicate,
  Ambiguous dan suggestion yang belum dikonfirmasi yang memuat item sisi B tetap unmatch. Item sisi B baru not required
  bila tidak ada item sisi A dengan referensi yang sama di jendela dalam status apa pun selain `closed`: item B kedua
  untuk A yang sudah matched atau di-suggest dengan B lain (double settlement) tetap "No counterpart".
- Kembali ke two-way: approve versi yang bukan one-way membuka lagi item not_required config itu (status `open`, dalam
  transaksi publish, `reopened` di activity approve), lalu close/sweep berikutnya mengklasifikasikannya.
- Migration 0069 berjalan dalam satu transaksi (runner membungkus tiap file), jadi `CONCURRENTLY` tidak mungkin.
  `CREATE INDEX` menahan write ke `recon_items` dan `ADD CONSTRAINT … CHECK` memvalidasi dengan lock eksklusif, masing-
  masing satu scan penuh. Pada `recon_items` produksi yang besar jalankan di maintenance window. File yang sudah applied
  tidak diubah (forward-only).
- Dalam carry over item not required tetap kandidat pass berikutnya (seperti break "No counterpart"); dipasangkan
  otomatis jadi Matched tanpa resolusi. Carry over "always" tidak diperlebar olehnya (sisi B tidak pernah settle
  sendiri), jadi ia kandidat di jendela yang dijaga unmatch sisi A (minimal 31 hari).
- Operation result: status "Not required" (abu-abu) dan side state "Record not required"; rasio auto match dashboard
  tidak menghitung recordnya.

## DEC-056 — Operation result mengerjakan item seperti halaman Unmatch item; undo match juga untuk group yang tidak pernah break

24 November 2026 — pemilik: "fungsi2 yg bisa dilakukan di detail, masukan juga ke operation results". Membalik non-goal
"preview only" di `docs/superpowers/specs/2026-11-24-operation-result-design.md` (amandemen bertanggal di file itu).

- Dialog Explain memakai komponen yang sama dengan halaman Unmatch item (`apps/web/src/components/unmatch/`: hook
  `useUnmatchWork`, `SettleZone`, `RequestZone`, `UndoMatchButton`, model `workView` di `break-model.ts`). Satu
  implementasi, jadi aksi, konsekuensi dan alasan blocked tidak bisa berbeda antara kedua layar.
- Item yang dikerjakan sebuah baris: `summary.workItemId` dari `GET …/results/{rowId}/members` (item lone yang pernah
  break; dalam group: item yang ditahan request pending, lalu yang pernah break milik viewer, lalu yang pernah break,
  lalu item sisi A pertama).
- `breakOf` (`apps/api/src/modules/engine/break-resolve.ts`) juga menerima item `matched` dalam group live (bukan
  reversed, bukan simulasi) walau tanpa break reason, jadi undo match bisa diminta untuk group auto. Perubahan lain
  tetap ditolak `mayWork` (bukan break terbuka, 409). Detailnya membaca state `resolved`. Sesudah undo, item yang tidak
  pernah break kembali `open` dan halamannya 404 lagi.
- Aturan tetap: yang boleh meminta (pemegang item, reviewer, space admin, Superadmin), self-approval ditolak, satu
  request pending per item. Baru: satu request pending per group (request kedua pada item lain group itu 409); dulu
  hanya kebetulan terjaga karena item tanpa reason 404, dan dua break dalam satu group bisa masing-masing diminta.
- Tes: `break-requests.test.ts` "undo match of any live group …", `results.test.ts` "the item the row's actions go
  through", `apps/web/src/components/unmatch/break-model.test.ts` "workView …".

## DEC-057 — Inbox files: upload manual ke folder per space di disk, satu jalur ingest

**Keputusan (owner 25 Nov):** menu Inbox files menulis file upload ke `<entri pertama INBOX_ROOTS>/<kode space>/<folder>/`
(satu tingkat folder). File itu file biasa: source `file_inbox` yang menunjuk folder membacanya lewat pipeline yang
ada (cek selesai, tolak sha256 dobel, tanggal dari nama, karantina); tidak ada jalur ingest kedua. Nanti FTP sistem
lain menulis ke folder yang sama. Penyimpanan di disk dulu; MinIO atau S3 open source lain menyusul dengan mengganti
`inbox/disk.ts` saja. Arsip/pindah file setelah ingest belum.

- Izin: upload `operator` + `source_admin`; buat/hapus folder dan hapus file `source_admin`; lihat dan download semua
  role space (`SPACE_ACTION.viewInbox/uploadInbox/manageInbox`).
- Upload ditulis ke dot file lalu di-`link` ke namanya saat utuh (nama yang sudah ada 409, tidak pernah ditimpa);
  pipeline tidak pernah membaca dot file. Hapus file hanya selama belum ada source yang membacanya (state apa pun
  selain waiting → 409), disembunyikan dulu (dot name) supaya scan tidak mulai membacanya.
- Source `file_inbox` menolak folder di bawah root space lain ("Check input.path: Use a folder of this space.").
- Penyimpangan dari spec: tanpa `INBOX_ROOTS` menu tetap tampil dan halamannya menjelaskan (web tidak membaca config
  API); kini jarang terjadi karena compose memberi default `/data/inbox`.
- Tambahan owner 25 Nov (sesudah review): root inbox tiap space dibuat otomatis (saat space dibuat, dan janitor API tiap
  5 menit untuk semua space aktif, sekalian membersihkan sisa upload/hapus berumur lebih dari 24 jam); compose memberi
  `INBOX_ROOTS` default `/data/inbox`; file terlalu besar kini `too_large` 413; progres upload per file (XHR), drop
  file ke tabel, hapus banyak file (`…/files/bulk-delete`, BulkResult).
- Spec `docs/superpowers/specs/2026-11-25-inbox-files-design.md`, plan `docs/superpowers/plans/2026-11-25-inbox-files.md`.

## DEC-058 — Pembaca file: satu parser untuk preview dan ingest, cara baca dideteksi dari contoh

**Keputusan (owner 25 Nov):** source file membaca teks berpembatas (delimiter, quote, encoding, baris judul `skip_top`,
footer `skip_bottom`, header), teks lebar-tetap (`fixed_width`, kolom per posisi), Excel (`.xlsx`/`.xls` lewat SheetJS,
sheet pertama / nama / pola) dan file header–detail (`records`: penanda awalan atau kolom; tiap detail membawa kolom
header di atasnya; trailer dilewati, total tidak divalidasi). Satu pembaca (`modules/ingest/read.ts`) dipakai preview
dan ingest. `POST …/sources/detect` (source admin) membaca contoh (file terbaru folder Inbox files, atau file dipilih
≤ 20 MB disimpan 24 jam di `<root space>/.samples/`) dan mengusulkan format + kolom + preview peran baris; preview
step 2 membaca contoh yang sama lewat `sampleId`. Tidak yakin → setting terbuka; tidak terbaca → form manual; PDF,
ZIP, gambar, XML, JSON → "not supported yet". Upload Inbox files hanya `.csv .txt .dat .tsv .xlsx .xls` (+ `.done`
kosong), dicek nama dan isi.

- Kunci baru opsional tanpa default tertulis: spec `delimited` lama hash-nya tetap.
- Excel dibaca utuh (`EXCEL_MAX_MB`, default 50, maks 128); teks tetap di-stream per baris.
- Spec `docs/superpowers/specs/2026-11-25-file-reader-design.md`, plan `docs/superpowers/plans/2026-11-25-file-reader.md`.


## DEC-059 — Mapper source: kanvas field map yang sama dengan mapper posting

**Keputusan (owner 25 Nov):** step 2 wizard source punya mapper layar penuh (`features/sources/steps/mapper.tsx`):
kolom file (dan nilai computed) di kiri, record inti (business date, amount, currency, direction, event time, reference,
account) di kanan, extra attributes dilipat jadi satu baris dengan jumlahnya. Satu garis = satu kolom mengisi satu field
inti; JSON path (`data.code.rc`) digambar putus-putus dengan labelnya. Inspector mengatur preset tanggal, kolom, mata
uang tetap; rail menandai kolom sebagai extra attribute dan mencari kolom di atas 30. Business date tidak bisa dilepas.
Perubahan tinggal di mapper sampai Done; Cancel membuangnya. Dock menampilkan preview spec yang sedang digambar
(`useSpecPreview`, body sama dengan step 2 lewat `previewBody`). Step 2 menampilkan ringkasan ("N core fields mapped ·
M extra attributes · K computed") + Open mapper (tersembunyi di bawah 768 px); tabelnya di "View as list", tertutup di
desktop, terbuka di ponsel dan saat ada error di dalamnya.

**Kanvas bersama:** `components/field-map/{canvas,graph}.tsx` dipindah dari `features/recon` (fitur tak boleh impor fitur
saudara); editor posting recon memakai kanvas yang sama tanpa perubahan perilaku. Model murni di
`features/sources/mapper-model.ts` (graf + edit), diuji tanpa React Flow.

**Lanjutan (owner 25 Nov, "beresin yang tadi"):** inspector juga mengatur unit amount, formula bebas, dan JSON path
dari kolom (garis putus-putus); masalah yang step 2 tunjukkan di field itu tampil di inspector. Klik nama kolom membuka
inspector kolom (tipe, boleh kosong, simpan sebagai extra attribute dan namanya, nama dicek seperti di step 2); format
tanggal/angka tetap di View as list. Baris Extra attributes membuka daftarnya, masing-masing bisa dilepas. Pencarian
menyaring tabel kolom di kanvas juga, tapi kolom yang menjadi awal garis tetap tampil.

**Satu tempat mapping (owner 25 Nov):** mapper jadi tempat utama: computed column dibuat dan diubah di dock mapper
(editor yang sama dengan step 2), format tanggal/angka di inspector kolom (`steps/format-cell.tsx`, dipakai bersama).
Step 2 menampilkan ringkasan + "Still to map" (masalah yang menahan Next, masing-masing "Fix in mapper" yang membuka
mapper di field atau kolomnya). "View as list" tetap sebagai cadangan di desktop (owner) dan satu-satunya jalan di
ponsel. Teks mapper sama untuk file dan database: "Source columns", "isn't in the source any more".

## DEC-060 — Pass aturan (1:0): item satu sisi yang memenuhi kondisi di-match tanpa pasangan

**Keputusan (owner 25 Nov):** "ada kondisi match bisa base on misal side A amount = 0 itu match". Pass punya jenis baru
`cardinality: "1:0"` (`PASS_CARDINALITIES`, `isRulePass`): `side` (a atau b) dan `when` (1–20 kondisi dengan operator
filter sisi: eq, ne, in, not_in, is_null, not_null), tanpa matching key dan predicate, selalu `accept: auto`. Engine
(`sql/pass.ts` `ruleSql`) mengambil item pool sisinya yang record-nya memenuhi semua kondisi, lalu membuat satu grup
`auto` dengan satu member per item (A1: hanya item yang dikunci statement itu). Pass berjalan sesuai urutannya, jadi
pass aturan di akhir hanya me-match sisa yang tidak dapat pasangan; Add pass → "Match by rule" menaruhnya di akhir.

- Pilihan owner: dihitung **Matched** (match rate, Operation result `matched` dengan sisi lain `none`), bukan
  `not_required` dan bukan filter sisi (filter membuang item dari recon, tidak tercatat).
- Kondisi memakai `filterSql` yang sama dengan filter sisi (dipindah ke `sql/pass.ts`), dicek `checkReconSpec` seperti
  filter sisi ("Pass 4, rule condition 1: …"), dan field-nya ikut `usedFields` sisinya.
- Evidence grup: `chosen: "rule met, no counterpart"`, `side`, `rule` (kondisi), `predicates: []`; Explain menampilkan
  kondisinya dan "No counterpart needed" di sisi lain.

## DEC-060 — Report generator: template per recon, file di latar belakang, PDF lewat Chromium

**Keputusan (owner 25 Nov):** module `reports` (API + web) memegang template report per recon (Transactions /
Grouped / Daily summary → CSV / Excel / PDF), versinya (draft → active; resmi: disetujui `config_checker`, DEC-051),
dan file yang dibuat worker di antrean `reports.make` (setelah run yang berhasil, atau atas permintaan), disimpan di
`<inbox root>/.reports/`, di-download dengan entri activity. Final = hari sudah sign-off; data nasabah utuh hanya di
versi resmi dan hanya di-download `space_admin`/`reviewer`/`config_checker`; file disimpan `REPORT_RETENTION_DAYS`
(400). Baris report = baris Operation result (`reportResultRows` di engine), jadi isinya sama dengan halaman Results.

**PDF:** HTML dengan token terang DS (tokens.css dibaca sebagai teks, Inter ditanam) dicetak Chromium headless
(`playwright-core` 1.63.0 + paket Debian `chromium` di image API, hanya dipakai worker; semua request selain halaman
ditolak). Excel lewat SheetJS (kini juga di `modules/reports`); edisi komunitasnya tidak menulis gaya sel, jadi baris
grup ditandai posisi dan namanya. Spec: `docs/superpowers/specs/2026-11-25-report-generator-design.md`.

## DEC-061 — Report designer menggantikan wizard report (spec v2)

**Keputusan (owner 26 Nov):** "harusnya reportnya sebebas user … drag and drop columnya, headernya, mau apa aja isinya
… hingga in detail micro", "semua section optional", "dari data recon baru di join ke source", "solusi enterprise",
"pakai DS kita". Template report kini dirancang di designer tiga panel (Data · report di atas baris asli · pengaturan),
tanpa kartu Start from dan tanpa wizard. Spec v2 (`v: 2`, `packages/shared/src/contracts/reports.ts`): dataset recon
(`results`, `items`, `recap`) dengan field record source tiap sisi (inti dan atribut), kolom bebas (field + fallback,
formula CEL dengan allowlist ingest, teks tetap, nomor baris), format per kolom, highlight, total, grup, bagian file
opsional (judul, header block, header kolom, total, footer; "Data only"), dan output CSV/Excel/Text fixed-width/PDF dari
satu desain. Preview dirender API dengan kode file yang sama (`…/preview`, `…/preview-draft`), selalu termasking.
Formula yang membaca field data nasabah ikut dimasking; atribut source bisa ditandai data nasabah di mapping source
(`mapping.customer`, lewat versi source dan approval-nya). Versi v1 yang tersimpan dikonversi saat dibaca
(`parseStoredSpec`/`fromV1`), tanpa migrasi data. Antrean, file, approval, unduhan, retensi tetap DEC-060.
Spec: `docs/superpowers/specs/2026-11-26-report-designer-design.md`.

## DEC-062 — Recon satu arah: sisi B tidak pernah unmatch

26 November 2026 — pemilik: "klo di config recon gue set one way, yg terjadi di side B akan pasti not required, ga akan
jadi unmatch side B, kecuali two way. makanya ada 2 tipe." Mengganti aturan "hanya No counterpart polos" di DEC-055.
Kasus pemicunya Kofis New: ref = SRE (rekening efek), satu SRE banyak efek, jadi item sisi B dengan efek yang tidak ada
di KSEI selalu menemukan item A ber-ref sama dan tetap "No counterpart" (835 item di 25 Nov).

- Di recon `a_to_b`, item sisi B tanpa pasangan selalu `not_required`: near miss (currency, amount, date differs),
  double settlement, Duplicate/Ambiguous dari pass, dan item sisi B dari suggestion yang belum dikonfirmasi saat tutup
  hari. Unmatch-nya dipikul item sisi A dengan alasannya sendiri (sql/breaks.ts `nearMissSql`, `breakItems`;
  sql/days.ts `closeDaySql`).
- Suggestion yang belum dikonfirmasi tetap jadi pasangan item A (group-nya tidak dibalik); item B-nya `not_required`
  tapi keluar dari pool selama masih di suggested group yang hidup, supaya tidak dipasangkan dua kali (sql/pass.ts
  `poolStatus`).
- Data lama: migration 0076 mengubah break sisi B recon one-way yang belum disentuh (tanpa break_state, assignee,
  resolution, posting group, hari belum signed) jadi `not_required` dan mengurangi counter open hari yang closed.
- Kembali ke two-way tetap lewat `reopenNotRequired` (DEC-055): di hari closed semua jadi "No counterpart", termasuk
  bekas near miss (sweep tidak kembali ke hari closed).
- Tes: `engine/tests/integration/one-way.test.ts`, `engine/tests/unit/pass.test.ts`.

## DEC-063 — Rollback run recon dari Run history

26 November 2026 — pemilik: "tambahkan rollback untuk history run rekon". Space admin (Superadmin juga) memilih
"Roll back from here" pada sebuah run live: run itu dan setiap run live sesudahnya dibatalkan, lalu satu run `rerun`
versi published atas tanggal-tanggal mereka diantrekan (`rollback_of`). Job rerun membatalkan dulu dalam satu
transaksi di bawah configLock: group mereka yang belum dibalik dibalik (`reverse_reason` `rolled_back`, tidak pernah
dihapus), anggota kembali ke tempatnya (open, atau break late data), item yang mereka break (`recon_items.break_run_id`)
kembali open; item intake tetap. Ditolak tanpa perubahan: tanggal yang terkunci (DEC-064: signed off), perubahan yang
menunggu keputusan, run belum selesai. Kode: `apps/api/src/modules/engine/rollback.ts`, `sql/rollback.ts`; tes
`engine/tests/integration/rollback.test.ts`.

## DEC-064 — Recon tanpa tutup hari: unmatch tiap run, jadwal per jendela, sign-off manual

26 November 2026 — pemilik (kasus REKON GARUDA: data H+1, BILLER bisa telat sampai H+2, run berkali-kali sambil
menunggu data): "tanpa close, tapi setelah recon dan data tidak ada tidak waiting langsung saja unmatch. yang unmatch
ini bisa di recon lagi selama carry over". Berlaku untuk semua recon. Mengganti tutup hari DEC-043/DEC-046 dan batas
pool DEC-047.

- **Jadwal** satu bentuk: tanggal D di-run pada D + `business_date_offset`, dari jam `from` sampai `to`, tiap
  `every_minutes` (Asia/Jakarta). Pilihan daily/interval, `close_at` dan `grace_minutes` dihapus dari spec; versi
  tersimpan dikonversi oleh migration (daily jam X → jendela X–X; interval N menit → offset 0, 00:00–23:59, tiap N).
  Tanggal yang terlewat ikut terbaca lewat jendela carry over run berikutnya.
- **Tiap run**: setelah pass, item live yang masih open di jendela run langsung jadi unmatch dengan alasan
  classifier near miss (sisi B recon one-way: not required). Suggestion tidak berubah (menunggu orang). Simulasi tidak
  menulis unmatch; proyeksinya tetap "yang akan jadi unmatch".
- **Pool pass**: open, not required, dan unmatch dengan alasan apa pun, kecuali yang menunggu approval atau
  tanggalnya signed off. Unmatch yang dipasangkan pass otomatis selesai `AUTO_MATCHED_LATE_DATA`.
- **Sign-off manual**: tanggal yang punya item live bisa di-prepare lalu di-sign off (maker-checker tetap), kapan
  saja. `recon_days` kini hanya catatan sign-off. Saat sign off, posting group day-close sampai tanggal itu dikirim
  (group cutoff tetap pada jam cutoff-nya).
- **Kunci** pindah dari "closed" ke "signed off": run manual, rollback run, pull ulang snapshot dan rollback pull
  ditolak hanya untuk tanggal yang signed off; item tanggal signed off keluar dari pool.
- Health source tidak lagi memakai grace recon; deadline per tanggal dari recon = jam `from` jendela (offset ≥ 1).

## DEC-065 — Sign-in with a trusted device: login → one-time code

26 November 2026 — owner standard `docs/standards/sign-in-trusted-device.md` (relayed by the mega-sdd session; reference
implementation MEGA-SDD Console `feat/trusted-device`). Design: `docs/superpowers/2026-11-26-trusted-device-design.md`.

- After a full sign-in (password, then the one-time code with "Trust this device", on by default) the same browser signs
  in with the account (picked from up to 5 remembered ones, or its NIP typed) and the one-time code only. The device
  replaces the password; two factors remain. Only an account with two-factor authentication can trust a browser.
- `trusted_devices` (auth): token SHA-256, user, label, IP, created, last used, `expires_at` (30 days after the last
  use) and `cap_at` (90 days); `bound_hash` ties it to the password hash and TOTP secret it was made under. ≤ 5 per
  user, the oldest evicted. The web keeps the tokens in the sealed `sk_device` cookie, which sign-out leaves.
- No enumeration: `POST /v1/auth/device` answers `{ password: true }` for every case without a live trust; it passes the
  sign-in gate like a password. The code step's limits and backoff are the same on both paths.
- Revoked on a password change or reset, an admin reset, 2FA turned on or off and deactivation; by the user (Sessions
  page) and an admin (user page); "Forget on this device" at sign-in. Every create and revoke is in the sign-in log
  (`device_trusted`, `device_revoked`), every use a sign-in with method `device`; the page revocations also write
  `me.device_revoke` / `user.device_revoke` activity.
- Open: the directory gateway checks passwords only, so an account disabled in the directory but still active here can
  use a live trust until it ends (≤ 30 days idle) or the account is deactivated here.
- Tests: `apps/api/src/modules/auth/tests/integration/devices.test.ts`, `apps/web/src/app/api/auth/auth-routes.test.ts`.

## DEC-066 — Import section: host feeds (DWH → stg) move from import-host into recon-system, monitoring first

27 November 2026 — owner, in discussion. Design: `docs/superpowers/specs/2026-11-27-import-host-design.md`.
Reference implementation: `/root/apps/import-engine/import-host` (Python, cron), ported, not called.

- A global sidebar group **Import**, under Setup, with **Monitoring** (its own page, the group's entry, a badge of open
  issues) and **Feeds** (`import.view`, `import.manage`), loads the staging tables in `recon_engine_import`. No
  Connections menu: host feeds share one DWH connection (edited from Feeds); a biller or file feed keeps its own
  connection inside the feed, never shared. First kind: host feeds, DWH `HISTORY_TLHIST` → `stg_<biller>_host`
  (KAI, INDOVISION, GARUDA). Biller (FTP) and other files follow on the same engine; when is to be discussed.
- The flow stays **DWH/FTP → stg → recon-system source**. stg and `import_file_history` are where arrival is monitored
  and where late data leaves its history; recon-engine (Laravel) is retired, so recon-system is stg's only reader.
- On screen: the DWH connection, the query (`:julian_mis_date`), the target table (created from the screen or an
  existing one adopted), the column mapping (CEL), the code rules (verified gate), the schedule and the late-data rules
  (readiness, date range, revision policy, due time), a feed × date monitor, a run log and a check log (`import_checks`).
- The DWH stays SELECT-only, enforced in code: the connector's SELECT check gains import-host's forbidden-keyword scan.
- The engine writes the same `import_file_history` rows as import-host (same `source` and `file_name`), so history
  continues and both engines share one PROCESSING lock. Staging is reached through `STAGING_DATABASE_URL`, the login
  import-host uses.
- Monitoring comes first and watches import-host's feeds from `import_file_history` while the cron still runs. It
  shows late, missing and failed dates and each scheduler's health from a run log (`import_runs`: missed, stuck, lock
  left, connection failing, off; worker down as a banner). Alerts: the badge and on-screen notices; no email.
- One staging database for every feed: host, biller and other file feeds, new billers included, write their stg_*
  tables and `import_file_history` only in `recon_engine_import` (`STAGING_DATABASE_URL`); a feed picks no target
  database, only its source connection differs per biller.
- No maker-checker on feeds. Rollback of data is wanted later, not now.
- Switch: every feed's scheduler starts off; import-host's cron keeps running. The owner turns the schedulers on and
  disables the cron line when they choose. No formal parallel run.

## DEC-067 — Recon categories; Import Monitoring by exception, grouped by category and recon

30 November 2026 — pemilik: "kedepan bakal ada 30 an rekon tampilan card dates ga efektif", "di kelompokan per rekon",
"halaman sendiri", "atasnya rekon nanti bakal ada pengelompokan lagi … masuk kelompok rekon biller", "recon category
saja", "akan digunakan juga di menu source, rekon dan operation result". Keputusan: tingkat di atas rekon bernama
**Recon category** (katalog global, permission `recon_category.manage`); kategori adalah field config rekon, diisi sekali
di menu Recon (wajib untuk rekon baru, tanpa approval, tercatat di activity log), dipakai sebagai filter/kelompok di
Recon, Sources, Operation result dan Import. Import tidak menyimpan nama rekon: rekon sebuah feed diturunkan dari tabel
feed → source yang membacanya → rekon yang memakai source itu, dibaca hanya dalam space milik viewer (akses space tidak
melebar). Monitoring Import didesain ulang: ringkasan MIS date D-1, Needs attention, tabel rekon per kategori dengan
strip 14 hari, halaman feed sendiri (kalender, runs, checks, history), ketepatan waktu dan timeline hari ini.
Timeline hari ini dihapus (pemilik, 2 Des): jam arrival ada di kolom Last arrival tabel feed.
Spec: `docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md`.

## DEC-068 — A signed-off business date is locked at the source, not at the Import feed

2 December 2026 — owner: one feed (its stg table) can serve several recons through different sources (one source = one
recon), so a sign-off in one recon must not stop the feed reading that date again for the others. Decision: the
feed-level refusal is removed. An Import feed loads, retries, revises or holds a date a recon signed off like any other
date (Run plans `load`, `retry`, `revise`, `held`; no `signed_off`; the calendar lets the day be chosen; scheduled runs
don't skip it). The lock lives at the source: a source quarantines every row of a business date a recon reading it
signed off ("Business date … is signed off in a recon, so it is final: this row was not stored", REC-FUT-16, DEC-064),
so that recon's records and items stay as they were, while another recon's source stores the change; recon intake
leaves signed-off days alone. `recon_table_days_signed` (drizzle/0094) is dropped (drizzle/0103). Spec:
`docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md` §8 (Decision, 2 Dec).


## DEC-069 — An unmatch paired by a run of the same business day is a plain match, not matched late

9 December 2026 — owner: with unmatch written at every run's end (DEC-064), a side that arrives first is unmatch after
the morning's run and "matched late" once the other side arrives two hours later, so nearly every match of such a recon
was labelled late (rekon-acq-merch-pay-npg, 9 Dec: 392 of 392) and the label said nothing. Decision: an automatic pass
that pairs an unmatch written by a run for the same last business date as its own run (`break_run_id`'s `date_to`), one
nobody took or holds, claims it as if it were still open: no resolution, break reason, pass, late flag and run cleared,
so the row is `matched` and the item never counts as one that broke. A counterpart found by a later business day's run
still closes it as `AUTO_MATCHED_LATE_DATA` (DEC-047), as does any unmatch a person took, was assigned or that has no
breaking run on record. `claim` in `apps/api/src/modules/engine/sql/pass.ts`; `schedule.test.ts` "a window's ticks …".

## DEC-070 — A short list's search and filters sit at the top of its card; Unmatch opens on one recon

**Date:** 10 Dec 2026 · **Owner:** the owner (request of 10 Dec)

**Decision.** Feeds, Sources and Recons put their search and filters in the card's toolbar instead of the Filters
panel: `QueryInput` first, then single-choice dropdowns (the `Select` of Operation result's recon picker, owner's second pass the same day), then
saved views and columns. Sources filters by Recon category and, new, by one recon (`recon` on
`GET /api/spaces/{spaceId}/sources`: the sources that recon's published version reads); Recons filters by category. A
category stays a multi-value filter in the URL and the API; the dropdown writes one value, and a link that names
several shows as "N categories" until one is picked (`menuChoice`).

Unmatch picks its recon in the card's toolbar, grouped by Recon category, as Operation result does. A link without any
filter opens on the first recon by name that has a published version, written into the URL; "All recons" shows every
recon's items, and a link that names filters (the dashboard's, a saved view) opens as it is.

**Why.** The owner found the search and filters away from the list they act on; the lists with one or two filters
don't need the panel. Lists with many filters (Unmatch's other filters, Operation result, Users, the logs) keep
`FilterLayout`.

**Consequences.** Filter counts are no longer shown for the category on Sources and Recons (a dropdown has none). The
standard (`AGENTS.md` §7, §13) names both patterns.


## DEC-071 — Roles are global: one Roles page decides what a role may do, in the app and in every space

**Date:** 10 Dec 2026 · **Owner:** the owner (request of 10 Dec, choice B)

**Context.** Access was set in two places. The Roles page held the app's permissions (users, roles, audit, Open API,
…); a space's Members page held seven fixed space roles whose rights were written in code (`SPACE_ACTION` role lists)
and shown as a read-only matrix. The owner could not change what an Operator may do, the Roles page did not show the
space modules, and the same word "role" meant two things.

**Decision.** One set of roles, managed on the Roles page, the same in every space.

- The catalog gains the space permissions (`MODULES` entries with `scope: "space"`): `unmatch.{work,assign,posting_payload}`,
  `recon.{edit,simulate,delete,run,rollback,columns,sign_off,preview_posting}`, `version.approve`,
  `source.{edit,preview,connect,share,lookup_servers}`, `inbox.{view,upload,manage}`,
  `report.{view,edit,generate,download_full}`, `member.manage`, `approval_rule.manage`. A role's page shows them under
  "In a space", each in words, beside the app matrix ("In the app").
- A space's Members page only says who is in the space and which roles each holds there (the owner's choice B: the
  role is picked per space, so one person can be Operator in one space and Reviewer in another). It sets no rights and
  shows no matrix. A user sees exactly the spaces they are a member of; one user can be in several.
- A space permission applies only through a role held as a member of that space; an app permission only through a role
  held on the Users page. So a role given on the Users page never opens a space's data, and a membership never grants
  an app permission. A Superadmin has everything everywhere, as before (DEC-051).
- The seven former space roles are ordinary roles now (Space admin, Source admin, Config maker, Config checker,
  Operator, Reviewer, Viewer), seeded with exactly what they could do before (`BUILT_IN_ROLE_ACTIONS`); the owner can
  change them, rename them, or make new ones. Every member of a space reads it; the permissions are the changes.
- `roles.key` names a role for memberships and approval groups and never changes: the former slug for those seven,
  else the role's id. `space_members.role` references it (`drizzle/0108_space_member_roles.sql`), so existing
  memberships and workflow levels keep working without a data rewrite.

**Rules kept.** Maker-checker (no one approves their own request). Granting or removing a role that holds
`source.connect` needs the app's `space.manage`. A space keeps at least one active member whose role holds
`member.manage` (409 `last_space_admin`). No one grants a permission they lack. A role held by a user or by a member
can't be deleted.

**How it is enforced.** A guard names `ANY_MEMBER` or `SPACE_ACTION.<action>`, which is a permission name now; the
guard reads the caller's roles in the space and what those roles hold on every request (`spaceAccessOf`), so a change
on the Roles page applies on the next request. The web asks `mayDo(space.can, <action>)` with the permissions the API
answers (`SpaceRowDto.can`); `SpaceCan` is its own type, so a list of role names can't be passed by mistake.

**Not done yet.** A workflow level's approver group still names roles by key and its editor offers the seven built-in
ones; picking a role made on the Roles page there is the next step.

**Addendum, 10 Dec (owner, same day).** The role page lists permissions the way the sidebar lists the pages (Work,
Setup, Import, Space, Access, Audit), a card per module with each permission in words; a module says whether it
applies per space or in all spaces, replacing the two sections "In the app" / "In a space". Import monitoring gets its
own permission, `monitoring.view`, in the Import group: a member whose role holds it sees Monitoring for the feeds that
recons of their own spaces read (no feed settings, no connections; another feed is 404); `import.view` and a
Superadmin see every feed. The seven built-in roles hold it (`drizzle/0109_monitoring_view.sql`).

**Addendum, 10 Dec (owner).** Pull now is its own space permission, `source.pull` (before: part of `source.connect`),
so an operations role can pull without creating sources or touching connections. Every role that held
`source.connect` gets it (`drizzle/0110_source_pull.sql`). Rolling a pull back is `source.rollback_pull`, split the
same way the same day (`drizzle/0111_source_rollback_pull.sql`).

## DEC-072 — Reports: report designs without approval; renamed at any time, deleted while no report was made

**Decision (owner, 11 Dec).** The Reports menu is being reshaped in four stages; this entry is stage 1.

- **Names.** A report template is a **report design** on screen (tab "Report designs"); the Files tab is **Reports**.
  Routes, tables and code keep `templates` / `files` (no route or table was renamed).
- **No approval.** A design's version is active as soon as it is sent ("Activate version"). The `official` flag, the
  status `waiting`, the approve / send back routes and the `report_version` kind of the approvals inbox are gone.
  `drizzle/0112_report_no_approval.sql` turns a waiting version into a draft again and drops `official` from every
  stored v2 design, in every space. `report.version.approve` / `.reject` stay in `ACTION_LABEL` only to name entries
  written before.
- **Full customer data** is a free choice of the design (Customer data: Masked / Full). Downloading a Full file still
  takes `report.download_full`.
- **Rename** at any time and in any state: `PATCH …/reports/templates/{id}` (`report.template.rename`); the name is no
  part of a version, so no draft is needed.
- **Delete** while no file was ever made from the design (a removed file counts; a Test's sample doesn't):
  `DELETE …/reports/templates/{id}` (`report.template.delete`), its versions and samples with it. A design with files
  is retired instead and stays as their record.

**Agreed for the next stages (not built yet).** Reports become rows a person adds (a design, a name, Manual or
Automatic), with a history of what was made and sent; Manual asks the date at download and warns when the recon hasn't
run for it; Automatic makes and sends the file when its date is signed off (never after a run, no clock), to an SFTP /
FTP connection of the space, retried on a passing failure (a limit), with Send again for Final files and an alert in
the app when it fails, under a permission of its own; a design can look values up in another database (no match = the
row stays, its looked-up columns empty); today's templates and files are deleted when stage 2 lands (owner).

**Addendum, 11 Dec: stage 2 as built.**

- **Reports are rows** (table `reports`, routes `…/reports/items`): a report design put to use under a name; one
  design may have many. Add, rename and delete take `report.generate` (the same people who make a file). A report
  whose files were made stays as their record (a removed file counts); one without files can be deleted. A design a
  report uses can't be deleted, only retired.
- **Download asks the dates** (≤ 92 days). `GET …/items/{id}/dates` says, per date, whether a real run that succeeded
  covers it and whether it is signed off; the dialog warns ("The recon hasn't run for …", Not final) and refuses
  nothing. The file is made by the worker; the dialog follows it and offers it when ready.
- **History** = a report's own page: every file made for it (`report_files.report_id`), Final and Status filters.
  The file version counts per report and dates.
- **A run makes no file any more**: the after-run hook, the design's "Make it after every run / on request" switches
  (`when`) and `report_files.run_id` are gone. Automatic files come with stage 3, at sign-off.
- **Existing data deleted** (owner: "hapus aja yg existing"): `drizzle/0113_reports_rows.sql` deletes every report
  design, version and file row in every space; the janitor then sweeps the files left on disk without a row.
  `0114_report_files_no_run.sql` drops `run_id`. 0113 also lets a text (`txt`) file be stored: the format check
  refused it before.

**Addendum, 11 Dec: stage 3 as built (delivery).**

- **Connections** (table `report_destinations`, tab Reports · Connections): the space's FTP / SFTP servers, registered
  by who holds the new space permission **`report.deliver`** (Reports group; Space admin and Superadmin by
  `drizzle/0115_report_delivery.sql`, other roles on the Roles page). No maker-checker (owner). The secret is encrypted
  and never answered; an SFTP host key is confirmed at Test connection and pinned, as on an Import file feed. The form
  is the one of an Import file feed's server (`apps/web/src/components/file-server/`); the client is still only
  `modules/imports/file-server.ts`, which now uploads too.
- **A report's delivery**: Manual (default), or **Automatic**: when a date is signed off (`queueAtSignOff`, called by
  the engine's sign-off in its transaction), a file of that date is made for every Automatic report of the recon whose
  design is active, and sent once ready to the report's connection and folder. Never after a run, never by the clock.
  A date signed off before a report was set to Automatic is not sent by itself.
- **Sends** (table `report_sends`, queue `reports.send`): the file is uploaded as `<name>.part` and renamed, replacing
  a file of that name. A passing failure (no answer, refused, dropped) is tried again after 1, 5 and 15 minutes, then
  given up; a lasting one (sign-in refused, another host key, TLS, the folder missing) fails at once. A failure keeps
  one fixed sentence, never the server's words.
- **Alert, in the app only** (owner): a file that couldn't be made at sign-off, or whose newest send failed, counts on
  its report (`sendsFailed`), on the Reports page ("Show those reports") and on the report's page; it clears when the
  file is made or sent again.
- **Send again**: for a file that is ready and **Final**, by who holds `report.deliver`: the same stored file, to the
  report's connection or another of the space; a new row in the report's sends; entry `report.send`.
- Stage 4 follows below.

**Addendum, 11 Dec: stage 4 as built (lookups in a design).**

- **Report databases** (table `report_databases`, Reports · Connections, second panel): PostgreSQL or SQL Server
  databases of the space, under a name, reusable by every design. Added, changed, tested and deleted by who holds
  `source.connect` (who already connects the space to databases); the password is encrypted and never answered; the
  server is shown only with `source.connect` or `source.lookup_servers`. A source's own lookup connections stay the
  source's (one per lookup, spec 2026-12-01) and are not offered here: their password was given for that source.
- **A design's lookups** (`spec.lookups`, at most 3; not on the daily recap): name, database, keys (fields of the row,
  sent as `:keys`), one SELECT answering `k._k` and the columns named. Those columns are fields
  `lookup:<name>.<column>`: columns, filters, groups, header lines and formulas (`lookup.<name>.<column>`) read them.
  A column may be marked **customer data** and is then masked in a masked file.
- **Who writes one** (owner, 11 Dec): changing a design's lookups takes `report.edit` **and** `source.lookup_servers`;
  the rest of a design that holds lookups stays open to `report.edit` alone. Checked in `saveDraft` on the stored
  version against the one sent.
- **SELECT only**: the query passes the same check as a source's lookup (`checkLookupSelect`) at every save and at
  activation, and the connector checks it again before every batch; PostgreSQL in a READ ONLY transaction, SQL Server
  sent nothing but the SELECT. The DWH rule holds.
- **Rows** (owner): no match, an empty key or a key value not of its type keeps the row with the lookup's fields
  empty; of several answer rows for one key the first is used. The designer's preview says both as **notes**, which
  never block Activate (a column's problem still does).
- **Failure**: a query its database refuses fails the file at once, with the lookup named in one fixed sentence; a
  database that doesn't answer fails the try and the queue makes the file again (`reports.make`, 2 more tries). In the
  preview a lookup waits 5 s (the request holds a transaction); a file waits the lookup's own timeout (60 s unless set).
