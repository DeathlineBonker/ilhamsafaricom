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
      'Course dibajak, materi terpencar, group kena banned? nulis.in memasang komunitas, classroom, dan pembayaran transfer bank di Cloudflare kamu. Mulai Rp2.497.000/tahun.',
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
      contact: 'Self Dev Quest',
    },
    footer: {
      /** Section titles and link labels for `footerSections` in `@data/navigation`, keyed by id. */
      sectionTitles: {
        ecosystem: 'nulis.in',
        company: 'Lihat langsung',
      },
      links: {
        documentation: 'Kenapa',
        tools: 'Cara kerja',
        services: 'Harga',
        about: 'Self Dev Quest',
        blog: 'Allplay',
        careers: 'WhatsApp +62 859-1065-82237',
        customers: 'hello@ilhamsafari.com',
      },
      hiringBadge: '',
      stayUpToDate: 'Sistem komunitas di akunmu sendiri.',
      stayUpToDateContent:
        'WhatsApp +62 859-1065-82237 · hello@ilhamsafari.com',
      craftedBy: 'Sistem komunitas di akunmu sendiri',
      newsletterDemoMessage:
        'Thanks! (Demo only — wire an email service to collect real subscribers.)',
    },
    /** Text for the optional mega menu (`@data/mega_link`). */
    megaMenu: {
      services: {
        guides: {
          title: 'Explore Advice and Explanations',
          description:
            "Dive deep into helpful guides and explanations for all of nulis.in's features",
        },
        integrations: {
          title: 'Discover Integrations',
          description:
            'Supercharge Your Workflow. Seamless integrations with all your favorite tools',
        },
        experts: {
          title: 'Expert Services',
          description: "Go beyond tools with nulis.in's expert services",
        },
        tools: {
          title: 'Cutting-Edge Tools',
          description:
            "Build Smarter, Faster. Experience next-level efficiency with nulis.in's cutting-edge construction tools",
        },
        plans: {
          title: 'Simple Plans',
          description:
            "Boost your efficiency with nulis.in's straightforward, value-driven plans",
        },
        community: {
          title: 'Community Forum',
          description: 'Learn, share, and connect with other nulis.in users',
        },
      },
      successStories: 'Success Stories',
      successStory: {
        description:
          'See how nulis.in has empowered businesses of all sizes to achieve outstanding results.',
        imageAlt: 'Portrait of a smiling person',
      },
      learnMore: 'Learn more',
    },
  },

  forms: {
    email: 'Email',
    emailAddress: 'Email address',
    emailPlaceholder: 'Enter your email',
    emailInvalid:
      'Please include a valid email address so we can get back to you',
    subscribe: 'Subscribe',
    phone: 'Phone Number',
    password: 'Password',
    confirmPassword: 'Confirm Password',
    forgotPassword: 'Forgot password?',
    passwordHint: '8+ characters required',
    passwordMismatch: 'Password does not match the password',
    rememberMe: 'Remember me',
    acceptTerms: 'I accept the ',
    termsAndConditions: 'Terms and Conditions',
    or: 'Or',
    demoFallbackMessage: 'Demo only — this form is not connected to a backend.',
  },

  auth: {
    logIn: 'Log in',
    signIn: 'Sign in',
    signUp: 'Sign up',
    signInWithGoogle: 'Sign in with Google',
    signUpWithGoogle: 'Sign up with Google',
    noAccountYet: "Don't have an account yet?",
    signUpHere: 'Sign up here',
    alreadyHaveAccount: 'Already have an account?',
    signInHere: 'Sign in here',
    forgotPasswordTitle: 'Forgot password?',
    rememberYourPassword: 'Remember your password?',
    resetPassword: 'Reset password',
    credentialsDemoNotice:
      'Demo only – connect a real auth provider before collecting credentials.',
    recoveryDemoNotice:
      'Demo only – password recovery is not connected to a backend.',
    signInDemoMessage: 'Demo only – sign-in is not connected to a backend.',
    registerDemoMessage:
      'Demo only – registration is not connected to a backend.',
    recoverDemoMessage:
      'Demo only – password recovery is not connected to a backend.',
  },

  share: {
    share: 'Share',
    shareOn: (platform: string) => `Share on ${platform}`,
    copied: 'Copied',
    copyLink: 'Copy link',
  },

  banner: {
    dismiss: 'Dismiss',
    region: 'Informational banner',
  },

  blog: {
    readMore: 'Read More',
    minRead: (minutes: number) => `${minutes} min read`,
    relatedArticles: 'Related articles',
    wasHelpful: 'Was this post helpful?',
    yes: 'Yes',
    no: 'No',
    ogSection: 'Blog',
  },

  insights: {
    readMore: 'Read more',
    tableOfContents: 'Table of Contents:',
    ogSection: 'Insights',
  },

  products: {
    ogSection: 'Hardware Tools',
    tabs: 'Tabs',
  },

  notFound: {
    title: 'Halaman tidak ditemukan',
    subTitle: 'Alamat ini tidak ada di nulis.in.',
    content:
      'Kembali ke beranda untuk melihat Self Dev Quest dan cara kerja nulis.in.',
    goHome: 'Ke beranda',
    goBack: 'Kembali',
  },

  home: {
    banner: 'Lihat Self Dev Quest langsung',
    hero: {
      title:
        'Komunitasmu adalah aset. Simpan di <span class="text-yellow-500 dark:text-yellow-400">akunmu sendiri.</span>',
      subTitle:
        'Course dibajak. Materi terpencar di WhatsApp, Drive, dan Zoom. Group yang kamu bangun bertahun-tahun bisa kena banned. nulis.in memasang feed, classroom, calendar, leaderboard, dan pembayaran transfer bank ke Cloudflare kamu, di alamatmu sendiri. Mulai Rp2.497.000/tahun. Lifetime Rp9.997.000.',
      primaryBtn: 'Lihat Self Dev Quest langsung',
      secondaryBtn: 'Tanya lewat WhatsApp',
      rating: '',
      reviews: '',
      imageAlt:
        'Self Dev Quest, komunitas yang sudah berjalan dengan nulis.in',
    },
    clients: {
      title: 'Trusted by Industry Leaders',
      subTitle: 'Experience the reliability chosen by industry giants.',
    },
    featuresGeneral: {
      title: 'Kamu tidak kekurangan aplikasi. Kamu kekurangan satu tempat yang fokus.',
      subTitle:
        'Materi di Drive. Diskusi di WhatsApp atau Telegram. Live di Zoom. Progress di spreadsheet. Pembayaran dicek manual dari tangkapan layar. Lalu course yang kamu buat berbulan-bulan dibagikan ulang tanpa izin, atau group tempat komunitasmu tinggal kena banned. Member membuka satu alamat, lalu tahu langkah berikutnya.',
      imageAlt: 'Classroom Self Dev Quest',
    },
    featuresNavs: {
      title:
        'Kamu berhenti menjadi <span class="text-yellow-500 dark:text-yellow-400">lem</span> di antara lima aplikasi.',
      tabs: {
        tools: {
          heading: 'Perjalanan member',
          content:
            'Pagi ini, seorang member membuka komunitasmu dari ponsel. Ia membalas diskusi, melanjutkan lesson, melihat event minggu ini, lalu namanya naik di leaderboard. Teman yang ia ajak menjadi member berbayar, poin referral masuk. Tidak ada lagi pertanyaan materi ada di aplikasi mana.',
          alt: 'Self Dev Quest',
        },
        dashboard: {
          heading: 'Perjalanan owner',
          content:
            'Paket berbayar kamu atur sendiri. Member membayar melalui transfer bank, pembayaran diverifikasi dengan Moota. Manage adalah dashboard-nya, atau hubungkan AI agent melalui MCP: 126 owner tools yang memakai pintu yang sama dengan Manage.',
          alt: 'Self Dev Quest',
        },
        features: {
          heading: 'Cara kerjanya',
          content:
            'Tanya dan lihat buktinya di Self Dev Quest. Team SDQ memasang feed, classroom, calendar, leaderboard, plans, pembayaran, email, Manage, dan MCP di Cloudflare kamu, dengan staging terpisah. Lalu undang member masuk dengan Google atau magic link. Selama masa aktif, update, support, dan maintenance diurus team SDQ.',
          alt: 'Self Dev Quest',
        },
      },
    },
    testimonials: {
      title: 'Fast-Track Your Projects',
      subTitle:
        'At nulis.in, we ensure a swift start with instant account setup. Experience the speed of construction redefined.',
      quotes: [
        {
          content:
            'nulis.in dramatically boosted our project efficiency. Setup was instant, and their rapid response times are phenomenal. Truly a game-changer in hardware and construction support!',
          author: 'Samantha Ruiz',
          role: 'Chief Operating Officer | ConstructIt Inc.',
        },
      ],
      statistics: [
        {
          count: '70k+',
          description:
            'customers equipped – from DIY to major construction firms',
        },
        {
          count: '35%',
          description:
            'uptick in project efficiency with nulis.in tools and services',
        },
        {
          count: '15.3%',
          description:
            'reduction in maintenance costs reported by long-term clients',
        },
        {
          count: '2x',
          description: 'quicker assembly using innovative fastening solutions',
        },
      ],
    },
    faqTitle: 'Pertanyaan<br />yang sering ditanya',
    heroAlt: {
      title: 'Masuk ke Self Dev Quest. Lihat rumahnya dari dalam.',
      subTitle:
        'Perhatikan bagaimana member berpindah dari diskusi ke materi, event, dan leaderboard tanpa meninggalkan alamat komunitasnya. Course dibajak? Allplay adalah add-on player yang hanya memutar video di domain yang kamu izinkan, dengan batas screen recording yang kami sampaikan sejak awal. Kalau itu rumah yang komunitasmu butuhkan, tanya lewat WhatsApp +62 859-1065-82237 atau hello@ilhamsafari.com.',
      btn: 'Lihat Self Dev Quest langsung',
    },
  },

  services: {
    title: 'Services',
    metaDescription:
      'Uniting expertise with your vision, nulis.in provides exceptional service and comprehensive solutions in the hardware and construction industry, from consultation to project completion.',
    ogTitle: 'Expert Consultation Services | nulis.in',
    intro: {
      title: 'Uniting Expertise with Your Vision',
      subTitle:
        'At nulis.in, we take pride in providing comprehensive solutions and exceptional service in the hardware and construction industry. Our experienced team is dedicated to supporting your project from inception to completion with a range of specialized services.',
      cta: 'Schedule a Consultation',
    },
    articles: {
      guidance: {
        title: 'Delivering Expert Guidance',
        subTitle:
          'Embarking on a construction project can be overwhelming. With our professional consultation services, we guide you through every stage, ensuring you make informed decisions. Whether you are a DIY enthusiast or a skilled contractor, our experts are on hand to offer tailored advice on product selection, project scope, and compliance with local regulations.',
        imageAlts: [
          'Blueprints and digital tablet with construction plans.',
          'Person working in the office',
        ],
      },
      craftsmanship: {
        title: 'Transforming Designs into Reality',
        subTitle:
          'Our skilled craftsmen bring precision and excellence to every construction project. From minor installations to substantial structural work, nulis.in offers reliable construction services to turn your plans into tangible outcomes. We ensure the highest standards of safety and workmanship, utilizing top-quality tools and materials from our extensive inventory.',
        imageAlts: ['Construction site before and after'],
        cta: 'Learn More',
      },
      oversight: {
        title: 'Navigating Projects with Professional Oversight',
        subTitle:
          'Effective project management is at the heart of any successful build. nulis.in provides thorough planning and robust management services that keep your project on time and within budget. Let us handle the complexities of workflow coordination, resource allocation, and stakeholder communication while you focus on your vision.',
        imageAlts: [
          'Construction workers orchestrating a project',
          'Aerial view of managed construction',
        ],
      },
      maintenance: {
        title: 'Ensuring Long-lasting Performance',
        subTitle:
          "Our commitment to your project doesn't end at completion. nulis.in offers ongoing maintenance and support services to ensure your construction's longevity and performance. From regular check-ups to emergency assistance, our responsive team is there to provide seamless support.",
        imageAlts: [
          'Man in orange and black vest wearing white helmet holding yellow and black power tool',
        ],
      },
      bespoke: {
        title: 'Crafting Bespoke Strategies for Unique Challenges',
        subTitle:
          'For our larger enterprise clients, nulis.in offers custom solutions designed to meet specific industry challenges. By understanding your unique needs, we engineer tailored strategies aimed at optimizing your operations, enhancing efficiency, and driving your business forward.',
        imageAlts: [
          'In progress building structure',
          'Brown and gray building under construction',
        ],
        cta: 'Read more',
      },
    },
    stats: {
      title: 'By the Numbers',
      subTitle:
        'Our commitment to quality and reliability is evident in every project we undertake. At nulis.in, we are dedicated to delivering industry-leading services that ensure your construction projects are built to last.',
      mainStatTitle: '96%',
      mainStatSubTitle:
        'of our clients rate their experience with nulis.in as exceptional',
      stats: [
        { stat: '99.8%', description: 'project completion rate' },
        { stat: '5,000+', description: 'successful installations' },
        { stat: '85%', description: 'client growth year-over-year' },
      ],
    },
  },

  contact: {
    title: 'Contact',
    metaDescription:
      "Have questions or want to discuss a project? Reach out, and let's craft the perfect solution with our tools and services.",
    ogTitle: 'Contact Us | nulis.in',
    heading: 'Contact us',
    subTitle:
      "Have questions or want to discuss a project? Reach out, and let's craft the perfect solution with our tools and services.",
    formTitle: 'Fill in the form below',
    formSubTitle: "We'll get back to you in 1-2 business days.",
    firstName: 'First Name',
    lastName: 'Last Name',
    details: 'Details',
    send: 'Send Message',
    demoMessage:
      'Thanks! (Demo only — wire a form endpoint to receive real messages.)',
    knowledgeHeading: 'Knowledgebase',
    knowledgeContent: 'Browse through all of our knowledgebase articles.',
    knowledgeLink: 'Visit guides & tutorials',
    faqHeading: 'FAQ',
    faqContent: 'Explore our FAQ for quick, clear answers to common queries.',
    faqLink: 'Visit FAQ',
    officeHeading: 'Visit our office',
    officeContent: 'UK nulis.in',
    emailHeading: 'Contact us by email',
    emailContent: 'Prefer the written word? Drop us an email at',
  },

  blogIndex: {
    title: 'Blog',
    metaDescription:
      "Stay up-to-date with the latest trends and developments in the construction industry with insights from nulis.in's team of industry experts.",
    ogTitle: 'Construction Industry Blog | nulis.in',
    heading: 'Your Gateway to Construction Excellence',
    subTitle:
      'Explore the latest news, tips, and insights from nulis.in to enhance your construction projects. From product spotlights to project management strategies, our blog is your go-to resource for all things hardware and construction.',
    insightsHeading: 'Insights',
    insightsSubTitle:
      "Stay up-to-date with the latest trends and developments in the construction industry with insights from nulis.in's team of industry experts. ",
    noPosts: 'No blog posts yet. Check back soon.',
    noInsights: 'No insights yet. Check back soon.',
  },

  productsIndex: {
    title: 'Products',
    metaDescription:
      'Explore the durability and precision of nulis.in tools, designed for both professionals and enthusiasts.',
    ogTitle: 'Hardware Tools | nulis.in',
    heading: 'Products',
    subTitle:
      'Explore the durability and precision of nulis.in tools, designed for both professionals and enthusiasts. Each of our products is crafted with precision and built to last, ensuring you have the right tool for every job.',
    customerStories: 'Customer Stories',
    testimonials: {
      title: 'What Our Customers Say',
      quotes: [
        {
          content:
            ' "Since switching to nulis.in\'s hardware tools, the efficiency on our construction sites has skyrocketed. The durability of the hex bolts and precision of the machine screws are simply unmatched. It\'s refreshing to work with a company that truly understands the daily demands of the industry." ',
          author: 'Jason Clark',
          role: 'Site Foreman | TopBuild',
          avatarAlt: 'Image Description',
        },
        {
          content:
            ' "As an interior designer, I\'m always looking for high-quality materials and tools that help bring my visions to life. nulis.in\'s mixed screws assortment has been a game-changer for my projects, providing the perfect blend of quality and variety. The outstanding customer support was just the cherry on top!" ',
          author: 'Maria Gonzalez',
          role: 'Interior Designer | Creative Spaces',
          avatarAlt: 'Image Description',
        },
        {
          content:
            " \"I've been a professional carpenter for over 15 years, and I can sincerely say that nulis.in's tap bolts and nuts are some of the best I've used. They grip like no other, and I have full confidence in every joint and fixture. Plus, the service is impeccable – they truly care about my project's success.\" ",
          author: 'Richard Kim',
          role: 'Master Carpenter | WoodWright',
          avatarAlt: 'Image Description',
        },
      ],
    },
    stats: {
      title: 'Why Choose nulis.in?',
      subTitle:
        "Transform your ideas into tangible results with nulis.in tools. Whether you're starting with a sketch on a napkin or diving into a comprehensive construction project, our tools are engineered to help you build with confidence.",
      benefits: [
        'Robust and reliable tools for long-lasting performance.',
        'Innovative solutions tailored to modern construction needs.',
        "Customer support dedicated to your project's success.",
      ],
    },
  },

  /** Locale-specific JSON data (already the good pattern; kept as-is). */
  data: { faqs, features, pricing },
};
