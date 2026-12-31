import faqs from '@data/faqs.json';
import features from '@data/features.json';
import pricing from '@data/pricing.json';

/**
 * English copy table. This file defines the shape every other locale must
 * satisfy (see `Copy` in `./index.ts`), so a missing translation fails
 * `astro check` instead of leaking English onto a localised page.
 *
 * Paths are unlocalised (`/products`, not `/fr/products`); callers run them
 * through `localePath()` from `@utils/locale`.
 */
export const en = {
  site: {
    /** Default `<meta name="description">` when a page sets none. */
    description:
      'Course dibajak, materi terpencar, group kena banned? nulis.in memasang komunitas, classroom, dan pembayaran transfer bank di akunmu sendiri, bisa mulai tanpa bayar infra di free plan berbatas. Mulai Rp2.497.000/tahun.',
    /** schema.org `WebSite.description` in every page's `isPartOf`. */
    descriptionShort:
      'Sistem komunitas di akunmu sendiri.',
    ogTitle: 'Komunitasmu adalah aset. Simpan di akunmu sendiri.',
    ogDescription:
      'Satu rumah untuk diskusi, classroom, calendar, leaderboard, dan pembayaran member. Di akunmu sendiri. Mulai Rp2.497.000/tahun, lifetime Rp9.997.000.',
  },

  layout: {
    skipToContent: 'Lewati ke konten',
    changeLanguage: 'Change language',
    toggleNavigation: 'Toggle navigation',
    darkTheme: 'Dark Theme Toggle',
    lightTheme: 'Light Theme Toggle',
    toggleTheme: 'Toggle theme',
  },

  nav: {
    /** Labels for `navLinks` in `@data/navigation`, keyed by id. */
    labels: {
      home: 'Kenapa',
      products: 'Cara kerja',
      services: 'Harga',
      blog: 'FAQ',
      contact: 'Tanya lewat WhatsApp',
    },
    footer: {
      /** Section titles and link labels for `footerSections` in `@data/navigation`, keyed by id. */
      sectionTitles: {
        ecosystem: 'nulis.in',
        company: 'Allplay & kontak',
      },
      links: {
        documentation: 'Kenapa',
        tools: 'Cara kerja',
        services: 'Harga',
        blog: 'Allplay',
        customers: 'Kirim email',
        privacy: 'Privasi',
        terms: 'Ketentuan',
      },
      hiringBadge: '',
      stayUpToDate: 'Sistem komunitas di akunmu sendiri.',
      stayUpToDateContent:
        'Akunmu sendiri. Datanya kamu pegang sendiri.',
      craftedBy: 'Sistem komunitas di akunmu sendiri',
    },
  },

  notFound: {
    title: 'Halaman tidak ditemukan',
    subTitle: 'Alamat ini tidak ada di nulis.in.',
    content:
      'Kembali ke beranda untuk melihat cara kerja nulis.in dan contoh komunitasnya.',
    goHome: 'Ke beranda',
    goBack: 'Kembali',
  },

  home: {
    banner: 'Lihat contoh komunitas langsung',
    hero: {
      title:
        'Komunitasmu adalah aset. Simpan di <span class="text-yellow-500 dark:text-yellow-400">akunmu sendiri.</span>',
      subTitle:
        'Course dibajak. Materi terpencar di WhatsApp, Drive, dan Zoom. Group yang kamu bangun bertahun-tahun bisa kena banned. nulis.in memasang feed, classroom, calendar, leaderboard, dan pembayaran transfer bank di alamatmu sendiri. Mulai tanpa bayar infra: jalan di akun Cloudflare milikmu dan bisa mulai di free plan berbatas (saat ini 100.000 request/hari, database 5 GB, penyimpanan file 10 GB/bulan; dicek 31 Desember 2026). Datanya kamu pegang sendiri. Mulai Rp2.497.000/tahun. Lifetime Rp9.997.000.',
      primaryBtn: 'Tanya lewat WhatsApp',
      secondaryBtn: 'Lihat contoh komunitas',
      rating: '',
      reviews: '',
      imageAlt:
        'Ilustrasi contoh feed diskusi komunitasmu di nulis.in',
    },
    featuresGeneral: {
      title: 'Kamu tidak kekurangan aplikasi. Kamu kekurangan satu tempat yang fokus.',
      subTitle:
        'Materi di Drive. Diskusi di WhatsApp atau Telegram. Live di Zoom. Progress di spreadsheet. Pembayaran dicek manual dari tangkapan layar. Lalu course yang kamu buat berbulan-bulan dibagikan ulang tanpa izin, atau group tempat komunitasmu tinggal kena banned. Member membuka satu alamat, lalu tahu langkah berikutnya.',
      imageAlt: 'Ilustrasi contoh classroom komunitasmu di nulis.in: course dan lesson untuk member',
    },
    featuresNavs: {
      title:
        'Kamu berhenti menjadi <span class="text-yellow-500 dark:text-yellow-400">lem</span> di antara lima aplikasi.',
      tabs: {
        tools: {
          heading: 'Perjalanan member',
          content:
            'Pagi ini, seorang member membuka komunitasmu dari ponsel. Ia membalas diskusi, melanjutkan lesson, melihat event minggu ini, lalu namanya naik di leaderboard. Teman yang ia ajak menjadi member berbayar, poin referral masuk. Tidak ada lagi pertanyaan materi ada di aplikasi mana.',
          alt: 'Ilustrasi contoh calendar dan quest komunitasmu di nulis.in',
        },
        dashboard: {
          heading: 'Perjalanan owner',
          content:
            'Paket berbayar kamu atur sendiri. Member membayar melalui transfer bank, pembayaran diverifikasi dengan Moota. Manage adalah dashboard-nya, atau hubungkan AI agent melalui MCP untuk pekerjaan owner yang sama dengan Manage, misalnya menyiapkan broadcast ke member atau memeriksa daftar member, lewat pintu yang sama.',
          alt: 'Ilustrasi contoh plans dan member komunitasmu di nulis.in',
        },
        features: {
          heading: 'Cara kerjanya',
          content:
            'Self Dev Quest adalah komunitas pertama yang berjalan dengan nulis.in. Untuk komunitasmu, team SDQ memasang feed, classroom, calendar, leaderboard, plans, pembayaran, email, Manage, dan MCP di akunmu sendiri, dengan staging terpisah. Datanya kamu pegang sendiri, full control di level infrastruktur. Lalu undang member masuk dengan Google atau magic link. Selama masa aktif, update, support, dan maintenance diurus team SDQ.',
          alt: 'Ilustrasi contoh alur mulai komunitasmu di nulis.in',
        },
      },
    },
    /**
     * Fase 4: data contoh generik untuk ilustrasi UI component asli.
     * Ini contoh, bukan komunitas/member/hasil nyata; brand-nya nulis.in.
     */
    illustrations: {
      label: 'Ilustrasi contoh',
      feed: {
        header: 'Komunitasmu · nulis.in',
        posts: [
          { icon: 'chatBubble', heading: 'Hasil praktik minggu ini', content: 'Sari · Diskusi · 12 suka · 4 balasan' },
          { icon: 'clipboard', heading: 'Tanya jawab live berikutnya', content: 'Budi · Event · 8 suka · 6 balasan' },
          { icon: 'guides', heading: 'Checklist mulai untuk member baru', content: 'Rina · Panduan · 15 suka · 3 balasan' },
        ],
        leaderboardHeading: 'Leaderboard contoh',
        leaderboard: [
          { name: 'Sari', points: '120 poin contoh' },
          { name: 'Budi', points: '95 poin contoh' },
          { name: 'Rina', points: '80 poin contoh' },
        ],
      },
      classroom: {
        header: 'Classroom · Komunitasmu',
        courses: [
          { icon: 'books', heading: 'Mulai dari dasar', content: '6 lesson contoh · Premium', progress: 70, progressLabel: 'Progress contoh 70%' },
          { icon: 'guides', heading: 'Praktik terarah', content: '8 lesson contoh · Premium', progress: 40, progressLabel: 'Progress contoh 40%' },
          { icon: 'chatBubble', heading: 'Sesi tanya jawab', content: '4 lesson contoh · Semua member', progress: 15, progressLabel: 'Progress contoh 15%' },
        ],
      },
      member: {
        icon: 'community',
        header: 'Calendar & quest · Komunitasmu',
        cta: '',
        rows: [
          { icon: 'clipboard', heading: 'Live tanya jawab — Sabtu 19.00', content: 'Event contoh · RSVP: ikut' },
          { icon: 'sparks', heading: 'Quest: kirim hasil praktik', content: 'Status contoh: menunggu review mentor' },
          { icon: 'frame', heading: 'Level naik', content: 'Frame level contoh di avatar member' },
        ],
      },
      owner: {
        icon: 'dashboard',
        header: 'Plans & member · Komunitasmu',
        cta: 'Lihat plans contoh',
        rows: [
          { icon: 'user', heading: 'Sari — Premium', content: 'Member contoh · aktif' },
          { icon: 'user', heading: 'Budi — Standard', content: 'Member contoh · aktif' },
          { icon: 'dashboard', heading: 'Plans komunitasmu', content: 'Paket contoh diatur owner · transfer bank' },
        ],
      },
      steps: {
        icon: 'rocket',
        header: 'Cara mulai · nulis.in',
        cta: 'Mulai lewat WhatsApp',
        rows: [
          { icon: 'chatBubble', heading: '1. Chat WhatsApp', content: 'Ceritakan komunitasmu' },
          { icon: 'tools', heading: '2. Instalasi di akunmu', content: 'Tim memasang di akun milikmu, staging terpisah' },
          { icon: 'rocket', heading: '3. Komunitas live', content: 'Undang member masuk dengan Google atau magic link' },
        ],
      },
    },
    faqTitle: 'Pertanyaan<br />yang sering ditanya',
    heroAlt: {
      title: 'Komunitasmu berikutnya tinggal di akunmu sendiri.',
      subTitle:
        'Diskusi, materi, event, dan leaderboard dalam satu alamat milikmu. Course dibajak? Allplay adalah add-on player yang hanya memutar video di domain yang kamu izinkan, dengan batas screen recording yang kami sampaikan sejak awal. Ceritakan komunitasmu lewat WhatsApp, atau lihat dulu contoh komunitas yang sudah berjalan.',
      btn: 'Tanya lewat WhatsApp',
      secondaryBtn: 'Lihat contoh komunitas',
    },
  },

  /** Locale-specific JSON data (already the good pattern; kept as-is). */
  data: { faqs, features, pricing },
};
