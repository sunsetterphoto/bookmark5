import type { Assignment } from "./types";

/**
 * Built-in generic categories for a first rebuild without own settings ("suggest automatically" in the
 * wizard). German names, bilingual keywords in the descriptions (the e5 model is multilingual). No personal
 * data: a personal category set belongs in the user's own (gitignored) assignment file.
 */
export const DEFAULT_CATEGORIES: Assignment["categories"] = [
  {
    name: "News & Artikel",
    description:
      "News sites, magazines, blogs and saved articles to read later, tech news, regional news. Nachrichten, Artikel, Magazine, Zeitungen.",
  },
  {
    name: "KI",
    description:
      "Artificial intelligence tools, chatbots, language models, image/music/video generators, prompt guides, machine learning. Künstliche Intelligenz.",
  },
  {
    name: "Entwicklung & Code",
    description:
      "Software development: code repositories, libraries, frameworks, programming documentation, APIs, web development tools. Programmierung, Softwareentwicklung.",
  },
  {
    name: "Selfhosting & Heimnetz",
    description:
      "Self-hosted services and home network: home server, NAS, Docker, virtualization, router, DNS, local admin pages on LAN addresses. Heimserver, eigenes Netzwerk.",
  },
  {
    name: "Software & System",
    description:
      "Operating systems, desktop programs, drivers, Windows/Linux/macOS tools, utilities, browsers, troubleshooting. Betriebssystem, Treiber, Programme.",
  },
  {
    name: "Finanzen & Verträge",
    description:
      "Personal finance: banking, insurance, taxes, payments, contracts, customer portals of providers. Bank, Versicherung, Steuer, Verträge.",
  },
  {
    name: "Märkte & Krypto",
    description:
      "Financial markets and investing: stock charts, economic data, market analysis, precious metals; cryptocurrency, blockchain, wallets. Börse, Geldanlage, Kryptowährung.",
  },
  {
    name: "Projekte",
    description:
      "Own projects, websites and their admin/SEO/social resources. Eigene Projekte, eigene Webseiten, Verwaltung.",
  },
  {
    name: "Foto & Video",
    description:
      "Photography and video: cameras, lenses, reviews, photo editing, video editing, stock photos. Fotografie, Kameras, Bildbearbeitung.",
  },
  {
    name: "Maker & Hardware",
    description:
      "Hardware and making: 3D printing, single-board computers, electronics, PC hardware, car diagnostics, DIY. Basteln, 3D-Druck, Elektronik, KFZ.",
  },
  {
    name: "Retro & Spiele",
    description:
      "Games and retro computing: video games, old computers and handhelds, emulators, retro consoles, abandonware. Spiele, Retro, alte Geräte.",
  },
  {
    name: "Lernen & Wissen",
    description:
      "Learning and knowledge: courses, tutorials, research papers, encyclopedias, science, history, documentaries, dictionaries. Lernen, Wissen, Forschung.",
  },
  {
    name: "Dienste & Alltag",
    description:
      "Everyday web services: email, office, calendar, maps, weather, shopping, translation, search, social media, streaming, travel, health. Alltag, Online-Dienste.",
  },
  {
    name: "Beruf & Jobs",
    description:
      "Career and work: job portals, applications, employer and company resources, work tools, freelancing. Arbeit, Bewerbung, Karriere.",
  },
  { name: "Eingang", description: "Unclear or not yet sorted. Unsortiert." },
];
