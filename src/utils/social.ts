// The site's social profiles, in one place so the burger panel and the
// footer always show the same links. URLs verified against the Tebar
// connection (list_accounts, 10 Dec 2026); LinkedIn's URL was given by
// Ilham directly. Facebook URL provided by Ilham 11 Dec 2026
// (profile.php?id=61584476853200 — Page has no custom username yet, so no
// readable facebook.com/<name> URL exists).
export interface SocialLink {
	platform: string;
	label: string;
	url: string;
	icon: string;
}

export const SOCIAL_LINKS: SocialLink[] = [
	{
		platform: "facebook",
		label: "Facebook",
		url: "https://www.facebook.com/profile.php?id=61584476853200",
		icon: "ph:facebook-logo",
	},
	{
		platform: "instagram",
		label: "Instagram",
		url: "https://www.instagram.com/sdq.is",
		icon: "ph:instagram-logo",
	},
	{
		platform: "threads",
		label: "Threads",
		url: "https://www.threads.net/@sdq.is",
		icon: "ph:threads-logo",
	},
	{
		platform: "linkedin",
		label: "LinkedIn",
		url: "https://www.linkedin.com/in/ilham-safari/",
		icon: "ph:linkedin-logo",
	},
	{
		platform: "pinterest",
		label: "Pinterest",
		url: "https://www.pinterest.com/ilhamsafaricom",
		icon: "ph:pinterest-logo",
	},
	{
		platform: "youtube",
		label: "YouTube",
		url: "https://www.youtube.com/@m.ilhamsafari",
		icon: "ph:youtube-logo",
	},
	{
		platform: "tiktok",
		label: "TikTok",
		url: "https://www.tiktok.com/@ilhamsafari.com",
		icon: "ph:tiktok-logo",
	},
	{
		platform: "telegram-channel",
		label: "Telegram Channel",
		url: "https://t.me/ilhamsafarichannel",
		icon: "ph:telegram-logo",
	},
];
