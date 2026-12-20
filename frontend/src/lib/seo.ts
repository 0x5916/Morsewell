import type { Locale } from '#lib/locale.ts';
import { localizedRoutePath, NOINDEX_ROUTE_PATHS, ROUTE_PATHS } from './routes.js';

export type SeoMetadata = {
  title: string;
  description: string;
  robots: string;
  ogType: 'website' | 'article';
  ogImagePath: string;
};

export const SITE_NAME = 'Morsewell';
export const SITE_SLOGAN = 'Learn the code. Communicate well.';
export const GITHUB_URL = 'https://github.com/0x5916/Morsewell';
export const DEFAULT_OG_IMAGE_PATH = '/og-image.png';
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DEFAULT_OG_IMAGE_ALT = `${SITE_NAME} — ${SITE_SLOGAN}`;
export const ORGANIZATION_LOGO_PATH = '/icon-512.png';

type LocalizedSeoText = Pick<SeoMetadata, 'title' | 'description'>;

const DEFAULT_ROBOTS = 'index,follow,max-snippet:-1,max-image-preview:large,max-video-preview:-1';
const NOINDEX_ROBOTS = 'noindex,nofollow';

const DEFAULT_LOCALIZED_TEXT: Record<Locale, LocalizedSeoText> = {
  en: {
    title: 'Morsewell - Morse Code (CW) Training & Practice',
    description:
      "Practice Morse code (CW) with Morsewell's free Koch method trainer. Track WPM progress and join the amateur radio community."
  },
  de: {
    title: 'Morsewell - Morsecode (CW) Training und Uebung',
    description:
      'Lerne Morsecode (CW) mit dem kostenlosen Koch-Trainer von Morsewell. Verfolge deinen WPM-Fortschritt und tausche dich mit der Funk-Community aus.'
  },
  ja: {
    title: 'Morsewell — モールス信号の聞き取り練習',
    description:
      'Morsewellなら、コッホ法でモールス信号の聞き取りを無料で練習できます。受信速度や正答率を確認し、フォーラムでほかの学習者と交流しましょう。'
  },
  'zh-Hans': {
    title: 'Morsewell — 摩尔斯电码听力练习',
    description:
      '使用 Morsewell 的免费科赫法课程练习听抄摩尔斯电码，查看收报速度和正确率，在论坛与其他学员交流练习心得。'
  },
  'zh-Hant': {
    title: 'Morsewell — 摩斯電碼聽力練習',
    description:
      '透過 Morsewell 的免費科赫法課程練習聽抄摩斯電碼，查看收報速度和正確率，並在論壇與其他學員交流練習心得。'
  }
};

