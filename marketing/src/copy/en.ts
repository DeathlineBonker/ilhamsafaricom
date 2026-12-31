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
        'Feed diskusi komunitas contoh yang berjalan dengan nulis.in',
    },
    featuresGeneral: {
      title: 'Kamu tidak kekurangan aplikasi. Kamu kekurangan satu tempat yang fokus.',
      subTitle:
        'Materi di Drive. Diskusi di WhatsApp atau Telegram. Live di Zoom. Progress di spreadsheet. Pembayaran dicek manual dari tangkapan layar. Lalu course yang kamu buat berbulan-bulan dibagikan ulang tanpa izin, atau group tempat komunitasmu tinggal kena banned. Member membuka satu alamat, lalu tahu langkah berikutnya.',
      imageAlt: 'Classroom komunitas contoh: course dan lesson untuk member',
    },
    featuresNavs: {
      title:
        'Kamu berhenti menjadi <span class="text-yellow-500 dark:text-yellow-400">lem</span> di antara lima aplikasi.',
      tabs: {
        tools: {
          heading: 'Perjalanan member',
          content:
            'Pagi ini, seorang member membuka komunitasmu dari ponsel. Ia membalas diskusi, melanjutkan lesson, melihat event minggu ini, lalu namanya naik di leaderboard. Teman yang ia ajak menjadi member berbayar, poin referral masuk. Tidak ada lagi pertanyaan materi ada di aplikasi mana.',
          alt: 'Calendar komunitas contoh: jadwal event untuk member',
        },
        dashboard: {
          heading: 'Perjalanan owner',
          content:
            'Paket berbayar kamu atur sendiri. Member membayar melalui transfer bank, pembayaran diverifikasi dengan Moota. Manage adalah dashboard-nya, atau hubungkan AI agent melalui MCP untuk pekerjaan owner yang sama dengan Manage, misalnya menyiapkan broadcast ke member atau memeriksa daftar member, lewat pintu yang sama.',
          alt: 'Halaman plans komunitas contoh: paket berbayar yang diatur owner',
        },
        features: {
          heading: 'Cara kerjanya',
          content:
            'Self Dev Quest adalah komunitas pertama yang berjalan dengan nulis.in. Untuk komunitasmu, team SDQ memasang feed, classroom, calendar, leaderboard, plans, pembayaran, email, Manage, dan MCP di akunmu sendiri, dengan staging terpisah. Datanya kamu pegang sendiri, full control di level infrastruktur. Lalu undang member masuk dengan Google atau magic link. Selama masa aktif, update, support, dan maintenance diurus team SDQ.',
          alt: 'Daftar member komunitas contoh yang berjalan dengan nulis.in',
        },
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
