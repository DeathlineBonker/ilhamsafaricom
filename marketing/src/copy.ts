export const copy = {
  meta: {
    title: 'nulis.in — Sistem Komunitas di Akunmu Sendiri',
    description:
      'nulis.in memasang feed, classroom, calendar, leaderboard, dan pembayaran transfer bank ke Cloudflare kamu. Lihat Self Dev Quest yang sudah berjalan dengan sistem ini.',
    ogTitle: 'Komunitasmu adalah aset. Simpan di akunmu sendiri.',
    ogDescription:
      'Sistem komunitas dengan feed, classroom, calendar, leaderboard, dan pembayaran member, berjalan di Cloudflare dan alamatmu sendiri.',
    canonical: 'https://nulis.in/',
  },
  nav: [
    { label: 'Kenapa', href: '#kenapa' },
    { label: 'Cara kerja', href: '#cara-kerja' },
    { label: 'Harga', href: '#harga' },
    { label: 'FAQ', href: '#faq' },
  ],
  hero: {
    eyebrow: 'Sistem komunitas di akunmu sendiri',
    heading: 'Komunitasmu adalah aset. Simpan di akunmu sendiri.',
    sub: 'nulis.in memasang feed, classroom, calendar, leaderboard, dan pembayaran transfer bank ke Cloudflare kamu. Member masuk ke alamatmu. Kamu mengelola dari dashboard atau AI agent.',
    cta: 'Lihat Self Dev Quest langsung',
    ctaHref: 'https://sdq.nulis.in',
    proof: 'Self Dev Quest sudah berjalan dengan sistem ini.',
    imageAlt: 'Classroom Self Dev Quest yang berjalan dengan nulis.in',
  },
  opini: {
    paragraphs: [
      'Pendapat kami sederhana: komunitas yang menghasilkan uang tidak pantas tinggal di tempat yang tidak kamu pegang.',
      'Grup chat enak untuk mengobrol. Masalahnya mulai terasa ketika materi penting tenggelam, pengumuman hilang, dan pembayaran member masuk lewat percakapan pribadi. Kamu lalu memeriksa tangkapan layar, mencocokkan nama, dan mengingat siapa yang masa aktifnya habis.',
      'Pada titik itu komunitasmu sudah menjadi aset bisnis. Ia membutuhkan alamat, struktur, dan sistem pembayaran sendiri.',
    ],
  },
  member: {
    heading: 'Member membuka satu alamat, lalu tahu langkah berikutnya.',
    paragraphs: [
      'Di Self Dev Quest, member membaca diskusi dalam kategori, melanjutkan lesson di classroom, melihat event di calendar, dan naik level ketika ikut berkontribusi. Frame avatar mereka berubah mengikuti level. Email recap membawa member yang sibuk kembali ke hal penting sesuai paketnya.',
      'Perjalanan itu terjadi di satu rumah. Member tidak perlu mengingat aplikasi mana yang menyimpan materi dan aplikasi mana yang menyimpan pembayaran.',
      'Pagi ini, seorang member membuka komunitasmu dari ponsel.',
      'Ia membalas diskusi, melanjutkan video lesson dari posisi terakhir, lalu melihat event minggu ini. Namanya naik di leaderboard. Teman yang ia ajak menjadi member berbayar, poin referral masuk.',
      'Semua itu terasa seperti satu komunitas, karena memang tinggal di satu alamat.',
    ],
  },
  owner: {
    heading: 'Kamu berhenti menjadi lem di antara lima aplikasi.',
    paragraphs: [
      'Paket berbayar kamu atur sendiri. Member membayar melalui transfer bank, pembayaran diverifikasi dengan Moota, dan akses mereka mengikuti masa aktif paket. Owner, Editor, Moderator, dan Member punya peran yang jelas.',
      'Manage adalah dashboard untuk mengatur member, kategori, course, event, paket, dan branding. Kalau kamu lebih suka berbicara daripada mengklik menu, hubungkan AI agent melalui MCP. Ada 126 owner tools yang memakai pintu yang sama dengan Manage.',
      'Kami membangun agent parity karena owner komunitas seharusnya memimpin komunitasnya. Mengklik dashboard sepanjang hari adalah pekerjaan operator.',
    ],
  },
  kenapa: {
    id: 'kenapa',
    heading: 'Kenapa sistemnya tinggal di akunmu',
    paragraphs: [
      'nulis.in dipasang di akun Cloudflare kamu dan hidup di <nama>.nulis.in atau domainmu sendiri. Kamu juga mendapat alamat staging terpisah untuk mencoba perubahan sebelum member melihatnya. Setiap komunitas memakai proyek Google dan halaman legalnya sendiri.',
      'Kalau alasan utamamu memilih platform adalah discovery dari marketplace komunitas, nulis.in tidak menjual itu. Kalau komunitasmu hidup dari chat realtime sepanjang hari, grup chat atau Discord lebih masuk akal. nulis.in untuk pemilik yang ingin memegang sistem, alamat, dan data komunitasnya.',
    ],
    table: {
      head: ['', 'Platform hosted', 'nulis.in'],
      rows: [
        ['Tempat tinggal', 'Sistem berjalan di akun penyedia platform.', 'Sistem berjalan di Cloudflare kamu.'],
        ['Pembayaran member', 'Mengikuti metode yang disediakan platform.', 'Transfer bank dengan verifikasi Moota.'],
        ['Cara mengelola', 'Dashboard penyedia platform.', 'Manage atau AI agent melalui MCP.'],
      ],
    },
  },
  caraKerja: {
    id: 'cara-kerja',
    heading: 'Cara kerjanya',
    steps: [
      {
        title: 'Siapkan akun dan alamatmu',
        text: 'Komunitasmu memakai Cloudflare kamu, dengan subdomain nulis.in atau domainmu sendiri. Alamat staging disiapkan terpisah.',
      },
      {
        title: 'Sistemnya dipasang',
        text: 'Feed, classroom, calendar, leaderboard, plans, pembayaran, email, Manage, dan MCP dipasang sebagai satu sistem.',
      },
      {
        title: 'Undang member masuk',
        text: 'Member masuk dengan Google atau magic link. Kamu mengatur paket, materi, event, dan budaya komunitas dari Manage atau AI agent.',
      },
    ],
  },
  harga: {
    id: 'harga',
    heading: 'Tahunan atau lifetime. Angkanya lewat penawaran.',
    paragraphs: [
      'Kamu membayar codebase dan infrastruktur komunitasmu. Kami belum mempublikasikan angka final, jadi halaman ini tidak akan mengarang harga untuk terlihat lengkap.',
      'Sebelum kamu membayar, minta penawaran yang menyebut harga, lisensi, ruang lingkup pemasangan, update, dukungan, dan biaya pihak ketiga yang mengikuti akunmu. Keputusan sebesar memindahkan komunitas pantas dibuat dengan angka dan syarat yang tertulis.',
    ],
  },
  allplay: {
    heading: 'Video berbayar juga perlu pintu.',
    paragraphs: [
      'Allplay adalah add-on player video untuk classroom dan halaman penjualan. Video hanya diputar di domain yang kamu izinkan. Link player yang dibuka langsung diarahkan ke nulis.in.',
      'Kamu bisa mengatur password, kuota putar, CTA saat video dijeda atau selesai, dan tombol lanjutan. Allplay mempersulit pembajakan oleh penonton biasa dan downloader. Orang yang merekam layar tetap bisa menyalin video, dan batas itu kami sampaikan sejak awal.',
    ],
    linkLabel: 'Lihat Allplay',
    linkHref: 'https://allplay.nulis.in',
  },
  faq: {
    id: 'faq',
    heading: 'FAQ',
    items: [
      {
        q: 'Apakah nulis.in SaaS?',
        a: 'nulis.in dipasang di akun Cloudflare kamu. Kamu membayar codebase dan infrastrukturnya secara tahunan atau lifetime, lalu komunitasmu hidup di subdomain nulis.in atau domainmu sendiri.',
      },
      {
        q: 'Di mana sistem dan data komunitas saya tinggal?',
        a: 'Di infrastruktur akun Cloudflare kamu. Syarat lisensi persisnya harus tertulis dalam penawaran sebelum kamu membayar.',
      },
      {
        q: 'Bagaimana member membayar?',
        a: 'Kamu membuat paket dengan harga dan masa aktifmu sendiri. Member membayar melalui transfer bank, pembayaran diverifikasi dengan Moota, dan akses mengikuti paket yang aktif.',
      },
      {
        q: 'Saya tidak teknis. Siapa yang mengurus sistemnya?',
        a: 'Pengelolaan harian dilakukan dari Manage atau lewat AI agent. Ruang lingkup pemasangan, update, dan dukungan harus jelas dalam penawaran, karena halaman ini tidak mau menjanjikan layanan yang belum diputuskan.',
      },
      {
        q: 'Kenapa tidak memakai Skool atau grup chat saja?',
        a: 'Pakai platform hosted bila discovery adalah kebutuhan utamamu. Pakai grup chat bila percakapan realtime adalah jantung komunitasmu. Pilih nulis.in bila kamu ingin sistem dan alamat komunitasmu tinggal di akunmu, dengan pembayaran transfer bank dan pengelolaan lewat AI agent.',
      },
      {
        q: 'Sudah ada komunitas yang memakainya?',
        a: 'Self Dev Quest berjalan di sdq.nulis.in sebagai komunitas pertama dan tempat pengembangan nulis.in. Masuk dan lihat feed, classroom, calendar, serta leaderboard-nya sebelum kamu memutuskan.',
      },
      {
        q: 'Berapa harganya?',
        a: 'Modelnya tahunan atau lifetime. Angka final belum dipublikasikan. Penawaranmu harus menyebut harga, lisensi, pemasangan, update, dukungan, dan biaya pihak ketiga sebelum kamu membayar.',
      },
    ],
  },
  finalCta: {
    heading: 'Masuk ke Self Dev Quest. Lihat rumahnya dari dalam.',
    text: 'Perhatikan bagaimana member berpindah dari diskusi ke materi, event, dan leaderboard tanpa meninggalkan alamat komunitasnya.',
  },
  footer: {
    tagline: 'nulis.in · Sistem komunitas di akunmu sendiri.',
    links: [
      { label: 'Self Dev Quest', href: 'https://sdq.nulis.in' },
      { label: 'Allplay', href: 'https://allplay.nulis.in' },
      { label: 'FAQ', href: '#faq' },
    ],
  },
} as const;