const ROUTE_SEO: Record<string, Partial<Record<Locale, LocalizedSeoText>>> = {
  '/': {
    en: {
      title: 'Morsewell — Free Morse Code Trainer',
      description:
        'Morsewell is a free Koch-method Morse code trainer: listen at full speed, type what you hear, and watch your accuracy climb. No account needed to start.'
    },
    de: {
      title: 'Morsewell — Kostenloser Morsecode-Trainer',
      description:
        'Morsewell ist ein kostenloser Morsecode-Trainer nach der Koch-Methode: in vollem Tempo hören, Gehörtes tippen und die Genauigkeit steigern. Ohne Konto nutzbar.'
    },
    ja: {
      title: 'Morsewell — 無料のモールス信号練習サイト',
      description:
        'Morsewellは、コッホ法でモールス信号を耳から学べる無料の練習サイトです。まずは2文字から始め、実際の交信速度で聞こえた文字を入力しましょう。アカウント登録なしで練習でき、この端末に進捗を保存できます。'
    },
    'zh-Hans': {
      title: 'Morsewell — 免费摩尔斯电码听力训练工具',
      description:
        'Morsewell 是一款免费的摩尔斯电码听力训练工具。从两个字符开始，用科赫教学法按实际通信速度听音、输入字符，再逐步学习新的字母、数字与标点。无需注册即可开始课程、自由练习听抄，在本机查看学习进度。'
    },
    'zh-Hant': {
      title: 'Morsewell — 免費摩斯電碼聽力訓練工具',
      description:
        'Morsewell 是一款免費的摩斯電碼聽力訓練工具。從兩個字元開始，透過科赫教學法按實際通訊速度聽音、輸入字元，再逐步學習新的字母、數字與標點。無須註冊即可開始課程、自由練習聽抄，並在此裝置上查看學習進度。'
    }
  },
  '/about': {
    en: {
      title: 'About Morsewell - Koch Method, Project and Author',
      description:
        'What Morsewell is, how the Koch method teaches Morse code at full speed, who builds it, and how your practice data is handled.'
    },
    de: {
      title: 'Ueber Morsewell - Koch-Methode, Projekt und Autor',
      description:
        'Was Morsewell ist, wie die Koch-Methode Morsecode in vollem Tempo vermittelt, wer dahintersteht und was mit deinen Uebungsdaten passiert.'
    },
    ja: {
      title: 'Morsewell について | コッホ法と開発の背景',
      description:
        'Morsewell がモールス信号の聞き取りにコッホ法を採用した理由と、実際の交信速度で少しずつ文字を覚える練習方法を紹介します。開発者や、練習記録の保存先についても説明します。'
    },
    'zh-Hans': {
      title: '关于 Morsewell | 科赫教学法与项目介绍',
      description:
        '了解 Morsewell 如何用科赫教学法帮助你听懂摩尔斯电码，为什么从两个字符开始就按实际通信速度练习，以及如何逐步增加新字符。你还可以认识开发者，了解练习记录保存在何处。'
    },
    'zh-Hant': {
      title: '關於 Morsewell | 科赫教學法與專案介紹',
      description:
        '瞭解 Morsewell 如何透過科赫教學法幫助你聽懂摩斯電碼，為什麼從兩個字元開始就以實際通訊速度練習，以及如何逐步加入新字元。你也可以認識開發者，瞭解練習紀錄儲存在哪裡。'
    }
  },
  '/privacy': {
    en: {
      title: 'Privacy policy | Morsewell',
      description:
        'Read how Morsewell handles practice history, account information and Google sign-in, who can see your data, and how to request deletion.'
    },
    de: {
      title: 'Datenschutzerklärung | Morsewell',
      description:
        'Erfahre, wie Morsewell Übungsdaten, Kontoinformationen und die Anmeldung mit Google verarbeitet, wer Daten einsehen kann und wie du die Löschung beantragst.'
    },
    ja: {
      title: 'プライバシーポリシー | Morsewell',
      description:
        'Morsewellで練習したときやGoogleでログインしたときに、端末とサーバーに保存される情報を説明します。フォーラムで公開される内容、メール配信に使う情報、アカウントデータの削除を依頼する方法も確認できます。'
    },
    'zh-Hans': {
      title: '隐私政策 | Morsewell 如何处理你的数据',
      description:
        '了解在 Morsewell 练习摩尔斯电码或使用 Google 登录时，哪些信息会保存在浏览器中，哪些记录会与账户同步。你还可以了解谁能看到论坛帖子、哪些服务商处理数据，以及如何联系项目负责人申请删除账户或数据。'
    },
    'zh-Hant': {
      title: '隱私權政策 | Morsewell 如何處理你的資料',
      description:
        '瞭解在 Morsewell 練習摩斯電碼或使用 Google 登入時，哪些資料會儲存在瀏覽器中，哪些紀錄會與帳號同步。你也可以瞭解誰能看到論壇貼文、哪些服務供應商會處理資料，以及如何聯絡專案負責人申請刪除帳號或資料。'
    }
  },
  '/morse': {
    en: {
      title: 'Reference | Morsewell Morse Characters',
      description:
        'Look up every Morsewell course character, inspect its Morse code pattern, and listen to its sound in an unscored character reference.'
    },
    de: {
      title: 'Referenz | Morsewell Morsezeichen',
      description:
        'Schlage jedes Zeichen im Morsewell-Kurs nach, sieh dir sein Morsezeichen an und höre seinen Klang in einer Zeichenreferenz ohne Bewertung.'
    },
    ja: {
      title: 'リファレンス | Morsewell モールス符号一覧',
      description:
        'Morsewellのコースに登場するすべての文字・数字・記号を調べ、モールス符号の表記と音を確認できます。何度でも再生でき、採点はありません。文章の聞き取り練習やガイド付きレッスンにも進めます。'
    },
    'zh-Hans': {
      title: '参考 | Morsewell 摩尔斯电码字符与声音',
      description:
        '查询 Morsewell 课程中的所有字母、数字和标点符号，查看每个字符的摩尔斯电码符号并反复聆听声音。此字符参考工具不计分，也不会改变课程进度。准备好后可打开短文听抄练习，或返回引导课程继续学习。'
    },
    'zh-Hant': {
      title: '參考 | Morsewell 摩斯電碼字元與聲音',
      description:
        '查詢 Morsewell 課程中的所有字母、數字和標點符號，查看每個字元的摩斯電碼符號並反覆聆聽聲音。此字元參考工具不計分，也不會改變課程進度。準備好後可開啟短文聽抄練習，或返回引導課程繼續學習。'
    }
  },
  '/morse/learn': {
    en: {
      title: 'Lessons | Morsewell Morse Code Course',
      description:
        'Train Morse code with adaptive Koch lessons, listening drills, and progress tracking built for practical CW improvement.'
    },
    de: {
      title: 'Lektionen | Morsewell Morsecode-Kurs',
      description:
        'Trainiere Morsecode mit adaptiven Koch-Lektionen, Hoeruebungen und Fortschrittsverfolgung fuer echte CW-Verbesserung.'
    },
    ja: {
      title: 'レッスン | Morsewell モールス符号コース',
      description:
        'コッホ法でモールス信号を聞き取る練習をしましょう。最初は K と M の音を聞き分け、聞こえた文字を入力します。正答率を確認しながら、実際の交信速度で少しずつ新しい文字を覚えられます。'
    },
    'zh-Hans': {
      title: '课程 | Morsewell 摩尔斯电码声音识别课程',
      description:
        '从分辨 K 和 M 的声音开始，用科赫教学法练习听抄摩尔斯电码。按实际通信速度听一组信号，输入听到的字符，再查看正确率和容易混淆的字符。随着听抄能力提高，课程会逐步加入新字符。'
    },
    'zh-Hant': {
      title: '課程 | Morsewell 摩斯電碼聲音辨識課程',
      description:
        '從分辨 K 和 M 的聲音開始，用科赫教學法練習聽抄摩斯電碼。以實際通訊速度聽一組訊號，輸入聽到的字元，再查看正確率和容易混淆的字元。隨著聽抄能力提升，課程會逐步加入新字元。'
    }
  },
  '/morse/practice': {
    en: {
      title: 'Practice | Morsewell Morse Copying',
      description:
        'Choose a character set, listen to a Morse passage, and check your transcription in self-directed Practice. Guided lesson progress stays separate.'
    },
    de: {
      title: 'Übungen | Morsewell Morse-Mitschreiben',
      description:
        'Wähle einen Zeichensatz, höre einen Morsetext und prüfe deine Mitschrift in den freien Übungen. Der Fortschritt in den Lektionen bleibt davon getrennt.'
    },
    ja: {
      title: '練習 | Morsewell モールス符号の書き取り',
      description:
        '文字セットを選び、モールス符号の文章を聞いて書き取り、内容を確認できます。自由な練習によってレッスンの進捗が変わることはありません。'
    },
    'zh-Hans': {
      title: '练习 | Morsewell 摩尔斯电码听抄练习',
      description:
        '选择字符集，聆听一段摩尔斯电码并核对抄收内容。自由练习不会影响课程的解锁或掌握条件。'
    },
    'zh-Hant': {
      title: '練習 | Morsewell 摩斯電碼聽抄練習',
      description:
        '選擇字元集，聆聽一段摩斯電碼並核對抄收內容。自由練習不會影響課程的解鎖或掌握條件。'
    }
  },
  // Progress tabs share one route. Keeping the page title in the route SEO
  // metadata ensures a query-only tab change does not fall back to the site title.
  '/morse/progress': {
    en: {
      title: 'Progress · Morsewell',
      description:
        'Review your Morse training activity, recent sessions, and character mastery recorded on this device.'
    },
    de: {
      title: 'Fortschritt · Morsewell',
      description:
        'Sieh dir deine Morsetrainings-Aktivitaet, die letzten Einheiten und deine Zeichenbeherrschung auf diesem Geraet an.'
    },
    ja: {
      title: '進捗 · Morsewell',
      description:
        'このデバイスに記録されたモールストレーニングの活動、最近のセッション、文字の習得状況を確認できます。'
    },
    'zh-Hans': {
      title: '进度 · Morsewell',
      description: '查看此设备上记录的摩尔斯训练活动、近期练习与字符掌握情况。'
    },
    'zh-Hant': {
      title: '進度 · Morsewell',
      description: '查看此裝置上記錄的摩斯訓練活動、近期練習與字元掌握情況。'
    }
  },
  '/forum': {
    en: {
      title: 'Morsewell Forum - Morse Code & Amateur Radio Community',
      description:
        'Ask questions, share your Morse code progress, and swap CW tips with other amateur radio operators in the Morsewell community forum.'
    },
    de: {
      title: 'Morsewell Forum - Morsecode-Community und Funkamateure',
      description:
        'Stelle Fragen, teile deinen Fortschritt und tausche Tipps mit anderen Funkamateuren und Morsecode-Lernenden im Morsewell-Forum aus.'
    },
    ja: {
      title: 'Morsewell フォーラム | モールス信号とアマチュア無線',
      description:
        'モールス信号の聞き取りで迷ったことや、練習の進め方について、Morsewell のフォーラムで質問できます。上達のきっかけや、アマチュア無線での交信に役立つコツも共有しましょう。'
    },
    'zh-Hans': {
      title: 'Morsewell 论坛 | 摩尔斯电码与业余无线电交流',
      description:
        '听抄摩尔斯电码时总是混淆某些字符？在 Morsewell 论坛提问，与其他学员交流练习方法，分享自己的学习进度。你还可以和业余无线电爱好者聊聊如何把听抄技巧用到实际通联中。'
    },
    'zh-Hant': {
      title: 'Morsewell 論壇 | 摩斯電碼與業餘無線電交流',
      description:
        '聽抄摩斯電碼時，總是分不清某些字元的聲音嗎？到 Morsewell 論壇提問，和其他學員交流練習方法、分享學習進度。你也可以跟業餘無線電愛好者聊聊，如何將聽抄技巧運用在實際通聯中。'
    }
  },
  '/more': {
    en: {
      title: 'More - Morsewell',
      description: 'App settings, your account, the display mode and the interface language.'
    },
    de: {
      title: 'Mehr - Morsewell',
      description: 'App-Einstellungen, dein Konto, das Design und die Sprache der Oberflaeche.'
    },
    ja: {
      title: 'その他 - Morsewell',
      description: 'アプリの設定、アカウント、表示テーマ、表示言語。'
    },
    'zh-Hans': {
      title: '更多 - Morsewell',
      description: '应用设置、账号、显示主题与界面语言。'
    },
    'zh-Hant': {
      title: '更多 - Morsewell',
      description: '應用程式設定、帳號、顯示主題與介面語言。'
    }
  },
  '/login': {
    en: {
      title: 'Login - Morsewell',
      description:
        'Sign in to Morsewell to continue your Morse code training and sync your learning progress.'
    }
  },
  '/register': {
    en: {
      title: 'Register - Morsewell',
      description:
        'Create a Morsewell account to save your Morse code training progress and settings.'
    }
  },
  '/admin': {
    en: { title: 'Admin - Morsewell', description: 'Private owner reports.' }
  },
  '/profile': {
    en: {
      title: 'Profile - Morsewell',
      description: 'Review your Morsewell profile, activity, and training milestones.'
    }
  },
  '/settings': {
    en: {
      title: 'Settings - Morsewell',
      description:
        'Manage your Morsewell preferences for language, practice behavior, and account options.'
    }
  }
};

const OG_LOCALE_BY_LOCALE: Record<Locale, string> = {
  en: 'en_US',
  de: 'de_DE',
  ja: 'ja_JP',
  'zh-Hans': 'zh_CN',
  'zh-Hant': 'zh_TW'
};

export function isRouteIndexable(routeId: string): boolean {
  return !NOINDEX_ROUTE_PATHS.includes(routeId);
}

export function getIndexablePublicRoutePaths(): string[] {
  return ROUTE_PATHS.filter(isRouteIndexable);
}

export function buildLocalizedPath(routePath: string, locale: string): string {
  return normalizePathname(localizedRoutePath(routePath, locale));
}

// Forum threads are user-generated content stored once, without a locale
// column, and every locale prefix renders the same thread body. Publishing a
// self-canonical URL per prefix invites the duplicate-canonical split Google
// reported for a zh-Hant thread. The static routes remain genuinely localized.
export function hasLocaleIndependentContent(routeId: string | null | undefined): boolean {
  return routeId === '/forum/[id]';
}

/**
 * Canonical path for a route. Shared forum threads canonicalize to the base
 * locale (English, matching project.inlang/settings.json); every other route
 * keeps its own locale prefix.
 */
export function buildCanonicalPath(
  routePath: string,
  locale: string,
  routeId: string | null | undefined
): string {
  return buildLocalizedPath(routePath, hasLocaleIndependentContent(routeId) ? 'en' : locale);
}

/** hreflang alternates. Shared forum threads have no distinct translations. */
export function buildLocalizedAlternates(
  origin: string,
  routePath: string,
  routeId: string | null | undefined,
  localeCodes: readonly string[]
): Array<{ locale: string; href: string }> {
  if (hasLocaleIndependentContent(routeId)) return [];

  return localeCodes.map((alternateLocale) => ({
    locale: alternateLocale,
    href: buildAbsoluteUrl(origin, buildLocalizedPath(routePath, alternateLocale))
  }));
}

export function buildSitemapUrlSet(origin: string, localeCodes: readonly string[]): string[] {
  const urls = new Set<string>();
  const indexablePublicRoutes = getIndexablePublicRoutePaths();

  // Every locale (including the base locale) publishes an explicit locale
  // prefix, so the bare `/` and `/en` spellings never both appear here.
  for (const locale of localeCodes) {
    for (const routePath of indexablePublicRoutes) {
      urls.add(buildAbsoluteUrl(origin, buildLocalizedPath(routePath, locale)));
    }
  }

  return [...urls].sort();
}

export function normalizePathname(pathname: string): string {
  if (!pathname) return '/';
  if (pathname === '/') return '/';
  return pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
}

export function buildAbsoluteUrl(origin: string, pathname: string): string {
  const normalizedPath = normalizePathname(pathname);
  return new URL(normalizedPath, origin).toString();
}

export function resolveSeoMetadata(
  routeId: string | null | undefined,
  locale: Locale
): SeoMetadata {
  const routeSeo = routeId ? ROUTE_SEO[routeId] : undefined;
  const text =
    routeSeo?.[locale] ??
    routeSeo?.en ??
    DEFAULT_LOCALIZED_TEXT[locale] ??
    DEFAULT_LOCALIZED_TEXT.en;
  return {
    ...text,
    robots: isRouteIndexable(routeId ?? '') ? DEFAULT_ROBOTS : NOINDEX_ROBOTS,
    ogType: 'website',
    ogImagePath: DEFAULT_OG_IMAGE_PATH
  };
}

export function getOpenGraphLocale(locale: Locale): string {
  return OG_LOCALE_BY_LOCALE[locale] ?? 'en_US';
}
